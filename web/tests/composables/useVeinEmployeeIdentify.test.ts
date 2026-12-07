import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, readonly, nextTick } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { withSetup } from '../helpers/with-setup'

// --- 指静脈の機体 (useVeinSerial) のモック ---

const connected = ref(false)
let fingerCb: (() => void) | null = null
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
  capture: vi.fn(async () => 'abcd'),
  onFingerPlaced: vi.fn((cb: () => void) => { fingerCb = cb; return stopFinger }),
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
}))
// 不一致のやり直し (retryOnVeinMiss) は本物を使う
vi.mock('~/utils/vein-module', async (importOriginal) => {
  const { retryOnVeinMiss, VeinModuleExcludedError } = await importOriginal<typeof import('~/utils/vein-module')>()
  return {
    retryOnVeinMiss,
    VeinModuleExcludedError,
    // 1:N の照合は、認証ログを送らないテナントの形 (普通の照合を、不一致なら 1 回やり直す)。送る形は utils/vein-module.test.ts
    identifyVeinModuleAnyone: (port: { identify: (onAgain?: () => void) => Promise<number | null> }, onAgain?: () => void, onRetry?: () => void | Promise<void>) =>
      retryOnVeinMiss(() => port.identify(onAgain), id => id === null, onRetry),
    ...mod,
  }
})
const ident = vi.hoisted(() => ({
  identifyVeinEmployee: vi.fn(),
  syncVeinTemplates: vi.fn(async () => true),
  VEIN_TEMPLATE_SYNC_INTERVAL_MS: 600_000,
}))
vi.mock('~/utils/vein-identify', () => ident)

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
    vein.isSupported = true
    mod.usesVeinModule.mockReturnValue(true)
    mod.isVeinRecordTrimmed.mockReturnValue(false)
    mod.identifyVeinModuleEmployee.mockResolvedValue({ kind: 'hit', employee: EMP })
    ident.identifyVeinEmployee.mockResolvedValue({ kind: 'hit', employee: EMP })
    vein.identify.mockResolvedValue(12)
    lastMatch.value = null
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
    a.app.unmount()
    const b = setup()
    await b.api.identify({ prompt: false })
    expect(info).toHaveBeenCalledWith('[vein] 照合開始 screen=- prompt=false')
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

    app.unmount()
    expect(stopFinger).toHaveBeenCalledTimes(1)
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

    it('★ 端末設定で入れ替えを選んでいれば、通ったら人を渡してから、同じ置き方で撮った記録で入れ替える (画面は待たない)', async () => {
      localStorage.setItem('alc-vein-rotate', '1')
      const order: string[] = []
      let finish: () => void = () => {}
      mod.rotateVeinModuleRecord.mockImplementationOnce(() => new Promise<boolean>((resolve) => {
        order.push('rotate')
        finish = () => resolve(true)
      }))
      lastMatch.value = { via: 'FP' }
      const { api, app, opts } = setup({ expectedEmployeeId: () => 'emp-test-1', scope: 'manager-device' })
      opts.onEmployee.mockImplementationOnce(() => { order.push('onEmployee'); return null })
      // 入れ替えが終わらなくても照合は終わる
      await api.identify()
      expect(opts.onEmployee).toHaveBeenCalledWith(EMP, 'FP')
      expect(mod.rotateVeinModuleRecord).toHaveBeenCalledWith(vein, { id: 12, record: RECORD }, 'emp-test-1', 'manager-device')
      expect(order).toEqual(['onEmployee', 'rotate'])
      expect(api.busy.value).toBe(false)
      expect(api.error.value).toBeNull()
      finish()
      app.unmount()
      localStorage.removeItem('alc-vein-rotate')
    })

    describe('照合のときの覚えの上書き (relearnOnHit、Refs ippoan/alc-app#813)', () => {
      /** matchVeinModuleEmployee の onOther に他人の枠を渡してから結果を返す */
      function matchWithOthers(others: number[], result: { id: number; record: Uint8Array | null } | null | Error) {
        mod.matchVeinModuleEmployee.mockImplementationOnce(async (...args: unknown[]) => {
          const onOther = args[5] as (id: number) => void
          for (const id of others) onOther(id)
          if (result instanceof Error) throw result
          return result
        })
      }

      it('★ 入れ替えの設定に関係なく、通ったら画面を先へ進めた後に当たった枠を確かめる。その間は載せ替えを止める', async () => {
        const { readReloadContext, resetReloadContext } = await import('~/composables/useKioskScreen')
        resetReloadContext()
        const order: string[] = []
        let finish: () => void = () => {}
        mod.relearnOnHit.mockImplementationOnce(() => new Promise<void>((resolve) => {
          order.push('relearn')
          finish = resolve
        }))
        const { api, app, opts } = setup({ expectedEmployeeId: () => 'emp-test-1', scope: 'manager-device' })
        opts.onEmployee.mockImplementationOnce(() => { order.push('onEmployee'); return null })
        await api.identify()
        await vi.waitFor(() => expect(mod.relearnOnHit).toHaveBeenCalledWith(vein, 12, 'emp-test-1', 'manager-device'))
        expect(order).toEqual(['onEmployee', 'relearn'])
        expect(mod.rotateVeinModuleRecord).not.toHaveBeenCalled()
        expect(api.busy.value).toBe(false)
        expect(readReloadContext().blocked).toBe(1)
        finish()
        await vi.waitFor(() => expect(readReloadContext().blocked).toBe(0))
        app.unmount()
      })

      it('★ 入れ替えが枠を書き直したら確かめを飛ばす。書き直さなかったら入れ替えの後に確かめる', async () => {
        localStorage.setItem('alc-vein-rotate', '1')
        const { readReloadContext, resetReloadContext } = await import('~/composables/useKioskScreen')
        resetReloadContext()
        const { api, app } = setup({ expectedEmployeeId: () => 'emp-test-1' })
        mod.rotateVeinModuleRecord.mockResolvedValueOnce(true)
        await api.identify()
        await vi.waitFor(() => expect(mod.rotateVeinModuleRecord).toHaveBeenCalledTimes(1))
        // 手入れが最後まで走り終える (載せ替えの拒否が下りる) のを待ってから確かめる
        await vi.waitFor(() => expect(readReloadContext().blocked).toBe(0))
        expect(mod.relearnOnHit).not.toHaveBeenCalled()
        const order: string[] = []
        mod.rotateVeinModuleRecord.mockImplementationOnce(async () => { order.push('rotate'); return false })
        mod.relearnOnHit.mockImplementationOnce(async () => { order.push('relearn') })
        await api.identify()
        await vi.waitFor(() => expect(order).toEqual(['rotate', 'relearn']))
        expect(mod.relearnOnHit).toHaveBeenCalledWith(vein, 12, 'emp-test-1', undefined)
        app.unmount()
        localStorage.removeItem('alc-vein-rotate')
      })

      it('★ 他人の枠に当たった回は、通らなくてもその枠を書き直しに回す (本人の枠と同じ枠は 2 度やらない)', async () => {
        const { api, app } = setup({ expectedEmployeeId: () => 'emp-test-1' })
        matchWithOthers([13], null)
        await api.identify()
        expect(api.error.value).toBe('一致しません')
        await vi.waitFor(() => expect(mod.relearnOnHit.mock.calls).toEqual([[vein, 13, 'emp-test-1', undefined]]))
        mod.relearnOnHit.mockClear()
        matchWithOthers([13, 12], { id: 12, record: RECORD })
        await api.identify()
        await vi.waitFor(() => expect(mod.relearnOnHit.mock.calls.map(c => c[1])).toEqual([12, 13]))
        app.unmount()
      })

      it('読み取りに失敗しても、それまでに当たった他人の枠は書き直しに回す。何にも当たらなければ何もしない', async () => {
        const { api, app } = setup({ expectedEmployeeId: () => 'emp-test-1' })
        matchWithOthers([14], new Error('TIMEOUT'))
        await api.identify()
        expect(api.error.value).toBe('指静脈を読み取れませんでした (TIMEOUT)')
        await vi.waitFor(() => expect(mod.relearnOnHit).toHaveBeenCalledWith(vein, 14, 'emp-test-1', undefined))
        mod.relearnOnHit.mockClear()
        matchWithOthers([], null)
        await api.identify()
        await nextTick()
        expect(mod.relearnOnHit).not.toHaveBeenCalled()
        app.unmount()
      })

      it('★ 手入れの失敗は照合に響かない (警告だけ)', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        mod.relearnOnHit.mockRejectedValueOnce(new Error('boom'))
        const { api, app, opts } = setup({ expectedEmployeeId: () => 'emp-test-1' })
        await api.identify()
        expect(opts.onEmployee).toHaveBeenCalledWith(EMP, null)
        expect(api.error.value).toBeNull()
        await vi.waitFor(() => expect(warn).toHaveBeenCalledWith('[vein] 照合の後の枠の手入れに失敗しました:', expect.any(Error)))
        warn.mockRestore()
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
      const { api, app } = setup({ expectedEmployeeId: () => 'emp-test-1' })
      mod.prepareVeinModuleRecord.mockRejectedValueOnce(new Error('WRITE_SEQ'))
      api.prewrite('emp-test-1')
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
      app.unmount()
    })
  })
})
