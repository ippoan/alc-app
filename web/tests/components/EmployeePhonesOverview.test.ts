// 運行管理者の画面の「登録済みの携帯」(Refs ippoan/alc-app#1250)。値はすべて合成値
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import EmployeePhonesOverview from '~/components/EmployeePhonesOverview.vue'

const api = vi.hoisted(() => ({ listAllEmployeePhones: vi.fn() }))
vi.mock('~/utils/api', async o => ({ ...(await o() as object), ...api }))

const ok = { app: '0.1.31', android: '14', can_control: true, notifications: true, nfc: true, nearby: true }
const row = (name: string, status: object | null) => ({
  id: name, employee_name: name, label: '機種', registered_at: '2026-12-22T00:00:00Z', status, status_at: status && '2026-12-24T01:00:00Z',
})
const id = (name: string) => `[data-testid="phones-overview-${name}"]`
let w: Awaited<ReturnType<typeof mountSuspended>>
async function mount() {
  w = await mountSuspended(EmployeePhonesOverview, { props: { closeLabel: '戻る' } })
  await flushPromises()
}
afterEach(() => w.unmount())

describe('EmployeePhonesOverview', () => {
  it('★ 直してもらう携帯、状態の無い携帯、使える携帯の順に並べる', async () => {
    api.listAllEmployeePhones.mockResolvedValue([row('甲', ok), row('乙', null), row('丙', { ...ok, can_control: false })])
    await mount()
    const rows = w.findAll(id('row')).map(r => r.text())
    expect(rows[0]).toContain('丙')
    expect(rows[0]).toContain('ユーザー補助がオフ')
    expect(rows[1]).toContain('乙')
    expect(rows[2]).toContain('サポートで操作できます')
    expect(w.text()).toContain('3 台')
    await w.find(id('close')).trigger('click')
    expect(w.emitted('close')).toHaveLength(1)
  })

  it('読めなければその旨を出し、読み直せる', async () => {
    api.listAllEmployeePhones.mockRejectedValueOnce(new Error('x')).mockResolvedValueOnce([])
    await mount()
    expect(w.find(id('error')).exists()).toBe(true)
    await w.find(id('reload')).trigger('click')
    await flushPromises()
    expect(w.find(id('error')).exists()).toBe(false)
    expect(w.find(id('empty')).exists()).toBe(true)
  })
})
