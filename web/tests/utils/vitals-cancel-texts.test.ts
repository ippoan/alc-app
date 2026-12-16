import { describe, it, expect } from 'vitest'
import { VITALS_CANCEL_REASON_DEFAULT, VITALS_CANCEL_ALTERNATIVE_DEFAULT, vitalsCancelTexts } from '~/utils/vitals-cancel-texts'

// 企業設定 ③ 中止の理由・代替措置 (空・無い・読めなければ既定文。Refs yhonda-ohishi-alc/alc-app#676)

describe('vitalsCancelTexts', () => {
  it('設定の文があれば前後の空白を除いて使う', () => {
    expect(vitalsCancelTexts({ vitals_cancel_reason: ' 理由 ', vitals_cancel_alternative_measure: ' 措置 ' }))
      .toEqual({ reason: '理由', alternative: '措置' })
  })

  it('空白だけ・null・欄が無い・設定が無ければ既定文', () => {
    const defaults = { reason: VITALS_CANCEL_REASON_DEFAULT, alternative: VITALS_CANCEL_ALTERNATIVE_DEFAULT }
    expect(vitalsCancelTexts({ vitals_cancel_reason: '  ', vitals_cancel_alternative_measure: null })).toEqual(defaults)
    expect(vitalsCancelTexts({})).toEqual(defaults)
    expect(vitalsCancelTexts(null)).toEqual(defaults)
    expect(vitalsCancelTexts()).toEqual(defaults)
  })
})
