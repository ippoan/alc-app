import { describe, it, expect, vi, beforeEach } from 'vitest'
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

async function mountEntry(props: Record<string, unknown> = {}) {
  return mountSuspended(ItTenkoManagerCodeEntry, { props, global: { stubs: { FaceIdentityOption: FaceOptionStub } } })
}

type Entry = Awaited<ReturnType<typeof mountEntry>>

async function settle(w: Entry) {
  await new Promise(resolve => setTimeout(resolve, 0))
  await w.vm.$nextTick()
}

async function type(w: Entry, code: string) {
  for (const c of code) await w.find(`[data-key="${c}"]`).trigger('click')
}

describe('ItTenkoManagerCodeEntry', () => {
  beforeEach(() => {
    getEmployeeByCodeMock.mockReset()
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

  it('disabled の間は番号があっても押せない', async () => {
    const w = await mountEntry({ modelValue: '001', disabled: true })
    expect(w.find('[data-testid="it-manager-code-submit"]').attributes('disabled')).toBeDefined()
    expect(w.find('[data-testid="it-manager-face-start"]').attributes('disabled')).toBeDefined()
  })

  it('★ 「顔認証で登録」: 席の鍵の口で引き、運行管理者なら顔認証 (auto) を出す。一致で verified と番号を消す', async () => {
    let resolve!: (v: unknown) => void
    getEmployeeByCodeMock.mockReturnValue(new Promise((r) => { resolve = r }))
    const w = await mountEntry({ modelValue: ' 001 ' })
    await w.find('[data-testid="it-manager-face-start"]').trigger('click')
    expect(getEmployeeByCodeMock).toHaveBeenCalledWith('001', 'manager-device')
    // 引いている間は「確認中…」で押せない
    const start = w.find('[data-testid="it-manager-face-start"]')
    expect(start.text()).toBe('確認中…')
    expect(start.attributes('disabled')).toBeDefined()
    resolve(MANAGER)
    await settle(w)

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

  it('権限が無い・見つからないは理由を出して顔認証へ進まない', async () => {
    getEmployeeByCodeMock.mockResolvedValueOnce(DRIVER)
    const w = await mountEntry({ modelValue: '003' })
    await w.find('[data-testid="it-manager-face-start"]').trigger('click')
    await settle(w)
    expect(w.find('[data-testid="it-manager-face-lookup-error"]').text()).toBe('山田 太郎さんには運行管理者の権限がありません')
    expect(w.findComponent(FaceOptionStub).exists()).toBe(false)
    expect(w.emitted('active')).toBeUndefined()

    getEmployeeByCodeMock.mockRejectedValueOnce(Object.assign(new Error('not found'), { status: 404 }))
    await w.find('[data-testid="it-manager-face-start"]').trigger('click')
    await settle(w)
    expect(w.find('[data-testid="it-manager-face-lookup-error"]').text()).toContain('003')
  })

  it('顔認証の「キーパッドに戻る」と「番号を打ち直す」でキーパッドに戻る (番号は残す)', async () => {
    getEmployeeByCodeMock.mockResolvedValue(MANAGER)
    const w = await mountEntry({ modelValue: '001' })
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
  })

  it('顔認証を出したまま外されたら active=false を出す。出していなければ何も出さない', async () => {
    getEmployeeByCodeMock.mockResolvedValue(MANAGER)
    const w = await mountEntry({ modelValue: '001' })
    await w.find('[data-testid="it-manager-face-start"]').trigger('click')
    await settle(w)
    expect(w.emitted('active')).toEqual([[true]])
    w.unmount()
    // test-utils は外したときに記録を取り直すので、最後の 1 件だけを見る
    expect(w.emitted('active')!.at(-1)).toEqual([false])

    const idle = await mountEntry()
    idle.unmount()
    expect(idle.emitted('active')).toBeUndefined()
  })
})
