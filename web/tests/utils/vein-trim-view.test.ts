import { describe, it, expect } from 'vitest'
import { autoSelectBooks, baseTrimErrorText, maxRemovable, needsReenroll, reenrollListText } from '~/utils/vein-trim-view'

const t = (index: number, verified: boolean | undefined, scores = [10, 10, 10]) => ({ index, self: { scores, pass: false, verified, rule: null }, partner: null, suggested: false })

describe('vein-trim-view の登録し直し', () => {
  it('合わない枚が 2 枚までは自動選択、3 枚以上は登録し直しで自動選択なし', () => {
    const two = [t(0, true), t(1, false), t(2, false)]
    expect(needsReenroll(two)).toBe(false)
    expect(autoSelectBooks(two)).toEqual([1, 2])
    const three = [t(0, true), t(1, false), t(2, false), t(3, false)]
    expect(needsReenroll(three)).toBe(true)
    expect(autoSelectBooks(three)).toEqual([])
  })

  it('verified が無い古い応答は登録し直しにも自動選択にもしない', () => {
    const old = [t(0, undefined), t(1, undefined), t(2, undefined)]
    expect(needsReenroll(old)).toBe(false)
    expect(autoSelectBooks(old)).toEqual([])
  })

  it('コピーの文面', () => {
    expect(reenrollListText([{ name: '甲', deviceLabel: '事務所', mismatch: 5, total: 6 }, { name: '乙', deviceLabel: '事務所', mismatch: 3, total: 4 }]))
      .toBe('登録し直しが要る人\n甲 (事務所) 合わない枚 5/6\n乙 (事務所) 合わない枚 3/4')
    expect(reenrollListText([])).toBe('登録し直しが要る人はありません')
  })
})

describe('基の記録から外せる枚の数と失敗の文言', () => {
  it('外せるのは最大 2 枚・残り 4 枚以上 (元の枚が 4 枚以下なら 0、5 枚なら 1)', () => {
    expect([0, 4, 5, 6, 7, 8].map(maxRemovable)).toEqual([0, 0, 1, 2, 2, 2])
  })
  it('サーバーのエラーコードを文言にし、読めなければそのまま', () => {
    expect(baseTrimErrorText(new Error('API エラー (409): base_changed'))).toContain('読み込み直して')
    expect(baseTrimErrorText(new Error('API エラー (422): too_many_removed'))).toContain('2 枚まで')
    expect(baseTrimErrorText(new Error('API エラー (422): too_few_remaining'))).toContain('4 枚以上')
    expect(baseTrimErrorText(new Error('API エラー (422): invalid_remove_indexes'))).toContain('正しくありません')
    expect(baseTrimErrorText(new Error('API エラー (422): unreadable_record'))).toContain('読み取れませんでした')
    expect(baseTrimErrorText(new Error('API エラー (400): same_employee'))).toContain('同じ人')
    expect(baseTrimErrorText(new Error('API エラー (404): no_approved_module_record'))).toContain('承認済み')
    expect(baseTrimErrorText(new Error('API エラー (404): base_trim_not_found'))).toContain('外している記録がありません')
    expect(baseTrimErrorText(new Error('API エラー (500)'))).toBe('API エラー (500)')
    expect(baseTrimErrorText('boom')).toBe('boom')
  })
})
