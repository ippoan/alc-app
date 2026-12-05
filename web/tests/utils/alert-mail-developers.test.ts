import { describe, it, expect } from 'vitest'
import { canEditDevAlertMail } from '~/utils/alert-mail-developers'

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
