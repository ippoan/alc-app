import { describe, it, expect } from 'vitest'
import { autoSelectBooks, needsReenroll, reenrollListText } from '~/utils/vein-trim-view'

const t = (index: number, verified: boolean | undefined, scores = [10, 10, 10]) => ({ index, self: { scores, pass: false, verified, rule: null }, partner: null, suggested: false })

describe('vein-trim-view の登録し直し', () => {
  it('合わない本が 2 本までは自動選択、3 本以上は登録し直しで自動選択なし', () => {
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
      .toBe('登録し直しが要る人\n甲 (事務所) 合わない本 5/6\n乙 (事務所) 合わない本 3/4')
    expect(reenrollListText([])).toBe('登録し直しが要る人はありません')
  })
})
