import { describe, expect, it } from 'vitest'
import type { ApiMeasurement } from '~/types'
import { baselineBody, baselineFromSamples, draftBaseline } from '~/utils/health-baseline-draft'

const NOW = new Date('2026-12-13T00:00:00Z')
const DAY = 24 * 60 * 60 * 1000

function m(daysAgo: number, v: Partial<ApiMeasurement> = {}): ApiMeasurement {
  return {
    id: `m-${daysAgo}-${Math.random()}`,
    employee_id: 'emp-1',
    status: 'completed',
    measured_at: new Date(NOW.getTime() - daysAgo * DAY).toISOString(),
    ...v,
  } as ApiMeasurement
}

const bp = (daysAgo: number, systolic: number, diastolic: number, v: Partial<ApiMeasurement> = {}) => m(daysAgo, { systolic, diastolic, ...v })
const temp = (daysAgo: number, temperature: number) => m(daysAgo, { temperature })

describe('draftBaseline — 過去の測定から平時の値の候補', () => {
  it('4 件では候補なし・5 件で候補 (血圧・体温それぞれ)', () => {
    const four = [1, 2, 3, 4].map(d => m(d, { systolic: 120, diastolic: 80, temperature: 36.5 }))
    expect(draftBaseline(four, NOW)).toEqual({ systolic: null, diastolic: null, temperature: null, bpCount: 4, tempCount: 4 })
    const five = [...four, m(5, { systolic: 130, diastolic: 90, temperature: 36.8 })]
    expect(draftBaseline(five, NOW)).toEqual({ systolic: 120, diastolic: 80, temperature: 36.5, bpCount: 5, tempCount: 5 })
  })

  it('偶数個は真ん中 2 つの平均を四捨五入 (血圧は整数・体温は小数 1 桁)', () => {
    const list = [
      bp(1, 120, 80), bp(2, 121, 81), bp(3, 122, 82), bp(4, 123, 83), bp(5, 124, 84), bp(6, 125, 85),
      temp(1, 36.2), temp(2, 36.3), temp(3, 36.4), temp(4, 36.6), temp(5, 36.7), temp(6, 36.8),
    ]
    // 血圧: (122+123)/2 = 122.5 → 123、(82+83)/2 = 82.5 → 83。体温: (36.4+36.6)/2 = 36.5
    expect(draftBaseline(list, NOW)).toEqual({ systolic: 123, diastolic: 83, temperature: 36.5, bpCount: 6, tempCount: 6 })
  })

  it('90 日ちょうどは入り、それより古いものは入らない', () => {
    const inside = [1, 2, 3, 4, 90].map(d => bp(d, 120, 80))
    expect(draftBaseline(inside, NOW).bpCount).toBe(5)
    const outside = [1, 2, 3, 4, 90.001].map(d => bp(d, 120, 80))
    expect(draftBaseline(outside, NOW)).toMatchObject({ systolic: null, bpCount: 4 })
  })

  it('外した血圧・片方だけの血圧・完了していない測定は使わない', () => {
    const list = [
      bp(1, 120, 80), bp(2, 120, 80), bp(3, 120, 80), bp(4, 120, 80),
      bp(5, 200, 120, { bp_excluded_at: '2026-12-10T00:00:00Z' }),
      m(6, { systolic: 200, diastolic: null }),
      m(7, { systolic: null, diastolic: 120 }),
      bp(8, 200, 120, { status: 'interrupted' }),
    ]
    expect(draftBaseline(list, NOW)).toMatchObject({ systolic: null, diastolic: null, bpCount: 4 })
    expect(draftBaseline([...list, bp(9, 130, 90)], NOW)).toMatchObject({ systolic: 120, diastolic: 80, bpCount: 5 })
  })

  it('新しい順に 30 件までだけ使う (並びが崩れていても)', () => {
    const recent = Array.from({ length: 30 }, (_, i) => bp(i + 1, 110, 70))
    const old = Array.from({ length: 31 }, (_, i) => bp(i + 40, 150, 100))
    const list = [...old, ...recent].reverse()
    expect(draftBaseline(list, NOW)).toMatchObject({ systolic: 110, diastolic: 70, bpCount: 30 })
    const temps = [...Array.from({ length: 31 }, (_, i) => temp(i + 40, 37.5)), ...Array.from({ length: 30 }, (_, i) => temp(i + 1, 36.1))]
    expect(draftBaseline(temps, NOW)).toMatchObject({ temperature: 36.1, tempCount: 30 })
  })

  it('測定が無ければ全部 null', () => {
    expect(draftBaseline([], NOW)).toEqual({ systolic: null, diastolic: null, temperature: null, bpCount: 0, tempCount: 0 })
  })

  it('minSamples: 既定は 5 回、1 なら 1 回で候補が出る (期間・状態の絞り込みは同じ)', () => {
    const one = [m(1, { systolic: 128, diastolic: 84, temperature: 36.4 })]
    expect(draftBaseline(one, NOW)).toMatchObject({ systolic: null, temperature: null, bpCount: 1, tempCount: 1 })
    expect(draftBaseline(one, NOW, 1)).toEqual({ systolic: 128, diastolic: 84, temperature: 36.4, bpCount: 1, tempCount: 1 })
    expect(draftBaseline([...one, bp(100, 150, 100), bp(2, 150, 100, { status: 'interrupted' })], NOW, 1)).toMatchObject({ systolic: 128, bpCount: 1 })
  })
})

describe('baselineFromSamples — 渡された測定の中央値', () => {
  it('期間・状態・件数で絞らず、外した血圧だけ血圧から除く', () => {
    const list = [
      bp(200, 120, 80, { status: 'interrupted' }),
      bp(300, 130, 90, { temperature: 36.8 }),
      bp(1, 200, 120, { bp_excluded_at: '2026-12-10T00:00:00Z', temperature: 36.4 }),
    ]
    // 血圧: (120+130)/2 = 125, (80+90)/2 = 85。体温: (36.8+36.4)/2 = 36.6
    expect(baselineFromSamples(list)).toEqual({ systolic: 125, diastolic: 85, temperature: 36.6, bpCount: 2, tempCount: 2 })
  })

  it('何も無ければ null と 0 回', () => {
    expect(baselineFromSamples([])).toEqual({ systolic: null, diastolic: null, temperature: null, bpCount: 0, tempCount: 0 })
  })
})

describe('baselineBody — 登録の本文', () => {
  it('null の値は送らない', () => {
    expect(baselineBody('emp-1', { systolic: 120, diastolic: 80, temperature: 36.5 }))
      .toEqual({ employee_id: 'emp-1', baseline_systolic: 120, baseline_diastolic: 80, baseline_temperature: 36.5 })
    expect(baselineBody('emp-1', { systolic: null, diastolic: 80, temperature: null })).toEqual({ employee_id: 'emp-1', baseline_diastolic: 80 })
    expect(baselineBody('emp-1', { systolic: null, diastolic: null, temperature: null })).toEqual({ employee_id: 'emp-1' })
  })
})
