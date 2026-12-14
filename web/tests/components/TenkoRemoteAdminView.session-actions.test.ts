import { describe, it, expect, vi, beforeEach } from 'vitest'
import { defineComponent, onMounted, ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import TenkoRemoteAdminView from '~/components/TenkoRemoteAdminView.vue'
import { getTenkoSession } from '~/utils/api'

// 遠隔点呼の通話画面に、運行管理者の中断・再開・取消 (TenkoSessionActions) を置く (Refs ippoan/alc-app#676)。
// 見本の点呼 (テスト着信) には記録が無いので出さない

vi.mock('~/utils/api', () => ({
  getEmployeeByCode: vi.fn(),
  getEmployeeById: vi.fn(async () => ({ name: '管理者' })),
  getEmployees: vi.fn(async () => []),
  getTenkoSession: vi.fn(async () => { throw new Error('no session') }),
  getDeviceSettings: vi.fn(async () => null),
  getDriverInfo: vi.fn(async () => null),
}))

const { ROOM, TEST_ROOM } = vi.hoisted(() => ({ ROOM: 'session-1', TEST_ROOM: 'seat-test-alarm-0123456789abcdef_r' }))
mockNuxtImport('useActiveRooms', () => () => ({
  activeRooms: ref([ROOM, TEST_ROOM]),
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

const VeinConfirmStub = defineComponent({
  props: { onEmployee: { type: Function, required: true } },
  setup(props) { onMounted(() => { void props.onEmployee({ id: 'mgr-1', name: '運行 管理者', role: ['manager'] }) }) },
  render: () => null,
})
const JudgmentStub = defineComponent({
  name: 'TenkoManagerJudgmentPanel',
  props: ['session', 'managerId', 'waitForDriver', 'dryRun'],
  emits: ['judged'],
  template: '<button data-testid="judge" @click="$emit(\'judged\', session)">判定</button>',
})
const ActionsStub = defineComponent({
  name: 'TenkoSessionActions',
  props: ['sessionId', 'status'],
  emits: ['done', 'error'],
  template: '<button data-testid="actions-done" @click="$emit(\'done\')">再開</button>',
})
const stubs = { TenkoSessionActions: ActionsStub, TenkoManagerJudgmentPanel: JudgmentStub, ItTenkoVeinRegister: VeinConfirmStub, TenkoVideoCall: { name: 'TenkoVideoCall', props: ['audioLevels'], template: '<div><slot name="below-pip" /></div>' }, TenkoSiteCameras: true }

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

async function clickRoom(room: string) {
  useManagerAuth().setManagerId('mgr-1')
  const w = await mountSuspended(TenkoRemoteAdminView, { global: { stubs } })
  await flushPromises()
  await w.findAll('div.cursor-pointer').find(d => d.text().includes(room))!.trigger('click')
  await flushPromises()
  return w
}

describe('TenkoRemoteAdminView — 運行管理者の中断・再開', () => {
  const session = (status: string) => ({
    id: ROOM, employee_id: 'emp-1', tenko_type: 'pre_operation', status, tenko_method: '自動点呼',
    escalated_to_remote_at: null, safety_judgment: null, self_declaration: null, daily_inspection: null,
  })

  it('★ 通話中の点呼に中断・再開の部品を置き、点呼の id と status を渡す。押した後は点呼を取り直す', async () => {
    vi.mocked(getTenkoSession).mockResolvedValue(session('interrupted') as never)
    const w = await clickRoom(ROOM)
    const actions = w.findComponent(ActionsStub)
    expect(actions.exists()).toBe(true)
    expect(actions.props()).toEqual({ sessionId: ROOM, status: 'interrupted' })
    const calls = vi.mocked(getTenkoSession).mock.calls.length
    vi.mocked(getTenkoSession).mockResolvedValue(session('self_declaration_pending') as never)
    await w.find('[data-testid="actions-done"]').trigger('click')
    await flushPromises()
    expect(vi.mocked(getTenkoSession).mock.calls.length).toBe(calls + 1)
    expect(getTenkoSession).toHaveBeenLastCalledWith(ROOM, 'tenko-monitor')
    expect(w.findComponent(ActionsStub).props('status')).toBe('self_declaration_pending')
  })

  it('テスト着信 (見本の点呼) には出さない', async () => {
    const w = await clickRoom(TEST_ROOM)
    expect(w.find('[data-testid="remote-trial-sample"]').exists()).toBe(true)
    expect(w.findComponent(ActionsStub).exists()).toBe(false)
  })
})
