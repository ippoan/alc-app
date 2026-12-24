// 乗務員の「携帯で点呼」の携帯 (Refs ippoan/alc-app#1237)。値はすべて合成値
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import EmployeePhones from '~/components/EmployeePhones.vue'

const api = vi.hoisted(() => ({ listEmployeePhones: vi.fn(), deleteEmployeePhone: vi.fn() }))
vi.mock('~/utils/api', async o => ({ ...(await o() as object), ...api }))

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
  api.listEmployeePhones.mockReset().mockResolvedValue([row('1'), row('2')])
  api.deleteEmployeePhone.mockReset().mockResolvedValue(undefined)
})
afterEach(() => {
  w.unmount()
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

  it('★ アプリを開いたときの状態を出し、オフのものだけを並べる', async () => {
    const status = { app: '0.1.31', android: '11', can_control: true, notifications: true, nfc: true, nearby: null }
    const at = { status_at: '2026-12-24T01:00:00Z' }
    api.listEmployeePhones.mockResolvedValue([
      { ...row('1'), ...at, status },
      { ...row('2'), ...at, status: { ...status, can_control: false, notifications: false, nfc: false, nearby: false } },
      { ...row('3'), status: null, status_at: null },
      { ...row('4'), ...at, status: { ...status, nfc: null } },
    ])
    await mount()
    const [ok, off, none, noNfc] = w.findAll('[data-testid="phone-app-status"]').map(s => s.text())
    expect(ok).toContain('アプリ 0.1.31・Android 11 (2026/12/24')
    expect(ok).toContain('サポートで操作できます')
    expect(ok).not.toContain('オフ')
    expect(ok).not.toContain('NFC')
    expect(noNfc).toContain('NFC の無い携帯です')
    expect(noNfc).toContain('サポートで操作できます')
    for (const text of ['ユーザー補助がオフ', 'NFC がオフ', '「付近のデバイス」の許可なし', '通知がオフ']) expect(off).toContain(text)
    expect(none).toBe('アプリの状態はまだ届いていません')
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

  it('★ 登録はここではできず、キオスクの「携帯の登録」を案内する', async () => {
    await mount()
    expect(w.find(id('-guide')).text()).toContain('キオスクのメニュー「携帯の登録」')
  })

  it('管理者でなければログインし直しを案内する', async () => {
    api.listEmployeePhones.mockRejectedValueOnce(Object.assign(new Error('x'), { status: 403 }))
    await mount()
    expect(w.find(id('-error')).text()).toBe('管理者でログインし直してください')
    expect(w.find(id('-empty')).exists()).toBe(false)
  })

  it('一覧を読めない理由を分けて出す', async () => {
    for (const [status, shown] of [[undefined, '通信を確かめて'], [503, '準備中']] as const) {
      api.listEmployeePhones.mockRejectedValueOnce(Object.assign(new Error('x'), { status }))
      await mount()
      expect(w.find(id('-error')).text()).toContain(shown)
      w.unmount()
    }
    await mount()
  })
})
