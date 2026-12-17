// 通知メールの宛先 (システム管理者・運行管理者の画面のタブ「通知メール」)。
// 1 行 = 宛先 1 件に「アルコール検知」「点呼の異常」「IT点呼通知」「通常点呼通知」「機器故障」の 5 つの印を並べる
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { ref } from 'vue'
import type { AlertMailKind, ApiAlertMailRecipient } from '~/utils/api'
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

/** 組ごとの一覧。キーは組の種類 (開発用のアルコール検知は `alcohol:dev`) */
type Lists = Partial<Record<AlertMailKind | 'alcohol:dev', ApiAlertMailRecipient[]>>
let lists: Lists = {}
function serve(next: Lists) {
  lists = next
  api.getAlertMailRecipients.mockImplementation(async (_scope: string, dev: boolean, kind: AlertMailKind) => ({
    group_exists: true,
    recipients: lists[dev ? 'alcohol:dev' : kind] ?? [],
  }))
}

async function mountIt(next: Lists = { 'alcohol': [rec()] }, scope: 'admin' | 'manager-device' = 'admin') {
  serve(next)
  const w = await mountSuspended(AlertMailManager, { props: { scope } })
  await flushPromises()
  return w
}
const $ = (w: Awaited<ReturnType<typeof mountIt>>, id: string) => w.find(`[data-testid="${id}"]`)
const checked = (w: Awaited<ReturnType<typeof mountIt>>, id: string) => ($(w, id).element as HTMLInputElement).checked

describe('AlertMailManager', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authUser.value = { email: 'm.tama.ramu@gmail.com' }
    api.setAlertMailMember.mockResolvedValue(undefined)
    api.addAlertMailRecipient.mockResolvedValue(rec({ id: 'r9' }))
    api.sendAlertMailTest.mockResolvedValue({ sent: 2, failed: 0 })
  })

  it('5 つの組を並行で引き、宛先 id で 1 行に束ねて 5 つの印を出す', async () => {
    const w = await mountIt({
      'alcohol': [rec(), rec({ id: 'r2', name: '佐藤', email: 's@example.test', member: false })],
      'tenko-anomaly': [rec({ member: false }), rec({ id: 'r2', name: '佐藤', email: 's@example.test', member: true })],
      'tenko-notice': [rec({ member: true }), rec({ id: 'r3', name: '鈴木', email: 'z@example.test', enabled: false })],
      'tenko-normal': [rec({ id: 'r2', name: '佐藤', email: 's@example.test', member: true })],
      'equipment-failure': [rec({ member: true })],
    })
    expect(api.getAlertMailRecipients).toHaveBeenCalledTimes(5)
    expect(api.getAlertMailRecipients).toHaveBeenCalledWith('admin', false, 'alcohol')
    expect(api.getAlertMailRecipients).toHaveBeenCalledWith('admin', false, 'tenko-anomaly')
    expect(api.getAlertMailRecipients).toHaveBeenCalledWith('admin', false, 'tenko-notice')
    expect(api.getAlertMailRecipients).toHaveBeenCalledWith('admin', false, 'tenko-normal')
    expect(api.getAlertMailRecipients).toHaveBeenCalledWith('admin', false, 'equipment-failure')
    expect(w.findAll('[data-testid="alert-mail-row"]')).toHaveLength(3)
    expect(checked(w, 'alert-mail-member-alcohol-r1')).toBe(true)
    expect(checked(w, 'alert-mail-member-tenko-anomaly-r1')).toBe(false)
    expect(checked(w, 'alert-mail-member-tenko-notice-r1')).toBe(true)
    expect(checked(w, 'alert-mail-member-alcohol-r2')).toBe(false)
    expect(checked(w, 'alert-mail-member-tenko-anomaly-r2')).toBe(true)
    expect(checked(w, 'alert-mail-member-tenko-normal-r2')).toBe(true)
    expect(checked(w, 'alert-mail-member-tenko-normal-r1')).toBe(false)
    expect(checked(w, 'alert-mail-member-equipment-failure-r1')).toBe(true)
    // 1 つの組にしか居ない宛先は、他の列は印なし
    expect(checked(w, 'alert-mail-member-alcohol-r3')).toBe(false)
    expect(w.text()).toContain('(無効)')
    // 見出しは 5 列
    expect(w.findAll('th').map(t => t.text())).toEqual(['名前', 'メール', 'アルコール検知', '点呼の異常', 'IT点呼通知', '通常点呼通知', '機器故障'])
  })

  it('各組の説明と人数を出す (無効の宛先は数えない)。テスト送信はアルコール検知の人数', async () => {
    const w = await mountIt({
      'alcohol': [rec(), rec({ id: 'r2', enabled: false })],
      'tenko-anomaly': [rec({ member: false })],
      'tenko-notice': [rec(), rec({ id: 'r2', member: true })],
    })
    expect($(w, 'alert-mail-note-alcohol').text()).toBe('アルコール検知(1 人): 測定でアルコールを検知したとき (吹き込みの写真付き)')
    expect($(w, 'alert-mail-note-tenko-anomaly').text()).toBe('点呼の異常(0 人): 予定の時刻を過ぎても点呼が終わらない・日常点検の異常・安全の判定で中断・遠隔点呼への切り替え・点呼の取消・安全運転判定の不合格')
    expect($(w, 'alert-mail-note-tenko-notice').text()).toBe('IT点呼通知(1 人): IT点呼・遠隔点呼の着信と判定の結果、毎朝の判定待ちのまとめ')
    expect($(w, 'alert-mail-note-tenko-normal').text()).toBe('通常点呼通知(0 人): 点呼が完了したとき (自動・遠隔・IT・通常の全区分)')
    expect($(w, 'alert-mail-note-equipment-failure').text()).toBe('機器故障(0 人): 機器の故障を記録したとき (端末からの自動の記録と、故障記録タブからの記録)')
    expect($(w, 'alert-mail-test').text()).toBe('アルコール検知のテスト送信 (1 人)')
  })

  it('運行管理者の画面は席の鍵で引く', async () => {
    await mountIt({}, 'manager-device')
    expect(api.getAlertMailRecipients).toHaveBeenCalledWith('manager-device', false, 'alcohol')
    expect(api.getAlertMailRecipients).toHaveBeenCalledWith('manager-device', false, 'tenko-notice')
  })

  it('宛先が 0 なら空の案内を出し、テスト送信は押せない', async () => {
    const w = await mountIt({})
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

  it('一覧のその他の失敗は汎用の文言 (どれか 1 つの組が取れなくても)', async () => {
    serve({ alcohol: [rec()] })
    api.getAlertMailRecipients.mockImplementation(async (_s: string, _d: boolean, kind: AlertMailKind) => {
      if (kind === 'tenko-notice') throw new Error('boom')
      return { group_exists: true, recipients: [] }
    })
    const w = await mountSuspended(AlertMailManager, { props: { scope: 'admin' } })
    await flushPromises()
    expect($(w, 'alert-mail-list-error').text()).toBe('宛先を取得できませんでした')
  })

  it.each([
    ['alcohol'],
    ['tenko-anomaly'],
    ['tenko-notice'],
    ['tenko-normal'],
    ['equipment-failure'],
  ] as [AlertMailKind][])('%s の印はその組の口へその場で保存する', async (kind) => {
    const w = await mountIt({ alcohol: [rec({ member: false })] }, 'manager-device')
    await $(w, `alert-mail-member-${kind}-r1`).setValue(true)
    await flushPromises()
    expect(api.setAlertMailMember).toHaveBeenCalledWith('manager-device', 'r1', true, false, kind)
    expect(checked(w, `alert-mail-member-${kind}-r1`)).toBe(true)
  })

  it('印を外すと人数も減る', async () => {
    const w = await mountIt({ 'tenko-notice': [rec()] })
    expect($(w, 'alert-mail-note-tenko-notice').text()).toContain('(1 人)')
    await $(w, 'alert-mail-member-tenko-notice-r1').setValue(false)
    await flushPromises()
    expect(api.setAlertMailMember).toHaveBeenCalledWith('admin', 'r1', false, false, 'tenko-notice')
    expect($(w, 'alert-mail-note-tenko-notice').text()).toContain('(0 人)')
  })

  it('保存に失敗したら印を戻して理由を出す', async () => {
    api.setAlertMailMember.mockRejectedValue(new Error('x'))
    const w = await mountIt({ 'tenko-anomaly': [rec({ member: true })] })
    await $(w, 'alert-mail-member-tenko-anomaly-r1').setValue(false)
    await flushPromises()
    expect(checked(w, 'alert-mail-member-tenko-anomaly-r1')).toBe(true)
    expect($(w, 'alert-mail-save-error').text()).toBe('保存できませんでした')
  })

  it('名前・メールの形・1 つ以上の印がそろうまで追加は押せない (既定はアルコール検知だけ)', async () => {
    const w = await mountIt()
    expect(checked(w, 'alert-mail-new-alcohol')).toBe(true)
    expect(checked(w, 'alert-mail-new-tenko-anomaly')).toBe(false)
    expect(checked(w, 'alert-mail-new-tenko-notice')).toBe(false)
    expect(checked(w, 'alert-mail-new-tenko-normal')).toBe(false)
    expect(checked(w, 'alert-mail-new-equipment-failure')).toBe(false)
    expect($(w, 'alert-mail-add').attributes('disabled')).toBeDefined()
    await $(w, 'alert-mail-new-name').setValue(' 佐藤 ')
    await $(w, 'alert-mail-new-email').setValue('not-mail')
    expect($(w, 'alert-mail-add').attributes('disabled')).toBeDefined()
    await $(w, 'alert-mail-new-email').setValue(' sato@example.test ')
    expect($(w, 'alert-mail-add').attributes('disabled')).toBeUndefined()
    await $(w, 'alert-mail-new-alcohol').setValue(false)
    expect($(w, 'alert-mail-add').attributes('disabled')).toBeDefined()
  })

  it('追加は最初に選んだ組へ足し、残りの組にはその宛先を入れる。済んだら欄を戻して読み直す', async () => {
    const w = await mountIt()
    await $(w, 'alert-mail-new-name').setValue(' 佐藤 ')
    await $(w, 'alert-mail-new-email').setValue(' sato@example.test ')
    await $(w, 'alert-mail-new-alcohol').setValue(false)
    await $(w, 'alert-mail-new-tenko-anomaly').setValue(true)
    await $(w, 'alert-mail-new-tenko-notice').setValue(true)
    await $(w, 'alert-mail-new-equipment-failure').setValue(true)
    await $(w, 'alert-mail-add').trigger('click')
    await flushPromises()
    expect(api.addAlertMailRecipient).toHaveBeenCalledTimes(1)
    expect(api.addAlertMailRecipient).toHaveBeenCalledWith('admin', { name: '佐藤', email: 'sato@example.test' }, false, 'tenko-anomaly')
    expect(api.setAlertMailMember).toHaveBeenCalledTimes(2)
    expect(api.setAlertMailMember).toHaveBeenCalledWith('admin', 'r9', true, false, 'tenko-notice')
    expect(api.setAlertMailMember).toHaveBeenCalledWith('admin', 'r9', true, false, 'equipment-failure')
    expect(api.getAlertMailRecipients).toHaveBeenCalledTimes(10)
    expect(($(w, 'alert-mail-new-name').element as HTMLInputElement).value).toBe('')
    expect(checked(w, 'alert-mail-new-alcohol')).toBe(true)
    expect(checked(w, 'alert-mail-new-tenko-notice')).toBe(false)
    expect(checked(w, 'alert-mail-new-equipment-failure')).toBe(false)
  })

  it('Enter でも追加でき、押せない状態の Enter は何もしない', async () => {
    const w = await mountIt()
    await $(w, 'alert-mail-new-email').trigger('keyup.enter')
    expect(api.addAlertMailRecipient).not.toHaveBeenCalled()
    await $(w, 'alert-mail-new-name').setValue('佐藤')
    await $(w, 'alert-mail-new-email').setValue('sato@example.test')
    await $(w, 'alert-mail-new-email').trigger('keyup.enter')
    await flushPromises()
    expect(api.addAlertMailRecipient).toHaveBeenCalledWith('admin', { name: '佐藤', email: 'sato@example.test' }, false, 'alcohol')
    expect(api.setAlertMailMember).not.toHaveBeenCalled()
  })

  it('追加の失敗: 形の不正 (400) は専用の文言、それ以外は汎用。欄は残す', async () => {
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
    expect(($(w, 'alert-mail-new-name').element as HTMLInputElement).value).toBe('佐藤')
  })

  it('残りの組へ入れるのに失敗したら理由を出し、足せたところまでを読み直して出す', async () => {
    const w = await mountIt()
    await $(w, 'alert-mail-new-name').setValue('佐藤')
    await $(w, 'alert-mail-new-email').setValue('sato@example.test')
    await $(w, 'alert-mail-new-tenko-notice').setValue(true)
    api.setAlertMailMember.mockRejectedValueOnce(failure(403))
    serve({ alcohol: [rec(), rec({ id: 'r9', name: '佐藤', email: 'sato@example.test' })] })
    await $(w, 'alert-mail-add').trigger('click')
    await flushPromises()
    expect($(w, 'alert-mail-save-error').text()).toBe('この画面からは変更できません (権限がありません)')
    expect(w.findAll('[data-testid="alert-mail-row"]')).toHaveLength(2)
    expect(checked(w, 'alert-mail-member-alcohol-r9')).toBe(true)
    expect(checked(w, 'alert-mail-member-tenko-notice-r9')).toBe(false)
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

  it('「開発用」はアルコール検知の列だけを開発用の組に切り替え、他の列は本番の組のまま', async () => {
    const w = await mountIt({
      'alcohol': [rec({ member: false })],
      'alcohol:dev': [rec({ id: 'd1', name: '開発', email: 'd@example.test', member: false })],
      'tenko-notice': [rec({ member: true })],
    })
    // 同じ側を押しても引き直さない
    await $(w, 'alert-mail-prod').trigger('click')
    expect(api.getAlertMailRecipients).toHaveBeenCalledTimes(5)

    await $(w, 'alert-mail-dev').trigger('click')
    await flushPromises()
    expect(api.getAlertMailRecipients).toHaveBeenCalledWith('admin', true, 'alcohol')
    expect(api.getAlertMailRecipients).toHaveBeenLastCalledWith('admin', false, 'equipment-failure')
    for (const kind of ['tenko-anomaly', 'tenko-notice', 'tenko-normal', 'equipment-failure']) {
      expect(api.getAlertMailRecipients).not.toHaveBeenCalledWith('admin', true, kind)
    }
    expect(w.findAll('th').map(t => t.text())).toContain('アルコール検知 (開発用)')
    expect($(w, 'alert-mail-note-alcohol').text()).toContain('開発用の端末で検知したときだけ')
    // IT点呼通知の列は本番の組のまま
    expect(checked(w, 'alert-mail-member-tenko-notice-r1')).toBe(true)

    await $(w, 'alert-mail-member-alcohol-d1').setValue(true)
    await flushPromises()
    expect(api.setAlertMailMember).toHaveBeenLastCalledWith('admin', 'd1', true, true, 'alcohol')
    await $(w, 'alert-mail-member-tenko-anomaly-d1').setValue(true)
    await flushPromises()
    expect(api.setAlertMailMember).toHaveBeenLastCalledWith('admin', 'd1', true, false, 'tenko-anomaly')

    // 追加のあとの読み直しでは、開発用の組に印が入っている
    lists['alcohol:dev'] = [rec({ id: 'd1', name: '開発', email: 'd@example.test', member: true })]
    await $(w, 'alert-mail-new-name').setValue('開発')
    await $(w, 'alert-mail-new-email').setValue('dev@example.test')
    await $(w, 'alert-mail-new-tenko-notice').setValue(true)
    await $(w, 'alert-mail-add').trigger('click')
    await flushPromises()
    expect(api.addAlertMailRecipient).toHaveBeenCalledWith('admin', { name: '開発', email: 'dev@example.test' }, true, 'alcohol')
    expect(api.setAlertMailMember).toHaveBeenLastCalledWith('admin', 'r9', true, false, 'tenko-notice')

    await $(w, 'alert-mail-test').trigger('click')
    await flushPromises()
    expect(api.sendAlertMailTest).toHaveBeenCalledWith('admin', true)

    // 本番へ戻すと結果の表示を消して本番の組を引き直す
    await $(w, 'alert-mail-prod').trigger('click')
    expect($(w, 'alert-mail-test-result').exists()).toBe(false)
    await flushPromises()
    expect(w.findAll('th').map(t => t.text())).toContain('アルコール検知')
    expect(api.getAlertMailRecipients).toHaveBeenCalledTimes(20)
  })

  it('開発に関わる人でなければ「本番 / 開発用」は出さず、本番の組だけを扱う', async () => {
    authUser.value = { email: 'someone@example.test' }
    const w = await mountIt()
    expect($(w, 'alert-mail-env').exists()).toBe(false)
    expect(api.getAlertMailRecipients).not.toHaveBeenCalledWith('admin', true, 'alcohol')
  })

  it('ログインの無い画面 (席の鍵だけ) でも出さない', async () => {
    authUser.value = null
    const w = await mountIt({ alcohol: [rec()] }, 'manager-device')
    expect($(w, 'alert-mail-env').exists()).toBe(false)
  })

  it('開発用を見ている途中でログインが外れたら本番の組へ戻す', async () => {
    const w = await mountIt()
    await $(w, 'alert-mail-dev').trigger('click')
    await flushPromises()
    expect(api.getAlertMailRecipients).toHaveBeenCalledWith('admin', true, 'alcohol')
    authUser.value = null
    await flushPromises()
    expect($(w, 'alert-mail-env').exists()).toBe(false)
    expect(api.getAlertMailRecipients).toHaveBeenCalledTimes(15)
    expect(api.getAlertMailRecipients.mock.calls.slice(10).every(c => c[1] === false)).toBe(true)
  })
})
