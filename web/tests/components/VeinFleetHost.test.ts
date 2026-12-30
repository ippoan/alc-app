// 全端末の指静脈の一覧の、キオスク側の受け答え (Refs ippoan/alc-app#436)。
// Vein Station が最初に繋がったときに購読を張り、`vein_list_request` を受けたら対応表を報告する。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import VeinFleetHost from '~/components/VeinFleetHost.vue'
import { resetReloadContext, useKioskScreen } from '~/composables/useKioskScreen'

const { reportVeinFleet, reportKioskCommandResult, loadVeinModuleEntries } = vi.hoisted(() => ({
  reportVeinFleet: vi.fn(),
  reportKioskCommandResult: vi.fn(),
  loadVeinModuleEntries: vi.fn(),
}))
vi.mock('~/utils/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/api')>()),
  reportVeinFleet,
  reportKioskCommandResult,
}))
vi.mock('~/utils/vein-db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/vein-db')>()),
  loadVeinModuleEntries,
}))

const timecardWatch = vi.hoisted(() => vi.fn())
mockNuxtImport('useTimecardWatch', () => timecardWatch)

const vein = vi.hoisted(() => ({
  isConnected: null as unknown as { value: boolean },
  syncInfo: vi.fn(),
  connect: vi.fn(async () => true),
  hasPendingRequest: vi.fn(() => false),
  msSinceActivity: vi.fn(() => 0),
}))
mockNuxtImport('useVeinSerial', () => () => vein)

/** 照合の後の手入れの回し手 (中身は tests/utils/vein-tend-queue.test.ts) */
const tend = vi.hoisted(() => ({ stop: vi.fn(), startVeinTendRunner: vi.fn() }))
vi.mock('~/utils/vein-tend-queue', () => ({ startVeinTendRunner: tend.startVeinTendRunner, VEIN_TEND_IDLE_MS: 10_000 }))

/** 10 分ごとのモジュールの同期 (中身は tests/utils/vein-module.test.ts) */
const moduleSync = vi.hoisted(() => ({ syncVeinModule: vi.fn(async () => true) }))
vi.mock('~/utils/vein-module', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/vein-module')>()),
  syncVeinModule: moduleSync.syncVeinModule,
}))

const serialOta = vi.hoisted(() => ({ run: vi.fn(async () => 'updated'), enqueue: vi.fn(), runQueued: vi.fn(async () => {}) }))
mockNuxtImport('useSerialOta', () => () => serialOta)

const deviceToken = vi.hoisted(() => ({ getDeviceJwt: vi.fn(async (): Promise<string | null> => 'kiosk-jwt') }))
mockNuxtImport('useDeviceToken', () => () => deviceToken)

/** 版の報告 (useVeinFirmwareReport。中身は tests/composables/useVeinFirmwareReport.test.ts) */
const veinFirmwareReport = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn() }))
mockNuxtImport('useVeinFirmwareReport', () => () => veinFirmwareReport)

const watchHandle = vi.hoisted(() => ({ connect: vi.fn(async () => {}), stop: vi.fn() }))
interface WatchOptions {
  getToken: () => unknown
  onVeinListRequest: () => void
  onKioskCommand: (data: unknown) => void
  onSerialOta: (target: string, deviceId?: string) => void
}
const watchOptions = (): WatchOptions => timecardWatch.mock.calls[0]![0] as WatchOptions

const ENTRY = { employeeId: 'e1', moduleId: 10, updatedAt: '2026-10-22T00:00:00Z', approved: true }

describe('VeinFleetHost', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vein.isConnected = ref(false)
    timecardWatch.mockReturnValue(watchHandle)
    loadVeinModuleEntries.mockResolvedValue([ENTRY])
    vein.syncInfo.mockResolvedValue({ users: 1, max: 100 })
    reportVeinFleet.mockResolvedValue(undefined)
    tend.startVeinTendRunner.mockReturnValue(tend.stop)
  })

  describe('照合の後の手入れ (Refs ippoan/alc-app#813)', () => {
    it('★ 静脈のシリアルの空きを見る回し手を、mount で始めて unmount で止める', async () => {
      const wrapper = await mountSuspended(VeinFleetHost)
      expect(tend.startVeinTendRunner).toHaveBeenCalledWith({ port: vein, hasPendingRequest: vein.hasPendingRequest, msSinceActivity: vein.msSinceActivity })
      expect(tend.stop).not.toHaveBeenCalled()
      wrapper.unmount()
      expect(tend.stop).toHaveBeenCalledTimes(1)
    })

    it('★ デモ・画面確認のタブでは回さず、外れたら回し始める。また入ったら止める', async () => {
      const wrapper = await mountSuspended(VeinFleetHost, { props: { demo: true } })
      expect(tend.startVeinTendRunner).not.toHaveBeenCalled()
      await wrapper.setProps({ demo: false })
      expect(tend.startVeinTendRunner).toHaveBeenCalledTimes(1)
      await wrapper.setProps({ preview: true })
      expect(tend.stop).toHaveBeenCalledTimes(1)
      wrapper.unmount()
      expect(tend.stop).toHaveBeenCalledTimes(1)
    })
  })

  it('★ mount で Vein Station を掴みに行く (管理者の画面に切り替えても Station の鍵で端末の token を取れるように)', async () => {
    await mountSuspended(VeinFleetHost)
    expect(vein.connect).toHaveBeenCalledTimes(1)
  })

  it('★ mount で版の報告 (管理者の「端末のファーム」) を始め、unmount で止める (Refs ippoan/alc-app-s3#352)', async () => {
    const wrapper = await mountSuspended(VeinFleetHost)
    expect(veinFirmwareReport.start).toHaveBeenCalledTimes(1)
    expect(veinFirmwareReport.stop).not.toHaveBeenCalled()
    wrapper.unmount()
    expect(veinFirmwareReport.stop).toHaveBeenCalledTimes(1)
  })

  it('描くものは無く、Vein Station が最初に繋がったときに 1 回だけ購読を張る', async () => {
    const wrapper = await mountSuspended(VeinFleetHost)
    expect(wrapper.text()).toBe('')
    expect(watchHandle.connect).not.toHaveBeenCalled()
    vein.isConnected.value = true
    await flushPromises()
    vein.isConnected.value = false
    await flushPromises()
    vein.isConnected.value = true
    await flushPromises()
    expect(watchHandle.connect).toHaveBeenCalledTimes(1)
    expect(await watchOptions().getToken()).toBe('kiosk-jwt')
  })

  it('★ 合図を受けたら対応表とモジュールの登録人数と画面の版を報告する (生体データは送らない)', async () => {
    vein.isConnected.value = true
    await mountSuspended(VeinFleetHost)
    watchOptions().onVeinListRequest()
    await flushPromises()
    expect(reportVeinFleet).toHaveBeenCalledWith({
      entries: [{ module_id: 10, employee_id: 'e1', approved: true, version: '2026-10-22T00:00:00Z' }],
      module_users: 1,
      module_max: 100,
      // 画面の版 (runtimeConfig.public.appVersion。テストでは既定の dev。Refs ippoan/alc-app#813)
      app_version: 'dev',
    }, 'default')
  })

  it('登録した端末が分かる記録はそれも送る', async () => {
    loadVeinModuleEntries.mockResolvedValue([{ ...ENTRY, registeredDeviceId: 'alarm:0123456789abcdef' }])
    vein.isConnected.value = true
    await mountSuspended(VeinFleetHost)
    watchOptions().onVeinListRequest()
    await flushPromises()
    expect(reportVeinFleet.mock.calls[0]![0].entries[0].registered_device_id).toBe('alarm:0123456789abcdef')
  })

  it('世代の番号とその場で撮った記録の印も送る (無ければ項目ごと送らない)', async () => {
    loadVeinModuleEntries.mockResolvedValue([{ ...ENTRY, generation: 3, native: true }, { ...ENTRY, moduleId: 11, employeeId: 'e2', generation: 2 }, { ...ENTRY, moduleId: 12, employeeId: 'e3' }])
    vein.isConnected.value = true
    await mountSuspended(VeinFleetHost)
    watchOptions().onVeinListRequest()
    await flushPromises()
    const entries = reportVeinFleet.mock.calls[0]![0].entries
    expect(entries[0]).toMatchObject({ generation: 3, native: true })
    expect(entries[1]).toMatchObject({ generation: 2 })
    expect('native' in entries[1]).toBe(false)
    expect('generation' in entries[2] || 'native' in entries[2]).toBe(false)
  })

  it('登録人数が読めない・Station が外れているときは対応表だけ送る', async () => {
    vein.syncInfo.mockRejectedValue(new Error('TIMEOUT'))
    vein.isConnected.value = true
    await mountSuspended(VeinFleetHost)
    watchOptions().onVeinListRequest()
    await flushPromises()
    vein.isConnected.value = false
    watchOptions().onVeinListRequest()
    await flushPromises()
    expect(vein.syncInfo).toHaveBeenCalledTimes(1)
    expect(reportVeinFleet.mock.calls.map(c => Object.keys(c[0]))).toEqual([['entries', 'app_version'], ['entries', 'app_version']])
  })

  it('報告の失敗は握る', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    reportVeinFleet.mockRejectedValue(new Error('端末の登録が必要です'))
    await mountSuspended(VeinFleetHost)
    watchOptions().onVeinListRequest()
    await flushPromises()
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('デモの間は合図を受けても報告しない', async () => {
    await mountSuspended(VeinFleetHost, { props: { demo: true } })
    watchOptions().onVeinListRequest()
    await flushPromises()
    expect(loadVeinModuleEntries).not.toHaveBeenCalled()
    expect(reportVeinFleet).not.toHaveBeenCalled()
  })

  describe('開発用の遠隔操作 (Refs ippoan/alc-app-s3#352)', () => {
    /** sub が alarm:<指紋> の開発用の端末の token (署名はダミー。dev_device が無いと遠隔操作を受けない) */
    const KIOSK_JWT = `h.${btoa(JSON.stringify({ sub: 'alarm:0123456789abcdef', dev_device: true }))}.s`
    const hello = (deviceId: string) => ({ type: 'kiosk_command', id: 'c1', device_id: deviceId, op: 'hello', args: {} })

    beforeEach(() => {
      localStorage.setItem('alc-kiosk-remote', '1')
      deviceToken.getDeviceJwt.mockResolvedValue(KIOSK_JWT)
      reportKioskCommandResult.mockResolvedValue(undefined)
    })

    it('★ オンにした端末は、自分宛て・全キオスク宛ての命令を実行して返事を送る', async () => {
      vein.isConnected.value = true
      await mountSuspended(VeinFleetHost)
      watchOptions().onKioskCommand(hello('alarm-0123456789abcdef'))
      await flushPromises()
      watchOptions().onKioskCommand(hello('*'))
      await flushPromises()
      expect(reportKioskCommandResult.mock.calls).toEqual([
        ['c1', { done: true, ok: true, op: 'hello', result: { device_id: 'alarm-0123456789abcdef', vein_connected: true } }],
        ['c1', { done: true, ok: true, op: 'hello', result: { device_id: 'alarm-0123456789abcdef', vein_connected: true } }],
      ])
    })

    it('firmware_update は Vein の target で更新する', async () => {
      vein.isConnected.value = true
      await mountSuspended(VeinFleetHost)
      watchOptions().onKioskCommand({ ...hello('*'), op: 'firmware_update' })
      await flushPromises()
      expect(serialOta.run).toHaveBeenCalledWith('timecard-station')
      expect(reportKioskCommandResult).toHaveBeenLastCalledWith('c1', { done: true, ok: true, op: 'firmware_update', result: { outcome: 'updated' } })
    })

    it('★ 他の端末宛て・設定がオフ・デモ・形が外れた命令は実行しない', async () => {
      await mountSuspended(VeinFleetHost)
      watchOptions().onKioskCommand(hello('alarm-ffffffffffffffff'))
      watchOptions().onKioskCommand({ type: 'kiosk_command' })
      localStorage.removeItem('alc-kiosk-remote')
      watchOptions().onKioskCommand(hello('*'))
      await flushPromises()
      expect(reportKioskCommandResult).not.toHaveBeenCalled()

      localStorage.setItem('alc-kiosk-remote', '1')
      await mountSuspended(VeinFleetHost, { props: { demo: true } })
      ;(timecardWatch.mock.calls[1]![0] as WatchOptions).onKioskCommand(hello('*'))
      await flushPromises()
      expect(reportKioskCommandResult).not.toHaveBeenCalled()
    })

    it('端末の token が取れなければ実行しない。返事の失敗は握る', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      deviceToken.getDeviceJwt.mockRejectedValueOnce(new Error('no key'))
      await mountSuspended(VeinFleetHost)
      watchOptions().onKioskCommand(hello('*'))
      await flushPromises()
      expect(reportKioskCommandResult).not.toHaveBeenCalled()

      reportKioskCommandResult.mockRejectedValue(new Error('端末の登録が必要です'))
      watchOptions().onKioskCommand(hello('*'))
      await flushPromises()
      expect(warn).toHaveBeenCalled()
      warn.mockRestore()
    })
  })

  describe('Vein Station の更新の合図 (どのタブでも受ける。Refs ippoan/alc-app#813)', () => {
    /** sub だけ持つ JWT (署名は見ない。宛先の見分けにだけ使う) */
    const jwtWithSub = (sub: string) => `h.${btoa(JSON.stringify({ sub })).replace(/=+$/, '')}.s`
    const OWN = 'alarm-0123456789abcdef'

    beforeEach(() => {
      resetReloadContext()
      deviceToken.getDeviceJwt.mockResolvedValue(jwtWithSub('alarm:0123456789abcdef'))
    })

    it('★ 自分 (端末の鍵の id) 宛ての合図は預け、機体が空いていればその場で走らせる', async () => {
      await mountSuspended(VeinFleetHost)
      watchOptions().onSerialOta('timecard-station', OWN)
      await flushPromises()
      expect(serialOta.enqueue).toHaveBeenCalledTimes(1)
      expect(serialOta.enqueue.mock.calls[0]![0]).toBe('timecard-station')
      // 始める直前にも聞き直せるよう、使用中の判定を渡す
      expect((serialOta.enqueue.mock.calls[0]![1] as { isBusy: () => boolean }).isBusy()).toBe(false)
      expect(serialOta.runQueued).toHaveBeenCalledTimes(1)
    })

    it('★ device_id の無い一斉配信 (/device/setup・CI の配信) は id を聞かずに預かる', async () => {
      await mountSuspended(VeinFleetHost)
      deviceToken.getDeviceJwt.mockClear()
      watchOptions().onSerialOta('timecard-station')
      await flushPromises()
      expect(deviceToken.getDeviceJwt).not.toHaveBeenCalled()
      expect(serialOta.enqueue).toHaveBeenCalledTimes(1)
      expect(serialOta.runQueued).toHaveBeenCalledTimes(1)
    })

    it('★ 画面が機体を使っている間 (使用中の申告あり) は預けるだけ。空いたら走らせる', async () => {
      const busy = ref(true)
      const wrapper = await mountSuspended(VeinFleetHost)
      // 点呼・登録などの画面の申告の代わり
      const declarer = await mountSuspended({ setup() { useKioskScreen().declareDeviceBusy(busy); return () => null } })
      watchOptions().onSerialOta('timecard-station', OWN)
      await flushPromises()
      expect(serialOta.enqueue).toHaveBeenCalledTimes(1)
      expect((serialOta.enqueue.mock.calls[0]![1] as { isBusy: () => boolean }).isBusy()).toBe(true)
      expect(serialOta.runQueued).not.toHaveBeenCalled()
      busy.value = false
      await flushPromises()
      // 空いたら走らせる (前の回で mount した host の watch も同じ偽物を呼ぶので回数は数えない)
      expect(serialOta.runQueued).toHaveBeenCalled()
      declarer.unmount()
      wrapper.unmount()
    })

    it('★ ほかの端末宛て・自分の id が取れない (token が無い / 取得の例外)・Vein 以外の target は預からない', async () => {
      await mountSuspended(VeinFleetHost)
      watchOptions().onSerialOta('timecard-station', 'alarm-fedcba9876543210')
      watchOptions().onSerialOta('cores3', OWN)
      watchOptions().onSerialOta('cores3')
      watchOptions().onSerialOta('unknown-target')
      await flushPromises()
      deviceToken.getDeviceJwt.mockResolvedValue(null)
      watchOptions().onSerialOta('timecard-station', OWN)
      await flushPromises()
      deviceToken.getDeviceJwt.mockRejectedValue(new Error('no key'))
      watchOptions().onSerialOta('timecard-station', OWN)
      await flushPromises()
      expect(serialOta.enqueue).not.toHaveBeenCalled()
      expect(serialOta.runQueued).not.toHaveBeenCalled()
    })

    it.each([{ demo: true }, { preview: true }])('★ デモ・画面確認のタブ (%o) では受けない', async (props) => {
      await mountSuspended(VeinFleetHost, { props })
      watchOptions().onSerialOta('timecard-station', OWN)
      watchOptions().onSerialOta('timecard-station')
      await flushPromises()
      expect(serialOta.enqueue).not.toHaveBeenCalled()
      expect(serialOta.runQueued).not.toHaveBeenCalled()
    })
  })

  describe('10 分ごとのモジュールの同期', () => {
    const TEN_MIN = 10 * 60 * 1000
    beforeEach(() => {
      vi.useFakeTimers()
      vein.isConnected = ref(true)
      vein.hasPendingRequest.mockReturnValue(false)
      vein.msSinceActivity.mockReturnValue(60_000)
      deviceToken.getDeviceJwt.mockResolvedValue('kiosk-jwt')
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    it('★ シリアルが空いていれば 10 分ごとに同期し、unmount で止める', async () => {
      const wrapper = await mountSuspended(VeinFleetHost)
      expect(moduleSync.syncVeinModule).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(TEN_MIN)
      // キオスクの鍵が取れるので scope は渡さない
      expect(moduleSync.syncVeinModule.mock.calls[0]).toEqual([vein, { ifOlderThanMs: TEN_MIN / 2 }])
      await vi.advanceTimersByTimeAsync(TEN_MIN)
      expect(moduleSync.syncVeinModule).toHaveBeenCalledTimes(2)
      wrapper.unmount()
      await vi.advanceTimersByTimeAsync(TEN_MIN)
      expect(moduleSync.syncVeinModule).toHaveBeenCalledTimes(2)
    })

    it('★ つながっていない・応答待ち・直前に使った・画面が機体を使用中は飛ばす', async () => {
      const wrapper = await mountSuspended(VeinFleetHost)
      vein.isConnected.value = false
      await vi.advanceTimersByTimeAsync(TEN_MIN)
      vein.isConnected.value = true
      vein.hasPendingRequest.mockReturnValue(true)
      await vi.advanceTimersByTimeAsync(TEN_MIN)
      vein.hasPendingRequest.mockReturnValue(false)
      vein.msSinceActivity.mockReturnValue(1_000)
      await vi.advanceTimersByTimeAsync(TEN_MIN)
      vein.msSinceActivity.mockReturnValue(60_000)
      const declarer = await mountSuspended({ setup() { useKioskScreen().declareDeviceBusy(ref(true)); return () => null } })
      await vi.advanceTimersByTimeAsync(TEN_MIN)
      expect(moduleSync.syncVeinModule).not.toHaveBeenCalled()
      declarer.unmount()
      wrapper.unmount()
    })

    it.each([
      ['null', () => deviceToken.getDeviceJwt.mockResolvedValue(null)],
      ['取得の例外', () => deviceToken.getDeviceJwt.mockRejectedValue(new Error('no key'))],
    ])('★ キオスクの鍵が取れない PC (運行管理者の席。%s) では席の鍵で同期する (Refs ippoan/alc-app#1324)', async (_, noKioskKey) => {
      noKioskKey()
      const wrapper = await mountSuspended(VeinFleetHost)
      await vi.advanceTimersByTimeAsync(TEN_MIN)
      expect(moduleSync.syncVeinModule.mock.calls).toEqual([[vein, { ifOlderThanMs: TEN_MIN / 2, scope: 'manager-device' }]])
      wrapper.unmount()
    })

    it('★ 鍵を待つ間に照合が始まったら同期しない。鍵の署名でシリアルを使っただけなら同期する', async () => {
      const wrapper = await mountSuspended(VeinFleetHost)
      deviceToken.getDeviceJwt.mockImplementationOnce(async () => {
        vein.hasPendingRequest.mockReturnValue(true)
        return 'kiosk-jwt'
      })
      await vi.advanceTimersByTimeAsync(TEN_MIN)
      expect(moduleSync.syncVeinModule).not.toHaveBeenCalled()
      vein.hasPendingRequest.mockReturnValue(false)
      deviceToken.getDeviceJwt.mockImplementationOnce(async () => {
        vein.msSinceActivity.mockReturnValue(100)
        return 'kiosk-jwt'
      })
      await vi.advanceTimersByTimeAsync(TEN_MIN)
      expect(moduleSync.syncVeinModule).toHaveBeenCalledTimes(1)
      wrapper.unmount()
    })

    it('★ 鍵を待つ間に画面が機体を使い始めたら同期しない', async () => {
      const busy = ref(false)
      const declarer = await mountSuspended({ setup() { useKioskScreen().declareDeviceBusy(busy); return () => null } })
      const wrapper = await mountSuspended(VeinFleetHost)
      deviceToken.getDeviceJwt.mockImplementationOnce(async () => {
        busy.value = true
        return 'kiosk-jwt'
      })
      await vi.advanceTimersByTimeAsync(TEN_MIN)
      expect(moduleSync.syncVeinModule).not.toHaveBeenCalled()
      declarer.unmount()
      wrapper.unmount()
    })

    it.each([{ demo: true }, { preview: true }])('★ デモ・画面確認のタブ (%o) では回さない', async (props) => {
      const wrapper = await mountSuspended(VeinFleetHost, { props })
      await vi.advanceTimersByTimeAsync(TEN_MIN)
      expect(moduleSync.syncVeinModule).not.toHaveBeenCalled()
      wrapper.unmount()
    })
  })
})
