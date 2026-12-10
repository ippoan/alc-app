import { describe, it, expect, vi, beforeEach } from 'vitest'
import { defineComponent, onMounted, ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import TenkoRemoteAdminView from '~/components/TenkoRemoteAdminView.vue'

// 遠隔点呼の試験: 乗務員の端末とは繋がず、通話と同じ全画面で自分のカメラと選んだ営業所の拠点カメラを出す

vi.mock('~/utils/api', () => ({
  getEmployeeByCode: vi.fn(),
  getEmployeeById: vi.fn(async () => ({ name: '管理者' })),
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
// 試験では通話を録らない (Refs ippoan/alc-app#870)
const callRecStart = vi.fn()
mockNuxtImport('useCallRecording', () => () => ({ start: callRecStart, stop: vi.fn(async () => {}), levels: ref(null) }))
mockNuxtImport('useWebRtc', () => (_role: string, options: unknown) => {
  rtc.options = options
  return {
    isConnected: ref(true),
    isPeerConnected: ref(true),
    remoteStream: ref(null),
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
const stubs = {
  ItTenkoVeinRegister: VeinConfirmStub,
  TenkoVideoCall: { template: '<div><slot name="below-pip" /></div>' },
  TenkoSiteCameras: { props: ['deviceId'], template: '<div data-testid="site-cameras-stub">{{ deviceId }}</div>' },
}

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

type Exposed = { startTrial: (label: string, deviceIds: string[]) => Promise<void>, requestCall: (id: string) => void }

async function mountEmbedded() {
  useManagerAuth().setManagerId('mgr-1')
  const w = await mountSuspended(TenkoRemoteAdminView, { props: { embedded: true }, global: { stubs } })
  await flushPromises()
  return { w, vm: w.vm as unknown as Exposed }
}

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe('TenkoRemoteAdminView — 遠隔点呼の試験', () => {
  it('★ 繋がずに全画面を開き、試験の印と営業所の端末ごとの拠点カメラを出す。自分のカメラは映す', async () => {
    cam.start.mockImplementation(async () => { cam.stream.value = new FakeStream([track('video')]) as unknown as MediaStream })
    getUserMedia.mockResolvedValue(null)
    const { w, vm } = await mountEmbedded()

    await vm.startTrial('本社営業所', ['kiosk-1', 'kiosk-2'])
    await flushPromises()
    expect(w.find('[data-testid="remote-trial-banner"]').text()).toContain('本社営業所')
    expect(w.findAll('[data-testid="site-cameras-stub"]').map(e => e.text())).toEqual(['kiosk-1', 'kiosk-2'])
    expect(rtc.connect).not.toHaveBeenCalled()
    expect(cam.start).toHaveBeenCalled()
    expect(callRecStart).not.toHaveBeenCalled()
    // 点呼の欄は見本で出す (判定と運転者情報は出さない)
    expect(w.find('[data-testid="remote-trial-sample"]').exists()).toBe(true)
    expect(w.text()).toContain('見本 運転者')
    expect(w.text()).toContain('36.5°C')
    expect(w.text()).toContain('124/78 mmHg')
    expect(w.text()).toContain('全項目OK')
    expect(w.find('[data-testid="remote-trial-no-judgment"]').exists()).toBe(true)
    expect(w.findAll('button').some(b => b.text() === '運転者情報')).toBe(false)

    await w.findAll('button').find(b => b.text() === '通話終了')!.trigger('click')
    expect(w.find('[data-testid="remote-trial-banner"]').exists()).toBe(false)
    expect(w.find('[data-testid="site-cameras-stub"]').exists()).toBe(false)
    w.unmount()
  })

  it('端末の無い営業所なら拠点カメラは出ない (点呼の見本だけ出す)', async () => {
    cam.start.mockResolvedValue(undefined)
    getUserMedia.mockResolvedValue(null)
    const { w, vm } = await mountEmbedded()
    await vm.startTrial('支店', [])
    await flushPromises()
    expect(w.find('[data-testid="remote-trial-banner"]').exists()).toBe(true)
    expect(w.find('[data-testid="site-cameras-stub"]').exists()).toBe(false)
    expect(w.find('[data-testid="remote-trial-sample"]').exists()).toBe(true)
    w.unmount()
  })

  it('カメラが開けなくても全画面は閉じない (拠点カメラは試せる)', async () => {
    cam.start.mockRejectedValue(new Error('no camera'))
    getUserMedia.mockResolvedValue(null)
    const { w, vm } = await mountEmbedded()
    await vm.startTrial('本社営業所', ['kiosk-1'])
    await flushPromises()
    expect(w.find('[data-testid="remote-trial-banner"]').exists()).toBe(true)
    expect(w.text()).not.toContain('ビデオ通話の開始に失敗しました')
    w.unmount()
  })

  it('★ カメラを待つあいだに試験を終えたら、遅れて開いたカメラは閉じる', async () => {
    const opened = deferred<void>()
    cam.start.mockReturnValue(opened.promise)
    getUserMedia.mockResolvedValue(null)
    const { w, vm } = await mountEmbedded()
    void vm.startTrial('本社営業所', ['kiosk-1'])
    await flushPromises()
    await w.findAll('button').find(b => b.text() === '通話終了')!.trigger('click')

    const video = track('video')
    cam.stream.value = new FakeStream([video]) as unknown as MediaStream
    opened.resolve()
    await flushPromises()
    expect(video.stop).toHaveBeenCalled()
    w.unmount()
  })

  it('カメラを待つあいだに試験を終え、カメラも開けなかったときは何もしない', async () => {
    const opened = deferred<void>()
    cam.start.mockReturnValue(opened.promise)
    getUserMedia.mockResolvedValue(null)
    const { w, vm } = await mountEmbedded()
    void vm.startTrial('本社営業所', ['kiosk-1'])
    await flushPromises()
    await w.findAll('button').find(b => b.text() === '通話終了')!.trigger('click')
    opened.resolve()
    await flushPromises()
    expect(w.find('[data-testid="remote-trial-banner"]').exists()).toBe(false)
    w.unmount()
  })

  it('試験中にもう一度始めると、前の試験を閉じて選び直した営業所で開き直す', async () => {
    cam.start.mockResolvedValue(undefined)
    getUserMedia.mockResolvedValue(null)
    const { w, vm } = await mountEmbedded()
    await vm.startTrial('本社営業所', ['kiosk-1'])
    await vm.startTrial('支店', ['kiosk-9'])
    await flushPromises()
    expect(cam.stop).toHaveBeenCalled()
    expect(w.find('[data-testid="remote-trial-banner"]').text()).toContain('支店')
    expect(w.findAll('[data-testid="site-cameras-stub"]').map(e => e.text())).toEqual(['kiosk-9'])
    w.unmount()
  })
})
