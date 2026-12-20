import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { DOMWrapper, flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import PhoneBookModal from '~/components/PhoneBookModal.vue'
import { readReloadContext, resetReloadContext } from '~/composables/useKioskScreen'

const h = vi.hoisted(() => ({ list: vi.fn(), save: vi.fn(), remove: vi.fn() }))
vi.mock('~/utils/api', async importOriginal => ({
  ...await importOriginal<object>(), listPhoneBook: h.list, savePhoneBookEntry: h.save, deletePhoneBookEntry: h.remove,
}))

const entries = [
  { id: 'b1', number: '0300000000', name: '架空 商店', updated_at: '2026-12-20T00:00:00Z' },
  { id: 'b2', number: '0300001111', name: 'カクウ運輸', updated_at: '2026-12-20T00:00:00Z' },
]

describe('PhoneBookModal', () => {
  let w: Awaited<ReturnType<typeof mountSuspended>>
  const ask = vi.fn()
  // 中身は Teleport で body に出る
  const body = new DOMWrapper(document.body)
  const find = (id: string) => body.find(`[data-testid="${id}"]`)
  const rows = () => body.findAll('[data-testid="phone-book-row"]').map(r => r.text())
  const submit = async () => { await find('phone-book-form').trigger('submit'); await flushPromises() }

  beforeEach(() => {
    vi.resetAllMocks()
    resetReloadContext()
    vi.stubGlobal('confirm', ask)
    h.list.mockResolvedValue({ entries })
  })
  afterEach(() => {
    w.unmount()
    vi.unstubAllGlobals()
  })
  async function mount(initial?: { number: string, name: string }) {
    w = await mountSuspended(PhoneBookModal, { props: { initial } })
    await flushPromises()
  }

  it('★ 名前・番号で探せる (全角・半角カナ・ハイフン入りでもよい)', async () => {
    await mount()
    expect(rows()).toHaveLength(2)
    for (const [q, hits] of [['架空商', 1], ['ｶｸｳ', 1], ['０３-0000-1111', 1], ['0300', 2], ['-', 0], ['無い', 0]] as const) {
      await find('phone-book-query').setValue(q)
      expect(rows(), q).toHaveLength(hits)
    }
    expect(find('phone-book-empty').text()).toBe('見つかりません')
  })

  it('★ 足す: 番号を揃えて送り、一覧を読み直して changed を出す。入力の途中は読み込み直しをさせない', async () => {
    h.list.mockResolvedValueOnce({ entries: [] })
    await mount()
    expect(find('phone-book-empty').text()).toBe('まだ登録がありません')
    expect(readReloadContext().blocked).toBe(0)
    await find('phone-book-add').trigger('click')
    expect(readReloadContext().blocked).toBe(1)
    await find('phone-book-number').setValue('０３（００００）００００')
    await find('phone-book-name').setValue(' 架空 商店 ')
    await submit()
    expect(h.save).toHaveBeenCalledWith('0300000000', '架空 商店')
    expect(w.emitted('changed')).toHaveLength(1)
    expect(rows()).toHaveLength(2)
    expect(find('phone-book-form').exists()).toBe(false)
    expect(readReloadContext().blocked).toBe(0)
  })

  it('★ 着信の行から: 番号と名前の入った欄で始まる。番号・名前が足りない・保存の失敗は理由を出して入力を残す', async () => {
    await mount({ number: '0300000000', name: '架空' })
    expect((find('phone-book-number').element as HTMLInputElement).value).toBe('0300000000')
    for (const [number, name, why] of [['*#', '架空', '電話番号を入れて'], ['ひみつ', '架空', '数字とハイフン'], ['0300000000', ' ', '名前を入れて']] as const) {
      await find('phone-book-number').setValue(number)
      await find('phone-book-name').setValue(name)
      await submit()
      expect(find('phone-book-error').text()).toContain(why)
    }
    expect(h.save).not.toHaveBeenCalled()
    h.save.mockRejectedValueOnce(new Error('offline'))
    await find('phone-book-name').setValue('架空')
    await submit()
    expect(find('phone-book-error').text()).toContain('offline')
    expect(w.emitted('changed')).toBeUndefined()
    await find('phone-book-cancel').trigger('click')
    expect(find('phone-book-form').exists()).toBe(false)
  })

  it('★ 直せるのは名前だけ。消すのは確かめてから', async () => {
    await mount()
    await find('phone-book-edit').trigger('click')
    expect(find('phone-book-number').attributes('disabled')).toBeDefined()
    await find('phone-book-name').setValue('架空 本店')
    await submit()
    expect(h.save).toHaveBeenCalledWith('0300000000', '架空 本店')
    ask.mockReturnValueOnce(false)
    await find('phone-book-delete').trigger('click')
    expect(h.remove).not.toHaveBeenCalled()
    ask.mockReturnValue(true)
    h.remove.mockRejectedValueOnce(new Error('offline'))
    await find('phone-book-delete').trigger('click')
    await flushPromises()
    expect(find('phone-book-error').text()).toContain('消せませんでした')
    await find('phone-book-delete').trigger('click')
    await flushPromises()
    expect(h.remove).toHaveBeenLastCalledWith('b1')
    expect(w.emitted('changed')).toHaveLength(2)
    expect(find('phone-book-error').exists()).toBe(false)
  })

  it('読めなければ理由を出す。閉じるボタン・背景・Esc で閉じる (変換中の Esc では閉じない)', async () => {
    h.list.mockRejectedValueOnce(new Error('offline'))
    await mount()
    expect(find('phone-book-error').text()).toContain('読めませんでした: offline')
    const press = (init: KeyboardEventInit) => document.dispatchEvent(new KeyboardEvent('keydown', init))
    press({ key: 'a' })
    press({ key: 'Escape', isComposing: true })
    expect(w.emitted('close')).toBeUndefined()
    press({ key: 'Escape' })
    await find('phone-book-close').trigger('click')
    await find('phone-book-modal').trigger('click')
    expect(w.emitted('close')).toHaveLength(3)
  })
})
