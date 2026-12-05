// アルコール検知メールの宛先 (システム管理者・運行管理者の画面のタブ)
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { ApiAlertMailRecipient } from '~/utils/api'
import AlertMailManager from '~/components/AlertMailManager.vue'

const api = vi.hoisted(() => ({
  getAlertMailRecipients: vi.fn(),
  addAlertMailRecipient: vi.fn(),
  setAlertMailMember: vi.fn(),
  sendAlertMailTest: vi.fn(),
}))
vi.mock('~/utils/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/api')>()),
  ...api,
}))

function rec(over: Partial<ApiAlertMailRecipient> = {}): ApiAlertMailRecipient {
  return { id: 'r1', name: '本多', email: 'honda@example.test', member: true, enabled: true, ...over }
}
function failure(status: number) {
  return Object.assign(new Error(`API (${status}): x`), { status })
}

async function mountIt(recipients: ApiAlertMailRecipient[] = [rec()], scope: 'admin' | 'manager-device' = 'admin') {
  api.getAlertMailRecipients.mockResolvedValue({ group_exists: true, recipients })
  const w = await mountSuspended(AlertMailManager, { props: { scope } })
  await flushPromises()
  return w
}
const $ = (w: Awaited<ReturnType<typeof mountIt>>, id: string) => w.find(`[data-testid="${id}"]`)

describe('AlertMailManager', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.setAlertMailMember.mockResolvedValue(undefined)
    api.addAlertMailRecipient.mockResolvedValue(rec({ id: 'r9' }))
    api.sendAlertMailTest.mockResolvedValue({ sent: 2, failed: 0 })
  })

  it('宛先を名前・メール・チェックで並べ、受け取る人数をテスト送信に出す', async () => {
    const w = await mountIt([rec(), rec({ id: 'r2', name: '佐藤', email: 's@example.test', member: false }), rec({ id: 'r3', enabled: false })])
    expect(api.getAlertMailRecipients).toHaveBeenCalledWith('admin')
    expect(w.findAll('[data-testid="alert-mail-row"]')).toHaveLength(3)
    expect(w.text()).toContain('honda@example.test')
    expect(w.text()).toContain('(無効)')
    expect(($(w, 'alert-mail-member-r2').element as HTMLInputElement).checked).toBe(false)
    // 無効の宛先は数えない
    expect($(w, 'alert-mail-test').text()).toBe('テスト送信 (1 人)')
  })

  it('運行管理者の画面は席の鍵で引く', async () => {
    await mountIt([rec()], 'manager-device')
    expect(api.getAlertMailRecipients).toHaveBeenCalledWith('manager-device')
  })

  it('宛先が 0 なら空の案内を出し、テスト送信は押せない', async () => {
    const w = await mountIt([])
    expect($(w, 'alert-mail-empty').exists()).toBe(true)
    expect($(w, 'alert-mail-test').attributes('disabled')).toBeDefined()
  })

  it('一覧を取れないときは理由を出す (権限なしは専用の文言)', async () => {
    api.getAlertMailRecipients.mockRejectedValue(failure(403))
    const w = await mountSuspended(AlertMailManager, { props: { scope: 'manager-device' } })
    await flushPromises()
    expect($(w, 'alert-mail-list-error').text()).toContain('権限がありません')
    expect($(w, 'alert-mail-empty').exists()).toBe(false)
  })

  it('一覧のその他の失敗は汎用の文言', async () => {
    api.getAlertMailRecipients.mockRejectedValue(new Error('boom'))
    const w = await mountSuspended(AlertMailManager, { props: { scope: 'admin' } })
    await flushPromises()
    expect($(w, 'alert-mail-list-error').text()).toBe('宛先を取得できませんでした')
  })

  it('チェックでグループに入れる / 外す (その場で保存)', async () => {
    const w = await mountIt([rec({ member: false })])
    await $(w, 'alert-mail-member-r1').setValue(true)
    await flushPromises()
    expect(api.setAlertMailMember).toHaveBeenCalledWith('admin', 'r1', true)
    expect($(w, 'alert-mail-test').text()).toBe('テスト送信 (1 人)')
  })

  it('保存に失敗したらチェックを戻して理由を出す', async () => {
    api.setAlertMailMember.mockRejectedValue(new Error('x'))
    const w = await mountIt([rec({ member: true })])
    await $(w, 'alert-mail-member-r1').setValue(false)
    await flushPromises()
    expect(($(w, 'alert-mail-member-r1').element as HTMLInputElement).checked).toBe(true)
    expect($(w, 'alert-mail-save-error').text()).toBe('保存できませんでした')
  })

  it('名前とメールの形がそろうまで追加は押せない。追加したら欄を空にして一覧を読み直す', async () => {
    const w = await mountIt()
    expect($(w, 'alert-mail-add').attributes('disabled')).toBeDefined()
    await $(w, 'alert-mail-new-name').setValue(' 佐藤 ')
    await $(w, 'alert-mail-new-email').setValue('not-mail')
    expect($(w, 'alert-mail-add').attributes('disabled')).toBeDefined()
    await $(w, 'alert-mail-new-email').setValue(' sato@example.test ')
    await $(w, 'alert-mail-add').trigger('click')
    await flushPromises()
    expect(api.addAlertMailRecipient).toHaveBeenCalledWith('admin', { name: '佐藤', email: 'sato@example.test' })
    expect(api.getAlertMailRecipients).toHaveBeenCalledTimes(2)
    expect(($(w, 'alert-mail-new-name').element as HTMLInputElement).value).toBe('')
  })

  it('Enter でも追加でき、押せない状態の Enter は何もしない', async () => {
    const w = await mountIt()
    await $(w, 'alert-mail-new-email').trigger('keyup.enter')
    expect(api.addAlertMailRecipient).not.toHaveBeenCalled()
    await $(w, 'alert-mail-new-name').setValue('佐藤')
    await $(w, 'alert-mail-new-email').setValue('sato@example.test')
    await $(w, 'alert-mail-new-email').trigger('keyup.enter')
    await flushPromises()
    expect(api.addAlertMailRecipient).toHaveBeenCalledTimes(1)
  })

  it('追加の失敗: 形の不正 (400) は専用の文言、それ以外は汎用', async () => {
    const w = await mountIt()
    await $(w, 'alert-mail-new-name').setValue('佐藤')
    await $(w, 'alert-mail-new-email').setValue('sato@example.test')
    api.addAlertMailRecipient.mockRejectedValueOnce(failure(400))
    await $(w, 'alert-mail-add').trigger('click')
    await flushPromises()
    expect($(w, 'alert-mail-save-error').text()).toBe('メールアドレスの形が正しくありません')
    api.addAlertMailRecipient.mockRejectedValueOnce(new Error('x'))
    await $(w, 'alert-mail-add').trigger('click')
    await flushPromises()
    expect($(w, 'alert-mail-save-error').text()).toBe('宛先を追加できませんでした')
  })

  it('テスト送信の結果を出す (全部送れた / 一部失敗)', async () => {
    const w = await mountIt()
    await $(w, 'alert-mail-test').trigger('click')
    await flushPromises()
    expect(api.sendAlertMailTest).toHaveBeenCalledWith('admin')
    expect($(w, 'alert-mail-test-result').text()).toBe('2 通送りました')
    api.sendAlertMailTest.mockResolvedValueOnce({ sent: 1, failed: 1 })
    await $(w, 'alert-mail-test').trigger('click')
    await flushPromises()
    expect($(w, 'alert-mail-test-result').text()).toBe('1 通送りました (1 通は送れませんでした)')
  })

  it.each([
    [409, '宛先がいません'],
    [503, 'メールを送れない状態です'],
    [403, 'この画面からは変更できません (権限がありません)'],
    [500, 'テスト送信に失敗しました'],
  ])('テスト送信の失敗 %i は「%s」', async (status, message) => {
    api.sendAlertMailTest.mockRejectedValue(failure(status))
    const w = await mountIt()
    await $(w, 'alert-mail-test').trigger('click')
    await flushPromises()
    expect($(w, 'alert-mail-test-result').text()).toBe(message)
  })
})
