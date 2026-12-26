import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'

// 点呼受付の席の運行管理者を社員番号で登録する入口 (キーパッド + 「登録」「顔認証で登録」)。
// 顔認証そのもの (FaceIdentityOption) は差し替え、番号で引く → 顔認証を出す → 一致で verified、の流れを見る

const getEmployeeByCodeMock = vi.fn()
vi.mock('~/utils/api', async importOriginal => ({
  ...(await importOriginal<typeof import('~/utils/api')>()),
  getEmployeeByCode: (...args: unknown[]) => getEmployeeByCodeMock(...args),
}))

import ItTenkoManagerCodeEntry from '~/components/ItTenkoManagerCodeEntry.vue'

const FaceOptionStub = {
  name: 'FaceIdentityOption',
  props: { employee: Object, logContext: Object, label: String, backLabel: String, auto: Boolean },
  emits: ['verified', 'back', 'active'],
  template: '<div data-testid="face-option-stub" />',
}

// 従業員はすべて合成値
const MANAGER = { id: 'mgr-1', code: '001', name: '点呼 次郎', role: ['manager'], face_approval_status: 'approved' }
const DRIVER = { id: 'emp-1', code: '003', name: '山田 太郎', role: ['driver'] }

/** 番号の照会の予約を次のテストへ持ち越さないよう、テストの終わりに外す */
const mounted: { unmount: () => void }[] = []

async function mountEntry(props: Record<string, unknown> = {}) {
  const w = await mountSuspended(ItTenkoManagerCodeEntry, { props, global: { stubs: { FaceIdentityOption: FaceOptionStub } } })
  mounted.push(w)
  return w
}

type Entry = Awaited<ReturnType<typeof mountEntry>>

async function settle(w: Entry) {
  await new Promise(resolve => setTimeout(resolve, 0))
  await w.vm.$nextTick()
}

/** 番号を打ってから引きに行くまで (300ms) + 余裕 */
const LOOKUP_WAIT = 350

function wait(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function type(w: Entry, code: string) {
  for (const c of code) await w.find(`[data-key="${c}"]`).trigger('click')
}

describe('ItTenkoManagerCodeEntry', () => {
  beforeEach(() => {
    getEmployeeByCodeMock.mockReset()
  })

  afterEach(() => {
    for (const w of mounted.splice(0)) {
      try { w.unmount() }
      catch { /* テストの中で外した */ }
    }
  })

  it('番号が空なら 2 つのボタンとも押せない。打つと押せ、「登録」は番号を submit で渡す', async () => {
    const w = await mountEntry({ submitLabel: '次へ' })
    const submit = w.find('[data-testid="it-manager-code-submit"]')
    const face = w.find('[data-testid="it-manager-face-start"]')
    expect(submit.text()).toBe('次へ')
    expect(face.text()).toBe('顔認証で登録')
    expect(submit.attributes('disabled')).toBeDefined()
    expect(face.attributes('disabled')).toBeDefined()
    await type(w, '001')
    expect(w.emitted('update:modelValue')!.at(-1)).toEqual(['001'])
    await w.setProps({ modelValue: '001' })
    await submit.trigger('click')
    expect(w.emitted('submit')).toEqual([['001']])
    expect(getEmployeeByCodeMock).not.toHaveBeenCalled()
  })

  it('★ biometricOnly (遠隔点呼の確認) では社員番号だけのボタンを出さず、顔認証の文言を「確かめる」にする', async () => {
    const w = await mountEntry({ biometricOnly: true, employees: [MANAGER] })
    expect(w.find('[data-testid="it-manager-code-submit"]').exists()).toBe(false)
    expect(w.find('[data-testid="it-manager-face-start"]').text()).toBe('顔認証で確かめる')
    await w.find('[data-testid="it-manager-face-pick"]').trigger('click')
    expect(w.findComponent(FaceOptionStub).props('label')).toBe('点呼 次郎さんとして顔認証で確かめる')
  })

  it('disabled の間は番号があっても押せない', async () => {
    const w = await mountEntry({ modelValue: '001', disabled: true })
    expect(w.find('[data-testid="it-manager-code-submit"]').attributes('disabled')).toBeDefined()
    expect(w.find('[data-testid="it-manager-face-start"]').attributes('disabled')).toBeDefined()
  })

  it('★ 番号を打つと 300ms 後に席の鍵の口で引き、運行管理者で顔が承認済みなら「顔認証で登録」を押せる。押すと引き直さずに顔認証 (auto) を出し、一致で verified と番号を消す', async () => {
    let resolve!: (v: unknown) => void
    getEmployeeByCodeMock.mockReturnValue(new Promise((r) => { resolve = r }))
    const w = await mountEntry({ modelValue: ' 001 ' })
    const start = () => w.find('[data-testid="it-manager-face-start"]')
    // 引いている間は「確認中…」で押せない (打っている途中では引かない)
    expect(start().text()).toBe('確認中…')
    expect(start().attributes('disabled')).toBeDefined()
    await wait(100)
    expect(getEmployeeByCodeMock).not.toHaveBeenCalled()
    await wait(LOOKUP_WAIT - 100)
    expect(getEmployeeByCodeMock).toHaveBeenCalledWith('001', 'manager-device')
    resolve(MANAGER)
    await settle(w)
    expect(start().text()).toBe('顔認証で登録')
    expect(start().attributes('disabled')).toBeUndefined()
    expect(w.find('[data-testid="it-manager-face-lookup-error"]').exists()).toBe(false)

    await start().trigger('click')
    await settle(w)
    expect(getEmployeeByCodeMock).toHaveBeenCalledTimes(1)
    expect(w.find('[data-key="1"]').exists()).toBe(false)
    expect(w.find('[data-testid="it-manager-face-name"]').text()).toContain('点呼 次郎')
    const face = w.findComponent(FaceOptionStub)
    expect(face.props()).toMatchObject({
      employee: MANAGER,
      logContext: { screen: 'it-tenko', scope: 'manager-device' },
      label: '点呼 次郎さんとして顔認証で登録',
      backLabel: 'キーパッドに戻る',
      auto: true,
    })
    expect(w.emitted('active')).toEqual([[true]])

    face.vm.$emit('verified', { verified: true, similarity: 0.9, method: 'face' }, MANAGER)
    await settle(w)
    expect(w.emitted('verified')).toEqual([[MANAGER]])
    expect(w.emitted('update:modelValue')!.at(-1)).toEqual([''])
    expect(w.emitted('active')).toEqual([[true], [false]])
    expect(w.find('[data-key="1"]').exists()).toBe(true)
  })

  it.each([
    ['顔が未登録', { ...MANAGER, face_approval_status: undefined }, '点呼 次郎さん: 顔データが未登録です'],
    ['顔が審査中', { ...MANAGER, face_approval_status: 'pending' }, '点呼 次郎さん: 顔データは承認待ちです。管理者に承認を依頼してください'],
    ['顔が却下', { ...MANAGER, face_approval_status: 'rejected' }, '点呼 次郎さん: 顔データが却下されています。再登録してください'],
    ['権限が無い', DRIVER, '山田 太郎さんには運行管理者の権限がありません'],
  ])('★ %s なら「顔認証で登録」を押せず、ボタンの下に理由を出す (「番号で登録」は押せる)', async (_n, emp, reason) => {
    getEmployeeByCodeMock.mockResolvedValue(emp)
    const w = await mountEntry({ modelValue: '001' })
    await wait(LOOKUP_WAIT)
    await settle(w)
    expect(w.find('[data-testid="it-manager-face-start"]').attributes('disabled')).toBeDefined()
    expect(w.find('[data-testid="it-manager-face-lookup-error"]').text()).toBe(reason)
    expect(w.find('[data-testid="it-manager-code-submit"]').attributes('disabled')).toBeUndefined()
    expect(w.findComponent(FaceOptionStub).exists()).toBe(false)
  })

  it('見つからなければ番号入りの理由を出して押せない', async () => {
    getEmployeeByCodeMock.mockRejectedValue(Object.assign(new Error('not found'), { status: 404 }))
    const w = await mountEntry({ modelValue: '003' })
    await wait(LOOKUP_WAIT)
    await settle(w)
    expect(w.find('[data-testid="it-manager-face-start"]').attributes('disabled')).toBeDefined()
    expect(w.find('[data-testid="it-manager-face-lookup-error"]').text()).toContain('003')
  })

  it('★ 番号が変わったら打ち直した番号で引き直し、古い番号の結果は捨てる。消したら何も出さない', async () => {
    let resolveOld!: (v: unknown) => void
    getEmployeeByCodeMock
      .mockReturnValueOnce(new Promise((r) => { resolveOld = r }))
      .mockResolvedValueOnce(MANAGER)
    const w = await mountEntry({ modelValue: '003' })
    await wait(LOOKUP_WAIT)
    // 引いている途中で番号を打ち直す
    await w.setProps({ modelValue: '001' })
    await wait(50)
    await w.setProps({ modelValue: '0012' })
    await w.setProps({ modelValue: '001' })
    await wait(LOOKUP_WAIT)
    resolveOld(DRIVER)
    await settle(w)
    expect(getEmployeeByCodeMock.mock.calls).toEqual([['003', 'manager-device'], ['001', 'manager-device']])
    expect(w.find('[data-testid="it-manager-face-lookup-error"]').exists()).toBe(false)
    expect(w.find('[data-testid="it-manager-face-start"]').attributes('disabled')).toBeUndefined()

    await w.setProps({ modelValue: '' })
    await wait(LOOKUP_WAIT)
    expect(getEmployeeByCodeMock).toHaveBeenCalledTimes(2)
    expect(w.find('[data-testid="it-manager-face-start"]').text()).toBe('顔認証で登録')
    expect(w.find('[data-testid="it-manager-face-start"]').attributes('disabled')).toBeDefined()
  })

  it('顔認証の「キーパッドに戻る」と「番号を打ち直す」でキーパッドに戻る (番号は残す)', async () => {
    getEmployeeByCodeMock.mockResolvedValue(MANAGER)
    const w = await mountEntry({ modelValue: '001' })
    await wait(LOOKUP_WAIT)
    await settle(w)
    await w.find('[data-testid="it-manager-face-start"]').trigger('click')
    await settle(w)
    w.findComponent(FaceOptionStub).vm.$emit('back')
    await settle(w)
    expect(w.find('[data-key="1"]').exists()).toBe(true)
    expect(w.emitted('active')).toEqual([[true], [false]])

    await w.find('[data-testid="it-manager-face-start"]').trigger('click')
    await settle(w)
    await w.find('[data-testid="it-manager-face-cancel"]').trigger('click')
    await settle(w)
    expect(w.find('[data-key="1"]').exists()).toBe(true)
    expect(w.emitted('active')).toEqual([[true], [false], [true], [false]])
    expect(w.emitted('update:modelValue')).toBeUndefined()
    expect(getEmployeeByCodeMock).toHaveBeenCalledTimes(1)
  })

  it('★ 一致したら verified より先に active=false を出す (親は verified ですぐこの部品を外すので、後では届かない)', async () => {
    getEmployeeByCodeMock.mockResolvedValue(MANAGER)
    const order: string[] = []
    const w = await mountEntry({
      modelValue: '001',
      onActive: (on: boolean) => order.push(`active=${on}`),
      onVerified: () => order.push('verified'),
    })
    await wait(LOOKUP_WAIT)
    await settle(w)
    await w.find('[data-testid="it-manager-face-start"]').trigger('click')
    await settle(w)
    w.findComponent(FaceOptionStub).vm.$emit('verified', { verified: true, similarity: 0.9, method: 'face' }, MANAGER)
    expect(order).toEqual(['active=true', 'active=false', 'verified'])
  })

  it('顔認証を出したまま外されたら active=false を出す。出していなければ何も出さない。引く前に外したら引かない', async () => {
    getEmployeeByCodeMock.mockResolvedValue(MANAGER)
    const w = await mountEntry({ modelValue: '001' })
    await wait(LOOKUP_WAIT)
    await settle(w)
    await w.find('[data-testid="it-manager-face-start"]').trigger('click')
    await settle(w)
    expect(w.emitted('active')).toEqual([[true]])
    w.unmount()
    // test-utils は外したときに記録を取り直すので、最後の 1 件だけを見る
    expect(w.emitted('active')!.at(-1)).toEqual([false])

    const idle = await mountEntry({ modelValue: '002' })
    idle.unmount()
    await wait(LOOKUP_WAIT)
    expect(idle.emitted('active')).toBeUndefined()
    expect(getEmployeeByCodeMock).toHaveBeenCalledTimes(1)
  })
  describe('顔認証で選ぶ (キーパッドの横の一覧)', () => {
    const today = new Date().toLocaleDateString('sv-SE')
    const d = new Date()
    d.setDate(d.getDate() - 1)
    const yesterday = d.toLocaleDateString('sv-SE')
    const approved = { face_approval_status: 'approved' }
    // 従業員はすべて合成値
    const LIST = [
      { id: 'm-10', code: '10', name: '十番 管理', role: ['manager'], ...approved },
      { id: 'm-nocode', name: '番号なし 管理', role: ['admin'], ...approved },
      { id: 'm-2', code: '2', name: '二番 管理', role: ['admin'], ...approved },
      { id: 'm-today', code: '5', name: '今日退職 管理', role: ['manager'], retire_date: today, ...approved },
      { id: 'm-retired', code: '6', name: '退職済 管理', role: ['manager'], retire_date: yesterday, ...approved },
      { id: 'd-1', code: '3', name: '乗務員 だけ', role: ['driver'], ...approved },
      { id: 'm-none', code: '4', name: '顔未登録 管理', role: ['manager'] },
      { id: 'm-pending', code: '7', name: '審査中 管理', role: ['manager'], face_approval_status: 'pending' },
      { id: 'm-nocode2', name: '番号なし2 管理', role: ['manager'], ...approved },
    ]

    const picks = (w: Entry) => w.findAll('[data-testid="it-manager-face-pick"]')

    it('★ 判定ができて顔が承認済みの在籍者だけを番号順 (番号の無い人は後ろ) に出す。driver だけ・未登録・審査中・退職日を過ぎた人は出ない (退職日が今日なら出る)', async () => {
      const w = await mountEntry({ employees: LIST })
      expect(w.find('[data-testid="it-manager-face-list"]').text()).toContain('顔認証で選ぶ')
      expect(picks(w).map(b => b.findAll('span').map(s => s.text()))).toEqual([
        ['二番 管理', '2'],
        ['今日退職 管理', '5'],
        ['十番 管理', '10'],
        ['番号なし 管理', ''],
        ['番号なし2 管理', ''],
      ])
    })

    it('★ 押すと番号を引かずにその人で顔認証を出し、一致で verified にその社員を渡す', async () => {
      const w = await mountEntry({ employees: LIST })
      await picks(w)[0]!.trigger('click')
      await settle(w)
      expect(getEmployeeByCodeMock).not.toHaveBeenCalled()
      expect(w.find('[data-testid="it-manager-face-name"]').text()).toContain('二番 管理')
      const face = w.findComponent(FaceOptionStub)
      expect(face.props()).toMatchObject({ employee: LIST[2], auto: true, label: '二番 管理さんとして顔認証で登録' })
      expect(w.emitted('active')).toEqual([[true]])
      face.vm.$emit('verified', { verified: true, similarity: 0.9, method: 'face' }, LIST[2])
      await settle(w)
      expect(w.emitted('verified')).toEqual([[LIST[2]]])
      expect(w.emitted('active')).toEqual([[true], [false]])
    })

    it('取れなかった (null) ・0 人・読み込み中はそれぞれ 1 行出し、キーパッドの 2 つのボタンはそのまま使える', async () => {
      const failed = await mountEntry({ employees: null, modelValue: '001' })
      expect(failed.find('[data-testid="it-manager-face-list-error"]').text()).toBe('運行管理者の一覧を取れませんでした')
      expect(picks(failed)).toHaveLength(0)
      expect(failed.find('[data-testid="it-manager-code-submit"]').attributes('disabled')).toBeUndefined()
      expect(failed.find('[data-key="1"]').exists()).toBe(true)

      const empty = await mountEntry({ employees: [LIST[5]] })
      expect(empty.find('[data-testid="it-manager-face-list-empty"]').text()).toBe('顔認証が登録済みの運行管理者はいません')
      expect(picks(empty)).toHaveLength(0)

      const loading = await mountEntry()
      expect(loading.find('[data-testid="it-manager-face-list"]').text()).toContain('読み込み中…')
      expect(loading.find('[data-testid="it-manager-face-list-error"]').exists()).toBe(false)
      expect(loading.find('[data-testid="it-manager-face-list-empty"]').exists()).toBe(false)
    })

    it('disabled の間は一覧のボタンも押せない', async () => {
      const w = await mountEntry({ employees: LIST, disabled: true })
      expect(picks(w).length).toBeGreaterThan(0)
      for (const b of picks(w)) expect(b.attributes('disabled')).toBeDefined()
      await picks(w)[0]!.trigger('click')
      await settle(w)
      expect(w.findComponent(FaceOptionStub).exists()).toBe(false)
    })
  })
})
