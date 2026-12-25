// LINE WORKS の知らせの宛先 (システム管理者・運行管理者の画面のタブ「LINE WORKS 通知」)。名前の無い着信 (既定) と不具合報告 (システム管理者の画面だけ)
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { ApiLineworksNoticeRecipient } from '~/utils/api'
import LineworksNoticeManager from '~/components/LineworksNoticeManager.vue'

const api = vi.hoisted(() => ({
  getLineworksNotice: vi.fn(),
  getLineworksNoticeCandidates: vi.fn(),
  setLineworksNoticeMember: vi.fn(),
}))
vi.mock('~/utils/api', async importOriginal => ({
  ...(await importOriginal<typeof import('~/utils/api')>()),
  ...api,
}))

function rec(over: Partial<ApiLineworksNoticeRecipient> = {}): ApiLineworksNoticeRecipient {
  return { lineworks_user_id: 'u1', name: '山田', member: true, enabled: true, ...over }
}
const failure = (status: number, body = 'x') => Object.assign(new Error(`API エラー (${status}): ${body}`), { status })

async function mountIt(recipients: ApiLineworksNoticeRecipient[] = [rec()], scope: 'admin' | 'manager-device' = 'admin', bot = true) {
  api.getLineworksNotice.mockResolvedValue({ bot, recipients })
  const w = await mountSuspended(LineworksNoticeManager, { props: { scope } })
  await flushPromises()
  return w
}
type Wrapper = Awaited<ReturnType<typeof mountIt>>
const $ = (w: Wrapper, id: string) => w.find(`[data-testid="lineworks-notice-${id}"]`)
const checked = (w: Wrapper, id: string) => ($(w, `member-${id}`).element as HTMLInputElement).checked
const candidateNames = (w: Wrapper) => w.findAll('[data-testid="lineworks-notice-candidate"]').map(c => c.text())

async function pick(w: Wrapper) {
  await $(w, 'pick').trigger('click')
  await flushPromises()
}

describe('LineworksNoticeManager', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    api.setLineworksNoticeMember.mockResolvedValue(undefined)
    api.getLineworksNoticeCandidates.mockResolvedValue({
      users: [{ user_id: 'u1', user_name: '山田' }, { user_id: 'u2', user_name: '佐藤 花子' }, { user_id: 'u3', user_name: 'Suzuki' }],
    })
  })

  it('★ 開いただけでは一覧を引くだけで、候補を取らず何も保存しない', async () => {
    const w = await mountIt([rec(), rec({ lineworks_user_id: 'u2', name: '佐藤', member: false, enabled: false })], 'manager-device')
    expect(api.getLineworksNotice).toHaveBeenCalledExactlyOnceWith('manager-device', 'phone-unnamed')
    expect(api.getLineworksNoticeCandidates).not.toHaveBeenCalled()
    expect(api.setLineworksNoticeMember).not.toHaveBeenCalled()
    expect(w.text()).toContain('名前の無い着信')
    expect(w.text()).toContain('着信のたびに届きます。電話帳に登録した番号は届きません')
    expect(w.findAll('[data-testid="lineworks-notice-row"]').map(r => r.text())).toEqual(['山田', '佐藤(無効)'])
    expect([checked(w, 'u1'), checked(w, 'u2')]).toEqual([true, false])
    expect($(w, 'nobody').exists()).toBe(false)
  })

  it('不具合報告: 見出しと説明を替え、一覧・保存・候補をそのグループで引く', async () => {
    api.getLineworksNotice.mockResolvedValue({ bot: true, recipients: [rec()] })
    const w = await mountSuspended(LineworksNoticeManager, { props: { scope: 'admin', group: 'bug-report' } })
    await flushPromises()
    expect(api.getLineworksNotice).toHaveBeenCalledExactlyOnceWith('admin', 'bug-report')
    expect(w.find('[data-testid="lineworks-notice"]').attributes('data-group')).toBe('bug-report')
    expect(w.text()).toContain('不具合報告')
    expect(w.text()).toContain('alc の画面の「報告 システム管理者」の報告が、ここに入れた人と報告者のグループ「alc報告 ○○」に LINE WORKS で届きます。')
    expect(w.text()).not.toContain('名前の無い着信')
    await $(w, 'member-u1').setValue(false)
    await flushPromises()
    expect(api.setLineworksNoticeMember).toHaveBeenCalledExactlyOnceWith('admin', { lineworks_user_id: 'u1', name: '山田', member: false }, 'bug-report')
    await pick(w)
    expect(api.getLineworksNoticeCandidates).toHaveBeenCalledExactlyOnceWith('admin', 'bug-report')
  })

  it('点呼簿の振り分け: 席の鍵でそのグループを引き、誰も居ない間の届き先を出す', async () => {
    api.getLineworksNotice.mockResolvedValue({ bot: true, recipients: [rec({ member: false })] })
    const w = await mountSuspended(LineworksNoticeManager, { props: { scope: 'manager-device', group: 'tenko-sheet' } })
    await flushPromises()
    expect(api.getLineworksNotice).toHaveBeenCalledExactlyOnceWith('manager-device', 'tenko-sheet')
    expect(w.text()).toContain('点呼簿の振り分け')
    expect($(w, 'nobody').text()).toBe('誰も選んでいない間は、「名前の無い着信」の宛先に届きます')
  })

  it('bot が無ければその旨だけを出す', async () => {
    const w = await mountIt([rec()], 'admin', false)
    expect(w.text()).toBe('LINE WORKS の bot が設定されていません')
  })

  it.each([
    ['宛先が無い', []],
    ['全員外れている', [rec({ member: false })]],
    ['入っている人が無効', [rec({ enabled: false })]],
  ])('%s → 「誰にも届きません」', async (_name, recipients) => {
    const w = await mountIt(recipients)
    expect($(w, 'nobody').text()).toBe('誰にも届きません')
  })

  it('印を外すとその場で保存し、0 人になれば「誰にも届きません」', async () => {
    const w = await mountIt()
    await $(w, 'member-u1').setValue(false)
    await flushPromises()
    expect(api.setLineworksNoticeMember).toHaveBeenCalledExactlyOnceWith('admin', { lineworks_user_id: 'u1', name: '山田', member: false }, 'phone-unnamed')
    expect($(w, 'nobody').exists()).toBe(true)
    expect($(w, 'member-u1').attributes('disabled')).toBeUndefined()
  })

  it.each([
    [500, '保存できませんでした'],
    [403, 'この画面からは変更できません (権限がありません)'],
  ])('保存の失敗 (%i) は印を戻して理由を出す', async (status, message) => {
    const w = await mountIt()
    api.setLineworksNoticeMember.mockRejectedValue(failure(status))
    await $(w, 'member-u1').setValue(false)
    await flushPromises()
    expect(checked(w, 'u1')).toBe(true)
    expect($(w, 'save-error').text()).toBe(message)
  })

  it('一覧の失敗は理由だけを出す', async () => {
    api.getLineworksNotice.mockRejectedValue(failure(500))
    const w = await mountSuspended(LineworksNoticeManager, { props: { scope: 'admin' } })
    await flushPromises()
    expect(w.text()).toBe('宛先を取得できませんでした')
  })

  it('人を足す: 入っている人を除いた候補を名前で絞り込み、選ぶと保存して一覧を引き直す', async () => {
    const w = await mountIt()
    await pick(w)
    expect(api.getLineworksNoticeCandidates).toHaveBeenCalledExactlyOnceWith('admin', 'phone-unnamed')
    expect(candidateNames(w)).toEqual(['佐藤 花子', 'Suzuki'])
    await $(w, 'filter').setValue('suzu')
    expect(candidateNames(w)).toEqual(['Suzuki'])
    await $(w, 'filter').setValue('居ない')
    expect($(w, 'candidates-empty').exists()).toBe(true)
    await $(w, 'filter').setValue('佐藤花')

    api.getLineworksNotice.mockResolvedValue({ bot: true, recipients: [rec(), rec({ lineworks_user_id: 'u2', name: '佐藤 花子' })] })
    await $(w, 'candidate').trigger('click')
    await flushPromises()
    expect(api.setLineworksNoticeMember).toHaveBeenCalledExactlyOnceWith('admin', { lineworks_user_id: 'u2', name: '佐藤 花子', member: true }, 'phone-unnamed')
    expect(checked(w, 'u2')).toBe(true)
    expect(candidateNames(w)).toEqual([])

    // 閉じるときは候補を取らない
    await pick(w)
    expect($(w, 'filter').exists()).toBe(false)
    expect(api.getLineworksNoticeCandidates).toHaveBeenCalledTimes(1)
  })

  it('足せなければ理由を出し、一覧は引き直さない', async () => {
    const w = await mountIt()
    await pick(w)
    api.setLineworksNoticeMember.mockRejectedValue(failure(500))
    await $(w, 'candidate').trigger('click')
    await flushPromises()
    expect($(w, 'save-error').text()).toBe('保存できませんでした')
    expect(api.getLineworksNotice).toHaveBeenCalledTimes(1)
  })

  it('候補を取っている間はその旨を出す', async () => {
    api.getLineworksNoticeCandidates.mockReturnValue(new Promise(() => {}))
    const w = await mountIt()
    await pick(w)
    expect($(w, 'candidates-loading').exists()).toBe(true)
  })

  it.each([
    ['権限 (scope) が無い', failure(403, '{"error":"missing_scope","scope":"directory.read"}'), 'メンバーを読む権限 (scope) が無い'],
    ['席の鍵で断られた', failure(403), '権限がありません'],
    ['上流の失敗', failure(502), 'LINE WORKS のメンバーを取得できませんでした'],
    ['Error でない失敗', 'x', 'LINE WORKS のメンバーを取得できませんでした'],
  ])('候補の失敗: %s', async (_name, error, message) => {
    api.getLineworksNoticeCandidates.mockRejectedValue(error)
    const w = await mountIt()
    await pick(w)
    expect($(w, 'candidates-error').text()).toContain(message)
    expect($(w, 'filter').exists()).toBe(false)
  })
})
