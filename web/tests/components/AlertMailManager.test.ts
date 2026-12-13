// アルコール検知メールの宛先 (システム管理者・運行管理者の画面のタブ)
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { ref } from 'vue'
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

// ログイン中の人。「開発用」の切り替えは開発に関わる人のときだけ出る
const authUser = ref<{ email: string } | null>({ email: 'm.tama.ramu@gmail.com' })
mockNuxtImport('useAuth', () => () => ({ user: authUser }))

function rec(over: Partial<ApiAlertMailRecipient> = {}): ApiAlertMailRecipient {
  return { id: 'r1', name: '本多', email: 'honda@example.test', member: true, enabled: true, ...over }
}
function failure(status: number) {
  return Object.assign(new Error(`API (${status}): x`), { status })
}

async function mountIt(recipients: ApiAlertMailRecipient[] = [rec()], scope: 'admin' | 'manager-device' = 'admin', kind?: 'alcohol' | 'tenko-anomaly') {
  api.getAlertMailRecipients.mockResolvedValue({ group_exists: true, recipients })
  const w = await mountSuspended(AlertMailManager, { props: { scope, kind } })
  await flushPromises()
  return w
}
const $ = (w: Awaited<ReturnType<typeof mountIt>>, id: string) => w.find(`[data-testid="${id}"]`)

describe('AlertMailManager', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authUser.value = { email: 'm.tama.ramu@gmail.com' }
    api.setAlertMailMember.mockResolvedValue(undefined)
    api.addAlertMailRecipient.mockResolvedValue(rec({ id: 'r9' }))
    api.sendAlertMailTest.mockResolvedValue({ sent: 2, failed: 0 })
  })

  it('宛先を名前・メール・チェックで並べ、受け取る人数をテスト送信に出す', async () => {
    const w = await mountIt([rec(), rec({ id: 'r2', name: '佐藤', email: 's@example.test', member: false }), rec({ id: 'r3', enabled: false })])
    expect(api.getAlertMailRecipients).toHaveBeenCalledWith('admin', false, 'alcohol')
    expect(w.findAll('[data-testid="alert-mail-row"]')).toHaveLength(3)
    expect(w.text()).toContain('honda@example.test')
    expect(w.text()).toContain('(無効)')
    expect(($(w, 'alert-mail-member-r2').element as HTMLInputElement).checked).toBe(false)
    // 無効の宛先は数えない
    expect($(w, 'alert-mail-test').text()).toBe('テスト送信 (1 人)')
  })

  it('運行管理者の画面は席の鍵で引く', async () => {
    await mountIt([rec()], 'manager-device')
    expect(api.getAlertMailRecipients).toHaveBeenCalledWith('manager-device', false, 'alcohol')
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
    expect(api.setAlertMailMember).toHaveBeenCalledWith('admin', 'r1', true, false, 'alcohol')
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
    expect(api.addAlertMailRecipient).toHaveBeenCalledWith('admin', { name: '佐藤', email: 'sato@example.test' }, false, 'alcohol')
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
    expect(api.sendAlertMailTest).toHaveBeenCalledWith('admin', false)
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

  it('「開発用」に切り替えると開発用の組を引き直し、出し入れ・追加・テスト送信も開発用へ送る', async () => {
    const w = await mountIt([rec({ member: false })])
    // 同じ側を押しても引き直さない
    await $(w, 'alert-mail-prod').trigger('click')
    expect(api.getAlertMailRecipients).toHaveBeenCalledTimes(1)
    expect($(w, 'alert-mail-dev-note').exists()).toBe(false)

    api.getAlertMailRecipients.mockResolvedValue({ group_exists: false, recipients: [rec({ id: 'd1', member: false })] })
    await $(w, 'alert-mail-dev').trigger('click')
    await flushPromises()
    expect(api.getAlertMailRecipients).toHaveBeenLastCalledWith('admin', true, 'alcohol')
    expect($(w, 'alert-mail-dev-note').text()).toContain('開発用の端末')

    await $(w, 'alert-mail-member-d1').setValue(true)
    await flushPromises()
    expect(api.setAlertMailMember).toHaveBeenCalledWith('admin', 'd1', true, true, 'alcohol')

    await $(w, 'alert-mail-new-name').setValue('開発')
    await $(w, 'alert-mail-new-email').setValue('dev@example.test')
    await $(w, 'alert-mail-add').trigger('click')
    await flushPromises()
    expect(api.addAlertMailRecipient).toHaveBeenCalledWith('admin', { name: '開発', email: 'dev@example.test' }, true, 'alcohol')

    await $(w, 'alert-mail-test').trigger('click')
    await flushPromises()
    expect(api.sendAlertMailTest).toHaveBeenCalledWith('admin', true)

    // 本番へ戻すと結果の表示を消して本番の組を引き直す
    await $(w, 'alert-mail-prod').trigger('click')
    expect($(w, 'alert-mail-test-result').exists()).toBe(false)
    expect(api.getAlertMailRecipients).toHaveBeenLastCalledWith('admin', false, 'alcohol')
  })

  it('開発に関わる人でなければ「本番 / 開発用」は出さず、本番の組だけを扱う', async () => {
    authUser.value = { email: 'someone@example.test' }
    const w = await mountIt()
    expect($(w, 'alert-mail-env').exists()).toBe(false)
    expect(api.getAlertMailRecipients).toHaveBeenCalledWith('admin', false, 'alcohol')
  })

  it('ログインの無い画面 (席の鍵だけ) でも出さない', async () => {
    authUser.value = null
    const w = await mountIt([rec()], 'manager-device')
    expect($(w, 'alert-mail-env').exists()).toBe(false)
  })

  it('開発用を見ている途中でログインが外れたら本番の組へ戻す', async () => {
    const w = await mountIt()
    await $(w, 'alert-mail-dev').trigger('click')
    await flushPromises()
    expect(api.getAlertMailRecipients).toHaveBeenLastCalledWith('admin', true, 'alcohol')
    authUser.value = null
    await flushPromises()
    expect($(w, 'alert-mail-env').exists()).toBe(false)
    expect(api.getAlertMailRecipients).toHaveBeenLastCalledWith('admin', false, 'alcohol')
  })

  it('「点呼の異常」の組は ?group の側を引き、出し入れ・追加もその組へ送る', async () => {
    const w = await mountIt([rec({ member: false })], 'manager-device', 'tenko-anomaly')
    expect(api.getAlertMailRecipients).toHaveBeenCalledWith('manager-device', false, 'tenko-anomaly')
    expect($(w, 'alert-mail-note').text()).toBe('予定の時刻を過ぎても点呼が終わらないとき・日常点検で異常があったとき・安全の判定で中断したときに、ここに入っている宛先へメールが届きます。')

    await $(w, 'alert-mail-member-r1').setValue(true)
    await flushPromises()
    expect(api.setAlertMailMember).toHaveBeenCalledWith('manager-device', 'r1', true, false, 'tenko-anomaly')

    await $(w, 'alert-mail-new-name').setValue('佐藤')
    await $(w, 'alert-mail-new-email').setValue('sato@example.test')
    await $(w, 'alert-mail-add').trigger('click')
    await flushPromises()
    expect(api.addAlertMailRecipient).toHaveBeenCalledWith('manager-device', { name: '佐藤', email: 'sato@example.test' }, false, 'tenko-anomaly')
  })

  it('「点呼の異常」の組は開発に関わる人でも「本番 / 開発用」とテスト送信を出さない', async () => {
    const w = await mountIt([rec()], 'admin', 'tenko-anomaly')
    expect($(w, 'alert-mail-env').exists()).toBe(false)
    expect($(w, 'alert-mail-test').exists()).toBe(false)
    expect(w.text()).not.toContain('アルコール')
  })

  it('アルコール検知の組は検知の説明を出す', async () => {
    const w = await mountIt()
    expect($(w, 'alert-mail-note').text()).toBe('測定でアルコールを検知すると、チェックを入れた宛先にメールが届きます (吹き込みの写真付き)。')
  })
})
