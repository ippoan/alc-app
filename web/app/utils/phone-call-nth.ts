/** 着信が、その人のその日 (日本時間) の何回目か */
import type { PhoneCall } from '~/types'
import { jstTodayDate } from '~/utils/jst'

export interface NthCall {
  /** その日の何回目か (1 から) */
  n: number
  /** その日に 2 件以上あるうちの、一番新しい着信か */
  latest: boolean
}

/** 同じ人の見分け: 社員が決まっていれば社員、そうでなければ番号 (手入力のハイフンは無視)。どちらも無ければ null */
function callerKey(c: PhoneCall): string | null {
  if (!c.caller_number) return null
  return c.employee_id ? `employee ${c.employee_id}` : `number ${c.caller_number.replaceAll('-', '')}`
}

/**
 * 着信の id → 何回目か (古い順に 1, 2, …)。番号の無い着信は入れない。
 *
 * 一覧は新しい方から `limit` 件までなので、上限いっぱいのときは一番古い日が途中で切れていて、数が合わない。その日は入れない
 */
export function nthCallsOfDay(calls: readonly PhoneCall[], limit: number): Map<string, NthCall> {
  const oldestFirst = calls
    .map(call => ({ call, at: Date.parse(call.started_at) }))
    .reverse()
    .sort((a, b) => a.at - b.at)
    .map(({ call, at }) => ({ call, day: jstTodayDate(new Date(at)) }))
  const cutDay = calls.length >= limit ? oldestFirst[0]?.day : undefined
  /** その人のその日の、今のところ一番新しい着信 */
  const last = new Map<string, NthCall>()
  const nth = new Map<string, NthCall>()
  for (const { call, day } of oldestFirst) {
    const caller = callerKey(call)
    if (!caller || day === cutDay) continue
    const key = `${day} ${caller}`
    const before = last.get(key)
    if (before) before.latest = false
    const mine = { n: (before?.n ?? 0) + 1, latest: before !== undefined }
    last.set(key, mine)
    nth.set(call.id, mine)
  }
  return nth
}
