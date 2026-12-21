import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { DOMWrapper, flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ManagerShortNames from '~/components/ManagerShortNames.vue'
import { readReloadContext, resetReloadContext } from '~/composables/useKioskScreen'

const h = vi.hoisted(() => ({ list: vi.fn(), save: vi.fn() }))
vi.mock('~/utils/api', async importOriginal => ({
  ...await importOriginal<object>(), listManagerShortNames: h.list, saveManagerShortName: h.save,
}))

const managers = [
  { employee_id: 'e0', name: '架空 太郎', short_name: null },
  { employee_id: 'e1', name: '試作 花子', short_name: '本' },
]

describe('ManagerShortNames', () => {
  let w: Awaited<ReturnType<typeof mountSuspended>>
  // 中身は Teleport で body に出る
  const body = new DOMWrapper(document.body)
  const find = (id: string) => body.find(`[data-testid="${id}"]`)
  const rows = () => body.findAll('[data-testid="manager-short-row"]')
  const input = (i: number) => rows()[i]!.find('input')
  const button = (i: number) => rows()[i]!.find('button')
  const submit = async (i: number) => { await rows()[i]!.find('form').trigger('submit'); await flushPromises() }

  beforeEach(() => {
    vi.resetAllMocks()
    resetReloadContext()
    h.list.mockResolvedValue({ managers })
  })
  afterEach(() => w.unmount())
  async function mount() {
    w = await mountSuspended(ManagerShortNames)
    await flushPromises()
  }

  it('★ 運行管理者ごとに氏名と今の略称を出す。空欄の見本は苗字', async () => {
    await mount()
    expect(rows().map(r => r.find('span').text())).toEqual(['架空 太郎', '試作 花子'])
    expect([0, 1].map(i => input(i).element.value)).toEqual(['', '本'])
    expect(input(0).attributes('maxlength')).toBe('20')
    expect(input(0).attributes('placeholder')).toBe('苗字')
    expect(button(1).attributes('disabled')).toBeDefined()
    // 変わっていない行の Enter は送らない
    await submit(1)
    expect(h.save).not.toHaveBeenCalled()
  })

  it('★ 1 行ずつ保存する。ほかの行の入力は残り、残っている間は読み込み直しをさせない。空で保存すると略称なし', async () => {
    await mount()
    expect(readReloadContext().blocked).toBe(0)
    await input(0).setValue('途中')
    await input(1).setValue(' 本社 ')
    expect(readReloadContext().blocked).toBe(1)
    let done = () => {}
    h.save.mockReturnValueOnce(new Promise<void>((resolve) => { done = resolve }))
    await submit(1)
    // 保存の途中はどの行も押せない
    expect([0, 1].map(i => button(i).attributes('disabled') !== undefined)).toEqual([true, true])
    await submit(0)
    expect(h.save).toHaveBeenCalledTimes(1)
    expect(h.save).toHaveBeenLastCalledWith('e1', '本社')
    done()
    await flushPromises()
    expect(w.emitted('changed')).toHaveLength(1)
    expect(h.list).toHaveBeenCalledTimes(1)
    expect(input(0).element.value).toBe('途中')
    expect([0, 1].map(i => button(i).attributes('disabled') !== undefined)).toEqual([false, true])
    expect(readReloadContext().blocked).toBe(1)
    await input(0).setValue('')
    expect(readReloadContext().blocked).toBe(0)
    await input(1).setValue(' ')
    await submit(1)
    expect(h.save).toHaveBeenLastCalledWith('e1', '')
    expect(w.emitted('changed')).toHaveLength(2)
    expect(button(1).attributes('disabled')).toBeDefined()
  })

  it('保存できなければ理由を出して入力を残し、押し直せる', async () => {
    await mount()
    h.save.mockRejectedValueOnce(new Error('offline'))
    await input(1).setValue('本社')
    await submit(1)
    expect(find('manager-short-error').text()).toBe('保存できませんでした: offline')
    expect(w.emitted('changed')).toBeUndefined()
    expect(input(1).element.value).toBe('本社')
    await submit(1)
    expect(find('manager-short-error').exists()).toBe(false)
    expect(w.emitted('changed')).toHaveLength(1)
  })

  it('運行管理者が居ない・読めないときはそう出す。閉じるボタン・背景・Esc で閉じる (変換中の Esc では閉じない)', async () => {
    h.list.mockResolvedValueOnce({ managers: [] })
    await mount()
    expect(find('manager-short-empty').text()).toBe('運行管理者がいません')
    w.unmount()
    h.list.mockRejectedValueOnce(new Error('offline'))
    w = await mountSuspended(ManagerShortNames)
    expect(find('manager-short-modal').exists()).toBe(true)
    await flushPromises()
    expect(find('manager-short-error').text()).toBe('運行管理者を読めませんでした: offline')
    expect(find('manager-short-empty').text()).toBe('')
    const press = (init: KeyboardEventInit) => document.dispatchEvent(new KeyboardEvent('keydown', init))
    press({ key: 'a' })
    press({ key: 'Escape', isComposing: true })
    expect(w.emitted('close')).toBeUndefined()
    press({ key: 'Escape' })
    await find('manager-short-close').trigger('click')
    await find('manager-short-modal').trigger('click')
    expect(w.emitted('close')).toHaveLength(3)
  })
})
