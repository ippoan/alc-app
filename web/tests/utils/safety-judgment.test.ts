import { describe, it, expect } from 'vitest'
import { failedItemLabels } from '~/utils/safety-judgment'

describe('failedItemLabels', () => {
  it('不合格項目を表示名にする (知らない項目はそのまま)', () => {
    expect(failedItemLabels({ failed_items: ['temperature', 'systolic', 'diastolic', 'illness', 'fatigue', 'sleep_deprivation', 'other'] }))
      .toEqual(['体温', '収縮期血圧', '拡張期血圧', '疾病', '疲労', '睡眠不足', 'other'])
  })

  it('判定が無ければ空', () => {
    expect(failedItemLabels(null)).toEqual([])
    expect(failedItemLabels(undefined)).toEqual([])
  })
})
