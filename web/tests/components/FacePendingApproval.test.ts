// 未承認の顔を、運行管理者が端末で指静脈か顔で確かめて承認する (Refs ippoan/alc-app#1033)。社員は合成値
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import FacePendingApproval from '~/components/FacePendingApproval.vue'
import { resetReloadContext, useKioskScreen } from '~/composables/useKioskScreen'

const api = vi.hoisted(() => ({
  getEmployees: vi.fn(),
  approveFaceByEmployee: vi.fn(),
  fetchEmployeeFacePhoto: vi.fn(),
}))
vi.mock('~/utils/api', async importOriginal => ({
  ...(await importOriginal<typeof import('~/utils/api')>()),
  ...api,
}))
const db = vi.hoisted(() => ({ loadVeinModuleEntries: vi.fn() }))
vi.mock('~/utils/vein-db', async importOriginal => ({
  ...(await importOriginal<typeof import('~/utils/vein-db')>()),
  ...db,
}))

const vein = vi.hoisted(() => ({
  isConnected: null as unknown as { value: boolean },
  say: vi.fn(),
  identify: vi.fn(),
}))
mockNuxtImport('useVeinSerial', () => () => vein)
const face = vi.hoisted(() => ({ sync: vi.fn() }))
mockNuxtImport('useFaceSync', () => () => face)

const FaceOptionStub = {
  name: 'FaceIdentityOption',
  props: { employee: Object, logContext: Object, label: String, backLabel: String, auto: Boolean },
  emits: ['verified', 'back', 'active'],
  template: '<div data-testid="face-option-stub" />',
}

const NEW = { id: 'emp-new', code: '010', name: '試験 新人', role: ['driver'], face_approval_status: 'pending', face_embedding_at: '2026-12-14T01:00:00Z', face_photo_url: 'r2://x.jpg' }
const MGR = { id: 'emp-mgr', code: '002', name: '試験 管理', role: ['manager'], face_approval_status: 'approved' }
const MGR2 = { id: 'emp-mgr2', code: null, name: '試験 副管理', role: ['admin'], face_approval_status: 'approved' }
const MGR3 = { id: 'emp-mgr3', code: '001', name: '試験 主任', role: ['manager'], face_approval_status: 'approved' }
// 承認待ちの運行管理者 (自分は自分で承認できないので、選んだときは顔の一覧から外す)
const MGR_PENDING = { id: 'emp-mgrp', code: '003', name: '試験 新任', role: ['manager'], face_approval_status: 'pending', face_embedding_at: 'v-x', face_photo_url: null }
const DRIVER = { id: 'emp-d', code: '004', name: '試験 乗務', role: ['driver'], face_approval_status: 'approved' }
// 撮った版の無い承認待ちは一覧に出さない
const NO_VERSION = { id: 'emp-nv', code: '005', name: '試験 版無し', role: ['driver'], face_approval_status: 'pending', face_embedding_at: null }
const EMPLOYEES = [NEW, MGR, MGR2, MGR3, MGR_PENDING, DRIVER, NO_VERSION]
const ENTRIES = [
  { employeeId: 'emp-mgr', moduleId: 10, updatedAt: 'v1', approved: true },
  { employeeId: 'emp-new', moduleId: 11, updatedAt: 'v1', approved: false },
]

async function mountPanel(props: Record<string, unknown> = {}) {
  const w = await mountSuspended(FacePendingApproval, { props, global: { stubs: { FaceIdentityOption: FaceOptionStub } } })
  await flushPromises()
  return w
}
type Panel = Awaited<ReturnType<typeof mountPanel>>
const find = (w: Panel, id: string) => w.find(`[data-testid="${id}"]`)
const rows = (w: Panel) => w.findAll('[data-testid="face-pending-row"]')

async function selectFirst(w: Panel) {
  await rows(w)[0]!.trigger('click')
  await flushPromises()
}
async function approveByVein(w: Panel) {
  await find(w, 'face-pending-approve-vein').trigger('click')
  await flushPromises()
}

describe('FacePendingApproval', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vein.isConnected = ref(true)
    vein.say.mockResolvedValue(undefined)
    vein.identify.mockResolvedValue(10)
    face.sync.mockResolvedValue(undefined)
    api.getEmployees.mockResolvedValue(EMPLOYEES)
    api.approveFaceByEmployee.mockResolvedValue({ ...NEW, face_approval_status: 'approved' })
    api.fetchEmployeeFacePhoto.mockResolvedValue('blob:photo')
    db.loadVeinModuleEntries.mockResolvedValue(ENTRIES)
  })

  it('承認待ちで撮った版の在る人だけ並べる (登録した時刻)。無ければそう出す。取れなければ理由', async () => {
    const w = await mountPanel()
    expect(rows(w).map(r => r.text())).toEqual([
      expect.stringContaining('試験 新人'),
      expect.stringContaining('試験 新任'),
    ])
    expect(rows(w)[1]!.text()).toContain('v-x')
    api.getEmployees.mockResolvedValue([MGR])
    expect(find(await mountPanel(), 'face-pending-empty').exists()).toBe(true)
    api.getEmployees.mockRejectedValue(new Error('403'))
    expect(find(await mountPanel(), 'face-pending-list-error').text()).toContain('403')
    api.getEmployees.mockRejectedValue('x')
    expect(find(await mountPanel(), 'face-pending-list-error').text()).toContain('(x)')
  })

  it('★ 選ぶと登録の顔写真を出し、顔で選べる運行管理者を社員番号順に並べる (本人・乗務員・顔が未承認の人は出さない)', async () => {
    const w = await mountPanel()
    await selectFirst(w)
    expect(find(w, 'employee-face-photo-img').attributes('src')).toBe('blob:photo')
    expect(api.fetchEmployeeFacePhoto).toHaveBeenCalledWith('emp-new', 'default')
    expect(w.findAll('[data-testid="face-pending-face-pick"]').map(b => b.text())).toEqual([
      expect.stringContaining('試験 主任'),
      expect.stringContaining('試験 管理'),
      expect.stringContaining('試験 副管理'),
    ])
    // 承認待ちの運行管理者を選ぶと、その人自身は一覧に出ない。写真が無ければ「写真なし」
    await rows(w)[1]!.trigger('click')
    await flushPromises()
    expect(find(w, 'employee-face-photo-none').exists()).toBe(true)
    expect(w.findAll('[data-testid="face-pending-face-pick"]').map(b => b.text()).join()).not.toContain('試験 新任')
  })

  it('顔が承認済みの運行管理者が居なければそう出す', async () => {
    api.getEmployees.mockResolvedValue([NEW, DRIVER])
    const w = await mountPanel()
    await selectFirst(w)
    expect(find(w, 'face-pending-face-list-empty').exists()).toBe(true)
  })

  it('★ 運行管理者が指を置くと、照合で決まった承認者で承認を頼み、顔データを取り直して一覧を読み直す', async () => {
    const w = await mountPanel()
    await selectFirst(w)
    await approveByVein(w)
    expect(vein.say).toHaveBeenCalledWith('PLACE')
    expect(api.approveFaceByEmployee).toHaveBeenCalledWith('emp-new', 'emp-mgr', 'vein', '2026-12-14T01:00:00Z', 'default')
    expect(find(w, 'face-pending-message').text()).toBe('試験 新人さんの顔を承認しました')
    expect(face.sync).toHaveBeenCalledWith({ force: true, scope: 'default' })
    expect(api.getEmployees).toHaveBeenCalledTimes(2)
    expect(find(w, 'face-pending-selected').exists()).toBe(false)
  })

  it('★ 運行管理者が顔の一覧から自分を選び顔が一致すると、顔で承認を頼む。選び直すで戻る', async () => {
    face.sync.mockRejectedValue(new Error('offline'))
    const w = await mountPanel({ scope: 'manager-device' })
    expect(api.getEmployees).toHaveBeenCalledWith('manager-device')
    await selectFirst(w)
    const pick = () => w.findAll('[data-testid="face-pending-face-pick"]').find(b => b.text().includes('試験 管理'))!
    await pick().trigger('click')
    expect(find(w, 'face-pending-approver-name').text()).toContain('試験 管理')
    const option = w.findComponent(FaceOptionStub)
    expect(option.props('employee')).toMatchObject({ id: 'emp-mgr' })
    expect(option.props('logContext')).toEqual({ screen: 'face-pending', scope: 'manager-device' })
    option.vm.$emit('back')
    await flushPromises()
    expect(find(w, 'face-option-stub').exists()).toBe(false)
    await pick().trigger('click')
    w.findComponent(FaceOptionStub).vm.$emit('verified', { method: 'face' }, MGR)
    await flushPromises()
    expect(api.approveFaceByEmployee).toHaveBeenCalledWith('emp-new', 'emp-mgr', 'face', '2026-12-14T01:00:00Z', 'manager-device')
    expect(find(w, 'face-pending-message').text()).toBe('試験 新人さんの顔を承認しました')
    // 顔の承認の失敗では指静脈の機体に失敗を言わせない
    api.approveFaceByEmployee.mockRejectedValueOnce(new Error('API エラー (403): {"error":"self_approval"}'))
    await selectFirst(w)
    await pick().trigger('click')
    w.findComponent(FaceOptionStub).vm.$emit('verified', { method: 'face' }, MGR)
    await flushPromises()
    expect(find(w, 'face-pending-error').text()).toContain('自分の登録は自分で承認できません')
    expect(vein.say).not.toHaveBeenCalledWith('FAILED')
  })

  it('照合が不一致・対応表に無い ID・承認待ちの ID なら承認を頼まない。読めなければ理由 (機体が失敗を言えなくても止まらない)', async () => {
    vein.say.mockImplementation(async (c: string) => { if (c === 'FAILED') throw new Error('切断') })
    const w = await mountPanel()
    await selectFirst(w)
    vein.identify.mockResolvedValueOnce(null)
    await approveByVein(w)
    expect(find(w, 'face-pending-error').text()).toContain('一致しませんでした')
    vein.identify.mockResolvedValueOnce(99)
    await approveByVein(w)
    expect(find(w, 'face-pending-error').text()).toContain('一致しませんでした')
    vein.identify.mockResolvedValueOnce(11)
    await approveByVein(w)
    expect(find(w, 'face-pending-error').text()).toContain('未承認です')
    vein.identify.mockRejectedValueOnce('boom')
    await approveByVein(w)
    expect(find(w, 'face-pending-error').text()).toBe('指静脈を読めませんでした (boom)')
    vein.identify.mockRejectedValueOnce(new Error('切断'))
    await approveByVein(w)
    expect(find(w, 'face-pending-error').text()).toBe('指静脈を読めませんでした (切断)')
    expect(api.approveFaceByEmployee).not.toHaveBeenCalled()
    expect(vein.say).toHaveBeenCalledWith('FAILED')
  })

  it.each([
    ['approver_not_manager', '運行管理者ではありません'],
    ['approver_not_enrolled', '運行管理者の顔か指静脈が承認されていません'],
    ['self_approval', '自分の登録は自分で承認できません'],
  ])('サーバーが断った理由 (%s) を出す', async (code, text) => {
    vein.say.mockImplementation(async (c: string) => { if (c === 'FAILED') throw new Error('切断') })
    api.approveFaceByEmployee.mockRejectedValue(new Error(`API エラー (403): {"error":"${code}"}`))
    const w = await mountPanel()
    await selectFirst(w)
    await approveByVein(w)
    expect(find(w, 'face-pending-error').text()).toContain(text)
    expect(vein.say).toHaveBeenCalledWith('FAILED')
  })

  it('409 は登録し直されたか承認されたと出す。ほかの失敗は理由を添える。撮り直しの合図でボタンの文言を変える', async () => {
    api.approveFaceByEmployee.mockRejectedValueOnce(new Error('API エラー (409): conflict'))
    const w = await mountPanel()
    await selectFirst(w)
    await approveByVein(w)
    expect(find(w, 'face-pending-error').text()).toContain('一覧を読み直してください')
    api.approveFaceByEmployee.mockRejectedValueOnce('boom')
    await approveByVein(w)
    expect(find(w, 'face-pending-error').text()).toBe('承認できませんでした (boom)')
    api.approveFaceByEmployee.mockRejectedValueOnce(new Error('API エラー (500): x'))
    await approveByVein(w)
    expect(find(w, 'face-pending-error').text()).toBe('承認できませんでした (API エラー (500): x)')

    let finish: (id: number | null) => void = () => {}
    vein.identify.mockImplementationOnce((onAgain?: () => void) => new Promise((resolve) => { finish = resolve; onAgain?.() }))
    await approveByVein(w)
    expect(find(w, 'face-pending-approve-vein').text()).toBe('もう一度置いてください…')
    // 照合の間は押しても 2 回目を始めない
    await approveByVein(w)
    expect(vein.identify).toHaveBeenCalledTimes(4)
    finish(null)
    await flushPromises()
  })

  it('★ 指静脈の照合の間だけ「機体を使用中」と申告する (Refs ippoan/alc-app#813)', async () => {
    resetReloadContext()
    const { isDeviceBusy } = useKioskScreen()
    let finish: (id: number | null) => void = () => {}
    vein.identify.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const w = await mountPanel()
    await selectFirst(w)
    expect(isDeviceBusy.value).toBe(false)
    await approveByVein(w)
    expect(find(w, 'face-pending-approve-vein').text()).toBe('指を置いてください…')
    expect(isDeviceBusy.value).toBe(true)
    finish(null)
    await flushPromises()
    expect(isDeviceBusy.value).toBe(false)
    w.unmount()
  })

  it('撮った日時が日時の形でなければそのまま出す。読み直すで取り直し、閉じるで close', async () => {
    const w = await mountPanel({ closeLabel: '運行管理者の画面に戻る' })
    expect(rows(w)[0]!.text()).toContain(new Date('2026-12-14T01:00:00Z').toLocaleString('ja-JP'))
    await w.findAll('button').find(b => b.text() === '読み直す')!.trigger('click')
    await flushPromises()
    expect(api.getEmployees).toHaveBeenCalledTimes(2)
    await w.findAll('button').find(b => b.text() === '運行管理者の画面に戻る')!.trigger('click')
    expect(w.emitted('close')).toHaveLength(1)
  })
})
