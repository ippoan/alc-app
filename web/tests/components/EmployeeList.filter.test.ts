import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import EmployeeList from '~/components/EmployeeList.vue'

/** 乗務員一覧の営業所 (部門名)・役割の絞り込み。従業員はすべて合成値 */

const api = vi.hoisted(() => ({ getEmployees: vi.fn(), getTenkoCallDrivers: vi.fn(async () => []) }))
vi.mock('~/utils/api', async importOriginal => ({
  ...(await importOriginal<typeof import('~/utils/api')>()),
  ...api,
}))
vi.mock('~/utils/face-db', () => ({
  getRawFaceDescriptor: vi.fn(),
  getAllDescriptorsWithTimestamp: vi.fn(async () => []),
}))

function emp(code: string, role: string[], department?: string | null) {
  return { id: `emp-${code}`, code, name: `テスト${code}`, role, department, nfc_id: null, created_at: '2026-10-01T00:00:00Z' }
}

async function mountList() {
  const wrapper = await mountSuspended(EmployeeList, { shallow: true })
  await flushPromises()
  const codes = () => wrapper.findAll('tbody tr').map(r => r.find('td').text())
  const pick = (name: string, label: string) => {
    const select = wrapper.find(`[data-testid="employee-${name}-filter"]`)
    return select.setValue(select.findAll('option').find(o => o.text() === label)!.element.value)
  }
  return { wrapper, codes, pick }
}

describe('EmployeeList の絞り込み', () => {
  beforeEach(() => {
    api.getEmployees.mockReset().mockResolvedValue([
      emp('001', ['driver'], '本社'),
      emp('002', ['driver', 'manager'], '帯広'),
      emp('003', ['driver'], '帯広'),
      emp('004', ['admin'], null),
    ])
  })

  it('営業所の選択肢は社員の部門名を重複なしで出し、はじめは全員を出す', async () => {
    const { wrapper, codes } = await mountList()
    const options = wrapper.findAll('[data-testid="employee-department-filter"] option').map(o => o.text())
    expect(options).toHaveLength(4)
    expect(options[0]).toBe('すべて')
    expect(options.slice(1, 3).sort()).toEqual(['帯広', '本社'].sort())
    expect(options[3]).toBe('未設定')
    expect(codes()).toEqual(['001', '002', '003', '004'])
  })

  it('★ 営業所と役割は両方に合う人だけを出し、件数を出す (兼務はどちらの役割でも出る)', async () => {
    const { wrapper, codes, pick } = await mountList()
    await pick('department', '帯広')
    expect(codes()).toEqual(['002', '003'])
    await pick('role', '運行管理者')
    expect(codes()).toEqual(['002'])
    expect(wrapper.find('[data-testid="employee-shown-count"]').text()).toBe('表示: 1 名')
    await pick('department', 'すべて')
    await pick('role', '運行者')
    expect(codes()).toEqual(['001', '002', '003'])
  })

  it('「未設定」は部門の無い人だけを出す', async () => {
    const { codes, pick } = await mountList()
    await pick('department', '未設定')
    expect(codes()).toEqual(['004'])
  })

  it('合う人が居なければその旨を出す', async () => {
    const { wrapper, codes, pick } = await mountList()
    await pick('department', '本社')
    await pick('role', 'システム管理者')
    expect(codes()).toEqual([])
    expect(wrapper.text()).toContain('条件に合う乗務員がいません')
  })

  it('部門を持つ人が居なければ営業所の欄と列は出さず、役割では絞れる', async () => {
    api.getEmployees.mockResolvedValue([emp('001', ['driver']), emp('002', ['manager'], null)])
    const { wrapper, codes, pick } = await mountList()
    expect(wrapper.find('[data-testid="employee-department-filter"]').exists()).toBe(false)
    expect(wrapper.findAll('th').map(t => t.text())).not.toContain('営業所')
    await pick('role', '運行管理者')
    expect(codes()).toEqual(['002'])
  })
})
