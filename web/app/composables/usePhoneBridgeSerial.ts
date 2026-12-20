/**
 * 携帯の橋渡し (ippoan/hfp-webrtc-bridge の ESP32) との Web Serial の接続 (アプリ全体で 1 組)。
 *
 * ESP32 は携帯のハンズフリー機器として動き、着信・通話の音声・携帯の中の履歴をこの線でやり取りする。**ESP32 1 台につながる
 * 携帯は 1 台**なので、携帯の数だけ挿す (`bridges`)。どの携帯かは携帯の MAC アドレスで見分ける。つなぎ始めるのは
 * トップ画面 (`pages/index.vue`) の 1 か所で、各画面は状態を読むだけ。「この端末で使う」(`enabled`) を入れた PC でだけ開く。
 *
 * ## `useSerialArbiter` に載せない理由
 *
 * あちらは 115200 bps の行指向で `DEVICE` と聞いて機種を見分けるが、ESP32 は 1500000 bps のバイナリで
 * 答えない。USB シリアル変換チップの VID も別 (arbiter は 0x303A だけを開く) なので、取り合いにもならない。
 * FC-1200 の側 (`useFc1200Serial`) もこの VID を候補から外している。
 *
 * ## 見分け方
 *
 * 記述子では分からないので、開いたら状態 (STATUS) を聞き、正しいフレームが返れば本物とみなす。返らないときだけ
 * DTR / RTS で再起動させてもう一度待つ。**先に再起動はさせない** — 携帯とつながり直すまで 10 秒以上かかり、その間の着信を取りこぼす。
 *
 * ## 音声 (この PC から出た通話だけ)
 *
 * こちらの声は、**相手の声を 1 つ受けるたびにすぐ 1 つ、同じ長さで返す**。自分の時計で送ると、ATOM の変換チップが受信を
 * 落とす (hfp-webrtc-bridge の `docs/PROTOCOL.md`)。返す音がまだ無ければ無音を返す。既定の受信バッファ (255 バイト) では
 * 画面の描画が少し詰まっただけであふれるので `bufferSize` を広げる。
 *
 * ## 着信の記録
 *
 * 着信 1 件ごとに、鳴り始め・番号が分かった・出た・終わったのたびに `onCall` へ渡す (`usePhoneCallRecorder` がサーバーへ残す)。
 * 番号は鳴っている間に何度も届くので 1 件にまとめる。通話中の割り込みの着信は番号も終わりも届かないので、鳴り始めだけの
 * 別の 1 件にする。かけた通話 (着信なしの通話) は記録しない。イベントに時刻は無いので、受けた PC の時刻を使う。
 */
import { BLE_GW_DEVICES, ARBITRATED_VID } from '~/composables/useSerialArbiter'
import { onPortConnected } from '~/composables/useSerialDeviceManager'
import {
  FRAME, PHONE_COMMAND, PHONE_EVENT, PHONE_STATUS, PhoneFrameParser, encodeFrame, readHistory, readMac, readNumber,
  type PhoneFrame, type PhoneHistoryItem,
} from '~/utils/phone-bridge-frame'
import { appendDiag } from '~/utils/serialDiagLog'
import { isWebSerialSupported } from '~/utils/webserial'

const STORAGE_KEY = 'alc-phone-bridge'
const BAUD_RATE = 1_500_000
const BUFFER_SIZE = 16384
const RESET_PULSE_MS = 100
/** 状態の返事を待つ時間 */
export const PHONE_BRIDGE_PROBE_MS = 2000
/** 再起動させた後、起動のログを待つ時間 */
export const PHONE_BRIDGE_BOOT_MS = 5000
/** 挿さっていない・開けなかったポートを探し直す間隔 */
export const PHONE_BRIDGE_RETRY_MS = 30_000
/** 橋渡しでなかったポートをもう一度試すまでの間隔 (試すたびに相手を再起動させるので長め) */
export const PHONE_BRIDGE_PASS_OVER_MS = 10 * 60_000
/** 返す声をためる量。これだけたまってから返し始め (40 ms)、あふれた分 (200 ms 超) は古い方から捨てる */
const DOWN_START_BYTES = 640
const DOWN_MAX_BYTES = 3200

/** 基板の USB シリアル変換チップ (無印 ESP32 はネイティブ USB を持たない) */
const BRIDGE_DEVICES = BLE_GW_DEVICES.filter(d => d.vid !== ARBITRATED_VID)

export type PhoneCallState = 'idle' | 'ringing' | 'active'

/** 着信 1 件の記録 (`PUT /api/tenko/phone-calls/{id}` の形) */
export interface PhoneCallRecord {
  id: string
  phone_mac: string
  caller_number: string | null
  started_at: string
  answered_at: string | null
  ended_at: string | null
}

/** つながっている ESP32 1 台 */
export interface PhoneBridge {
  key: number
  /** つながっている (最後につながった) 携帯の MAC。まだ分からなければ null */
  phoneMac: string | null
  isPhoneConnected: boolean
  /** 新しい携帯の登録を受け付けている */
  isPairing: boolean
  callState: PhoneCallState
  /** 相手の電話番号。個人情報なのでログ・部屋の id・signaling には出さない */
  callerId: string | null
  isAudioOn: boolean
}

interface Session {
  state: PhoneBridge
  port: SerialPort
  send: (type: number, payload: Uint8Array) => Promise<void>
  close: () => Promise<void>
  /** 今の着信の記録 */
  call: PhoneCallRecord | null
  /** 通話中の割り込みの着信をもう記録したか */
  interrupted: boolean
  history: PhoneHistoryItem[]
  down: Uint8Array
  downPlaying: boolean
  rxSeq: number | null
  lostFrames: number
}

const enabled = ref(false)
const bridges = ref<PhoneBridge[]>([])
const sessions = new Map<number, Session>()
const passedOver = new Map<SerialPort, number>()
const audioListeners = new Set<(key: number, pcm: Uint8Array) => void>()
const callListeners = new Set<(call: PhoneCallRecord) => void>()
const historyListeners = new Set<(phoneMac: string, items: PhoneHistoryItem[]) => void>()

let started = false
let scanning = false
let rescan = false
let retryTimer: ReturnType<typeof setTimeout> | null = null
let nextKey = 1

function log(key: number, message: string): void {
  appendDiag(`[PHONE${key}] ${message}`)
  console.log(`[PHONE${key}] ${message}`)
}

const now = () => new Date().toISOString()

function emitCall(call: PhoneCallRecord): void {
  for (const fn of callListeners) fn({ ...call })
}

function newCall(s: Session, number: string | null): PhoneCallRecord | null {
  // 携帯が分からない着信は残せない (つながった知らせに必ず入るので、ふつうは起きない)
  if (!s.state.phoneMac) return null
  return { id: crypto.randomUUID(), phone_mac: s.state.phoneMac, caller_number: number, started_at: now(), answered_at: null, ended_at: null }
}

function ring(s: Session): void {
  if (s.state.callState === 'active') {
    if (s.interrupted) return
    s.interrupted = true
    const extra = newCall(s, null)
    if (extra) emitCall(extra)
    return
  }
  if (s.state.callState === 'ringing') return
  s.state.callState = 'ringing'
  s.call = newCall(s, s.state.callerId)
  if (s.call) emitCall(s.call)
}

/** 通話・着信が終わった。`ended` = 携帯が終わりを知らせた (false は Bluetooth が切れた等で、終わりの時刻が分からない) */
function finish(s: Session, ended: boolean): void {
  if (s.call && ended) {
    s.call.ended_at = now()
    emitCall(s.call)
  }
  s.call = null
  s.interrupted = false
  s.state.callState = 'idle'
  s.state.callerId = null
}

function handleEvent(s: Session, payload: Uint8Array): void {
  const { state } = s
  const body = payload.subarray(1)
  switch (payload[0]) {
    case PHONE_EVENT.PHONE_CONNECTED:
      state.phoneMac = readMac(body) ?? state.phoneMac
      state.isPhoneConnected = true
      state.isPairing = false
      requestHistory(s)
      break
    case PHONE_EVENT.PHONE_DISCONNECTED:
      state.isPhoneConnected = false
      state.isAudioOn = false
      finish(s, false)
      break
    case PHONE_EVENT.RINGING:
      state.phoneMac = readMac(body) ?? state.phoneMac
      ring(s)
      break
    case PHONE_EVENT.CALLER_ID: {
      const number = readNumber(body)
      if (!number || state.callState === 'active') return
      state.callerId = number
      if (s.call && !s.call.caller_number) {
        s.call.caller_number = number
        emitCall(s.call)
      }
      return
    }
    case PHONE_EVENT.CALL_ACTIVE:
      state.callState = 'active'
      if (s.call) {
        s.call.answered_at = now()
        emitCall(s.call)
      }
      break
    case PHONE_EVENT.CALL_ENDED:
      finish(s, true)
      break
    case PHONE_EVENT.AUDIO_ON:
      state.isAudioOn = true
      s.down = new Uint8Array(0)
      s.downPlaying = false
      break
    case PHONE_EVENT.AUDIO_OFF:
      state.isAudioOn = false
      log(state.key, `lost frames=${s.lostFrames}`)
      s.lostFrames = 0
      break
    case PHONE_EVENT.STATUS:
      handleStatus(s, body)
      break
    case PHONE_EVENT.HISTORY: {
      const item = readHistory(body)
      if (item) s.history.push(item)
      return
    }
    case PHONE_EVENT.HISTORY_END: {
      const items = s.history
      s.history = []
      log(state.key, `history result=${body[0]} items=${items.length}`)
      if (body[0] === 0 && state.phoneMac && items.length) {
        for (const fn of historyListeners) fn(state.phoneMac, items)
      }
      return
    }
  }
  log(state.key, `event ${payload[0]}`)
}

/** 途中からつないだときに、今の状態に合わせる */
function handleStatus(s: Session, body: Uint8Array): void {
  const { state } = s
  const bits = body[0] ?? 0
  const wasConnected = state.isPhoneConnected
  state.phoneMac = readMac(body.subarray(1)) ?? state.phoneMac
  state.isPhoneConnected = (bits & PHONE_STATUS.CONNECTED) !== 0
  state.isPairing = (bits & PHONE_STATUS.PAIRING) !== 0
  state.isAudioOn = (bits & PHONE_STATUS.AUDIO) !== 0
  if (bits & PHONE_STATUS.IN_CALL) state.callState = 'active'
  else if (bits & PHONE_STATUS.RINGING) ring(s)
  else if (state.callState !== 'idle') finish(s, false)
  if (state.isPhoneConnected && !wasConnected) requestHistory(s)
}

/** 携帯の中の履歴を読む (この画面が動いていなかった間の着信を埋める)。着信中・通話中は読めないので、次につながったときに任せる */
function requestHistory(s: Session): void {
  s.history = []
  void s.send(FRAME.COMMAND, Uint8Array.of(PHONE_COMMAND.HISTORY))
}

/** 受けた音 1 つに、同じ長さの声を返す (足りなければ無音を返して、ため直す) */
function echoAudio(s: Session, length: number): void {
  if (s.down.length >= DOWN_START_BYTES) s.downPlaying = true
  if (s.down.length < length) s.downPlaying = false
  let out = new Uint8Array(length)
  if (s.downPlaying) {
    out = s.down.slice(0, length)
    s.down = s.down.slice(length)
  }
  void s.send(FRAME.AUDIO_DOWN, out)
}

function handleFrame(s: Session, frame: PhoneFrame): void {
  if (s.rxSeq !== null) s.lostFrames += (frame.seq - s.rxSeq - 1) & 0xFF
  s.rxSeq = frame.seq
  if (frame.type === FRAME.AUDIO_UP) {
    echoAudio(s, frame.payload.length)
    for (const fn of audioListeners) fn(s.state.key, frame.payload)
  }
  else if (frame.type === FRAME.EVENT) handleEvent(s, frame.payload)
  else if (frame.type === FRAME.LOG) appendDiag(`[PHONE${s.state.key}-FW] ${new TextDecoder().decode(frame.payload).trimEnd()}`)
}

const wait = (ms: number) => new Promise<boolean>(resolve => setTimeout(() => resolve(false), ms))

/** 開いて本物か確かめる。本物なら握ったままにする */
async function tryOpen(port: SerialPort): Promise<void> {
  try {
    await port.open({ baudRate: BAUD_RATE, bufferSize: BUFFER_SIZE })
  }
  catch {
    // ほかのタブが使っている・挿した直後でまだ準備中
    return
  }
  const writer = port.writable!.getWriter()
  const parser = new PhoneFrameParser()
  let active = true
  let txSeq = 0
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null
  let onFirstFrame!: () => void
  const firstFrame = new Promise<boolean>((resolve) => { onFirstFrame = () => resolve(true) })
  const key = nextKey++

  const session: Session = {
    // 画面に出す状態。確かめている間の知らせ (つながっている携帯など) も取りこぼさないよう、先に作っておく
    state: reactive<PhoneBridge>({
      key, phoneMac: null, isPhoneConnected: false, isPairing: false, callState: 'idle', callerId: null, isAudioOn: false,
    }),
    port,
    async send(type, payload) {
      try {
        await writer.write(encodeFrame(type, txSeq++, payload))
      }
      catch { /* 抜かれた。受信の側が片付ける */ }
    },
    async close() {
      active = false
      await reader?.cancel().catch(() => {})
      await reading
      writer.releaseLock()
      await port.close().catch(() => {})
    },
    call: null,
    interrupted: false,
    history: [],
    down: new Uint8Array(0),
    downPlaying: false,
    rxSeq: null,
    lostFrames: 0,
  }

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
            handleFrame(session, frame)
          }
        }
      }
      catch { /* 上の while で取り直す */ }
      reader.releaseLock()
    }
  }
  const reading = readLoop()
  const askStatus = () => session.send(FRAME.COMMAND, Uint8Array.of(PHONE_COMMAND.STATUS))
  const answered = (ms: number) => Promise.race([firstFrame, reading.then(() => false), wait(ms)])

  void askStatus()
  let ok = await answered(PHONE_BRIDGE_PROBE_MS)
  if (!ok) {
    try {
      await port.setSignals({ dataTerminalReady: false, requestToSend: true })
      await wait(RESET_PULSE_MS)
      await port.setSignals({ dataTerminalReady: false, requestToSend: false })
    }
    catch { /* 信号線を動かせないドライバでも、フレームが届けば使う */ }
    ok = await answered(PHONE_BRIDGE_BOOT_MS)
    if (ok) void askStatus()
  }
  if (!ok || !started) {
    if (!ok) passedOver.set(port, Date.now())
    await session.close()
    return
  }

  sessions.set(key, session)
  bridges.value = [...bridges.value, session.state]
  log(key, 'connected')
  // 抜かれたら片付けて探し直す (自分で閉じたときは sessions から先に外れている)
  void reading.then(async () => {
    if (!sessions.has(key)) return
    log(key, 'disconnected')
    drop(session)
    await session.close()
    scheduleScan()
  })
}

/** 一覧から外して、鳴っている・通話中なら終わったことにする (終わりの時刻は分からない) */
function drop(s: Session): void {
  sessions.delete(s.state.key)
  bridges.value = bridges.value.filter(b => b.key !== s.state.key)
  s.state.isPhoneConnected = false
  s.state.isAudioOn = false
  finish(s, false)
}

function scheduleScan(delay = PHONE_BRIDGE_RETRY_MS): void {
  if (retryTimer) clearTimeout(retryTimer)
  retryTimer = setTimeout(() => void scan(), delay)
}

async function scan(): Promise<void> {
  if (!started) return
  if (scanning) {
    rescan = true
    return
  }
  scanning = true
  rescan = false
  try {
    for (const port of await navigator.serial.getPorts()) {
      const { usbVendorId, usbProductId } = port.getInfo()
      const match = BRIDGE_DEVICES.some(d => d.vid === usbVendorId && (d.pid === undefined || d.pid === usbProductId))
      const held = [...sessions.values()].some(s => s.port === port)
      const passed = Date.now() - (passedOver.get(port) ?? -Infinity) < PHONE_BRIDGE_PASS_OVER_MS
      if (match && !held && !passed && started) await tryOpen(port)
    }
  }
  finally {
    scanning = false
  }
  // 2 台目が後から挿さることもあるので、つながっていても探し続ける
  if (started) scheduleScan(rescan ? 0 : PHONE_BRIDGE_RETRY_MS)
}

function start(): void {
  if (started || !enabled.value || !isWebSerialSupported()) return
  started = true
  void scan()
}

async function stop(): Promise<void> {
  started = false
  if (retryTimer) clearTimeout(retryTimer)
  passedOver.clear()
  const open = [...sessions.values()]
  open.forEach(drop)
  await Promise.all(open.map(s => s.close()))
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
  onPortConnected((port) => {
    passedOver.delete(port)
    if (started) scheduleScan(1000)
  })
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

  /** ポートの許可を取る (ボタンから呼ぶ。ESP32 1 台ごとに 1 回) */
  async function requestPort(): Promise<void> {
    try {
      passedOver.delete(await navigator.serial.requestPort({
        filters: BRIDGE_DEVICES.map(d => ({ usbVendorId: d.vid, ...(d.pid !== undefined && { usbProductId: d.pid }) })),
      }))
    }
    catch {
      return // 選ばずに閉じた
    }
    void scan()
  }

  async function command(key: number, cmd: number): Promise<void> {
    await sessions.get(key)?.send(FRAME.COMMAND, Uint8Array.of(cmd))
  }

  /** こちらの声をためる。実際に送るのは相手の声を受けたとき ({@link echoAudio}) */
  function sendAudio(key: number, pcm: Uint8Array): void {
    const s = sessions.get(key)
    if (!s?.state.isAudioOn) return
    const next = new Uint8Array(s.down.length + pcm.length)
    next.set(s.down)
    next.set(pcm, s.down.length)
    s.down = next.slice(Math.max(0, next.length - DOWN_MAX_BYTES))
  }

  function listen<T>(set: Set<T>, fn: T): () => void {
    set.add(fn)
    return () => set.delete(fn)
  }

  return {
    isSupported: isWebSerialSupported(),
    enabled: readonly(enabled),
    /** つながっている ESP32 (挿した順) */
    bridges: computed<readonly Readonly<PhoneBridge>[]>(() => bridges.value),
    start,
    setEnabled,
    requestPort,
    answer: (key: number) => command(key, PHONE_COMMAND.ANSWER),
    /** 通話中なら切る、着信中なら拒否 */
    hangup: (key: number) => command(key, PHONE_COMMAND.HANGUP),
    /** 2 分間、新しい携帯の登録を受け付ける (登録できたら前の携帯の登録は消える) */
    pair: (key: number) => command(key, PHONE_COMMAND.PAIR),
    cancelPair: (key: number) => command(key, PHONE_COMMAND.PAIR_CANCEL),
    sendAudio,
    /** 相手の声 (s16le 8 kHz) を受ける。止める関数を返す (下の 2 つも同じ) */
    onAudio: (fn: (key: number, pcm: Uint8Array) => void) => listen(audioListeners, fn),
    /** 着信の記録を受ける (同じ id で、分かったことが増えるたびに届く) */
    onCall: (fn: (call: PhoneCallRecord) => void) => listen(callListeners, fn),
    /** 携帯の中の履歴を受ける (携帯とつながるたびに 1 回) */
    onHistory: (fn: (phoneMac: string, items: PhoneHistoryItem[]) => void) => listen(historyListeners, fn),
  }
}
