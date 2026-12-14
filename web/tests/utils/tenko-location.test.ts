import { describe, it, expect } from 'vitest'
import { uniqueTenkoLocation } from '~/utils/tenko-location'

describe('uniqueTenkoLocation', () => {
  it('同じ名前が 2 回並んだら 1 つにまとめる (最初に出た順)', () => {
    expect(uniqueTenkoLocation('本社営業所 (長崎)、本社営業所 (長崎)')).toBe('本社営業所 (長崎)')
    expect(uniqueTenkoLocation('釧路営業所、本社営業所 (長崎)、釧路営業所')).toBe('釧路営業所、本社営業所 (長崎)')
  })

  it('違う名前・1 つだけはそのまま。空の区切りは捨てる', () => {
    expect(uniqueTenkoLocation('北九州営業所')).toBe('北九州営業所')
    expect(uniqueTenkoLocation('A、 B 、、A')).toBe('A、B')
  })

  it('無い・空・区切りだけは null', () => {
    expect(uniqueTenkoLocation(null)).toBeNull()
    expect(uniqueTenkoLocation(undefined)).toBeNull()
    expect(uniqueTenkoLocation('')).toBeNull()
    expect(uniqueTenkoLocation('、')).toBeNull()
  })
})
