// 席の機体がつながったまま止まった・席の鍵を取り直せないときの警告と音 (Refs ippoan/alc-app#1324)。
// 無音の判定は useVeinSerial.test.ts、鍵の失効の判定は useManagerDeviceToken.test.ts が見る。
// ここは「いつ手放し・いつ警告し・いつ鳴らすか」。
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
const vein = { silent: false, pending: false }
// 手放す = 切断として見える (実物は arbiter の release → onClose)
const dropSilent = vi.fn(async () => { veinConnected.value = false })
mockNuxtImport('useVeinSerial', () => () => ({
  isConnected: readonly(veinConnected),
  connect: async () => false,
  isSilent: () => vein.silent,
  dropSilent,
  hasPendingRequest: () => vein.pending,
  alarm: { start: () => {}, stop: () => {} },
}))

const rooms = { isWatching: ref(true), joinedRoomId: ref<string | null>(null), callingRooms: ref<string[]>([]) }
mockNuxtImport('useActiveRooms', () => () => ({ start: () => {}, stop: () => {}, ...rooms }))

const enabled = ref<boolean | null>(true)
mockNuxtImport('useAlarmDeviceSetting', () => () => ({ enabled: readonly(enabled), setEnabled: vi.fn() }))

const key = { lapsed: false, stage: ref<string | null>(null) }
const getManagerJwt = vi.fn(async () => null)
mockNuxtImport('useManagerDeviceToken', () => () => ({
  prefetchManagerJwt: async () => true,
  setDisconnectDeadline: () => {},
  clearDisconnectDeadline: () => {},
  isKeyLapsed: () => key.lapsed,
  lastFailureStage: key.stage,
  getManagerJwt,
}))

const kiosk = ref(false)
vi.mock('~/composables/useDeviceToken', () => ({ isKioskTerminal: () => kiosk.value }))

const ota = vi.hoisted(() => ({ running: false }))
vi.mock('~/composables/useSerialOta', () => ({ isSerialOtaRunning: () => ota.running }))

const { playWarning } = vi.hoisted(() => ({ playWarning: vi.fn() }))
vi.mock('~/utils/chime', () => ({ playWarning }))

type Mod = typeof import('~/composables/useAlarmWatch')
let mod: Mod
let seat: ReturnType<Mod['useSeatWarning']>
let app: { unmount: () => void }

/** 時間を 1 秒ずつ進める (秒ごとに watch を流す) */
async function pass(seconds: number) {
  for (let i = 0; i < seconds; i++) {
    vi.advanceTimersByTime(1000)
    await nextTick()
  }
}

/** 鍵の失効を `network` か `device` の段で始める */
function lapse(stage: string) {
  key.lapsed = true
  key.stage.value = stage
}

/** `seconds` のあいだに鳴った回数 */
async function soundsIn(seconds: number): Promise<number> {
  playWarning.mockClear()
  await pass(seconds)
  return playWarning.mock.calls.length
}

describe('useAlarmWatch — 席の警告', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    alarmConnected = ref(false)
    veinConnected = ref(false)
    Object.assign(vein, { silent: false, pending: false })
    rooms.isWatching.value = true
    rooms.joinedRoomId.value = null
    rooms.callingRooms.value = []
    enabled.value = true
    kiosk.value = false
    ota.running = false
    key.lapsed = false
    key.stage.value = null
    vi.clearAllMocks()
    vi.resetModules()
    mod = await import('~/composables/useAlarmWatch')
    seat = mod.useSeatWarning()
    ;[, app] = withSetup(() => mod.useAlarmWatch())
    veinConnected.value = true
    await nextTick()
  })

  afterEach(async () => {
    // 見張りは設定 off でしか止まらない
    enabled.value = false
    await nextTick()
    app.unmount()
    vi.useRealTimers()
  })

  it('★ つながったまま無音 → 手放す → 2 分で警告と繰り返しの音 → 行がまた来る (つながる) → 両方止まる', async () => {
    vein.silent = true
    await pass(20)
    expect(dropSilent).toHaveBeenCalledTimes(1)
    expect(seat.warning.value).toBeNull()
    await pass(119)
    expect(playWarning).not.toHaveBeenCalled()

    await pass(1)
    expect(seat.warning.value).toBe('device')
    expect(playWarning).toHaveBeenCalledTimes(1)
    expect(await soundsIn(10)).toBe(2)

    vein.silent = false
    veinConnected.value = true
    await nextTick()
    expect(seat.warning.value).toBeNull()
    expect(await soundsIn(300)).toBe(0)
  })

  it('正常に行が来ているあいだは、手放しも警告もしない', async () => {
    await pass(1800)
    expect(dropSilent).not.toHaveBeenCalled()
    expect(seat.warning.value).toBeNull()
    expect(playWarning).not.toHaveBeenCalled()
  })

  it('無音が 1 回だけ (スリープから戻った直後) なら手放さない', async () => {
    vein.silent = true
    await pass(10)
    vein.silent = false
    await pass(10)
    vein.silent = true
    await pass(10)
    expect(dropSilent).not.toHaveBeenCalled()
  })

  it('VoiceS3R がつながっている席では、Vein が無音でも手放さない (席の鍵の機体ではない)', async () => {
    alarmConnected.value = true
    vein.silent = true
    await pass(300)
    expect(dropSilent).not.toHaveBeenCalled()
  })

  it('ファームの書き込み中は、無音でも鍵が取れなくても何もしない', async () => {
    ota.running = true
    vein.silent = true
    lapse('sign')
    await pass(600)
    expect(dropSilent).not.toHaveBeenCalled()
    expect(seat.warning.value).toBeNull()
    expect(getManagerJwt).not.toHaveBeenCalled()
  })

  it('★ 鍵が切れて取り直しも失敗したまま 2 分続いたら同じ警告を出し、取れたら止まる。点呼は閉じない (expired は立てない)', async () => {
    lapse('sign')
    await pass(119)
    expect(seat.warning.value).toBeNull()
    // 自分でも取り直しを試す
    expect(getManagerJwt).toHaveBeenCalled()
    await pass(1)
    expect(seat.warning.value).toBe('device')
    expect(mod.useSeatDisconnectGrace().expired.value).toBe(false)
    expect(await soundsIn(10)).toBeGreaterThan(0)

    // 取り直しの最中 (失敗の段が消えているあいだ) も警告は残る
    key.stage.value = null
    await pass(10)
    expect(seat.warning.value).toBe('device')

    key.lapsed = false
    await pass(10)
    expect(seat.warning.value).toBeNull()
    expect(await soundsIn(60)).toBe(0)
  })

  it('通信やサーバーの拒否で取れないときは、USB ではない理由にする', async () => {
    lapse('token-exchange')
    await pass(120)
    expect(seat.warning.value).toBe('network')
  })

  it('一時的な失敗 (2 分より前に取れた) では鳴らない。続きでなければ数え直す', async () => {
    lapse('nonce')
    await pass(100)
    key.lapsed = false
    await pass(10)
    lapse('nonce')
    await pass(100)
    expect(seat.warning.value).toBeNull()
    expect(playWarning).not.toHaveBeenCalled()
  })

  it('スリープしていた時間は「失敗が続いた」と数えない', async () => {
    lapse('nonce')
    await pass(10)
    vi.setSystemTime(Date.now() + 8 * 3600_000)
    await pass(10)
    expect(seat.warning.value).toBeNull()
  })

  it('Vein がほかの要求に使われているあいだ (指静脈の登録など) は、鍵の失敗を数えない', async () => {
    vein.pending = true
    lapse('sign')
    await pass(240)
    expect(seat.warning.value).toBeNull()
  })

  it('通話中・着信中は鳴らさず表示だけ。終われば鳴る。購読が切れて残った古い着信では黙らない', async () => {
    rooms.joinedRoomId.value = 'room-1'
    lapse('nonce')
    await pass(130)
    expect(seat.warning.value).toBe('network')
    expect(playWarning).not.toHaveBeenCalled()

    rooms.joinedRoomId.value = null
    rooms.callingRooms.value = ['room-2']
    expect(await soundsIn(10)).toBe(0)

    rooms.isWatching.value = false
    expect(await soundsIn(10)).toBeGreaterThan(0)
  })

  it('「音を止める」で音だけ止まり、表示は残る。直った後の次の警告ではまた鳴る', async () => {
    lapse('nonce')
    await pass(120)
    seat.muteSound()
    await nextTick()
    expect(seat.soundMuted.value).toBe(true)
    expect(await soundsIn(60)).toBe(0)
    expect(seat.warning.value).toBe('network')

    key.lapsed = false
    await pass(10)
    expect(seat.soundMuted.value).toBe(false)
    lapse('nonce')
    expect(await soundsIn(130)).toBeGreaterThan(0)
  })

  it('設定を off にしたら、警告も音も止まる', async () => {
    veinConnected.value = false
    await pass(125)
    expect(seat.warning.value).toBe('device')
    enabled.value = false
    await nextTick()
    expect(seat.warning.value).toBeNull()
    expect(await soundsIn(300)).toBe(0)
  })

  it('運行者端末 (キオスク) と分かったら、警告も音も止まり、以後も出さない', async () => {
    lapse('nonce')
    await pass(125)
    expect(seat.warning.value).toBe('network')
    kiosk.value = true
    await nextTick()
    expect(seat.warning.value).toBeNull()
    veinConnected.value = false
    expect(await soundsIn(300)).toBe(0)
    expect(seat.warning.value).toBeNull()
  })
})

describe('useAlarmWatch — 一度もつながっていない席', () => {
  it('時間がたっても警告しない', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    veinConnected = ref(false)
    enabled.value = true
    kiosk.value = false
    vi.clearAllMocks()
    vi.resetModules()
    const fresh = await import('~/composables/useAlarmWatch')
    const [, a] = withSetup(() => fresh.useAlarmWatch())
    lapse('no-alarm-device')
    await pass(600)
    expect(fresh.useSeatWarning().warning.value).toBeNull()
    expect(playWarning).not.toHaveBeenCalled()
    enabled.value = false
    await nextTick()
    a.unmount()
    vi.useRealTimers()
  })
})
