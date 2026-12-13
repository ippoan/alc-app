import { describe, it, expect } from 'vitest'
import { canEditDevAlertMail, isDeveloperLogin } from '~/utils/alert-mail-developers'

describe('canEditDevAlertMail', () => {
  it.each([
    ['m.tama.ramu@gmail.com', true],
    [' M.Tama.Ramu@Gmail.com ', true],
    ['ohishi.yoshitaka.honda@ohishiunyusouko', true],
    ['ohishi.yoshitaka.honda@ohishiunyusouko.com', true],
    ['honda@ohishiunyusouko.com', false],
    ['ohishi.yoshitaka.honda@example.com', false],
    ['m.tama.ramu@example.com', false],
    ['ohishi.yoshitaka.honda', false],
    ['', false],
    [null, false],
    [undefined, false],
  ] as const)('%s → %s', (email, expected) => {
    expect(canEditDevAlertMail(email)).toBe(expected)
  })
})

describe('isDeveloperLogin', () => {
  it('開発用の宛先を扱える人と同じ判定 (Refs ippoan/alc-app#983)', () => {
    expect(isDeveloperLogin(' M.TAMA.RAMU@gmail.com ')).toBe(true)
    expect(isDeveloperLogin('ohishi.yoshitaka.honda@ohishiunyusouko')).toBe(true)
    expect(isDeveloperLogin('someone@example.test')).toBe(false)
    expect(isDeveloperLogin(null)).toBe(false)
  })
})
