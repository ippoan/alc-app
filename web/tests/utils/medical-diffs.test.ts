import { describe, expect, it } from 'vitest'
import { diffText, isOverTolerance, medicalDiffRows } from '~/utils/medical-diffs'

describe('medicalDiffRows — 通常の値との差の表示 (業務前 二十三 ヌ)', () => {
  it('体温・最高・最低の順に符号付きで出す (0 は符号なし)', () => {
    expect(medicalDiffRows({ temperature_diff: 0.6, systolic_diff: -5, diastolic_diff: 0 })).toEqual([
      { label: '体温の差', text: '+0.6 ℃' },
      { label: '最高血圧の差', text: '-5 mmHg' },
      { label: '最低血圧の差', text: '0 mmHg' },
    ])
  })

  it('null の項目は出さない。差が無ければ空', () => {
    expect(medicalDiffRows({ temperature_diff: null, systolic_diff: 12, diastolic_diff: null })).toEqual([
      { label: '最高血圧の差', text: '+12 mmHg' },
    ])
    expect(medicalDiffRows({ temperature_diff: -0.2, systolic_diff: null, diastolic_diff: 3 })).toEqual([
      { label: '体温の差', text: '-0.2 ℃' },
      { label: '最低血圧の差', text: '+3 mmHg' },
    ])
    expect(medicalDiffRows(null)).toEqual([])
    expect(medicalDiffRows(undefined)).toEqual([])
  })
})

describe('diffText / isOverTolerance — 平時の値との差 (日常健康状態・過去の記録)', () => {
  it('差を符号付きで出す。0 にも + を付ける。値か基準が null なら空', () => {
    expect(diffText(132, 120, 0)).toBe('+12')
    expect(diffText(115, 120, 0)).toBe('-5')
    expect(diffText(120, 120, 0)).toBe('+0')
    expect(diffText(36.8, 36.5, 1)).toBe('+0.3')
    expect(diffText(36.5, 36.5, 1)).toBe('+0.0')
    expect(diffText(null, 120, 0)).toBe('')
    expect(diffText(120, undefined, 0)).toBe('')
  })

  it('差の絶対値が許容幅を超えたら true (ちょうどは false)。どれかが null なら false', () => {
    expect(isOverTolerance(131, 120, 10)).toBe(true)
    expect(isOverTolerance(109, 120, 10)).toBe(true)
    expect(isOverTolerance(130, 120, 10)).toBe(false)
    expect(isOverTolerance(null, 120, 10)).toBe(false)
    expect(isOverTolerance(131, null, 10)).toBe(false)
    expect(isOverTolerance(131, 120, null)).toBe(false)
  })

  it('体温は値を 0.1 単位の整数にしてから比べる (浮動小数の誤差で端ちょうどが外れにならない)', () => {
    expect(isOverTolerance(36.8, 37.0, 0.2)).toBe(false)
    expect(isOverTolerance(37.2, 37.0, 0.2)).toBe(false)
    expect(isOverTolerance(36.7, 37.0, 0.2)).toBe(true)
    expect(isOverTolerance(37.3, 37.0, 0.2)).toBe(true)
    expect(diffText(36.8, 37.0, 1)).toBe('-0.2')
    expect(diffText(37.1, 37.0, 1)).toBe('+0.1')
  })
})
