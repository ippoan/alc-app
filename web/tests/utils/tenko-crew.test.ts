import { describe, expect, it } from 'vitest'
import { isOtherOffice, ownDepartments } from '~/utils/tenko-crew'
import { fakeCall, onVehicle } from '../helpers/tenko-book'

describe('他営業所', () => {
  const at = (employee_department: string | null, car: number | null) => fakeCall('x', '2026-12-21T01:00:00Z', { employee_department, ...(car && onVehicle(`架空100か${car}`)) })
  const own = ownDepartments({ byKey: new Map([['56', [at('本社', 56), at('本社', 56), at('諸富', 56), at(null, 56)]]]), rest: [at('本社', 90), at('諸富', 90), at('諸富', 91), at('佐賀', 91), at('宮崎', null)] }, [])

  it('★ この点呼簿の営業所は、表の車両に当たる人の方が多い所', () => {
    expect([...own]).toEqual(['本社'])
  })

  it('★ 車が分かっていて表に無ければ他。車が分からなければ営業所で見る', () => {
    const other = (c: ReturnType<typeof at>, from = own) => isOtherOffice(c, from, [])
    expect([other(at('本社', 90)), other(at('宮崎', null)), other(at('本社', null)), other(at(null, null)), other(at('宮崎', null), new Set())]).toEqual([true, true, false, false, false])
  })
})
