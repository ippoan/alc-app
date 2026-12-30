import { isKioskTerminal } from '~/composables/useDeviceToken'
import { isSerialOtaRunning } from '~/composables/useSerialOta'
import { playWarning } from '~/utils/chime'
import { readUsbPorts, usbPortsLine } from '~/utils/usb-ports'
/**
 * 据置警告デバイス (Atom VoiceS3R / USB) の見張りを、ロールタブに関わらずアプリで 1 本だけ動かす。
 *
 * 見張り = 着信購読 (useActiveRooms.start) と警告デバイスへの接続 (useAlarmDevice.connect)。
 * **この 2 つは必ず対で動かす** — 購読せずに接続すると heartbeat が `HB NG signaling` になり
 * デバイスが鳴る (useAlarmDevice 冒頭の規約)。止めるときも対で止める。
 *
 * 呼び口はトップ画面 (pages/index.vue) の 1 か所。運行管理者の PC は運行者などのタブを
 * ログイン無しで使うので、運行管理者タブ (ManagerAlarmBar) に入るまで繋がないと、
 * 警告デバイスが未接続のままになる (Refs #231)。ManagerAlarmBar は表示と「接続」ボタンだけ。
 *
 * 動かすのは「この端末で使う」(useAlarmDeviceSetting が true) かつ Web Serial が使えるときだけ。
 * **運行者端末 (キオスク) では設定が on でも動かさない** — 着信で鳴るのは運行管理者席だけ。キオスクの鍵の
 * 資格情報を持つ、またはキオスクの鍵の JWT が取れた (Vein Station・CoreS3 の署名) ブラウザを運行者端末とし、
 * 一度そう分かったら見張りを止めてこのセッションのあいだは始め直さない。運行管理者の PC には
 * キオスクの資格情報を保存せず、席の鍵の機体はキオスクの鍵として署名しないので、席では立たない
 * (2026-12-02 実機: 本社の運行者端末の Vein Base が IT点呼の着信で鳴った)。
 * 止めるのは設定を off にしたときだけ — ロールタブ切替やトップ画面の unmount では止めない (#205)。
 *
 * ## 運行管理者の鍵のトークンの先取り (Refs ippoan/alc-app#387)
 *
 * 警告デバイスが繋がるたびに、運行管理者の鍵のトークンを 1 回取りに行く。開発用の印
 * (`isDevDevice('manager-device')`) は鍵のトークンを 1 度取ったときに立つが、Google ログイン済みの
 * 席は管理者のトークンで足りてしまい、取りに行く引き金が他に無い (測定台とキオスクには
 * 同じ先取りが既にある — `useBpStationDeviceToken` / `useHubClaim`)。
 * トークンの cache が有効なあいだは通信しない。失敗しても何も起こさない
 * (`useManagerDeviceToken().prefetchManagerJwt`)。
 *
 * 繋がった直後は警告デバイスの準備が間に合わず、先取りが失敗することがある。席にはほかに取り直す
 * 引き金が無い (heartbeat はトークンに触らない) ので、**その接続につき 1 回だけ**
 * `PREFETCH_RETRY_DELAY_MS` 後に先取りを呼び直す。2 回目も失敗したらそれ以上は試さない
 * (定周期の取り直しにはしない)。待っているあいだに切れたとき・見張りをやめたときは取り消す。
 * 繋がり直せば、また 1 回ぶん試せる。取れれば `managerJwtRecoveredCount` が増え、席の鍵で読む
 * 画面が自分で読み直す。
 *
 * ## 切断の猶予 (Refs ippoan/alc-app#387)
 *
 * 繋がっていた警告デバイスが切れたら、`SEAT_DISCONNECT_GRACE_MS` 後を期限として運行管理者の鍵の
 * トークンに入れ (`setDisconnectDeadline`)、それまでの残り秒を `useSeatDisconnectGrace()` に出す
 * (`ManagerAlarmBar` が読む)。期限までに繋がり直せば期限を外し、何も起きない。期限を切るのは
 * トークンの側で、ここの 1 秒ごとの処理は表示の残り秒のためだけ。**起動直後・リロード直後の
 * 「まだ繋がっていない」では始めない** (一度繋がってから切れたときだけ)。設定を off にして
 * 見張りをやめたときは、猶予なしでその場で期限を切る。
 *
 * ## Vein Base を運行管理者席の鍵にする席
 *
 * VoiceS3R の代わりに Vein Base の鍵を運行管理者席として登録した席では、Vein Base が席の鍵を持つ
 * (署名を頼む相手は `useManagerDeviceToken` が選ぶ)。そのため見張りを始めたときに Vein Base も
 * arbiter に登録し、上の先取りと切断の猶予は「席の鍵の機体 (VoiceS3R か Vein Base) が 1 つでも
 * 繋がっているか」で動かす。
 * Vein のポートは指静脈・キオスクの鍵と共有なので、見張りをやめても手放さない (`useNfcReader` と同じ)。
 *
 * ## Vein Base を警告デバイスにする席
 *
 * VoiceS3R が繋がっていない席では、Vein Base が警告デバイスを兼ねる: VoiceS3R と同じ heartbeat
 * (`useAlarmDevice().heartbeatLine`) を Vein Base へ送る (`useVeinSerial().alarm`)。機体は初回の
 * `HB OK` で武装し、途切れたら自分で鳴る。VoiceS3R が繋がったら Vein Base へは `HB OFF` を送って
 * 見張りを解く (送らずにやめると、途切れたとみなして鳴る)。設定を off にして見張りをやめたときも
 * `HB OFF` を送って解く。VoiceS3R は抜けば済むが、Vein は運行者端末の指静脈の読み取りにも使い
 * 挿したままなので、送らないと off にした端末でいつまでも鳴る。
 *
 * 猶予の 2 分が過ぎてから繋がり直すまでのあいだは `useSeatDisconnectGrace().expired` が true
 * (IT点呼 の受け画面が、開いている点呼を閉じて理由を出すのに読む)。設定を off にして自分で
 * 見張りをやめた席では true にしない (警告デバイスを使わない席と同じ表示のままにする)。
 *
 * ## つながったまま止まった席の警告 (Refs ippoan/alc-app#1324)
 *
 * つながっているあいだ `SEAT_CHECK_INTERVAL_MS` ごとに 2 つを見る (`isSerialOtaRunning` のあいだは見ない)。
 * - **無音**: 席の鍵を Vein が持つ席 (VoiceS3R が無い) で、Vein から行が来なくなったらポートを手放す。
 *   以後は上の「切断の猶予」と同じ (掴み直せれば何も起きず、2 分たてば `expired`)。スリープから戻った
 *   直後は行がまだ来ていないだけなので、続けて 2 回無音だったときだけ手放す
 * - **鍵の失効**: 席の鍵のトークンが切れて取り直しも失敗したままなら、自分でも取り直しながら数え、
 *   `SEAT_KEY_LAPSED_MS` 続いたら警告する。1 回の失敗では警告しない。Vein がほかの要求 (指静脈の登録は
 *   最長 4 分) に使われて署名できないあいだは数えない。`expired` は立てない — 通信が戻れば取り直せるので、
 *   開いている点呼までは閉じない
 *
 * 警告 (`useSeatWarning().warning`) は `expired` か鍵の失効のあいだ。画面は `ManagerAlarmBar` の `warning-only`
 * (app.vue が全画面共通で 1 つ置く)、音はここが PC から繰り返し鳴らす (機体は止まっているので頼らない)。
 * 通話中・着信中と、利用者が「音を止める」を押した後は鳴らさない。直れば両方止まり、次の警告ではまた鳴る。
 *
 * ## PC から機械が見えているかの記録 (Refs ippoan/alc-app#1324)
 *
 * 機械が止まったとき「USB ごと見えなくなった」「見えているが無音」「ドライバの異常」を後から見分けるため、拡張に
 * つながっている機械を聞いて (`utils/usb-ports`) 診断ログに `[vein] usb_ports reason=…` の 1 行を残す。
 * - `connected` / `lost`: 席の鍵の機体がつながった・切れたとき。前と同じ文でも残す (「見えているのに無音」の証拠)。
 *   切れた理由は、直前の `[SERIAL] close port … reason=…` の行で読む
 * - `retry`: 1 台もつながっていないあいだ `USB_PORTS_RETRY_MS` ごと (一度もつながっていない画面でも)。前に残した文と
 *   同じなら残さない
 *
 * 画面には出さず、聞けなくても `error=…` を残すだけ (ここから拡張の更新は始めさせない)。
 */

/** 警告デバイスが切れてから、運行管理者の鍵のトークンを使えなくするまでの猶予 (ms) */
export const SEAT_DISCONNECT_GRACE_MS = 120_000

/**
 * 接続時の先取りが失敗してから、1 回だけ試し直すまでの待ち (ms)。
 *
 * 数え始めるのは**失敗が確定した時点** (接続の時点ではない) なので、1 回目の署名の待ち
 * (`utils/alarm-sign.ts` の 10 秒) とは重ならない。値を 10 秒ちょうどにしないのは、警告デバイスが
 * 署名に応えずに待ちが切れた直後 (応答が遅れて届きうる間合い) に次の署名を頼まないため。
 * 利用者が「更新」を押すより先に直る程度の短さに留める。
 */
export const PREFETCH_RETRY_DELAY_MS = 15_000

/** 無音と鍵の失効を見る間隔 (ms) */
export const SEAT_CHECK_INTERVAL_MS = 10_000
/** 鍵が切れて取り直しも失敗したまま、これだけ続いたら警告する (ms)。取り直しは 60 秒おきなので 2 回以上試している */
export const SEAT_KEY_LAPSED_MS = SEAT_DISCONNECT_GRACE_MS
/** 鍵の失効を数えるとき、1 回の確かめで足す上限 (ms)。スリープしていた時間を「失敗が続いた」と数えない */
const MAX_CHECK_GAP_MS = 60_000
/** 警告音を鳴らす間隔 (ms) */
export const SEAT_WARNING_SOUND_INTERVAL_MS = 5000

/** 1 台もつながっていないあいだ、PC から機械が見えているかを聞き直す間隔 (ms) */
export const USB_PORTS_RETRY_MS = 5 * 60_000
/** 同じ理由で続けて聞かない間隔 (ms)。つながる・切れるを繰り返す席で、聞きすぎない */
export const USB_PORTS_MIN_GAP_MS = 60_000

type UsbPortsReason = 'connected' | 'lost' | 'retry'
/** 理由ごとの、最後に聞いた時刻 */
const usbPortsAskedAt: Partial<Record<UsbPortsReason, number>> = {}
/** 最後に残した文 (`error=…` も含む) */
let lastUsbPortsText: string | null = null

/** PC から機械が見えているかを聞いて 1 行残す。`isStale` = 返事が来たとき、もう残さなくてよいか */
async function recordUsbPorts(reason: UsbPortsReason, isStale: () => boolean): Promise<void> {
  // ファームの書き込み中は、切れるのもつながり直すのも正常
  if (isSerialOtaRunning()) return
  const now = Date.now()
  if (now - (usbPortsAskedAt[reason] ?? -Infinity) < USB_PORTS_MIN_GAP_MS) return
  usbPortsAskedAt[reason] = now
  const result = await readUsbPorts()
  const text = result.ok ? usbPortsLine(result.ports) : `error=${result.error}`
  if (isStale() || (reason === 'retry' && text === lastUsbPortsText)) return
  lastUsbPortsText = text
  console.log(`[vein] usb_ports reason=${reason} ${text}`)
}

/** 警告の理由。`device` = 機体が応答しない・切れた / `network` = 機体は動いているが席の確認が通らない */
export type SeatWarning = 'device' | 'network'

/** 鍵の失効による警告。無ければ null (アプリ全体で 1 つ) */
const keyWarning = ref<SeatWarning | null>(null)
/** 利用者が「音を止める」を押したか。警告が消えたら戻す */
const soundMuted = ref(false)

/** 猶予の残り秒。数えていないときは null (アプリ全体で 1 つ) */
const disconnectRemainingSeconds = ref<number | null>(null)
let countdownTimer: ReturnType<typeof setInterval> | null = null
/** 猶予が切れたままか (2 分たっても繋がり直していない)。繋がり直したら false (アプリ全体で 1 つ) */
const disconnectExpired = ref(false)

function stopCountdown(): void {
  if (countdownTimer !== null) {
    clearInterval(countdownTimer)
    countdownTimer = null
  }
  disconnectRemainingSeconds.value = null
}

function startCountdown(deadlineMs: number): void {
  // 残り秒は期限と今の差分から出す (処理が遅れて飛んでも、回数ではなく時刻に合う)
  const tick = () => {
    const seconds = Math.ceil((deadlineMs - Date.now()) / 1000)
    if (seconds <= 0) {
      stopCountdown()
      disconnectExpired.value = true
    }
    else {
      disconnectRemainingSeconds.value = seconds
    }
  }
  countdownTimer = setInterval(tick, 1000)
  tick()
}

/**
 * 切断の猶予の状態 (読むだけ)。
 * - `remainingSeconds`: 猶予の残り秒。数えていないときは null
 * - `expired`: 猶予が切れたままか。繋がり直すまで true
 */
export function useSeatDisconnectGrace() {
  return {
    remainingSeconds: readonly(disconnectRemainingSeconds),
    expired: readonly(disconnectExpired),
  }
}

const seatWarning = computed<SeatWarning | null>(() => disconnectExpired.value ? 'device' : keyWarning.value)

/**
 * 席の警告の状態 (冒頭の「つながったまま止まった席の警告」)。
 * - `warning`: 警告の理由。出していないときは null
 * - `soundMuted`: 利用者が音を止めたか
 * - `muteSound`: 音だけ止める (表示は直るまで残る)
 */
export function useSeatWarning() {
  return {
    warning: seatWarning,
    soundMuted: readonly(soundMuted),
    muteSound: () => { soundMuted.value = true },
  }
}

/**
 * 見張りを始めたか (アプリ全体で 1 つ)。トップ画面の再 mount で二重に始めないため
 * module スコープで持つ — start() は参照カウント (対になる stop が無いと下がらない)、
 * connect() も no-op ではない (installNgWatch / arbiter.register / 再接続の印の削除)
 */
let started = false
/** 先取りの見張りを止める関数。start() が入れ、stop() が呼ぶ (stop は始めた後にしか進まない) */
let stopPrefetchWatch!: () => void
/** 先取りの試し直しの待ち。待っていなければ null */
let prefetchRetryTimer: ReturnType<typeof setTimeout> | null = null
/** 接続の世代。切断・見張りの停止で進め、古い接続の先取りの結果から試し直しを始めない */
let connectionGeneration = 0
/** このブラウザが運行者端末 (キオスク) だと分かった。立ったら戻さない */
let kioskTerminal = false

/** 先取りの試し直しをやめる (待っている分を取り消し、まだ返っていない先取りの結果も捨てる) */
function cancelPrefetchRetry(): void {
  connectionGeneration += 1
  if (prefetchRetryTimer !== null) {
    clearTimeout(prefetchRetryTimer)
    prefetchRetryTimer = null
  }
}

export function useAlarmWatch(): void {
  const alarm = useAlarmDevice()
  // Web Serial の無いブラウザでは購読も heartbeat も立てない
  if (!alarm.isSupported) return
  const vein = useVeinSerial()
  const rooms = useActiveRooms()
  const { enabled } = useAlarmDeviceSetting()
  const seat = useManagerDeviceToken()

  /** つながっているあいだの確かめを始める。返り値で止める (数えたものと鍵の失効の警告も消す) */
  function startSeatCheck(): () => void {
    let silentChecks = 0
    let lapsedMs = 0
    let lastCheckAt = Date.now()

    const checkSilent = (): void => {
      // VoiceS3R がつながっていれば、席の鍵の機体は Vein ではない
      silentChecks = !alarm.isConnected.value && vein.isSilent() ? silentChecks + 1 : 0
      if (silentChecks >= 2) void vein.dropSilent()
    }

    const checkKey = (gapMs: number): void => {
      if (!seat.isKeyLapsed()) {
        lapsedMs = 0
        keyWarning.value = null
        return
      }
      if (vein.hasPendingRequest()) return
      lapsedMs += Math.min(gapMs, MAX_CHECK_GAP_MS)
      const stage = seat.lastFailureStage.value
      if (lapsedMs >= SEAT_KEY_LAPSED_MS && stage !== null) {
        keyWarning.value = stage === 'sign' || stage === 'no-alarm-device' ? 'device' : 'network'
      }
      // 失敗の直後 60 秒は通信せずに null が返る (`useManagerDeviceToken` の抑止)
      void seat.getManagerJwt()
    }

    const timer = setInterval(() => {
      const now = Date.now()
      const gapMs = now - lastCheckAt
      lastCheckAt = now
      // ファームの書き込み中は、行も署名も止まるのが正常
      if (isSerialOtaRunning()) return
      checkSilent()
      checkKey(gapMs)
    }, SEAT_CHECK_INTERVAL_MS)
    return () => {
      clearInterval(timer)
      keyWarning.value = null
    }
  }

  /** 音を鳴らすか: 警告中で、止められておらず、通話中でも着信中でもない (購読が切れているあいだの古い一覧は着信と数えない) */
  function shouldSound(): boolean {
    return seatWarning.value !== null && !soundMuted.value && rooms.joinedRoomId.value === null
      && !(rooms.isWatching.value && rooms.callingRooms.value.length > 0)
  }

  function start(): void {
    if (started || kioskTerminal) return
    started = true
    rooms.start()
    // BLE ゲートウェイと同居しない PC なので、ポートの取り合いを待つ必要が無い
    alarm.connect(0)
    // Vein Base を席の鍵にする席のため (登録が残るので、後から挿しても拾われる)
    void vein.connect()
    // トップ画面の unmount で止まらないよう、component から切り離した scope で見張る。
    // immediate: 始めた時点で既に繋がっていれば、そのとき 1 回
    const scope = effectScope(true)
    scope.run(() => watch(() => alarm.isConnected.value || vein.isConnected.value, (connected, wasConnected, onCleanup) => {
      if (connected) {
        onCleanup(startSeatCheck())
        void recordUsbPorts('connected', () => !started)
        // 繋がり直した: 猶予をやめる (期限を外してから取りに行く)
        seat.clearDisconnectDeadline()
        stopCountdown()
        disconnectExpired.value = false
        const generation = connectionGeneration
        void seat.prefetchManagerJwt().then((obtained) => {
          // 取れた / 返るまでに切れた・見張りをやめた: 試し直さない
          if (obtained || generation !== connectionGeneration) return
          prefetchRetryTimer = setTimeout(() => {
            prefetchRetryTimer = null
            // 1 回だけ。結果は見ない (失敗してもそれ以上は試さない)
            void seat.prefetchManagerJwt()
          }, PREFETCH_RETRY_DELAY_MS)
        })
      }
      else {
        let ended = false
        const timer = setInterval(() => void recordUsbPorts('retry', () => ended), USB_PORTS_RETRY_MS)
        // つながった・見張りをやめた: 聞いている途中の返事も残さない
        onCleanup(() => {
          ended = true
          clearInterval(timer)
        })
        if (!wasConnected) return
        // 繋がっていたものが切れた: 先取りの試し直しをやめ、猶予を始める
        cancelPrefetchRetry()
        const deadlineMs = Date.now() + SEAT_DISCONNECT_GRACE_MS
        seat.setDisconnectDeadline(deadlineMs)
        startCountdown(deadlineMs)
        void recordUsbPorts('lost', () => !started)
      }
    }, { immediate: true }))
    // VoiceS3R が無い席では Vein Base が警告デバイスを兼ねる (冒頭の「Vein Base を警告デバイスにする席」節)
    scope.run(() => watch(() => alarm.isConnected.value, (voiceS3R) => {
      if (voiceS3R) vein.alarm.stop(true)
      else vein.alarm.start(alarm.heartbeatLine)
    }, { immediate: true }))
    scope.run(() => {
      watch(shouldSound, (sound, _, onCleanup) => {
        if (!sound) return
        playWarning()
        const timer = setInterval(playWarning, SEAT_WARNING_SOUND_INTERVAL_MS)
        onCleanup(() => clearInterval(timer))
      })
      watch(seatWarning, (warning) => {
        if (warning === null) soundMuted.value = false
      })
    })
    stopPrefetchWatch = () => scope.stop()
  }

  function stop(): void {
    if (!started) return
    started = false
    stopPrefetchWatch()
    cancelPrefetchRetry()
    // 利用者が自分で見張りをやめた: 猶予なしでその場で期限を切る。見張りは上で止めたので、
    // 下の切断は見張りに届かない (ここで明示的に切る)
    stopCountdown()
    disconnectExpired.value = false
    soundMuted.value = false
    seat.setDisconnectDeadline(Date.now())
    vein.alarm.stop(true)
    void alarm.disconnect()
    // 参照カウントなので、遠隔点呼タブの子が先に stop していても WebSocket は残る
    rooms.stop()
  }

  // 探索は「使う」と決まってから。未設定のあいだは ManagerAlarmBar の問いかけカードだけを出す
  onMounted(() => {
    if (enabled.value === true) start()
  })
  watch(enabled, (v) => {
    // 問いかけカードで [つなぐ] を選んだ瞬間に始める
    if (v === true) start()
    // 設定を off にしたときだけ止める (unmount では止めない = ロールタブ切替で鳴らさない)
    else if (v === false) stop()
  })
  // 運行者端末と分かったら止める (冒頭の「運行者端末では動かさない」)。stop は Vein Base へ HB OFF を送って解く
  watch(isKioskTerminal, (isKiosk) => {
    if (!isKiosk) return
    kioskTerminal = true
    stop()
  }, { immediate: true })
}
