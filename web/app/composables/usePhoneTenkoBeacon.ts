/**
 * 「携帯で点呼」のビーコン (Refs ippoan/alc-app#1237)。使う間だけ、サーバーの 1 分ごとの値を拡張 alc-cam に渡して
 * 出し続け、携帯の答えを受け取る。使うのは `usePhoneTenkoRadio` だけ (画面全体で 1 本)。拡張は port `phone-tenko` がつながっている間だけ電波を出す。
 *
 * ★ `active` が false の間は、値も取らず、拡張にもつながない (有効にしていない端末は今までと 1 つも変わらない)
 */
import { getPhoneTenkoValues, type PhoneTenkoValue } from '~/utils/api'
import { connectExtension, swallowLastError, type ExtensionPort } from '~/utils/alc-cam-extension'
import { PHONE_TENKO_EXTENSION_MESSAGE, phoneTenkoReason, toPcClock, type PhoneAnswer } from '~/utils/phone-tenko'

const TICK_MS = 1000
/**
 * 拡張へ渡す期限を、値の期限よりこれだけ延ばす。次の値は境目の後の巡りで送るので、期限ちょうどを渡すと
 * 拡張が先に電波も受信も止め、毎分答えを取りこぼす。画面の中で値を選ぶ期間は変えない
 */
const UNTIL_GRACE_MS = 5000
/** 値の残りがこれを切ったら取り直す */
const REFILL_MS = 120_000
/** 取れなかった・つながらなかったときに空ける間 (続くほど長く) */
const RETRY_MS = [1000, 2000, 5000, 10_000, 30_000] as const
/** PC の時計が、経った時間とこれ以上ずれたら、時計が直された (スリープで止まった) とみなす */
const CLOCK_JUMP_MS = 2000
export const PHONE_TENKO_VALUES_MESSAGE = 'サーバーにつながりません。通信と、この端末の登録を確かめてください'

const retryDelay = (failures: number) => RETRY_MS[Math.min(failures, RETRY_MS.length) - 1]!

/**
 * @param onHeard 携帯の答え (約 1 秒ごと。答えが無い回は呼ばない)
 * @param onClockJump PC の時計が進んだ・戻った。それまでの答えの時刻は、いまの時計と比べられない
 */
export function usePhoneTenkoBeacon(active: () => boolean, onHeard: (answers: PhoneAnswer[]) => void, onClockJump: () => void) {
  /** 電波が出ているか */
  const on = ref(false)
  /** 出ていない理由 (出ている・始めている途中は null) */
  const message = ref<string | null>(null)

  let timer: ReturnType<typeof setInterval> | undefined
  /** 止めたら進める (待っていた古い返事を捨てる) */
  let generation = 0
  /** `Date.now()` と、時計の直しに動かされない `performance.now()` の差 */
  let clockBase = 0
  /** この PC の時計に直した値 */
  let values: PhoneTenkoValue[] = []
  let fetching = false
  let fetchFailures = 0
  let fetchAt = 0
  let port: ExtensionPort | null = null
  let sent: string | null = null
  let portFailures = 0
  let connectAt = 0

  async function refill(gen: number) {
    fetching = true
    const startedAt = Date.now()
    try {
      const got = await getPhoneTenkoValues()
      if (gen !== generation) return
      // サーバーの時刻は、行きと帰りの真ん中のものとみなす
      values = toPcClock(got.values, got.now_ms, (startedAt + Date.now()) / 2)
      fetchFailures = 0
      // 期間の短い値が返り続けても、続けて取りに行かない
      fetchAt = Date.now() + RETRY_MS.at(-1)!
    }
    catch {
      if (gen !== generation) return
      fetchAt = Date.now() + retryDelay(++fetchFailures)
      if (!on.value) message.value = PHONE_TENKO_VALUES_MESSAGE
    }
    fetching = false
    tick()
  }

  function closed(reason: string) {
    port = null
    sent = null
    on.value = false
    message.value = reason
    connectAt = Date.now() + retryDelay(++portFailures)
  }

  function connect() {
    const opened = connectExtension('phone-tenko')
    if (!opened) return closed(PHONE_TENKO_EXTENSION_MESSAGE)
    port = opened
    let reason = PHONE_TENKO_EXTENSION_MESSAGE
    opened.onMessage.addListener((raw) => {
      if (port !== opened) return
      const got = raw as { type?: string, on?: boolean, message?: string | null, answers?: PhoneAnswer[] }
      if (got.type === 'state') {
        on.value = got.on === true
        message.value = on.value ? null : phoneTenkoReason(got.message)
        if (on.value) portFailures = 0
        else reason = message.value!
      }
      if (got.type === 'heard' && got.answers?.length) onHeard(got.answers)
    })
    opened.onDisconnect.addListener(() => {
      swallowLastError()
      if (port === opened) closed(reason)
    })
  }

  function tick() {
    const now = Date.now()
    const base = now - performance.now()
    if (Math.abs(base - clockBase) > CLOCK_JUMP_MS) {
      // 手元の値の期間・待っている返事・拡張に渡した期限は、どれも前の時計のもの。電波も止めて、初めからやり直す
      stop()
      start()
      onClockJump()
      return
    }
    if (!fetching && now >= fetchAt && (values.at(-1)?.until_ms ?? 0) - now < REFILL_MS) void refill(generation)
    const current = values.find(v => v.from_ms <= now && now < v.until_ms)
    if (!current) return
    if (!port && now >= connectAt) connect()
    if (!port || sent === current.value) return
    sent = current.value
    port.postMessage({ type: 'beacon', value: current.value, until_ms: Math.floor(current.until_ms) + UNTIL_GRACE_MS })
  }

  function stop() {
    generation++
    clearInterval(timer)
    const opened = port
    port = null
    opened?.disconnect()
    sent = null
    values = []
    fetching = false
    fetchFailures = portFailures = fetchAt = connectAt = 0
    on.value = false
    message.value = null
  }

  function start() {
    clockBase = Date.now() - performance.now()
    timer = setInterval(tick, TICK_MS)
    tick()
  }

  watch(active, (use) => {
    stop()
    if (use) start()
  }, { immediate: true })
  onScopeDispose(stop)

  /** 値から取り直す (会社・ログインが変わったとき) */
  function restart() {
    if (!active()) return
    stop()
    start()
  }

  return { on: readonly(on), message: readonly(message), restart }
}
