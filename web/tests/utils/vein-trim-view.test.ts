import { describe, it, expect } from 'vitest'
import { autoSelectBooks, baseTrimErrorText, deviceRecordOf, judgedRecordText, maxRemovable, needsReenroll, reenrollListText, servedRecordText, servedSyncText, servedWarning } from '~/utils/vein-trim-view'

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

describe('端末ごとの配信の表記 (Refs ippoan/alc-app#745)', () => {
  const dev = (o: Record<string, unknown> = {}) => ({
    device_id: 'd', record_kind: 'base', record_count: 4, updated_at: null, record_hash: null, removed_indexes: [], base_trim: null,
    sync: { state: 'none', slot: null, record_hash: null, record_updated_at: null, written_at: null, reported_at: null }, ...o,
  }) as never

  it('配っている記録: 枚数・外し済み・種類。枚数が読めなければ枚数不明、一時除外は配らない', () => {
    expect(servedRecordText(dev())).toBe('4 枚 (基の記録)')
    expect(servedRecordText(dev({ removed_indexes: [5, 0], record_kind: 'own' }))).toBe('4 枚・外し済み 1,6枚目 (この端末で撮った記録)')
    expect(servedRecordText(dev({ record_count: null, record_kind: 'other' }))).toBe('枚数不明 (他の端末から引き継ぎ)')
    expect(servedRecordText(dev({ record_kind: 'other', source_device_id: 'src' }))).toBe('4 枚 (srcから引き継ぎ)')
    expect(servedRecordText(dev({ record_kind: 'other', source_device_id: 'src' }), id => `ラベル-${id}`)).toBe('4 枚 (ラベル-srcから引き継ぎ)')
    // 古いサーバーの composed など、知らない種類は落とさず「不明」
    expect(servedRecordText(dev({ record_kind: 'composed' }))).toBe('4 枚 (不明)')
    expect(servedRecordText(dev({ record_kind: 'excluded', record_count: null }))).toBe('配らない (一時除外中)')
  })

  it('端末の書き直し: 済み (時刻) / 未 (古い版。最後の時刻があれば添える) / 報告なし', () => {
    const s = (state: string, written_at: string | null) => dev({ sync: { state, slot: 1, record_hash: 'h', record_updated_at: null, written_at, reported_at: null } })
    expect(servedSyncText(s('synced', '2026-12-11T03:25:00Z'))).toBe('済み 12/11 12:25')
    expect(servedSyncText(s('stale', '2026-12-11T03:25:00Z'))).toBe('未 (古い版。最後に書いたのは 12/11 12:25)')
    expect(servedSyncText(s('stale', null))).toBe('未 (古い版)')
    expect(servedSyncText(s('none', null))).toBe('報告なし')
  })

  it('注意: 基の外しが効いていないときだけ (効いている・基を外していない・一時除外は出さない)', () => {
    const bt = (effective: boolean | null, overridden_by?: string) => dev({ base_trim: { removed_indexes: [1], effective, overridden_by } })
    expect(servedWarning(dev())).toBeNull()
    expect(servedWarning(bt(true))).toBeNull()
    expect(servedWarning(bt(null))).toBeNull()
    expect(servedWarning(bt(false, 'device_trim'))).toBe('注意: 基から外した 2枚目 がこの端末に効いていません (端末ごとの印が優先されています)')
    expect(servedWarning(bt(false, 'device_record'))).toContain('端末ごとの記録が優先されています')
  })
})

describe('判定する記録の選び方と印', () => {
  const dv = (device_id: string, record_kind: string) => ({ device_id, record_kind }) as never
  it('登録した端末の端末の記録 (own / other / trimmed) だけ選ぶ。alarm: と alarm- は同じ端末。基・除外・端末なし・登録端末不明は null', () => {
    const list = [dv('dev-1', 'own'), dv('dev-2', 'base'), dv('alarm-0123', 'trimmed'), dv('dev-4', 'excluded'), dv('dev-5', 'other')]
    expect(deviceRecordOf(list, 'dev-1')).toBe(list[0])
    expect(deviceRecordOf(list, 'alarm:0123')).toBe(list[2])
    expect(deviceRecordOf(list, 'dev-5')).toBe(list[4])
    expect(deviceRecordOf(list, 'dev-2')).toBeNull()
    expect(deviceRecordOf(list, 'dev-4')).toBeNull()
    expect(deviceRecordOf(list, 'dev-9')).toBeNull()
    expect(deviceRecordOf(list, null)).toBeNull()
    expect(deviceRecordOf(null, 'dev-1')).toBeNull()
  })

  it('印: 基の記録 / 端末の記録 (日本時間) / 時刻なしは時刻を付けない', () => {
    expect(judgedRecordText(null)).toBe('基の記録')
    expect(judgedRecordText({ updatedAt: '2026-12-11T07:57:00Z' })).toBe('端末の記録 (12/11 16:57)')
    expect(judgedRecordText({ updatedAt: null })).toBe('端末の記録')
  })
})
