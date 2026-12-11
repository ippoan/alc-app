import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import VeinRecordList from '~/components/VeinRecordList.vue'

// 指静脈の登録を人ごとに見るタブ (Refs ippoan/alc-app#745)。乗務員・端末はすべて合成値
const api = vi.hoisted(() => ({
  getApprovedVeinTemplates: vi.fn(),
  getEmployees: vi.fn(),
  getVeinModuleTemplates: vi.fn(),
  getVeinTrimCandidates: vi.fn(),
  listVeinFleet: vi.fn(),
  listVeinDeviceExclusions: vi.fn(),
  listVeinRecordTrims: vi.fn(),
  createVeinRecordTrim: vi.fn(),
  createVeinDeviceExclusion: vi.fn(),
  revertVeinRecordTrim: vi.fn(),
}))
vi.mock('~/utils/api', async importOriginal => ({ ...(await importOriginal<typeof import('~/utils/api')>()), ...api }))

const IDS = ['p1', 'p2', 'p3', 'p4']
const REG: Record<string, string | null> = { p1: 'dev-1', p2: 'dev-1', p3: 'alarm:0123456789abcdef', p4: null }
const sc = (scores: number[], verified: boolean, rule: string | null = null) => ({ scores, pass: false, coarse: 10, verified, rule })
const t = (index: number, self: ReturnType<typeof sc>) => ({ index, self, partner: null, suggested: false })
const cand = (templates: unknown[]) => ({ employee_id: 'x', device_id: 'd', record_kind: 'own', templates, partner_source: null, active_trim: null })
const BY: Record<string, unknown> = {
  p1: cand([t(0, sc([70, 70, 80], true, 'A')), t(1, sc([60, 60, 78], true, 'B'))]),
  p2: cand([t(0, sc([70, 70, 80], true, 'A')), t(1, sc([40, 30, 50], false)), t(2, sc([60, 60, 78], true, 'C'))]),
  p3: cand([t(0, sc([40, 40, 60], false)), t(1, sc([40, 40, 50], false)), t(2, sc([0, 0, 0], false)), t(3, sc([70, 70, 80], true, 'A'))]),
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
  api.getVeinTrimCandidates.mockReset().mockImplementation(async (id: string) => BY[id])
  api.listVeinFleet.mockReset().mockResolvedValue({ devices: FLEET })
  api.listVeinDeviceExclusions.mockReset().mockResolvedValue([{ employee_id: 'p2', device_id: 'dev-2' }])
  api.listVeinRecordTrims.mockReset().mockResolvedValue([{ id: 'tr', employee_id: 'p1', device_id: 'dev-9', removed_indexes: [2], created_at: 'x', created_by_user_id: null }])
  api.createVeinRecordTrim.mockReset().mockResolvedValue({})
  api.createVeinDeviceExclusion.mockReset().mockResolvedValue({})
  api.revertVeinRecordTrim.mockReset().mockResolvedValue(undefined)
})

describe('VeinRecordList', () => {
  it('★ 登録した端末をサーバーの記録から取り、その端末の記録 (pick own) で partner なしの判定を取る。登録した端末が不明な人は取らない', async () => {
    const w = await mountList()
    expect(api.getVeinModuleTemplates).toHaveBeenCalledWith('admin')
    expect(api.getVeinTrimCandidates.mock.calls).toEqual([['p1', 'dev-1', undefined, 'own'], ['p2', 'dev-1', undefined, 'own'], ['p3', 'alarm:0123456789abcdef', undefined, 'own']])
    const rows = w.findAll('[data-testid="vrl-row"]')
    expect(rows.map(r => r.find('[data-testid="vrl-registered"]').text())).toEqual(['事務所', '事務所', '二階', '不明'])
    expect(rows.map(r => r.find('[data-testid="vrl-status"]').text())).toEqual(['問題なし', '本を抜く候補 1 本', '登録し直し', '登録した端末が不明'])
    expect(rows.map(r => r.find('[data-testid="vrl-mismatch"]').text())).toEqual(['0', '1', '3', '0'])
    expect(rows[1]!.findAll('[data-testid="vrl-book"]').map(b => b.text().replace(/\s+/g, ''))).toEqual(['1○A', '2×', '3○C'])
    // 抜いている本・除外している端末
    expect(rows[0]!.find('[data-testid="vrl-trimmed"]').text()).toBe('本 3') // 別の端末の分なので p1 の判定は変わらない
    expect(rows[1]!.find('[data-testid="vrl-excluded"]').text()).toBe('倉庫')
  })

  it('★ 自動選択: 1〜2 本は選び、0 本・3 本以上 (登録し直し)・端末不明は選ばない。上に登録し直しの一覧とコピーの文面', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    const w = await mountList()
    const rows = w.findAll('[data-testid="vrl-row"]')
    expect(rows.map(r => (r.find('[data-testid="vrl-check"]').element as HTMLInputElement).checked)).toEqual([false, true, false, false])
    expect(w.findAll('[data-testid="vrl-reenroll-row"]').map(r => r.text())).toEqual(['名前 p3 ・ 合わない本 3/4 ・ 二階'])
    await w.find('[data-testid="vrl-reenroll-copy"]').trigger('click')
    await flushPromises()
    expect(writeText).toHaveBeenCalledWith('登録し直しが要る人\n名前 p3 (二階) 合わない本 3/4')
    vi.unstubAllGlobals()
  })

  it('★ まとめて抜く: 確認 (端末の数・端末ごとの本) の後、全端末へ、その端末の記録の判定で選んだ本を抜く。失敗は端末ごとに行へ出して続け、読み直す', async () => {
    api.createVeinRecordTrim.mockImplementation(async (id: string) => { if (id === 'p3') throw new Error('API エラー (500)'); return {} })
    const w = await mountList()
    const rows = () => w.findAll('[data-testid="vrl-row"]')
    // p3 (登録し直し) も手で 1 本選ぶ (登録した端末にだけその番号。ほかの端末は登録し直しなので飛ばす)
    await rows()[2]!.findAll('[data-testid="vrl-book-check"]')[2]!.setValue(true)
    await w.find('[data-testid="vrl-bulk"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="vtp-summary"]').text()).toContain('2 人・5 台の端末で抜きます')
    const lines = w.findAll('[data-testid="vtp-person"]').map(p => p.findAll('[data-testid="vtp-device"]').map(d => d.text()))
    expect(lines[0]).toEqual(['事務所: 本 2', '倉庫: 本 2', '二階: 本 2', '駐車場: 本 2'])
    expect(lines[1]).toEqual(['事務所: 飛ばす (登録し直し)', '倉庫: 飛ばす (登録し直し)', '二階: 本 3', '駐車場: 飛ばす (登録し直し)'])
    expect(api.createVeinRecordTrim).not.toHaveBeenCalled()
    await w.find('[data-testid="vtp-ok"]').trigger('click')
    await flushPromises()
    expect(api.createVeinRecordTrim.mock.calls).toEqual([
      ['p2', 'dev-1', [1], 'own'], ['p2', 'dev-2', [1], undefined], ['p2', 'alarm-0123456789abcdef', [1], undefined], ['p2', 'dev-4', [1], undefined],
      ['p3', 'alarm-0123456789abcdef', [2], 'own'],
    ])
    expect(rows()[2]!.find('[data-testid="vrl-error"]').text()).toContain('抜けませんでした')
    expect(w.find('[data-testid="vrl-message"]').text()).toBe('4 台の端末で抜きました。1 人は失敗した端末があります')
  })

  it('「やめる」で抜かない。本は 2 本までしか選べない', async () => {
    const w = await mountList()
    await w.find('[data-testid="vrl-bulk"]').trigger('click')
    await flushPromises()
    await w.find('[data-testid="vtp-cancel"]').trigger('click')
    expect(w.find('[data-testid="vtp-confirm"]').exists()).toBe(false)
    expect(api.createVeinRecordTrim).not.toHaveBeenCalled()
    const books = () => w.findAll('[data-testid="vrl-row"]')[2]!.findAll<HTMLInputElement>('[data-testid="vrl-book-check"]')
    await books()[0]!.setValue(true)
    await books()[1]!.setValue(true)
    expect(books().map(c => c.element.disabled)).toEqual([false, false, true, true])
    await w.findAll('[data-testid="vrl-row"]')[2]!.find('[data-testid="vrl-reselect"]').trigger('click')
    expect(books().map(c => c.element.checked)).toEqual([false, true, true, false])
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

  it('★ 抜いた後: 登録した端末の分の抜いた本を除いて判定し、抜き済みを灰色で出し、状態は「抜き済み (N 本)」・自動選択なし・まとめて抜くの対象外。「元に戻す」で戻して読み直す', async () => {
    api.listVeinRecordTrims.mockResolvedValue([{ id: 'tr-2', employee_id: 'p2', device_id: 'dev-1', removed_indexes: [1], created_at: 'x', created_by_user_id: null }, { id: 'tr-2b', employee_id: 'p2', device_id: 'dev-2', removed_indexes: [0], created_at: 'x', created_by_user_id: null }])
    const w = await mountList()
    const row = w.findAll('[data-testid="vrl-row"]')[1]!
    expect(row.find('[data-testid="vrl-status"]').text()).toBe('抜き済み (1 本)')
    expect(row.find('[data-testid="vrl-book-removed"]').text()).toBe('2 抜き済み')
    expect(row.findAll('[data-testid="vrl-book"]').map(b => b.text().replace(/\s+/g, ''))).toEqual(['1○A', '3○C'])
    expect(row.find('[data-testid="vrl-mismatch"]').text()).toBe('0')
    expect(row.findAll<HTMLInputElement>('[data-testid="vrl-book-check"]').every(c => !c.element.checked && c.element.disabled)).toBe(true)
    expect(w.find<HTMLButtonElement>('[data-testid="vrl-bulk"]').element.disabled).toBe(true)
    api.getVeinTrimCandidates.mockClear()
    await row.find('[data-testid="vrl-revert"]').trigger('click')
    await flushPromises()
    expect(api.revertVeinRecordTrim.mock.calls).toEqual([['tr-2'], ['tr-2b']])
    expect(api.getVeinTrimCandidates).toHaveBeenCalledTimes(3)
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
})
