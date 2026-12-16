import { describe, it, expect } from 'vitest'
import { chromeMajor, isWindows7, LEGACY_CHROME_MAX } from '~/utils/legacy-browser'

describe('isWindows7', () => {
  it('★ Win7 の Chrome 109 は UA が Windows NT 10.0 でも true (Chrome 107 からの UA の揃え)', () => {
    expect(isWindows7('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/109.0.0.0 Safari/537.36')).toBe(true)
  })

  it('UA に Windows NT 6.x が出ていれば true (揃える前の Chrome)', () => {
    expect(isWindows7('Mozilla/5.0 (Windows NT 6.1; Win64; x64) AppleWebKit/537.36 Chrome/100.0.0.0')).toBe(true)
    expect(isWindows7('Mozilla/5.0 (Windows NT 6.3; Win64; x64)')).toBe(true)
  })

  it('新しい Chrome・Windows 以外の Chrome 109・Windows NT 6.11 は false', () => {
    expect(isWindows7('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36')).toBe(false)
    expect(isWindows7('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/109.0.0.0')).toBe(false)
    expect(isWindows7('Mozilla/5.0 (Windows NT 6.11; Win64)')).toBe(false)
  })

  it('引数を省くと navigator.userAgent を見る', () => {
    expect(isWindows7()).toBe(isWindows7(navigator.userAgent))
  })
})

describe('chromeMajor', () => {
  it('UA の Chrome/<major>. の major を数で返す', () => {
    expect(chromeMajor('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/158.0.0.0 Safari/537.36')).toBe(158)
    expect(chromeMajor('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/109.0.0.0')).toBe(109)
  })

  it('Chrome でなければ null', () => {
    expect(chromeMajor('Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:120.0) Gecko/20100101 Firefox/120.0')).toBeNull()
  })

  it('引数を省くと navigator.userAgent を見る', () => {
    expect(chromeMajor()).toBe(chromeMajor(navigator.userAgent))
  })

  it('古い席の線は 109', () => {
    expect(LEGACY_CHROME_MAX).toBe(109)
  })
})
