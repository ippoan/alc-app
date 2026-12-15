import { describe, it, expect } from 'vitest'
import { vitalsActionOf } from '~/utils/vitals-action'

describe('vitalsActionOf (Refs yhonda-ohishi-alc/alc-app#676)', () => {
  it('3 値はそのまま', () => {
    expect(vitalsActionOf({ vitals_out_of_range_action: 'interrupt' })).toBe('interrupt')
    expect(vitalsActionOf({ vitals_out_of_range_action: 'auto_remote' })).toBe('auto_remote')
    expect(vitalsActionOf({ vitals_out_of_range_action: 'cancel' })).toBe('cancel')
  })
  it('欄が無い・知らない値・null は ① interrupt', () => {
    expect(vitalsActionOf({})).toBe('interrupt')
    expect(vitalsActionOf({ vitals_out_of_range_action: 'other' as never })).toBe('interrupt')
    expect(vitalsActionOf(null)).toBe('interrupt')
    expect(vitalsActionOf(undefined)).toBe('interrupt')
  })
})
