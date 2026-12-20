/** 着信の相手: 同じ人の見分け・名前・人ごとの並べ替えと、その人のその日 (日本時間) の何回目の着信か */
import type { PhoneCall } from '~/types'
import { jstTodayDate } from '~/utils/jst'
import { isMeasure, type MeasureRow } from '~/utils/measure-rows'

export interface NthCall {
  /** その日の何回目か (1 から) */
  n: number
  /** その日に 2 件以上あるうちの、一番新しい着信か */
  latest: boolean
}

/**
 * 同じ人の見分け: 社員が決まっていれば社員、そうでなければ番号 (手入力のハイフンは無視)。どちらも無ければ null。
 * 検知器の測定は、社員が決まっていなければ社員番号
 */
export function callerKey(c: PhoneCall | MeasureRow): string | null {
  if (isMeasure(c)) return c.employee_id ? `employee ${c.employee_id}` : c.employee_code ? `code ${c.employee_code}` : null
  if (!c.caller_number) return null
  return c.employee_id ? `employee ${c.employee_id}` : `number ${c.caller_number.replaceAll('-', '')}`
}

/** 画面に出す相手の名前: 社員 → 人が書いた名前 → 電話帳 → 番号 */
export const callName = (c: PhoneCall | MeasureRow) => isMeasure(c)
  ? c.employee_name || c.employee_code || '社員不明'
  : c.employee_name || c.caller_name || c.book_name || c.caller_number || '番号なし'

/**
 * 人ごとにまとめて、名前の順に並べる。1 人の中は渡された順 (新しい順) のまま。
 * 比べる名前はその人の一番新しい着信のもの (名前を書いた着信と書いていない着信が在っても、離れない)。
 * 誰か分からない着信 (番号なし) は、昇順でも降順でも最後
 */
export function sortByCaller<T extends PhoneCall | MeasureRow>(calls: readonly T[], descending: boolean): T[] {
  const people = new Map<string, T[]>()
  const unknown: T[] = []
  for (const c of calls) {
    const key = callerKey(c)
    if (key) people.set(key, [...people.get(key) ?? [], c])
    else unknown.push(c)
  }
  const sign = descending ? -1 : 1
  const sorted = [...people].sort(([aKey, [a]], [bKey, [b]]) => sign * (callName(a!).localeCompare(callName(b!), 'ja') || aKey.localeCompare(bKey)))
  return [...sorted.flatMap(([, mine]) => mine), ...unknown]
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
