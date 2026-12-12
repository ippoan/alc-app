import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import VeinRecordList from '~/components/VeinRecordList.vue'

// 指静脈の登録を人ごとに見るタブ (Refs ippoan/alc-app#745)。記録は世代で持つ。乗務員・端末はすべて合成値
const api = vi.hoisted(() => ({
  getApprovedVeinTemplates: vi.fn(),
  getPendingVeinTemplates: vi.fn(),
  getEmployees: vi.fn(),
  getVeinBaseTrimCandidates: vi.fn(),
  getVeinGenerations: vi.fn(),
  getVeinGenerationNotes: vi.fn(),
  listVeinFleet: vi.fn(),
  listVeinDeviceExclusions: vi.fn(),
  createVeinGenerationTrim: vi.fn(),
  revertVeinGenerationTrim: vi.fn(),
  approveVeinGeneration: vi.fn(),
  revokeVeinGeneration: vi.fn(),
  rollbackVeinGeneration: vi.fn(),
  addVeinGenerationNote: vi.fn(),
  retractVeinGenerationNote: vi.fn(),
  createVeinDeviceExclusion: vi.fn(),
  getVeinServedDevices: vi.fn(),
}))
vi.mock('~/utils/api', async importOriginal => ({ ...(await importOriginal<typeof import('~/utils/api')>()), ...api }))

// p4 は旧形式 (chara) の登録だけで世代が無い (一覧に出さない)
const IDS = ['p1', 'p2', 'p3', 'p4']
const sc = (scores: number[], verified: boolean, rule: string | null = null) => ({ scores, pass: false, coarse: 10, verified, rule })
const t = (index: number, self: ReturnType<typeof sc>) => ({ index, self, partner: null, suggested: false })
const OK = (i: number) => t(i, sc([70, 70, 80], true, i % 2 ? 'B' : 'A'))
const BAD = (i: number) => t(i, sc([40, 30, 50], false))
const NONE = (i: number) => t(i, sc([0, 0, 0], false))
/** 今配っている世代の判定。`removed` を渡すと印が効いている */
const base = (id: string, templates: unknown[], removed: number[] | null = null, generation = 2) => ({
  employee_id: id,
  generation,
  generation_id: `gen-${id}-${generation}`,
  record_kind: 'generation',
  templates,
  partner_source: null,
  base_trim: removed ? { removed_indexes: removed, trimmed_at: '2026-12-02T00:00:00Z', trimmed_by_user_id: null } : null,
})
// 記録は 6 本 (抜けるのは最大 2 本・残り 4 本以上)
const BY: Record<string, ReturnType<typeof base>> = {
  p1: base('p1', [OK(0), OK(1), OK(2), OK(3), OK(4), OK(5)], null, 3),
  p2: base('p2', [OK(0), BAD(1), OK(2), OK(3), OK(4), OK(5)]),
  p3: base('p3', [BAD(0), BAD(1), NONE(2), OK(3), OK(4), OK(5)], null, 1),
}
const gen = (id: string, n: number, o: Record<string, unknown> = {}) => ({
  id: `gen-${id}-${n}`,
  generation: n,
  status: 'approved',
  origin: 'register',
  approval_kind: 'auto',
  registered_device_id: 'dev-1',
  created_at: '2026-12-10T01:00:00Z',
  approved_at: '2026-12-10T01:05:00Z',
  revoked_at: null,
  revoke_reason: null,
  content_version: 'v',
  entry_count: 6,
  served_count: 6,
  record_hash: 'h',
  trim: null,
  serving: false,
  note_count: 0,
  ...o,
})
const GENS: Record<string, ReturnType<typeof gen>[]> = {
  // p1: g3 を配っている。g2・g1 は履歴
  p1: [gen('p1', 3, { serving: true }), gen('p1', 2), gen('p1', 1, { approval_kind: 'migrated' })],
  p2: [gen('p2', 2, { serving: true })],
  // p3: g1 を配っていて、dev-2 で登録した g2 が承認待ち
  p3: [gen('p3', 2, { status: 'pending', approval_kind: null, approved_at: null, registered_device_id: 'dev-2', created_at: '2026-12-11T01:00:00Z' }), gen('p3', 1, { serving: true, registered_device_id: 'alarm:0123456789abcdef' })],
}
const FLEET = [
  { device_id: 'dev-1', label: '事務所', entries: [], reported_at_ms: 0 },
  { device_id: 'dev-2', label: '倉庫', entries: [], reported_at_ms: 0 },
  { device_id: 'alarm-0123456789abcdef', label: '二階', entries: [], reported_at_ms: 0 },
  { device_id: 'dev-4', label: '駐車場', entries: [], reported_at_ms: 0 },
]

async function mountList() {
  const w = await mountSuspended(VeinRecordList)
  await flushPromises()
  return w
}

const rowsOf = (w: Awaited<ReturnType<typeof mountList>>) => w.findAll('[data-testid="vrl-row"]')

beforeEach(() => {
  api.getApprovedVeinTemplates.mockReset().mockResolvedValue(IDS.map(id => ({ employee_id: id, updated_at: 'x' })))
  api.getPendingVeinTemplates.mockReset().mockResolvedValue([])
  api.getEmployees.mockReset().mockResolvedValue(IDS.map(id => ({ id, name: `名前 ${id}` })))
  api.getVeinBaseTrimCandidates.mockReset().mockImplementation(async (id: string) => BY[id] ?? null)
  api.getVeinGenerations.mockReset().mockImplementation(async (id: string) => GENS[id] ?? [])
  api.getVeinGenerationNotes.mockReset().mockResolvedValue([])
  api.listVeinFleet.mockReset().mockResolvedValue({ devices: FLEET })
  api.listVeinDeviceExclusions.mockReset().mockResolvedValue([{ employee_id: 'p2', device_id: 'dev-2' }])
  api.createVeinGenerationTrim.mockReset().mockResolvedValue(undefined)
  api.revertVeinGenerationTrim.mockReset().mockResolvedValue(undefined)
  api.approveVeinGeneration.mockReset().mockResolvedValue(undefined)
  api.revokeVeinGeneration.mockReset().mockResolvedValue(undefined)
  api.rollbackVeinGeneration.mockReset().mockResolvedValue({ revoked_generation: 3, serving_generation: 2 })
  api.addVeinGenerationNote.mockReset().mockResolvedValue({})
  api.retractVeinGenerationNote.mockReset().mockResolvedValue(undefined)
  api.createVeinDeviceExclusion.mockReset().mockResolvedValue({})
  api.getVeinServedDevices.mockReset().mockResolvedValue({ employee_id: 'x', base: null, pending: [], devices: [] })
})

describe('VeinRecordList', () => {
  it('★ 判定は今配っている世代で人ごとに 1 回取る (端末は選ばない)。今の世代と登録した端末 (一時除外のため) を表に出す。世代が無い人 (旧形式だけ) は出さない', async () => {
    const w = await mountList()
    expect(api.getVeinGenerations.mock.calls).toEqual([['p1'], ['p2'], ['p3'], ['p4']])
    expect(api.getVeinBaseTrimCandidates.mock.calls).toEqual([['p1'], ['p2'], ['p3'], ['p4']])
    const rows = rowsOf(w)
    expect(rows).toHaveLength(3)
    expect(rows.map(r => r.find('[data-testid="vrl-serving"]').text())).toEqual(['g3', 'g2', 'g1'])
    expect(rows.map(r => r.find('[data-testid="vrl-registered"]').text())).toEqual(['事務所', '事務所', '二階'])
    expect(rows[0]!.find('[data-testid="vrl-serving-approval"]').text()).toBe('自動承認 12/10 10:05')
    expect(rows.map(r => r.find('[data-testid="vrl-source"]').text())).toEqual(['g3 の記録', 'g2 の記録', 'g1 の記録'])
    expect(rows.map(r => r.find('[data-testid="vrl-status"]').text())).toEqual(['問題なし', '枚を外す候補 1 枚', '登録し直し'])
    expect(rows.map(r => r.find('[data-testid="vrl-mismatch"]').text())).toEqual(['0', '1', '3'])
    expect(rows[1]!.findAll('[data-testid="vrl-book"]').map(b => b.text().replace(/\s+/g, ''))).toEqual(['1○A', '2×', '3○A', '4○B', '5○A', '6○B'])
    expect(rows[0]!.find('[data-testid="vrl-trimmed"]').exists()).toBe(false)
    expect(rows[1]!.find('[data-testid="vrl-excluded"]').text()).toBe('倉庫')
    // 外すと世代に印が付きその世代を配る端末に効く、の案内
    expect(rows[1]!.find('[data-testid="vrl-trim-note"]').text()).toBe('外すと g2 の記録 に印が付き、その世代を配る端末に効きます')
    // 承認待ちの世代は専用の欄に (p3 の g2。登録した端末つき)
    expect(rows.map(r => r.findAll('[data-testid="vrl-pending-gen"]').map(p => p.text()))).toEqual([[], [], ['g2 (倉庫)']])
  })

  it('★ 承認待ちの世代だけの人 (初めての登録) も出す。承認済みの世代が無いので判定は無く、今の世代は「承認済みの世代なし」', async () => {
    api.getApprovedVeinTemplates.mockResolvedValue([])
    api.getPendingVeinTemplates.mockResolvedValue([{ employee_id: 'p5', updated_at: 'x' }, { employee_id: 'p5', updated_at: 'y' }])
    api.getEmployees.mockResolvedValue([])
    api.getVeinGenerations.mockResolvedValue([gen('p5', 1, { status: 'pending', approval_kind: null, approved_at: null })])
    api.getVeinBaseTrimCandidates.mockResolvedValue(null)
    const w = await mountList()
    expect(api.getVeinGenerations.mock.calls).toEqual([['p5']])
    const rows = rowsOf(w)
    expect(rows).toHaveLength(1)
    expect(rows[0]!.find('[data-testid="vrl-serving-none"]').text()).toBe('承認済みの世代なし')
    expect(rows[0]!.find('[data-testid="vrl-source"]').text()).toBe('記録')
    expect(rows[0]!.find('[data-testid="vrl-status"]').text()).toBe('判定なし')
    expect(rows[0]!.find('[data-testid="vrl-registered"]').exists()).toBe(false)
    expect(rows[0]!.find('[data-testid="vrl-name"]').exists()).toBe(false)
    expect(rows[0]!.text()).toContain('(名前不明)')
    // 承認待ちの欄の先頭に出る
    expect(w.find('[data-testid="vrl-pending-note"]').text()).toBe('今は承認済みの世代なし → 承認すると、この世代を配る端末が g1 になります')
  })

  it('★ 自動選択: 1〜2 枚は選び、0 枚・3 枚以上 (登録し直し) は選ばない。上に登録し直しの一覧とコピーの文面', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    const w = await mountList()
    const rows = rowsOf(w)
    expect(rows.map(r => (r.find('[data-testid="vrl-check"]').element as HTMLInputElement).checked)).toEqual([false, true, false])
    expect(w.findAll('[data-testid="vrl-reenroll-row"]').map(r => r.text())).toEqual(['名前 p3 ・ 合わない枚 3/6 ・ 二階'])
    await w.find('[data-testid="vrl-reenroll-copy"]').trigger('click')
    await flushPromises()
    expect(writeText).toHaveBeenCalledWith('登録し直しが要る人\n名前 p3 (二階) 合わない枚 3/6')
    expect(w.find('[data-testid="vrl-reenroll-copied"]').text()).toBe('コピーしました')
    writeText.mockRejectedValue(new Error('denied'))
    await w.find('[data-testid="vrl-reenroll-copy"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="vrl-reenroll-copied"]').text()).toBe('コピーできませんでした')
    vi.unstubAllGlobals()
  })

  it('★ まとめて外す: 確認 (人数・枚数、その世代を配る端末に効く) の後、人ごとに判定した世代へ印を 1 回ずつ付ける。失敗は行に出して続け、読み直す。409 は読み直しの案内', async () => {
    api.createVeinGenerationTrim.mockImplementation(async (id: string) => { if (id === 'gen-p3-1') throw new Error('API エラー (409): base_changed'); return undefined })
    const w = await mountList()
    // p3 (登録し直し) も手で 1 本選ぶ (本 4 と 6。順不同で選んでも昇順で送る)
    await rowsOf(w)[2]!.findAll('[data-testid="vrl-book-check"]')[5]!.setValue(true)
    await rowsOf(w)[2]!.findAll('[data-testid="vrl-book-check"]')[3]!.setValue(true)
    await w.find('[data-testid="vrl-bulk"]').trigger('click')
    expect(w.find('[data-testid="vrl-confirm"]').text()).toContain('2 人・合計 3 枚を、今配っている世代から抜きます (その世代を配る端末に効きます)')
    expect(api.createVeinGenerationTrim).not.toHaveBeenCalled()
    api.getVeinBaseTrimCandidates.mockClear()
    await w.find('[data-testid="vrl-confirm-ok"]').trigger('click')
    await flushPromises()
    expect(api.createVeinGenerationTrim.mock.calls).toEqual([['gen-p2-2', [1]], ['gen-p3-1', [3, 5]]])
    expect(api.getVeinBaseTrimCandidates).toHaveBeenCalledTimes(4)
    expect(rowsOf(w)[2]!.find('[data-testid="vrl-error"]').text()).toBe('外せませんでした: 基の記録が変わっています。読み込み直してからやり直してください')
    expect(w.find('[data-testid="vrl-message"]').text()).toBe('1 人の記録から枚を外しました。1 人は失敗しました')
  })

  it('「やめる」で外さない。枚は 2 枚までしか選べない', async () => {
    const w = await mountList()
    await w.find('[data-testid="vrl-bulk"]').trigger('click')
    await w.find('[data-testid="vrl-confirm-cancel"]').trigger('click')
    expect(w.find('[data-testid="vrl-confirm"]').exists()).toBe(false)
    expect(api.createVeinGenerationTrim).not.toHaveBeenCalled()
    const books = () => rowsOf(w)[2]!.findAll<HTMLInputElement>('[data-testid="vrl-book-check"]')
    await books()[0]!.setValue(true)
    await books()[1]!.setValue(true)
    expect(books().map(c => c.element.disabled)).toEqual([false, false, true, true, true, true])
    await rowsOf(w)[2]!.find('[data-testid="vrl-reselect"]').trigger('click')
    expect(books().map(c => c.element.checked)).toEqual([true, false, true, false, false, false])
  })

  it('★ 元の枚が 4 枚以下の人・判定した世代が分からない人 (世代を知らない古いサーバー) は画面で抜けない (チェックも枚も無効・まとめて外すの対象外)', async () => {
    api.getVeinBaseTrimCandidates.mockImplementation(async (id: string) => (id === 'p2' ? base('p2', [OK(0), BAD(1), OK(2), OK(3)]) : id === 'p1' ? { ...BY.p1!, generation_id: undefined, generation: undefined } : null))
    const w = await mountList()
    const row = rowsOf(w)[1]!
    expect(row.find('[data-testid="vrl-status"]').text()).toContain('元の枚が 4 枚のため画面では外せません')
    expect(row.find<HTMLInputElement>('[data-testid="vrl-check"]').element.disabled).toBe(true)
    expect(row.findAll<HTMLInputElement>('[data-testid="vrl-book-check"]').every(c => c.element.disabled)).toBe(true)
    expect(row.find('[data-testid="vrl-trim-note"]').exists()).toBe(false)
    const old = rowsOf(w)[0]!
    expect(old.find('[data-testid="vrl-source"]').text()).toBe('記録')
    expect(old.find<HTMLInputElement>('[data-testid="vrl-check"]').element.disabled).toBe(true)
    expect(w.find<HTMLButtonElement>('[data-testid="vrl-bulk"]').element.disabled).toBe(true)
  })

  describe('登録した端末以外から一時除外', () => {
    const exRow = async (w: Awaited<ReturnType<typeof mountList>>) => rowsOf(w)[0]!

    it('★ 確認 (人・端末の一覧) の後、今の世代を登録した端末以外の全台 (端末数 - 1。alarm: と alarm- の違いは同じ端末) に 1 回ずつ。除外済みは飛ばす', async () => {
      api.listVeinDeviceExclusions.mockResolvedValue([{ employee_id: 'p1', device_id: 'dev-4' }, { employee_id: 'p9', device_id: 'dev-2' }])
      const w = await mountList()
      const row = await exRow(w)
      await row.find('[data-testid="vrl-exclude"]').trigger('click')
      expect(row.find('[data-testid="vrl-exclude-confirm"]').text()).toContain('名前 p1 を 事務所 以外の 3 台から一時除外します')
      expect(row.findAll('[data-testid="vrl-exclude-devices"] li').map(l => l.text())).toEqual(['倉庫', '二階', '駐車場'])
      expect(api.createVeinDeviceExclusion).not.toHaveBeenCalled()
      await row.find('[data-testid="vrl-exclude-ok"]').trigger('click')
      await flushPromises()
      expect(api.createVeinDeviceExclusion.mock.calls).toEqual([['p1', 'dev-2'], ['p1', 'alarm-0123456789abcdef']])
      expect(row.find('[data-testid="vrl-exclude-message"]').text()).toContain('2 台から除外しました (1 台は除外済み)')
      expect(new URL(row.find('[data-testid="vrl-exclude-revert"]').attributes('href')!, 'https://x').pathname).toBe('/admin/vein-exclusions')
    })

    it('失敗した端末は行に出して続ける。「やめる」では何もしない。一覧が読めなければ理由。承認済みの世代が無い人 (登録した端末が分からない) は押せない', async () => {
      api.createVeinDeviceExclusion.mockImplementation(async (_id: string, dev: string) => { if (dev === 'dev-2') throw new Error('API エラー (500)'); return {} })
      const w = await mountList()
      const row = await exRow(w)
      await row.find('[data-testid="vrl-exclude"]').trigger('click')
      await row.find('[data-testid="vrl-exclude-cancel"]').trigger('click')
      expect(api.createVeinDeviceExclusion).not.toHaveBeenCalled()
      await row.find('[data-testid="vrl-exclude"]').trigger('click')
      await row.find('[data-testid="vrl-exclude-ok"]').trigger('click')
      await flushPromises()
      expect(api.createVeinDeviceExclusion).toHaveBeenCalledTimes(3)
      expect(row.find('[data-testid="vrl-exclude-error"]').text()).toBe('倉庫: API エラー (500)')
      expect(row.find('[data-testid="vrl-exclude-message"]').text()).toContain('2 台から除外しました')
      api.listVeinDeviceExclusions.mockRejectedValue(new Error('API エラー (503)'))
      await row.find('[data-testid="vrl-exclude"]').trigger('click')
      await row.find('[data-testid="vrl-exclude-ok"]').trigger('click')
      await flushPromises()
      expect(row.findAll('[data-testid="vrl-exclude-error"]').map(e => e.text()).join('')).toContain('除外の一覧を読み込めませんでした')
    })

    it('承認済みの世代が無い人 (登録した端末が分からない) は一時除外を押せない', async () => {
      api.getApprovedVeinTemplates.mockResolvedValue([])
      api.getPendingVeinTemplates.mockResolvedValue([{ employee_id: 'p5', updated_at: 'x' }])
      api.getVeinGenerations.mockResolvedValue([gen('p5', 1, { status: 'pending', approval_kind: null, approved_at: null })])
      api.getVeinBaseTrimCandidates.mockResolvedValue(null)
      const w = await mountList()
      expect(rowsOf(w)[0]!.find<HTMLButtonElement>('[data-testid="vrl-exclude"]').element.disabled).toBe(true)
    })
  })

  it('★ 外した後: 元の全枚を出し、外し済みはチェックなしの灰色のラベルだけ (番号と判定は元のまま)。残りの枚で判定し、「元に戻す」は世代の印を戻して読み直す', async () => {
    api.getVeinBaseTrimCandidates.mockImplementation(async (id: string) => (id === 'p2' ? base('p2', BY.p2!.templates, [1]) : BY[id] ?? null))
    const w = await mountList()
    const row = rowsOf(w)[1]!
    expect(row.find('[data-testid="vrl-status"]').text()).toBe('1 枚外し済み')
    expect(row.find('[data-testid="vrl-book-removed"]').text()).toBe('2× 外し済み')
    expect(row.findAll('[data-testid="vrl-book"]').map(b => b.text().replace(/\s+/g, ''))).toEqual(['1○A', '3○A', '4○B', '5○A', '6○B'])
    expect(row.find('[data-testid="vrl-mismatch"]').text()).toBe('0')
    expect(row.find('[data-testid="vrl-trimmed"]').text()).toBe('2枚目')
    // 外した時刻は日本時間 (2026-12-02T00:00:00Z → 12/2 09:00)
    expect(row.find('[data-testid="vrl-trimmed-at"]').text()).toBe('12/2 09:00 に外しました')
    expect(row.findAll<HTMLInputElement>('[data-testid="vrl-book-check"]').map(c => c.element.checked)).toEqual([false, false, false, false, false])
    // 行のチェックは触るまで入らない (まとめて抜くの対象外)
    expect(row.find<HTMLInputElement>('[data-testid="vrl-check"]').element.checked).toBe(false)
    expect(w.find<HTMLButtonElement>('[data-testid="vrl-bulk"]').element.disabled).toBe(true)
    api.getVeinBaseTrimCandidates.mockClear()
    expect(row.find('[data-testid="vrl-revert"]').text()).toBe('外す前の 6 枚に戻す')
    await row.find('[data-testid="vrl-revert"]').trigger('click')
    expect(row.find('[data-testid="vrl-revert-confirm"]').text()).toContain('名前 p2 さんの g2 の記録 を外す前の 6 枚に戻します。全部の端末に次の同期で配られます')
    expect(api.revertVeinGenerationTrim).not.toHaveBeenCalled()
    await row.find('[data-testid="vrl-revert-ok"]').trigger('click')
    await flushPromises()
    expect(api.revertVeinGenerationTrim.mock.calls).toEqual([['gen-p2-2']])
    expect(api.getVeinBaseTrimCandidates).toHaveBeenCalledTimes(4)
  })

  it('★ 追加で外す: 外し済みを含めた合計で上限 (2 枚) を見て、送るのは「外し済み + 新しく選んだ枚」。戻せなければ理由を出す', async () => {
    api.getVeinBaseTrimCandidates.mockImplementation(async (id: string) => (id === 'p2' ? base('p2', BY.p2!.templates, [1]) : null))
    const w = await mountList()
    const row = () => rowsOf(w)[0]!
    const books = () => row().findAll<HTMLInputElement>('[data-testid="vrl-book-check"]')
    // p1・p3 は判定が無い (null) ので行は p1 p2 p3 の順で、p2 は 2 行目
    expect(rowsOf(w)).toHaveLength(3)
    const p2 = () => rowsOf(w)[1]!
    const p2books = () => p2().findAll<HTMLInputElement>('[data-testid="vrl-book-check"]')
    expect(books()).toHaveLength(0)
    // 抜き済みの本 2 以外の 5 本。あと 1 本抜ける
    expect(p2books().map(c => c.element.disabled)).toEqual([false, false, false, false, false])
    await p2books()[3]!.setValue(true)
    expect(p2books().map(c => c.element.disabled)).toEqual([true, true, true, false, true])
    await w.find('[data-testid="vrl-bulk"]').trigger('click')
    await w.find('[data-testid="vrl-confirm-ok"]').trigger('click')
    await flushPromises()
    expect(api.createVeinGenerationTrim.mock.calls).toEqual([['gen-p2-2', [1, 4]]])

    api.revertVeinGenerationTrim.mockRejectedValue(new Error('API エラー (404): trim_not_found'))
    await p2().find('[data-testid="vrl-revert"]').trigger('click')
    await p2().find('[data-testid="vrl-revert-ok"]').trigger('click')
    await flushPromises()
    expect(p2().find('[data-testid="vrl-error"]').text()).toBe('元に戻せませんでした: 外している記録がありません')
  })

  it('★ 既に 2 枚外している人は、残りの枚のチェックが押せず、理由「既に 2 枚外しています」を行に出す (チェックは出さず「元に戻す」は出る)', async () => {
    api.getVeinBaseTrimCandidates.mockImplementation(async (id: string) => (id === 'p2' ? base('p2', BY.p2!.templates, [1, 3]) : null))
    const w = await mountList()
    const row = rowsOf(w)[1]!
    expect(row.findAll('[data-testid="vrl-book-removed"]')).toHaveLength(2)
    const books = row.findAll<HTMLInputElement>('[data-testid="vrl-book-check"]')
    expect(books).toHaveLength(4)
    expect(books.every(c => c.element.disabled && !c.element.checked)).toBe(true)
    expect(row.find('[data-testid="vrl-limit"]').text()).toBe('既に 2 枚外しています')
    expect(row.find('[data-testid="vrl-revert"]').exists()).toBe(true)
  })

  it('★ 登録した端末の名前は端末の一覧の名前。一覧に無い端末は ID の頭でなく鍵のラベル (alarm: と alarm- の違いは同じ端末)', async () => {
    api.listVeinFleet.mockResolvedValue({ devices: [{ device_id: 'alarm-0123456789abcdef', label: '二階の端末', entries: [], reported_at_ms: 0 }, { device_id: 'dev-1', label: null, entries: [], reported_at_ms: 0 }] })
    const w = await mountList()
    const rows = rowsOf(w)
    expect(rows[2]!.find('[data-testid="vrl-registered"]').text()).toBe('二階の端末')
    // 名前の無い端末は短い表記に倒れる
    expect(rows[0]!.find('[data-testid="vrl-registered"]').text()).toBe('dev-1')
  })

  it('指静脈の登録が 0 人なら空の案内と「ありません」。一覧の読み込み失敗は理由を出す。1 人だけ読み込めなければその行に理由 (世代の一覧が取れない)', async () => {
    api.getApprovedVeinTemplates.mockResolvedValue([])
    const w = await mountList()
    expect(w.find('[data-testid="vrl-empty"]').exists()).toBe(true)
    expect(w.find('[data-testid="vrl-reenroll-none"]').text()).toBe('ありません')
    expect(w.find('[data-testid="vrl-pending-none"]').text()).toBe('ありません')
    api.getApprovedVeinTemplates.mockRejectedValue(new Error('API エラー (500)'))
    expect((await mountList()).find('[data-testid="vrl-load-error"]').text()).toContain('一覧を読み込めませんでした')
    api.getApprovedVeinTemplates.mockResolvedValue([{ employee_id: 'p1', updated_at: 'x' }])
    api.getVeinGenerations.mockRejectedValue(new Error('API エラー (500)'))
    const failed = await mountList()
    expect(rowsOf(failed)[0]!.find('[data-testid="vrl-error"]').text()).toBe('読み込めませんでした: API エラー (500)')
  })

  it('承認待ちの一覧・乗務員名・端末の一覧・除外の一覧が取れなくても、人ごとの行は出す (名前不明・端末は空)', async () => {
    api.getPendingVeinTemplates.mockRejectedValue(new Error('403'))
    api.getEmployees.mockRejectedValue(new Error('500'))
    api.listVeinFleet.mockRejectedValue(new Error('500'))
    api.listVeinDeviceExclusions.mockRejectedValue(new Error('500'))
    const w = await mountList()
    expect(rowsOf(w)).toHaveLength(3)
    expect(rowsOf(w)[0]!.text()).toContain('(名前不明)')
    expect(rowsOf(w)[1]!.find('[data-testid="vrl-excluded"]').text()).toBe('')
    expect(w.find('[data-testid="vdm-root"]').exists()).toBe(false)
  })

  // 「端末」の欄 (Refs ippoan/alc-app#745): 読み込み時に 1 人分を取り、端末ごとに配っている世代・書き直しを出す
  const sync = (state: 'synced' | 'stale' | 'none', writtenAt: string | null = null) => ({ state, slot: null, record_hash: null, record_updated_at: null, written_at: writtenAt, reported_at: null })
  const served = (id: string, o: Record<string, unknown> = {}) => ({
    device_id: id, record_kind: 'base', generation: 3, generation_state: 'approved', record_count: 4, updated_at: 'x', record_hash: 'h', removed_indexes: [], sync: sync('none'), ...o,
  })

  const ALL_IDS = ['dev-1', 'dev-2', 'alarm-0123456789abcdef', 'dev-4']

  it('★ 端末の欄: 配信は読み込み時に全員分を (端末の一覧を渡して) 取り、開いても取り直さない。端末名・配っている世代 (枚・外し済み)・書き直し (済み / 未 / 報告なし)・この端末だけ承認待ちの注意を出す', async () => {
    api.getVeinServedDevices.mockImplementation(async (id: string) => ({
      employee_id: id,
      base: null,
      pending: [],
      devices: id !== 'p1' ? [] : [
        served('dev-1', { removed_indexes: [0, 5], record_kind: 'trimmed', sync: sync('synced', '2026-12-11T03:25:00Z') }),
        served('dev-2', { record_count: 6, generation: 4, generation_state: 'pending_own', record_kind: 'own', sync: sync('stale', '2026-12-10T01:00:00Z') }),
        served('dev-4', { record_kind: 'excluded', record_count: null, record_hash: null, generation: null, generation_state: null }),
        served('alarm:0123456789abcdef', { generation: 2, record_count: 3, sync: sync('stale') }),
        served('dev-9', { record_kind: 'none', generation: null, generation_state: null, record_count: null }),
      ],
    }))
    const w = await mountList()
    expect(api.getVeinServedDevices.mock.calls).toEqual(IDS.map(id => [id, ALL_IDS]))
    expect(w.find('[data-testid="vrl-devices-row"]').exists()).toBe(false)
    const first = rowsOf(w)[0]!
    await first.find('[data-testid="vrl-devices-toggle"]').trigger('click')
    await flushPromises()
    expect(api.getVeinServedDevices).toHaveBeenCalledTimes(4)
    const dev = w.findAll('[data-testid="vrl-device"]')
    expect(dev.map(d => d.find('[data-testid="vrl-device-name"]').text())).toEqual(['事務所', '倉庫', '駐車場', '二階', 'dev-9'])
    expect(dev.map(d => d.find('[data-testid="vrl-device-record"]').text())).toEqual([
      'g3 承認済み・4 枚・外し済み 1,6枚目',
      'g4 この端末だけ承認待ち・6 枚',
      '配らない (一時除外中)',
      'g2 承認済み・3 枚',
      '配る世代がありません',
    ])
    expect(dev.map(d => d.find('[data-testid="vrl-device-sync"]').text())).toEqual([
      expect.stringMatching(/^済み 12\/11 12:25$/),
      expect.stringMatching(/^未 \(古い版。最後に書いたのは 12\/10 10:00\)$/),
      '報告なし',
      '未 (古い版)',
      '報告なし',
    ])
    // この端末だけ承認待ちの世代を使っている端末にだけ注意
    expect(dev.map(d => d.find('[data-testid="vrl-device-warning"]').exists())).toEqual([false, true, false, false, false])
    expect(dev[1]!.find('[data-testid="vrl-device-warning"]').text()).toContain('承認すると全端末が切り替わります')
    // 読み直す / 閉じる
    await w.find('[data-testid="vrl-devices-reload"]').trigger('click')
    await flushPromises()
    expect(api.getVeinServedDevices).toHaveBeenCalledTimes(5)
    await first.find('[data-testid="vrl-devices-toggle"]').trigger('click')
    expect(w.find('[data-testid="vrl-devices-row"]').exists()).toBe(false)
    expect(api.getVeinServedDevices).toHaveBeenCalledTimes(5)
  })

  it('端末の欄: 端末が無いとき・取れなかったとき (開くと取り直す)・記録が無い (null) ときの表示', async () => {
    api.getVeinServedDevices.mockImplementation(async (id: string) => {
      if (id === 'p2') throw new Error('API エラー (500)')
      return id === 'p3' ? null : { employee_id: id, base: null, pending: [], devices: [] }
    })
    const w = await mountList()
    const toggle = (i: number) => rowsOf(w)[i]!.find('[data-testid="vrl-devices-toggle"]')
    await toggle(0).trigger('click')
    expect(w.find('[data-testid="vrl-devices-none"]').text()).toBe('端末がありません')
    await toggle(1).trigger('click')
    expect(w.find('[data-testid="vrl-devices-error"]').text()).toBe('端末ごとの配信を読み込めませんでした: API エラー (500)')
    expect(api.getVeinServedDevices).toHaveBeenCalledTimes(5)
    await toggle(2).trigger('click')
    expect(w.findAll('[data-testid="vrl-devices-none"]').length).toBe(2)
    expect(api.getVeinServedDevices).toHaveBeenCalledTimes(5)
  })

  it('端末の欄: 読み直し中は「読み込み中」を出し、読み直しは出さない。読み込み中に開閉しても二重に取らない', async () => {
    const w = await mountList()
    const toggle = rowsOf(w)[0]!.find('[data-testid="vrl-devices-toggle"]')
    await toggle.trigger('click')
    let done: (v: unknown) => void = () => {}
    api.getVeinServedDevices.mockReturnValue(new Promise((r) => { done = r }))
    await w.find('[data-testid="vrl-devices-reload"]').trigger('click')
    expect(w.find('[data-testid="vrl-devices-loading"]').exists()).toBe(true)
    expect(w.find('[data-testid="vrl-devices-reload"]').exists()).toBe(false)
    await toggle.trigger('click')
    await toggle.trigger('click')
    expect(api.getVeinServedDevices).toHaveBeenCalledTimes(5)
    done({ employee_id: 'p1', base: null, pending: [], devices: [] })
    await flushPromises()
    expect(w.find('[data-testid="vrl-devices-loading"]').exists()).toBe(false)
  })

  it('★ 人 × 端末の表: 全員分・全端末を 1 度に取って表に出す (今の世代・世代番号のマス・⚠ の人が上、まとめ、版が古い端末の「?」は区別、承認待ちを持つ数)', async () => {
    api.listVeinFleet.mockResolvedValue({ devices: [
      { device_id: 'dev-1', label: '事務所', entries: [], reported_at_ms: Date.now(), app_version: 'v0.0.710' },
      { device_id: 'dev-2', label: '倉庫', entries: [], reported_at_ms: 0, app_version: 'v0.0.700' },
    ] })
    api.getVeinServedDevices.mockImplementation(async (id: string) => ({
      employee_id: id,
      base: null,
      pending: [],
      devices: [
        served('dev-1', { generation: id === 'p3' ? 2 : 3, generation_state: id === 'p3' ? 'pending_own' : 'approved', sync: sync(id === 'p3' ? 'stale' : 'synced', '2026-12-11T03:25:00Z') }),
        served('dev-2'),
      ],
    }))
    const w = await mountList()
    expect(w.find('[data-testid="vdm-summary"]').text()).toBe('⚠ 古い版のまま 1 人 / N 配っている世代と違う 0 人 / 報告なし 0 マス / 版が古い端末 1 台')
    expect(w.findAll('[data-testid="vdm-name"]').map(n => n.text())).toEqual(['名前 p3', '名前 p1', '名前 p2'])
    expect(w.findAll('[data-testid="vdm-serving"]').map(n => n.text())).toEqual(['g1', 'g3', 'g2'])
    const first = w.findAll('[data-testid="vdm-row"]')[0]!.findAll('[data-testid="vdm-cell"]')
    expect(first.map(c => c.text())).toEqual(['g2*⚠', 'g3?'])
    expect(first[1]!.attributes('title')).toContain('版が古い')
    expect(w.findAll('[data-testid="vdm-head-pending"]').map(n => n.text())).toEqual(['承認待ち 1 人'])
  })

  it('★ 端末が報告した hash が、その端末で登録した古い世代の record_hash と同じなら「g1N」(⚠ にしない)。端末の欄も同じ表記', async () => {
    api.listVeinFleet.mockResolvedValue({ devices: [{ device_id: 'dev-1', label: '事務所', entries: [], reported_at_ms: Date.now(), app_version: 'v0.0.710' }] })
    api.getVeinGenerations.mockImplementation(async (id: string) => (id === 'p1'
      ? [gen('p1', 3, { serving: true, record_hash: 'h3' }), gen('p1', 1, { record_hash: 'hspot', registered_device_id: 'dev-1' })]
      : GENS[id] ?? []))
    api.getVeinServedDevices.mockImplementation(async (id: string) => ({
      employee_id: id, base: null, pending: [],
      devices: [served('dev-1', { sync: { ...sync('stale'), record_hash: id === 'p1' ? 'hspot' : 'other' } })],
    }))
    const w = await mountList()
    expect(w.find('[data-testid="vdm-summary"]').text()).toBe('⚠ 古い版のまま 2 人 / N 配っている世代と違う 1 人 / 報告なし 0 マス / 版が古い端末 0 台')
    expect(w.findAll('[data-testid="vdm-name"]').map(n => n.text())).toEqual(['名前 p2', '名前 p3', '名前 p1'])
    const cells = w.findAll('[data-testid="vdm-row"]').map(r => r.find('[data-testid="vdm-cell"]').text())
    expect(cells).toEqual(['g3⚠', 'g3⚠', 'g1N'])
    await rowsOf(w)[0]!.find('[data-testid="vrl-devices-toggle"]').trigger('click')
    expect(w.find('[data-testid="vrl-device-sync"]').text()).toBe('N (g1 をこの端末でその場で撮った記録で使用中。書き換えていない)')
  })

  it('★ 端末の報告に native の印があれば、配っている世代とそろっていても「g3N ✓」。端末の欄は「N 済み …」。N の集計は食い違いだけ', async () => {
    api.listVeinFleet.mockResolvedValue({ devices: [{ device_id: 'dev-1', label: '事務所', entries: [{ module_id: 10, employee_id: 'p1', approved: true, generation: 3, native: true }], reported_at_ms: Date.now(), app_version: 'v0.0.710' }] })
    api.getVeinServedDevices.mockImplementation(async (id: string) => ({
      employee_id: id, base: null, pending: [],
      devices: [served('dev-1', { generation: 3, sync: sync('synced', '2026-12-11T03:25:00Z') })],
    }))
    const w = await mountList()
    expect(w.find('[data-testid="vdm-summary"]').text()).toBe('⚠ 古い版のまま 0 人 / N 配っている世代と違う 0 人 / 報告なし 0 マス / 版が古い端末 0 台')
    const cells = Object.fromEntries(w.findAll('[data-testid="vdm-row"]').map(r => [r.find('[data-testid="vdm-name"]').text(), r.find('[data-testid="vdm-cell"]').text()]))
    expect(cells).toMatchObject({ '名前 p1': 'g3N✓', '名前 p2': 'g3✓' })
    await rowsOf(w)[0]!.find('[data-testid="vrl-devices-toggle"]').trigger('click')
    expect(w.find('[data-testid="vrl-device-sync"]').text()).toBe('N 済み 12/11 12:25')
  })

  describe('承認待ちの世代の一覧と世代の操作', () => {
    it('★ 上に承認待ちの世代の一覧: 今の世代・承認すると何になるか・登録した端末と時刻・承認ボタン。承認すると読み直して案内を出す', async () => {
      api.getVeinGenerations.mockImplementation(async (id: string) => (id === 'p3'
        ? [gen('p3', 2, { status: 'pending', approval_kind: null, approved_at: null, registered_device_id: 'dev-2', created_at: '2026-12-11T01:00:00Z', note_count: 1 }), gen('p3', 1, { serving: true })]
        : GENS[id] ?? []))
      api.getVeinGenerationNotes.mockResolvedValue([{ id: 'n1', generation_id: 'gen-p3-2', employee_id: 'p3', generation: 2, body: '中指は写らないので薬指で登録', tags: [], author_user_id: 'u', created_at: '2026-12-11T01:10:00Z', retracted_at: null, retracted_by_user_id: null }])
      const w = await mountList()
      expect(api.getVeinGenerationNotes.mock.calls).toEqual([['gen-p3-2']])
      const items = w.findAll('[data-testid="vrl-pending-row"]')
      expect(items).toHaveLength(1)
      expect(items[0]!.text()).toContain('名前 p3 ・ g2 (倉庫、12/11 10:00 登録)')
      expect(items[0]!.find('[data-testid="vrl-pending-note"]').text()).toBe('今は g1 → 承認すると、この世代を配る端末が g2 になります')
      expect(items[0]!.find('[data-testid="vrl-pending-memo"]').text()).toBe('備考 1 件: 中指は写らないので薬指で登録')
      api.getVeinBaseTrimCandidates.mockClear()
      await items[0]!.find('[data-testid="vrl-pending-approve"]').trigger('click')
      await flushPromises()
      expect(api.approveVeinGeneration.mock.calls).toEqual([['gen-p3-2']])
      expect(api.getVeinBaseTrimCandidates).toHaveBeenCalledTimes(4)
      expect(w.find('[data-testid="vrl-message"]').text()).toBe('名前 p3 さんの g2 を承認しました。この世代を配る端末が次の同期で切り替わります')
    })

    it('最新の承認済みより古い承認待ちは「承認しても配られません」と出す。承認に失敗したら行に理由 (読み直さない)', async () => {
      api.getVeinGenerations.mockImplementation(async (id: string) => (id === 'p1'
        ? [gen('p1', 3, { serving: true }), gen('p1', 2, { status: 'pending', approval_kind: null, approved_at: null }), gen('p1', 1)]
        : GENS[id] ?? []))
      api.approveVeinGeneration.mockRejectedValue(new Error('API エラー (409): approve_conflict'))
      const w = await mountList()
      const old = w.findAll('[data-testid="vrl-pending-row"]').find(r => r.text().includes('名前 p1'))!
      expect(old.find('[data-testid="vrl-pending-note"]').text()).toBe('今は g3 → 最新の承認済みより古いので、承認しても配られません')
      expect(rowsOf(w)[0]!.find('[data-testid="vrl-pending-gen"]').text()).toBe('g2 (事務所) 配られません')
      await old.find('[data-testid="vrl-pending-approve"]').trigger('click')
      await flushPromises()
      expect(rowsOf(w)[0]!.find('[data-testid="vrl-error"]').text()).toBe('その世代はもう承認待ちでも取り消しでもありません。読み込み直してください')
      expect(w.find('[data-testid="vrl-message"]').exists()).toBe(false)
    })

    it('「世代の一覧を開く」と行の「世代」の欄で世代の一覧を開閉する (読み直しても開いたまま)', async () => {
      const w = await mountList()
      expect(w.find('[data-testid="vrl-gens-row"]').exists()).toBe(false)
      expect(rowsOf(w)[0]!.find('[data-testid="vrl-gens-toggle"]').text()).toBe('開く (3)')
      await rowsOf(w)[0]!.find('[data-testid="vrl-gens-toggle"]').trigger('click')
      expect(w.findAll('[data-testid="vrl-gens-row"]')).toHaveLength(1)
      expect(w.findAll('[data-testid="vgp-gen"]').map(g => g.find('[data-testid="vgp-badge"]').text())).toEqual(['g3 配信中', 'g2', 'g1'])
      expect(rowsOf(w)[0]!.find('[data-testid="vrl-gens-toggle"]').text()).toBe('閉じる')
      // 世代を取り消して読み直しても、開いたまま
      await w.findAll('[data-testid="vgp-revoke"]')[1]!.trigger('click')
      await w.find('[data-testid="vgp-confirm-ok"]').trigger('click')
      await flushPromises()
      expect(w.findAll('[data-testid="vrl-gens-row"]')).toHaveLength(1)
      await rowsOf(w)[0]!.find('[data-testid="vrl-gens-toggle"]').trigger('click')
      expect(w.find('[data-testid="vrl-gens-row"]').exists()).toBe(false)
      // 承認待ちの一覧の「世代の一覧を開く」
      await w.find('[data-testid="vrl-pending-open"]').trigger('click')
      expect(w.findAll('[data-testid="vrl-gens-row"]')).toHaveLength(1)
    })

    it('★ 世代の操作 (取り消す・承認し直す・1 つ前に戻す・備考を残す・取り下げる) は世代 id で送り、読み直して案内を出す。失敗は行に理由', async () => {
      api.getVeinGenerations.mockImplementation(async (id: string) => (id === 'p1'
        ? [gen('p1', 3, { serving: true, note_count: 2 }), gen('p1', 2), gen('p1', 1, { status: 'revoked', revoked_at: '2026-12-10T05:00:00Z', revoke_reason: 'rollback' })]
        : GENS[id] ?? []))
      api.getVeinGenerationNotes.mockResolvedValue([
        { id: 'n1', generation_id: 'gen-p1-3', employee_id: 'p1', generation: 3, body: '光が通りにくい指', tags: ['光'], author_user_id: 'u', created_at: '2026-12-11T01:10:00Z', retracted_at: null, retracted_by_user_id: null },
        { id: 'n2', generation_id: 'gen-p1-3', employee_id: 'p1', generation: 3, body: '書き間違い', tags: [], author_user_id: 'u', created_at: '2026-12-11T01:11:00Z', retracted_at: '2026-12-11T01:12:00Z', retracted_by_user_id: 'u' },
      ])
      const w = await mountList()
      await rowsOf(w)[0]!.find('[data-testid="vrl-gens-toggle"]').trigger('click')
      const msg = () => w.find('[data-testid="vrl-message"]').text()
      // 取り消す (最新でない世代)
      await w.findAll('[data-testid="vgp-revoke"]')[1]!.trigger('click')
      await w.find('[data-testid="vgp-confirm-ok"]').trigger('click')
      await flushPromises()
      expect(api.revokeVeinGeneration.mock.calls).toEqual([['gen-p1-2', false]])
      expect(msg()).toBe('名前 p1 さんの g2 を取り消しました')
      // 1 つ前に戻す
      await w.find('[data-testid="vgp-rollback"]').trigger('click')
      await w.find('[data-testid="vgp-rollback-ok"]').trigger('click')
      await flushPromises()
      expect(api.rollbackVeinGeneration.mock.calls).toEqual([['p1']])
      expect(msg()).toBe('名前 p1 さんを 1 つ前の世代に戻しました')
      // 承認し直す (取り消した g1 は配っている g3 より古い)
      await w.find('[data-testid="vgp-reapprove"]').trigger('click')
      await w.find('[data-testid="vgp-confirm-ok"]').trigger('click')
      await flushPromises()
      expect(api.approveVeinGeneration.mock.calls).toEqual([['gen-p1-1']])
      // 備考を残す・取り下げる
      await w.findAll('[data-testid="vgp-note-open"]')[0]!.trigger('click')
      await w.find('[data-testid="vgp-note-body"]').setValue('中指は写らない')
      await w.find('[data-testid="vgp-note-tags"]').setValue('中指, 光')
      await w.find('[data-testid="vgp-note-send"]').trigger('click')
      await flushPromises()
      expect(api.addVeinGenerationNote.mock.calls).toEqual([['gen-p1-3', '中指は写らない', ['中指', '光']]])
      expect(msg()).toBe('名前 p1 さんの g3 に備考を残しました')
      await w.find('[data-testid="vgp-notes-toggle"]').trigger('click')
      await w.find('[data-testid="vgp-note-retract"]').trigger('click')
      await flushPromises()
      expect(api.retractVeinGenerationNote.mock.calls).toEqual([['n1']])
      expect(msg()).toBe('名前 p1 さんの備考を取り下げました')
      // 失敗は行に出す
      api.revokeVeinGeneration.mockRejectedValue(new Error('API エラー (409): would_leave_no_approved_generation'))
      await w.findAll('[data-testid="vgp-revoke"]')[0]!.trigger('click')
      await w.find('[data-testid="vgp-confirm-ok"]').trigger('click')
      await flushPromises()
      expect(rowsOf(w)[0]!.find('[data-testid="vrl-error"]').text()).toBe('承認済みの最後の世代です (取り消すと全端末からこの人の指静脈が消えます)')
    })

    it('備考が取れなかった世代は件数だけを出し、一覧は出す', async () => {
      api.getVeinGenerations.mockImplementation(async (id: string) => (id === 'p2' ? [gen('p2', 2, { serving: true, note_count: 1 })] : GENS[id] ?? []))
      api.getVeinGenerationNotes.mockRejectedValue(new Error('API エラー (500)'))
      const w = await mountList()
      await rowsOf(w)[1]!.find('[data-testid="vrl-gens-toggle"]').trigger('click')
      expect(w.find('[data-testid="vgp-notes-summary"]').text()).toContain('備考 1 件')
      expect(w.find('[data-testid="vgp-notes-latest"]').exists()).toBe(false)
    })
  })
})
