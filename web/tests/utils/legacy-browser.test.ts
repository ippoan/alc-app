import { describe, it, expect } from 'vitest'
import { isWindows7 } from '~/utils/legacy-browser'

describe('isWindows7', () => {
  it('Windows NT 6.1 だけ true', () => {
    expect(isWindows7('Mozilla/5.0 (Windows NT 6.1; Win64; x64) AppleWebKit/537.36 Chrome/109.0.0.0')).toBe(true)
    expect(isWindows7('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0')).toBe(false)
    expect(isWindows7('Mozilla/5.0 (Windows NT 6.11; Win64)')).toBe(false)
  })

  it('引数を省くと navigator.userAgent を見る', () => {
    expect(isWindows7()).toBe(/Windows NT 6\.1\b/.test(navigator.userAgent))
  })
})
