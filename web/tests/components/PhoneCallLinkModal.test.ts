import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { DOMWrapper, flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import EmployeeSearchSelect from '~/components/EmployeeSearchSelect.vue'
import PhoneCallLinkModal from '~/components/PhoneCallLinkModal.vue'
import { readReloadContext, resetReloadContext } from '~/composables/useKioskScreen'
import type { PhoneCall } from '~/types'

const h = vi.hoisted(() => ({ owner: vi.fn(), employees: vi.fn(), link: vi.fn() }))
vi.mock('~/utils/api', async importOriginal => ({
  ...await importOriginal<object>(), getPhoneCallOwner: h.owner, getEmployees: h.employees, linkPhoneCallOwner: h.link,
}))

const employee = (id: string, name: string) => ({ id, name, code: id, role: ['driver'] })
const failure = (status: number, word: string) => new Error(`API エラー (${status}): {"error":"${word}"}`)

describe('PhoneCallLinkModal', () => {
  let w: Awaited<ReturnType<typeof mountSuspended>>
  // 中身は Teleport で body に出る
  const body = new DOMWrapper(document.body)
  const find = (id: string) => body.find(`[data-testid="${id}"]`)
  const submit = async () => { await find('phone-link-form').trigger('submit'); await flushPromises() }
  const pick = async (id: string) => { w.findComponent(EmployeeSearchSelect).vm.$emit('update:modelValue', id); await flushPromises() }

  beforeEach(() => {
    vi.resetAllMocks()
    resetReloadContext()
    h.owner.mockResolvedValue({ name: '架空 太郎', linked: false })
    h.employees.mockResolvedValue([employee('e1', '架空　太郎'), employee('e2', '架空 次郎')])
    h.link.mockResolvedValue(undefined)
  })
  afterEach(() => w.unmount())
  async function mount() {
    w = await mountSuspended(PhoneCallLinkModal, { props: { call: { id: 'c1' } as PhoneCall } })
    await flushPromises()
  }

  it('★ 同じ氏名の社員が 1 人なら初めから選び、1 回押せば結び付ける。血圧の結果が届くことを出す', async () => {
    await mount()
    expect(h.owner).toHaveBeenCalledWith('c1')
    expect(h.employees).toHaveBeenCalledWith('manager-device')
    expect(find('phone-link-owner').text()).toBe('この番号は LINE WORKS の 架空 太郎 さんです')
    expect(find('phone-link-names').findAll('dd').map(d => d.element.textContent)).toEqual(['架空 太郎', '架空　太郎'])
    expect(find('phone-link-differs').exists()).toBe(false)
    expect(find('phone-link-note').text()).toBe('結び付けると、この社員が血圧を測った結果が、この LINE WORKS に届くようになります。取り消しはシステム管理者の画面の「血圧の通知」でできます')
    // 選んでいる間は読み込み直しをさせない
    expect(readReloadContext().blocked).toBe(1)
    await submit()
    expect(h.link).toHaveBeenCalledExactlyOnceWith('c1', 'e1')
    expect(w.emitted('linked')).toHaveLength(1)
  })

  it('★ 氏名が違えば赤で出し、もう一度押させる。選び直したら初めから', async () => {
    h.employees.mockResolvedValue([employee('e1', '架空 太郎'), employee('e2', '架空 次郎'), employee('e3', '架空太郎')])
    await mount()
    // 同じ氏名が 2 人居れば選ばない
    expect(find('phone-link-names').exists()).toBe(false)
    expect(find('phone-link-submit').attributes('disabled')).toBeDefined()
    expect(readReloadContext().blocked).toBe(0)

    await pick('e2')
    expect([find('phone-link-differs').text(), find('phone-link-submit').text()]).toEqual(['氏名が違います', '結び付ける'])
    expect(find('phone-link-differs').classes()).toContain('text-red-700')
    await submit()
    expect(h.link).not.toHaveBeenCalled()
    expect([find('phone-link-differs').text(), find('phone-link-submit').text()]).toEqual(['氏名が違います。同じ人で間違いなければ、もう一度押してください', '氏名が違うまま結び付ける'])
    await pick('e1')
    expect([find('phone-link-differs').exists(), find('phone-link-submit').text()]).toEqual([false, '結び付ける'])
    await pick('e2')
    await submit()
    expect(h.link).not.toHaveBeenCalled()
    await submit()
    expect(h.link).toHaveBeenCalledExactlyOnceWith('c1', 'e2')
  })

  it('名前の分からない人は、違うときと同じにもう一度押させる', async () => {
    h.owner.mockResolvedValue({ name: null, linked: false })
    await mount()
    expect(find('phone-link-owner').text()).toBe('この番号の人は LINE WORKS に在りますが、名前が分かりません')
    await pick('e1')
    expect(find('phone-link-names').find('dd').text()).toBe('不明')
    expect(find('phone-link-differs').exists()).toBe(true)
  })

  it('★ 断られた理由を窓の中に出す。知らない理由はそのまま出し、選び直すと消える', async () => {
    await mount()
    for (const [e, text] of [
      [failure(403, 'no_seat_manager'), 'この PC の運行管理者を登録してから使ってください'],
      [failure(403, 'needs_admin'), '運行管理者の社員は、システム管理者の画面の「血圧の通知」で結び付けてください'],
      [failure(409, 'lineworks_user_taken'), 'この LINE WORKS の人は、もう社員と結び付いています'],
      [failure(409, 'employee_linked'), 'この社員は、もう別の LINE WORKS の人と結び付いています'],
      [failure(404, 'employee_not_found'), 'この社員は見つかりません。一覧を開き直してください'],
      [new Error('圏外'), '圏外'],
    ] as const) {
      h.link.mockRejectedValueOnce(e)
      await submit()
      expect(find('phone-link-error').text()).toBe(`結び付けられませんでした: ${text}`)
    }
    expect(w.emitted('linked')).toBeUndefined()
    expect(find('phone-link-submit').attributes('disabled')).toBeUndefined()
    await pick('e2')
    expect(find('phone-link-error').exists()).toBe(false)
  })

  it('持ち主を引けなければ理由だけ、もう結び付いていれば直し方だけを出す', async () => {
    let fail: (e: Error) => void
    h.owner.mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
    await mount()
    expect(find('phone-link-loading').text()).toBe('読み込み中…')
    fail!(failure(404, 'not_found'))
    await flushPromises()
    expect([find('phone-link-loading').text(), find('phone-link-error').text()]).toEqual(['', 'この番号の人を、LINE WORKS で 1 人に決められませんでした'])
    expect(find('phone-link-form').exists()).toBe(false)

    for (const [name, who] of [['架空 太郎', '架空 太郎'], [null, 'この番号の人']] as const) {
      w.unmount()
      h.owner.mockResolvedValue({ name, linked: true })
      await mount()
      expect(find('phone-link-done').text()).toBe(`${who} さんは、もう社員と結び付いています。着信履歴の「名前を取り直す」を押すと、名前が付きます`)
      expect(find('phone-link-form').exists()).toBe(false)
    }
  })

  it('閉じる・外側・Esc で閉じる。日本語の変換の Esc と、社員の欄の中の Esc では閉じない', async () => {
    await mount()
    const closed = () => w.emitted('close')?.length ?? 0
    await find('phone-link-close').trigger('click')
    await find('phone-link-modal').trigger('click')
    expect(closed()).toBe(2)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true }))
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
    await find('employee-search-input').trigger('keydown', { key: 'Escape' })
    expect(closed()).toBe(2)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(closed()).toBe(3)
  })
})
