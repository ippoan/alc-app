import { describe, expect, it } from 'vitest'
import { jstMinute, linePath, niceTicks, timeTicks } from '~/utils/env-history-chart'

const at = (s: string) => Date.parse(`${s}+09:00`)

describe('env-history-chart', () => {
  it('目盛りは値を全部含むきりのよい数。変化が小さくても 0.5 より細かくしない', () => {
    expect(niceTicks([])).toEqual([])
    expect(niceTicks([20])).toEqual([20, 20.5])
    expect(niceTicks([17.3, 17.4])).toEqual([17, 17.5])
    expect(niceTicks([-1.2, 7])).toEqual([-2, 0, 2, 4, 6, 8])
    expect(niceTicks([0, 999])).toEqual([0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000])
  })

  it('横の目盛りは日本時間の 0 時から数える', () => {
    expect(timeTicks(at('2026-12-31T18:10'), at('2027-01-01T04:00'), 4 * 3600_000).map(jstMinute)).toEqual([
      '2026-12-31 20:00', '2027-01-01 00:00', '2027-01-01 04:00',
    ])
    expect(timeTicks(at('2026-12-31T18:10'), at('2027-01-02T04:00'), 86_400_000).map(jstMinute)).toEqual(['2027-01-01 00:00', '2027-01-02 00:00'])
  })

  it('★ 測定が途切れた所では線をつながない', () => {
    const same = (n: number) => n
    expect(linePath([[0, 1, null, null], [10, 2, null, null], [20, null, null, null], [30, 3, null, null], [40, 4, null, null]], 1, 10, same, same))
      .toBe('M0.0 1.0h0L10.0 2.0M30.0 3.0h0L40.0 4.0')
    expect(linePath([[0, 1, null, null]], 2, 10, same, same)).toBe('')
  })
})
