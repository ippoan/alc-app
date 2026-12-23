/**
 * 点呼簿で、表の車両に当たらない電話と測定が、他営業所の物かを見分ける (Refs ippoan/alc-app#1214)。
 *
 * 他営業所 = 車が Excel に無い物。車両が分からなければ、この点呼簿に載る人の居ない営業所の人。
 * 車両の分からない人 (2 マンの 2 人目など) は、その人の日報が出てからその車の行に入れる (`vehicleKeyOf`)。
 * 直近の日報の車からは推測しない (車を引き継いだだけの人を間違えるため。2026-12-23 ユーザー決定)
 */
import type { DtakoOperation } from '~/types'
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
