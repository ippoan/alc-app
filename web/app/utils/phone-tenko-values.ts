/**
 * 携帯で点呼の「1 分ごとの値」の取得と、PC の時計への直し (Refs ippoan/alc-app#1237, #1250)。
 * Bluetooth のビーコン (`usePhoneTenkoBeacon`) と、NFC の読み取り機へ渡す値 (`usePhoneNfcValue`) が同じものを使う。
 * タイマーは持たない — 使う側が 1 秒ごとに `clockJumped()` と `current()` を呼ぶ
 */
import { getPhoneTenkoValues, type PhoneTenkoKey, type PhoneTenkoValue } from '~/utils/api'
import { toPcClock } from '~/utils/phone-tenko'

/** 値の残りがこれを切ったら取り直す */
const REFILL_MS = 120_000
/** 取れなかった・つながらなかったときに空ける間 (続くほど長く) */
const RETRY_MS = [1000, 2000, 5000, 10_000, 30_000] as const
/** PC の時計が、経った時間とこれ以上ずれたら、時計が直された (スリープで止まった) とみなす */
const CLOCK_JUMP_MS = 2000

/** `failures` 回続けて失敗したとき、次に試すまで */
export const phoneTenkoRetryDelay = (failures: number) => RETRY_MS[Math.min(failures, RETRY_MS.length) - 1]!

/** `Date.now()` と、時計の直しに動かされない `performance.now()` の差 */
const clockOffset = () => Date.now() - performance.now()

/**
 * @param onSettled 取得が終わった (取れたか)。止めた後の古い返事では呼ばない
 * @param key どちらの端末の鍵で取るか
 */
export function createPhoneTenkoValues(onSettled: (ok: boolean) => void, key: PhoneTenkoKey = 'kiosk') {
  /** 止めたら進める (待っていた古い返事を捨てる) */
  let generation = 0
  let clockBase = 0
  /** この PC の時計に直した値 */
  let values: PhoneTenkoValue[] = []
  let fetching = false
  let failures = 0
  let fetchAt = 0

  async function refill(gen: number) {
    fetching = true
    const startedAt = Date.now()
    const got = await getPhoneTenkoValues(key)
      // サーバーの時刻は、行きと帰りの真ん中のものとみなす
      .then(({ values, now_ms }) => toPcClock(values, now_ms, (startedAt + Date.now()) / 2))
      .catch(() => null)
    if (gen !== generation) return
    if (got) {
      values = got
      failures = 0
      // 期間の短い値が返り続けても、続けて取りに行かない
      fetchAt = Date.now() + RETRY_MS.at(-1)!
    }
    else fetchAt = Date.now() + phoneTenkoRetryDelay(++failures)
    fetching = false
    onSettled(got !== null)
  }

  /** 値を捨てて、初めからにする (止めるとき・始めるとき・時計が直されたとき) */
  function reset() {
    generation++
    clockBase = clockOffset()
    values = []
    fetching = false
    failures = fetchAt = 0
  }

  return {
    reset,
    /** PC の時計が進んだ・戻った。手元の値の期間も待っている返事も前の時計のものなので、使う側は `reset` する */
    clockJumped: () => Math.abs(clockOffset() - clockBase) > CLOCK_JUMP_MS,
    /** いまの値 (無ければ undefined)。残りが少なければ取り直しを始める */
    current(): PhoneTenkoValue | undefined {
      const now = Date.now()
      if (!fetching && now >= fetchAt && (values.at(-1)?.until_ms ?? 0) - now < REFILL_MS) void refill(generation)
      return values.find(v => v.from_ms <= now && now < v.until_ms)
    },
  }
}
