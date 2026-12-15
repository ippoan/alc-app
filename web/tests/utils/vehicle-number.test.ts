import { describe, it, expect } from 'vitest'
import { formatVehicleNumber } from '~/utils/vehicle-number'

describe('formatVehicleNumber — 車番の表示用の整形', () => {
  it('全角空白を取り除く (全角の数字・かなはそのまま)', () => {
    expect(formatVehicleNumber('長崎　１００　か　３７２８')).toBe('長崎１００か３７２８')
  })
  it('半角空白を取り除く', () => {
    expect(formatVehicleNumber('長崎 100 あ 12-34')).toBe('長崎100あ12-34')
  })
  it('先頭・末尾・連続の空白も詰める', () => {
    expect(formatVehicleNumber('　 長崎  １００　\tか ')).toBe('長崎１００か')
  })
  it('null・undefined・空は空文字', () => {
    expect(formatVehicleNumber(null)).toBe('')
    expect(formatVehicleNumber(undefined)).toBe('')
    expect(formatVehicleNumber('')).toBe('')
  })
})
