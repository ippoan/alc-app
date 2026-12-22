import { describe, expect, it } from 'vitest'
import { isJpDayOff, isJpHoliday, jpHolidaysOf } from '~/utils/jp-holiday'

describe('jp-holiday', () => {
  it('★ 内閣府の公表と同じ (2026 年は国民の休日 9/22 と振替休日 5/6、2027 年は振替休日 3/22 が在る)', () => {
    const list = (y: number) => [...jpHolidaysOf(y)].sort().map(d => d.slice(5).split('-').map(Number).join('/')).join(' ')
    expect(list(2026)).toBe('1/1 1/12 2/11 2/23 3/20 4/29 5/3 5/4 5/5 5/6 7/20 8/11 9/21 9/22 9/23 10/12 11/3 11/23')
    expect(list(2027)).toBe('1/1 1/11 2/11 2/23 3/21 3/22 4/29 5/3 5/4 5/5 7/19 8/11 9/20 9/23 10/11 11/3 11/23')
  })

  it('土日と祝日が休み', () => {
    expect(['2026-12-18', '2026-12-19', '2026-12-20', '2026-11-23'].map(isJpDayOff)).toEqual([false, true, true, true])
    expect(isJpHoliday('2026-12-19')).toBe(false)
  })
})
