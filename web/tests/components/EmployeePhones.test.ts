// 乗務員の「携帯で点呼」の携帯 (Refs ippoan/alc-app#1237)。値はすべて合成値
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import EmployeePhones from '~/components/EmployeePhones.vue'

const api = vi.hoisted(() => ({ listEmployeePhones: vi.fn(), createEmployeePhoneCode: vi.fn(), deleteEmployeePhone: vi.fn() }))
vi.mock('~/utils/api', async o => ({ ...(await o() as object), ...api }))
const credential = vi.hoisted(() => ({ canIssuePhoneCredential: vi.fn(), issuePhoneCredential: vi.fn() }))
vi.mock('~/utils/phone-credential', () => credential)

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
  api.createEmployeePhoneCode.mockReset().mockResolvedValue({ code: 'CODE' })
  api.deleteEmployeePhone.mockReset().mockResolvedValue(undefined)
  credential.canIssuePhoneCredential.mockReset().mockReturnValue(true)
  credential.issuePhoneCredential.mockReset().mockResolvedValue(true)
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

  it('★ 1 回限りのコードを Chrome から携帯へ渡し、増えた携帯を知らせる', async () => {
    await mount()
    api.listEmployeePhones.mockResolvedValueOnce([row('1'), row('2'), row('n')])
    await click('-register')
    expect(api.createEmployeePhoneCode).toHaveBeenCalledWith('emp-1')
    expect(credential.issuePhoneCredential).toHaveBeenCalledWith('CODE', expect.any(AbortSignal))
    expect(w.find(id('-notice')).text()).toBe('機種n を登録しました')
    expect(w.findAll(id('-row'))).toHaveLength(3)
    expect(w.text()).not.toContain('CODE')
  })

  it('★ 携帯でやめた・確かめられないときは、登録できたと言わない', async () => {
    await mount()
    credential.issuePhoneCredential.mockResolvedValueOnce(false)
    await click('-register')
    expect(w.find(id('-error')).text()).toContain('Bluetooth をオンにして')
    await click('-register')
    expect(w.find(id('-error')).text()).toContain('登録を確かめられません')
    api.listEmployeePhones.mockRejectedValueOnce(new Error('x'))
    await click('-register')
    expect(w.find(id('-error')).text()).toContain('登録済みの携帯を読めませんでした')
    expect(w.find(id('-notice')).exists()).toBe(false)
  })

  it('★ 画面を閉じたら、Chrome の画面も閉じる', async () => {
    await mount()
    credential.issuePhoneCredential.mockReturnValueOnce(new Promise(() => {}))
    await click('-register')
    expect(w.find(id('-register')).attributes('disabled')).toBeDefined()
    const signal = credential.issuePhoneCredential.mock.calls[0]![1] as AbortSignal
    expect(signal.aborted).toBe(false)
    w.unmount()
    expect(signal.aborted).toBe(true)
  })

  it('古い Chrome では押せず、最新にするよう案内する', async () => {
    credential.canIssuePhoneCredential.mockReturnValue(false)
    await mount()
    expect(w.find(id('-register')).attributes('disabled')).toBeDefined()
    expect(w.find(id('-unsupported')).text()).toContain('Chrome を最新に')
  })

  it('★ 失敗したら理由を出す。管理者でなければログインし直しを案内する', async () => {
    api.listEmployeePhones.mockRejectedValueOnce(Object.assign(new Error('x'), { status: 403 }))
    await mount()
    expect(w.find(id('-error')).text()).toBe('管理者でログインし直してください')
    expect(w.find(id('-empty')).exists()).toBe(false)
    w.unmount()
    await mount()
    for (const [status, shown] of [[undefined, '通信を確かめて'], [503, '準備中'], [404, '在籍していない人']] as const) {
      api.createEmployeePhoneCode.mockRejectedValueOnce(Object.assign(new Error('x'), { status }))
      await click('-register')
      expect(w.find(id('-error')).text()).toContain(shown)
    }
    expect(credential.issuePhoneCredential).not.toHaveBeenCalled()
  })
})
