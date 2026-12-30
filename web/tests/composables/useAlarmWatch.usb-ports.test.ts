// 席の機械がつながった・切れたとき、PC から機械が見えているかを診断ログに残す (Refs ippoan/alc-app#1324)。
// 1 行の文の形は usb-ports.test.ts が見る。ここは「いつ聞き・いつ残すか」。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref, readonly, nextTick } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { withSetup } from '../helpers/with-setup'

let alarmConnected = ref(false)
mockNuxtImport('useAlarmDevice', () => () => ({
  isSupported: true,
  isConnected: readonly(alarmConnected),
  connect: () => {},
  disconnect: async () => {},
}))

let veinConnected = ref(false)
mockNuxtImport('useVeinSerial', () => () => ({
  isConnected: readonly(veinConnected),
  connect: async () => false,
  isSilent: () => false,
  alarm: { start: () => {}, stop: () => {} },
}))

mockNuxtImport('useActiveRooms', () => () => ({
  start: () => {}, stop: () => {}, isWatching: ref(true), joinedRoomId: ref(null), callingRooms: ref([]),
}))

const enabled = ref<boolean | null>(true)
mockNuxtImport('useAlarmDeviceSetting', () => () => ({ enabled: readonly(enabled), setEnabled: vi.fn() }))

mockNuxtImport('useManagerDeviceToken', () => () => ({
  prefetchManagerJwt: async () => true,
  setDisconnectDeadline: () => {},
  clearDisconnectDeadline: () => {},
  isKeyLapsed: () => false,
}))

const kiosk = ref(false)
vi.mock('~/composables/useDeviceToken', () => ({ isKioskTerminal: () => kiosk.value }))
const ota = vi.hoisted(() => ({ running: false }))
vi.mock('~/composables/useSerialOta', () => ({ isSerialOtaRunning: () => ota.running }))
vi.mock('~/utils/chime', () => ({ playWarning: vi.fn() }))

const ext = vi.hoisted(() => ({ askExtension: vi.fn(), startExtensionUpdate: vi.fn() }))
vi.mock('~/utils/alc-cam-extension', () => ext)

const MIN = 60_000
const VEIN = { port: 'COM5', vid: '303A', pid: '1001', interface: '00', name: 'x', problem: 0 }
const LINE = 'COM5 303A:1001/00 p0'
const seen = (...ports: object[]) => ({ kind: 'reply', reply: { ok: true, ports } })
const OLD = { kind: 'reply', reply: { ok: false, error: 'unknown' } }

let log: ReturnType<typeof vi.spyOn>
let app: { unmount: () => void }

/** 残った行 (`reason=` から後ろ) */
const lines = () => log.mock.calls.map((c: unknown[]) => String(c[0])).filter((l: string) => l.startsWith('[vein] usb_ports '))
  .map((l: string) => l.slice('[vein] usb_ports reason='.length))
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
async function set(target: { value: unknown }, value: unknown) {
  target.value = value
  await pass(0)
}
async function open() {
  const mod = await import('~/composables/useAlarmWatch')
  ;[, app] = withSetup(() => mod.useAlarmWatch())
  await pass(0)
}

beforeEach(() => {
  vi.useFakeTimers()
  log = vi.spyOn(console, 'log').mockImplementation(() => {})
  alarmConnected = ref(false)
  veinConnected = ref(false)
  enabled.value = true
  kiosk.value = false
  ota.running = false
  ext.askExtension.mockReset().mockResolvedValue(seen(VEIN))
  ext.startExtensionUpdate.mockReset()
  vi.resetModules()
})

afterEach(async () => {
  enabled.value = false
  await nextTick()
  // 止めた後にタイマーが残らない
  expect(vi.getTimerCount()).toBe(0)
  app.unmount()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('useAlarmWatch — PC から機械が見えているかの記録', () => {
  it('★ つながる・切れるで 1 行ずつ。同じ文でも残す (見えているのに無音の証拠)', async () => {
    await open()
    expect(lines()).toEqual([])
    await set(veinConnected, true)
    expect(lines()).toEqual([`connected ${LINE}`])
    await pass(30 * MIN)
    await set(veinConnected, false)
    expect(lines()).toEqual([`connected ${LINE}`, `lost ${LINE}`])
    expect(ext.askExtension).toHaveBeenCalledTimes(2)
  })

  it('★ 切れたままなら 5 分ごとに聞き、前に残した文と同じなら残さない', async () => {
    await open()
    await set(veinConnected, true)
    await set(veinConnected, false)
    await pass(10 * MIN)
    expect(ext.askExtension).toHaveBeenCalledTimes(4)
    expect(lines()).toHaveLength(2)
    ext.askExtension.mockResolvedValue(seen())
    await pass(10 * MIN)
    expect(lines().slice(2)).toEqual(['retry none'])
  })

  it('★ 一度もつながらない画面でも retry が出る。古い拡張では 1 回だけで、新しくなれば機械の行が出る (更新は始めない)', async () => {
    ext.askExtension.mockResolvedValue(OLD)
    await open()
    await pass(5 * MIN - 1)
    expect(ext.askExtension).not.toHaveBeenCalled()
    await pass(1 + 10 * MIN)
    expect(lines()).toEqual(['retry error=unknown'])
    ext.askExtension.mockResolvedValue(seen(VEIN))
    await pass(5 * MIN)
    expect(lines()).toEqual(['retry error=unknown', `retry ${LINE}`])
    expect(ext.startExtensionUpdate).not.toHaveBeenCalled()
  })

  it('VoiceS3R だけの席: つながっているあいだは聞き直さない。Vein が後から増減しても残さない', async () => {
    await open()
    await set(alarmConnected, true)
    await pass(10 * MIN)
    await set(veinConnected, true)
    await set(veinConnected, false)
    await pass(20 * MIN)
    expect(lines()).toEqual([`connected ${LINE}`])
    expect(ext.askExtension).toHaveBeenCalledTimes(1)
  })

  it('★ つながる・切れるを繰り返しても、同じ理由は 60 秒に 1 回', async () => {
    await open()
    for (let i = 0; i < 3; i++) {
      await set(veinConnected, true)
      await set(veinConnected, false)
      await pass(10_000)
    }
    expect(lines()).toEqual([`connected ${LINE}`, `lost ${LINE}`])
    await pass(30_000)
    await set(veinConnected, true)
    expect(lines()).toHaveLength(3)
  })

  it('ファームの書き込み中は聞かない', async () => {
    await open()
    ota.running = true
    await set(veinConnected, true)
    await set(veinConnected, false)
    await pass(5 * MIN)
    expect(ext.askExtension).not.toHaveBeenCalled()
  })

  it('retry の返事を待つ間につながったら、その返事は残さない', async () => {
    await open()
    let answer!: (v: unknown) => void
    ext.askExtension.mockReturnValueOnce(new Promise((r) => { answer = r }))
    await pass(5 * MIN)
    await set(veinConnected, true)
    answer(seen())
    await pass(0)
    expect(lines()).toEqual([`connected ${LINE}`])
  })

  it.each([
    ['設定を off にした', () => set(enabled, false)],
    ['運行者端末と分かった', () => set(kiosk, true)],
  ])('%s後は、待っていた返事も残さず、聞きもしない', async (_, stop) => {
    await open()
    const answers: ((v: unknown) => void)[] = []
    ext.askExtension.mockImplementation(() => new Promise((r) => { answers.push(r) }))
    await set(veinConnected, true)
    await set(veinConnected, false)
    await stop()
    answers.forEach(a => a(seen()))
    await pass(20 * MIN)
    expect(answers).toHaveLength(2)
    expect(lines()).toEqual([])
  })
})
