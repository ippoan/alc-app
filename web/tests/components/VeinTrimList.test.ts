import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import VeinTrimList from '~/components/VeinTrimList.vue'

// 端末ごとの記録の本の確認の一覧 (Refs ippoan/alc-app#745)。乗務員はすべて合成値
const api = vi.hoisted(() => ({
  getVeinTrimCandidates: vi.fn(),
  createVeinRecordTrim: vi.fn(),
  revertVeinRecordTrim: vi.fn(),
  listVeinRecordTrims: vi.fn(),
}))
vi.mock('~/utils/api', async importOriginal => ({ ...(await importOriginal<typeof import('~/utils/api')>()), ...api }))

const DEV = 'dev-1'
const PEOPLE = ['p1', 'p2', 'p3', 'p4', 'p5'].map(id => ({ employeeId: id, name: `名前 ${id}` }))
const sc = (scores: number[], verified: boolean, rule: string | null = null, coarse = 10) => ({ scores, pass: false, coarse, verified, rule })
const t = (index: number, self: ReturnType<typeof sc>) => ({ index, self, partner: null, suggested: false })
const cand = (templates: unknown[], active_trim: unknown = null) => ({ employee_id: 'x', device_id: DEV, record_kind: 'composed', templates, partner_source: null, active_trim })

const BY: Record<string, unknown> = {
  // 合わない本が無い → 選ばない
  p1: cand([t(0, sc([70, 70, 80], true, 'A')), t(1, sc([60, 60, 78], true, 'B'))]),
  // 合わない本が 1 本
  p2: cand([t(0, sc([70, 70, 80], true, 'A')), t(1, sc([40, 30, 50], false)), t(2, sc([60, 60, 78], true, 'C'))]),
  // 合わない本が 3 本 → 登録し直し (自動選択しない)
  p3: cand([t(0, sc([40, 40, 60], false)), t(1, sc([40, 40, 50], false)), t(2, sc([0, 0, 0], false)), t(3, sc([70, 70, 80], true, 'A'))]),
  // 抜いている記録がある
  p4: cand([t(0, sc([70, 70, 80], true, 'A')), t(1, sc([70, 70, 80], true, 'B'))], { id: 'tr-1', removed_indexes: [2], created_at: '2026-12-01T00:00:00Z' }),
  // 全部合わない (2 本中 2 本) → 全部は抜けないので実行の対象外
  p5: cand([t(0, sc([10, 10, 10], false)), t(1, sc([10, 10, 20], false))]),
}

async function mountList() {
  const w = await mountSuspended(VeinTrimList, { props: { deviceId: DEV, people: PEOPLE } })
  await flushPromises()
  return w
}

beforeEach(() => {
  api.listVeinRecordTrims.mockReset().mockResolvedValue([])
  api.getVeinTrimCandidates.mockReset().mockImplementation(async (id: string) => BY[id])
  api.createVeinRecordTrim.mockReset().mockResolvedValue({})
  api.revertVeinRecordTrim.mockReset().mockResolvedValue(undefined)
})

describe('VeinTrimList', () => {
  it('★ 人ごとに partner なしで候補を取り、合わない本が無い人は未選択、ある人は悪い順に最大 2 本を自動選択', async () => {
    const w = await mountList()
    expect(api.getVeinTrimCandidates).toHaveBeenCalledTimes(5)
    expect(api.getVeinTrimCandidates).toHaveBeenCalledWith('p1', DEV, undefined)
    const rows = w.findAll('[data-testid="vtl-row"]')
    expect(rows.map(r => r.find('[data-testid="vtl-check"]').element).map(e => (e as HTMLInputElement).checked)).toEqual([false, true, false, false, true])
    expect(rows.map(r => r.find('[data-testid="vtl-mismatch"]').text())).toEqual(['0', '1', '3', '0', '2'])
    // 判定の表示 (規則名つき)
    expect(rows[1]!.findAll('[data-testid="vtl-book"]').map(b => b.text().replace(/\s+/g, ''))).toEqual(['1○A', '2×', '3○C'])
    const books = (i: number) => rows[i]!.findAll<HTMLInputElement>('[data-testid="vtl-book-check"]').map(c => c.element.checked)
    expect(books(1)).toEqual([false, true, false])
    expect(books(2)).toEqual([false, false, false, false])
    // 抜いている記録は表示と「元に戻す」
    expect(rows[3]!.find('[data-testid="vtl-active"]').text()).toBe('本 3')
  })

  it('★ 一括: 全端末へ。確認に端末ごとの本を出し、端末ごとにその端末の記録の判定で選んだ番号で抜く (番号は写さない)。失敗は端末ごとに行へ出して続け、読み直す。登録し直し・全部合わない人は飛ばす', async () => {
    // 端末 2 では p2 の合わない本は本 1 (index 0)。端末 1 は本 2 (index 1)
    const other = cand([t(0, sc([30, 30, 40], false)), t(1, sc([70, 70, 80], true, 'A')), t(2, sc([60, 60, 78], true, 'C'))])
    api.getVeinTrimCandidates.mockImplementation(async (id: string, dev: string) => (id === 'p2' && dev === 'dev-2' ? other : BY[id]))
    api.createVeinRecordTrim.mockImplementation(async (id: string, dev: string) => { if (id === 'p2' && dev === 'dev-3') throw new Error('API エラー (500)'); return {} })
    const w = await mountSuspended(VeinTrimList, { props: { deviceId: DEV, deviceLabel: '事務所', people: PEOPLE, allDevices: [{ id: DEV, label: '事務所' }, { id: 'dev-2', label: '倉庫' }, { id: 'dev-3', label: '二階' }] } })
    await flushPromises()
    await w.find('[data-testid="vtl-bulk"]').trigger('click')
    await flushPromises()
    // p2 だけ (p3 は登録し直し、p5 は全部の本なので対象外)
    expect(w.find('[data-testid="vtp-summary"]').text()).toContain('1 人・3 台の端末で抜きます')
    expect(w.findAll('[data-testid="vtp-device"]').map(d => d.text())).toEqual(['事務所: 本 2', '倉庫: 本 1', '二階: 本 2'])
    expect(api.createVeinRecordTrim).not.toHaveBeenCalled()
    api.getVeinTrimCandidates.mockClear()
    await w.find('[data-testid="vtp-ok"]').trigger('click')
    await flushPromises()
    expect(api.createVeinRecordTrim.mock.calls).toEqual([['p2', DEV, [1], undefined], ['p2', 'dev-2', [0], undefined], ['p2', 'dev-3', [1], undefined]])
    expect(api.getVeinTrimCandidates).toHaveBeenCalledTimes(5)
    expect(w.findAll('[data-testid="vtl-row"]')[1]!.find('[data-testid="vtl-error"]').text()).toContain('二階: 抜けませんでした')
    expect(w.find('[data-testid="vtl-message"]').text()).toBe('2 台の端末で抜きました。1 人は失敗した端末があります')
  })

  it('「やめる」で何も抜かない。人のチェックを外すと対象から外れ、本は 2 本までしか選べない', async () => {
    const w = await mountList()
    await w.find('[data-testid="vtl-bulk"]').trigger('click')
    await flushPromises()
    await w.find('[data-testid="vtp-cancel"]').trigger('click')
    expect(w.find('[data-testid="vtp-confirm"]').exists()).toBe(false)
    expect(api.createVeinRecordTrim).not.toHaveBeenCalled()
    const rows = w.findAll('[data-testid="vtl-row"]')
    // p3: 手で 2 本選ぶと、残りの本は無効
    const p3 = () => rows[2]!.findAll<HTMLInputElement>('[data-testid="vtl-book-check"]')
    await p3()[0]!.setValue(true)
    await p3()[1]!.setValue(true)
    expect(p3().map(c => c.element.disabled)).toEqual([false, false, true, true])
    await rows[2]!.find('[data-testid="vtl-reselect"]').trigger('click')
    expect(p3().map(c => c.element.checked)).toEqual([false, true, true, false])
    await rows[1]!.find('[data-testid="vtl-check"]').setValue(false)
    await rows[2]!.find('[data-testid="vtl-check"]').setValue(false)
    expect(w.find<HTMLButtonElement>('[data-testid="vtl-bulk"]').element.disabled).toBe(true)
  })

  it('抜いている記録は「元に戻す」で、その人の全端末の印を 1 回で戻して読み直す。1 人用の表への導線を残す。読み込み失敗は行に出す', async () => {
    api.getVeinTrimCandidates.mockImplementation(async (id: string) => { if (id === 'p5') throw new Error('API エラー (500)'); return BY[id] })
    api.listVeinRecordTrims.mockResolvedValue([{ id: 'tr-1', employee_id: 'p4', device_id: DEV }, { id: 'tr-1b', employee_id: 'p4', device_id: 'dev-2' }, { id: 'tr-x', employee_id: 'p1', device_id: DEV }])
    const w = await mountList()
    const rows = w.findAll('[data-testid="vtl-row"]')
    expect(rows[4]!.find('[data-testid="vtl-error"]').text()).toContain('読み込めませんでした')
    const href = rows[0]!.find('[data-testid="vtl-detail"]').attributes('href')!
    expect(new URL(href, 'https://x').searchParams.get('device_id')).toBe(DEV)
    api.getVeinTrimCandidates.mockClear()
    await rows[3]!.find('[data-testid="vtl-revert"]').trigger('click')
    await flushPromises()
    expect(api.revertVeinRecordTrim.mock.calls).toEqual([['tr-1'], ['tr-1b']])
    expect(api.getVeinTrimCandidates).toHaveBeenCalledTimes(5)
  })

  it('記録が無い (候補が null) 人は出さず、誰も居なければ空の案内', async () => {
    api.getVeinTrimCandidates.mockResolvedValue(null)
    const w = await mountList()
    expect(w.find('[data-testid="vtl-empty"]').exists()).toBe(true)
    expect(w.find('[data-testid="vtl-row"]').exists()).toBe(false)
  })

  it('★ 登録し直しが要る人 (合わない本が 3 本以上) を上の節に並べ、行に印を出す。コピーの文面は名前・端末名・合わない本の数。0 人なら「ありません」', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    const w = await mountSuspended(VeinTrimList, { props: { deviceId: DEV, deviceLabel: '事務所', people: PEOPLE } })
    await flushPromises()
    // p3 (3/4) と p5 (2/2 は 2 本なので対象外)
    expect(w.findAll('[data-testid="vtl-reenroll-row"]').map(r => r.text())).toEqual(['名前 p3 ・ 合わない本 3/4 ・ 事務所'])
    expect(w.findAll('[data-testid="vtl-row"]').map(r => r.find('[data-testid="vtl-reenroll-mark"]').exists())).toEqual([false, false, true, false, false])
    await w.find('[data-testid="vtl-reenroll-copy"]').trigger('click')
    await flushPromises()
    expect(writeText).toHaveBeenCalledWith('登録し直しが要る人\n名前 p3 (事務所) 合わない本 3/4')
    expect(w.find('[data-testid="vtl-reenroll-copied"]').text()).toBe('コピーしました')
    // コピーできないとき
    writeText.mockRejectedValue(new Error('denied'))
    await w.find('[data-testid="vtl-reenroll-copy"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="vtl-reenroll-copied"]').text()).toBe('コピーできませんでした')
    vi.unstubAllGlobals()

    api.getVeinTrimCandidates.mockImplementation(async (id: string) => BY[id === 'p3' ? 'p1' : id])
    const w0 = await mountSuspended(VeinTrimList, { props: { deviceId: DEV, people: PEOPLE } })
    await flushPromises()
    expect(w0.find('[data-testid="vtl-reenroll-none"]').text()).toBe('ありません')
    expect(w0.find('[data-testid="vtl-reenroll-copy"]').exists()).toBe(false)
  })
})
