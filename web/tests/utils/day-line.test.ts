import { describe, it, expect } from 'vitest'
import { dayLineClass } from '~/utils/day-line'

describe('dayLineClass', () => {
  it.each([
    ['一番上の行', '2026-12-20T09:00:00+09:00', undefined, false],
    ['同じ日', '2026-12-20T00:00:00+09:00', '2026-12-20T23:59:59+09:00', false],
    ['日本時間の 0 時をまたぐ', '2026-12-19T23:59:59+09:00', '2026-12-20T00:00:00+09:00', true],
    ['UTC の日付だけが変わる (日本時間の 9 時)', '2026-12-19T23:59:59Z', '2026-12-20T00:00:00Z', false],
    ['何日か空く', '2026-12-10T12:00:00Z', '2026-12-20T12:00:00Z', true],
  ])('★ %s', (_name, at, above, line) => {
    expect(dayLineClass(at, above) !== undefined).toBe(line)
  })
})
