/**
 * 点呼簿で、車両が分からない・表の車両に当たらない電話と測定の扱い (Refs ippoan/alc-app#1214)。
 *
 * - 同乗 (`ridingKeyOf`): デジタコはカードを入れた人だけを記録するので、2 マンの 2 人目とカードを入れ忘れた人は車両が分からない。
 *   その人の直近の日報 (運行) の車が、その時刻に別の人のカード (か、カード無し) で動いていれば、その車に乗っているとみなす
 * - 他営業所 (`isOtherOffice`): 今の車か直近の日報の車が Excel に無い人。日報が無ければ、この点呼簿に載る人の居ない営業所の人
 */
import type { DtakoOperation, DtakoVehicleLog } from '~/types'
import { dtakoVehicleKey, dtakoWallClockMs, isEmptyOperation, vehicleKeyOf, type TimedEntry } from '~/utils/tenko-sheet'

/** 時刻の前後でこれより近くに動態が無ければ、その車は動いていない */
const NEAR_MS = 60 * 60_000
/** 最後の運行を探す日数 */
export const LAST_VEHICLE_DAYS = 10

export type CrewEntry = TimedEntry & { employee_department?: string | null }

/** その人の、`started_at` より前に出た直近の日報の車番。無ければ空 */
function lastKeyOf(c: CrewEntry, operations: readonly DtakoOperation[]): string {
  const at = Date.parse(c.started_at)
  const last = operations
    .filter(o => c.employee_id && o.driver_id === c.employee_id && !isEmptyOperation(o) && o.departure_at && dtakoWallClockMs(o.departure_at) <= at)
    .sort((a, b) => dtakoWallClockMs(b.departure_at!) - dtakoWallClockMs(a.departure_at!))[0]
  return dtakoVehicleKey(last?.vehicle_name ?? '')
}

/** 今の車番。分からなければ直近の日報の車番 */
export const carKeyOf = (c: CrewEntry, operations: readonly DtakoOperation[]) => vehicleKeyOf(c, operations) || lastKeyOf(c, operations)

/** 車両の分からない `c` の人が同乗しているとみなす車番。無ければ空。`logsOf` は車番の動態 */
export function ridingKeyOf(c: CrewEntry, operations: readonly DtakoOperation[], logsOf: (key: string) => readonly DtakoVehicleLog[]): string {
  const key = vehicleKeyOf(c, operations) ? '' : lastKeyOf(c, operations)
  const at = Date.parse(c.started_at)
  return logsOf(key).some(l => Math.abs(Date.parse(l.DataDateTime) - at) <= NEAR_MS) ? key : ''
}

/** この点呼簿の営業所 (社員の部門): 表の車両に当たる人の方が、ほかの車両の人より多い所 */
export function ownDepartments({ byKey, rest }: { byKey: ReadonlyMap<string, readonly CrewEntry[]>, rest: readonly CrewEntry[] }, operations: readonly DtakoOperation[]): Set<string> {
  const score = new Map<string, number>()
  const add = (c: CrewEntry, n: number) => {
    if (c.employee_department) score.set(c.employee_department, (score.get(c.employee_department) ?? 0) + n)
  }
  for (const c of [...byKey.values()].flat()) add(c, 1)
  for (const c of rest) if (vehicleKeyOf(c, operations)) add(c, -1)
  return new Set([...score].filter(([, n]) => n > 0).map(([d]) => d))
}

/** 表の車両 (`sheetKeys`) に当たらなかった `c` が他営業所の物か。営業所が 1 つも決まらない (車両が全部分からない古い日など) ときは、車両だけで見る */
export function isOtherOffice(c: CrewEntry, own: ReadonlySet<string>, operations: readonly DtakoOperation[], sheetKeys: { has: (key: string) => boolean }): boolean {
  const key = carKeyOf(c, operations)
  return key ? !sheetKeys.has(key) : own.size > 0 && !!c.employee_department && !own.has(c.employee_department)
}
