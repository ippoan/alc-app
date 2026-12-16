import { describe, expect, it } from 'vitest'
import type { ApiMeasurement } from '~/types'
import {
  DEFAULT_TOLERANCES, TEMPERATURE_DRAFT_MARGIN, baselineBody, baselineFromSamples, draftBaseline, fitTolerance,
  isUsableBp, latestBpLabel, latestBpOf, latestBpOutOfBaseline, latestBpWarningTitle,
} from '~/utils/health-baseline-draft'
import { isOverTolerance } from '~/utils/medical-diffs'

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
/** 許容幅 (最高・最低・体温) */
const tol = (s: number, d: number, t: number) => ({ systolic_tolerance: s, diastolic_tolerance: d, temperature_tolerance: t })
const D = { ...DEFAULT_TOLERANCES }

describe('draftBaseline — 過去の測定から平時の値の候補', () => {
  it('4 件では候補なし・5 件で候補 (血圧・体温それぞれ)', () => {
    const four = [1, 2, 3, 4].map(d => m(d, { systolic: 120, diastolic: 80, temperature: 36.5 }))
    expect(draftBaseline(four, NOW)).toEqual({ systolic: null, diastolic: null, temperature: null, bpCount: 4, tempCount: 4, ...D })
    const five = [...four, m(5, { systolic: 130, diastolic: 90, temperature: 36.8 })]
    expect(draftBaseline(five, NOW)).toEqual({ systolic: 120, diastolic: 80, temperature: 36.5, bpCount: 5, tempCount: 5, ...tol(10, 10, 0.8) })
  })

  it('偶数個は真ん中 2 つの平均を四捨五入 (血圧は整数・体温は小数 1 桁)', () => {
    const list = [
      bp(1, 120, 80), bp(2, 121, 81), bp(3, 122, 82), bp(4, 123, 83), bp(5, 124, 84), bp(6, 125, 85),
      temp(1, 36.2), temp(2, 36.3), temp(3, 36.4), temp(4, 36.6), temp(5, 36.7), temp(6, 36.8),
    ]
    // 血圧: (122+123)/2 = 122.5 → 123、(82+83)/2 = 82.5 → 83。体温: (36.4+36.6)/2 = 36.5
    expect(draftBaseline(list, NOW)).toEqual({ systolic: 123, diastolic: 83, temperature: 36.5, bpCount: 6, tempCount: 6, ...tol(3, 3, 0.8) })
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
    expect(draftBaseline([], NOW)).toEqual({ systolic: null, diastolic: null, temperature: null, bpCount: 0, tempCount: 0, ...D })
  })

  it('minSamples: 既定は 5 回、1 なら 1 回で候補が出る (期間・状態の絞り込みは同じ)', () => {
    const one = [m(1, { systolic: 128, diastolic: 84, temperature: 36.4 })]
    expect(draftBaseline(one, NOW)).toMatchObject({ systolic: null, temperature: null, bpCount: 1, tempCount: 1 })
    expect(draftBaseline(one, NOW, 1)).toEqual({ systolic: 128, diastolic: 84, temperature: 36.4, bpCount: 1, tempCount: 1, ...D })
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
    expect(baselineFromSamples(list)).toEqual({ systolic: 125, diastolic: 85, temperature: 36.6, bpCount: 2, tempCount: 2, ...tol(5, 5, 0.7) })
  })

  it('何も無ければ null と 0 回', () => {
    expect(baselineFromSamples([])).toEqual({ systolic: null, diastolic: null, temperature: null, bpCount: 0, tempCount: 0, ...D })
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

describe('DEFAULT_TOLERANCES — 許容幅の既定値', () => {
  it('最高 ±10・最低 ±10・体温 ±0.5。記録から作る体温の余裕は 0.5', () => {
    expect(DEFAULT_TOLERANCES).toEqual({ systolic_tolerance: 10, diastolic_tolerance: 10, temperature_tolerance: 0.5 })
    expect(TEMPERATURE_DRAFT_MARGIN).toBe(0.5)
  })
})

describe('baselineBody — 許容幅 (任意)', () => {
  it('渡した許容幅を送る。null は送らない', () => {
    expect(baselineBody('emp-1', { systolic: 120, diastolic: null, temperature: null }, { ...DEFAULT_TOLERANCES }))
      .toEqual({ employee_id: 'emp-1', baseline_systolic: 120, systolic_tolerance: 10, diastolic_tolerance: 10, temperature_tolerance: 0.5 })
    expect(baselineBody('emp-1', { systolic: null, diastolic: null, temperature: 36.5 }, { systolic_tolerance: null, diastolic_tolerance: null, temperature_tolerance: null }))
      .toEqual({ employee_id: 'emp-1', baseline_temperature: 36.5 })
  })
})

describe('許容幅 — 使った記録の最大・最小が収まる幅 (Refs #983)', () => {
  it('体温 36.8〜37.1・中央値 37.0 → ±0.2 + 0.5 = ±0.7、血圧 120〜141・中央値 129 → ±12。使った記録はすべて許容内 (端ちょうどは外れない)', () => {
    const list = [
      m(1, { systolic: 120, diastolic: 80, temperature: 36.8 }),
      m(2, { systolic: 125, diastolic: 82, temperature: 36.9 }),
      m(3, { systolic: 129, diastolic: 82, temperature: 37.0 }),
      m(4, { systolic: 135, diastolic: 84, temperature: 37.0 }),
      m(5, { systolic: 141, diastolic: 90, temperature: 37.1 }),
    ]
    const d = baselineFromSamples(list)
    expect(d).toMatchObject({ systolic: 129, diastolic: 82, temperature: 37, ...tol(12, 8, 0.7) })
    for (const x of list) {
      expect(isOverTolerance(x.systolic, d.systolic, d.systolic_tolerance)).toBe(false)
      expect(isOverTolerance(x.diastolic, d.diastolic, d.diastolic_tolerance)).toBe(false)
      expect(isOverTolerance(x.temperature, d.temperature, d.temperature_tolerance)).toBe(false)
    }
    // 体温は最小 − 0.5 〜 最大 + 0.5 まで許容内、その外は外れ。血圧は 1 つ外に出せば外れ
    expect(isOverTolerance(36.3, d.temperature, d.temperature_tolerance)).toBe(false)
    expect(isOverTolerance(37.7, d.temperature, d.temperature_tolerance)).toBe(false)
    expect(isOverTolerance(36.2, d.temperature, d.temperature_tolerance)).toBe(true)
    expect(isOverTolerance(37.8, d.temperature, d.temperature_tolerance)).toBe(true)
    expect(isOverTolerance(142, d.systolic, d.systolic_tolerance)).toBe(true)
  })

  it('1 回だけ・全部同じ値 (幅 0)・記録が足りない項目は既定値 (体温は 0 + 0.5 = ±0.5)', () => {
    expect(baselineFromSamples([m(1, { systolic: 130, diastolic: 85, temperature: 36.4 })])).toMatchObject(D)
    expect(baselineFromSamples([bp(1, 130, 85), bp(2, 130, 85), temp(1, 36.4), temp(2, 36.4)])).toMatchObject(D)
    expect(draftBaseline([bp(1, 120, 80), bp(2, 130, 90)], NOW)).toMatchObject({ systolic: null, ...D })
  })

  it('fitTolerance: 体温は 0.1 単位・血圧は 1 単位に切り上げ', () => {
    expect(fitTolerance([36.1, 36.45], 36.3, 0.1, 0.5)).toBe(0.2)
    expect(fitTolerance([120, 133], 125, 1, 10)).toBe(8)
    expect(fitTolerance([36.3], 36.3, 0.1, 0.5)).toBe(0.5)
    expect(fitTolerance([36.3], null, 0.1, 0.5)).toBe(0.5)
    // 体温の余裕: 幅 + margin。幅 0 でも margin だけ
    expect(fitTolerance([36.1, 36.45], 36.3, 0.1, 0.5, 0.5)).toBe(0.7)
    expect(fitTolerance([36.3, 36.3], 36.3, 0.1, 9, 0.5)).toBe(0.5)
    expect(fitTolerance([36.3], null, 0.1, 0.5, 0.5)).toBe(0.5)
  })
})

// 健康基準の画面で最新の血圧が基準に入るかを見る (Refs yhonda-ohishi-alc/alc-app#676)
describe('最新の血圧', () => {
  const base = { baseline_systolic: 120, baseline_diastolic: 80, systolic_tolerance: 30, diastolic_tolerance: 30 }

  it('isUsableBp は最高・最低の両方があり外していないものだけ', () => {
    expect(isUsableBp(m(0, { systolic: 120, diastolic: 80 }))).toBe(true)
    expect(isUsableBp(m(0, { systolic: 120 }))).toBe(false)
    expect(isUsableBp(m(0, { diastolic: 80 }))).toBe(false)
    expect(isUsableBp(m(0, { systolic: 120, diastolic: 80, bp_excluded_at: '2026-12-13T00:00:00Z' }))).toBe(false)
  })

  it('latestBpOf は最初の使える血圧。時刻は bp_measured_at、無ければ measured_at。無ければ null', () => {
    const a = m(1, { systolic: 130, diastolic: 85 })
    expect(latestBpOf([m(0, { temperature: 36.5 }), a, m(2, { systolic: 140, diastolic: 90 })]))
      .toEqual({ systolic: 130, diastolic: 85, at: a.measured_at })
    expect(latestBpOf([m(0, { systolic: 130, diastolic: 85, bp_measured_at: '2026-12-12T22:00:00Z' })]))
      .toEqual({ systolic: 130, diastolic: 85, at: '2026-12-12T22:00:00Z' })
    expect(latestBpOf([m(0, { temperature: 36.5 })])).toBeNull()
    expect(latestBpOf([])).toBeNull()
  })

  it('latestBpOutOfBaseline は最高・最低のどちらかが基準 ± 許容の外なら true (端ちょうどは入る)', () => {
    const at = '2026-12-13T00:00:00Z'
    expect(latestBpOutOfBaseline({ systolic: 150, diastolic: 110, at }, base)).toBe(false)
    expect(latestBpOutOfBaseline({ systolic: 151, diastolic: 80, at }, base)).toBe(true)
    expect(latestBpOutOfBaseline({ systolic: 120, diastolic: 49, at }, base)).toBe(true)
    expect(latestBpOutOfBaseline(null, base)).toBe(false)
    expect(latestBpOutOfBaseline(undefined, base)).toBe(false)
    // 基準・許容が空なら判定しない
    expect(latestBpOutOfBaseline({ systolic: 300, diastolic: 300, at }, {})).toBe(false)
  })

  it('latestBpLabel は 値 (月/日 日本時間)、無ければ —', () => {
    expect(latestBpLabel({ systolic: 132, diastolic: 86, at: '2026-12-14T15:30:00Z' })).toBe('132/86 (12/15)')
    expect(latestBpLabel(null)).toBe('—')
    expect(latestBpLabel(undefined)).toBe('—')
  })

  it('latestBpWarningTitle', () => {
    expect(latestBpWarningTitle({ systolic: 132, diastolic: 86, at: '' }, base)).toBe('最新の血圧 132/86 が基準 120/80 ±30/30 に入りません')
  })
})
