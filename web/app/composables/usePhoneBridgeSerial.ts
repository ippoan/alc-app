/**
 * 携帯の橋渡し (ippoan/hfp-webrtc-bridge の ESP32) との Web Serial の接続 (アプリ全体で 1 組)。
 *
 * ESP32 は携帯のハンズフリー機器として動き、着信・通話の音声・携帯の中の履歴をこの線でやり取りする。携帯は ESP32 1 台に
 * 15 台まで登録でき、ふだんはどれともつながない。どの携帯かは携帯の MAC アドレスで見分ける。つなぎ始めるのは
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
 * ## 携帯の中の履歴
 *
 * ESP32 は自分からは読まないので、こちらが {@link PHONE_HISTORY_INTERVAL_MS} おきと、頼まれたとき (`readHistory`) に読ませる。
 * 登録済みの携帯を 1 台ずつ順につないで読み、1 台ごとに `onHistory`、進み具合と終わりを `onRead` に渡す。
 *
 * ## つなぎっぱなしにする携帯 (`setLive`)
 *
 * 鳴った瞬間に知りたい・席から出たい携帯だけ、ESP32 1 台につき 1 台を選んでつないでおく。選んだ携帯はこの PC が覚え、
 * ESP32 は再起動すると忘れるので、起動の知らせ (VERSION) のたびに送り直す。RINGING などはこの携帯からだけ届く。
 *
 * ## 着信の記録
 *
 * 着信 1 件ごとに、鳴り始め・番号が分かった・出た・終わったのたびに `onCall` へ渡す (`usePhoneCallRecorder` がサーバーへ残す)。
 * 番号は鳴っている間に何度も届くので 1 件にまとめる。通話中の割り込みの着信は番号も終わりも届かないので、鳴り始めだけの
 * 別の 1 件にする。かけた通話 (着信なしの通話) は記録しない。イベントに時刻は無いので、受けた PC の時刻を使う。
 *
 * ## ファームの更新 (`updateFirmware`)
 *
 * 配布中の版 (書き込みページの `manifest.json`) と ESP32 の版 (VERSION) が違えば、このポートのまま書き込む
 * (hfp-webrtc-bridge の `docs/PROTOCOL.md`「ファームの更新」)。OTA_BEGIN → OTA_DATA を ACK ごとに 1 つ (3 秒返事が無ければ
 * 送り直す) → DONE → ESP32 が再起動して確定待ちの版を名乗ったら OTA_CONFIRM。確定しないと 10 分か再起動で元の版に戻るので、
 * 確定までポートは閉じない。更新の再起動で届く VERSION も、ふつうの起動と同じくつながりと読み取りを白紙に戻す。
 */
import { BLE_GW_DEVICES, ARBITRATED_VID } from '~/composables/useSerialArbiter'
import { onPortConnected } from '~/composables/useSerialDeviceManager'
import {
  FRAME, PHONE_COMMAND, PHONE_EVENT, PHONE_OTA, PHONE_STATUS, PhoneFrameParser, PHONE_HISTORY_BUSY, encodeFrame, macBytes, otaChunk, otaErrorText, readHistory, readMac, readMacs, readNumber,
  readOta, readVersion, u32le,
  type PhoneFrame, type PhoneHistoryItem,
} from '~/utils/phone-bridge-frame'
import { appendDiag } from '~/utils/serialDiagLog'
import { isWebSerialSupported } from '~/utils/webserial'

const STORAGE_KEY = 'alc-phone-bridge'
const LIVE_KEY = 'alc-phone-bridge-live'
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
/** 携帯の中の履歴を読む間隔 */
export const PHONE_HISTORY_INTERVAL_MS = 5 * 60_000
/** 履歴の知らせがこれだけ途切れたら、読み取りは終わったことにする (1 台の待ちは最長 40 秒) */
export const PHONE_HISTORY_STALL_MS = 60_000
/** つながる前にすぐ断られたとみなす時間。これより長くかかった失敗 (近くに無い・許可待ち) は読み直さない */
export const PHONE_HISTORY_QUICK_MS = 10_000
/** すぐ断られた携帯を読み直すまでの間。ESP32 は前の携帯を切った直後に次へつなぐので、断られることがある */
export const PHONE_HISTORY_RETRY_MS = 3000
/** 版の返事を待つ時間。返事が無ければ、履歴の形が違う古い版 */
export const PHONE_VERSION_WAIT_MS = 3000
/** 配布中のファーム (書き込みページ。CORS が開いている) */
export const PHONE_FIRMWARE_BASE = 'https://ippoan.github.io/hfp-webrtc-bridge/'
/** 配布中の版を取り直す間隔 */
export const PHONE_FIRMWARE_CHECK_MS = 60 * 60_000
/** OTA の返事を待つ時間。過ぎたら同じものを送り直す */
export const PHONE_OTA_RESEND_MS = 3000
/** 同じ位置で送るのをこれだけ繰り返して進まなければ止める */
export const PHONE_OTA_TRIES = 5
/** DONE の後、再起動して版を名乗るまで待つ時間 */
export const PHONE_OTA_BOOT_MS = 30_000
/** ESP32 1 台に登録できる携帯の数 */
export const PHONE_MAX = 15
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

/** 履歴の読み取りの進み具合 (`left` = 残りの台数、`failed` = 読めなかった台数) */
export type PhoneReadProgress = { state: 'reading', left: number } | { state: 'done' | 'failed' | 'busy', failed: number }

/** ファームの更新の進み具合 (`percent` は送れた割合) */
export interface PhoneFirmwareUpdate {
  state: 'sending' | 'confirming' | 'done' | 'failed'
  percent: number
  message: string
}

/** つながっている ESP32 1 台 */
export interface PhoneBridge {
  key: number
  /** 登録済みの携帯の MAC */
  phones: string[]
  /** つなぎっぱなしにすると決めた携帯の MAC (無ければ null) */
  liveMac: string | null
  /** 版の返事が無い = 仕様の違う古い版。履歴を読めない */
  isOutdated: boolean
  /** ファームの版 (まだ分からなければ null) */
  version: string | null
  /** 更新した版がまだ確定していない (確定しないと元の版に戻る) */
  pendingConfirm: boolean
  /** ファームの更新の進み具合 (更新していなければ null) */
  firmwareUpdate: PhoneFirmwareUpdate | null
  /** 携帯の中の履歴を読んでいる */
  isReading: boolean
  /** 携帯ごとの最後の読み取りの結果 (`code` 0 = 成功。ほかは ESP-IDF の `esp_pbac_status_t`。`auto` = 頼まれずに読んだ) */
  results: Record<string, { code: number, count: number, at: string, auto: boolean }>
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
  history: { phoneMac: string, item: PhoneHistoryItem }[]
  /** 今の読み取りで読めた・読めなかった台数 */
  readOk: number
  readFailed: number
  readTimer: ReturnType<typeof setTimeout> | undefined
  /** 今の携帯を読み始めた時刻 */
  readFrom: number
  /** 1 台ずつ読み直す携帯 */
  retry: string[]
  retrying: boolean
  /** 今の読み取りは頼まれたものでない (つないだ直後・5 分おき) */
  auto: boolean
  retryTimer: ReturnType<typeof setTimeout> | undefined
  /** つないでから 1 度でも履歴を読ませたか */
  hasRead: boolean
  versionTimer: ReturnType<typeof setTimeout> | undefined
  /** ファームの更新中だけ */
  ota: Ota | null
  down: Uint8Array
  downPlaying: boolean
  rxSeq: number | null
  lostFrames: number
}

interface Ota {
  image: Uint8Array
  /** 書き込む版 (manifest の version) */
  version: string
  /** 送るところ = ESP32 が書けたと言ったバイト数 */
  pos: number
  /** 今の位置で送った回数 */
  tries: number
  /** 再送の時計 (DONE の後は再起動を待つ時計) */
  timer: ReturnType<typeof setTimeout> | undefined
  /** `begin` = READY 待ち・`data` = ACK 待ち・`boot` = 再起動待ち・`confirm` = 確定の返事待ち */
  phase: 'begin' | 'data' | 'boot' | 'confirm'
}

const enabled = ref(false)
/** 配布中のファームの版 (取れなければ null) */
const latestFirmware = ref<string | null>(null)
const bridges = ref<PhoneBridge[]>([])
const sessions = new Map<number, Session>()
const passedOver = new Map<SerialPort, number>()
const audioListeners = new Set<(key: number, pcm: Uint8Array) => void>()
const callListeners = new Set<(call: PhoneCallRecord) => void>()
const historyListeners = new Set<(phoneMac: string, items: PhoneHistoryItem[]) => void>()
const readListeners = new Set<(key: number, progress: PhoneReadProgress) => void>()
/** つなぎっぱなしにする携帯 (この PC の全部の ESP32 の分) */
let livePhones: string[] = []
let historyTimer: ReturnType<typeof setInterval> | undefined

let started = false
let scanning = false
let rescan = false
let retryTimer: ReturnType<typeof setTimeout> | null = null
let nextKey = 1

/** 診断ログへ残し、`dev ` を付けて遠隔でも読めるようにする (`useDiagUpload`)。電話番号は入れない */
function log(key: number, message: string): void {
  appendDiag(`dev [PHONE${key}] ${message}`)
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
      const got = readHistory(body)
      if (got) s.history.push(got)
      return
    }
    case PHONE_EVENT.HISTORY_END:
      handleHistoryEnd(s, body)
      return
    case PHONE_EVENT.PHONES:
      state.phones = readMacs(body)
      connectLive(s)
      if (!s.hasRead && state.phones.length) requestHistory(s, null)
      break
    case PHONE_EVENT.PHONE_ADDED:
      state.isPairing = false
      requestHistory(s, readMac(body))
      break
    case PHONE_EVENT.VERSION:
      handleVersion(s, body)
      break
    case PHONE_EVENT.OTA:
      handleOta(s, body)
      return
  }
  log(state.key, `event ${payload[0]}`)
}

/** 途中からつないだときに、今の状態に合わせる */
function handleStatus(s: Session, body: Uint8Array): void {
  const { state } = s
  const bits = body[0] ?? 0
  state.phoneMac = readMac(body.subarray(1)) ?? state.phoneMac
  state.isPhoneConnected = (bits & PHONE_STATUS.CONNECTED) !== 0
  state.isPairing = (bits & PHONE_STATUS.PAIRING) !== 0
  state.isAudioOn = (bits & PHONE_STATUS.AUDIO) !== 0
  if (bits & PHONE_STATUS.IN_CALL) state.callState = 'active'
  else if (bits & PHONE_STATUS.RINGING) ring(s)
  else if (state.callState !== 'idle') finish(s, false)
}

/**
 * 版の返事。**聞いていないのに届いたら ESP32 が起動し直した**ので、つながりと読み取りを白紙に戻す
 * (つなぎっぱなしにする携帯も ESP32 は忘れている)。更新中なら、確かめて確定させる ({@link confirmOta})
 */
function handleVersion(s: Session, body: Uint8Array): void {
  const { version, pendingConfirm } = readVersion(body)
  if (s.versionTimer) {
    clearTimeout(s.versionTimer)
    s.versionTimer = undefined
  }
  else if (s.ota?.phase !== 'confirm') {
    s.state.isPhoneConnected = false
    finish(s, false)
    if (s.state.isReading) endRead(s, 'failed')
  }
  s.state.isOutdated = false
  s.state.version = version
  s.state.pendingConfirm = pendingConfirm
  log(s.state.key, `version ${version}${pendingConfirm ? ' pending' : ''}`)
  if (s.ota?.phase === 'boot' || s.ota?.phase === 'confirm') confirmOta(s, s.ota, version, pendingConfirm)
  connectLive(s)
}

/** OTA の命令・データを送り、返事が無ければ同じものを送り直す。同じ位置で {@link PHONE_OTA_TRIES} 回送って進まなければ止める */
function sendOta(s: Session, ota: Ota, type: number, payload: Uint8Array): void {
  ota.tries += 1
  if (ota.tries > PHONE_OTA_TRIES) return failOta(s, 'ESP32 から返事がありませんでした')
  clearTimeout(ota.timer)
  ota.timer = setTimeout(() => sendOta(s, ota, type, payload), PHONE_OTA_RESEND_MS)
  void s.send(type, payload)
}

function sendChunk(s: Session, ota: Ota): void {
  ota.phase = 'data'
  sendOta(s, ota, FRAME.OTA_DATA, otaChunk(ota.image, ota.pos))
}

function progress(s: Session, state: PhoneFirmwareUpdate['state'], percent: number, message = ''): void {
  s.state.firmwareUpdate = { state, percent, message }
}

/** 更新を始めてから終わるまで (ファームを取っている間も) */
const isUpdating = (s: Session) => s.state.firmwareUpdate?.state === 'sending' || s.state.firmwareUpdate?.state === 'confirming'

function endOta(s: Session): void {
  clearTimeout(s.ota?.timer)
  s.ota = null
}

function failOta(s: Session, message: string): void {
  log(s.state.key, `ota failed: ${message}`)
  progress(s, 'failed', s.state.firmwareUpdate!.percent, message)
  endOta(s)
}

/** OTA の返事: 結果と、ESP32 が書けたバイト数 */
function handleOta(s: Session, body: Uint8Array): void {
  const ota = s.ota
  if (!ota || ota.phase === 'boot' || ota.phase === 'confirm') return
  const { result, written } = readOta(body)
  if (result >= PHONE_OTA.SIZE) return failOta(s, otaErrorText(result))
  if (result === PHONE_OTA.DONE) {
    log(s.state.key, 'ota done')
    progress(s, 'confirming', 100)
    ota.phase = 'boot'
    clearTimeout(ota.timer)
    ota.timer = setTimeout(() => failOta(s, 'ESP32 が新しい版で起動しませんでした'), PHONE_OTA_BOOT_MS)
    return
  }
  // READY・ACK: 書けたところから続ける (返事が届かず送り直した分は、ESP32 が今の位置を教えてくれる)
  if (result === PHONE_OTA.READY || written !== ota.pos) ota.tries = 0
  ota.pos = Math.min(written, ota.image.length)
  progress(s, 'sending', Math.floor(ota.pos * 100 / ota.image.length))
  sendChunk(s, ota)
}

/** 再起動の後の版: 書いた版で確定待ちなら確定させ、確定したら終わり。元の版なら失敗 */
function confirmOta(s: Session, ota: Ota, version: string | null, pendingConfirm: boolean): void {
  if (version !== ota.version) return failOta(s, '新しい版で起動できず、元の版に戻りました。もう一度押してください')
  if (!pendingConfirm) {
    log(s.state.key, 'ota confirmed')
    progress(s, 'done', 100, '更新しました')
    return endOta(s)
  }
  if (ota.phase === 'boot') {
    ota.phase = 'confirm'
    ota.tries = 0
  }
  sendOta(s, ota, FRAME.COMMAND, Uint8Array.of(PHONE_COMMAND.OTA_CONFIRM))
}

/** 配布中のファームの版。取れなければ null */
async function fetchFirmwareVersion(): Promise<string | null> {
  try {
    const res = await fetch(`${PHONE_FIRMWARE_BASE}manifest.json`, { cache: 'no-store' })
    const version = res.ok ? (await res.json() as { version?: unknown }).version : null
    return typeof version === 'string' && version ? version : null
  }
  catch {
    return null
  }
}

/** 配布中の版を取り直す (取れなければ「更新が必要」を出さない) */
async function checkFirmware(): Promise<void> {
  latestFirmware.value = await fetchFirmwareVersion()
}

/** 更新が必要: 版が分かっていて配布中の版と違う (版に答えない古い版は書き込みページで更新する) */
function needsFirmwareUpdate(b: Readonly<PhoneBridge>): boolean {
  return !!b.version && !!latestFirmware.value && b.version !== latestFirmware.value && !b.isOutdated
}

/**
 * ESP32 のファームを配布中の版に書き換える。着信中・通話中・読み取り中・更新中は始めない。
 * 進み具合は `firmwareUpdate` に出す
 */
async function updateFirmware(key: number): Promise<void> {
  const s = sessions.get(key)
  if (!s || isUpdating(s)) return
  if (s.state.callState !== 'idle' || s.state.isReading) {
    progress(s, 'failed', 0, '着信中・通話中・履歴の読み取り中は更新できません。少し待ってからもう一度押してください')
    return
  }
  progress(s, 'sending', 0)
  const version = await fetchFirmwareVersion()
  let image: Uint8Array | null = null
  try {
    const res = await fetch(`${PHONE_FIRMWARE_BASE}hfp_bridge.bin`, { cache: 'no-store' })
    if (res.ok) image = new Uint8Array(await res.arrayBuffer())
  }
  catch { /* 下で失敗にする */ }
  if (!version || !image?.length) return failOta(s, '新しいファームを取得できませんでした。ネットワークを確かめてください')
  // 取っている間に着信・抜かれた
  if (!sessions.has(key) || s.state.callState !== 'idle' || s.state.isReading) {
    return failOta(s, '着信中・通話中・履歴の読み取り中は更新できません。少し待ってからもう一度押してください')
  }
  log(key, `ota begin ${s.state.version} -> ${version} size=${image.length}`)
  const ota: Ota = { image, version, pos: 0, tries: 0, timer: undefined, phase: 'begin' }
  s.ota = ota
  sendOta(s, ota, FRAME.COMMAND, Uint8Array.of(PHONE_COMMAND.OTA_BEGIN, ...u32le(image.length)))
}

/** 選んである携帯とつなぐ。もうつながっていれば何もしない */
function connectLive(s: Session): void {
  const { state } = s
  state.liveMac = state.phones.find(m => livePhones.includes(m)) ?? null
  if (!state.liveMac || (state.isPhoneConnected && state.phoneMac === state.liveMac)) return
  void s.send(FRAME.COMMAND, Uint8Array.of(PHONE_COMMAND.CONNECT, ...macBytes(state.liveMac)))
}

/**
 * 携帯の中の履歴を読ませる (`mac` が null なら登録済みの全部)。
 * @returns 始めた・もう読んでいる = `reading` / 着信中・通話中 = `busy` / その携帯の登録が無い・古い版 = `none`
 */
function requestHistory(s: Session, mac: string | null, auto = true): 'reading' | 'busy' | 'none' {
  const { state } = s
  if (state.isOutdated || (mac ? !state.phones.includes(mac) : state.phones.length === 0)) return 'none'
  if (state.isReading) return 'reading'
  // ファームの更新中は読ませない (ESP32 は更新を BUSY で断る・再起動する)
  if (state.callState !== 'idle' || isUpdating(s)) return 'busy'
  s.history = []
  s.readOk = s.readFailed = 0
  s.retry = []
  s.retrying = false
  s.auto = auto
  s.hasRead = true
  state.isReading = true
  sendHistory(s, mac)
  return 'reading'
}

function sendHistory(s: Session, mac: string | null): void {
  waitRead(s)
  s.readFrom = Date.now()
  void s.send(FRAME.COMMAND, Uint8Array.of(PHONE_COMMAND.HISTORY, ...(mac ? macBytes(mac) : [])))
}

/** すぐ断られた携帯を、間を空けて 1 台ずつ読み直す。もう無ければ false */
function retryNext(s: Session): boolean {
  const mac = s.retry.shift()
  if (!mac) return false
  s.retrying = true
  waitRead(s)
  s.retryTimer = setTimeout(() => sendHistory(s, mac), PHONE_HISTORY_RETRY_MS)
  emitRead(s, { state: 'reading', left: s.retry.length + 1 })
  return true
}

function waitRead(s: Session): void {
  clearTimeout(s.readTimer)
  s.readTimer = setTimeout(() => endRead(s, 'failed'), PHONE_HISTORY_STALL_MS)
}

function emitRead(s: Session, progress: PhoneReadProgress): void {
  for (const fn of readListeners) fn(s.state.key, progress)
}

function endRead(s: Session, state: 'done' | 'failed' | 'busy'): void {
  clearTimeout(s.readTimer)
  clearTimeout(s.retryTimer)
  s.state.isReading = false
  emitRead(s, { state, failed: s.readFailed + s.retry.length })
}

/** 携帯 1 台分の終わり: 結果・着信の件数・不在の件数・携帯の MAC・残りの台数 */
function handleHistoryEnd(s: Session, body: Uint8Array): void {
  const mac = readMac(body.subarray(3))
  const left = body[9] ?? 0
  const items = s.history.filter(h => h.phoneMac === mac).map(h => h.item)
  s.history = []
  log(s.state.key, `history result=${body[0]} items=${items.length} left=${left}`)
  if (mac) s.state.results[mac] = { code: body[0]!, count: items.length, at: now(), auto: s.auto }
  if (mac && body[0] === 0) {
    s.readOk += 1
    if (items.length) for (const fn of historyListeners) fn(mac, items)
  }
  else if (mac && !s.retrying && Date.now() - s.readFrom < PHONE_HISTORY_QUICK_MS) s.retry.push(mac)
  else if (mac) s.readFailed += 1
  s.readFrom = Date.now()
  if (!s.state.isReading) return
  if (body[0] === PHONE_HISTORY_BUSY) return endRead(s, 'busy')
  if (left === 0) return retryNext(s) ? undefined : endRead(s, s.readOk ? 'done' : 'failed')
  waitRead(s)
  emitRead(s, { state: 'reading', left })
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
  else if (frame.type === FRAME.LOG) {
    const line = new TextDecoder().decode(frame.payload).trimEnd()
    // 履歴の読み取りの行 (つながり・断られた理由) だけは遠隔でも読めるように送る
    appendDiag(`${line.includes(' history: ') ? 'dev ' : ''}[PHONE${s.state.key}-FW] ${line}`)
  }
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
      key, phones: [], liveMac: null, isOutdated: false, version: null, pendingConfirm: false, firmwareUpdate: null, isReading: false, results: {}, phoneMac: null, isPhoneConnected: false, isPairing: false, callState: 'idle', callerId: null, isAudioOn: false,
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
    readOk: 0,
    readFailed: 0,
    readTimer: undefined,
    readFrom: 0,
    retry: [],
    retrying: false,
    auto: true,
    retryTimer: undefined,
    hasRead: false,
    versionTimer: undefined,
    ota: null,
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
  const ask = (command: number) => session.send(FRAME.COMMAND, Uint8Array.of(command))
  const answered = (ms: number) => Promise.race([firstFrame, reading.then(() => false), wait(ms)])

  void ask(PHONE_COMMAND.STATUS)
  let ok = await answered(PHONE_BRIDGE_PROBE_MS)
  if (!ok) {
    try {
      await port.setSignals({ dataTerminalReady: false, requestToSend: true })
      await wait(RESET_PULSE_MS)
      await port.setSignals({ dataTerminalReady: false, requestToSend: false })
    }
    catch { /* 信号線を動かせないドライバでも、フレームが届けば使う */ }
    ok = await answered(PHONE_BRIDGE_BOOT_MS)
    if (ok) void ask(PHONE_COMMAND.STATUS)
  }
  if (!ok || !started) {
    if (!ok) passedOver.set(port, Date.now())
    await session.close()
    return
  }

  sessions.set(key, session)
  bridges.value = [...bridges.value, session.state]
  log(key, 'connected')
  session.versionTimer = setTimeout(() => {
    session.versionTimer = undefined
    session.state.isOutdated = true
    log(key, 'no version reply')
  }, PHONE_VERSION_WAIT_MS)
  void ask(PHONE_COMMAND.VERSION)
  void ask(PHONE_COMMAND.PHONES)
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
  clearTimeout(s.versionTimer)
  if (s.state.isReading) endRead(s, 'failed')
  if (s.ota) failOta(s, 'ESP32 が外れました')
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
  historyTimer = setInterval(() => sessions.forEach(s => requestHistory(s, null)), PHONE_HISTORY_INTERVAL_MS)
  void scan()
}

async function stop(): Promise<void> {
  started = false
  clearInterval(historyTimer)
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
    livePhones = (localStorage.getItem(LIVE_KEY) ?? '').split(',').filter(Boolean)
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

  async function command(key: number, ...bytes: number[]): Promise<void> {
    await sessions.get(key)?.send(FRAME.COMMAND, Uint8Array.of(...bytes))
  }

  /** つなぎっぱなしにする携帯を選ぶ (null でやめる)。この PC が覚える */
  function setLive(key: number, mac: string | null): void {
    const s = sessions.get(key)
    if (!s) return
    livePhones = [...livePhones.filter(m => !s.state.phones.includes(m)), ...(mac ? [mac] : [])]
    try {
      localStorage.setItem(LIVE_KEY, livePhones.join(','))
    }
    catch { /* 保存できなくても、このセッションのあいだは値を保つ */ }
    if (!mac) void command(key, PHONE_COMMAND.DISCONNECT)
    connectLive(s)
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
    /** 配布中のファームの版 (取れなければ null) */
    latestFirmware: readonly(latestFirmware),
    checkFirmware,
    needsFirmwareUpdate,
    updateFirmware,
    /** つながっている ESP32 (挿した順) */
    bridges: computed<readonly Readonly<PhoneBridge>[]>(() => bridges.value),
    start,
    setEnabled,
    requestPort,
    answer: (key: number) => command(key, PHONE_COMMAND.ANSWER),
    /** 通話中なら切る、着信中なら拒否 */
    hangup: (key: number) => command(key, PHONE_COMMAND.HANGUP),
    setLive,
    /** 携帯の中の履歴を読ませる ({@link requestHistory}) */
    readHistory: (key: number, mac: string | null) => {
      const s = sessions.get(key)
      return s ? requestHistory(s, mac, false) : 'none'
    },
    /** 携帯の登録を消す */
    removePhone: (key: number, mac: string) => command(key, PHONE_COMMAND.REMOVE, ...macBytes(mac)),
    /** 2 分間、新しい携帯の登録を受け付ける (前の携帯の登録は残る) */
    pair: (key: number) => command(key, PHONE_COMMAND.PAIR),
    cancelPair: (key: number) => command(key, PHONE_COMMAND.PAIR_CANCEL),
    sendAudio,
    /** 相手の声 (s16le 8 kHz) を受ける。止める関数を返す (下の 3 つも同じ) */
    onAudio: (fn: (key: number, pcm: Uint8Array) => void) => listen(audioListeners, fn),
    /** 着信の記録を受ける (同じ id で、分かったことが増えるたびに届く) */
    onCall: (fn: (call: PhoneCallRecord) => void) => listen(callListeners, fn),
    /** 携帯の中の履歴を受ける (携帯 1 台ごと) */
    onHistory: (fn: (phoneMac: string, items: PhoneHistoryItem[]) => void) => listen(historyListeners, fn),
    /** 履歴の読み取りの進み具合を受ける */
    onRead: (fn: (key: number, progress: PhoneReadProgress) => void) => listen(readListeners, fn),
  }
}
