// 管理者の画面「点呼の営業所」の下の、IT点呼の席の運行管理者の交代の記録。値は架空。
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import TenkoSeatManagerChanges from '~/components/TenkoSeatManagerChanges.vue'

const api = vi.hoisted(() => ({
  getTenkoOffices: vi.fn(),
  listSeatManagerChanges: vi.fn(),
}))
vi.mock('~/utils/api', async importOriginal => ({
  ...(await importOriginal<typeof import('~/utils/api')>()),
  ...api,
}))

const A = { id: 'e1', name: '運行 一郎', code: '1001' }
const B = { id: 'e2', name: '運行 二郎', code: null }
const CHANGES = [
  { id: 'c2', device_id: 'alarm:aa11', offices: [{ id: 'o1', name: '本社営業所' }, { id: 'o2', name: '第二営業所' }], employee: B, previous_employee: A, method: 'vein', dev: false, created_at: '2026-12-11T00:30:00Z' },
  { id: 'c1', device_id: 'alarm:bb22', offices: [], employee: A, previous_employee: null, method: 'code', dev: true, created_at: '2026-12-10T23:00:00Z' },
  { id: 'c0', device_id: 'alarm:cc33', offices: [], employee: A, previous_employee: null, method: 'face', dev: false, created_at: '2026-12-10T22:00:00Z' },
  { id: 'cx', device_id: 'alarm:dd44', offices: [], employee: A, previous_employee: null, method: 'password', dev: false, created_at: '2026-12-10T21:00:00Z' },
]

describe('TenkoSeatManagerChanges', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.getTenkoOffices.mockResolvedValue({ offices: [{ id: 'o1', name: '本社営業所' }], vehicles: [], carins_bases: [] })
    api.listSeatManagerChanges.mockResolvedValue({ changes: CHANGES })
  })

  it('交代を新しい順に、日本時間・営業所・前→後・登録方法で並べる', async () => {
    const w = await mountSuspended(TenkoSeatManagerChanges)
    await flushPromises()
    expect(api.listSeatManagerChanges).toHaveBeenCalledWith({ office_id: undefined, from: undefined, to: undefined })
    const rows = w.findAll('[data-testid="seat-row"]')
    expect(rows).toHaveLength(4)
    expect(rows[0]!.text()).toContain('2026-12-11 09:30:00')
    expect(rows[0]!.text()).toContain('本社営業所・第二営業所')
    expect(rows[0]!.text()).toContain('運行 一郎 (1001) → 運行 二郎')
    expect(rows[0]!.text()).toContain('指静脈')
    expect(rows[0]!.text()).not.toContain('dev')
    expect(rows[1]!.text()).toContain('未所属')
    expect(rows[1]!.text()).toContain('(なし) → 運行 一郎 (1001)')
    expect(rows[1]!.text()).toContain('社員番号')
    expect(rows[1]!.text()).toContain('dev')
    expect(rows[2]!.text()).toContain('社員番号 + 顔認証')
    // 知らない方法の語はそのまま出す
    expect(rows[3]!.text()).toContain('password')
    expect(w.findAll('[data-testid="seat-office"] option').map(o => o.text())).toEqual(['すべて', '本社営業所'])
  })

  it('営業所と日本時間の日付で絞る (終わりの日を含める)', async () => {
    const w = await mountSuspended(TenkoSeatManagerChanges)
    await flushPromises()
    await w.find('[data-testid="seat-office"]').setValue('o1')
    await w.find('[data-testid="seat-from"]').setValue('2026-12-01')
    await w.find('[data-testid="seat-to"]').setValue('2026-12-10')
    await w.find('[data-testid="seat-reload"]').trigger('click')
    await flushPromises()
    expect(api.listSeatManagerChanges).toHaveBeenLastCalledWith({
      office_id: 'o1',
      from: '2026-11-30T15:00:00.000Z',
      to: '2026-12-10T15:00:00.000Z',
    })
  })

  it('記録が無ければ「記録はありません」、読めなければ理由を出す。営業所が読めなくても記録は出す', async () => {
    api.listSeatManagerChanges.mockResolvedValueOnce({ changes: [] })
    api.getTenkoOffices.mockRejectedValueOnce(new Error('x'))
    const w = await mountSuspended(TenkoSeatManagerChanges)
    await flushPromises()
    expect(w.find('[data-testid="seat-empty"]').exists()).toBe(true)
    expect(w.findAll('[data-testid="seat-office"] option')).toHaveLength(1)

    api.listSeatManagerChanges.mockRejectedValueOnce(new Error('API エラー (403)'))
    await w.find('[data-testid="seat-reload"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="seat-error"]').text()).toBe('API エラー (403)')

    api.listSeatManagerChanges.mockRejectedValueOnce('boom')
    await w.find('[data-testid="seat-reload"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="seat-error"]').text()).toBe('交代の記録を取得できませんでした')
  })
})
