/**
 * 携帯の橋渡し (ippoan/hfp-webrtc-bridge の ESP32) との Web Serial の接続 (アプリ全体で 1 本)。
 *
 * ESP32 は携帯のハンズフリー機器として動き、着信・通話の音声をこの線でやり取りする。つなぎ始めるのは
 * トップ画面 (`pages/index.vue` の `usePhoneBridgeRelay`) の 1 か所で、各画面は状態を読むだけ。
 * 「この端末で使う」(`enabled`) を入れた PC でだけポートを開く。
 *
 * ## `useSerialArbiter` に載せない理由
 *
 * あちらは 115200 bps の行指向で `DEVICE` と聞いて機種を見分けるが、ESP32 は 921600 bps のバイナリで
 * 答えない。USB シリアル変換チップの VID も別 (arbiter は 0x303A だけを開く) なので、取り合いにもならない。
 * FC-1200 の側 (`useFc1200Serial`) もこの VID を候補から外している。
 *
 * ## 見分け方
 *
 * 記述子では分からないので、開いたら DTR / RTS で ESP32 を再起動させ、正しいフレーム (起動のログ) が
 * 届いたら本物とみなす。再起動は、今の状態を問い合わせる命令が無いための最初からのやり直しも兼ねる
 * (途中からつなぐと着信中・通話中かが分からない)。届かなければ閉じ、しばらくおいて試し直す。
 *
 * ## データ量
 *
 * 音声は片道 毎秒 50 フレーム・約 16 KB。既定の受信バッファ (255 バイト) では画面の描画が少し詰まっただけで
 * あふれるので `bufferSize` を広げる。送る側は書き込みが詰まったら音声だけ捨て、遅れをためない。
 */
import { BLE_GW_DEVICES, ARBITRATED_VID } from '~/composables/useSerialArbiter'
import { onPortConnected } from '~/composables/useSerialDeviceManager'
import { FRAME, PHONE_COMMAND, PHONE_EVENT, PhoneFrameParser, encodeFrame, type PhoneFrame } from '~/utils/phone-bridge-frame'
import { appendDiag } from '~/utils/serialDiagLog'
import { isWebSerialSupported } from '~/utils/webserial'

const STORAGE_KEY = 'alc-phone-bridge'
const BAUD_RATE = 921600
const BUFFER_SIZE = 16384
const RESET_PULSE_MS = 100
/** 起動のログを待つ時間 */
export const PHONE_BRIDGE_PROBE_MS = 5000
/** つながっていない間に探し直す間隔 */
export const PHONE_BRIDGE_RETRY_MS = 30_000
/** 書き終わっていない音声フレームの上限。ESP32 がためるのも 200 ms まで */
const MAX_PENDING_AUDIO = 10

/** 基板の USB シリアル変換チップ (無印 ESP32 はネイティブ USB を持たない) */
const BRIDGE_DEVICES = BLE_GW_DEVICES.filter(d => d.vid !== ARBITRATED_VID)

export type PhoneCallState = 'idle' | 'ringing' | 'active'

const enabled = ref(false)
const isConnected = ref(false)
const isPhoneConnected = ref(false)
const callState = ref<PhoneCallState>('idle')
/** 相手の電話番号。個人情報なのでログ・部屋の id・signaling には出さない */
const callerId = ref<string | null>(null)
const isAudioOn = ref(false)

let started = false
let scanning = false
let retryTimer: ReturnType<typeof setTimeout> | null = null
let current: { port: SerialPort, writer: WritableStreamDefaultWriter<Uint8Array>, close: () => Promise<void> } | null = null
let txSeq = 0
let pendingAudio = 0
let rxSeq: number | null = null
let lostFrames = 0
const audioListeners = new Set<(pcm: Uint8Array) => void>()

function log(message: string): void {
  appendDiag(`[PHONE] ${message}`)
  console.log(`[PHONE] ${message}`)
}

function resetState(): void {
  isConnected.value = false
  isPhoneConnected.value = false
  callState.value = 'idle'
  callerId.value = null
  isAudioOn.value = false
  rxSeq = null
  lostFrames = 0
  pendingAudio = 0
}

function handleEvent(payload: Uint8Array): void {
  switch (payload[0]) {
    case PHONE_EVENT.PHONE_CONNECTED:
      isPhoneConnected.value = true
      break
    case PHONE_EVENT.PHONE_DISCONNECTED:
      // 通話中に Bluetooth が切れた分の CALL_ENDED は届かないことがある
      isPhoneConnected.value = false
      isAudioOn.value = false
      callState.value = 'idle'
      callerId.value = null
      break
    case PHONE_EVENT.RINGING:
      if (callState.value === 'idle') callState.value = 'ringing'
      break
    case PHONE_EVENT.CALLER_ID:
      callerId.value = new TextDecoder().decode(payload.subarray(1)) || null
      return
    case PHONE_EVENT.CALL_ACTIVE:
      callState.value = 'active'
      break
    case PHONE_EVENT.CALL_ENDED:
      callState.value = 'idle'
      callerId.value = null
      break
    case PHONE_EVENT.AUDIO_ON:
      isAudioOn.value = true
      break
    case PHONE_EVENT.AUDIO_OFF:
      isAudioOn.value = false
      log(`lost frames=${lostFrames}`)
      lostFrames = 0
      break
  }
  log(`event ${payload[0]}`)
}

function handleFrame(frame: PhoneFrame): void {
  if (rxSeq !== null) lostFrames += (frame.seq - rxSeq - 1) & 0xFF
  rxSeq = frame.seq
  if (frame.type === FRAME.AUDIO_UP) {
    for (const fn of audioListeners) fn(frame.payload)
  }
  else if (frame.type === FRAME.EVENT) handleEvent(frame.payload)
  else if (frame.type === FRAME.LOG) appendDiag(`[PHONE-FW] ${new TextDecoder().decode(frame.payload).trimEnd()}`)
}

/** 開いて本物か確かめる。本物なら握ったまま true */
async function tryOpen(port: SerialPort): Promise<boolean> {
  try {
    await port.open({ baudRate: BAUD_RATE, bufferSize: BUFFER_SIZE })
  }
  catch {
    // ほかのタブが使っている・挿した直後でまだ準備中
    return false
  }
  const writer = port.writable!.getWriter()
  const parser = new PhoneFrameParser()
  let active = true
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null
  let onFirstFrame!: () => void
  const firstFrame = new Promise<boolean>((resolve) => { onFirstFrame = () => resolve(true) })

  async function readLoop(): Promise<void> {
    // 再起動中の ROM の出力は速度が違い、framing error で readable が壊れる。port は生きていて新しい
    // readable が出るので取り直す。抜かれたときは readable が null になって抜ける
    while (active && port.readable) {
      reader = port.readable.getReader()
      try {
        while (active) {
          const { value, done } = await reader.read()
          if (done) break
          for (const frame of parser.feed(value)) {
            onFirstFrame()
            handleFrame(frame)
          }
        }
      }
      catch { /* 上の while で取り直す */ }
      reader.releaseLock()
    }
  }

  async function close(): Promise<void> {
    active = false
    await reader?.cancel().catch(() => {})
    await reading
    writer.releaseLock()
    await port.close().catch(() => {})
  }

  const reading = readLoop()
  try {
    await port.setSignals({ dataTerminalReady: false, requestToSend: true })
    await new Promise(resolve => setTimeout(resolve, RESET_PULSE_MS))
    await port.setSignals({ dataTerminalReady: false, requestToSend: false })
  }
  catch { /* 信号線を動かせないドライバでも、フレームが届けば使う */ }

  const timeout = new Promise<boolean>(resolve => setTimeout(() => resolve(false), PHONE_BRIDGE_PROBE_MS))
  const ok = await Promise.race([firstFrame, reading.then(() => false), timeout])
  if (!ok || !started) {
    await close()
    resetState()
    return false
  }

  const session = { port, writer, close }
  current = session
  isConnected.value = true
  log('connected')
  // 抜かれたら片付けて探し直す (自分で閉じたときは current が先に外れている)
  void reading.then(async () => {
    if (current !== session) return
    current = null
    log('disconnected')
    await close()
    resetState()
    scheduleScan()
  })
  return true
}

function scheduleScan(delay = PHONE_BRIDGE_RETRY_MS): void {
  if (retryTimer) clearTimeout(retryTimer)
  retryTimer = setTimeout(() => void scan(), delay)
}

async function scan(): Promise<void> {
  if (!started || scanning || current) return
  scanning = true
  try {
    for (const port of await navigator.serial.getPorts()) {
      const { usbVendorId, usbProductId } = port.getInfo()
      const match = BRIDGE_DEVICES.some(d => d.vid === usbVendorId && (d.pid === undefined || d.pid === usbProductId))
      if (match && started && await tryOpen(port)) return
    }
  }
  finally {
    scanning = false
  }
  if (started) scheduleScan()
}

async function write(type: number, payload: Uint8Array): Promise<void> {
  if (!current) return
  try {
    await current.writer.write(encodeFrame(type, txSeq++, payload))
  }
  catch { /* 抜かれた。受信の側が片付ける */ }
}

function start(): void {
  if (started || !enabled.value || !isWebSerialSupported()) return
  started = true
  void scan()
}

async function stop(): Promise<void> {
  started = false
  if (retryTimer) clearTimeout(retryTimer)
  const session = current
  current = null
  await session?.close()
  resetState()
}

let initialized = false
function init(): void {
  if (initialized) return
  initialized = true
  try {
    enabled.value = localStorage.getItem(STORAGE_KEY) === 'on'
  }
  catch { /* localStorage が使えない環境では使わない扱い */ }
  // 挿した直後は準備中で開けないことがあるので 1 秒おく
  onPortConnected(() => { if (started) scheduleScan(1000) })
}

export function usePhoneBridgeSerial() {
  init()

  /** 「この端末で使う」を切り替える */
  function setEnabled(v: boolean): void {
    enabled.value = v
    try {
      localStorage.setItem(STORAGE_KEY, v ? 'on' : 'off')
    }
    catch { /* 保存できなくても、このセッションのあいだは値を保つ */ }
    if (v) start()
    else void stop()
  }

  /** ポートの許可を取る (ボタンから呼ぶ) */
  async function requestPort(): Promise<void> {
    try {
      await navigator.serial.requestPort({
        filters: BRIDGE_DEVICES.map(d => ({ usbVendorId: d.vid, ...(d.pid !== undefined && { usbProductId: d.pid }) })),
      })
    }
    catch {
      return // 選ばずに閉じた
    }
    void scan()
  }

  /** こちらの声を 20 ms ぶん送る。音声の通り道が閉じている間と、書き込みが詰まっている間は捨てる */
  function sendAudio(pcm: Uint8Array): void {
    if (!isAudioOn.value || pendingAudio >= MAX_PENDING_AUDIO) return
    pendingAudio += 1
    void write(FRAME.AUDIO_DOWN, pcm).then(() => { pendingAudio = Math.max(0, pendingAudio - 1) })
  }

  /** 相手の声 (s16le 8 kHz) を受ける。止める関数を返す */
  function onAudio(fn: (pcm: Uint8Array) => void): () => void {
    audioListeners.add(fn)
    return () => audioListeners.delete(fn)
  }

  return {
    isSupported: isWebSerialSupported(),
    enabled: readonly(enabled),
    isConnected: readonly(isConnected),
    isPhoneConnected: readonly(isPhoneConnected),
    callState: readonly(callState),
    callerId: readonly(callerId),
    start,
    setEnabled,
    requestPort,
    answer: () => write(FRAME.COMMAND, Uint8Array.of(PHONE_COMMAND.ANSWER)),
    /** 通話中なら切る、着信中なら拒否 */
    hangup: () => write(FRAME.COMMAND, Uint8Array.of(PHONE_COMMAND.HANGUP)),
    sendAudio,
    onAudio,
  }
}
