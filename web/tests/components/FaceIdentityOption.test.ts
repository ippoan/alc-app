import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import FaceIdentityOption from '~/components/FaceIdentityOption.vue'

// 指静脈の画面に添える「顔認証でやる」(Refs ippoan/alc-app#975)。顔認証そのもの (FaceAuth) は差し替え、
// 押す → 登録の状態を見る → 顔データを取り直す → 顔認証 → 一致で verified、の流れだけを見る

const faceSyncMock = vi.fn(async (_opts?: { force?: boolean }) => {})
mockNuxtImport('useFaceSync', () => () => ({ sync: faceSyncMock, isSyncing: ref(false) }))

const isCurrentMock = vi.fn(async (..._args: unknown[]) => false)
vi.mock('~/utils/face-db', async importOriginal => ({
  ...await importOriginal<typeof import('~/utils/face-db')>(),
  isFaceDescriptorCurrent: (...args: unknown[]) => isCurrentMock(...args),
}))

const FaceAuthStub = { name: 'FaceAuth', props: { employeeId: String, mode: String, logContext: Object, allowMasked: Boolean }, emits: ['result', 'cancel'], template: '<div data-testid="face-auth" />' }

// 従業員はすべて合成値
const approved = { id: 'emp-face-1', name: 'テスト太郎', face_approval_status: 'approved' }

function mountOption(props: Record<string, unknown>) {
  return mountSuspended(FaceIdentityOption, { props, global: { stubs: { FaceAuth: FaceAuthStub } } })
}

async function settle(wrapper: Awaited<ReturnType<typeof mountOption>>) {
  await new Promise(resolve => setTimeout(resolve, 0))
  await wrapper.vm.$nextTick()
}

describe('FaceIdentityOption', () => {
  beforeEach(() => {
    faceSyncMock.mockReset()
    faceSyncMock.mockImplementation(async () => {})
  })

  it('★ logContext (送る先の画面と鍵) を FaceAuth へそのまま渡す。省けば渡さない', async () => {
    const wrapper = await mountOption({ employee: approved, logContext: { screen: 'bp', scope: 'bp-station' } })
    await wrapper.find('[data-testid="face-identity-start"]').trigger('click')
    await settle(wrapper)
    expect(wrapper.findComponent(FaceAuthStub).props('logContext')).toEqual({ screen: 'bp', scope: 'bp-station' })

    const plain = await mountOption({ employee: approved })
    await plain.find('[data-testid="face-identity-start"]').trigger('click')
    await settle(plain)
    expect(plain.findComponent(FaceAuthStub).props('logContext')).toBeUndefined()
  })

  it('★ 押すと顔データを取り直して顔認証を出し、一致したら method=face で verified を出す', async () => {
    const wrapper = await mountOption({ employee: approved })
    const start = wrapper.find('[data-testid="face-identity-start"]')
    expect(start.text()).toBe('顔認証でやる')
    expect(wrapper.find('[data-testid="face-auth"]').exists()).toBe(false)
    await start.trigger('click')
    await settle(wrapper)
    expect(faceSyncMock).toHaveBeenCalledWith({ force: true })
    const face = wrapper.findComponent(FaceAuthStub)
    expect(face.props('employeeId')).toBe('emp-face-1')
    expect(face.props('mode')).toBe('verify')
    // 本人確認の顔認証は、この端末のマスクありの顔にも当てる (Refs ippoan/alc-app#1015)
    expect(face.props('allowMasked')).toBe(true)
    expect(wrapper.emitted('active')).toEqual([[true]])

    // 一致しなければ何も出さない (FaceAuth が「もう一度」を出す)
    face.vm.$emit('result', { verified: false, similarity: 0.2 })
    expect(wrapper.emitted('verified')).toBeUndefined()

    const snapshot = new Blob(['x'])
    face.vm.$emit('result', { verified: true, similarity: 0.9, snapshot })
    expect(wrapper.emitted('verified')).toEqual([[{ verified: true, similarity: 0.9, snapshot, method: 'face' }, approved]])
    wrapper.unmount()
  })

  it('★ 端末の顔がこの人の登録時刻より古くなければ、取り直さずに顔認証を出す', async () => {
    isCurrentMock.mockResolvedValueOnce(true)
    const wrapper = await mountOption({ employee: { ...approved, face_embedding_at: '2026-12-01T00:00:00Z' } })
    await wrapper.find('[data-testid="face-identity-start"]').trigger('click')
    await settle(wrapper)
    expect(isCurrentMock).toHaveBeenLastCalledWith('emp-face-1', '2026-12-01T00:00:00Z', expect.any(String))
    expect(faceSyncMock).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="face-auth"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('★ 運行管理者席 (logContext の scope が manager-device) では、顔データを席の鍵で取り直す (Refs ippoan/alc-app#1015)', async () => {
    const wrapper = await mountOption({ employee: approved, logContext: { screen: 'it-tenko', scope: 'manager-device' } })
    await wrapper.find('[data-testid="face-identity-start"]').trigger('click')
    await settle(wrapper)
    expect(faceSyncMock.mock.calls).toEqual([[{ force: true, scope: 'manager-device' }]])
    wrapper.unmount()
  })

  it('「指静脈に戻る」で顔認証を閉じる (active=false)', async () => {
    const wrapper = await mountOption({ employee: approved })
    await wrapper.find('[data-testid="face-identity-start"]').trigger('click')
    await settle(wrapper)
    await wrapper.find('[data-testid="face-identity-back"]').trigger('click')
    await settle(wrapper)
    expect(wrapper.find('[data-testid="face-auth"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="face-identity-start"]').exists()).toBe(true)
    expect(wrapper.emitted('active')).toEqual([[true], [false]])
    wrapper.unmount()
  })

  it('★ auto なら出したときに顔認証を始める。戻るボタンの文言を替えられ、押すと back を出す', async () => {
    const wrapper = await mountOption({ employee: approved, auto: true, backLabel: 'キーパッドに戻る' })
    await settle(wrapper)
    expect(faceSyncMock).toHaveBeenCalledWith({ force: true })
    expect(wrapper.find('[data-testid="face-auth"]').exists()).toBe(true)
    const back = wrapper.find('[data-testid="face-identity-back"]')
    expect(back.text()).toBe('キーパッドに戻る')
    await back.trigger('click')
    await settle(wrapper)
    expect(wrapper.emitted('back')).toHaveLength(1)
    expect(wrapper.emitted('active')).toEqual([[true], [false]])
    wrapper.unmount()
  })

  it('顔認証の「× 中止」でも「指静脈に戻る」と同じく閉じる (active=false)', async () => {
    const wrapper = await mountOption({ employee: approved })
    await wrapper.find('[data-testid="face-identity-start"]').trigger('click')
    await settle(wrapper)
    wrapper.findComponent(FaceAuthStub).vm.$emit('cancel')
    await settle(wrapper)
    expect(wrapper.find('[data-testid="face-auth"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="face-identity-start"]').exists()).toBe(true)
    expect(wrapper.emitted('active')).toEqual([[true], [false]])
    expect(wrapper.emitted('verified')).toBeUndefined()
    wrapper.unmount()
  })

  it.each([
    ['none', '顔データが未登録です'],
    [undefined, '顔データが未登録です'],
    ['pending', '承認待ち'],
    ['rejected', '却下'],
  ])('顔が %s なら止めて理由を出す (スキップで通さない・同期もしない)', async (status, message) => {
    const wrapper = await mountOption({ employee: { id: 'emp-face-2', name: 'テスト花子', face_approval_status: status } })
    await wrapper.find('[data-testid="face-identity-start"]').trigger('click')
    await settle(wrapper)
    const error = wrapper.find('[data-testid="face-identity-error"]').text()
    expect(error).toContain(message)
    expect(error).toContain('指静脈で本人確認してください')
    expect(faceSyncMock).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="face-auth"]').exists()).toBe(false)
    // 顔で確かめられない人では親に知らせない (キオスクのカメラ・指静脈を止めて戻すだけになる)
    expect(wrapper.emitted('active')).toBeUndefined()
    wrapper.unmount()
  })

  it('理由の後に添える次の操作を画面が替えられる (指静脈の無い画面)', async () => {
    const wrapper = await mountOption({ employee: { ...approved, face_approval_status: 'none' }, failureHint: 'もう一度お試しください' })
    await wrapper.find('[data-testid="face-identity-start"]').trigger('click')
    await settle(wrapper)
    expect(wrapper.find('[data-testid="face-identity-error"]').text()).toBe('テスト太郎さん: 顔データが未登録です。もう一度お試しください')
    wrapper.unmount()
  })

  it('★ 顔データの同期の途中から active=true を出す。FaceAuth は同期が終わってから出す (Refs ippoan/alc-app#1015)', async () => {
    let release!: () => void
    faceSyncMock.mockImplementation(() => new Promise<void>((resolve) => { release = resolve }))
    const wrapper = await mountOption({ employee: approved, auto: true })
    await wrapper.vm.$nextTick()
    expect(faceSyncMock).toHaveBeenCalledTimes(1)
    // 同期はまだ終わっていない: 親は指静脈を止める。顔認証は古い顔データで出さない
    expect(wrapper.emitted('active')).toEqual([[true]])
    expect(wrapper.find('[data-testid="face-auth"]').exists()).toBe(false)
    release()
    await settle(wrapper)
    expect(wrapper.find('[data-testid="face-auth"]').exists()).toBe(true)
    // true は 2 回出さない
    expect(wrapper.emitted('active')).toEqual([[true]])
    wrapper.unmount()
  })

  it('★ 顔データの同期が失敗したら顔認証を出さずに active=false で戻し、理由を出す', async () => {
    faceSyncMock.mockImplementation(async () => { throw new Error('network') })
    const wrapper = await mountOption({ employee: approved })
    await wrapper.find('[data-testid="face-identity-start"]').trigger('click')
    await settle(wrapper)
    expect(wrapper.emitted('active')).toEqual([[true], [false]])
    expect(wrapper.find('[data-testid="face-auth"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="face-identity-error"]').text()).toContain('顔データを取り直せませんでした')
    expect(wrapper.find('[data-testid="face-identity-start"]').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it('文言と押せない状態を画面が渡せる。同期の間は「確認中…」で二重に押せない', async () => {
    let release!: () => void
    faceSyncMock.mockImplementation(() => new Promise<void>((resolve) => { release = resolve }))
    const disabled = await mountOption({ employee: approved, disabled: true })
    expect(disabled.find('[data-testid="face-identity-start"]').attributes('disabled')).toBeDefined()
    disabled.unmount()

    const wrapper = await mountOption({ employee: approved, label: 'テスト太郎さんとして顔認証でやる' })
    const start = wrapper.find('[data-testid="face-identity-start"]')
    expect(start.text()).toBe('テスト太郎さんとして顔認証でやる')
    await start.trigger('click')
    await wrapper.vm.$nextTick()
    expect(start.text()).toBe('確認中…')
    expect(start.attributes('disabled')).toBeDefined()
    expect(faceSyncMock).toHaveBeenCalledTimes(1)
    release()
    await settle(wrapper)
    expect(wrapper.find('[data-testid="face-auth"]').exists()).toBe(true)
    wrapper.unmount()
  })
})
