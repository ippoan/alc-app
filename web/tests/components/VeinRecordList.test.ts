import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import VeinRecordList from '~/components/VeinRecordList.vue'

// 指静脈の登録を人ごとに見るタブ (Refs ippoan/alc-app#745)。乗務員・端末はすべて合成値
const api = vi.hoisted(() => ({
  getApprovedVeinTemplates: vi.fn(),
  getEmployees: vi.fn(),
  getVeinModuleTemplates: vi.fn(),
  getVeinBaseTrimCandidates: vi.fn(),
  getVeinTrimCandidates: vi.fn(),
  listVeinFleet: vi.fn(),
  listVeinDeviceExclusions: vi.fn(),
  createVeinBaseTrim: vi.fn(),
  revertVeinBaseTrim: vi.fn(),
  createVeinRecordTrim: vi.fn(),
  revertVeinRecordTrim: vi.fn(),
  createVeinDeviceExclusion: vi.fn(),
  getVeinServedDevices: vi.fn(),
}))
vi.mock('~/utils/api', async importOriginal => ({ ...(await importOriginal<typeof import('~/utils/api')>()), ...api }))

const IDS = ['p1', 'p2', 'p3', 'p4']
const REG: Record<string, string | null> = { p1: 'dev-1', p2: 'dev-1', p3: 'alarm:0123456789abcdef', p4: null }
const sc = (scores: number[], verified: boolean, rule: string | null = null) => ({ scores, pass: false, coarse: 10, verified, rule })
const t = (index: number, self: ReturnType<typeof sc>) => ({ index, self, partner: null, suggested: false })
const OK = (i: number) => t(i, sc([70, 70, 80], true, i % 2 ? 'B' : 'A'))
const BAD = (i: number) => t(i, sc([40, 30, 50], false))
const NONE = (i: number) => t(i, sc([0, 0, 0], false))
const base = (templates: unknown[], removed: number[] | null = null) => ({
  employee_id: 'x',
  record_kind: 'base',
  templates,
  partner_source: null,
  base_trim: removed ? { removed_indexes: removed, trimmed_at: '2026-12-02T00:00:00Z', trimmed_by_user_id: null } : null,
})
// 基の記録は 6 本 (抜けるのは最大 2 本・残り 4 本以上)
const BY: Record<string, ReturnType<typeof base>> = {
  p1: base([OK(0), OK(1), OK(2), OK(3), OK(4), OK(5)]),
  p2: base([OK(0), BAD(1), OK(2), OK(3), OK(4), OK(5)]),
  p3: base([BAD(0), BAD(1), NONE(2), OK(3), OK(4), OK(5)]),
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

beforeEach(() => {
  api.getApprovedVeinTemplates.mockReset().mockResolvedValue(IDS.map(id => ({ employee_id: id, updated_at: 'x' })))
  api.getEmployees.mockReset().mockResolvedValue(IDS.map(id => ({ id, name: `名前 ${id}` })))
  api.getVeinModuleTemplates.mockReset().mockResolvedValue({ templates: IDS.map(id => ({ employee_id: id, record: '', updated_at: 'x', registered_device_id: REG[id] })) })
  api.getVeinBaseTrimCandidates.mockReset().mockImplementation(async (id: string) => BY[id] ?? null)
  api.getVeinTrimCandidates.mockReset()
  api.listVeinFleet.mockReset().mockResolvedValue({ devices: FLEET })
  api.listVeinDeviceExclusions.mockReset().mockResolvedValue([{ employee_id: 'p2', device_id: 'dev-2' }])
  api.createVeinBaseTrim.mockReset().mockResolvedValue({})
  api.revertVeinBaseTrim.mockReset().mockResolvedValue(undefined)
  api.createVeinRecordTrim.mockReset().mockResolvedValue({})
  api.revertVeinRecordTrim.mockReset().mockResolvedValue(undefined)
  api.createVeinDeviceExclusion.mockReset().mockResolvedValue({})
  api.getVeinServedDevices.mockReset().mockResolvedValue({ employee_id: 'x', base: {}, devices: [] })
})

describe('VeinRecordList', () => {
  it('★ 判定は基の記録 (人ごとに 1 回、端末は選ばない) で取る。端末ごとの候補は取らない。登録した端末は一時除外のために表に出す', async () => {
    const w = await mountList()
    expect(api.getVeinModuleTemplates).toHaveBeenCalledWith('admin')
    expect(api.getVeinBaseTrimCandidates.mock.calls).toEqual([['p1'], ['p2'], ['p3'], ['p4']])
    expect(api.getVeinTrimCandidates).not.toHaveBeenCalled()
    const rows = w.findAll('[data-testid="vrl-row"]')
    expect(rows.map(r => r.find('[data-testid="vrl-registered"]').text())).toEqual(['事務所', '事務所', '二階', '不明'])
    expect(rows.map(r => r.find('[data-testid="vrl-status"]').text())).toEqual(['問題なし', '枚を外す候補 1 枚', '登録し直し', '判定なし'])
    expect(rows.map(r => r.find('[data-testid="vrl-mismatch"]').text())).toEqual(['0', '1', '3', '0'])
    expect(rows[1]!.findAll('[data-testid="vrl-book"]').map(b => b.text().replace(/\s+/g, ''))).toEqual(['1○A', '2×', '3○A', '4○B', '5○A', '6○B'])
    expect(rows[0]!.find('[data-testid="vrl-trimmed"]').exists()).toBe(false)
    expect(rows[1]!.find('[data-testid="vrl-excluded"]').text()).toBe('倉庫')
  })

  it('★ 自動選択: 1〜2 枚は選び、0 枚・3 枚以上 (登録し直し)・記録なしは選ばない。上に登録し直しの一覧とコピーの文面', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    const w = await mountList()
    const rows = w.findAll('[data-testid="vrl-row"]')
    expect(rows.map(r => (r.find('[data-testid="vrl-check"]').element as HTMLInputElement).checked)).toEqual([false, true, false, false])
    expect(w.findAll('[data-testid="vrl-reenroll-row"]').map(r => r.text())).toEqual(['名前 p3 ・ 合わない枚 3/6 ・ 二階'])
    await w.find('[data-testid="vrl-reenroll-copy"]').trigger('click')
    await flushPromises()
    expect(writeText).toHaveBeenCalledWith('登録し直しが要る人\n名前 p3 (二階) 合わない枚 3/6')
    vi.unstubAllGlobals()
  })

  it('★ まとめて外す: 確認 (人数・枚数、全端末に効く) の後、人ごとに基の記録から 1 回ずつ外す (端末ごとの口は使わない)。失敗は行に出して続け、読み直す。409 は読み直しの案内', async () => {
    api.createVeinBaseTrim.mockImplementation(async (id: string) => { if (id === 'p3') throw new Error('API エラー (409): base_changed'); return {} })
    const w = await mountList()
    const rows = () => w.findAll('[data-testid="vrl-row"]')
    // p3 (登録し直し) も手で 1 本選ぶ (本 4 と 6。順不同で選んでも昇順で送る)
    await rows()[2]!.findAll('[data-testid="vrl-book-check"]')[5]!.setValue(true)
    await rows()[2]!.findAll('[data-testid="vrl-book-check"]')[3]!.setValue(true)
    await w.find('[data-testid="vrl-bulk"]').trigger('click')
    expect(w.find('[data-testid="vrl-confirm"]').text()).toContain('2 人・合計 3 枚を、基の記録から抜きます (全端末に効きます)')
    expect(api.createVeinBaseTrim).not.toHaveBeenCalled()
    api.getVeinBaseTrimCandidates.mockClear()
    await w.find('[data-testid="vrl-confirm-ok"]').trigger('click')
    await flushPromises()
    expect(api.createVeinBaseTrim.mock.calls).toEqual([['p2', [1]], ['p3', [3, 5]]])
    expect(api.createVeinRecordTrim).not.toHaveBeenCalled()
    expect(api.getVeinBaseTrimCandidates).toHaveBeenCalledTimes(4)
    expect(rows()[2]!.find('[data-testid="vrl-error"]').text()).toBe('外せませんでした: 基の記録が変わっています。読み込み直してからやり直してください')
    expect(w.find('[data-testid="vrl-message"]').text()).toBe('1 人の基の記録から枚を外しました。1 人は失敗しました')
  })

  it('「やめる」で外さない。枚は 2 枚までしか選べない', async () => {
    const w = await mountList()
    await w.find('[data-testid="vrl-bulk"]').trigger('click')
    await w.find('[data-testid="vrl-confirm-cancel"]').trigger('click')
    expect(w.find('[data-testid="vrl-confirm"]').exists()).toBe(false)
    expect(api.createVeinBaseTrim).not.toHaveBeenCalled()
    const books = () => w.findAll('[data-testid="vrl-row"]')[2]!.findAll<HTMLInputElement>('[data-testid="vrl-book-check"]')
    await books()[0]!.setValue(true)
    await books()[1]!.setValue(true)
    expect(books().map(c => c.element.disabled)).toEqual([false, false, true, true, true, true])
    await w.findAll('[data-testid="vrl-row"]')[2]!.find('[data-testid="vrl-reselect"]').trigger('click')
    expect(books().map(c => c.element.checked)).toEqual([true, false, true, false, false, false])
  })

  it('★ 元の枚が 4 枚以下の人は画面で抜けない (チェックも枚も無効・状態に理由・まとめて外すの対象外)', async () => {
    api.getVeinBaseTrimCandidates.mockImplementation(async (id: string) => (id === 'p2' ? base([OK(0), BAD(1), OK(2), OK(3)]) : null))
    const w = await mountList()
    const row = w.findAll('[data-testid="vrl-row"]')[1]!
    expect(row.find('[data-testid="vrl-status"]').text()).toContain('元の枚が 4 枚のため画面では外せません')
    expect(row.find<HTMLInputElement>('[data-testid="vrl-check"]').element.disabled).toBe(true)
    expect(row.findAll<HTMLInputElement>('[data-testid="vrl-book-check"]').every(c => c.element.disabled)).toBe(true)
    expect(w.find<HTMLButtonElement>('[data-testid="vrl-bulk"]').element.disabled).toBe(true)
  })

  describe('登録した端末以外から一時除外', () => {
    const exRow = async (w: Awaited<ReturnType<typeof mountList>>) => w.findAll('[data-testid="vrl-row"]')[0]!

    it('★ 確認 (人・端末の一覧) の後、登録した端末以外の全台 (端末数 - 1。alarm: と alarm- の違いは同じ端末) に 1 回ずつ。除外済みは飛ばす', async () => {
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

    it('失敗した端末は行に出して続ける。「やめる」では何もしない。一覧が読めなければ理由。端末不明の人は押せない', async () => {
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
      expect(w.findAll('[data-testid="vrl-row"]')[3]!.find<HTMLButtonElement>('[data-testid="vrl-exclude"]').element.disabled).toBe(true)
    })
  })

  it('★ 外した後 (基の記録): 元の全枚を出し、外し済みはチェックなしの灰色のラベルだけ (番号と判定は元のまま)。残りの枚で判定し、「元に戻す」は base-trim/revert で読み直す', async () => {
    api.getVeinBaseTrimCandidates.mockImplementation(async (id: string) => (id === 'p2' ? base(BY.p2!.templates, [1]) : BY[id] ?? null))
    const w = await mountList()
    const row = w.findAll('[data-testid="vrl-row"]')[1]!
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
    expect(row.find('[data-testid="vrl-revert-confirm"]').text()).toContain('名前 p2 さんの記録を外す前の 6 枚に戻します。全部の端末に次の同期で配られます')
    expect(api.revertVeinBaseTrim).not.toHaveBeenCalled()
    await row.find('[data-testid="vrl-revert-ok"]').trigger('click')
    await flushPromises()
    expect(api.revertVeinBaseTrim.mock.calls).toEqual([['p2']])
    expect(api.getVeinBaseTrimCandidates).toHaveBeenCalledTimes(4)
  })

  it('★ 追加で外す: 外し済みを含めた合計で上限 (2 枚) を見て、送るのは「外し済み + 新しく選んだ枚」。戻せなければ理由を出す', async () => {
    api.getVeinBaseTrimCandidates.mockImplementation(async (id: string) => (id === 'p2' ? base(BY.p2!.templates, [1]) : null))
    const w = await mountList()
    const row = () => w.findAll('[data-testid="vrl-row"]')[1]!
    const books = () => row().findAll<HTMLInputElement>('[data-testid="vrl-book-check"]')
    // 抜き済みの本 2 以外の 5 本。あと 1 本抜ける
    expect(books().map(c => c.element.disabled)).toEqual([false, false, false, false, false])
    await books()[3]!.setValue(true)
    expect(books().map(c => c.element.disabled)).toEqual([true, true, true, false, true])
    await w.find('[data-testid="vrl-bulk"]').trigger('click')
    await w.find('[data-testid="vrl-confirm-ok"]').trigger('click')
    await flushPromises()
    expect(api.createVeinBaseTrim.mock.calls).toEqual([['p2', [1, 4]]])

    api.revertVeinBaseTrim.mockRejectedValue(new Error('API エラー (404): base_trim_not_found'))
    await row().find('[data-testid="vrl-revert"]').trigger('click')
    await row().find('[data-testid="vrl-revert-ok"]').trigger('click')
    await flushPromises()
    expect(row().find('[data-testid="vrl-error"]').text()).toBe('元に戻せませんでした: 外している記録がありません')
  })

  it('★ 既に 2 枚外している人は、残りの枚のチェックが押せず、理由「既に 2 枚外しています」を行に出す (チェックは出さず「元に戻す」は出る)', async () => {
    api.getVeinBaseTrimCandidates.mockImplementation(async (id: string) => (id === 'p2' ? base(BY.p2!.templates, [1, 3]) : null))
    const w = await mountList()
    const row = w.findAll('[data-testid="vrl-row"]')[1]!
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
    const rows = w.findAll('[data-testid="vrl-row"]')
    expect(rows[2]!.find('[data-testid="vrl-registered"]').text()).toBe('二階の端末')
    // 名前の無い端末は短い表記に倒れる
    expect(rows[0]!.find('[data-testid="vrl-registered"]').text()).toBe('dev-1')
  })

  it('承認済みが 0 人なら空の案内と「ありません」。読み込み失敗は理由を出す', async () => {
    api.getApprovedVeinTemplates.mockResolvedValue([])
    const w = await mountList()
    expect(w.find('[data-testid="vrl-empty"]').exists()).toBe(true)
    expect(w.find('[data-testid="vrl-reenroll-none"]').text()).toBe('ありません')
    api.getApprovedVeinTemplates.mockRejectedValue(new Error('API エラー (500)'))
    expect((await mountList()).find('[data-testid="vrl-load-error"]').text()).toContain('一覧を読み込めませんでした')
  })

  // 「端末」の欄 (Refs ippoan/alc-app#745): 開いたときに 1 人分を取り、端末ごとに配っている記録・書き直し・注意を出す
  const sync = (state: 'synced' | 'stale' | 'none', writtenAt: string | null = null) => ({ state, slot: null, record_hash: null, record_updated_at: null, written_at: writtenAt, reported_at: null })
  const served = (id: string, o: Record<string, unknown> = {}) => ({
    device_id: id, record_kind: 'base', record_count: 4, updated_at: 'x', record_hash: 'h', removed_indexes: [], base_trim: null, sync: sync('none'), ...o,
  })
  const trim16 = { removed_indexes: [0, 5] }

  const ALL_IDS = ['dev-1', 'dev-2', 'alarm-0123456789abcdef', 'dev-4']

  it('★ 端末の欄: 配信は読み込み時に全員分を (端末の一覧を渡して) 取り、開いても取り直さない。端末名・配っている記録 (枚・外し済み)・書き直し (済み / 未 / 報告なし)・注意を出す', async () => {
    api.getVeinServedDevices.mockImplementation(async (id: string) => ({
      employee_id: id,
      base: {},
      devices: id !== 'p1' ? [] : [
        served('dev-1', { removed_indexes: [0, 5], base_trim: { ...trim16, effective: true }, sync: sync('synced', '2026-12-11T03:25:00Z') }),
        served('dev-2', { record_kind: 'other', source_device_id: 'dev-1', record_count: 6, sync: sync('stale', '2026-12-10T01:00:00Z'), base_trim: { ...trim16, effective: false, overridden_by: 'device_record' } }),
        served('dev-4', { record_kind: 'excluded', record_count: null, record_hash: null }),
        served('alarm:0123456789abcdef', { record_kind: 'trimmed', record_count: 3, removed_indexes: [0], base_trim: { ...trim16, effective: false, overridden_by: 'device_trim' }, sync: sync('stale') }),
        served('dev-9'),
      ],
    }))
    const w = await mountList()
    expect(api.getVeinServedDevices.mock.calls).toEqual(IDS.map(id => [id, ALL_IDS]))
    expect(w.find('[data-testid="vrl-devices-row"]').exists()).toBe(false)
    const first = w.findAll('[data-testid="vrl-row"]')[0]!
    await first.find('[data-testid="vrl-devices-toggle"]').trigger('click')
    await flushPromises()
    expect(api.getVeinServedDevices).toHaveBeenCalledTimes(4)
    const dev = w.findAll('[data-testid="vrl-device"]')
    expect(dev.map(d => d.find('[data-testid="vrl-device-name"]').text())).toEqual(['事務所', '倉庫', '駐車場', '二階', 'dev-9'])
    expect(dev.map(d => d.find('[data-testid="vrl-device-record"]').text())).toEqual([
      '4 枚・外し済み 1,6枚目 (基の記録)',
      '6 枚 (事務所から引き継ぎ)',
      '配らない (一時除外中)',
      '3 枚・外し済み 1枚目 (端末ごとに外した記録)',
      '4 枚 (基の記録)',
    ])
    expect(dev.map(d => d.find('[data-testid="vrl-device-sync"]').text())).toEqual([
      expect.stringMatching(/^済み 12\/11 12:25$/),
      expect.stringMatching(/^未 \(古い版。最後に書いたのは 12\/10 10:00\)$/),
      '報告なし',
      '未 (古い版)',
      '報告なし',
    ])
    // 基の外しが効いていない端末だけに注意
    expect(dev.map(d => d.find('[data-testid="vrl-device-warning"]').exists())).toEqual([false, true, false, true, false])
    expect(dev[1]!.find('[data-testid="vrl-device-warning"]').text()).toBe('注意: 基から外した 1,6枚目 がこの端末に効いていません (端末ごとの記録が優先されています)')
    expect(dev[3]!.find('[data-testid="vrl-device-warning"]').text()).toContain('端末ごとの印が優先されています')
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
      return id === 'p3' ? null : { employee_id: id, base: {}, devices: [] }
    })
    const w = await mountList()
    const toggle = (i: number) => w.findAll('[data-testid="vrl-row"]')[i]!.find('[data-testid="vrl-devices-toggle"]')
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
    const toggle = w.findAll('[data-testid="vrl-row"]')[0]!.find('[data-testid="vrl-devices-toggle"]')
    await toggle.trigger('click')
    let done: (v: unknown) => void = () => {}
    api.getVeinServedDevices.mockReturnValue(new Promise((r) => { done = r }))
    await w.find('[data-testid="vrl-devices-reload"]').trigger('click')
    expect(w.find('[data-testid="vrl-devices-loading"]').exists()).toBe(true)
    expect(w.find('[data-testid="vrl-devices-reload"]').exists()).toBe(false)
    await toggle.trigger('click')
    await toggle.trigger('click')
    expect(api.getVeinServedDevices).toHaveBeenCalledTimes(5)
    done({ employee_id: 'p1', base: {}, devices: [] })
    await flushPromises()
    expect(w.find('[data-testid="vrl-devices-loading"]').exists()).toBe(false)
  })

  it('★ 人 × 端末の表: 全員分・全端末を 1 度に取って表に出す (⚠ の人が上、まとめ、版が古い端末の「?」は区別)', async () => {
    api.listVeinFleet.mockResolvedValue({ devices: [
      { device_id: 'dev-1', label: '事務所', entries: [], reported_at_ms: Date.now(), app_version: 'v0.0.710' },
      { device_id: 'dev-2', label: '倉庫', entries: [], reported_at_ms: 0, app_version: 'v0.0.700' },
    ] })
    api.getVeinServedDevices.mockImplementation(async (id: string) => ({
      employee_id: id,
      base: {},
      devices: [
        served('dev-1', { record_kind: 'own', sync: sync(id === 'p3' ? 'stale' : 'synced', '2026-12-11T03:25:00Z') }),
        served('dev-2', { record_kind: 'base' }),
      ],
    }))
    const w = await mountList()
    expect(w.find('[data-testid="vdm-summary"]').text()).toBe('⚠ 1 人 / 報告なし 0 マス / 版が古い端末 1 台')
    expect(w.findAll('[data-testid="vdm-name"]').map(n => n.text())).toEqual(['名前 p3', '名前 p1', '名前 p2', '名前 p4'])
    const first = w.findAll('[data-testid="vdm-row"]')[0]!.findAll('[data-testid="vdm-cell"]')
    expect(first.map(c => c.text())).toEqual(['自⚠', '基?'])
    expect(first[1]!.attributes('title')).toContain('版が古い')
  })

  // 登録した端末の記録で判定する (Refs ippoan/alc-app#745)。端末の記録があればそれ、無ければ基の記録
  describe('判定する記録', () => {
    const devServed = (kind: string, removed: number[] = []) => ({ ...served('dev-1', { record_kind: kind, updated_at: '2026-12-11T07:57:00Z', removed_indexes: removed }) })
    const mockServed = (by: Record<string, Record<string, unknown>[]>) => api.getVeinServedDevices.mockImplementation(async (id: string) => ({ employee_id: id, base: {}, devices: by[id] ?? [] }))
    const rowsOf = (w: Awaited<ReturnType<typeof mountList>>) => w.findAll('[data-testid="vrl-row"]')

    it('★ 端末の記録がある行はその記録で判定し印が出る。無い行 (基・端末の報告なし・登録端末不明) は基の記録', async () => {
      mockServed({
        p1: [served('dev-1', { record_kind: 'base' })],
        p2: [devServed('own')],
        p3: [served('alarm-0123456789abcdef', { record_kind: 'other', source_device_id: 'dev-1', updated_at: '2026-12-11T01:00:00Z' })],
        p4: [devServed('own')],
      })
      api.getVeinTrimCandidates.mockImplementation(async (id: string) => ({ employee_id: id, device_id: 'x', record_kind: 'own', templates: id === 'p2' ? [OK(0), OK(1), OK(2), OK(3), OK(4), OK(5)] : [OK(0), BAD(1), OK(2), OK(3), OK(4), OK(5)], partner_source: null, active_trim: null }))
      const w = await mountList()
      expect(api.getVeinTrimCandidates.mock.calls).toEqual([['p2', 'dev-1'], ['p3', 'alarm:0123456789abcdef']])
      const rows = rowsOf(w)
      expect(rows.map(r => r.find('[data-testid="vrl-source"]').text())).toEqual(['基の記録', '端末の記録 (12/11 16:57)', '端末の記録 (12/11 10:00)', '基の記録'])
      // p2 は基の記録だと「候補 1 枚」だが、端末の記録は 6 枚とも合っている。p3 は基だと登録し直しだが端末の記録は 1 枚だけ合わない
      expect(rows.map(r => r.find('[data-testid="vrl-status"]').text())).toEqual(['問題なし', '問題なし', '合わない枚 1 枚', '判定なし'])
      expect(rows[1]!.findAll('[data-testid="vrl-book"]').map(b => b.text().replace(/\s+/g, ''))).toEqual(['1○A', '2○B', '3○A', '4○B', '5○A', '6○B'])
      expect(w.find('[data-testid="vrl-reenroll-none"]').exists()).toBe(true)
    })

    it('★ 登録し直しの一覧は判定している記録で決まる (端末で登録し直した人は消え、端末の記録が合わない人は載る)', async () => {
      mockServed({ p2: [devServed('own')], p3: [served('alarm-0123456789abcdef', { record_kind: 'own' })] })
      api.getVeinTrimCandidates.mockImplementation(async (id: string) => ({ employee_id: id, device_id: 'x', record_kind: 'own', templates: id === 'p2' ? [BAD(0), BAD(1), BAD(2), OK(3), OK(4), OK(5)] : [OK(0), OK(1), OK(2), OK(3), OK(4), OK(5)], partner_source: null, active_trim: null }))
      const w = await mountList()
      // p3 は基の記録なら登録し直しだが、端末の記録は合っているので載らない。p2 は基の記録は 1 枚だけ合わないが、端末の記録は 3 枚合わない
      expect(w.findAll('[data-testid="vrl-reenroll-row"]').map(r => r.text())).toEqual(['名前 p2 ・ 合わない枚 3/6 ・ 事務所'])
      expect(rowsOf(w)[1]!.find('[data-testid="vrl-status"]').text()).toBe('登録し直し')
    })

    const cand = (templates: unknown[], active: unknown = null) => ({ employee_id: 'x', device_id: 'x', record_kind: 'own', templates, partner_source: null, active_trim: active })
    const activeTrim = { id: 'tr-1', removed_indexes: [1], created_at: '2026-12-11T08:00:00Z' }

    it('★ 端末の記録の行でも枚を選べる (自動選択・合わない枚を選ぶ・枚のチェック)。基の行は基の記録のまま。端末の記録を外す旨の文を添える', async () => {
      mockServed({ p2: [devServed('own')] })
      api.getVeinTrimCandidates.mockResolvedValue(cand([OK(0), BAD(1), OK(2), OK(3), OK(4), OK(5)]))
      const w = await mountList()
      const rows = rowsOf(w)
      expect(rows[1]!.find<HTMLInputElement>('[data-testid="vrl-check"]').element.checked).toBe(true)
      expect(rows[1]!.find<HTMLInputElement>('[data-testid="vrl-check"]').element.disabled).toBe(false)
      expect(rows[1]!.findAll<HTMLInputElement>('[data-testid="vrl-book-check"]').map(c => c.element.checked)).toEqual([false, true, false, false, false, false])
      expect(rows[1]!.find('[data-testid="vrl-device-note"]').text()).toContain('外すのは端末の記録です')
      expect(rows[0]!.find('[data-testid="vrl-device-note"]').exists()).toBe(false)
      await rows[1]!.findAll<HTMLInputElement>('[data-testid="vrl-book-check"]')[1]!.setValue(false)
      await rows[1]!.find('[data-testid="vrl-reselect"]').trigger('click')
      expect(rows[1]!.findAll<HTMLInputElement>('[data-testid="vrl-book-check"]').map(c => c.element.checked)).toEqual([false, true, false, false, false, false])
    })

    it('★ 端末の記録の行は、端末の印として外す (createVeinRecordTrim、登録した端末)。基の行は基の記録から。まとめて確認と結果を分けて出す', async () => {
      mockServed({ p2: [devServed('own')] })
      api.getVeinTrimCandidates.mockResolvedValue(cand([OK(0), BAD(1), OK(2), OK(3), OK(4), OK(5)]))
      const w = await mountList()
      // p3 (基の記録の行) も 1 本選ぶ
      await rowsOf(w)[2]!.findAll('[data-testid="vrl-book-check"]')[3]!.setValue(true)
      await w.find('[data-testid="vrl-bulk"]').trigger('click')
      expect(w.find('[data-testid="vrl-confirm"]').text()).toContain('2 人・合計 2 枚を抜きます。うち 1 人は端末の記録から (その端末と引き継いでいる端末に効きます)、1 人は基の記録から (全端末に効きます)')
      await w.find('[data-testid="vrl-confirm-ok"]').trigger('click')
      await flushPromises()
      expect(api.createVeinRecordTrim.mock.calls).toEqual([['p2', 'dev-1', [1]]])
      expect(api.createVeinBaseTrim.mock.calls).toEqual([['p3', [3]]])
      expect(w.find('[data-testid="vrl-message"]').text()).toBe('1 人の基の記録から枚を外しました。1 人の端末の記録から枚を外しました')
    })

    it('端末の記録の行だけを外すとき。サーバーの断り (4 枚未満など) はその行に理由を出し、続ける', async () => {
      mockServed({ p1: [devServed('own')], p2: [devServed('own')] })
      api.getVeinTrimCandidates.mockImplementation(async () => cand([OK(0), BAD(1), OK(2), OK(3), OK(4), OK(5)]))
      api.createVeinRecordTrim.mockImplementation(async (id: string) => { if (id === 'p1') throw new Error('API エラー (422): too_few_remaining'); return {} })
      const w = await mountList()
      await rowsOf(w)[0]!.findAll('[data-testid="vrl-book-check"]')[1]!.setValue(true)
      await w.find('[data-testid="vrl-bulk"]').trigger('click')
      await w.find('[data-testid="vrl-confirm-ok"]').trigger('click')
      await flushPromises()
      expect(api.createVeinRecordTrim).toHaveBeenCalledTimes(2)
      expect(api.createVeinBaseTrim).not.toHaveBeenCalled()
      expect(rowsOf(w)[0]!.find('[data-testid="vrl-error"]').text()).toBe('外せませんでした: 残す枚は 4 枚以上にしてください')
      expect(w.find('[data-testid="vrl-message"]').text()).toBe('1 人の端末の記録から枚を外しました。1 人は失敗しました')
    })

    it('★ 端末の印を外している行: 外した枚と時刻を出し (印を付ける前の全枚で判定)、追加は「外し済み + 新しい枚」を送る。「外す前に戻す」はその印だけ戻す', async () => {
      mockServed({ p2: [devServed('trimmed', [1])] })
      api.getVeinTrimCandidates.mockResolvedValue(cand([OK(0), BAD(1), BAD(2), OK(3), OK(4), OK(5)], activeTrim))
      const w = await mountList()
      const row = () => rowsOf(w)[1]!
      expect(row().find('[data-testid="vrl-source"]').text()).toBe('端末の記録 (12/11 16:57)')
      // 外してある 2 枚目は除いて判定する (× は 3 枚目の 1 枚だけ)
      expect(row().find('[data-testid="vrl-mismatch"]').text()).toBe('1')
      expect(row().find('[data-testid="vrl-status"]').text()).toBe('1 枚外し済み')
      expect(row().find('[data-testid="vrl-book-removed"]').text()).toBe('2× 外し済み')
      expect(row().find('[data-testid="vrl-trimmed"]').text()).toBe('2枚目')
      expect(row().find('[data-testid="vrl-trimmed-at"]').text()).toBe('12/11 17:00 に外しました')
      // あと 1 枚まで外せる (最大 2 枚・外し済みを含む)
      await row().findAll<HTMLInputElement>('[data-testid="vrl-book-check"]')[1]!.setValue(true)
      await w.find('[data-testid="vrl-bulk"]').trigger('click')
      await w.find('[data-testid="vrl-confirm-ok"]').trigger('click')
      await flushPromises()
      expect(api.createVeinRecordTrim.mock.calls).toEqual([['p2', 'dev-1', [1, 2]]])
      // 戻す: 端末の印だけ (基の記録は戻さない)
      await row().find('[data-testid="vrl-revert"]').trigger('click')
      expect(row().find('[data-testid="vrl-revert-confirm"]').text()).toContain('端末の記録を外す前の 6 枚に戻します')
      await row().find('[data-testid="vrl-revert-ok"]').trigger('click')
      await flushPromises()
      expect(api.revertVeinRecordTrim.mock.calls).toEqual([['tr-1']])
      expect(api.revertVeinBaseTrim).not.toHaveBeenCalled()
    })

    it('引き継ぎ元の端末の印で外してある行 (source_trimmed): 外した枚を出し、戻すボタンは出さない (戻すのは引き継ぎ元の端末の行)', async () => {
      mockServed({ p2: [served('dev-1', { record_kind: 'other', source_device_id: 'dev-2', source_trimmed: true, updated_at: '2026-12-11T07:57:00Z', removed_indexes: [1] })] })
      api.getVeinTrimCandidates.mockResolvedValue(cand([OK(0), BAD(1), OK(2), OK(3), OK(4), OK(5)]))
      const w = await mountList()
      const row = rowsOf(w)[1]!
      expect(row.find('[data-testid="vrl-trimmed"]').text()).toBe('2枚目')
      expect(row.find('[data-testid="vrl-trimmed-source"]').text()).toContain('引き継ぎ元の端末の印で外してあります')
      expect(row.find('[data-testid="vrl-revert"]').exists()).toBe(false)
      expect(row.find('[data-testid="vrl-mismatch"]').text()).toBe('0')
    })

    it('端末の記録が 4 枚以下の行は外せない (基の記録の行と同じ下限)', async () => {
      mockServed({ p2: [devServed('own')] })
      api.getVeinTrimCandidates.mockResolvedValue(cand([OK(0), BAD(1), OK(2), OK(3)]))
      const w = await mountList()
      const row = rowsOf(w)[1]!
      expect(row.find('[data-testid="vrl-status"]').text()).toBe('合わない枚 1 枚')
      expect(row.find<HTMLInputElement>('[data-testid="vrl-check"]').element.disabled).toBe(true)
      expect(row.findAll<HTMLInputElement>('[data-testid="vrl-book-check"]').every(c => c.element.disabled)).toBe(true)
    })

    it('端末の印を戻せなかったときは理由を出す', async () => {
      mockServed({ p2: [devServed('trimmed', [1])] })
      api.getVeinTrimCandidates.mockResolvedValue(cand([OK(0), BAD(1), OK(2), OK(3), OK(4), OK(5)], activeTrim))
      api.revertVeinRecordTrim.mockRejectedValue(new Error('API エラー (404): base_trim_not_found'))
      const w = await mountList()
      const row = rowsOf(w)[1]!
      await row.find('[data-testid="vrl-revert"]').trigger('click')
      await row.find('[data-testid="vrl-revert-ok"]').trigger('click')
      await flushPromises()
      expect(row.find('[data-testid="vrl-error"]').text()).toBe('元に戻せませんでした: 外している記録がありません')
    })

    it('端末の記録が読めなかったときは基の記録の判定のまま理由を出す。記録が無い (null) ときは基の記録のまま', async () => {
      mockServed({ p1: [devServed('own')], p2: [devServed('own')] })
      api.getVeinTrimCandidates.mockImplementation(async (id: string) => {
        if (id === 'p1') throw new Error('API エラー (500)')
        return null
      })
      const w = await mountList()
      const rows = rowsOf(w)
      expect(rows[0]!.find('[data-testid="vrl-error"]').text()).toBe('端末の記録を読み込めませんでした (基の記録で判定しています): API エラー (500)')
      expect(rows.map(r => r.find('[data-testid="vrl-source"]').text())).toEqual(['基の記録', '基の記録', '基の記録', '基の記録'])
      expect(rows[1]!.find('[data-testid="vrl-status"]').text()).toBe('枚を外す候補 1 枚')
    })
  })
})
