import { describe, it, expect, vi, beforeEach } from 'vitest'
import { defineComponent, onMounted, ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import TenkoRemoteAdminView from '~/components/TenkoRemoteAdminView.vue'
import { getTenkoSession } from '~/utils/api'

// システム管理者のテスト着信 (seat-test- の部屋) に応答したとき: 点呼の記録が無いので、見本の点呼データと
// 判定欄 (保存しない) を出す。録画もしない (2026-12-10 ユーザー指摘「点呼の情報 アルコールとかの UI がでてない」)

vi.mock('~/utils/api', () => ({
  getEmployeeByCode: vi.fn(),
  getEmployeeById: vi.fn(async () => ({ name: '管理者' })),
  getEmployees: vi.fn(async () => []),
  getTenkoSession: vi.fn(async () => { throw new Error('no session') }),
  getDeviceSettings: vi.fn(async () => null),
  getDriverInfo: vi.fn(async () => null),
}))

const { ROOM } = vi.hoisted(() => ({ ROOM: 'seat-test-alarm-0123456789abcdef_r' }))
mockNuxtImport('useActiveRooms', () => () => ({
  activeRooms: ref([ROOM]),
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
const stubs = { TenkoManagerJudgmentPanel: JudgmentStub, ItTenkoVeinRegister: VeinConfirmStub, TenkoVideoCall: { name: 'TenkoVideoCall', props: ['audioLevels'], template: '<div><slot name="below-pip" /></div>' }, TenkoSiteCameras: true }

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

async function clickRoom() {
  useManagerAuth().setManagerId('mgr-1')
  const w = await mountSuspended(TenkoRemoteAdminView, { global: { stubs } })
  await flushPromises()
  await w.findAll('div').find(d => d.classes().includes('cursor-pointer') && d.text().includes(ROOM))!.trigger('click')
  return w
}

describe('TenkoRemoteAdminView — テスト着信 (seat-test-)', () => {
  it('★ 点呼の記録を引かず、見本の点呼データ・テスト着信の印・保存しない判定欄を出す。録画しない', async () => {
    cam.start.mockImplementation(async () => { cam.stream.value = new FakeStream([track('video')]) as unknown as MediaStream })
    getUserMedia.mockResolvedValue(new FakeStream([track('audio')]))
    const w = await clickRoom()
    await flushPromises()

    expect(rtc.connect).toHaveBeenCalled()
    expect(getTenkoSession).not.toHaveBeenCalled()
    expect(w.find('[data-testid="remote-test-call-banner"]').text()).toContain('テスト着信')
    expect(w.find('[data-testid="remote-trial-sample"]').exists()).toBe(true)
    const side = w.find('[data-testid="remote-call-side"]').text()
    expect(side).toContain('見本 運転者')
    expect(side).toContain('アルコール')
    expect(side).toContain('124/78 mmHg')
    expect(w.find('[data-testid="remote-call-instruction"]').text()).toContain('見本の指示事項')
    // 点呼データは 2 列で並べる (背を低くして映像を隠さない)
    expect(w.find('[data-testid="remote-call-side-grid"]').classes()).toContain('grid-cols-2')
    expect(w.findComponent(JudgmentStub).props('dryRun')).toBe(true)
    // 判定は映像の下の帯 (点呼の情報の外) に出す。点呼の情報は最小化できる
    expect(w.find('[data-testid="remote-call-judgment"] [data-testid="judge"]').exists()).toBe(true)
    expect(w.find('[data-testid="remote-call-side"] [data-testid="judge"]').exists()).toBe(false)
    const toggle = w.find('[data-testid="remote-call-side-toggle"]')
    expect(toggle.text()).toBe('最小化')
    await toggle.trigger('click')
    expect(w.find('[data-testid="remote-call-side-body"]').attributes('style')).toContain('display: none')
    expect(toggle.text()).toBe('開く')
    await toggle.trigger('click')
    expect(w.find('[data-testid="remote-call-side-body"]').attributes('style') ?? '').not.toContain('display: none')
    expect(w.findComponent(JudgmentStub).props('session').id).toBe(ROOM)
    expect(w.text()).not.toContain('運転者情報')
    expect(callRec.start).not.toHaveBeenCalled()

    // 判定 (保存しない) で通話を閉じる
    await w.find('[data-testid="judge"]').trigger('click')
    await flushPromises()
    expect(rtc.disconnect).toHaveBeenCalled()
    expect(w.find('[data-testid="remote-test-call-banner"]').exists()).toBe(false)
    w.unmount()
  })
})
