import { describe, it, expect, vi, beforeEach } from 'vitest'

const envMock = vi.hoisted(() => ({ isClient: true }))
vi.mock('~/utils/env', () => envMock)

import { passesVeinEnrollLine, readVeinEnrollLine, writeVeinEnrollLine } from '~/utils/vein-enroll-line'

describe('vein-enroll-line', () => {
  beforeEach(() => {
    envMock.isClient = true
    localStorage.clear()
  })

  it('既定は A。C を保存すると読める。A に戻すとキーを消す', () => {
    expect(readVeinEnrollLine()).toBe('A')
    writeVeinEnrollLine('C')
    expect(localStorage.getItem('alc-vein-enroll-line')).toBe('C')
    expect(readVeinEnrollLine()).toBe('C')
    writeVeinEnrollLine('A')
    expect(localStorage.getItem('alc-vein-enroll-line')).toBeNull()
    expect(readVeinEnrollLine()).toBe('A')
  })

  it('壊れた値は既定の A', () => {
    localStorage.setItem('alc-vein-enroll-line', 'B')
    expect(readVeinEnrollLine()).toBe('A')
  })

  it('localStorage が使えなくても投げない (読みは既定の A)', () => {
    const get = vi.spyOn(localStorage, 'getItem').mockImplementation(() => { throw new Error('denied') })
    const set = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('denied') })
    expect(readVeinEnrollLine()).toBe('A')
    expect(() => writeVeinEnrollLine('C')).not.toThrow()
    get.mockRestore()
    set.mockRestore()
  })

  it('サーバー側 (isClient が偽) は、読みは既定の A、書きは何もしない', () => {
    localStorage.setItem('alc-vein-enroll-line', 'C')
    envMock.isClient = false
    expect(readVeinEnrollLine()).toBe('A')
    writeVeinEnrollLine('A')
    expect(localStorage.getItem('alc-vein-enroll-line')).toBe('C')
  })

  it('★ 線 A: s0, s1 が 55 以上かつ s2 が 75 以上 (境界を含む)', () => {
    expect(passesVeinEnrollLine([55, 55, 75], 'A')).toBe(true)
    expect(passesVeinEnrollLine([54, 55, 75], 'A')).toBe(false)
    expect(passesVeinEnrollLine([55, 54, 75], 'A')).toBe(false)
    expect(passesVeinEnrollLine([55, 55, 74], 'A')).toBe(false)
  })

  it('★ 線 C: s2 が 69 以上、s0, s1 が 49 以上、s0+s1+2*s2-150 が 110 以上 (A より緩い)', () => {
    // A は越えないが C は越える
    expect(passesVeinEnrollLine([50, 50, 80], 'A')).toBe(false)
    expect(passesVeinEnrollLine([50, 50, 80], 'C')).toBe(true)
    // 境界
    expect(passesVeinEnrollLine([49, 49, 81], 'C')).toBe(true) // 49+49+162-150 = 110
    expect(passesVeinEnrollLine([49, 49, 80], 'C')).toBe(false) // 108
    expect(passesVeinEnrollLine([48, 60, 80], 'C')).toBe(false)
    expect(passesVeinEnrollLine([60, 48, 80], 'C')).toBe(false)
    expect(passesVeinEnrollLine([90, 90, 68], 'C')).toBe(false)
    // A を越える点数は C も越える
    expect(passesVeinEnrollLine([55, 55, 75], 'C')).toBe(true)
  })
})
