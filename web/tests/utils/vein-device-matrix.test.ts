import { describe, it, expect } from 'vitest'
import { VEIN_SYNC_REPORT_MIN_VERSION, REPORT_STALE_MS, appVersionText, buildMatrix, canReportSync, cellLabel, isReportStale, matrixSummaryText, onSpotText } from '~/utils/vein-device-matrix'

// 端末・人はすべて合成値
const dev = (id: string, v?: string, at = 0) => ({ device_id: id, label: id, entries: [], reported_at_ms: at, app_version: v })
const served = (id: string, kind: string, state: 'synced' | 'stale' | 'none', extra: Record<string, unknown> = {}) => ({
  device_id: id, record_kind: kind, generation: 3, generation_state: 'approved', record_count: 4, updated_at: null, record_hash: null, removed_indexes: [],
  sync: { state, slot: null, record_hash: null, record_updated_at: null, written_at: null, reported_at: null }, ...extra,
}) as never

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

  it('マスの文字: g3 / この端末だけ承認待ちは g4* / 枚を外した記録は g3R / 一時除外は 外 / 世代が無ければ −', () => {
    const c = (record_kind: string, generation: number | null, generation_state: 'approved' | 'pending_own' | null) => cellLabel({ record_kind, generation, generation_state } as never)
    expect(c('base', 3, 'approved')).toBe('g3')
    expect(c('own', 4, 'pending_own')).toBe('g4*')
    expect(c('trimmed', 3, 'approved')).toBe('g3R')
    expect(c('trimmed', 5, 'pending_own')).toBe('g5*R')
    expect(c('excluded', null, null)).toBe('外')
    expect(c('none', null, null)).toBe('−')
  })

  it('★ サーバーの sync.state をそのまま写す。⚠ の人が上。版が古い端末の報告なしは数えず区別する。空マス。この端末だけ承認待ちを持つ数', () => {
    const devices = [dev('a', 'v0.0.710'), dev('b', 'v0.0.700'), dev('alarm-0123456789abcdef', 'v0.0.706')]
    const people = [
      { employeeId: 'p1', name: 'P1', serving: 3, served: [served('a', 'base', 'synced'), served('b', 'base', 'none')], error: null },
      { employeeId: 'p2', name: 'P2', serving: 2, served: [served('a', 'own', 'stale', { generation: 4, generation_state: 'pending_own' }), served('alarm:0123456789abcdef', 'trimmed', 'none', { generation: 2 })], error: null },
      { employeeId: 'p3', name: 'P3', served: null, error: '読み込めませんでした' },
      { employeeId: 'p4', name: 'P4', served: null, error: null },
    ]
    const { rows, summary } = buildMatrix(people, devices)
    expect(rows.map(r => r.person.name)).toEqual(['P2', 'P1', 'P3', 'P4'])
    expect(summary).toEqual({ stalePeople: 1, onSpotPeople: 0, noneCells: 1, oldDevices: 1, pendingByDevice: [1, 0, 0] })
    expect(matrixSummaryText(summary)).toBe('⚠ 古い版のまま 1 人 / N 配っている世代と違う 0 人 / 報告なし 1 マス / 版が古い端末 1 台')
    const [p2, p1, p3, p4] = rows
    expect(p2!.cells.map(c => `${c.abbr}${c.mark}`)).toEqual(['g4*⚠', '', 'g2R?'])
    expect(p2!.cells.map(c => c.pending)).toEqual([true, false, false])
    expect(p2!.cells[0]!.title).toBe('g4 この端末だけ承認待ち・4 枚 / 未 (古い版)')
    expect(p2!.cells[1]!.empty).toBe(true)
    expect(p2!.cells[1]!.title).toBe('サーバーはこの端末を答えませんでした')
    expect(p1!.cells.map(c => `${c.abbr}${c.mark}`)).toEqual(['g3✓', 'g3?', ''])
    expect(p1!.cells[1]!.oldVersion).toBe(true)
    expect(p1!.cells[1]!.title).toBe('g3 承認済み・4 枚 / 版が古い (画面 v0.0.700): 書き直しの報告を送れない版です')
    expect(p2!.cells[2]!.oldVersion).toBe(false)
    expect(p2!.cells[2]!.title).toContain('報告なし')
    expect(p3!.cells[0]!.title).toBe('読み込めませんでした')
    expect(p4!.cells[0]!.title).toBe('読み込み中')
  })

  it('★ 報告 hash が「その端末で登録した古い世代」の record_hash と同じなら ⚠ ではなく「g2N」。⚠ の人と数を分け、⚠ の並べ替えにも入れない', () => {
    const devices = [dev('a', 'v0.0.710'), dev('b', 'v0.0.710')]
    const sv = (id: string, hash: string | null, generation = 3) => served(id, 'base', 'stale', { generation, sync: { state: 'stale', slot: 1, record_hash: hash, record_updated_at: null, written_at: null, reported_at: null } })
    const gens = [
      { generation: 3, record_hash: 'h3', registered_device_id: 'a' },
      { generation: 2, record_hash: 'h2', registered_device_id: 'a' },
      { generation: 1, record_hash: 'h1', registered_device_id: 'x' },
    ] as never
    const people = [
      { employeeId: 'p1', name: 'P1', gens, served: [sv('a', 'h2'), sv('b', 'h1')], error: null },
      { employeeId: 'p2', name: 'P2', gens, served: [sv('a', 'hz'), sv('b', null)], error: null },
      { employeeId: 'p3', name: 'P3', gens, served: [sv('a', 'h2'), sv('b', 'h3')], error: null },
    ]
    const { rows, summary } = buildMatrix(people, devices)
    // ⚠ の P2 が上、P1 は a が「N」、b (他の端末の世代) は ⚠、P3 は a が N で b は他の端末の世代
    expect(rows.map(r => r.person.name)).toEqual(['P1', 'P2', 'P3'])
    expect(summary).toMatchObject({ stalePeople: 3, onSpotPeople: 2 })
    expect(rows[0]!.cells.map(c => `${c.abbr}${c.mark}`)).toEqual(['g2N', 'g3⚠'])
    expect(rows[0]!.cells[0]!.onSpot).toBe(2)
    expect(rows[0]!.cells[0]!.title).toBe(`g3 承認済み・4 枚 / ${onSpotText(2)}`)
    expect(rows[1]!.cells.map(c => c.onSpot)).toEqual([null, null])
    expect(onSpotText(2)).toContain('その場で撮った記録で使用中')
    // ⚠ が N だけの人は ⚠ に数えず、上にも上げない
    const only = buildMatrix([{ employeeId: 'q', name: 'Q', gens, served: [sv('a', 'h2'), served('b', 'base', 'synced')], error: null }, { employeeId: 'r', name: 'R', gens, served: [sv('a', 'hz'), served('b', 'base', 'synced')], error: null }], devices)
    expect(only.rows.map(r => r.person.name)).toEqual(['R', 'Q'])
    expect(only.summary).toMatchObject({ stalePeople: 1, onSpotPeople: 1 })
  })

  it('★ 端末が報告した native の印があるマスは、そろっていても「g3N ✓」(緑のまま)。N の集計は食い違っているものだけ。印を優先して世代を出す', () => {
    const d1 = { ...dev('a', 'v0.0.710'), entries: [{ module_id: 10, employee_id: 'p1', approved: true, generation: 3, native: true }, { module_id: 11, employee_id: 'p2', approved: true, generation: 1, native: true }] }
    const sv = (state: 'synced' | 'stale', generation = 3) => served('a', 'base', state, { generation })
    const { rows, summary } = buildMatrix([
      { employeeId: 'p1', name: 'P1', served: [sv('synced')], error: null },
      { employeeId: 'p2', name: 'P2', served: [sv('stale')], error: null },
    ], [d1])
    expect(rows[0]!.cells.map(c => `${c.abbr}${c.mark}`)).toEqual(['g3N✓'])
    expect(rows[0]!.cells[0]!.native).toBe(true)
    expect(rows[0]!.cells[0]!.onSpot).toBeNull()
    expect(rows[0]!.cells[0]!.title).toBe('g3 承認済み・4 枚 / N (その場で撮った記録) / 済み ')
    expect(rows[1]!.cells.map(c => `${c.abbr}${c.mark}`)).toEqual(['g1N'])
    expect(rows[1]!.cells[0]!.onSpot).toBe(1)
    expect(summary).toMatchObject({ stalePeople: 0, onSpotPeople: 1 })
  })

  it('★ 枚を外した世代 (R) は登録した端末のマスだけ「g1NR」(native の印が無くても)。他の端末・別の世代を登録した端末は g1R のまま', () => {
    const devices = [dev('a', 'v0.0.710'), dev('b', 'v0.0.710')]
    const gens = [{ generation: 1, record_hash: 'h1', registered_device_id: 'a' }, { generation: 2, record_hash: 'h2', registered_device_id: 'b' }] as never
    const { rows, summary } = buildMatrix([
      { employeeId: 'p1', name: 'P1', gens, served: [served('a', 'trimmed', 'synced', { generation: 1 }), served('b', 'trimmed', 'synced', { generation: 1 })], error: null },
      { employeeId: 'p2', name: 'P2', served: [served('a', 'trimmed', 'synced', { generation: 1 }), served('b', 'base', 'synced', { generation: 1 })], error: null },
    ], devices)
    expect(rows[0]!.cells.map(c => `${c.abbr}${c.mark}`)).toEqual(['g1NR✓', 'g1R✓'])
    expect(rows[0]!.cells[0]!.native).toBe(false)
    expect(rows[0]!.cells[0]!.title).toContain('N (この端末で登録した世代。外した枚を除いて書き直し)')
    expect(rows[1]!.cells.map(c => `${c.abbr}${c.mark}`)).toEqual(['g1R✓', 'g1✓'])
    expect(summary).toMatchObject({ stalePeople: 0, onSpotPeople: 0 })
  })
})
