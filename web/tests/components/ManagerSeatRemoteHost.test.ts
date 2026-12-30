// 運行管理者席の、開発用の遠隔操作の受け答え (Refs ippoan/alc-app-s3#352)。
// Vein Base が最初につながったときに席の鍵で購読を張り、命令には席の鍵で答える。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import ManagerSeatRemoteHost from '~/components/ManagerSeatRemoteHost.vue'
import { saveLegacyAlcDirs } from '~/utils/legacy-alc-source'
import { resetReloadContext, useKioskScreen } from '~/composables/useKioskScreen'

const { reportLegacyAlcSource, reportKioskCommandResult, reportVeinFleet, loadVeinModuleEntries } = vi.hoisted(() => ({
  reportLegacyAlcSource: vi.fn(),
  reportKioskCommandResult: vi.fn(),
  reportVeinFleet: vi.fn(),
  loadVeinModuleEntries: vi.fn(),
}))
vi.mock('~/utils/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/api')>()),
  reportLegacyAlcSource,
  reportKioskCommandResult,
  reportVeinFleet,
}))
vi.mock('~/utils/vein-db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/vein-db')>()),
  loadVeinModuleEntries,
}))

const askExtension = vi.hoisted(() => vi.fn())
vi.mock('~/utils/alc-cam-extension', async importOriginal => ({
  ...(await importOriginal<typeof import('~/utils/alc-cam-extension')>()),
  askExtension,
}))

const timecardWatch = vi.hoisted(() => vi.fn())
mockNuxtImport('useTimecardWatch', () => timecardWatch)

const vein = vi.hoisted(() => ({ isConnected: null as unknown as { value: boolean }, syncInfo: vi.fn() }))
mockNuxtImport('useVeinSerial', () => () => vein)

const serialOta = vi.hoisted(() => ({ run: vi.fn(async () => 'updated'), enqueue: vi.fn(), runQueued: vi.fn(async () => {}) }))
mockNuxtImport('useSerialOta', () => () => serialOta)

const SEAT_JWT = `h.${btoa(JSON.stringify({ sub: 'alarm:0123456789abcdef', dev_device: true }))}.s`
const managerToken = vi.hoisted(() => ({ getManagerJwt: vi.fn(), managerJwtRecoveredCount: null as unknown as { value: number } }))
mockNuxtImport('useManagerDeviceToken', () => () => managerToken)

const seatWarning = vi.hoisted(() => ({ warning: null as unknown as { value: string | null } }))
mockNuxtImport('useSeatWarning', () => () => seatWarning)

const watchHandle = vi.hoisted(() => ({ connect: vi.fn(async () => {}), send: vi.fn(), stop: vi.fn(), isConnected: null as unknown as { value: boolean } }))
interface WatchOptions {
  getToken: () => unknown
  onKioskCommand: (data: unknown) => void
  onSerialOta: (target: string, deviceId?: string) => void
  onVeinListRequest: () => void
}
const watchOptions = (): WatchOptions => timecardWatch.mock.calls[0]![0] as WatchOptions

describe('ManagerSeatRemoteHost', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.setItem('alc-kiosk-remote', '1')
    vein.isConnected = ref(false)
    watchHandle.isConnected = ref(false)
    seatWarning.warning = ref(null)
    managerToken.managerJwtRecoveredCount = ref(0)
    timecardWatch.mockReturnValue(watchHandle)
    managerToken.getManagerJwt.mockResolvedValue(SEAT_JWT)
    reportKioskCommandResult.mockResolvedValue(undefined)
    reportVeinFleet.mockResolvedValue(undefined)
    loadVeinModuleEntries.mockResolvedValue([{ employeeId: 'e1', moduleId: 10, updatedAt: '2026-12-10T00:00:00Z', approved: true }])
    vein.syncInfo.mockResolvedValue({ users: 2, max: 100 })
  })

  it('★ 対応表の合図には席の鍵で答える (管理者の「指静脈の機体」一覧に席も出す。Refs ippoan/alc-app#862)', async () => {
    vein.isConnected.value = true
    await mountSuspended(ManagerSeatRemoteHost, { props: { seat: true } })
    watchOptions().onVeinListRequest()
    await flushPromises()
    expect(reportVeinFleet).toHaveBeenCalledWith({
      entries: [{ module_id: 10, employee_id: 'e1', approved: true, version: '2026-12-10T00:00:00Z' }],
      module_users: 2,
      module_max: 100,
      app_version: 'dev',
    }, 'manager-device')
  })

  it('★ 席が止まったら、張ってある購読で 1 回だけ知らせる (Refs ippoan/alc-app#1340)', async () => {
    const wrapper = await mountSuspended(ManagerSeatRemoteHost, { props: { seat: true } })
    seatWarning.warning.value = 'device'
    await flushPromises()
    expect(watchHandle.send.mock.calls).toEqual([[{ type: 'seat_alarm', active: true }]])
    wrapper.unmount()
  })

  it('描くものは無く、Vein Base が最初につながったときに席の鍵で 1 回だけ購読を張る。外したら止める', async () => {
    const wrapper = await mountSuspended(ManagerSeatRemoteHost, { props: { seat: true } })
    expect(wrapper.text()).toBe('')
    expect(watchHandle.connect).not.toHaveBeenCalled()
    vein.isConnected.value = true
    await flushPromises()
    vein.isConnected.value = false
    await flushPromises()
    vein.isConnected.value = true
    await flushPromises()
    expect(watchHandle.connect).toHaveBeenCalledTimes(1)
    expect(await watchOptions().getToken()).toBe(SEAT_JWT)
    wrapper.unmount()
    expect(watchHandle.stop).toHaveBeenCalled()
  })

  it('★ 席の鍵が無い端末 (キオスクで IT点呼を開いた等) では、鍵が取れなくても例外を出さず何も描かない', async () => {
    // 本物の購読で確かめる (鍵が null・失敗なら WS を張らない)
    const { useTimecardWatch: realWatch } = await vi.importActual<typeof import('~/composables/useTimecardWatch')>('~/composables/useTimecardWatch')
    timecardWatch.mockImplementation(realWatch)
    const sockets = vi.fn()
    vi.stubGlobal('WebSocket', sockets)
    try {
      for (const noKey of [() => managerToken.getManagerJwt.mockResolvedValue(null), () => managerToken.getManagerJwt.mockRejectedValue(new Error('no key'))]) {
        noKey()
        vein.isConnected.value = true
        const wrapper = await mountSuspended(ManagerSeatRemoteHost, { props: { seat: true } })
        await flushPromises()
        expect(managerToken.getManagerJwt).toHaveBeenCalled()
        expect(sockets).not.toHaveBeenCalled()
        expect(wrapper.text()).toBe('')
        wrapper.unmount()
        managerToken.getManagerJwt.mockClear()
      }
    }
    finally {
      vi.unstubAllGlobals()
      timecardWatch.mockReset()
    }
  })

  it('★ 自分宛ての命令に、席の鍵で答える', async () => {
    vein.isConnected.value = true
    await mountSuspended(ManagerSeatRemoteHost, { props: { seat: true } })
    watchOptions().onKioskCommand({ type: 'kiosk_command', id: 'c1', device_id: 'alarm-0123456789abcdef', op: 'hello', args: {} })
    await flushPromises()
    expect(reportKioskCommandResult).toHaveBeenCalledWith(
      'c1',
      { done: true, ok: true, op: 'hello', result: { device_id: 'alarm-0123456789abcdef', vein_connected: true } },
      'manager-device',
    )
  })

  it('firmware_update は Vein の target で更新して席の鍵で答える', async () => {
    vein.isConnected.value = true
    await mountSuspended(ManagerSeatRemoteHost, { props: { seat: true } })
    watchOptions().onKioskCommand({ type: 'kiosk_command', id: 'c2', device_id: '*', op: 'firmware_update', args: {} })
    await flushPromises()
    expect(serialOta.run).toHaveBeenCalledWith('timecard-station')
    expect(reportKioskCommandResult).toHaveBeenLastCalledWith(
      'c2',
      { done: true, ok: true, op: 'firmware_update', result: { outcome: 'updated' } },
      'manager-device',
    )
  })

  describe('管理者の一覧「端末のファーム」からの 1 台指定の更新 (Refs ippoan/alc-app-s3#352)', () => {
    beforeEach(() => {
      resetReloadContext()
    })

    it('★ 自分 (席の鍵の id) 宛ての timecard-station の合図は預け、席が機体を使っていなければ走らせる', async () => {
      vein.isConnected.value = true
      await mountSuspended(ManagerSeatRemoteHost, { props: { seat: true } })
      watchOptions().onSerialOta('timecard-station', 'alarm-0123456789abcdef')
      await flushPromises()
      expect(serialOta.enqueue).toHaveBeenCalledTimes(1)
      expect(serialOta.enqueue.mock.calls[0]![0]).toBe('timecard-station')
      // 始める直前にも聞き直せるよう、使用中の判定を渡す
      const opts = serialOta.enqueue.mock.calls[0]![1] as { isBusy: () => boolean }
      expect(opts.isBusy()).toBe(false)
      expect(serialOta.runQueued).toHaveBeenCalledTimes(1)
    })

    it('★ 照合・登録の途中 (使用中の申告あり) は預けるだけ。空いたら走らせる', async () => {
      vein.isConnected.value = true
      const busy = ref(true)
      const wrapper = await mountSuspended(ManagerSeatRemoteHost, { props: { seat: true } })
      // 席の画面 (RoleAuthGate / VeinRegistration) の申告の代わり
      const declarer = await mountSuspended({ setup() { useKioskScreen().declareDeviceBusy(busy); return () => null } })
      watchOptions().onSerialOta('timecard-station', 'alarm-0123456789abcdef')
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

    it('★ ほかの端末宛て・device_id 無し・ほかの target・自分の id が取れないときは預からない', async () => {
      vein.isConnected.value = true
      await mountSuspended(ManagerSeatRemoteHost, { props: { seat: true } })
      watchOptions().onSerialOta('timecard-station', 'alarm-fedcba9876543210')
      watchOptions().onSerialOta('timecard-station')
      watchOptions().onSerialOta('cores3', 'alarm-0123456789abcdef')
      await flushPromises()
      managerToken.getManagerJwt.mockResolvedValue(null)
      watchOptions().onSerialOta('timecard-station', 'alarm-0123456789abcdef')
      await flushPromises()
      managerToken.getManagerJwt.mockRejectedValue(new Error('no key'))
      watchOptions().onSerialOta('timecard-station', 'alarm-0123456789abcdef')
      await flushPromises()
      expect(serialOta.enqueue).not.toHaveBeenCalled()
      expect(serialOta.runQueued).not.toHaveBeenCalled()
    })
  })

  describe('旧アルコール検知機のフォルダを設定した PC (Refs ippoan/alc-app#1114)', () => {
    const SEAT_ID = 'alarm-0123456789abcdef'
    const legacyRead = { type: 'kiosk_command', id: 'l1', device_id: '*', op: 'legacy_alc_read', args: {} }
    beforeEach(async () => {
      localStorage.removeItem('alc-kiosk-remote')
      askExtension.mockResolvedValue({ kind: 'reply', reply: { ok: true, files: [], skipped: [] } })
      await saveLegacyAlcDirs(['', ''])
    })
    afterEach(async () => { await saveLegacyAlcDirs(['', '']) })

    it('★ Vein Base が無く席の役割でなくても、保存した直後に購読を 1 回だけ張り、合図に答える', async () => {
      const wrapper = await mountSuspended(ManagerSeatRemoteHost, { props: { seat: false } })
      expect(watchHandle.connect).not.toHaveBeenCalled()
      await saveLegacyAlcDirs(['', 'X:\\sample'])
      await flushPromises()
      vein.isConnected.value = true
      await wrapper.setProps({ seat: true })
      await saveLegacyAlcDirs(['', 'Y:\\other'])
      await flushPromises()
      expect(watchHandle.connect).toHaveBeenCalledTimes(1)
      watchOptions().onKioskCommand(legacyRead)
      await flushPromises()
      expect(askExtension).toHaveBeenLastCalledWith({ type: 'legacy_alc_read', dir: 'Y:\\other' }, expect.any(Number))
      expect(reportKioskCommandResult).toHaveBeenLastCalledWith('l1', expect.objectContaining({ done: true, ok: true, op: 'legacy_alc_read' }), 'manager-device')
      wrapper.unmount()
    })

    it('★ 設定済みの PC は、購読がつながったら自動で「在る」と知らせる。空にして保存したら「やめた」を知らせる', async () => {
      reportLegacyAlcSource.mockResolvedValue(undefined)
      await saveLegacyAlcDirs(['', 'X:\\sample'])
      const wrapper = await mountSuspended(ManagerSeatRemoteHost, { props: { seat: false } })
      expect(reportLegacyAlcSource).not.toHaveBeenCalled()
      watchHandle.isConnected.value = true
      await flushPromises()
      expect(reportLegacyAlcSource.mock.calls).toEqual([[true]])
      await saveLegacyAlcDirs(['', ''])
      await flushPromises()
      expect(reportLegacyAlcSource).toHaveBeenLastCalledWith(false)
      wrapper.unmount()
    })

    it('★ 「やめた」を知らせ損ねた PC は、フォルダが無くても次に席の画面を開いたとき購読を張って知らせる', async () => {
      localStorage.setItem('alc-legacy-alc-told', '1')
      reportLegacyAlcSource.mockResolvedValue(undefined)
      const wrapper = await mountSuspended(ManagerSeatRemoteHost, { props: { seat: true } })
      expect(watchHandle.connect).toHaveBeenCalledTimes(1)
      watchHandle.isConnected.value = true
      await flushPromises()
      expect(reportLegacyAlcSource.mock.calls).toEqual([[false]])
      wrapper.unmount()
    })

    it('★ 席の役割で Vein Base がつながるまでは、ほかの合図を扱わない。役割を離れたらまた扱わない', async () => {
      await saveLegacyAlcDirs(['', 'X:\\sample'])
      localStorage.setItem('alc-kiosk-remote', '1')
      const wrapper = await mountSuspended(ManagerSeatRemoteHost, { props: { seat: false } })
      const others = async () => {
        reportKioskCommandResult.mockClear()
        reportVeinFleet.mockClear()
        serialOta.enqueue.mockClear()
        watchOptions().onKioskCommand({ ...legacyRead, op: 'hello', device_id: SEAT_ID })
        watchOptions().onVeinListRequest()
        watchOptions().onSerialOta('timecard-station', SEAT_ID)
        await flushPromises()
        return [reportKioskCommandResult, reportVeinFleet, serialOta.enqueue].map(f => f.mock.calls.length)
      }
      vein.isConnected.value = true
      await flushPromises()
      expect(await others()).toEqual([0, 0, 0])
      await wrapper.setProps({ seat: true })
      expect(await others()).toEqual([1, 1, 1])
      await wrapper.setProps({ seat: false })
      expect(await others()).toEqual([0, 0, 0])
      wrapper.unmount()
    })
  })
})
