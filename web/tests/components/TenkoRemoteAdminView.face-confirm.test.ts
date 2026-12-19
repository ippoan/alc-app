import { describe, it, expect, vi, beforeEach } from 'vitest'
import { defineComponent, ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import TenkoRemoteAdminView from '~/components/TenkoRemoteAdminView.vue'

// 通話前の確認の「○○さんとして顔認証でやる」(Refs ippoan/alc-app#975)。この席に前に入った運行管理者がいるときだけ出し、
// 顔で通ったら指静脈と同じく権限を見て通話を始める。部品 (FaceIdentityOption) の中身は FaceIdentityOption.test.ts の領分

// この席に控えた運行管理者を引いたときの行 (合成値)
const manager = vi.hoisted(() => ({
  byId: (id: string): unknown => ({ id, name: '運行 管理者', role: ['manager'], face_approval_status: 'approved' }),
}))
vi.mock('~/utils/api', () => ({
  getEmployeeByCode: vi.fn(),
  getEmployeeById: vi.fn(async (id: string) => manager.byId(id)),
  getEmployees: vi.fn(async () => []),
  getTenkoSession: vi.fn(async () => { throw new Error('no session') }),
  getDeviceSettings: vi.fn(async () => null),
  getDriverInfo: vi.fn(async () => null),
}))

mockNuxtImport('useActiveRooms', () => () => ({
  activeRooms: ref(['session-1']),
  start: vi.fn(),
  stop: vi.fn(),
  setJoined: vi.fn(),
  reload: vi.fn(async () => true),
}))

const { rtc, cam } = vi.hoisted(() => ({
  rtc: {
    connect: vi.fn(),
    startStreaming: vi.fn(),
    disconnect: vi.fn(),
    options: undefined as unknown,
  },
  cam: {
    start: vi.fn(),
    stop: vi.fn(),
    stream: { value: null as MediaStream | null },
  },
}))
const { callRec } = vi.hoisted(() => ({ callRec: { start: vi.fn(), stop: vi.fn(async () => {}), levels: { value: null as { mic: number | null, remote: number | null } | null } } }))
mockNuxtImport('useCallRecording', () => () => callRec)
const remoteStream = ref<MediaStream | null>(null)
mockNuxtImport('useWebRtc', () => (_role: string, options: unknown) => {
  rtc.options = options
  return {
    isConnected: ref(true),
    isPeerConnected: ref(true),
    remoteStream,
    error: ref(null),
    peerDeviceId: ref(null),
    ptzChannel: ref(null),
    connect: rtc.connect,
    startStreaming: rtc.startStreaming,
    disconnect: rtc.disconnect,
  }
})
mockNuxtImport('useCamera', () => () => ({
  stream: cam.stream,
  videoRef: ref(null),
  isActive: ref(false),
  start: cam.start,
  stop: cam.stop,
}))

// 指静脈の確認は差し替え、受けた idle を控えるだけ (指は置かない)
const VeinConfirmStub = defineComponent({
  name: 'ItTenkoVeinRegister',
  props: { onEmployee: { type: Function, required: true }, idle: Boolean },
  template: '<div data-testid="vein-confirm-stub" />',
})
const FaceOptionStub = { name: 'FaceIdentityOption', props: ['employee', 'label'], emits: ['verified', 'active'], template: '<div />' }
const stubs = { ItTenkoVeinRegister: VeinConfirmStub, FaceIdentityOption: FaceOptionStub, TenkoVideoCall: { name: 'TenkoVideoCall', props: ['audioLevels'], template: '<div><slot name="below-pip" /></div>' }, TenkoSiteCameras: true }

function track(kind: string) { return { kind, stop: vi.fn() } }
class FakeStream {
  constructor(public tracks: ReturnType<typeof track>[]) {}
  getTracks() { return this.tracks }
  getVideoTracks() { return this.tracks.filter(t => t.kind === 'video') }
  getAudioTracks() { return this.tracks.filter(t => t.kind === 'audio') }
}
vi.stubGlobal('MediaStream', FakeStream)

let getUserMedia: ReturnType<typeof vi.fn>
beforeEach(() => {
  vi.clearAllMocks()
  rtc.connect.mockResolvedValue(undefined)
  cam.stream.value = null
  getUserMedia = vi.fn()
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true })
  localStorage.clear()
})

/** 運行管理者の入口の「○○さんとして顔認証で入る」の控え */
const GATE_KEY = 'alc_last_gate_manager_id'

async function clickRoom(managerId: string | null = 'mgr-1') {
  useManagerAuth().setManagerId(managerId)
  const w = await mountSuspended(TenkoRemoteAdminView, { global: { stubs } })
  await flushPromises()
  await w.findAll('div').find(d => d.classes().includes('cursor-pointer') && d.text().includes('session-1'))!.trigger('click')
  return w
}

const option = (w: Awaited<ReturnType<typeof clickRoom>>) => w.findComponent({ name: 'FaceIdentityOption' })

const keepButton = (w: Awaited<ReturnType<typeof clickRoom>>) => w.find('[data-testid="remote-confirm-keep"]')
const changeButton = (w: Awaited<ReturnType<typeof clickRoom>>) => w.find('[data-testid="remote-confirm-change"]')
const list = (w: Awaited<ReturnType<typeof clickRoom>>) => w.find('[data-testid="remote-confirm-list"]')

describe('TenkoRemoteAdminView — 通話前の確認 (点呼受付と同じ流れ。Refs ippoan/alc-app#975 #1015)', () => {
  it('★ 控えた運行管理者の名前と「そのまま通話」「登録を変えて通話」を出す。「そのまま通話」でその人の顔認証へ進み、一致したら通話を始める', async () => {
    const w = await clickRoom()
    // 控え (setManagerId) だけでは生体で確かめた運行管理者にならない
    expect(useManagerAuth().verifiedManager.value).toBeNull()
    expect(w.find('[data-testid="remote-vein-confirm"]').exists()).toBe(true)
    expect(w.find('[data-testid="remote-confirm-name"]').text()).toBe('運行 管理者')
    expect(option(w).exists()).toBe(false)
    await keepButton(w).trigger('click')
    expect(option(w).props('employee')).toMatchObject({ id: 'mgr-1', face_approval_status: 'approved' })
    expect(option(w).props('label')).toBe('運行 管理者さんとして顔認証で確かめる')
    option(w).vm.$emit('verified', { verified: true, similarity: 0.9, method: 'face' }, option(w).props('employee'))
    await flushPromises()
    expect(w.find('[data-testid="remote-vein-confirm"]').exists()).toBe(false)
    expect(rtc.connect).toHaveBeenCalled()
    // 顔で確かめた人を、点呼の操作の責任者 (verifiedManager) として控える
    expect(useManagerAuth().verifiedManager.value).toEqual({ id: 'mgr-1', name: '運行 管理者' })
    // 入口の控えもこの人に変わる (Refs ippoan/alc-app#1114)
    expect(localStorage.getItem(GATE_KEY)).toBe('mgr-1')
    w.unmount()
  })

  it('「そのまま通話」の顔認証から「選び直す」で戻る', async () => {
    const w = await clickRoom()
    await keepButton(w).trigger('click')
    option(w).vm.$emit('back')
    await flushPromises()
    expect(option(w).exists()).toBe(false)
    expect(keepButton(w).exists()).toBe(true)
    w.unmount()
  })

  it('★ 「登録を変えて通話」→ 顔認証の一覧 (社員番号だけでは通さない)。選んだ人の顔が一致したら通話を始める', async () => {
    const w = await clickRoom()
    await changeButton(w).trigger('click')
    const entry = list(w).findComponent({ name: 'ItTenkoManagerCodeEntry' })
    expect(entry.props('biometricOnly')).toBe(true)
    expect(entry.props('employees')).toEqual([])
    entry.vm.$emit('active', true)
    await flushPromises()
    expect(w.findComponent({ name: 'ItTenkoVeinRegister' }).props('idle')).toBe(false)
    entry.vm.$emit('verified', { id: 'mgr-2', name: '交代 管理', role: ['admin'] })
    await flushPromises()
    expect(w.find('[data-testid="remote-vein-confirm"]').exists()).toBe(false)
    expect(rtc.connect).toHaveBeenCalled()
    expect(useManagerAuth().authenticatedManagerId.value).toBe('mgr-2')
    expect(useManagerAuth().verifiedManager.value).toEqual({ id: 'mgr-2', name: '交代 管理' })
    w.unmount()
  })

  it('「登録を変えて通話」の一覧から「○○さんで通話に戻る」で 2 択へ戻る', async () => {
    const w = await clickRoom()
    await changeButton(w).trigger('click')
    expect(list(w).exists()).toBe(true)
    await w.find('[data-testid="remote-confirm-back"]').trigger('click')
    await flushPromises()
    expect(keepButton(w).exists()).toBe(true)
    w.unmount()
  })

  it('★ 着信の通知から開いたときのように、画面を開いた後で控えが戻ったら、その人の行を引いて 2 択を出す', async () => {
    const w = await clickRoom(null)
    expect(list(w).exists()).toBe(true)
    useManagerAuth().setManagerId('mgr-1')
    await flushPromises()
    expect(w.find('[data-testid="remote-confirm-name"]').text()).toBe('運行 管理者')
    expect(keepButton(w).exists()).toBe(true)
    // 同じ人に戻っても引き直さない
    const api = await import('~/utils/api')
    const calls = vi.mocked(api.getEmployeeById).mock.calls.length
    useManagerAuth().setManagerId(null)
    useManagerAuth().setManagerId('mgr-1')
    await flushPromises()
    expect(vi.mocked(api.getEmployeeById).mock.calls.length).toBe(calls)
    w.unmount()
  })

  it('★ 顔認証の間は指静脈を隠して指の合図で照合しない。戻すと元に戻る', async () => {
    const w = await clickRoom()
    await keepButton(w).trigger('click')
    const vein = w.findComponent({ name: 'ItTenkoVeinRegister' })
    expect(vein.props('idle')).toBe(true)
    option(w).vm.$emit('active', true)
    await flushPromises()
    expect(vein.props('idle')).toBe(false)
    expect((vein.element as HTMLElement).style.display).toBe('none')
    option(w).vm.$emit('active', false)
    await flushPromises()
    expect(vein.props('idle')).toBe(true)
    expect((vein.element as HTMLElement).style.display).toBe('')
    w.unmount()
  })

  it('顔で通った人に運行管理者の権限が無ければ通話を始めず理由を出す。キャンセルで閉じて消える', async () => {
    manager.byId = id => ({ id, name: '運行 管理者', role: ['driver'], face_approval_status: 'approved' })
    const w = await clickRoom()
    await keepButton(w).trigger('click')
    option(w).vm.$emit('verified', { verified: true, similarity: 0.9, method: 'face' }, option(w).props('employee'))
    await flushPromises()
    expect(w.find('[data-testid="remote-face-error"]').text()).toContain('運行管理者の権限がありません')
    expect(rtc.connect).not.toHaveBeenCalled()
    await w.findAll('button').find(b => b.text() === 'キャンセル')!.trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="remote-vein-confirm"]').exists()).toBe(false)
    manager.byId = id => ({ id, name: '運行 管理者', role: ['manager'], face_approval_status: 'approved' })
    w.unmount()
  })

  it('控えた運行管理者がいない・引けなかったときは、はじめから顔認証の一覧を出す。社員一覧が取れなければ null を渡す。2 回目は読み直さない', async () => {
    const none = await clickRoom(null)
    expect(none.find('[data-testid="remote-vein-confirm"]').exists()).toBe(true)
    expect(none.find('[data-testid="remote-confirm-keep"]').exists()).toBe(false)
    expect(list(none).exists()).toBe(true)
    none.unmount()

    manager.byId = () => { throw new Error('not found') }
    const api = await import('~/utils/api')
    vi.mocked(api.getEmployees).mockRejectedValueOnce(new Error('403'))
    const failed = await clickRoom()
    expect(list(failed).findComponent({ name: 'ItTenkoManagerCodeEntry' }).props('employees')).toBeNull()
    await failed.findAll('button').find(b => b.text() === 'キャンセル')!.trigger('click')
    await failed.findAll('div').find(d => d.classes().includes('cursor-pointer') && d.text().includes('session-1'))!.trigger('click')
    await flushPromises()
    expect(list(failed).exists()).toBe(true)
    failed.unmount()
    manager.byId = id => ({ id, name: '運行 管理者', role: ['manager'], face_approval_status: 'approved' })
  })
})

describe('TenkoRemoteAdminView — 点呼受付の席で生体で確かめた人を受け取る (Refs ippoan/alc-app#1015)', () => {
  type Exposed = { requestCall: (roomId: string, manager?: unknown) => Promise<void> }
  async function mountEmbedded(blocked = false) {
    useManagerAuth().setManagerId(null)
    const w = await mountSuspended(TenkoRemoteAdminView, { props: { embedded: true, blocked }, global: { stubs } })
    await flushPromises()
    return w
  }
  const requestCall = (w: Awaited<ReturnType<typeof mountEmbedded>>, ...args: [string, unknown?]) =>
    (w.vm as unknown as Exposed).requestCall(...args)

  it('★ 社員を渡されたら指静脈の確認を出さずに、その人で通話を始める (端末の運行管理者として控える)', async () => {
    localStorage.setItem(GATE_KEY, 'mgr-0')
    const w = await mountEmbedded()
    await requestCall(w, 'session-1', { id: 'mgr-7', name: '席 管理', role: ['manager'] })
    await flushPromises()
    expect(w.find('[data-testid="remote-vein-confirm"]').exists()).toBe(false)
    expect(rtc.connect).toHaveBeenCalled()
    expect(useManagerAuth().authenticatedManagerId.value).toBe('mgr-7')
    expect(useManagerAuth().verifiedManager.value).toEqual({ id: 'mgr-7', name: '席 管理' })
    // 顔が未登録の人では、入口の控えは変えない (Refs ippoan/alc-app#1114)
    expect(localStorage.getItem(GATE_KEY)).toBe('mgr-0')
    w.unmount()
  })

  it('★ 渡された人に運行管理者の権限が無ければ通話を始めず、確認を開いて理由を出す', async () => {
    const w = await mountEmbedded()
    localStorage.setItem(GATE_KEY, 'mgr-0')
    await requestCall(w, 'session-1', { id: 'drv-7', name: '運転 者', role: ['driver'], face_approval_status: 'approved' })
    expect(localStorage.getItem(GATE_KEY)).toBe('mgr-0')
    await flushPromises()
    expect(w.find('[data-testid="remote-vein-confirm"]').exists()).toBe(true)
    expect(w.find('[data-testid="remote-face-error"]').text()).toBe('運転 者さんには運行管理者の権限がありません')
    expect(rtc.connect).not.toHaveBeenCalled()
    w.unmount()
  })

  it('★ 社員なしは今どおり指静脈の確認を出す。blocked の間は渡されても始めない', async () => {
    const w = await mountEmbedded()
    await requestCall(w, 'session-1')
    await flushPromises()
    expect(w.find('[data-testid="remote-vein-confirm"]').exists()).toBe(true)
    expect(rtc.connect).not.toHaveBeenCalled()
    w.unmount()

    const blocked = await mountEmbedded(true)
    await requestCall(blocked, 'session-1', { id: 'mgr-7', name: '席 管理', role: ['manager'] })
    await flushPromises()
    expect(blocked.find('[data-testid="remote-blocked-by-it"]').exists()).toBe(true)
    expect(rtc.connect).not.toHaveBeenCalled()
    blocked.unmount()
  })
})
