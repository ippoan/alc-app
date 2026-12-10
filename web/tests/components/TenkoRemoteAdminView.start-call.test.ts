import { describe, it, expect, vi, beforeEach } from 'vitest'
import { defineComponent, onMounted, ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import TenkoRemoteAdminView from '~/components/TenkoRemoteAdminView.vue'

// 通話の始め方: 全画面を開いて signaling に繋ぐのと、自分のカメラ・マイクを開くのを並べて走らせる
// (相手の映像を自分のカメラ待ちにしない。2026-12-01 ユーザー指摘「相手方カメラの起動がおそい」)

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
const stubs = { ItTenkoVeinRegister: VeinConfirmStub, TenkoVideoCall: { name: 'TenkoVideoCall', props: ['audioLevels'], template: '<div><slot name="below-pip" /></div>' }, TenkoSiteCameras: true }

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
  await w.findAll('div').find(d => d.classes().includes('cursor-pointer') && d.text().includes('session-1'))!.trigger('click')
  return w
}

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

describe('TenkoRemoteAdminView — 通話の始め方', () => {
  it('自分のカメラを待たずに繋ぐ設定で useWebRtc を作る', async () => {
    const w = await clickRoom()
    expect(rtc.options).toEqual({ sendLater: true })
    w.unmount()
  })

  it('★ カメラが開くのを待たずに全画面を出して signaling に繋ぐ。開いたら映像と音声をまとめて送る', async () => {
    const camOpened = deferred<void>()
    cam.start.mockReturnValue(camOpened.promise)
    const mic = track('audio')
    getUserMedia.mockResolvedValue(new FakeStream([mic]))

    const w = await clickRoom()
    await flushPromises()
    expect(w.text()).toContain('通話終了')
    expect(rtc.connect).toHaveBeenCalled()
    expect(rtc.startStreaming).not.toHaveBeenCalled()

    const video = track('video')
    cam.stream.value = new FakeStream([video]) as unknown as MediaStream
    camOpened.resolve()
    await flushPromises()
    const sent = rtc.startStreaming.mock.calls[0]![0] as FakeStream
    expect(sent.getTracks()).toEqual([video, mic])
    w.unmount()
  })

  it('マイクが使えなければ映像だけ送る', async () => {
    cam.start.mockImplementation(async () => { cam.stream.value = new FakeStream([track('video')]) as unknown as MediaStream })
    getUserMedia.mockRejectedValue(new DOMException('denied', 'NotAllowedError'))

    const w = await clickRoom()
    await flushPromises()
    expect(rtc.startStreaming).toHaveBeenCalledWith(cam.stream.value)
    w.unmount()
  })

  it('カメラの映像が無ければ何も送らない', async () => {
    cam.start.mockResolvedValue(undefined)
    getUserMedia.mockResolvedValue(new FakeStream([track('audio')]))

    const w = await clickRoom()
    await flushPromises()
    expect(w.text()).toContain('通話終了')
    expect(rtc.startStreaming).not.toHaveBeenCalled()
    w.unmount()
  })

  it('★ カメラを待つあいだに通話を終えたら、遅れて開いたカメラとマイクを閉じて送らない', async () => {
    const camOpened = deferred<void>()
    cam.start.mockReturnValue(camOpened.promise)
    const mic = track('audio')
    getUserMedia.mockResolvedValue(new FakeStream([mic]))

    const w = await clickRoom()
    await flushPromises()
    await w.findAll('button').find(b => b.text() === '通話終了')!.trigger('click')

    const video = track('video')
    cam.stream.value = new FakeStream([video]) as unknown as MediaStream
    camOpened.resolve()
    await flushPromises()
    expect(video.stop).toHaveBeenCalled()
    expect(mic.stop).toHaveBeenCalled()
    expect(rtc.startStreaming).not.toHaveBeenCalled()
    expect(w.text()).not.toContain('ビデオ通話の開始に失敗しました')
    w.unmount()
  })

  it('カメラを待つあいだに通話を終え、カメラも開けなかったときは何も出さない', async () => {
    const camOpened = deferred<void>()
    cam.start.mockReturnValue(camOpened.promise)
    getUserMedia.mockResolvedValue(null)

    const w = await clickRoom()
    await flushPromises()
    await w.findAll('button').find(b => b.text() === '通話終了')!.trigger('click')
    camOpened.resolve()
    await flushPromises()
    expect(rtc.startStreaming).not.toHaveBeenCalled()
    w.unmount()
  })

  it('★ カメラが開けなければ通話を閉じて理由を出す', async () => {
    cam.start.mockRejectedValue(new Error('no camera'))
    getUserMedia.mockResolvedValue(null)

    const w = await clickRoom()
    await flushPromises()
    expect(w.text()).not.toContain('通話終了')
    expect(w.text()).toContain('ビデオ通話の開始に失敗しました')
    expect(rtc.disconnect).toHaveBeenCalled()
    w.unmount()
  })

  it('接続できなければ通話を閉じて理由を出す (カメラの失敗は未処理の拒否にしない)', async () => {
    rtc.connect.mockRejectedValue(new Error('no token'))
    cam.start.mockRejectedValue(new Error('no camera'))
    getUserMedia.mockResolvedValue(null)

    const w = await clickRoom()
    await flushPromises()
    expect(w.text()).not.toContain('通話終了')
    expect(w.text()).toContain('ビデオ通話の開始に失敗しました')
    w.unmount()
  })

  it('接続を待つあいだに通話を終えたら、接続の失敗を出さない', async () => {
    const connected = deferred<void>()
    rtc.connect.mockReturnValue(connected.promise.then(() => { throw new Error('closed') }))
    cam.start.mockResolvedValue(undefined)
    getUserMedia.mockResolvedValue(null)

    const w = await clickRoom()
    await flushPromises()
    await w.findAll('button').find(b => b.text() === '通話終了')!.trigger('click')
    connected.resolve()
    await flushPromises()
    expect(w.text()).not.toContain('ビデオ通話の開始に失敗しました')
    w.unmount()
  })
})

describe('TenkoRemoteAdminView — 通話の録画 (Refs ippoan/alc-app#870)', () => {
  it('★ 送り始めたら運行管理者側の録画を始め (点呼の記録の id・自分のマイク・相手のストリーム)、通話終了で部屋を出る前に止める', async () => {
    cam.start.mockImplementation(async () => { cam.stream.value = new FakeStream([track('video')]) as unknown as MediaStream })
    const micStream = new FakeStream([track('audio')])
    getUserMedia.mockResolvedValue(micStream)
    callRec.levels.value = { mic: -20, remote: -35 }

    const w = await clickRoom()
    await flushPromises()
    expect(callRec.start).toHaveBeenCalledWith({
      sessionId: 'session-1', side: 'manager', localAudio: micStream, remoteStream, scope: 'tenko-monitor',
    })
    expect(callRec.start.mock.invocationCallOrder[0]!).toBeGreaterThan(rtc.startStreaming.mock.invocationCallOrder[0]!)
    // 通話画面に音量を渡す (録画の部品の levels をそのまま)
    expect(w.findComponent({ name: 'TenkoVideoCall' }).props('audioLevels')).toEqual({ mic: -20, remote: -35 })
    callRec.levels.value = null

    await w.findAll('button').find(b => b.text() === '通話終了')!.trigger('click')
    expect(callRec.stop).toHaveBeenCalled()
    expect(callRec.stop.mock.invocationCallOrder[0]!).toBeLessThan(rtc.disconnect.mock.invocationCallOrder[0]!)
    w.unmount()
  })

  it('★ 送り始めるあいだに通話を終えたら、録画を始めない', async () => {
    cam.start.mockImplementation(async () => { cam.stream.value = new FakeStream([track('video')]) as unknown as MediaStream })
    getUserMedia.mockResolvedValue(new FakeStream([track('audio')]))
    const streaming = deferred<void>()
    rtc.startStreaming.mockReturnValueOnce(streaming.promise)

    const w = await clickRoom()
    await flushPromises()
    await w.findAll('button').find(b => b.text() === '通話終了')!.trigger('click')
    streaming.resolve()
    await flushPromises()
    expect(callRec.start).not.toHaveBeenCalled()
    w.unmount()
  })

  it('画面を閉じたら録画を止める', async () => {
    const w = await clickRoom()
    await flushPromises()
    callRec.stop.mockClear()
    w.unmount()
    expect(callRec.stop).toHaveBeenCalled()
  })
})
