import { describe, expect, it } from 'vitest'
import type { DtakoOperation, DtakoVehicleLog } from '~/types'
import { isOtherOffice, ownDepartments, ridingKeyOf, type CrewEntry } from '~/utils/tenko-crew'
import { fakeCall, onVehicle } from '../helpers/tenko-book'

const iso = (at: string) => new Date(`2026-12-${at}:00+09:00`).toISOString()
const call = (id: string, at: string, extra: object = {}): CrewEntry & { id: string } => fakeCall(id, iso(at), { employee_id: 'e1', ...extra })
/** 日報の時刻は日本時間の壁時計 + Z */
const op = (driver_id: string, car: number, from: string | null, extra: object = {}) =>
  ({ driver_id, vehicle_name: `架空100か${car}`, departure_at: from && `2026-12-${from}:00Z`, return_at: null, total_distance: 100, ...extra }) as DtakoOperation
const OPS = [op('e1', 56, '11T06:00'), op('e1', 3821, '18T10:00'), op('e1', 78, '20T06:00', { total_distance: 0 }), op('e1', 90, null), op('e1', 90, '25T06:00'), op('e2', 90, '20T06:00')]

describe('ridingKeyOf', () => {
  const logs = [{ DataDateTime: iso('21T17:10') }] as DtakoVehicleLog[]
  const riding = (c: CrewEntry) => ridingKeyOf(c, OPS, key => key === '3821' ? logs : [])

  it('★ 車両の分からない人は、直近の日報の車が前後 1 時間に動いていれば、その車に同乗とみなす', () => {
    expect(riding(call('a', '21T17:19'))).toBe('3821')
    expect(riding(call('a', '21T16:10'))).toBe('3821')
    expect(riding(call('a', '21T18:11'))).toBe('')
  })

  it('車両の分かる人・社員の分からない人・日報の無い人は空', () => {
    expect(riding(call('a', '21T17:19', onVehicle('架空100か56')))).toBe('')
    expect(riding(call('a', '21T17:19', { employee_id: null }))).toBe('')
    expect(riding(call('a', '21T17:19', { employee_id: 'e9' }))).toBe('')
  })
})

describe('他営業所', () => {
  const at = (department: string | null, car: number | null) => call('x', '21T10:00', { employee_id: null, employee_department: department, ...(car && onVehicle(`架空100か${car}`)) })
  const own = ownDepartments({ byKey: new Map([['56', [at('本社', 56), at('本社', 56), at('諸富', 56), at(null, 56)]]]), rest: [at('本社', 90), at('諸富', 90), at('諸富', 91), at('佐賀', 91), at('宮崎', null)] }, [])

  it('★ この点呼簿の営業所は、表の車両に当たる人の方が多い所', () => {
    expect([...own]).toEqual(['本社'])
  })

  it('★ 今の車か直近の日報の車が Excel に無ければ他。どちらも分からなければ営業所で見る', () => {
    const other = (c: CrewEntry, from = own) => isOtherOffice(c, from, OPS, new Set(['56', '3821']))
    expect([other(at('本社', 90)), other(at('宮崎', null)), other(at('本社', null)), other(at(null, null)), other(at('宮崎', null), new Set())]).toEqual([true, true, false, false, false])
    expect([other(call('a', '21T10:00', { employee_department: '宮崎' })), other(call('b', '21T10:00', { employee_id: 'e2', employee_department: '本社' }))]).toEqual([false, true])
  })
})
