/**
 * 日本の国民の祝日 (「国民の祝日に関する法律」の現行の規則)。外部の API や表は使わず、規則から計算する。
 * ohishi-exp/nuxt-dtako-admin の `workers/dtako-scraper-relay/src/jp-holiday.ts` の写し (直すときは両方)。
 *
 * - 日付固定 / 第 n 月曜 / 春分・秋分 (1980〜2099 年の近似式)
 * - 振替休日: 祝日が日曜なら、その後の最初の祝日でない日
 * - 国民の休日: 前後の日がどちらも祝日である平日
 *
 * 年末年始・お盆は祝日ではない。法改正による特例の年は再現しない
 */
import { shiftJstDate } from '~/utils/jst'

const ymd = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay()

/** `m` 月の第 `n` 月曜日。 */
function nthMonday(y: number, m: number, n: number): string {
  const first = weekday(ymd(y, m, 1))
  return ymd(y, m, 1 + ((8 - first) % 7) + (n - 1) * 7)
}

/** 春分日・秋分日 (1980〜2099 年の近似式)。 */
function equinoxDay(y: number, base: number): number {
  return Math.floor(base + 0.242194 * (y - 1980) - Math.floor((y - 1980) / 4))
}

const cache = new Map<number, Set<string>>()

/** その年の祝日 (振替休日・国民の休日を含む) の集合。 */
export function jpHolidaysOf(y: number): Set<string> {
  const hit = cache.get(y)
  if (hit) return hit
  const base = [
    ymd(y, 1, 1),
    nthMonday(y, 1, 2),
    ymd(y, 2, 11),
    ymd(y, 2, 23),
    ymd(y, 3, equinoxDay(y, 20.8431)),
    ymd(y, 4, 29),
    ymd(y, 5, 3),
    ymd(y, 5, 4),
    ymd(y, 5, 5),
    nthMonday(y, 7, 3),
    ymd(y, 8, 11),
    nthMonday(y, 9, 3),
    ymd(y, 9, equinoxDay(y, 23.2488)),
    nthMonday(y, 10, 2),
    ymd(y, 11, 3),
    ymd(y, 11, 23),
  ]
  const days = new Set(base)
  // 国民の休日: 祝日にはさまれた平日 (日曜は振替の対象なので除く)
  for (const d of base) {
    const between = shiftJstDate(d, 1)
    if (!days.has(between) && days.has(shiftJstDate(d, 2)) && weekday(between) !== 0) days.add(between)
  }
  // 振替休日: 日曜の祝日の後、最初の祝日でない日
  for (const d of [...days].sort()) {
    if (weekday(d) !== 0) continue
    let next = shiftJstDate(d, 1)
    while (days.has(next)) next = shiftJstDate(next, 1)
    days.add(next)
  }
  cache.set(y, days)
  return days
}

/** 祝日 (振替休日・国民の休日を含む) か。`date` は `yyyy-mm-dd`。 */
export function isJpHoliday(date: string): boolean {
  return jpHolidaysOf(Number(date.slice(0, 4))).has(date)
}

/** 土日か祝日か */
export const isJpDayOff = (date: string) => [0, 6].includes(weekday(date)) || isJpHoliday(date)
