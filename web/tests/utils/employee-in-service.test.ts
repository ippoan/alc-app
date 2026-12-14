import { describe, it, expect } from 'vitest'
import { inService } from '~/utils/employee-in-service'

describe('inService — 退職日を過ぎた人を外す (退職日の当日は在籍)', () => {
  it('退職日が無ければ在籍', () => {
    expect(inService({ retire_date: undefined }, '2026-12-14')).toBe(true)
    expect(inService({ retire_date: null }, '2026-12-14')).toBe(true)
  })

  it('退職日が今日・未来なら在籍、過去なら外す', () => {
    expect(inService({ retire_date: '2026-12-14' }, '2026-12-14')).toBe(true)
    expect(inService({ retire_date: '2027-01-01' }, '2026-12-14')).toBe(true)
    expect(inService({ retire_date: '2026-12-13' }, '2026-12-14')).toBe(false)
  })
})
