/**
 * 点呼簿で、表の車両に当たらない電話と測定が、他営業所の物かを見分ける (Refs ippoan/alc-app#1214)。
 *
 * 他営業所 = 車が Excel に無い物。車両が分からなければ、この点呼簿に載る人の居ない営業所の人。
 * 車両の分からない人 (2 マンの 2 人目など) は、その人の日報が出てからその車の行に入れる (`vehicleKeyOf`)。
 * 直近の日報の車からは推測しない (車を引き継いだだけの人を間違えるため。2026-12-23 ユーザー決定)
 *
 * 同じ日に 2 台以上に乗った人の電話・測定は、手で別の車の行へ移せる。移せる先を `carsOfDay` で出す
 */
import type { DtakoOperation, DtakoVehicleLog } from '~/types'
import { vehicleKeyOf, type TimedEntry } from '~/utils/tenko-sheet'

export type CrewEntry = TimedEntry & { employee_department?: string | null }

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

/** 表の車両に当たらなかった `c` が他営業所の物か。営業所が 1 つも決まらない (車両が全部分からない古い日など) ときは、車両だけで見る */
export const isOtherOffice = (c: CrewEntry, own: ReadonlySet<string>, operations: readonly DtakoOperation[]) =>
  !!vehicleKeyOf(c, operations) || (own.size > 0 && !!c.employee_department && !own.has(c.employee_department))

/**
 * その日に乗った車番 (動態のカードの社員番号と、日報の乗務員から)。`logs` は車番ごとの動態、`operations` は車番ごとの運行。
 * 返すのは、社員番号と社員の id → 車番 (`logs`・`operations` の順)
 */
export function carsOfDay(logs: ReadonlyMap<string, readonly DtakoVehicleLog[]>, operations: ReadonlyMap<string, readonly DtakoOperation[]>): { byCode: Map<string, Set<string>>, byId: Map<string, Set<string>> } {
  const byCode = new Map<string, Set<string>>()
  const byId = new Map<string, Set<string>>()
  const add = (map: Map<string, Set<string>>, person: string | null | undefined, key: string) => {
    if (person) map.set(person, (map.get(person) ?? new Set()).add(key))
  }
  for (const [key, list] of logs) for (const l of list) add(byCode, /^\((\d+)\)/.exec(l.DriverName ?? '')?.[1], key)
  for (const [key, list] of operations) for (const o of list) add(byId, o.driver_id, key)
  return { byCode, byId }
}
