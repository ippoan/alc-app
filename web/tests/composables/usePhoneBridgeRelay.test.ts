import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { nextTick, reactive, ref, shallowRef } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { withSetup } from '../helpers/with-setup'

const h = vi.hoisted(() => ({ serial: null as any, audio: null as any, rtc: null as any, onChunk: null as any }))
mockNuxtImport('usePhoneBridgeSerial', () => () => h.serial)
mockNuxtImport('usePhoneBridgeAudio', () => (fn: unknown) => { h.onChunk = fn; return h.audio })
const getSignalingToken = vi.hoisted(() => vi.fn())
mockNuxtImport('useSignalingToken', () => () => ({ getSignalingToken }))
mockNuxtImport('useWebRtc', () => (...args: unknown[]) => { h.rtc.args = args; return h.rtc })

import { PHONE_REOPEN_MS, PHONE_REPICK_MS, PHONE_TEXT_CALLER, PHONE_TEXT_HANGUP, usePhoneBridgeRelay, usePhoneBridgeStatus } from '~/composables/usePhoneBridgeRelay'
import { readReloadContext, resetReloadContext } from '~/composables/useKioskScreen'

const OUT = { id: 'out' }
const VOICE = { id: 'voice' }

describe('usePhoneBridgeRelay', () => {
  let app: ReturnType<typeof withSetup>[1]
  let hear: (key: number, pcm: Uint8Array) => void
  /** つないだ ESP32 2 台 */
  let phone: { key: number, callState: string, callerId: string | null }
  let other: typeof phone
  const offAudio = vi.fn()
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(null, { status: 200 }))
  const status = usePhoneBridgeStatus()
  const flush = async () => { for (let i = 0; i < 5; i++) { await nextTick(); await vi.advanceTimersByTimeAsync(0) } }

  beforeEach(async () => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    resetReloadContext()
    vi.stubGlobal('fetch', fetchMock)
    getSignalingToken.mockResolvedValue('seat.jwt')
    phone = reactive({ key: 1, callState: 'idle', callerId: null as string | null })
    other = reactive({ key: 2, callState: 'idle', callerId: null as string | null })
    h.serial = {
      bridges: ref([phone, other]),
      start: vi.fn(),
      answer: vi.fn(async () => {}),
      hangup: vi.fn(async () => {}),
      sendAudio: vi.fn(),
      onAudio: (fn: typeof hear) => { hear = fn; return offAudio },
    }
    h.audio = { isBlocked: ref(false), start: vi.fn(async () => OUT), play: vi.fn(), setRemote: vi.fn(), stop: vi.fn() }
    const rtc = h.rtc = {
      isConnected: ref(false),
      isPeerConnected: ref(false),
      isChatOpen: ref(false),
      remoteStream: shallowRef<unknown>(null),
      receivedTexts: ref<{ text: string, at: number }[]>([]),
      error: ref<string | null>(null),
      connect: vi.fn(async () => { rtc.disconnect(); rtc.isConnected.value = true }),
      startStreaming: vi.fn(async () => {}),
      sendText: vi.fn(() => true),
      disconnect: vi.fn(() => {
        rtc.isConnected.value = rtc.isPeerConnected.value = rtc.isChatOpen.value = false
        rtc.remoteStream.value = null
        rtc.receivedTexts.value = []
      }),
    };
    [, app] = withSetup(() => usePhoneBridgeRelay())
    await flush()
  })
  afterEach(() => {
    app.unmount()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  async function ring() {
    phone.callState = 'ringing'
    await flush()
  }
  async function pickUp() {
    h.rtc.isPeerConnected.value = true
    h.rtc.remoteStream.value = VOICE
    await flush()
    h.rtc.isChatOpen.value = true
    await flush()
  }
  async function talk() {
    await ring()
    await pickUp()
    phone.callState = 'active'
    await flush()
  }
  async function seatLeaves() {
    h.rtc.isPeerConnected.value = false
    h.rtc.remoteStream.value = null
    await flush()
  }

  it('画面が開いたら接続を始め、音声を先に用意する', () => {
    expect(h.serial.start).toHaveBeenCalledTimes(1)
    expect(h.audio.start).toHaveBeenCalledTimes(1)
    expect(h.rtc.args).toEqual(['device', { chat: true }])
    expect(status.roomId.value).toBeNull()
  })

  it('★ 着信で phone- の部屋に入り、携帯の音を載せる。番号は部屋の id に入れない', async () => {
    phone.callerId = '0312345678'
    await ring()
    const [url, room] = h.rtc.connect.mock.calls[0]
    expect(url).toMatch(/^ws/)
    expect(room).toMatch(/^phone-[0-9a-f-]+$/)
    expect(room).not.toContain('0312345678')
    expect(getSignalingToken).toHaveBeenCalledWith('admin')
    expect(h.rtc.connect.mock.calls[0].slice(2)).toEqual(['room', 'seat.jwt'])
    expect(h.rtc.startStreaming).toHaveBeenCalledWith(OUT)
    expect(status.roomId.value).toBe(room)
    expect(h.serial.answer).not.toHaveBeenCalled()
    expect(readReloadContext().blocked).toBe(1)
  })

  it('★ 音声の経路がつながってから応答し、部屋を一覧から消す (ほかの席を鳴らし続けない)', async () => {
    await ring()
    h.rtc.isPeerConnected.value = true
    h.rtc.remoteStream.value = VOICE
    await flush()
    expect(h.serial.answer).not.toHaveBeenCalled()
    fetchMock.mockRejectedValueOnce(new Error('offline')) // 消せなくても通話は続ける
    h.rtc.isChatOpen.value = true
    await flush()
    expect(h.serial.answer).toHaveBeenCalledTimes(1)
    expect(h.audio.setRemote).toHaveBeenLastCalledWith(VOICE)
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toMatch(/^http/)
    expect(url).toContain(`/active-rooms/${status.roomId.value}?token=seat.jwt`)
    expect(init).toEqual({ method: 'DELETE' })
  })

  it('★ 音声を両方向に渡す (応答する前の音は渡さない)', async () => {
    const pcm = Uint8Array.of(0, 0x40)
    await ring()
    hear(1, pcm)
    expect(h.audio.play).not.toHaveBeenCalled()
    await pickUp()
    hear(1, pcm)
    expect(h.audio.play).toHaveBeenCalledWith(Float32Array.of(0.5))
    h.onChunk(Float32Array.of(0.5))
    expect(h.serial.sendAudio).toHaveBeenCalledWith(1, pcm)
    // 別の携帯の音は混ぜない
    h.audio.play.mockClear()
    hear(2, pcm)
    expect(h.audio.play).not.toHaveBeenCalled()
  })

  it('★ 電話番号はつながった後にデータチャネルで席へ送る (後から届いた番号も)', async () => {
    await ring()
    phone.callerId = '0312345678'
    await flush()
    expect(h.rtc.sendText).not.toHaveBeenCalled()
    await pickUp()
    expect(h.rtc.sendText).toHaveBeenCalledWith(`${PHONE_TEXT_CALLER}0312345678`)
  })

  it('★ 相手が切ったら部屋を閉じる', async () => {
    await talk()
    expect(status.roomId.value).not.toBeNull()
    phone.callState = 'idle'
    await flush()
    expect(status.roomId.value).toBeNull()
    expect(h.rtc.isConnected.value).toBe(false)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(h.rtc.connect).toHaveBeenCalledTimes(1)
    expect(h.serial.hangup).not.toHaveBeenCalled()
    expect(readReloadContext().blocked).toBe(0)
  })

  it('★ 席が「切る」を押したら携帯を切る。ほかの文字では切らない', async () => {
    await talk()
    h.rtc.receivedTexts.value = [{ text: 'x', at: 0 }]
    await flush()
    expect(h.serial.hangup).not.toHaveBeenCalled()
    h.rtc.receivedTexts.value = [{ text: 'x', at: 0 }, { text: PHONE_TEXT_HANGUP, at: 0 }]
    await flush()
    expect(h.serial.hangup).toHaveBeenCalledTimes(1)
  })

  it('★ 2 台目が鳴っても、先に鳴った方が終わるまで席に出さない。終わったらそちらを出す', async () => {
    await ring()
    const first = status.roomId.value
    other.callState = 'ringing'
    await flush()
    expect(status.roomId.value).toBe(first)
    phone.callState = 'idle'
    await flush()
    expect(status.roomId.value).not.toBe(first)
    expect(status.bridge.value?.key).toBe(2)
    await pickUp()
    expect(h.serial.answer).toHaveBeenCalledWith(2)
  })

  it('★ 鳴っている ESP32 が抜けたら部屋を閉じる', async () => {
    await ring()
    phone.callState = 'idle' // 抜けたときは接続の側が鳴り終わりにする
    h.serial.bridges.value = [other]
    await flush()
    expect(status.roomId.value).toBeNull()
  })

  it('★ 携帯の本体で出た・本体からかけた通話には関わらない', async () => {
    await ring()
    phone.callState = 'active'
    await flush()
    expect(status.roomId.value).toBeNull()
    expect(h.serial.answer).not.toHaveBeenCalled()
    expect(h.serial.hangup).not.toHaveBeenCalled()
  })

  it('★ 応答の前に席が抜けたら、新しい部屋で鳴らし直す (携帯は切らない)', async () => {
    await ring()
    const first = status.roomId.value
    h.rtc.isPeerConnected.value = true
    await flush()
    await seatLeaves()
    expect(status.roomId.value).not.toBe(first)
    await vi.advanceTimersByTimeAsync(PHONE_REPICK_MS * 2)
    expect(h.serial.hangup).not.toHaveBeenCalled()
  })

  it('★ 通話中に席との接続が切れたら鳴らし直し、出直せば続く (応答は送り直さない)', async () => {
    await talk()
    await seatLeaves()
    expect(h.rtc.connect).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(PHONE_REPICK_MS - 1000)
    await pickUp()
    await vi.advanceTimersByTimeAsync(PHONE_REPICK_MS * 2)
    expect(h.serial.answer).toHaveBeenCalledTimes(1)
    expect(h.serial.hangup).not.toHaveBeenCalled()
  })

  it('★ 出直す席が無ければ切る。途中でもう 1 度切れても待ち時間は延びない', async () => {
    await talk()
    await seatLeaves()
    await vi.advanceTimersByTimeAsync(PHONE_REPICK_MS / 2)
    h.rtc.isPeerConnected.value = true
    await flush()
    await seatLeaves()
    await vi.advanceTimersByTimeAsync(PHONE_REPICK_MS / 2)
    expect(h.serial.hangup).toHaveBeenCalledTimes(1)
  })

  it('鍵が取れなくても部屋に入ろうとし (失敗して入り直す)、一覧を消す口には空の鍵を送る', async () => {
    getSignalingToken.mockResolvedValue(null)
    await ring()
    expect(h.rtc.connect.mock.calls[0][3]).toBeUndefined()
    await pickUp()
    expect(fetchMock.mock.calls[0]![0]).toMatch(/\?token=$/)
  })

  it('★ signaling に入れない・切れたら入り直す', async () => {
    h.rtc.connect.mockRejectedValueOnce(new Error('token'))
    await ring()
    expect(status.error.value).toContain('知らせられませんでした')
    await vi.advanceTimersByTimeAsync(PHONE_REOPEN_MS)
    await flush()
    expect(h.rtc.connect).toHaveBeenCalledTimes(2)
    expect(status.error.value).toBeNull()
    h.rtc.isConnected.value = false
    await flush()
    h.rtc.error.value = 'シグナリングサーバー接続エラー'
    await flush()
    await vi.advanceTimersByTimeAsync(PHONE_REOPEN_MS)
    expect(h.rtc.connect).toHaveBeenCalledTimes(3)
  })

  it('★ 通話中に signaling だけ切れても、音声が続いている間は入り直さない', async () => {
    await talk()
    h.rtc.isConnected.value = false
    await flush()
    await vi.advanceTimersByTimeAsync(PHONE_REOPEN_MS * 2)
    expect(h.rtc.connect).toHaveBeenCalledTimes(1)
  })

  it('用意・接続を待つあいだに鳴りやんだら、何も残さない', async () => {
    let release!: () => void
    h.audio.start.mockImplementationOnce(() => new Promise((r) => { release = () => r(OUT) }))
    await ring()
    phone.callState = 'idle'
    await flush()
    release()
    await flush()
    expect(h.rtc.connect).not.toHaveBeenCalled()

    for (const fail of [false, true]) {
      h.rtc.connect.mockImplementationOnce(() => new Promise<void>((r, j) => { release = () => fail ? j(new Error('x')) : r() }))
      await ring()
      phone.callState = 'idle'
      await flush()
      release()
      await flush()
    }
    expect(h.rtc.startStreaming).not.toHaveBeenCalled()
    expect(status.error.value).toBeNull()
  })

  it('音声を用意できない・止められているのを画面から読める', async () => {
    h.audio.isBlocked.value = true
    h.serial.bridges.value = []
    await flush()
    expect(status.audioBlocked.value).toBe(true)
    h.audio.start.mockRejectedValueOnce(new Error('x'))
    h.serial.bridges.value = [phone]
    await flush()
    expect(status.error.value).toBe('音声を用意できませんでした')
  })

  it('★ 画面が消えたら、こちらで受けた通話は切る', async () => {
    await talk()
    app.unmount()
    expect(h.serial.hangup).toHaveBeenCalledTimes(1)
    expect(offAudio).toHaveBeenCalled()
    expect(h.audio.stop).toHaveBeenCalled()
    expect(status.roomId.value).toBeNull()
  })
})
