import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { resetReloadContext, useKioskScreen } from '~/composables/useKioskScreen'
import RoleAuthGate from '~/components/RoleAuthGate.vue'
import { noteDeviceToken, type DeviceTokenKind } from '~/utils/token-selection'
import { devDeviceJwt } from '../helpers/dummy-jwt'

// 運行管理者の入口は顔認証が必須。顔が未登録でもスキップは認めない
// (認めると顔写真を一切出さずに管理画面へ入れてしまう。Refs ippoan/alc-app-s3#135)。
// 乗務員の点呼側 (TenkoKiosk) は未登録なら通す — 方針は入口ごとに分かれる。

// 従業員はすべて合成値 (実在の乗務員名・カード番号は書かない)
const employee = ref<{ id: string, name: string, role: string[], face_approval_status?: string }>({
  id: 'emp-test-1',
  name: 'テスト太郎',
  role: ['manager'],
  face_approval_status: 'none',
})
const getEmployeeByCodeMock = vi.fn(async () => employee.value)
const getEmployeeByNfcIdMock = vi.fn(async () => employee.value)
const getEmployeeByIdMock = vi.fn(async (..._args: unknown[]): Promise<unknown> => { throw new Error('not registered') })
const updateDeviceLastLoginMock = vi.fn(async () => {})
const lookupEmployeeByCardMock = vi.fn(async (..._args: unknown[]) => employee.value)
const getMyLinkedEmployeeMock = vi.fn(async (): Promise<{ employee: { id: string, name: string, role: string[] } | null }> => ({ employee: null }))

vi.mock('~/utils/api', () => ({
  getEmployeeByNfcId: (...args: unknown[]) => getEmployeeByNfcIdMock(...args as []),
  getEmployeeByCode: (...args: unknown[]) => getEmployeeByCodeMock(...args as []),
  getEmployeeById: (...args: unknown[]) => getEmployeeByIdMock(...args),
  verifyPhoneTenkoAnswers: phoneVerify,
  getPhoneTenkoValues: vi.fn(),
  postFaceEvent: vi.fn(async () => {}),
  updateDeviceLastLogin: (...args: unknown[]) => updateDeviceLastLoginMock(...args as []),
  lookupEmployeeByCard: (...args: unknown[]) => lookupEmployeeByCardMock(...args),
  getMyLinkedEmployee: () => getMyLinkedEmployeeMock(),
}))

// 運行管理者席のカード: 警告デバイスの合図 (連番 + 照会に送る id) と、USB の機体の行の受け口
// テストごとに新しい ref を渡す (unmount しない他のテストの部品が、前の ref を見たまま残っているため)
const alarm = { cardRead: ref<{ seq: number, lookupId: string } | null>(null) }
mockNuxtImport('useAlarmDevice', () => () => ({ cardRead: alarm.cardRead, phoneRead: ref(null), deviceInfo: ref(null), sendHceValue: () => false }))
const phoneVerify = vi.hoisted(() => vi.fn())
/** 形だけ正しい携帯の答え (`EVT PHONE`) */
const PHONE_ANSWER = 'ab'.repeat(25)
type HubEventHandler = (name: string, args: string[], source: string) => void
let hubCardHandler: HubEventHandler | null = null
const hubOffMock = vi.fn()
mockNuxtImport('useUsbHub', () => () => ({
  nfc: { onEvent: (cb: HubEventHandler) => { hubCardHandler = cb; return hubOffMock } },
}))

const faceSyncMock = vi.fn(async () => {})
mockNuxtImport('useFaceSync', () => () => ({
  sync: faceSyncMock,
  isSyncing: ref(false),
}))

// ログイン中か (LINE WORKS ログインで運行管理者を通す流れはテストが立てる)。テストごとに false へ戻す
const auth = vi.hoisted(() => ({
  loggedIn: null as unknown as import('vue').Ref<boolean>,
  user: null as unknown as import('vue').Ref<{ id: string, email?: string } | null>,
}))
const logoutInPlaceMock = vi.fn(async () => {})
mockNuxtImport('useAuth', () => () => ({
  isAuthenticated: auth.loggedIn,
  user: auth.user,
  deviceId: ref('device-test-1'),
  logoutInPlace: logoutInPlaceMock,
}))

// スマホでログイン (見張りの中身は useBtLogin.test.ts)。既定は設定の無い PC
const bt = {
  settings: ref<{ phone: { address: string, name: string } | null }>({ phone: null }),
  keptUntil: ref<number | null>(null),
  checking: ref(false),
  message: ref<string | null>(null),
  extensionAbsent: ref(false),
  expired: ref(false),
  deskMin: ref<number | null>(null),
  resume: vi.fn(async () => {}),
  pause: vi.fn(),
  setGatePassed: vi.fn(),
}
mockNuxtImport('useBtLoginControls', () => () => bt)

// 控えた運行管理者の ID。setManagerId は実物と同じく書き換える (前の ID を消したかを見るため)
const managerAuth = vi.hoisted(() => ({ id: null as unknown as import('vue').Ref<string | null> }))
const setManagerIdMock = vi.fn((id: string | null) => { managerAuth.id.value = id })
// 生体で確かめた運行管理者 (実物と同じく id も控える)
const setVerifiedManagerMock = vi.fn((m: { id: string, name: string }) => { setManagerIdMock(m.id) })
mockNuxtImport('useManagerAuth', () => () => ({
  setManagerId: setManagerIdMock,
  setVerifiedManager: setVerifiedManagerMock,
  loadFromDevice: vi.fn(),
  authenticatedManagerId: managerAuth.id,
}))

mockNuxtImport('useFingerprint', () => () => ({
  isFingerprintAvailable: ref(false),
  isEmployeeAuthorized: vi.fn(() => false),
  authorizeEmployee: vi.fn(),
  requestFingerprint: vi.fn(),
}))

// 指静脈の照合 (手順は useVeinEmployeeIdentify で共通)。入口が渡した設定を控え、特定できた人を渡すのはテストが行う
type VeinOpts = Parameters<typeof import('~/composables/useVeinEmployeeIdentify').useVeinEmployeeIdentify>[0]
let veinOpts: VeinOpts | null = null
const veinState = {
  ready: ref(false),
  busy: ref(false),
  again: ref(false),
  error: ref<string | null>(null),
  reRegister: ref<string | null>(null),
}
const veinIdentifyMock = vi.fn(async () => {})
mockNuxtImport('useVeinEmployeeIdentify', () => (opts: VeinOpts) => {
  veinOpts = opts
  return { ...veinState, identify: veinIdentifyMock, sync: vi.fn() }
})

// 「この端末の指を足す」(Refs ippoan/alc-app#558)。手順は useVeinAddDevice.test.ts の領分で、ここは入口だけ見る
const addDevice = { add: vi.fn(async () => true), reset: vi.fn(), scope: null as string | null }
const addState = {
  adding: ref(false),
  available: ref(true),
  added: ref(false),
  error: ref<string | null>(null),
  notice: ref<string | null>(null),
}
mockNuxtImport('useVeinAddDevice', () => (opts: { scope: string }) => {
  addDevice.scope = opts.scope
  return { ...addState, add: addDevice.add, reset: addDevice.reset }
})

// NFC の読み取りは部品を差し替え、`read` を流す
const NfcStatusStub = { name: 'NfcStatus', template: '<div data-testid="nfc-status" />', emits: ['read'] }
const stubs = { NfcStatus: NfcStatusStub }

async function settle(wrapper: Awaited<ReturnType<typeof mountSuspended>>) {
  await new Promise(resolve => setTimeout(resolve, 0))
  await wrapper.vm.$nextTick()
}

/** 社員番号を入れて「次へ」を押す (システム管理者の入口だけ。step 'nfc' は既定で手動入力) */
async function submitCode(wrapper: Awaited<ReturnType<typeof mountSuspended>>, code: string) {
  await wrapper.find('input[type="text"]').setValue(code)
  const btn = wrapper.findAll('button').find(b => b.text() === '次へ')
  await btn!.trigger('click')
  await settle(wrapper)
}

/** NFC でカードを読んだことにする */
async function readNfc(wrapper: Awaited<ReturnType<typeof mountSuspended>>, nfcId: string) {
  wrapper.findComponent(NfcStatusStub).vm.$emit('read', nfcId)
  await settle(wrapper)
}

/** 運行管理者の入口: NFC で人を決めて、カードの「顔認証でやる」を押す (Refs ippoan/alc-app#975) */
async function readNfcAndChooseFace(wrapper: Awaited<ReturnType<typeof mountSuspended>>, nfcId: string) {
  await readNfc(wrapper, nfcId)
  await wrapper.find('[data-testid="manager-face-start"]').trigger('click')
  await settle(wrapper)
}

function mountGate(requiredRole: 'manager' | 'admin') {
  return mountSuspended(RoleAuthGate, { props: { requiredRole }, global: { stubs } })
}

beforeEach(() => {
  localStorage.removeItem('alc_last_gate_manager_id')
  getEmployeeByIdMock.mockReset().mockRejectedValue(new Error('not registered'))
  auth.loggedIn = ref(false)
  auth.user = ref(null)
  managerAuth.id = ref(null)
  getMyLinkedEmployeeMock.mockClear()
  logoutInPlaceMock.mockClear()
  veinOpts = null
  veinState.ready.value = false
  veinState.busy.value = false
  veinState.error.value = null
  veinIdentifyMock.mockClear()
  getEmployeeByCodeMock.mockClear()
  getEmployeeByNfcIdMock.mockClear()
})

const AUTH_FAILED = '端末の鍵が取れませんでした (テスト用の文言)'

// 「この端末で撮り直す」の提案 (指静脈が FP の層でだけ当たったとき)。ログインは止めない
describe('RoleAuthGate — 指静脈が FP のときの撮り直しの提案', () => {
  const suggest = (w: Awaited<ReturnType<typeof mountGate>>) => w.find('[data-testid="vein-refresh-suggest"]')

  beforeEach(() => {
    addDevice.add.mockClear()
    addDevice.reset.mockClear()
    addState.added.value = false
    addState.adding.value = false
    addState.error.value = null
    vi.spyOn(console, 'info').mockImplementation(() => {})
  })
  afterEach(() => vi.restoreAllMocks())

  it('FP ならログインしたうえで帯に提案を出す (運行管理者席の鍵・画面の印つきで shown)', async () => {
    const wrapper = await mountGate('manager')
    expect(await veinOpts!.onEmployee(employee.value as never, 'FP')).toBeNull()
    await settle(wrapper)
    expect(wrapper.text()).toContain('としてログイン中')
    expect(suggest(wrapper).text()).toContain('この端末で指を撮り直すと安定します')
    expect(addDevice.scope).toBe('manager-device')
    expect(console.info).toHaveBeenCalledWith('[vein] 撮り直しの提案 shown screen=manager')
    wrapper.unmount()
  })

  it.each([['FV'], [null]] as const)('via が %s なら出さない', async (via) => {
    const wrapper = await mountGate('manager')
    await veinOpts!.onEmployee(employee.value as never, via)
    await settle(wrapper)
    expect(wrapper.text()).toContain('としてログイン中')
    expect(suggest(wrapper).exists()).toBe(false)
    wrapper.unmount()
  })

  it('権限が無くて入れなかった人には出さない', async () => {
    const wrapper = await mountGate('manager')
    expect(await veinOpts!.onEmployee({ ...employee.value, role: ['driver'] } as never, 'FP')).toContain('権限がありません')
    await settle(wrapper)
    expect(wrapper.text()).not.toContain('としてログイン中')
    expect(suggest(wrapper).exists()).toBe(false)
    wrapper.unmount()
  })

  it('★ 登録し直しの案内 (reRegister) があればログインしたうえで帯の下に出し、ログアウトで消す (Refs ippoan/alc-app#745)', async () => {
    const wrapper = await mountGate('manager')
    veinState.reRegister.value = '指静脈を登録し直してください (この端末の登録の一部を管理者が外しました)'
    await veinOpts!.onEmployee(employee.value as never, 'FV')
    await settle(wrapper)
    expect(wrapper.find('[data-testid="vein-re-register"]').text()).toBe('指静脈を登録し直してください (この端末の登録の一部を管理者が外しました)')
    await wrapper.findAll('button').find(b => b.text() === 'ログアウト')!.trigger('click')
    await settle(wrapper)
    expect(veinState.reRegister.value).toBeNull()
    expect(wrapper.find('[data-testid="vein-re-register"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('「この端末で撮り直す」でその人を足す。足している間は指の合図の自動照合を受けない。足せたら完了表示', async () => {
    const wrapper = await mountGate('manager')
    await veinOpts!.onEmployee(employee.value as never, 'FP')
    await settle(wrapper)
    await wrapper.find('[data-testid="vein-refresh-suggest-accept"]').trigger('click')
    expect(addDevice.add).toHaveBeenCalledWith('emp-test-1')
    expect(console.info).toHaveBeenCalledWith('[vein] 撮り直しの提案 accepted screen=manager')
    addState.adding.value = true
    expect(veinOpts!.isIdle()).toBe(false)
    addState.adding.value = false
    addState.added.value = true
    await settle(wrapper)
    expect(wrapper.find('[data-testid="vein-refresh-suggest-done"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="vein-refresh-suggest-accept"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('「あとで」で消える。失敗は理由を出す。ログアウトでも消える', async () => {
    const wrapper = await mountGate('manager')
    await veinOpts!.onEmployee(employee.value as never, 'FP')
    await settle(wrapper)
    addState.error.value = '失敗の理由 (テスト)'
    await settle(wrapper)
    expect(wrapper.find('[data-testid="vein-refresh-suggest-error"]').text()).toBe('失敗の理由 (テスト)')
    await wrapper.find('[data-testid="vein-refresh-suggest-dismiss"]').trigger('click')
    await settle(wrapper)
    expect(suggest(wrapper).exists()).toBe(false)
    expect(console.info).toHaveBeenCalledWith('[vein] 撮り直しの提案 dismissed screen=manager')
    await veinOpts!.onEmployee(employee.value as never, 'FP')
    await settle(wrapper)
    await wrapper.findAll('button').find(b => b.text() === 'ログアウト')!.trigger('click')
    await settle(wrapper)
    expect(suggest(wrapper).exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('RoleAuthGate — 乗務員の照会が失敗したとき (Refs #436)', () => {
  it('席の鍵が取れなかった失敗は「見つかりません」にせず、その文言をそのまま出す', async () => {
    getEmployeeByNfcIdMock.mockRejectedValueOnce(new Error(AUTH_FAILED))
    const wrapper = await mountGate('manager')
    await readNfc(wrapper, '0001')
    expect(wrapper.text()).toContain(AUTH_FAILED)
    expect(wrapper.text()).not.toContain('見つかりません')
  })

  it('404 は「登録されていません」(NFC の文言)', async () => {
    getEmployeeByNfcIdMock.mockRejectedValueOnce(Object.assign(new Error('API エラー (404): x'), { status: 404 }))
    const wrapper = await mountGate('manager')
    await readNfc(wrapper, '0001')
    expect(wrapper.text()).toContain('乗務員に登録されていません')
  })
})

describe('RoleAuthGate — 管理者の入口は顔認証が必須 (Refs ippoan/alc-app-s3#135)', () => {
  beforeEach(() => {
    faceSyncMock.mockClear()
    setManagerIdMock.mockClear()
    employee.value = { id: 'emp-test-1', name: 'テスト太郎', role: ['manager'], face_approval_status: 'none' }
  })

  it('顔が未登録でも管理者はスキップできない', async () => {
    const wrapper = await mountGate('manager')
    await readNfcAndChooseFace(wrapper, '0001')

    // 顔認証の段へ進まず、スキップの口も出さない
    expect(wrapper.text()).not.toContain('スキップ')
    expect(wrapper.findComponent({ name: 'FaceAuth' }).exists()).toBe(false)
    // 未登録である事実と、次の一手 (顔データの登録) を出す
    expect(wrapper.text()).toContain('顔データが未登録です')
    expect(wrapper.text()).toContain('顔データを登録してください')
    // 通っていない = 顔データ同期も認証もしていない
    expect(faceSyncMock).not.toHaveBeenCalled()
    expect(setManagerIdMock).not.toHaveBeenCalled()
    expect(wrapper.text()).not.toContain('としてログイン中')

    wrapper.unmount()
  })

  it('face_approval_status が未設定でも管理者はスキップできない', async () => {
    employee.value = { id: 'emp-test-2', name: 'テスト花子', role: ['manager'] }
    const wrapper = await mountGate('manager')
    await readNfcAndChooseFace(wrapper, '0002')

    expect(wrapper.text()).toContain('顔データが未登録です')
    expect(wrapper.text()).not.toContain('スキップ')
    expect(faceSyncMock).not.toHaveBeenCalled()

    wrapper.unmount()
  })

  it('却下・審査中は従来どおり弾く (スキップの迂回路を作らない)', async () => {
    employee.value = { id: 'emp-test-3', name: 'テスト次郎', role: ['manager'], face_approval_status: 'rejected' }
    const wrapper = await mountGate('manager')
    await readNfcAndChooseFace(wrapper, '0003')

    expect(wrapper.text()).toContain('却下')
    expect(wrapper.text()).not.toContain('スキップ')
    expect(faceSyncMock).not.toHaveBeenCalled()

    wrapper.unmount()
  })

  it('承認済みなら従来どおり顔認証の段へ進む', async () => {
    employee.value = { id: 'emp-test-4', name: 'テスト三郎', role: ['manager'], face_approval_status: 'approved' }
    const wrapper = await mountGate('manager')
    await readNfcAndChooseFace(wrapper, '0004')

    expect(faceSyncMock).toHaveBeenCalledTimes(1)
    expect(wrapper.findComponent({ name: 'FaceAuth' }).exists()).toBe(true)

    wrapper.unmount()
  })
})

describe('RoleAuthGate — 運行管理者は社員番号を打てない・指静脈で特定できる', () => {
  beforeEach(() => {
    faceSyncMock.mockClear()
    employee.value = { id: 'emp-test-5', name: 'テスト四郎', role: ['manager'], face_approval_status: 'approved' }
  })

  it('指静脈の照合データと照会は、運行管理者の入口は席の鍵、システム管理者は既定の鍵で行う', async () => {
    const manager = await mountGate('manager')
    expect(veinOpts!.scope).toBe('manager-device')
    manager.unmount()
    const admin = await mountGate('admin')
    expect(veinOpts!.scope).toBe('default')
    admin.unmount()
  })

  it('運行管理者の入口は社員番号の手入力を出さない (切り替えのリンクも無い)', async () => {
    const wrapper = await mountGate('manager')
    expect(wrapper.find('input[placeholder^="社員番号"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('手動でIDを入力する')
    expect(wrapper.find('[data-testid="nfc-status"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('指静脈、顔認証 (前にこの PC で入った人か、NFC で確かめた人)、または LINE WORKS ログインが必要です')
    wrapper.unmount()
  })

  it('システム管理者の入口は今までどおり社員番号で進める', async () => {
    employee.value = { ...employee.value, role: ['admin'] }
    const wrapper = await mountGate('admin')
    expect(wrapper.text()).toContain('ID + 顔認証が必要です')
    await submitCode(wrapper, '0005')
    expect(getEmployeeByCodeMock).toHaveBeenCalledWith('0005')
    expect(wrapper.findComponent({ name: 'FaceAuth' }).exists()).toBe(true)
    wrapper.unmount()
  })

  it('Vein が繋がっていなければ指静脈のボタンを出さず、繋がっていれば出して押すと照合する', async () => {
    const wrapper = await mountGate('manager')
    expect(wrapper.find('[data-testid="vein-identify"]').exists()).toBe(false)

    veinState.ready.value = true
    await wrapper.vm.$nextTick()
    const button = wrapper.find('[data-testid="vein-identify"]')
    expect(button.text()).toBe('指静脈で本人確認')
    await button.trigger('click')
    expect(veinIdentifyMock).toHaveBeenCalledTimes(1)

    // 読み取り中・撮り直し・理由の表示
    veinState.busy.value = true
    veinState.again.value = true
    veinState.error.value = '一致しません (テスト)'
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="vein-identify"]').text()).toBe('もう一度置いてください…')
    expect(wrapper.find('[data-testid="vein-identify"]').attributes('disabled')).toBeDefined()
    expect(wrapper.find('[data-testid="vein-error"]').text()).toBe('一致しません (テスト)')
    veinState.again.value = false
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="vein-identify"]').text()).toBe('指を置いてください…')
    wrapper.unmount()
  })

  it('指静脈で特定した人は顔認証を挟まずに通す (顔が未登録でも通す。端末に運行管理者を控える)', async () => {
    setManagerIdMock.mockClear()
    setVerifiedManagerMock.mockClear()
    updateDeviceLastLoginMock.mockClear()
    employee.value = { ...employee.value, face_approval_status: 'none' }
    const wrapper = await mountGate('manager')
    // 端末の控え (loadFromDevice) を読むだけでは確かめた運行管理者にしない
    expect(setVerifiedManagerMock).not.toHaveBeenCalled()
    const failure = await veinOpts!.onEmployee(employee.value as never)
    await settle(wrapper)
    expect(failure).toBeNull()
    expect(faceSyncMock).not.toHaveBeenCalled()
    expect(wrapper.findComponent({ name: 'FaceAuth' }).exists()).toBe(false)
    expect(wrapper.text()).toContain('テスト四郎 (運行管理者) としてログイン中')
    expect(setManagerIdMock).toHaveBeenCalledWith('emp-test-5')
    expect(setVerifiedManagerMock).toHaveBeenCalledWith(expect.objectContaining({ id: 'emp-test-5', name: 'テスト四郎' }))
    expect(updateDeviceLastLoginMock).toHaveBeenCalledWith('device-test-1', 'emp-test-5', 'テスト四郎', ['manager'])
    wrapper.unmount()
  })

  it('システム管理者を指静脈で通しても、運行管理者としては控えない', async () => {
    setManagerIdMock.mockClear()
    employee.value = { ...employee.value, role: ['admin'] }
    const wrapper = await mountGate('admin')
    expect(await veinOpts!.onEmployee(employee.value as never)).toBeNull()
    await settle(wrapper)
    expect(wrapper.text()).toContain('(システム管理者) としてログイン中')
    expect(setManagerIdMock).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('★ 通った後は指の合図を受けない (中の画面の照合と同じ指を取り合わない)', async () => {
    const wrapper = await mountGate('manager')
    expect(veinOpts!.isIdle()).toBe(true)
    expect(await veinOpts!.onEmployee(employee.value as never)).toBeNull()
    await settle(wrapper)
    expect(wrapper.text()).toContain('としてログイン中')
    expect(veinOpts!.isIdle()).toBe(false)
    wrapper.unmount()
  })

  it('指静脈で特定した人に権限が無ければ、理由を返して通さない', async () => {
    const wrapper = await mountGate('manager')
    employee.value = { ...employee.value, role: ['driver'] }
    expect(await veinOpts!.onEmployee(employee.value as never)).toContain('運行管理者の権限がありません')
    await settle(wrapper)
    expect(wrapper.text()).not.toContain('としてログイン中')
    wrapper.unmount()
  })

  it('指静脈の照合を始めるときは前の理由を消し、待機中 (NFC の段で照会も同期もしていない) だけ指の合図を受ける', async () => {
    const wrapper = await mountGate('manager')
    expect(veinOpts!.isIdle()).toBe(true)
    getEmployeeByNfcIdMock.mockRejectedValueOnce(new Error(AUTH_FAILED))
    await readNfc(wrapper, '0006')
    expect(wrapper.text()).toContain(AUTH_FAILED)
    veinOpts!.onStart!()
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).not.toContain(AUTH_FAILED)

    veinState.busy.value = true
    expect(veinOpts!.isIdle()).toBe(false)
    veinState.busy.value = false
    // 「この端末の指を足す」で登録している間は受けない (置くたびに合図が来る)
    addState.adding.value = true
    expect(veinOpts!.isIdle()).toBe(false)
    addState.adding.value = false
    expect(veinOpts!.isIdle()).toBe(true)
    // 顔認証の段では受けない
    await readNfcAndChooseFace(wrapper, '0007')
    expect(veinOpts!.isIdle()).toBe(false)
    expect(veinOpts!.missMessage).toContain('NFC')
    expect(veinOpts!.pendingMessage(null)).toContain('この人さん')
    expect(veinOpts!.pendingMessage('テスト')).toContain('テストさん')
    wrapper.unmount()
  })
})

describe('RoleAuthGate — NFC ではログインせず、この端末の指を足させる (Refs ippoan/alc-app#558)', () => {
  beforeEach(() => {
    faceSyncMock.mockClear()
    setManagerIdMock.mockClear()
    addDevice.add.mockClear()
    addDevice.reset.mockClear()
    addState.adding.value = false
    addState.available.value = true
    addState.added.value = false
    addState.error.value = null
    addState.notice.value = null
    employee.value = { id: 'emp-test-6', name: 'テスト五郎', role: ['manager'], face_approval_status: 'approved' }
  })

  it('運行管理者の NFC は顔認証もログインもせず、運行管理者席の鍵で足すボタンを出す。押すとその人で足す', async () => {
    const wrapper = await mountGate('manager')
    expect(addDevice.scope).toBe('manager-device')
    await readNfc(wrapper, '0006')
    expect(faceSyncMock).not.toHaveBeenCalled()
    expect(wrapper.findComponent({ name: 'FaceAuth' }).exists()).toBe(false)
    expect(wrapper.text()).not.toContain('としてログイン中')
    expect(setManagerIdMock).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="vein-add-device-card"]').text()).toContain('テスト五郎さん')
    const btn = wrapper.find('[data-testid="vein-add-device"]')
    expect(btn.text()).toBe('この端末の指を足す')
    await btn.trigger('click')
    expect(addDevice.add).toHaveBeenCalledWith('emp-test-6')
    wrapper.unmount()
  })

  it('足している間は案内を出して押せない。結果と失敗の理由も出る。閉じると消える', async () => {
    const wrapper = await mountGate('manager')
    await readNfc(wrapper, '0006')
    addState.adding.value = true
    await settle(wrapper)
    expect(wrapper.find('[data-testid="vein-add-device"]').text()).toBe('指を置いてください…')
    expect(wrapper.find('[data-testid="vein-add-device"]').attributes('disabled')).toBeDefined()
    addState.notice.value = 'もう一度置いてください (2/6)'
    await settle(wrapper)
    expect(wrapper.find('[data-testid="vein-add-device"]').text()).toBe('もう一度置いてください (2/6)')
    addState.adding.value = false
    addState.added.value = true
    addState.error.value = '失敗の理由'
    await settle(wrapper)
    expect(wrapper.find('[data-testid="vein-add-device-done"]').text()).toContain('指静脈で本人確認')
    expect(wrapper.find('[data-testid="vein-add-device-error"]').text()).toBe('失敗の理由')
    await wrapper.findAll('button').find(b => b.text() === '閉じる')!.trigger('click')
    await settle(wrapper)
    expect(wrapper.find('[data-testid="vein-add-device-card"]').exists()).toBe(false)
    expect(addDevice.reset).toHaveBeenCalled()
    wrapper.unmount()
  })

  it('Vein の機体が繋がっていなければ、ボタンは出さず機体をつなぐよう案内する (NFC だけでは入れない)', async () => {
    addState.available.value = false
    const wrapper = await mountGate('manager')
    await readNfc(wrapper, '0006')
    expect(wrapper.find('[data-testid="vein-add-device"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="vein-add-device-unavailable"]').text()).toContain('NFC だけでは入れません')
    expect(wrapper.find('[data-testid="vein-add-device-unavailable"]').text()).toContain('顔認証で入ってください')
    // 機体が無くても「顔認証でやる」は出す
    expect(wrapper.find('[data-testid="manager-face-start"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('★ 「顔認証でやる」で顔認証の段へ進み、一致したら運行管理者として入る (Refs ippoan/alc-app#975)', async () => {
    const wrapper = await mountGate('manager')
    await readNfc(wrapper, '0006')
    expect(wrapper.find('[data-testid="manager-face-start"]').text()).toBe('顔認証でやる')
    await wrapper.find('[data-testid="manager-face-start"]').trigger('click')
    await settle(wrapper)
    expect(faceSyncMock).toHaveBeenCalledWith({ force: true })
    const face = wrapper.findComponent({ name: 'FaceAuth' })
    expect(face.props('employeeId')).toBe('emp-test-6')
    face.vm.$emit('result', { verified: true, similarity: 0.9 })
    await settle(wrapper)
    expect(wrapper.text()).toContain('としてログイン中')
    expect(setManagerIdMock).toHaveBeenCalledWith('emp-test-6')
    expect(setVerifiedManagerMock).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'emp-test-6' }))
    wrapper.unmount()
  })

  it('★ 顔認証の段の「指静脈に戻る」で NFC の段 (指を足すカード) に戻る。指を足している間は押せない', async () => {
    const wrapper = await mountGate('manager')
    await readNfcAndChooseFace(wrapper, '0006')
    await wrapper.findAll('button').find(b => b.text() === '指静脈に戻る')!.trigger('click')
    await settle(wrapper)
    expect(wrapper.findComponent({ name: 'FaceAuth' }).exists()).toBe(false)
    expect(wrapper.find('[data-testid="vein-add-device-card"]').exists()).toBe(true)
    addState.adding.value = true
    await settle(wrapper)
    expect(wrapper.find('[data-testid="manager-face-start"]').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })

  it('★ 顔認証の「× 中止」で NFC の段 (指を足すカード) に戻る', async () => {
    const wrapper = await mountGate('manager')
    await readNfcAndChooseFace(wrapper, '0006')
    wrapper.findComponent({ name: 'FaceAuth' }).vm.$emit('cancel')
    await settle(wrapper)
    expect(wrapper.findComponent({ name: 'FaceAuth' }).exists()).toBe(false)
    expect(wrapper.find('[data-testid="vein-add-device-card"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('顔が承認されていなければ「顔認証でやる」でも入れず、理由を出す (指を足すカードは残る)', async () => {
    employee.value = { ...employee.value, face_approval_status: 'pending' }
    const wrapper = await mountGate('manager')
    await readNfcAndChooseFace(wrapper, '0006')
    expect(wrapper.text()).toContain('承認待ち')
    expect(faceSyncMock).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="vein-add-device-card"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('権限が無い人には足させない (理由を出す)', async () => {
    employee.value = { ...employee.value, role: ['driver'] }
    const wrapper = await mountGate('manager')
    await readNfc(wrapper, '0006')
    expect(wrapper.text()).toContain('運行管理者の権限がありません')
    expect(wrapper.find('[data-testid="vein-add-device-card"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('指静脈で入る流れは変わらない。ログアウトで控えを片付ける', async () => {
    const wrapper = await mountGate('manager')
    await veinOpts!.onEmployee(employee.value as never)
    await settle(wrapper)
    expect(wrapper.text()).toContain('としてログイン中')
    expect(wrapper.find('[data-testid="vein-add-device"]').exists()).toBe(false)
    await wrapper.findAll('button').find(b => b.text() === 'ログアウト')!.trigger('click')
    expect(addDevice.reset).toHaveBeenCalled()
    wrapper.unmount()
  })

  describe('席でかざした携帯 (社員アプリ、Refs ippoan/alc-app#1250)', () => {
    const tap = async (w: Awaited<ReturnType<typeof mountGate>>) => {
      hubCardHandler!('PHONE', [PHONE_ANSWER], 'vein-station')
      await settle(w)
    }

    it('★ 検算の通った人で本人を決める。カードと同じく、それだけではログインしない', async () => {
      phoneVerify.mockResolvedValue([{ index: 0, employee_id: 'emp-phone' }])
      getEmployeeByIdMock.mockResolvedValue(employee.value)
      const wrapper = await mountGate('manager')
      await tap(wrapper)
      expect(getEmployeeByIdMock).toHaveBeenCalledWith('emp-phone', 'manager-device')
      expect(wrapper.find('[data-testid="vein-add-device-card"]').exists()).toBe(true)
      expect(wrapper.text()).not.toContain('としてログイン中')
      wrapper.unmount()
    })

    it('★ 検算が通らなければ、かざし直しを案内する。管理者の入口では受けない', async () => {
      phoneVerify.mockReset().mockResolvedValue([])
      const wrapper = await mountGate('manager')
      await tap(wrapper)
      expect(wrapper.text()).toContain('携帯を確かめられませんでした')
      wrapper.unmount()
      phoneVerify.mockClear()
      const admin = await mountGate('admin')
      await tap(admin)
      expect(phoneVerify).not.toHaveBeenCalled()
      admin.unmount()
    })
  })

  describe('席で読んだカード (警告デバイス / USB の機体の社員証)', () => {
    const touch = async (w: Awaited<ReturnType<typeof mountGate>>, lookupId: string) => {
      alarm.cardRead.value = { seq: (alarm.cardRead.value?.seq ?? 0) + 1, lookupId }
      await settle(w)
    }
    beforeEach(() => {
      alarm.cardRead = ref(null)
      lookupEmployeeByCardMock.mockClear()
      lookupEmployeeByCardMock.mockImplementation(async () => employee.value)
      hubOffMock.mockClear()
    })

    it('★ 警告デバイスのカード → カードの台帳を運行管理者席の鍵で引き、NFC と同じく足すボタンを出す', async () => {
      const wrapper = await mountGate('manager')
      await touch(wrapper, '0123456789abcdef')
      expect(lookupEmployeeByCardMock).toHaveBeenCalledWith('0123456789abcdef', 'manager-device')
      expect(getEmployeeByNfcIdMock).not.toHaveBeenCalled()
      expect(wrapper.find('[data-testid="vein-add-device-card"]').text()).toContain('テスト五郎さん')
      wrapper.unmount()
      expect(hubOffMock).toHaveBeenCalledTimes(1)
    })

    it('★ USB の機体のカードの行 (社員証の `TIMECARD`・免許証の `NFC_LICENSE`) も同じく受け、知らない行は引かない', async () => {
      const wrapper = await mountGate('manager')
      hubCardHandler!('FC1200', ['state=ready'], 'vein-station')
      await settle(wrapper)
      expect(lookupEmployeeByCardMock).not.toHaveBeenCalled()
      hubCardHandler!('TIMECARD', ['card_id=04a1b2c3', 'card_kind=nfca_uid'], 'vein-station')
      await settle(wrapper)
      expect(lookupEmployeeByCardMock).toHaveBeenCalledWith('04a1b2c3', 'manager-device')
      expect(wrapper.find('[data-testid="vein-add-device-card"]').exists()).toBe(true)
      wrapper.unmount()

      lookupEmployeeByCardMock.mockClear()
      const again = await mountGate('manager')
      hubCardHandler!('NFC_LICENSE', ['issue=20230609', 'expiry=20280513'], 'vein-station')
      await settle(again)
      expect(lookupEmployeeByCardMock).toHaveBeenCalledWith('2023060920280513', 'manager-device')
      again.unmount()
    })

    it('免許証の NFC (NfcStatus) の照会中に同じタッチの行が届いても、引くのは 1 回だけ', async () => {
      const wrapper = await mountGate('manager')
      getEmployeeByNfcIdMock.mockImplementationOnce(() => new Promise(() => {}))
      wrapper.findComponent(NfcStatusStub).vm.$emit('read', '2023060920280513')
      hubCardHandler!('NFC_LICENSE', ['issue=20230609', 'expiry=20280513'], 'vein-station')
      await settle(wrapper)
      expect(getEmployeeByNfcIdMock).toHaveBeenCalledTimes(1)
      expect(lookupEmployeeByCardMock).not.toHaveBeenCalled()
      wrapper.unmount()
    })

    it('登録されていないカードは理由を出し、照会の失敗はその文言を出す', async () => {
      const wrapper = await mountGate('manager')
      lookupEmployeeByCardMock.mockRejectedValueOnce(Object.assign(new Error('not found'), { status: 404 }))
      await touch(wrapper, '04a1b2c3')
      expect(wrapper.text()).toContain('このカードは登録されていません')
      lookupEmployeeByCardMock.mockRejectedValueOnce(new Error('通信できませんでした'))
      await touch(wrapper, '04a1b2c3')
      expect(wrapper.text()).toContain('通信できませんでした')
      wrapper.unmount()
    })

    it('照会中の 2 枚目・システム管理者の入口・顔認証の段では引かない', async () => {
      const resolvers: Array<(v: unknown) => void> = []
      lookupEmployeeByCardMock.mockImplementation(() => new Promise((resolve) => { resolvers.push(resolve as (v: unknown) => void) }))
      const wrapper = await mountGate('manager')
      await touch(wrapper, '04a1b2c3')
      await touch(wrapper, '04a1b2c4')
      expect(lookupEmployeeByCardMock).toHaveBeenCalledTimes(1)
      resolvers[0]!(employee.value)
      await settle(wrapper)
      wrapper.unmount()

      lookupEmployeeByCardMock.mockClear()
      const admin = await mountGate('admin')
      await touch(admin, '04a1b2c3')
      expect(lookupEmployeeByCardMock).not.toHaveBeenCalled()
      admin.unmount()
    })
  })

  it('システム管理者の入口は今までどおり (社員番号 + 顔認証)', async () => {
    employee.value = { ...employee.value, role: ['admin'], face_approval_status: 'approved' }
    const admin = await mountGate('admin')
    await submitCode(admin, '0006')
    expect(admin.findComponent({ name: 'FaceAuth' }).exists()).toBe(true)
    expect(admin.find('[data-testid="vein-add-device-card"]').exists()).toBe(false)
    admin.unmount()
  })
})

describe('RoleAuthGate — 照合・指の追加の間は「機体を使用中」と申告する (Refs ippoan/alc-app-s3#352)', () => {
  beforeEach(() => {
    resetReloadContext()
    addState.adding.value = false
  })

  it('★ 指静脈の照合中・この端末の指の追加中だけ isDeviceBusy が真 (ファームの更新を待たせる)', async () => {
    const wrapper = await mountGate('manager')
    const { isDeviceBusy } = useKioskScreen()
    expect(isDeviceBusy.value).toBe(false)
    veinState.busy.value = true
    expect(isDeviceBusy.value).toBe(true)
    veinState.busy.value = false
    addState.adding.value = true
    expect(isDeviceBusy.value).toBe(true)
    addState.adding.value = false
    expect(isDeviceBusy.value).toBe(false)
    wrapper.unmount()
  })
})

describe('RoleAuthGate — 運行管理者は LINE WORKS ログインでも入れる', () => {
  const linked = { id: 'emp-test-lw', name: 'テスト管理', role: ['manager'] }

  beforeEach(() => {
    setManagerIdMock.mockClear()
    updateDeviceLastLoginMock.mockClear()
  })

  it('ログイン前は入口に LINE WORKS の欄を出し、ドメインを入れて押すと運行管理者の画面へ戻るログインへ進む', async () => {
    const original = window.location
    const loc = { href: '', origin: 'https://alc.example.test' }
    Object.defineProperty(window, 'location', { configurable: true, value: loc })
    try {
      const wrapper = await mountGate('manager')
      expect(getMyLinkedEmployeeMock).not.toHaveBeenCalled()
      const button = wrapper.find('[data-testid="lineworks-login-button"]')
      expect(button.attributes('disabled')).toBeDefined()
      await wrapper.find('[data-testid="lineworks-address"]').setValue(' example.test ')
      await button.trigger('click')
      expect(loc.href).toContain('/oauth/lineworks/redirect?address=example.test&redirect_uri=')
      expect(decodeURIComponent(loc.href)).toContain('redirect_uri=https://alc.example.test/?role=manager')
      wrapper.unmount()
    }
    finally {
      Object.defineProperty(window, 'location', { configurable: true, value: original })
    }
  })

  it('前回ログインに使ったドメイン/メールを欄に出し、押したときの値を次回のために残す', async () => {
    localStorage.setItem('alc:lineworks-address', 'saved.example.test')
    const original = window.location
    const loc = { href: '', origin: 'https://alc.example.test' }
    Object.defineProperty(window, 'location', { configurable: true, value: loc })
    try {
      const wrapper = await mountGate('manager')
      const input = wrapper.find('[data-testid="lineworks-address"]')
      expect((input.element as HTMLInputElement).value).toBe('saved.example.test')
      await input.setValue(' other.example.test ')
      await wrapper.find('[data-testid="lineworks-login-button"]').trigger('click')
      expect(localStorage.getItem('alc:lineworks-address')).toBe('other.example.test')
      wrapper.unmount()
    }
    finally {
      Object.defineProperty(window, 'location', { configurable: true, value: original })
      localStorage.removeItem('alc:lineworks-address')
    }
  })

  it('★ ?tab= を開いた状態でログインすると、戻り先にそのタブを付ける (Refs yhonda-ohishi-alc/alc-app#676)', async () => {
    const original = window.location
    const loc = { href: '', origin: 'https://alc.example.test', search: '?role=manager&tab=schedules' }
    Object.defineProperty(window, 'location', { configurable: true, value: loc })
    try {
      const wrapper = await mountGate('manager')
      await wrapper.find('[data-testid="lineworks-address"]').setValue('example.test')
      await wrapper.find('[data-testid="lineworks-login-button"]').trigger('click')
      expect(decodeURIComponent(loc.href)).toContain('redirect_uri=https://alc.example.test/?role=manager&tab=schedules')
      wrapper.unmount()
    }
    finally {
      Object.defineProperty(window, 'location', { configurable: true, value: original })
    }
  })

  it('システム管理者の入口には LINE WORKS の欄を出さず、ログイン中でも結び付けを引かない', async () => {
    auth.loggedIn.value = true
    const wrapper = await mountGate('admin')
    await settle(wrapper)
    expect(wrapper.find('[data-testid="lineworks-login"]').exists()).toBe(false)
    expect(getMyLinkedEmployeeMock).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('結び付いた社員が運行管理者なら、指静脈なしで通して端末に控える', async () => {
    getMyLinkedEmployeeMock.mockResolvedValueOnce({ employee: linked })
    auth.loggedIn.value = true
    const wrapper = await mountGate('manager')
    await settle(wrapper)
    expect(wrapper.text()).toContain('テスト管理 (運行管理者) としてログイン中')
    expect(setManagerIdMock).toHaveBeenCalledWith('emp-test-lw')
    expect(updateDeviceLastLoginMock).toHaveBeenCalledWith('device-test-1', 'emp-test-lw', 'テスト管理', ['manager'])
    wrapper.unmount()
  })

  it('ログアウトは LINE WORKS のセッションごと切る。セッションが切れたら画面も閉じる', async () => {
    getMyLinkedEmployeeMock.mockResolvedValue({ employee: linked })
    auth.loggedIn.value = true
    const wrapper = await mountGate('manager')
    await settle(wrapper)
    const logout = wrapper.findAll('button').find(b => b.text() === 'ログアウト')!
    await logout.trigger('click')
    expect(logoutInPlaceMock).toHaveBeenCalledTimes(1)
    expect(logoutInPlaceMock).toHaveBeenCalledWith('lineworks_gate')
    expect(setManagerIdMock).toHaveBeenLastCalledWith(null)
    expect(wrapper.text()).toContain('運行管理者認証')
    wrapper.unmount()

    // 無操作のログアウトなどでセッションが切れた
    const again = await mountGate('manager')
    await settle(again)
    expect(again.text()).toContain('としてログイン中')
    auth.loggedIn.value = false
    await settle(again)
    expect(again.text()).toContain('運行管理者認証')
    expect(logoutInPlaceMock).toHaveBeenCalledTimes(2)
    again.unmount()
    getMyLinkedEmployeeMock.mockReset()
    getMyLinkedEmployeeMock.mockResolvedValue({ employee: null })
  })

  it('結び付けが無い・権限が無い・引けないときは通さず理由を出す', async () => {
    auth.loggedIn.value = true
    const none = await mountGate('manager')
    await settle(none)
    expect(none.text()).toContain('ログイン中のアカウントに結び付いた社員がいません')
    expect(setManagerIdMock).not.toHaveBeenCalled()
    none.unmount()

    getMyLinkedEmployeeMock.mockResolvedValueOnce({ employee: { ...linked, role: ['driver'] } })
    const driver = await mountGate('manager')
    await settle(driver)
    expect(driver.text()).toContain('テスト管理さんには運行管理者の権限がありません (現在のロール: driver)')
    driver.unmount()

    getMyLinkedEmployeeMock.mockRejectedValueOnce(new Error(AUTH_FAILED))
    const failed = await mountGate('manager')
    await settle(failed)
    expect(failed.text()).toContain(AUTH_FAILED)
    expect(setManagerIdMock).not.toHaveBeenCalled()
    failed.unmount()
  })

  it('前のログイン (Google) で引いている途中に LINE WORKS のトークンへ替わったら、前の結果を捨てて引き直す', async () => {
    let resolveFirst!: (v: { employee: null }) => void
    getMyLinkedEmployeeMock
      .mockImplementationOnce(() => new Promise(r => { resolveFirst = r }))
      .mockResolvedValueOnce({ employee: linked })
    auth.user.value = { id: 'user-google' }
    auth.loggedIn.value = true
    const wrapper = await mountGate('manager')
    await wrapper.vm.$nextTick()
    auth.user.value = { id: 'user-lineworks' }
    await wrapper.vm.$nextTick()
    resolveFirst({ employee: null })
    await settle(wrapper)
    expect(getMyLinkedEmployeeMock).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).not.toContain('ログイン中のアカウントに結び付いた社員がいません')
    expect(wrapper.text()).toContain('テスト管理 (運行管理者) としてログイン中')
    wrapper.unmount()
  })

  it('結び付けが無いと出た後でも、ログインが替われば引き直す', async () => {
    auth.user.value = { id: 'user-google' }
    auth.loggedIn.value = true
    const wrapper = await mountGate('manager')
    await settle(wrapper)
    expect(wrapper.text()).toContain('ログイン中のアカウントに結び付いた社員がいません')
    getMyLinkedEmployeeMock.mockResolvedValueOnce({ employee: linked })
    auth.user.value = { id: 'user-lineworks' }
    await settle(wrapper)
    expect(wrapper.text()).toContain('テスト管理 (運行管理者) としてログイン中')
    wrapper.unmount()
  })

  it('確かめている間は欄の代わりに「確認中」を出し、二重に引かない', async () => {
    let resolve!: (v: { employee: null }) => void
    getMyLinkedEmployeeMock.mockImplementationOnce(() => new Promise(r => { resolve = r }))
    auth.loggedIn.value = true
    const wrapper = await mountGate('manager')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="lineworks-login"]').text()).toContain('確認中...')
    auth.loggedIn.value = false
    await wrapper.vm.$nextTick()
    auth.loggedIn.value = true
    await wrapper.vm.$nextTick()
    expect(getMyLinkedEmployeeMock).toHaveBeenCalledTimes(1)
    resolve({ employee: null })
    await settle(wrapper)
    expect(wrapper.find('[data-testid="lineworks-address"]').exists()).toBe(true)
    wrapper.unmount()
  })
})

describe('RoleAuthGate — スマホでログイン (Refs ippoan/alc-app#1228)', () => {
  const linked = { id: 'emp-test-bt', name: 'テスト管理', role: ['manager'] }
  const card = '[data-testid="bt-login"]'
  const start = '[data-testid="bt-login-start"]'

  beforeEach(() => {
    vi.clearAllMocks()
    bt.settings.value = { phone: { address: 'AA:BB:CC:00:11:22', name: 'テストの携帯' } }
  })
  afterEach(() => {
    bt.settings.value = { phone: null }
    bt.keptUntil.value = null
    bt.checking.value = false
    bt.message.value = null
    bt.extensionAbsent.value = false
    bt.expired.value = false
    bt.deskMin.value = null
  })

  it('★ 設定が無い・拡張が無い PC と、システム管理者の入口には何も出さない', async () => {
    const admin = await mountGate('admin')
    expect(admin.find(card).exists()).toBe(false)
    expect(bt.setGatePassed).not.toHaveBeenCalled()
    admin.unmount()
    const wrapper = await mountGate('manager')
    expect(wrapper.find(card).exists()).toBe(true)
    bt.extensionAbsent.value = true
    await settle(wrapper)
    expect(wrapper.find(card).exists()).toBe(false)
    bt.extensionAbsent.value = false
    bt.settings.value = { phone: null }
    await settle(wrapper)
    expect(wrapper.find(card).exists()).toBe(false)
    wrapper.unmount()
  })

  it.each([[true, 'bt_phone'], [false, null]])('★ 期限切れ (%s) のときだけ、LINE WORKS ログインで覚え直す', async (expired, keep) => {
    bt.expired.value = expired
    bt.message.value = '期限が切れました'
    const original = window.location
    const loc = { href: '', origin: 'https://alc.example.test' }
    Object.defineProperty(window, 'location', { configurable: true, value: loc })
    try {
      const wrapper = await mountGate('manager')
      expect(wrapper.find(start).exists()).toBe(!expired)
      await wrapper.find('[data-testid="lineworks-address"]').setValue('example.test')
      await wrapper.find('[data-testid="lineworks-login-button"]').trigger('click')
      expect(new URL(loc.href).searchParams.get('keep')).toBe(keep)
      wrapper.unmount()
    }
    finally {
      Object.defineProperty(window, 'location', { configurable: true, value: original })
      localStorage.removeItem('alc:lineworks-address')
    }
  })

  it('★ 「机の上に限る」人には、確認中も・理由が無いときも、携帯を机の上に置くように書く', async () => {
    bt.deskMin.value = -55
    bt.checking.value = true
    const wrapper = await mountGate('manager')
    expect(wrapper.find(card).text()).toContain('携帯を机の上に置いてください')
    bt.checking.value = false
    await settle(wrapper)
    expect(wrapper.find('[data-testid="bt-login-message"]').text()).toContain('携帯を机の上に置いて')
    bt.message.value = '理由'
    await settle(wrapper)
    expect(wrapper.find('[data-testid="bt-login-message"]').text()).toBe('理由')
    wrapper.unmount()
  })

  it('★ 確認中は「携帯を確認しています」、済んだら理由と「スマホで入る」', async () => {
    bt.checking.value = true
    const wrapper = await mountGate('manager')
    expect(wrapper.find(card).text()).toBe('携帯を確認しています')
    bt.checking.value = false
    bt.message.value = '携帯が応答しませんでした'
    await settle(wrapper)
    expect(wrapper.find('[data-testid="bt-login-message"]').text()).toBe('携帯が応答しませんでした')
    await wrapper.find(start).trigger('click')
    expect(bt.resume).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('★ ログインが入ったら LINE WORKS と同じ道で通し、切れたら入口に戻す (手動のログアウト扱いにはしない)', async () => {
    getMyLinkedEmployeeMock.mockResolvedValueOnce({ employee: linked })
    const wrapper = await mountGate('manager')
    expect(bt.setGatePassed).toHaveBeenLastCalledWith(false)
    auth.user.value = { id: 'owner' }
    auth.loggedIn.value = true
    await settle(wrapper)
    expect(wrapper.text()).toContain('テスト管理 (運行管理者) としてログイン中')
    expect(bt.setGatePassed).toHaveBeenLastCalledWith(true)
    auth.user.value = null
    auth.loggedIn.value = false
    await settle(wrapper)
    expect(wrapper.text()).toContain('運行管理者認証')
    expect(bt.setGatePassed).toHaveBeenLastCalledWith(false)
    expect(bt.pause).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('★ 「ログアウト」を押したら、自動で入り直さないように止める', async () => {
    getMyLinkedEmployeeMock.mockResolvedValueOnce({ employee: linked })
    auth.loggedIn.value = true
    const wrapper = await mountGate('manager')
    await settle(wrapper)
    await wrapper.findAll('button').find(b => b.text() === 'ログアウト')!.trigger('click')
    expect(bt.pause).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('携帯で入っているのに社員を引けなかったときは、押すと引き直す', async () => {
    bt.keptUntil.value = Date.now()
    getMyLinkedEmployeeMock.mockRejectedValueOnce(new Error(AUTH_FAILED)).mockResolvedValueOnce({ employee: linked })
    auth.loggedIn.value = true
    const wrapper = await mountGate('manager')
    await settle(wrapper)
    expect(wrapper.text()).toContain(AUTH_FAILED)
    await wrapper.find(start).trigger('click')
    await settle(wrapper)
    expect(bt.resume).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('としてログイン中')
    wrapper.unmount()
  })
})

describe('RoleAuthGate — 開発者の Google ログインなら (端末は問わない)、運行管理者の画面へそのまま入れる (Refs ippoan/alc-app#983)', () => {
  const DEV_ENTER = '[data-testid="dev-manager-enter"]'
  const DEV_KINDS: DeviceTokenKind[] = ['kiosk', 'manager-device', 'bp-station']
  /** ログインを差し替える */
  function loginAs(email: string) {
    auth.loggedIn.value = true
    auth.user.value = { id: 'user-test-dev', email }
  }

  beforeEach(() => {
    setManagerIdMock.mockClear()
    updateDeviceLastLoginMock.mockClear()
  })
  afterEach(() => {
    for (const kind of DEV_KINDS) noteDeviceToken(kind, null)
  })

  it('開発用の端末 + 開発者のメール → ボタンが出て、押すと中身が出る (社員は特定せず、最終ログインも記録しない)', async () => {
    noteDeviceToken('kiosk', devDeviceJwt())
    loginAs('M.Tama.Ramu@gmail.com')
    const wrapper = await mountSuspended(RoleAuthGate, {
      props: { requiredRole: 'manager' },
      global: { stubs },
      slots: { default: '<div data-testid="gate-content">中身</div>' },
    })
    await settle(wrapper)
    expect(wrapper.find('[data-testid="gate-content"]').exists()).toBe(false)
    const button = wrapper.find(DEV_ENTER)
    expect(button.text()).toBe('開発者として運行管理者の画面に入る')
    await button.trigger('click')
    await settle(wrapper)
    expect(wrapper.find('[data-testid="gate-content"]').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('としてログイン中')
    expect(updateDeviceLastLoginMock).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('★ 前の運行管理者の ID が残っていても、押すと消してから入る (開発者の操作を前の人の名前で記録しない)', async () => {
    noteDeviceToken('manager-device', devDeviceJwt())
    managerAuth.id.value = 'emp-previous-manager'
    loginAs('m.tama.ramu@gmail.com')
    const wrapper = await mountGate('manager')
    await settle(wrapper)
    await wrapper.find(DEV_ENTER).trigger('click')
    await settle(wrapper)
    expect(setManagerIdMock).toHaveBeenCalledWith(null)
    expect(setManagerIdMock).not.toHaveBeenCalledWith(expect.any(String))
    expect(managerAuth.id.value).toBeNull()
    wrapper.unmount()
  })

  it.each([
    'ohishi.yoshitaka.honda@ohishiunyusouko',
    'ohishi.yoshitaka.honda@ohishiunyusouko.com',
  ])('★ 開発用の端末でも、LINE WORKS の本多のログイン (%s) では出さない (サーバーは開発の軸を開けないため)', async (email) => {
    noteDeviceToken('kiosk', devDeviceJwt())
    loginAs(email)
    const wrapper = await mountGate('manager')
    await settle(wrapper)
    expect(wrapper.find(DEV_ENTER).exists()).toBe(false)
    wrapper.unmount()
  })

  it('開発用の端末でも、他のメール・未ログインでは出さない', async () => {
    noteDeviceToken('kiosk', devDeviceJwt())
    loginAs('someone@example.test')
    const other = await mountGate('manager')
    await settle(other)
    expect(other.find(DEV_ENTER).exists()).toBe(false)
    other.unmount()

    auth.loggedIn.value = false
    auth.user.value = null
    const anonymous = await mountGate('manager')
    await settle(anonymous)
    expect(anonymous.find(DEV_ENTER).exists()).toBe(false)
    anonymous.unmount()
  })

  it('★ 本番の端末 (印が無い) でも、開発者の Google ログインなら出て、押すと入れる', async () => {
    loginAs('m.tama.ramu@gmail.com')
    const wrapper = await mountGate('manager')
    await settle(wrapper)
    await wrapper.find(DEV_ENTER).trigger('click')
    await settle(wrapper)
    expect(setManagerIdMock).toHaveBeenCalledWith(null)
    wrapper.unmount()
  })

  it('本番の端末で、他のメールでは出さない', async () => {
    loginAs('someone@example.test')
    const wrapper = await mountGate('manager')
    await settle(wrapper)
    expect(wrapper.find(DEV_ENTER).exists()).toBe(false)
    wrapper.unmount()
  })

  it('システム管理者の入口には出さない', async () => {
    noteDeviceToken('kiosk', devDeviceJwt())
    auth.user.value = { id: 'user-test-dev', email: 'm.tama.ramu@gmail.com' }
    const wrapper = await mountGate('admin')
    await settle(wrapper)
    expect(wrapper.find(DEV_ENTER).exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('RoleAuthGate — 前にこの PC で入った運行管理者は、顔認証だけで入れる (Refs ippoan/alc-app#1114)', () => {
  const KEY = 'alc_last_gate_manager_id'
  const LAST = { id: 'emp-last', name: 'テスト控え', role: ['manager'], face_approval_status: 'approved' }
  // カメラと照合 (FaceAuth) だけを差し替え、同期・未登録の断りは実物の FaceIdentityOption を通す
  const FaceAuthStub = { name: 'FaceAuth', props: ['employeeId', 'mode', 'logContext'], emits: ['result', 'cancel'], template: '<div data-testid="face-auth" />' }
  const mountLast = (requiredRole: 'manager' | 'admin' = 'manager') => mountSuspended(RoleAuthGate, {
    props: { requiredRole }, global: { stubs: { ...stubs, FaceAuth: FaceAuthStub } }, slots: { default: '<div data-testid="gate-content" />' },
  })
  type Wrapper = Awaited<ReturnType<typeof mountLast>>
  const card = (w: Wrapper) => w.find('[data-testid="last-manager"]')
  const faceAuth = (w: Wrapper) => w.findComponent(FaceAuthStub)
  const entered = (w: Wrapper) => w.find('[data-testid="gate-content"]').exists()
  const methodsShown = (w: Wrapper) => (w.find('[data-testid="gate-methods"]').element as HTMLElement).style.display !== 'none'
  const httpError = (status: number) => Object.assign(new Error('x'), { status })
  async function open(emp: unknown = LAST) {
    localStorage.setItem(KEY, 'emp-last')
    getEmployeeByIdMock.mockResolvedValue(emp)
    const w = await mountLast()
    await settle(w)
    return w
  }
  async function startFace(w: Wrapper) {
    await w.find('[data-testid="face-identity-start"]').trigger('click')
    await settle(w)
    await settle(w)
  }

  beforeEach(() => {
    faceSyncMock.mockClear()
    setVerifiedManagerMock.mockClear()
    lookupEmployeeByCardMock.mockClear()
    addState.adding.value = false
    alarm.cardRead = ref(null)
    employee.value = { id: 'emp-test-1', name: 'テスト太郎', role: ['manager'], face_approval_status: 'approved' }
  })

  describe('控え', () => {
    it('★ 指静脈で入ると id だけを控える (氏名は残さない)。ログアウトでは消さず、入口にその人を出す', async () => {
      const w = await mountLast()
      await settle(w)
      expect(card(w).exists()).toBe(false)
      await veinOpts!.onEmployee({ ...employee.value, name: 'テスト氏名' } as never, null)
      await settle(w)
      expect(localStorage.getItem(KEY)).toBe('emp-test-1')
      expect(JSON.stringify({ ...localStorage })).not.toContain('テスト氏名')
      getEmployeeByIdMock.mockResolvedValue(employee.value)
      await w.findAll('button').find(b => b.text() === 'ログアウト')!.trigger('click')
      await settle(w)
      expect(localStorage.getItem(KEY)).toBe('emp-test-1')
      expect(card(w).text()).toContain('テスト太郎さんとして顔認証で入る')
      w.unmount()
    })

    it('★ NFC で決めた人の顔認証・Android の指紋・LINE WORKS で入っても控える', async () => {
      for (const pass of [
        (w: Wrapper) => faceAuth(w).vm.$emit('result', { verified: true, similarity: 0.9 }),
        () => window.dispatchEvent(new CustomEvent('fingerprint-result', { detail: { success: true } })),
      ]) {
        localStorage.removeItem(KEY)
        const w = await mountLast()
        await readNfcAndChooseFace(w, '0001')
        await settle(w)
        expect(localStorage.getItem(KEY)).toBeNull()
        pass(w)
        await settle(w)
        expect(entered(w)).toBe(true)
        expect(localStorage.getItem(KEY)).toBe('emp-test-1')
        w.unmount()
      }

      auth.loggedIn.value = true
      auth.user.value = { id: 'u-lw' }
      getMyLinkedEmployeeMock.mockResolvedValueOnce({ employee: { id: 'emp-lw', name: 'テスト管理', role: ['manager'] } })
      const lw = await mountLast()
      await settle(lw)
      expect(localStorage.getItem(KEY)).toBe('emp-lw')
      lw.unmount()
    })

    it.each([['済んで', true], ['失敗して', false]])('★ LINE WORKS で入った人のログアウトが%sから、控えの人を取り直して出す', async (_name, ok) => {
      auth.loggedIn.value = true
      auth.user.value = { id: 'u-lw' }
      getMyLinkedEmployeeMock.mockResolvedValueOnce({ employee: { id: 'emp-lw', name: 'テスト管理', role: ['manager'] } })
      const w = await mountLast()
      await settle(w)
      getEmployeeByIdMock.mockClear().mockResolvedValue({ ...LAST, id: 'emp-lw', name: 'テスト管理' })
      let finish!: () => void
      logoutInPlaceMock.mockReturnValueOnce(new Promise<void>((resolve, reject) => { finish = ok ? resolve : () => reject(new Error('net')) }))
      await w.findAll('button').find(b => b.text() === 'ログアウト')!.trigger('click')
      await settle(w)
      expect(getEmployeeByIdMock).not.toHaveBeenCalled()
      finish()
      await settle(w)
      expect(getEmployeeByIdMock).toHaveBeenCalledWith('emp-lw', 'manager-device')
      expect(card(w).text()).toContain('テスト管理さんとして顔認証で入る')
      w.unmount()
    })

    it('★ 開発者として入っても控えは変わらない。顔認証を途中でやめた人も、入った人として控えない', async () => {
      auth.loggedIn.value = true
      auth.user.value = { id: 'u-dev', email: 'm.tama.ramu@gmail.com' }
      const w = await open()
      await readNfcAndChooseFace(w, '0001')
      await settle(w)
      faceAuth(w).vm.$emit('cancel')
      await settle(w)
      await w.find('[data-testid="dev-manager-enter"]').trigger('click')
      await settle(w)
      expect(entered(w)).toBe(true)
      expect(localStorage.getItem(KEY)).toBe('emp-last')
      expect(setVerifiedManagerMock).not.toHaveBeenCalled()
      w.unmount()
    })

    it('★ システム管理者の入口では控えも出しもしない', async () => {
      localStorage.setItem(KEY, 'emp-last')
      getEmployeeByIdMock.mockResolvedValue(LAST)
      const w = await mountLast('admin')
      await settle(w)
      expect(card(w).exists()).toBe(false)
      expect(getEmployeeByIdMock).not.toHaveBeenCalled()
      await veinOpts!.onEmployee({ ...employee.value, role: ['admin'] } as never, null)
      await settle(w)
      expect(entered(w)).toBe(true)
      expect(localStorage.getItem(KEY)).toBe('emp-last')
      w.unmount()
    })
  })

  describe('入口を開いたときの取り直し', () => {
    it('★ 席の鍵で取り直し、名前とボタンを出す。出しただけでは入れない。今までの入り方も残る (社員番号の欄は無い)', async () => {
      const w = await open()
      expect(getEmployeeByIdMock).toHaveBeenCalledWith('emp-last', 'manager-device')
      expect(card(w).text()).toContain('テスト控えさんとして顔認証で入る')
      expect(entered(w)).toBe(false)
      expect(methodsShown(w)).toBe(true)
      expect(w.find('[data-testid="nfc-status"]').exists()).toBe(true)
      expect(w.find('[data-testid="lineworks-login"]').exists()).toBe(true)
      expect(w.find('input[placeholder^="社員番号"]').exists()).toBe(false)
      w.unmount()
    })

    it.each([
      ['権限を失った', () => Promise.resolve({ ...LAST, role: ['driver'] }), null],
      ['退職日を過ぎた', () => Promise.resolve({ ...LAST, retire_date: '2020-01-01' }), null],
      ['居なくなった (404)', () => Promise.reject(httpError(404)), null],
      ['サーバーの失敗 (500)', () => Promise.reject(httpError(500)), 'emp-last'],
      ['通信・席の鍵の失敗', () => Promise.reject(new Error('Failed to fetch')), 'emp-last'],
      ['中身の無い失敗', () => Promise.reject(null), 'emp-last'],
    ])('★ %s → ボタンは出さない', async (_name, reply, kept) => {
      localStorage.setItem(KEY, 'emp-last')
      getEmployeeByIdMock.mockImplementation(reply)
      const w = await mountLast()
      await settle(w)
      expect(card(w).exists()).toBe(false)
      expect(localStorage.getItem(KEY)).toBe(kept)
      w.unmount()
    })

    it.each([
      ['ほかの人が入った', async (w: Wrapper) => { await veinOpts!.onEmployee(employee.value as never, null); await settle(w) }, 'emp-test-1'],
      ['画面を離れた', async (w: Wrapper) => { w.unmount() }, 'emp-last'],
    ])('取り直しを待つ間に%s → 遅れて届いた 404 で控えを消さない', async (_name, act, kept) => {
      localStorage.setItem(KEY, 'emp-last')
      let fail!: (e: unknown) => void
      getEmployeeByIdMock.mockReturnValue(new Promise((_, reject) => { fail = reject }))
      const w = await mountLast()
      await act(w)
      fail(httpError(404))
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(localStorage.getItem(KEY)).toBe(kept)
    })

    it('「この人の控えを消す」で消える', async () => {
      const w = await open()
      await w.find('[data-testid="last-manager-forget"]').trigger('click')
      expect(card(w).exists()).toBe(false)
      expect(localStorage.getItem(KEY)).toBeNull()
      w.unmount()
    })
  })

  describe('顔認証', () => {
    it('★ 顔が一致したら入れ、生体で確かめた運行管理者として控える。履歴の画面の名前は manager・席の鍵', async () => {
      const w = await open()
      await startFace(w)
      expect(faceAuth(w).props()).toMatchObject({ employeeId: 'emp-last', mode: 'verify', logContext: { screen: 'manager', scope: 'manager-device' } })
      expect(faceSyncMock).toHaveBeenCalledWith({ force: true, scope: 'manager-device' })
      expect(entered(w)).toBe(false)
      faceAuth(w).vm.$emit('result', { verified: true, similarity: 0.9 })
      await settle(w)
      expect(entered(w)).toBe(true)
      expect(w.text()).toContain('テスト控え (運行管理者) としてログイン中')
      expect(setVerifiedManagerMock).toHaveBeenCalledWith(expect.objectContaining({ id: 'emp-last', name: 'テスト控え' }))
      w.unmount()
    })

    it('★ 顔が合わなければ入れない', async () => {
      const w = await open()
      await startFace(w)
      faceAuth(w).vm.$emit('result', { verified: false, similarity: 0.1 })
      await settle(w)
      expect(entered(w)).toBe(false)
      expect(setVerifiedManagerMock).not.toHaveBeenCalled()
      w.unmount()
    })

    it.each(['none', 'pending', 'rejected', undefined])('★ 顔の登録が %s なら理由を出して始めない (スキップも無い)', async (status) => {
      const w = await open({ ...LAST, face_approval_status: status })
      await startFace(w)
      expect(faceAuth(w).exists()).toBe(false)
      expect(w.find('[data-testid="face-identity-error"]').text()).not.toBe('')
      expect(w.text()).not.toContain('スキップ')
      expect(entered(w)).toBe(false)
      expect(methodsShown(w)).toBe(true)
      w.unmount()
    })

    it('★ 顔認証の間は、指静脈・カード・NFC・指紋を受けず、ほかの入り方を隠す。やめたら戻る', async () => {
      const w = await open()
      expect(veinOpts!.isIdle()).toBe(true)
      await startFace(w)
      expect(veinOpts!.isIdle()).toBe(false)
      expect(methodsShown(w)).toBe(false)
      expect(w.find('[data-testid="last-manager-forget"]').exists()).toBe(false)
      alarm.cardRead.value = { seq: 1, lookupId: 'card-1' }
      await readNfc(w, '0001')
      window.dispatchEvent(new CustomEvent('fingerprint-result', { detail: { success: true } }))
      await settle(w)
      expect(lookupEmployeeByCardMock).not.toHaveBeenCalled()
      expect(getEmployeeByNfcIdMock).not.toHaveBeenCalled()
      expect(entered(w)).toBe(false)

      await w.find('[data-testid="face-identity-back"]').trigger('click')
      expect(faceAuth(w).exists()).toBe(false)
      expect(veinOpts!.isIdle()).toBe(true)
      expect(methodsShown(w)).toBe(true)
      w.unmount()
    })

    it('★ 顔認証の間に LINE WORKS のログインが入っても通さず、やめたときに確かめる', async () => {
      getMyLinkedEmployeeMock.mockResolvedValue({ employee: { id: 'emp-lw', name: 'テスト管理', role: ['manager'] } })
      const w = await open()
      await startFace(w)
      auth.user.value = { id: 'u-lw' }
      auth.loggedIn.value = true
      await settle(w)
      expect(getMyLinkedEmployeeMock).not.toHaveBeenCalled()
      expect(entered(w)).toBe(false)
      await w.find('[data-testid="face-identity-back"]').trigger('click')
      await settle(w)
      expect(entered(w)).toBe(true)
      expect(localStorage.getItem(KEY)).toBe('emp-lw')
      w.unmount()
      getMyLinkedEmployeeMock.mockReset().mockResolvedValue({ employee: null })
    })

    it('★ 指静脈の照合中・指を足している間は始められない', async () => {
      const w = await open()
      const disabled = () => w.find('[data-testid="face-identity-start"]').attributes('disabled') !== undefined
      expect(disabled()).toBe(false)
      for (const s of [veinState.busy, addState.adding]) {
        s.value = true
        await w.vm.$nextTick()
        expect(disabled()).toBe(true)
        s.value = false
        await w.vm.$nextTick()
      }
      w.unmount()
    })

    it('途中で別の方法で通ったら顔認証の画面は外れ (カメラが止まる)、ログアウト後は普通に始められる', async () => {
      const w = await open()
      await startFace(w)
      await veinOpts!.onEmployee(employee.value as never, null)
      await settle(w)
      expect(entered(w)).toBe(true)
      expect(faceAuth(w).exists()).toBe(false)
      await w.findAll('button').find(b => b.text() === 'ログアウト')!.trigger('click')
      await settle(w)
      expect(methodsShown(w)).toBe(true)
      expect(veinOpts!.isIdle()).toBe(true)
      w.unmount()
    })
  })
})
