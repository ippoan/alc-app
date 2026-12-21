import type { ManagerRoster, ManagerShift } from '~/types'
import { jstTodayDate, shiftJstDate } from '~/utils/jst'
import { surname } from '~/utils/tenko-sheet'

/**
 * 運行管理者の勤務割 (点呼の営業所ごと・日ごとに、シフトごとの運行管理者 1 人。Refs ippoan/alc-app#1196)。
 *
 * - シフトは「始まり・終わり」(日本時間 `HH:MM`)。終わり <= 始まりなら翌日の終わりまで (夜勤の日またぎ)
 * - 点呼簿 (Excel) の点呼者は、点呼の時刻に当たるシフトの運行管理者 (`managerOnDuty`)
 */

/** サーバーが 1 回で返す勤務割の日数 */
export const ROSTER_MAX_DAYS = 62

/** 終わり <= 始まり (翌日まで) のシフト */
export const isOvernight = (s: Pick<ManagerShift, 'start' | 'end'>) => s.end <= s.start

/** 日本時間の `HH:MM` */
const jstClock = (iso: string) => new Date(Date.parse(iso) + 9 * 60 * 60_000).toISOString().slice(11, 16)

/**
 * 点呼 (着信・測定の時刻 `startedAtIso`) の点呼者。日本時間の日付 D・時刻 t で、D の勤務割のうち `start <= t < end`
 * (日またぎのシフトは `t >= start`) のもの、無ければ D-1 の日またぎのシフトで `t < end` のもの。
 * 複数当たれば並び順 (`sort_order`) の小さい方。名前は略称、無ければ苗字。当たらなければ空
 */
export function managerOnDuty(roster: ManagerRoster, startedAtIso: string): string {
  const d = jstTodayDate(new Date(startedAtIso))
  const t = jstClock(startedAtIso)
  const prev = shiftJstDate(d, -1)
  const shifts = new Map(roster.shifts.map(s => [s.id, s]))
  const pick = (date: string, hits: (s: ManagerShift) => boolean) => roster.entries
    .flatMap((e) => {
      const s = shifts.get(e.shift_id)
      return e.date === date && s && hits(s) ? [{ e, order: s.sort_order }] : []
    })
    .sort((a, b) => a.order - b.order)[0]?.e
  const e = pick(d, s => isOvernight(s) ? t >= s.start : s.start <= t && t < s.end)
    ?? pick(prev, s => isOvernight(s) && t < s.end)
  return e ? e.short_name || surname(e.name) : ''
}

/** `from`〜`to` (両端を含む) を、サーバーが 1 回で返す日数ずつに分ける */
export function rosterChunks(from: string, to: string): [string, string][] {
  const out: [string, string][] = []
  for (let a = from; a <= to; a = shiftJstDate(a, ROSTER_MAX_DAYS)) {
    const b = shiftJstDate(a, ROSTER_MAX_DAYS - 1)
    out.push([a, b < to ? b : to])
  }
  return out
}

/** 分けて読んだ勤務割を 1 つにする (グループ・シフトは同じ id を 1 つに) */
export function mergeRosters(parts: readonly ManagerRoster[]): ManagerRoster {
  const groups = new Map(parts.flatMap(p => p.groups).map(g => [g.id, g]))
  const shifts = new Map(parts.flatMap(p => p.shifts).map(s => [s.id, s]))
  return { groups: [...groups.values()], shifts: [...shifts.values()], days: parts.flatMap(p => p.days), entries: parts.flatMap(p => p.entries) }
}

/** その日のグループ (日のグループの行)。undefined = グループ未定 */
export function dayGroupId(roster: Pick<ManagerRoster, 'days'>, date: string): string | undefined {
  return roster.days.find(d => d.date === date)?.group_id
}

/**
 * 日のグループを `groupId` (null = 未定に戻す) にすると消える勤務割 (読み込み済みの分)。
 * グループを替えるとほかのグループ (グループなしも) のシフトの行が、未定に戻すとグループ付きのシフトの行が消える
 */
export function rosterLoss(roster: Pick<ManagerRoster, 'shifts' | 'entries'>, dates: readonly string[], groupId: string | null): { days: number, entries: number } {
  const groupOf = new Map(roster.shifts.map(s => [s.id, s.group_id]))
  const lost = roster.entries.filter((e) => {
    if (!dates.includes(e.date)) return false
    const g = groupOf.get(e.shift_id)
    return groupId === null ? g != null : g !== groupId
  })
  return { days: new Set(lost.map(e => e.date)).size, entries: lost.length }
}

/** 「人から」で、その日にシフトを入れられない理由 (`''` = 入れられる)。グループ未定の日と、ほかのグループの日は入れられない */
export function personDayBlock(roster: Pick<ManagerRoster, 'days' | 'groups'>, date: string, shift: Pick<ManagerShift, 'group_id'>): string {
  const g = dayGroupId(roster, date)
  if (g === undefined) return 'グループ未定'
  if (g === shift.group_id) return ''
  const name = roster.groups.find(x => x.id === g)?.name
  return name ? `${name}の日` : 'ほかのグループの日'
}

/** 「人から」の保存の中身。押した日のうち、その人がもうそのシフトに入っている日は外し、ほかは入れる (別の人が入っていれば上書き) */
export function personPlan(roster: Pick<ManagerRoster, 'entries'>, employeeId: string, shiftId: string, dates: readonly string[]): { add: string[], remove: string[], overwrite: number } {
  const add: string[] = []
  const remove: string[] = []
  let overwrite = 0
  for (const d of [...dates].sort()) {
    const e = roster.entries.find(x => x.date === d && x.shift_id === shiftId)
    if (e?.employee_id === employeeId) {
      remove.push(d)
      continue
    }
    add.push(d)
    if (e) overwrite++
  }
  return { add, remove, overwrite }
}

/** 曜日 (月曜 = 0 … 日曜 = 6) */
export const weekdayIndex = (date: string) => (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7

/** 月 (`YYYY-MM`) の、曜日 (月曜 = 0) が `days` のどれかに当たる日 */
export function monthDatesOn(month: string, days: readonly number[]): string[] {
  const { from, to } = monthRange(month)
  const out: string[] = []
  for (let d = from; d <= to; d = shiftJstDate(d, 1)) if (days.includes(weekdayIndex(d))) out.push(d)
  return out
}

/** 月 (`YYYY-MM`) の初日と末日 */
export function monthRange(month: string): { from: string, to: string } {
  const from = `${month}-01`
  return { from, to: shiftJstDate(`${shiftJstDate(from, 31).slice(0, 7)}-01`, -1) }
}

/** 月 (`YYYY-MM`) を n か月ずらす */
export function shiftMonth(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number]
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7)
}

/** 月曜始まりの週の格子。月の外の日は null */
export function monthWeeks(month: string): (string | null)[][] {
  const { from, to } = monthRange(month)
  const lead = weekdayIndex(from)
  const days: (string | null)[] = Array.from({ length: lead }, () => null)
  for (let d = from; d <= to; d = shiftJstDate(d, 1)) days.push(d)
  while (days.length % 7) days.push(null)
  return Array.from({ length: days.length / 7 }, (_, i) => days.slice(i * 7, i * 7 + 7))
}
