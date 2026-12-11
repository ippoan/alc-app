import { describe, it, expect } from 'vitest'
import { autoSelectBooks, baseTrimErrorText, judgedRecordText, maxRemovable, needsReenroll, reenrollListText, servedRecordText, servedSyncText } from '~/utils/vein-trim-view'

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
    expect(baseTrimErrorText(new Error('API エラー (404): trim_not_found'))).toContain('外している記録がありません')
    expect(baseTrimErrorText(new Error('API エラー (409): approve_conflict'))).toContain('承認待ちでも取り消しでもありません')
    expect(baseTrimErrorText(new Error('API エラー (409): would_leave_no_approved_generation'))).toContain('最後の世代')
    expect(baseTrimErrorText(new Error('API エラー (409): no_previous_generation'))).toContain('1 つ前')
    expect(baseTrimErrorText(new Error('API エラー (404): generation_not_found'))).toContain('世代が見つかりません')
    expect(baseTrimErrorText(new Error('API エラー (404): note_not_found'))).toContain('取り下げてあります')
    expect(baseTrimErrorText(new Error('API エラー (422): invalid_note'))).toContain('1000 文字')
    expect(baseTrimErrorText(new Error('API エラー (500)'))).toBe('API エラー (500)')
    expect(baseTrimErrorText('boom')).toBe('boom')
  })
})

describe('端末ごとの配信の表記 (Refs ippoan/alc-app#745)', () => {
  const dev = (o: Record<string, unknown> = {}) => ({
    device_id: 'd', record_kind: 'base', generation: 3, generation_state: 'approved', record_count: 4, updated_at: null, record_hash: null, removed_indexes: [],
    sync: { state: 'none', slot: null, record_hash: null, record_updated_at: null, written_at: null, reported_at: null }, ...o,
  }) as never

  it('配っている世代: 番号・状態・枚数・外し済み。枚数が読めなければ枚数不明、この端末だけ承認待ち、一時除外は配らない、世代が無ければその旨', () => {
    expect(servedRecordText(dev())).toBe('g3 承認済み・4 枚')
    expect(servedRecordText(dev({ removed_indexes: [5, 0], record_kind: 'trimmed' }))).toBe('g3 承認済み・4 枚・外し済み 1,6枚目')
    expect(servedRecordText(dev({ record_count: null, generation: 4, generation_state: 'pending_own', record_kind: 'own' }))).toBe('g4 この端末だけ承認待ち・枚数不明')
    expect(servedRecordText(dev({ record_kind: 'excluded', record_count: null, generation: null, generation_state: null }))).toBe('配らない (一時除外中)')
    expect(servedRecordText(dev({ record_kind: 'none', generation: null, generation_state: null }))).toBe('配る世代がありません')
  })

  it('端末の書き直し: 済み (時刻) / 未 (古い版。最後の時刻があれば添える) / 報告なし', () => {
    const s = (state: string, written_at: string | null) => dev({ sync: { state, slot: 1, record_hash: 'h', record_updated_at: null, written_at, reported_at: null } })
    expect(servedSyncText(s('synced', '2026-12-11T03:25:00Z'))).toBe('済み 12/11 12:25')
    expect(servedSyncText(s('stale', '2026-12-11T03:25:00Z'))).toBe('未 (古い版。最後に書いたのは 12/11 12:25)')
    expect(servedSyncText(s('stale', null))).toBe('未 (古い版)')
    expect(servedSyncText(s('none', null))).toBe('報告なし')
  })
})

describe('判定している世代の印', () => {
  it('g3 の記録 / 世代が分からない (古いサーバー) は「記録」', () => {
    expect(judgedRecordText(3)).toBe('g3 の記録')
    expect(judgedRecordText(null)).toBe('記録')
    expect(judgedRecordText(undefined)).toBe('記録')
  })
})
