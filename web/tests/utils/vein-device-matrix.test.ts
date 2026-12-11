import { describe, it, expect } from 'vitest'
import { VEIN_SYNC_REPORT_MIN_VERSION, REPORT_STALE_MS, appVersionText, buildMatrix, canReportSync, isReportStale, kindAbbr, matrixSummaryText } from '~/utils/vein-device-matrix'

// 端末・人はすべて合成値
const dev = (id: string, v?: string, at = 0) => ({ device_id: id, label: id, entries: [], reported_at_ms: at, app_version: v })
const served = (id: string, kind: string, state: 'synced' | 'stale' | 'none', extra: Record<string, unknown> = {}) => ({
  device_id: id, record_kind: kind, record_count: 4, updated_at: null, record_hash: null, removed_indexes: [], base_trim: null,
  sync: { state, slot: null, record_hash: null, record_updated_at: null, written_at: null, reported_at: null }, ...extra,
}) as never
const label = (id: string) => `端末-${id}`

describe('vein-device-matrix', () => {
  it('版の表示と報告できる版・報告の古さ', () => {
    expect(appVersionText({ app_version: undefined })).toBe('不明')
    expect(appVersionText({ app_version: 'a'.repeat(40) })).toBe('aaaaaaa')
    expect(appVersionText({ app_version: 'v0.0.710' })).toBe('v0.0.710')
    expect(VEIN_SYNC_REPORT_MIN_VERSION).toBe('v0.0.706')
    expect(canReportSync({ app_version: 'v0.0.705' })).toBe(false)
    expect(canReportSync({ app_version: 'v0.0.706' })).toBe(true)
    expect(canReportSync({ app_version: undefined })).toBe(false)
    expect(isReportStale({ reported_at_ms: 0 }, REPORT_STALE_MS)).toBe(false)
    expect(isReportStale({ reported_at_ms: 0 }, REPORT_STALE_MS + 1)).toBe(true)
  })

  it('略記: 5 種類 + 知らない種類は「不」', () => {
    expect(['own', 'other', 'base', 'excluded', 'trimmed', 'composed'].map(kindAbbr)).toEqual(['自', '引', '基', '外', '印', '不'])
  })

  it('★ サーバーの sync.state をそのまま写す。⚠ の人が上。版が古い端末の報告なしは数えず区別する。空マス', () => {
    const devices = [dev('a', 'v0.0.710'), dev('b', 'v0.0.700'), dev('alarm-0123456789abcdef', 'v0.0.706')]
    const people = [
      { employeeId: 'p1', name: 'P1', served: [served('a', 'own', 'synced'), served('b', 'base', 'none')], error: null },
      { employeeId: 'p2', name: 'P2', served: [served('a', 'other', 'stale', { source_device_id: 'b' }), served('alarm:0123456789abcdef', 'trimmed', 'none')], error: null },
      { employeeId: 'p3', name: 'P3', served: null, error: '読み込めませんでした' },
      { employeeId: 'p4', name: 'P4', served: null, error: null },
    ]
    const { rows, summary } = buildMatrix(people, devices, label)
    expect(rows.map(r => r.person.name)).toEqual(['P2', 'P1', 'P3', 'P4'])
    expect(summary).toEqual({ stalePeople: 1, noneCells: 1, oldDevices: 1 })
    expect(matrixSummaryText(summary)).toBe('⚠ 1 人 / 報告なし 1 マス / 版が古い端末 1 台')
    const [p2, p1, p3, p4] = rows
    expect(p2!.cells.map(c => `${c.abbr}${c.mark}`)).toEqual(['引⚠', '', '印?'])
    expect(p2!.cells[0]!.title).toBe('4 枚 (端末-bから引き継ぎ) / 未 (古い版)')
    expect(p2!.cells[1]!.empty).toBe(true)
    expect(p2!.cells[1]!.title).toBe('サーバーはこの端末を答えませんでした')
    expect(p1!.cells.map(c => `${c.abbr}${c.mark}`)).toEqual(['自✓', '基?', ''])
    expect(p1!.cells[1]!.oldVersion).toBe(true)
    expect(p1!.cells[1]!.title).toBe('4 枚 (基の記録) / 版が古い (画面 v0.0.700): 書き直しの報告を送れない版です')
    expect(p2!.cells[2]!.oldVersion).toBe(false)
    expect(p2!.cells[2]!.title).toContain('報告なし')
    expect(p3!.cells[0]!.title).toBe('読み込めませんでした')
    expect(p4!.cells[0]!.title).toBe('読み込み中')
  })
})
