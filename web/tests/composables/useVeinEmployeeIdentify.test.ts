import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref, readonly, nextTick } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { withSetup } from '../helpers/with-setup'

// --- 指静脈の機体 (useVeinSerial) のモック ---

const connected = ref(false)
let fingerCb: (() => void) | null = null
type AutoResult = { kind: 'result'; id: number | null } | { kind: 'error'; reason: string }
let autoCb: ((r: AutoResult) => void) | null = null
const stopAuto = vi.fn()
const stopFinger = vi.fn()
const lastMatch = ref<{ via: 'FV' | 'FP' | null } | null>(null)
const vein = {
  isSupported: true,
  lastMatch: readonly(lastMatch),
  isConnected: readonly(connected),
  connect: vi.fn(async () => true),
  say: vi.fn(async () => {}),
  identify: vi.fn(async (_onAgain?: () => void) => 12 as number | null),
  verify: vi.fn(async (_id: number, _onAgain?: () => void) => true),
  // 走っている照合を機体に止めさせる (`VEIN CANCEL`)。送れた (機体が CAPS=CANCEL を名乗った) なら true
  cancelIdentify: vi.fn(() => true),
  capture: vi.fn(async () => 'abcd'),
  onFingerPlaced: vi.fn((cb: () => void) => { fingerCb = cb; return stopFinger }),
  hasPendingRequest: vi.fn(() => false),
  msSinceActivity: vi.fn(() => 60_000),
  deviceInfo: readonly(ref(null)),
  // 待機中の照合をファームに任せる口 (Refs ippoan/alc-app#813)
  auto: {
    on: vi.fn(async (_seconds: number) => true),
    stop: vi.fn(),
    remainingMs: vi.fn(() => 0),
    supported: vi.fn(() => true),
    held: vi.fn(() => false),
    waitResult: vi.fn(async (_onAgain?: () => void) => 13 as number | null),
    onResult: vi.fn((cb: (r: AutoResult) => void) => { autoCb = cb; return stopAuto }),
  },
}
mockNuxtImport('useVeinSerial', () => () => vein)

// --- 照合と同期 (utils) のモック ---

/** 照合に置いた指を撮った記録 (中身は使わない) */
const RECORD = vi.hoisted(() => new Uint8Array([0xDE, 0xED]))
const mod = vi.hoisted(() => ({
  usesVeinModule: vi.fn(() => true),
  identifyVeinModuleEmployee: vi.fn(),
  prepareVeinModuleRecord: vi.fn(async () => 12 as number | null),
  // 本人が決まった人の照合 (撮ってから 1:N、当たった ID がその人の枠か) と、通った後の入れ替え。中身は utils/vein-module.test.ts
  matchVeinModuleEmployee: vi.fn(async (..._args: unknown[]) => ({ id: 12, record: RECORD }) as { id: number; record: Uint8Array | null } | null),
  rotateVeinModuleRecord: vi.fn(async (..._args: unknown[]) => false),
  // 照合のときに当たった枠の覚えを確かめて書き直す (Refs ippoan/alc-app#813)。中身は utils/vein-module.test.ts
  relearnOnHit: vi.fn(async (..._args: unknown[]) => {}),
  // 管理者がこの端末で記録の一部を外した人か (既定は誰もいない)
  isVeinRecordTrimmed: vi.fn((_id: string) => false),
  // 免許証を読んだ時点で社員を引いておく (Refs ippoan/alc-app#813)
  warmVeinEmployee: vi.fn(),
  // 照合の記録に付ける画面の名前 (Refs ippoan/alc-app#953)
  setVeinMatchScreen: vi.fn(),
}))
/** 1:N の照合が当たった回に onAuthLog へ渡す認証ログの件 (null なら渡さない = 送らないテナント) */
const anyone = vi.hoisted(() => ({ authLog: null as null | { employeeId: string; match: unknown }, touched: null as null | { employeeId: string; slotId: number } }))
// 不一致のやり直し (retryOnVeinMiss) は本物を使う
vi.mock('~/utils/vein-module', async (importOriginal) => {
  const { retryOnVeinMiss, VeinModuleExcludedError } = await importOriginal<typeof import('~/utils/vein-module')>()
  return {
    retryOnVeinMiss,
    VeinModuleExcludedError,
    // 1:N の照合は、認証ログを送らないテナントの形 (普通の照合を、不一致なら 1 回やり直す)。送る形は utils/vein-module.test.ts
    // 送るテナントの形は、当たった回に anyone.authLog を onAuthLog へ渡すだけ
    // 覚えに書いた回の形は、anyone.touched を onStudyTouched へ渡すだけ
    identifyVeinModuleAnyone: async (port: { identify: (onAgain?: () => void) => Promise<number | null> }, onAgain?: () => void, onRetry?: () => void | Promise<void>, _scope?: unknown, onAuthLog?: (employeeId: string, match: unknown) => void, onStudyTouched?: (employeeId: string, slotId: number) => void) => {
      const id = await retryOnVeinMiss(() => port.identify(onAgain), id => id === null, onRetry)
      if (id !== null && anyone.authLog) onAuthLog?.(anyone.authLog.employeeId, anyone.authLog.match)
      if (anyone.touched) onStudyTouched?.(anyone.touched.employeeId, anyone.touched.slotId)
      return id
    },
    ...mod,
  }
})
const ident = vi.hoisted(() => ({
  identifyVeinEmployee: vi.fn(),
  syncVeinTemplates: vi.fn(async () => true),
  VEIN_TEMPLATE_SYNC_INTERVAL_MS: 600_000,
}))
vi.mock('~/utils/vein-identify', () => ident)
// 手入れの預け先 (中身は utils/vein-tend-queue.test.ts)
const tend = vi.hoisted(() => ({ enqueueVeinTend: vi.fn() }))
vi.mock('~/utils/vein-tend-queue', () => tend)

const EMP = { id: 'emp-test-1', name: 'テスト太郎', role: ['driver'] }

let useVeinEmployeeIdentify: typeof import('~/composables/useVeinEmployeeIdentify').useVeinEmployeeIdentify

function setup(over: Partial<Parameters<typeof useVeinEmployeeIdentify>[0]> = {}) {
  const opts = {
    missMessage: '一致しません',
    pendingMessage: (name: string | null) => `${name ?? 'この人'}は未承認`,
    onEmployee: vi.fn((): string | null => null),
    isIdle: vi.fn(() => true),
    onStart: vi.fn(),
    ...over,
  }
  const [api, app] = withSetup(() => useVeinEmployeeIdentify(opts))
  return { api, app, opts }
}

describe('useVeinEmployeeIdentify', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    connected.value = true
    fingerCb = null
    autoCb = null
    vein.hasPendingRequest.mockReturnValue(false)
    vein.msSinceActivity.mockReturnValue(60_000)
    vein.auto.on.mockResolvedValue(true)
    vein.auto.remainingMs.mockReturnValue(0)
    vein.auto.supported.mockReturnValue(true)
    vein.auto.held.mockReturnValue(false)
    vein.auto.waitResult.mockResolvedValue(13)
    vein.isSupported = true
    mod.usesVeinModule.mockReturnValue(true)
    mod.isVeinRecordTrimmed.mockReturnValue(false)
    mod.identifyVeinModuleEmployee.mockResolvedValue({ kind: 'hit', employee: EMP })
    ident.identifyVeinEmployee.mockResolvedValue({ kind: 'hit', employee: EMP })
    vein.identify.mockResolvedValue(12)
    vein.cancelIdentify.mockReturnValue(true)
    lastMatch.value = null
    anyone.authLog = null
    anyone.touched = null
    vi.resetModules()
    useVeinEmployeeIdentify = (await import('~/composables/useVeinEmployeeIdentify')).useVeinEmployeeIdentify
  })

  it('mount で機体につなぎ、写しを同期する (モジュールの構成は機体も揃える)', () => {
    const { app } = setup()
    expect(vein.connect).toHaveBeenCalledTimes(1)
    expect(ident.syncVeinTemplates).toHaveBeenCalledWith({ module: vein })
    app.unmount()
  })

  it('モジュールを使わない構成は機体を渡さずに同期する。sync は呼び手の条件を渡す', () => {
    mod.usesVeinModule.mockReturnValue(false)
    const { api, app } = setup()
    expect(ident.syncVeinTemplates).toHaveBeenCalledWith({ module: undefined })
    void api.sync({ ifOlderThanMs: 5 })
    expect(ident.syncVeinTemplates).toHaveBeenLastCalledWith({ ifOlderThanMs: 5, module: undefined })
    app.unmount()
  })

  it('鍵の種類を渡すと、同期と当たった人の照会をその鍵で行う', async () => {
    const { api, app } = setup({ scope: 'manager-device' })
    expect(ident.syncVeinTemplates).toHaveBeenCalledWith({ module: vein, scope: 'manager-device' })
    await api.identify()
    expect(mod.identifyVeinModuleEmployee).toHaveBeenCalledWith(12, 'manager-device')
    app.unmount()
  })

  it('つながったときだけ、古ければ同期し直す', async () => {
    connected.value = false
    const { app } = setup()
    ident.syncVeinTemplates.mockClear()
    connected.value = true
    await nextTick()
    expect(ident.syncVeinTemplates).toHaveBeenCalledWith({ ifOlderThanMs: 600_000, module: vein })
    connected.value = false
    await nextTick()
    expect(ident.syncVeinTemplates).toHaveBeenCalledTimes(1)
    app.unmount()
  })

  it('★ モジュールが不一致なら 1 回だけ自動でやり直す (again が立つ)。2 回とも不一致なら不一致', async () => {
    vein.identify.mockResolvedValueOnce(null).mockResolvedValueOnce(12)
    const { api, app, opts } = setup()
    await api.identify()
    expect(vein.identify).toHaveBeenCalledTimes(2)
    expect(api.again.value).toBe(true)
    // やり直しの前に機器でも「もう一度置いて」を鳴らす (黙って待つと止まったように見える)
    expect(vein.say).toHaveBeenCalledWith('AGAIN')
    expect(mod.identifyVeinModuleEmployee).toHaveBeenCalledWith(12, undefined)
    expect(opts.onEmployee).toHaveBeenCalledWith(EMP, null)
    vein.identify.mockClear()
    vein.identify.mockResolvedValue(null)
    mod.identifyVeinModuleEmployee.mockResolvedValue({ kind: 'miss' })
    await api.identify()
    expect(vein.identify).toHaveBeenCalledTimes(2)
    expect(mod.identifyVeinModuleEmployee).toHaveBeenLastCalledWith(null, undefined)
    app.unmount()
  })

  it('モジュールで照合し、特定できた人を渡す。撮り直しの合図で again が立つ', async () => {
    vein.identify.mockImplementationOnce(async (onAgain) => { onAgain?.(); return 12 })
    const { api, app, opts } = setup()
    await api.identify()
    expect(opts.onStart).toHaveBeenCalledTimes(1)
    expect(vein.say).toHaveBeenCalledWith('PLACE')
    expect(mod.identifyVeinModuleEmployee).toHaveBeenCalledWith(12, undefined)
    expect(opts.onEmployee).toHaveBeenCalledWith(EMP, null)
    expect(api.again.value).toBe(true)
    expect(api.error.value).toBeNull()
    expect(api.busy.value).toBe(false)
    expect(vein.say).not.toHaveBeenCalledWith('FAILED')
    app.unmount()
  })

  it('★ 1:N で承認済みの枠に当たった回の認証ログは「認証ログだけ」の仕事として手入れに預ける (Refs ippoan/alc-app#813)', async () => {
    const match = { id: 13, record: null, studyIndex: 3, authLog: { studyIndex: 3 } }
    anyone.authLog = { employeeId: 'emp-9', match }
    const { api, app } = setup({ scope: 'manager-device' })
    await api.identify()
    expect(tend.enqueueVeinTend).toHaveBeenCalledWith({ employeeId: 'emp-9', match, rotate: false, others: new Set(), authLogs: [match.authLog], authLogOnly: true, pruneStudy: true, scope: 'manager-device' })
    app.unmount()
  })

  it('★ 1:N でモジュールが覚えに書いた枠 (不一致の回も) は、持ち主の指でない覚えを消す仕事として手入れに預ける', async () => {
    anyone.touched = { employeeId: 'emp-9', slotId: 15 }
    vein.identify.mockResolvedValue(null)
    const { api, app } = setup({ scope: 'manager-device' })
    await api.identify()
    expect(tend.enqueueVeinTend).toHaveBeenCalledWith({ employeeId: 'emp-9', match: { id: 15, record: null }, rotate: false, others: new Set(), authLogOnly: true, pruneStudy: true, scope: 'manager-device' })
    app.unmount()
  })

  it('照合の区間ごとの時間を PC VEIN T で残す (1:N は read / lookup / next)', async () => {
    const { snapshotVeinLines } = await import('~/utils/vein-line-log')
    vein.identify.mockResolvedValueOnce(12)
    const { api, app } = setup()
    await api.identify()
    expect(snapshotVeinLines()).toMatch(/PC VEIN T anyone read=\d+ lookup=\d+ next=\d+/)
    app.unmount()
  })

  it('モジュールの照合がどの層で当たったか (via) を onEmployee の第 2 引数に渡す。古い構成では前の照合の値を渡さない', async () => {
    vein.identify.mockImplementationOnce(async () => { lastMatch.value = { via: 'FP' }; return 12 })
    const a = setup()
    await a.api.identify()
    expect(a.opts.onEmployee).toHaveBeenCalledWith(EMP, 'FP')
    a.app.unmount()
    mod.usesVeinModule.mockReturnValue(false)
    const b = setup()
    await b.api.identify()
    expect(b.opts.onEmployee).toHaveBeenCalledWith(EMP, null)
    b.app.unmount()
  })

  it('照合の開始を、どの画面かの印つきで [vein] に残す (印が無ければ -)', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const a = setup({ label: 'kiosk' })
    await a.api.identify()
    expect(info).toHaveBeenCalledWith('[vein] 照合開始 screen=kiosk prompt=true')
    // 照合の記録 (screen) にも同じ印を付ける (Refs ippoan/alc-app#953)
    expect(mod.setVeinMatchScreen).toHaveBeenLastCalledWith('kiosk')
    a.app.unmount()
    const b = setup()
    await b.api.identify({ prompt: false })
    expect(info).toHaveBeenCalledWith('[vein] 照合開始 screen=- prompt=false')
    expect(mod.setVeinMatchScreen).toHaveBeenLastCalledWith(null)
    b.app.unmount()
    info.mockRestore()
  })

  it('古い構成は特徴量を読んで照合する。prompt: false なら「指を置いて」を鳴らさない', async () => {
    mod.usesVeinModule.mockReturnValue(false)
    const { api, app, opts } = setup({ onStart: undefined })
    await api.identify({ prompt: false })
    expect(vein.say).not.toHaveBeenCalled()
    expect(vein.capture).toHaveBeenCalledTimes(1)
    expect(ident.identifyVeinEmployee).toHaveBeenCalledWith('abcd')
    expect(opts.onEmployee).toHaveBeenCalledWith(EMP, null)
    app.unmount()
  })

  it.each([
    [{ kind: 'miss' }, '一致しません'],
    [{ kind: 'pending', employeeId: 'x', name: 'テスト花子' }, 'テスト花子は未承認'],
    [{ kind: 'pending', employeeId: 'x', name: null }, 'この人は未承認'],
    [{ kind: 'error', message: '照合データが古い' }, '照合データが古い'],
  ])('進めなかった結果 %o は理由を出して失敗の案内を鳴らす', async (outcome, message) => {
    mod.identifyVeinModuleEmployee.mockResolvedValueOnce(outcome)
    const { api, app, opts } = setup()
    await api.identify()
    expect(api.error.value).toBe(message)
    expect(opts.onEmployee).not.toHaveBeenCalled()
    expect(vein.say).toHaveBeenLastCalledWith('FAILED')
    app.unmount()
  })

  it('承認待ちで当たったとき onPending があれば pendingMessage の代わりに呼び、層を渡す。null なら理由を出さない (Refs ippoan/alc-app#738)', async () => {
    mod.identifyVeinModuleEmployee.mockResolvedValueOnce({ kind: 'pending', employeeId: 'emp-test-2', name: 'テスト花子' })
    vein.identify.mockImplementationOnce(async () => { lastMatch.value = { via: 'FV' }; return 12 })
    const onPending = vi.fn((): string | null => null)
    const { api, app, opts } = setup({ onPending })
    await api.identify()
    expect(onPending).toHaveBeenCalledWith('emp-test-2', 'テスト花子', 'FV')
    expect(api.error.value).toBeNull()
    expect(opts.onEmployee).not.toHaveBeenCalled()
    expect(vein.say).not.toHaveBeenCalledWith('FAILED')
    app.unmount()
  })

  it('onPending が理由を返せば、それを出して失敗の案内を鳴らす', async () => {
    mod.identifyVeinModuleEmployee.mockResolvedValueOnce({ kind: 'pending', employeeId: 'emp-test-2', name: null })
    const { api, app } = setup({ onPending: async () => '別の人の承認待ち' })
    await api.identify()
    expect(api.error.value).toBe('別の人の承認待ち')
    expect(vein.say).toHaveBeenLastCalledWith('FAILED')
    app.unmount()
  })

  it('読み取りの失敗は理由を出す。失敗の案内が鳴らせなくても落ちない', async () => {
    vein.identify.mockRejectedValueOnce(new Error('NO_MODULE'))
    vein.say.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('NO_SPEAKER'))
    const { api, app } = setup()
    await api.identify()
    expect(api.error.value).toBe('指静脈を読み取れませんでした (NO_MODULE)')
    expect(api.busy.value).toBe(false)
    app.unmount()
  })

  describe('機器の失敗の通知 (onDeviceError)', () => {
    it('★ 読み取り・用意の失敗は onDeviceError に渡す (1:N と 1:1 のどちらでも)', async () => {
      const onDeviceError = vi.fn()
      const { api, app } = setup({ onDeviceError })
      vein.identify.mockRejectedValueOnce(new Error('NO_MODULE'))
      await api.identify()
      expect(onDeviceError).toHaveBeenLastCalledWith('NO_MODULE')
      app.unmount()

      const { api: api2, app: app2 } = setup({ onDeviceError, expectedEmployeeId: () => 'emp-test-1' })
      mod.prepareVeinModuleRecord.mockRejectedValueOnce(new Error('WRITE_SEQ'))
      await api2.identify()
      expect(onDeviceError).toHaveBeenLastCalledWith('WRITE_SEQ')
      mod.matchVeinModuleEmployee.mockRejectedValueOnce(new Error('READ_FAIL'))
      await api2.identify()
      expect(onDeviceError).toHaveBeenLastCalledWith('READ_FAIL')
      expect(onDeviceError).toHaveBeenCalledTimes(3)
      app2.unmount()
    })

    it('★ 指を置かなかった (NO_FINGER)・置き直しの不一致 (RETAKE) は利用者側のことなので通知しない', async () => {
      const onDeviceError = vi.fn()
      const { api, app } = setup({ onDeviceError })
      vein.identify.mockRejectedValueOnce(new Error('NO_FINGER'))
      await api.identify()
      vein.identify.mockRejectedValueOnce(new Error('RETAKE'))
      await api.identify()
      expect(onDeviceError).not.toHaveBeenCalled()
      // 画面の理由は従来どおり出る
      expect(api.error.value).toBe('指静脈を読み取れませんでした (RETAKE)')
      app.unmount()
    })

    it('★ 静脈が写らない (RC=11)・同じ指でない (RC=09) は故障に数えず、指を抜いて置き直す案内を出す。FAILED は鳴らす (1:N と 1:1。Refs ippoan/alc-app-s3#390)', async () => {
      const onDeviceError = vi.fn()
      const { api, app } = setup({ onDeviceError })
      vein.identify.mockRejectedValueOnce(new Error('RC=11'))
      await api.identify()
      expect(api.error.value).toBe('一度指を抜いてから、奥まで置き直してください')
      expect(vein.say).toHaveBeenLastCalledWith('FAILED')
      app.unmount()

      const { api: api2, app: app2 } = setup({ onDeviceError, expectedEmployeeId: () => 'emp-test-1' })
      mod.matchVeinModuleEmployee.mockRejectedValueOnce(new Error('RC=09'))
      await api2.identify()
      expect(api2.error.value).toBe('一度指を抜いてから、奥まで置き直してください')
      // ほかの RC は今までどおり機器の失敗
      mod.matchVeinModuleEmployee.mockRejectedValueOnce(new Error('RC=0B'))
      await api2.identify()
      expect(api2.error.value).toBe('指静脈を読み取れませんでした (RC=0B)')
      expect(onDeviceError).toHaveBeenCalledTimes(1)
      expect(onDeviceError).toHaveBeenCalledWith('RC=0B')
      app2.unmount()
    })

    it('不一致・未承認・別人は機器の失敗ではない。onDeviceError が無くても落ちない', async () => {
      const onDeviceError = vi.fn()
      const { api, app } = setup({ onDeviceError })
      mod.identifyVeinModuleEmployee.mockResolvedValueOnce({ kind: 'miss' })
      await api.identify()
      expect(onDeviceError).not.toHaveBeenCalled()
      app.unmount()

      const plain = setup()
      vein.identify.mockRejectedValueOnce(new Error('NO_MODULE'))
      await plain.api.identify()
      expect(plain.api.error.value).toBe('指静脈を読み取れませんでした (NO_MODULE)')
      plain.app.unmount()
    })
  })

  it('特定した人を画面が通さなかったときは、その理由を出す', async () => {
    const { api, app } = setup({ onEmployee: async () => '権限がありません' })
    await api.identify()
    expect(api.error.value).toBe('権限がありません')
    app.unmount()
  })

  it('繋がっていない・Web Serial が無い・読み取り中なら何もしない', async () => {
    const { api, app, opts } = setup()
    connected.value = false
    await api.identify()
    connected.value = true
    api.busy.value = true
    await api.identify()
    expect(opts.onStart).not.toHaveBeenCalled()
    expect(vein.identify).not.toHaveBeenCalled()
    app.unmount()

    vein.isSupported = false
    const other = setup()
    expect(other.api.ready.value).toBe(false)
    await other.api.identify()
    expect(vein.identify).not.toHaveBeenCalled()
    other.app.unmount()
  })

  it('指が置かれた合図は、待機中のときだけ「指を置いて」なしで照合を始める。unmount で外す', async () => {
    const isIdle = vi.fn(() => false)
    const { app } = setup({ isIdle })
    fingerCb!()
    await nextTick()
    expect(vein.identify).not.toHaveBeenCalled()

    isIdle.mockReturnValue(true)
    fingerCb!()
    await vi.waitFor(() => expect(vein.identify).toHaveBeenCalledTimes(1))
    expect(vein.say).not.toHaveBeenCalledWith('PLACE')

    // 遠隔の試験の照合中は始めない
    vein.auto.held.mockReturnValue(true)
    fingerCb!()
    await nextTick()
    expect(vein.identify).toHaveBeenCalledTimes(1)

    app.unmount()
    expect(stopFinger).toHaveBeenCalledTimes(1)
    expect(stopAuto).toHaveBeenCalledTimes(1)
  })

  describe('待機中の照合をファームに任せる (VEIN AUTO、Refs ippoan/alc-app#813)', () => {
    beforeEach(() => { vi.useFakeTimers() })
    afterEach(() => { vi.useRealTimers() })

    it('★ 待機中だけ AUTO を有効にし、期限の半分で送り直し、待機を抜けたら切る', async () => {
      const isIdle = vi.fn(() => true)
      const { app } = setup({ isIdle })
      expect(vein.auto.on).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1000)
      expect(vein.auto.on).toHaveBeenCalledExactlyOnceWith(120)
      // 期限の半分より多く残っていれば送らない
      vein.auto.remainingMs.mockReturnValue(61_000)
      await vi.advanceTimersByTimeAsync(1000)
      expect(vein.auto.on).toHaveBeenCalledTimes(1)
      // 半分を切ったら送り直す (ほかの命令で切れた = 残りが無いときも同じ)
      vein.auto.remainingMs.mockReturnValue(60_000)
      await vi.advanceTimersByTimeAsync(1000)
      expect(vein.auto.on).toHaveBeenCalledTimes(2)
      // 待機を抜けたら 1 回だけ切る
      isIdle.mockReturnValue(false)
      await vi.advanceTimersByTimeAsync(2000)
      expect(vein.auto.stop).toHaveBeenCalledTimes(1)
      app.unmount()
      expect(vein.auto.stop).toHaveBeenCalledTimes(1)
    })

    it('送り直しは、ほかの要求の応答待ちと、要求・応答・指の合図の直後は待つ。送れなければ次の見直しで送る', async () => {
      const { app } = setup()
      vein.hasPendingRequest.mockReturnValue(true)
      await vi.advanceTimersByTimeAsync(1000)
      vein.hasPendingRequest.mockReturnValue(false)
      vein.msSinceActivity.mockReturnValue(1000)
      await vi.advanceTimersByTimeAsync(1000)
      expect(vein.auto.on).not.toHaveBeenCalled()
      vein.msSinceActivity.mockReturnValue(1500)
      vein.auto.on.mockRejectedValueOnce(new Error('既に応答待ち'))
      await vi.advanceTimersByTimeAsync(1000)
      // 送っている途中は重ねて送らない
      let answer!: (on: boolean) => void
      vein.auto.on.mockImplementationOnce(() => new Promise((r) => { answer = r }))
      await vi.advanceTimersByTimeAsync(2000)
      expect(vein.auto.on).toHaveBeenCalledTimes(2)
      answer(true)
      await nextTick()
      // 送れた回の後に離れたので切る
      app.unmount()
      expect(vein.auto.stop).toHaveBeenCalledTimes(1)
    })

    it('★ 古いファーム (AUTO に ERR) は有効にしたことにせず、このページの間は送らない', async () => {
      vein.auto.on.mockResolvedValue(false)
      const isIdle = vi.fn(() => true)
      const { app } = setup({ isIdle })
      await vi.advanceTimersByTimeAsync(1000)
      vein.auto.supported.mockReturnValue(false)
      await vi.advanceTimersByTimeAsync(3000)
      expect(vein.auto.on).toHaveBeenCalledTimes(1)
      isIdle.mockReturnValue(false)
      await vi.advanceTimersByTimeAsync(1000)
      app.unmount()
      expect(vein.auto.stop).not.toHaveBeenCalled()
      // 指の合図は今までどおり画面から照合する
      isIdle.mockReturnValue(true)
      const b = setup()
      fingerCb!()
      await vi.waitFor(() => expect(vein.identify).toHaveBeenCalledTimes(1))
      expect(vein.auto.waitResult).not.toHaveBeenCalled()
      b.app.unmount()
    })

    it.each([
      ['本人が決まっている照合', () => setup({ expectedEmployeeId: () => 'emp-test-1' })],
      ['モジュールを使わない構成', () => { mod.usesVeinModule.mockReturnValue(false); return setup() }],
      ['遠隔の試験の照合中', () => { vein.auto.held.mockReturnValue(true); return setup() }],
      ['つながっていない', () => { connected.value = false; return setup() }],
    ])('%s は AUTO を有効にしない', async (_label, make) => {
      const { app } = make()
      await vi.advanceTimersByTimeAsync(3000)
      expect(vein.auto.on).not.toHaveBeenCalled()
      app.unmount()
    })

    it('切断の後は切らない (ファームの AUTO は切断で切れている)', async () => {
      const isIdle = vi.fn(() => true)
      const { app } = setup({ isIdle })
      await vi.advanceTimersByTimeAsync(1000)
      connected.value = false
      await nextTick()
      await vi.advanceTimersByTimeAsync(1000)
      app.unmount()
      expect(vein.auto.stop).not.toHaveBeenCalled()
    })

    it('★ 本人が決まった瞬間 (免許証・社員番号) に、次の見直しを待たずに AUTO を切る', async () => {
      const expected = ref<string | null>(null)
      const { app } = setup({ expectedEmployeeId: () => expected.value })
      await vi.advanceTimersByTimeAsync(1000)
      expect(vein.auto.on).toHaveBeenCalledTimes(1)
      expected.value = 'emp-test-1'
      expect(vein.auto.stop).toHaveBeenCalledTimes(1)
      // 1:1 の間は送り直さない。切ったので離れるときにも切らない
      await vi.advanceTimersByTimeAsync(3000)
      expect(vein.auto.on).toHaveBeenCalledTimes(1)
      expected.value = null
      app.unmount()
      expect(vein.auto.stop).toHaveBeenCalledTimes(1)
    })

    it('★ AUTO の結果が短い上限の間に来なければ (ファームの AUTO が切れていた)、画面から照合する今の経路へ落とす', async () => {
      const { VEIN_AUTO_NO_RESULT } = await import('~/composables/useVeinSerial')
      vein.auto.remainingMs.mockReturnValue(100_000)
      vein.auto.waitResult.mockRejectedValueOnce(new Error(VEIN_AUTO_NO_RESULT))
      const { app, opts } = setup()
      fingerCb!()
      await vi.waitFor(() => expect(opts.onEmployee).toHaveBeenCalledWith(EMP, null))
      expect(vein.identify).toHaveBeenCalledTimes(1)
      expect(mod.identifyVeinModuleEmployee).toHaveBeenCalledWith(12, undefined)
      const { snapshotVeinLines } = await import('~/utils/vein-line-log')
      expect(snapshotVeinLines()).toContain('PC VEIN AUTO NO_RESULT')
      app.unmount()
    })

    it('★ AUTO が有効なら、指の合図では命令を送らずにファームの結果を待ち、それを 1 回目として人を特定する', async () => {
      vein.auto.remainingMs.mockReturnValue(100_000)
      const { api, app, opts } = setup()
      let resolve!: (id: number | null) => void
      vein.auto.waitResult.mockImplementationOnce((onAgain?: () => void) => {
        onAgain?.()
        return new Promise((r) => { resolve = r })
      })
      fingerCb!()
      await nextTick()
      // 待っている間は読み取り中 (AUTO を送り直さない・切らない)
      expect(api.busy.value).toBe(true)
      expect(api.again.value).toBe(true)
      expect(opts.onStart).toHaveBeenCalledTimes(1)
      vein.auto.remainingMs.mockReturnValue(0)
      await vi.advanceTimersByTimeAsync(2000)
      expect(vein.auto.on).not.toHaveBeenCalled()
      expect(vein.auto.stop).not.toHaveBeenCalled()
      resolve(13)
      await vi.waitFor(() => expect(opts.onEmployee).toHaveBeenCalledWith(EMP, null))
      expect(mod.identifyVeinModuleEmployee).toHaveBeenCalledWith(13, undefined)
      expect(vein.identify).not.toHaveBeenCalled()
      expect(vein.say).not.toHaveBeenCalledWith('PLACE')
      expect(api.busy.value).toBe(false)
      app.unmount()
    })

    it('★ AUTO の結果が不一致なら、2 回目は画面から照合の命令を送る (もう一度の案内つき)', async () => {
      vein.auto.remainingMs.mockReturnValue(100_000)
      vein.auto.waitResult.mockResolvedValueOnce(null)
      const { app, opts } = setup()
      fingerCb!()
      await vi.waitFor(() => expect(opts.onEmployee).toHaveBeenCalledWith(EMP, null))
      expect(vein.say).toHaveBeenCalledWith('AGAIN')
      expect(vein.identify).toHaveBeenCalledTimes(1)
      expect(mod.identifyVeinModuleEmployee).toHaveBeenCalledWith(12, undefined)
      app.unmount()
    })

    it('★ AUTO で承認済みの枠に当たった回の認証ログを、手入れに預ける', async () => {
      const match = { id: 13, record: null, studyIndex: 4, authLog: { studyIndex: 4 } }
      anyone.authLog = { employeeId: 'emp-9', match }
      vein.auto.remainingMs.mockReturnValue(100_000)
      const { app } = setup()
      fingerCb!()
      await vi.waitFor(() => expect(tend.enqueueVeinTend).toHaveBeenCalledWith(expect.objectContaining({ employeeId: 'emp-9', match, authLogOnly: true })))
      app.unmount()
    })

    it('AUTO の失敗 (ERR・結果が来ない) は読み取りの失敗として出す', async () => {
      vein.auto.remainingMs.mockReturnValue(100_000)
      vein.auto.waitResult.mockRejectedValueOnce(new Error('TIMEOUT'))
      const onDeviceError = vi.fn()
      const { api, app } = setup({ onDeviceError })
      fingerCb!()
      await vi.waitFor(() => expect(api.error.value).toBe('指静脈を読み取れませんでした (TIMEOUT)'))
      expect(onDeviceError).toHaveBeenCalledWith('TIMEOUT')
      expect(vein.say).toHaveBeenCalledWith('FAILED')
      app.unmount()
    })

    it('★ 指の合図が届かずに AUTO の結果だけが来たら、その結果で照合を始める (待機中だけ)', async () => {
      const isIdle = vi.fn(() => false)
      const { api, app, opts } = setup({ isIdle })
      autoCb!({ kind: 'result', id: 13 })
      await nextTick()
      expect(opts.onStart).not.toHaveBeenCalled()
      isIdle.mockReturnValue(true)
      vein.auto.held.mockReturnValue(true)
      autoCb!({ kind: 'result', id: 13 })
      await nextTick()
      expect(opts.onStart).not.toHaveBeenCalled()
      vein.auto.held.mockReturnValue(false)
      autoCb!({ kind: 'result', id: 13 })
      await vi.waitFor(() => expect(opts.onEmployee).toHaveBeenCalledWith(EMP, null))
      expect(mod.identifyVeinModuleEmployee).toHaveBeenCalledWith(13, undefined)
      expect(vein.identify).not.toHaveBeenCalled()
      autoCb!({ kind: 'error', reason: 'NO_MODULE' })
      await vi.waitFor(() => expect(api.error.value).toBe('指静脈を読み取れませんでした (NO_MODULE)'))
      app.unmount()
    })
  })

  describe('本人が先に決まっている (expectedEmployeeId、Refs ippoan/alc-app-s3#352)', () => {
    it('★ その人をモジュールに用意して 1:1 で照合する。指の合図からなら「指を置いて」を鳴らさない', async () => {
      const { api, app, opts } = setup({ expectedEmployeeId: () => 'emp-test-1', scope: 'manager-device' })
      fingerCb?.()
      await vi.waitFor(() => expect(opts.onEmployee).toHaveBeenCalledWith(EMP, null))
      expect(mod.prepareVeinModuleRecord).toHaveBeenCalledWith(vein, 'emp-test-1', 'manager-device')
      // VEIN VERIFY <id> は使わない (指定と違う ID に当たっても成功を返すため)。1:N で本人の枠か確かめる
      expect(mod.matchVeinModuleEmployee).toHaveBeenCalledWith(vein, 'emp-test-1', expect.any(Function), expect.any(Function), 'manager-device', expect.any(Function))
      expect(vein.verify).not.toHaveBeenCalled()
      expect(mod.identifyVeinModuleEmployee).toHaveBeenCalledWith(12, 'manager-device')
      expect(vein.say).not.toHaveBeenCalledWith('PLACE')
      expect(api.error.value).toBeNull()
      app.unmount()
    })

    it('記録が無ければ、noRecordMessage が無い画面は missMessage を出す', async () => {
      mod.prepareVeinModuleRecord.mockResolvedValueOnce(null)
      const { api, app } = setup({ expectedEmployeeId: () => 'emp-test-1' })
      await api.identify()
      expect(mod.matchVeinModuleEmployee).not.toHaveBeenCalled()
      expect(api.error.value).toBe('一致しません')
      app.unmount()
    })

    it('★ 本人の枠に当たらなければ (他人・不一致) 不一致。入れ替えない', async () => {
      const { snapshotVeinLines } = await import('~/utils/vein-line-log')
      mod.matchVeinModuleEmployee.mockResolvedValueOnce(null)
      const { api, app, opts } = setup({ expectedEmployeeId: () => 'emp-test-1' })
      await api.identify()
      expect(snapshotVeinLines()).toMatch(/PC VEIN T expected prep=\d+ read=\d+$/m)
      expect(api.error.value).toBe('一致しません')
      expect(opts.onEmployee).not.toHaveBeenCalled()
      expect(mod.rotateVeinModuleRecord).not.toHaveBeenCalled()
      expect(vein.say).toHaveBeenCalledWith('FAILED')
      app.unmount()
    })

    it('既定 (端末設定で入れ替えを選んでいない) は、通っても入れ替えずに診断ログに残す', async () => {
      const { snapshotVeinLines } = await import('~/utils/vein-line-log')
      const { api, app, opts } = setup({ expectedEmployeeId: () => 'emp-test-1', scope: 'manager-device' })
      await api.identify()
      expect(opts.onEmployee).toHaveBeenCalled()
      expect(mod.rotateVeinModuleRecord).not.toHaveBeenCalled()
      expect(snapshotVeinLines()).toContain('PC VEIN ROTATE OFF 12')
      expect(snapshotVeinLines()).toMatch(/PC VEIN T expected prep=\d+ read=\d+ lookup=\d+ next=\d+/)
      app.unmount()
    })

    it('★ 端末設定で入れ替えを選んでいれば、通ったら人を渡してから、入れ替えを含む手入れを預ける (画面は待たない。回すのは VeinFleetHost)', async () => {
      localStorage.setItem('alc-vein-rotate', '1')
      const order: string[] = []
      tend.enqueueVeinTend.mockImplementationOnce(() => { order.push('enqueue') })
      lastMatch.value = { via: 'FP' }
      const { api, app, opts } = setup({ expectedEmployeeId: () => 'emp-test-1', scope: 'manager-device' })
      opts.onEmployee.mockImplementationOnce(() => { order.push('onEmployee'); return null })
      await api.identify()
      expect(opts.onEmployee).toHaveBeenCalledWith(EMP, 'FP')
      expect(tend.enqueueVeinTend).toHaveBeenCalledWith({ employeeId: 'emp-test-1', match: { id: 12, record: RECORD }, rotate: true, others: new Set(), authLogs: [], scope: 'manager-device' })
      expect(order).toEqual(['onEmployee', 'enqueue'])
      // 照合の中では手入れを走らせない
      expect(mod.rotateVeinModuleRecord).not.toHaveBeenCalled()
      expect(mod.relearnOnHit).not.toHaveBeenCalled()
      expect(api.busy.value).toBe(false)
      expect(api.error.value).toBeNull()
      app.unmount()
      localStorage.removeItem('alc-vein-rotate')
    })

    describe('照合のときの覚えの手入れを預ける (Refs ippoan/alc-app#813)', () => {
      /** matchVeinModuleEmployee の onOther に他人の枠を渡してから結果を返す */
      function matchWithOthers(others: number[], result: { id: number; record: Uint8Array | null } | null | Error) {
        mod.matchVeinModuleEmployee.mockImplementationOnce(async (...args: unknown[]) => {
          const onOther = args[5] as (id: number) => void
          for (const id of others) onOther(id)
          if (result instanceof Error) throw result
          return result
        })
      }

      it('★ 入れ替えの設定に関係なく、通ったら当たった枠の手入れを預ける (入れ替えなし)', async () => {
        const { api, app } = setup({ expectedEmployeeId: () => 'emp-test-1', scope: 'manager-device' })
        await api.identify()
        expect(tend.enqueueVeinTend).toHaveBeenCalledWith({ employeeId: 'emp-test-1', match: { id: 12, record: RECORD }, rotate: false, others: new Set(), authLogs: [], scope: 'manager-device' })
        app.unmount()
      })

      it('★ 素の照合で通った回の認証ログの件も手入れに預ける (覚えから送る。照合の直後には読まない)', async () => {
        const authLog = { studyIndex: 3, module: { result: 'IDENTIFIED', slot: 12, hit: 'self', score: 70, thresholds: null }, captured_at: 't', firmware: null, generation: 0 }
        const match = { id: 12, record: null, studyIndex: 3, authLog }
        mod.matchVeinModuleEmployee.mockResolvedValueOnce(match as never)
        const { api, app } = setup({ expectedEmployeeId: () => 'emp-test-1' })
        await api.identify()
        expect(tend.enqueueVeinTend).toHaveBeenCalledWith({ employeeId: 'emp-test-1', match, rotate: false, others: new Set(), authLogs: [authLog], scope: undefined })
        app.unmount()
      })

      it('★ 他人の枠に当たった回は、通らなくてもその枠を預ける', async () => {
        const { api, app } = setup({ expectedEmployeeId: () => 'emp-test-1' })
        matchWithOthers([13], null)
        await api.identify()
        expect(api.error.value).toBe('一致しません')
        expect(tend.enqueueVeinTend).toHaveBeenCalledWith({ employeeId: 'emp-test-1', match: null, rotate: false, others: new Set([13]), authLogs: [], scope: undefined })
        app.unmount()
      })

      it('読み取りに失敗しても、それまでに当たった他人の枠は預ける', async () => {
        const { api, app } = setup({ expectedEmployeeId: () => 'emp-test-1' })
        matchWithOthers([14], new Error('TIMEOUT'))
        await api.identify()
        expect(api.error.value).toBe('指静脈を読み取れませんでした (TIMEOUT)')
        expect(tend.enqueueVeinTend).toHaveBeenCalledWith({ employeeId: 'emp-test-1', match: null, rotate: false, others: new Set([14]), authLogs: [], scope: undefined })
        app.unmount()
      })
    })

    it('★ この端末で管理者に外されていたら「登録し直してください」。照合せず、機器の失敗として知らせない (Refs ippoan/alc-app#745)', async () => {
      const { VeinModuleExcludedError } = await import('~/utils/vein-module')
      const { VEIN_EXCLUDED_MESSAGE } = await import('~/composables/useVeinEmployeeIdentify')
      const onDeviceError = vi.fn()
      const { api, app } = setup({ expectedEmployeeId: () => 'emp-test-1', onDeviceError })
      mod.prepareVeinModuleRecord.mockRejectedValueOnce(new VeinModuleExcludedError('emp-test-1'))
      await api.identify()
      expect(api.error.value).toBe(VEIN_EXCLUDED_MESSAGE)
      expect(VEIN_EXCLUDED_MESSAGE).toBe('指静脈を登録し直してください (この端末の登録は管理者が外しました)')
      expect(mod.matchVeinModuleEmployee).not.toHaveBeenCalled()
      expect(onDeviceError).not.toHaveBeenCalled()
      app.unmount()
    })

    it('★ 記録の一部を管理者が外した人は、照合を通したうえで登録し直しを添える (onEmployee の前に立てる。Refs ippoan/alc-app#745)', async () => {
      const { VEIN_TRIMMED_MESSAGE } = await import('~/composables/useVeinEmployeeIdentify')
      mod.isVeinRecordTrimmed.mockImplementation(id => id === 'emp-test-1')
      let seen: string | null = null
      const { api, app, opts } = setup({ expectedEmployeeId: () => 'emp-test-1', onEmployee: vi.fn((): string | null => { seen = api.reRegister.value; return null }) })
      await api.identify()
      expect(opts.onEmployee).toHaveBeenCalledWith(EMP, null)
      expect(api.error.value).toBeNull()
      expect(seen).toBe(VEIN_TRIMMED_MESSAGE)
      expect(api.reRegister.value).toBe('指静脈を登録し直してください (この端末の登録の一部を管理者が外しました)')
      expect(mod.isVeinRecordTrimmed).toHaveBeenCalledWith('emp-test-1')
      // 次の照合を始めたら下ろす。先へ進めなかった (別の人等) ときも下ろす
      ;(opts.onEmployee as ReturnType<typeof vi.fn>).mockReturnValue('別の人です')
      await api.identify()
      expect(api.reRegister.value).toBeNull()
      expect(api.error.value).toBe('別の人です')
      app.unmount()
    })

    it('用意・照合の失敗は理由を出す。本人の枠に当たっても乗務員を引けなければ、その理由を出して入れ替えない', async () => {
      const { api, app, opts } = setup({ expectedEmployeeId: () => 'emp-test-1' })
      mod.prepareVeinModuleRecord.mockRejectedValueOnce(new Error('WRITE_SEQ'))
      await api.identify()
      expect(api.error.value).toBe('指静脈の記録をこの端末に用意できませんでした (WRITE_SEQ)')
      mod.matchVeinModuleEmployee.mockRejectedValueOnce(new Error('TIMEOUT'))
      await api.identify()
      expect(api.error.value).toBe('指静脈を読み取れませんでした (TIMEOUT)')
      mod.identifyVeinModuleEmployee.mockResolvedValueOnce({ kind: 'error', message: '乗務員の情報が手元にありません' })
      await api.identify()
      expect(api.error.value).toBe('乗務員の情報が手元にありません')
      expect(opts.onEmployee).not.toHaveBeenCalled()
      expect(mod.rotateVeinModuleRecord).not.toHaveBeenCalled()
      app.unmount()
    })

    it('prewrite は先に書き始め、照合はその用意を待って使う。失敗した用意は使い回さない。モジュールを使わない構成は書かない', async () => {
      const { api, app } = setup({ expectedEmployeeId: () => 'emp-test-1', scope: 'manager-device' })
      mod.prepareVeinModuleRecord.mockRejectedValueOnce(new Error('WRITE_SEQ'))
      api.prewrite('emp-test-1')
      // 照合の後に引く社員も先に温める (Refs ippoan/alc-app#813)
      expect(mod.warmVeinEmployee).toHaveBeenCalledWith('emp-test-1', 'manager-device')
      await nextTick()
      await api.identify()
      // 失敗した用意は捨て、照合のときに取り直す
      expect(mod.prepareVeinModuleRecord).toHaveBeenCalledTimes(2)
      expect(api.error.value).toBeNull()
      api.prewrite('emp-test-1')
      await api.identify()
      expect(mod.prepareVeinModuleRecord).toHaveBeenCalledTimes(3)
      mod.usesVeinModule.mockReturnValue(false)
      api.prewrite('emp-test-1')
      expect(mod.prepareVeinModuleRecord).toHaveBeenCalledTimes(3)
      expect(mod.warmVeinEmployee).toHaveBeenCalledTimes(2)
      app.unmount()
    })
  })

  describe('照合を止める (cancel、顔認証で先に通った等。Refs yhonda-ohishi-alc/alc-app#676)', () => {
    /** 照合の応答を外から決める (指を待っている照合) */
    function pendingRead<T>() {
      let resolve!: (v: T) => void
      let reject!: (e: Error) => void
      const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
      return { promise, resolve, reject }
    }

    it('★ 1:1 の照合中に止めると VEIN CANCEL を送り、CANCELED で busy が下りる。理由も FAILED も出さず、機器の失敗にしない', async () => {
      const { snapshotVeinLines } = await import('~/utils/vein-line-log')
      const read = pendingRead<{ id: number; record: Uint8Array | null } | null>()
      mod.matchVeinModuleEmployee.mockImplementationOnce(() => read.promise)
      const onDeviceError = vi.fn()
      const { api, app, opts } = setup({ expectedEmployeeId: () => 'emp-test-1', onDeviceError })
      const run = api.identify()
      await vi.waitFor(() => expect(mod.matchVeinModuleEmployee).toHaveBeenCalled())
      expect(api.busy.value).toBe(true)
      api.cancel()
      expect(vein.cancelIdentify).toHaveBeenCalledTimes(1)
      expect(snapshotVeinLines()).toContain('PC VEIN CANCEL sent=1')
      // 機体が照合を止め、応答が ERR VEIN CANCELED で返る (useVeinSerial は reason だけの Error にする)
      expect(api.busy.value).toBe(true)
      read.reject(new Error('CANCELED'))
      await run
      expect(api.busy.value).toBe(false)
      expect(api.error.value).toBeNull()
      expect(vein.say).not.toHaveBeenCalledWith('FAILED')
      expect(onDeviceError).not.toHaveBeenCalled()
      expect(opts.onEmployee).not.toHaveBeenCalled()
      app.unmount()
    })

    it('★ 止めた後に届いた一致の結果で先へ進まない (古いファーム: 送らずに応答で busy が下りるまで次の照合を始めない)', async () => {
      const { snapshotVeinLines } = await import('~/utils/vein-line-log')
      vein.cancelIdentify.mockReturnValue(false)
      const read = pendingRead<{ id: number; record: Uint8Array | null } | null>()
      mod.matchVeinModuleEmployee.mockImplementationOnce(() => read.promise)
      const { api, app, opts } = setup({ expectedEmployeeId: () => 'emp-test-1' })
      const run = api.identify()
      await vi.waitFor(() => expect(mod.matchVeinModuleEmployee).toHaveBeenCalled())
      api.cancel()
      expect(snapshotVeinLines()).toContain('PC VEIN CANCEL sent=0')
      // 機体は照合を続けている: その応答までは次の照合を始めない
      await api.identify()
      expect(mod.matchVeinModuleEmployee).toHaveBeenCalledTimes(1)
      expect(opts.onStart).toHaveBeenCalledTimes(1)
      read.resolve({ id: 12, record: RECORD })
      await run
      expect(api.busy.value).toBe(false)
      expect(opts.onEmployee).not.toHaveBeenCalled()
      expect(mod.identifyVeinModuleEmployee).not.toHaveBeenCalled()
      expect(api.error.value).toBeNull()
      expect(vein.say).not.toHaveBeenCalledWith('FAILED')
      // 入れ替えない (結果を捨てた)
      expect(tend.enqueueVeinTend).toHaveBeenCalledWith({ employeeId: 'emp-test-1', match: null, rotate: false, others: new Set(), authLogs: [], scope: undefined })
      app.unmount()
    })

    it('記録の用意の間に止めると、照合を送らない', async () => {
      const prep = pendingRead<number | null>()
      mod.prepareVeinModuleRecord.mockImplementationOnce(() => prep.promise)
      const { api, app, opts } = setup({ expectedEmployeeId: () => 'emp-test-1' })
      const run = api.identify()
      api.cancel()
      prep.resolve(12)
      await run
      expect(mod.matchVeinModuleEmployee).not.toHaveBeenCalled()
      expect(api.busy.value).toBe(false)
      expect(api.error.value).toBeNull()
      expect(opts.onEmployee).not.toHaveBeenCalled()
      app.unmount()
    })

    it('1:N で「指を置いて」の間に止めると照合を送らない。読み取りの後・照会の間に止めると先へ進まない', async () => {
      const say = pendingRead<void>()
      vein.say.mockImplementationOnce(() => say.promise)
      const a = setup()
      const runA = a.api.identify()
      a.api.cancel()
      say.resolve()
      await runA
      expect(vein.identify).not.toHaveBeenCalled()
      expect(a.api.error.value).toBeNull()
      a.app.unmount()

      const lookup = pendingRead<{ kind: 'hit'; employee: typeof EMP }>()
      mod.identifyVeinModuleEmployee.mockImplementationOnce(() => lookup.promise)
      const b = setup()
      const runB = b.api.identify()
      await vi.waitFor(() => expect(mod.identifyVeinModuleEmployee).toHaveBeenCalled())
      b.api.cancel()
      lookup.resolve({ kind: 'hit', employee: EMP })
      await runB
      expect(b.opts.onEmployee).not.toHaveBeenCalled()
      expect(b.api.busy.value).toBe(false)
      b.app.unmount()
    })

    it('古いファームで止めた 1:N が不一致で返っても、自動のやり直しへ進まない (AGAIN を鳴らさない)', async () => {
      vein.cancelIdentify.mockReturnValue(false)
      const read = pendingRead<number | null>()
      vein.identify.mockImplementationOnce(() => read.promise)
      mod.identifyVeinModuleEmployee.mockResolvedValue({ kind: 'miss' })
      const { api, app } = setup()
      const run = api.identify()
      await vi.waitFor(() => expect(vein.identify).toHaveBeenCalled())
      api.cancel()
      read.resolve(null)
      await run
      expect(vein.identify).toHaveBeenCalledTimes(1)
      expect(vein.say).not.toHaveBeenCalledWith('AGAIN')
      expect(api.error.value).toBeNull()
      expect(vein.say).not.toHaveBeenCalledWith('FAILED')
      app.unmount()
    })

    it('止めた照合の後の照合は普段どおり通る', async () => {
      const read = pendingRead<number | null>()
      vein.identify.mockImplementationOnce(() => read.promise)
      const { api, app, opts } = setup()
      const run = api.identify()
      await vi.waitFor(() => expect(vein.identify).toHaveBeenCalled())
      api.cancel()
      read.reject(new Error('CANCELED'))
      await run
      await api.identify()
      expect(opts.onEmployee).toHaveBeenCalledWith(EMP, null)
      app.unmount()
    })

    it('照合が走っていなければ何もしない', () => {
      const { api, app } = setup()
      api.cancel()
      expect(vein.cancelIdentify).not.toHaveBeenCalled()
      app.unmount()
    })

    it('★ 照合中に画面が外れると VEIN CANCEL を送り、後から届いた結果で onEmployee を呼ばない', async () => {
      vein.cancelIdentify.mockReturnValue(false)
      const read = pendingRead<number | null>()
      vein.identify.mockImplementationOnce(() => read.promise)
      const { api, app, opts } = setup()
      const run = api.identify()
      await vi.waitFor(() => expect(vein.identify).toHaveBeenCalled())
      app.unmount()
      expect(vein.cancelIdentify).toHaveBeenCalledTimes(1)
      read.resolve(12)
      await run
      expect(opts.onEmployee).not.toHaveBeenCalled()
    })

    it('★ 結果を画面へ渡した後に画面が外れても送らない (照合はもう終わっている)', async () => {
      const passed = pendingRead<string | null>()
      const onEmployee = vi.fn(() => passed.promise)
      const { api, app } = setup({ onEmployee })
      const run = api.identify()
      await vi.waitFor(() => expect(onEmployee).toHaveBeenCalled())
      app.unmount()
      api.cancel()
      expect(vein.cancelIdentify).not.toHaveBeenCalled()
      passed.resolve(null)
      await run
    })
  })
})
