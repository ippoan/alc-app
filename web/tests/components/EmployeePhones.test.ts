// 乗務員の「携帯で点呼」の携帯 (Refs ippoan/alc-app#1237)。値はすべて合成値
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import EmployeePhones from '~/components/EmployeePhones.vue'

const api = vi.hoisted(() => ({ listEmployeePhones: vi.fn(), createEmployeePhoneCode: vi.fn(), deleteEmployeePhone: vi.fn() }))
vi.mock('~/utils/api', async o => ({ ...(await o() as object), ...api }))
const qr = vi.hoisted(() => ({ toDataURL: vi.fn(async () => 'data:image/png;base64,x') }))
vi.mock('qrcode', () => ({ default: qr }))

const row = (id: string) => ({ id, label: `機種${id}`, registered_at: '2026-12-22T00:00:00Z' })
const id = (name: string) => `[data-testid="employee-phones${name}"]`
let w: Awaited<ReturnType<typeof mountSuspended>>
async function mount() {
  w = await mountSuspended(EmployeePhones, { props: { employee: { id: 'emp-1', name: 'テスト太郎' } } })
  await flushPromises()
}
const click = async (name: string) => {
  await w.find(id(name)).trigger('click')
  await flushPromises()
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  api.listEmployeePhones.mockReset().mockResolvedValue([row('1'), row('2')])
  api.createEmployeePhoneCode.mockReset().mockResolvedValue({ code: 'CODE' })
  api.deleteEmployeePhone.mockReset().mockResolvedValue(undefined)
  qr.toDataURL.mockClear()
})
afterEach(() => {
  w.unmount()
  vi.useRealTimers()
})

describe('EmployeePhones', () => {
  it('★ 登録済みの携帯を機種と登録日で並べる', async () => {
    await mount()
    expect(api.listEmployeePhones).toHaveBeenCalledWith('emp-1')
    expect(w.findAll(id('-row'))).toHaveLength(2)
    expect(w.text()).toContain('機種1')
    expect(w.text()).toContain('2026/12/22')
    await click('-close')
    expect(w.emitted('close')).toHaveLength(1)
  })

  it('★ 1 台ずつ、1 回確かめてから消す', async () => {
    await mount()
    await click('-delete')
    expect(api.deleteEmployeePhone).not.toHaveBeenCalled()
    await click('-delete-no')
    expect(w.find(id('-delete-yes')).exists()).toBe(false)
    await click('-delete')
    await click('-delete-yes')
    expect(api.deleteEmployeePhone.mock.calls).toEqual([['1']])
    expect(w.findAll(id('-row'))).toHaveLength(1)
    expect(w.find(id('-notice')).text()).toContain('機種1 の登録を消しました')
    // もう無ければ (本人が先に消した等) 一覧を読み直す
    api.deleteEmployeePhone.mockRejectedValueOnce(Object.assign(new Error('x'), { status: 404 }))
    api.listEmployeePhones.mockResolvedValueOnce([row('3')])
    await click('-delete')
    await click('-delete-yes')
    expect(w.find(id('-notice')).text()).toContain('もう消えています')
    expect(w.findAll(id('-row')).map(r => r.text())).toEqual([expect.stringContaining('機種3')])
    api.deleteEmployeePhone.mockRejectedValue(new Error('x'))
    await click('-delete')
    await click('-delete-yes')
    expect(w.findAll(id('-row'))).toHaveLength(1)
    expect(w.find(id('-error')).text()).toContain('消せませんでした')
  })

  it('★ QR を出し、読まれて携帯が増えたら閉じて知らせる', async () => {
    api.listEmployeePhones.mockResolvedValue([])
    await mount()
    expect(w.find(id('-empty')).exists()).toBe(true)
    await click('-qr-start')
    expect(api.createEmployeePhoneCode).toHaveBeenCalledWith('emp-1')
    expect((qr.toDataURL.mock.calls[0] as unknown[])[0]).toBe('https://alc.ippoan.org/phone-tenko-register?c=CODE')
    expect(w.find(id('-qr')).text()).toContain('10 分間、1 回だけ')
    api.listEmployeePhones.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('x')).mockResolvedValueOnce([row('n')])
    await vi.advanceTimersByTimeAsync(6000)
    expect(w.find(id('-qr')).exists()).toBe(true)
    await vi.advanceTimersByTimeAsync(3000)
    expect(w.find(id('-qr')).exists()).toBe(false)
    expect(w.find(id('-notice')).text()).toBe('機種n を登録しました')
    expect(w.findAll(id('-row'))).toHaveLength(1)
  })

  it('★ 10 分で QR を閉じる。閉じた後は一覧を読みに行かない', async () => {
    await mount()
    await click('-qr-start')
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(w.find(id('-qr')).exists()).toBe(false)
    expect(w.find(id('-notice')).text()).toContain('10 分たった')
    await click('-qr-start')
    await click('-qr-close')
    const calls = api.listEmployeePhones.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(api.listEmployeePhones).toHaveBeenCalledTimes(calls)
  })

  it('★ 失敗したら理由を出す。管理者でなければログインし直しを案内する', async () => {
    api.listEmployeePhones.mockRejectedValueOnce(Object.assign(new Error('x'), { status: 403 }))
    await mount()
    expect(w.find(id('-error')).text()).toBe('管理者でログインし直してください')
    expect(w.find(id('-empty')).exists()).toBe(false)
    for (const [status, shown] of [[undefined, '通信を確かめて'], [503, '準備中'], [404, '在籍していない人']] as const) {
      api.createEmployeePhoneCode.mockRejectedValueOnce(Object.assign(new Error('x'), { status }))
      await click('-qr-start')
      expect(w.find(id('-error')).text()).toContain(shown)
    }
    expect(w.find(id('-qr')).exists()).toBe(false)
  })
})
