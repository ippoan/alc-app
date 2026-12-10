import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import MediaDeviceTest from '~/components/MediaDeviceTest.vue'

// マイク・カメラのテスト: 通話と同じ既定の機器を開き、声のメーター・録音して聞く・試験音・カメラ映像・機器の一覧を出す

function track(kind: string, label: string) {
  return { kind, label, stop: vi.fn() }
}
function stream(tracks: ReturnType<typeof track>[]) {
  return {
    getTracks: () => tracks,
    getAudioTracks: () => tracks.filter(t => t.kind === 'audio'),
    getVideoTracks: () => tracks.filter(t => t.kind === 'video'),
  }
}

let mic: ReturnType<typeof track>
let cam: ReturnType<typeof track>
let getUserMedia: ReturnType<typeof vi.fn>
let enumerateDevices: ReturnType<typeof vi.fn>
/** 次の getByteTimeDomainData で入れる値 (128 が無音) */
let sample = 128
let rafCallbacks: FrameRequestCallback[] = []
const ctxClose = vi.fn(async () => {})
const ctxResume = vi.fn(async () => {})
const oscStart = vi.fn()
const oscStop = vi.fn()
let recorders: FakeRecorder[] = []

class FakeRecorder {
  mimeType = 'audio/webm'
  ondataavailable: ((ev: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  constructor(public s: unknown) { recorders.push(this) }
  start() {}
  stop() {
    this.ondataavailable?.({ data: new Blob(['x']) })
    this.ondataavailable?.({ data: new Blob([]) })
    this.onstop?.()
  }
}

class FakeAudioContext {
  currentTime = 0
  destination = {}
  createAnalyser() {
    return { fftSize: 0, getByteTimeDomainData: (buf: Uint8Array) => buf.fill(sample) }
  }
  createMediaStreamSource() { return { connect: vi.fn() } }
  createOscillator() {
    return { frequency: { value: 0 }, connect: (g: unknown) => g, start: oscStart, stop: oscStop }
  }
  createGain() { return { gain: { value: 0 }, connect: vi.fn() } }
  resume = ctxResume
  close = ctxClose
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout'] })
  mic = track('audio', 'USB マイク')
  cam = track('video', 'Web カメラ')
  sample = 128
  rafCallbacks = []
  recorders = []
  vi.clearAllMocks()
  getUserMedia = vi.fn(async (c: MediaStreamConstraints) => (c.audio ? stream([mic]) : stream([cam])))
  enumerateDevices = vi.fn(async () => [
    { kind: 'audioinput', label: '既定 - USB マイク' },
    { kind: 'audiooutput', label: '' },
    { kind: 'videoinput', label: 'Web カメラ' },
    { kind: 'other', label: 'x' },
  ])
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia, enumerateDevices } })
  vi.stubGlobal('AudioContext', FakeAudioContext)
  vi.stubGlobal('MediaRecorder', FakeRecorder)
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { rafCallbacks.push(cb); return rafCallbacks.length })
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  URL.createObjectURL = vi.fn(() => 'blob:rec')
  URL.revokeObjectURL = vi.fn()
  HTMLMediaElement.prototype.play = vi.fn(async () => {})
  // happy-dom は本物の MediaStream しか srcObject に受けない
  Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
    configurable: true,
    get() { return (this as { _so?: unknown })._so ?? null },
    set(v) { (this as { _so?: unknown })._so = v },
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function mount() {
  const w = await mountSuspended(MediaDeviceTest, { props: { closeLabel: '通常点呼に戻る' } })
  await flushPromises()
  return w
}

function frame() {
  const cb = rafCallbacks.shift()!
  cb(0)
}

describe('MediaDeviceTest', () => {
  it('★ 通話と同じ既定のマイク・前面カメラを開き、名前と機器の一覧を出す', async () => {
    const w = await mount()
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true, video: false })
    expect(getUserMedia).toHaveBeenCalledWith({ video: { facingMode: 'user' }, audio: false })
    expect(w.find('[data-testid="media-test-mic-label"]').text()).toBe('USB マイク')
    expect(w.find('[data-testid="media-test-cam-label"]').text()).toBe('Web カメラ')
    expect(w.find('video').element.srcObject).toBeTruthy()
    const items = w.find('[data-testid="media-test-devices"]').findAll('li').map(li => li.text())
    expect(items).toEqual(['マイク: 既定 - USB マイク', 'スピーカー: (名前なし)', 'カメラ: Web カメラ'])
  })

  it('★ 声を拾うとメーターが伸び、「声を拾っています」になる (無音の間は案内のまま)', async () => {
    const w = await mount()
    expect(w.find('[data-testid="media-test-heard"]').text()).toBe('声を出すと、上のバーが動きます')
    sample = 128 + 32
    frame()
    await flushPromises()
    expect(w.find('[data-testid="media-test-level"]').attributes('style')).toContain('width: 50%')
    expect(w.find('[data-testid="media-test-heard"]').text()).toBe('声を拾っています')
    sample = 255
    frame()
    await flushPromises()
    expect(w.find('[data-testid="media-test-level"]').attributes('style')).toContain('width: 100%')
  })

  it('★ 3 秒録音してすぐ再生し、「もう一度聞く」で聞き直せる', async () => {
    const w = await mount()
    await w.find('[data-testid="media-test-record"]').trigger('click')
    expect(w.find('[data-testid="media-test-record"]').text()).toBe('録音中 (3 秒)…')
    // 録音中はボタンが押せない (2 本目は始めない)
    await w.find('[data-testid="media-test-record"]').trigger('click')
    expect(recorders).toHaveLength(1)
    vi.advanceTimersByTime(3000)
    await flushPromises()
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1)
    const audio = w.find('audio').element as HTMLAudioElement
    expect(audio.src).toBe('blob:rec')
    expect(w.find('[data-testid="media-test-replay"]').attributes('disabled')).toBeDefined()
    audio.onended?.(new Event('ended'))
    await flushPromises()
    await w.find('[data-testid="media-test-replay"]').trigger('click')
    await flushPromises()
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(2)

    // 2 回目の録音では前の録音を手放す
    await w.find('[data-testid="media-test-record"]').trigger('click')
    vi.advanceTimersByTime(3000)
    await flushPromises()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:rec')
  })

  it('録音できない端末・再生できないときは、そう出す', async () => {
    const w = await mount()
    vi.stubGlobal('MediaRecorder', class { constructor() { throw new Error('no') } })
    await w.find('[data-testid="media-test-record"]').trigger('click')
    expect(w.find('[data-testid="media-test-record-error"]').text()).toBe('この端末では録音できません')

    vi.stubGlobal('MediaRecorder', FakeRecorder)
    HTMLMediaElement.prototype.play = vi.fn(async () => { throw new Error('blocked') })
    await w.find('[data-testid="media-test-record"]').trigger('click')
    expect(w.find('[data-testid="media-test-record-error"]').exists()).toBe(false)
    vi.advanceTimersByTime(3000)
    await flushPromises()
    expect(w.find('[data-testid="media-test-record-error"]').text()).toBe('再生できませんでした')
  })

  it('★ 試験音を 1 秒鳴らす。鳴らせなければそう出す', async () => {
    const w = await mount()
    await w.find('[data-testid="media-test-tone"]').trigger('click')
    await flushPromises()
    expect(ctxResume).toHaveBeenCalled()
    expect(oscStart).toHaveBeenCalled()
    expect(oscStop).toHaveBeenCalledWith(1)
    expect(w.find('[data-testid="media-test-tone-error"]').exists()).toBe(false)

    ctxResume.mockRejectedValueOnce(new Error('suspended'))
    await w.find('[data-testid="media-test-tone"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="media-test-tone-error"]').text()).toBe('試験音を鳴らせませんでした')
  })

  it.each([
    ['NotAllowedError', 'マイクの使用が許可されていません。アドレス欄の左のマークからマイクを「許可」にして、この画面を開き直してください'],
    ['SecurityError', 'マイクの使用が許可されていません。アドレス欄の左のマークからマイクを「許可」にして、この画面を開き直してください'],
    ['NotFoundError', 'マイクが見つかりません。つながっているか確かめてください'],
    ['OverconstrainedError', 'マイクが見つかりません。つながっているか確かめてください'],
    ['NotReadableError', 'マイクをほかのアプリが使っています。ほかのアプリを閉じてから、この画面を開き直してください'],
    ['AbortError', 'マイクをほかのアプリが使っています。ほかのアプリを閉じてから、この画面を開き直してください'],
    ['TypeError', 'マイクを開けませんでした'],
  ])('★ マイクを開けない (%s) ときは理由を出す (カメラは別に開く)', async (name, message) => {
    getUserMedia.mockImplementation(async (c: MediaStreamConstraints) => {
      if (c.audio) throw Object.assign(new Error(name), { name })
      return stream([cam])
    })
    const w = await mount()
    expect(w.find('[data-testid="media-test-mic-error"]').text()).toBe(message)
    expect(w.find('[data-testid="media-test-cam-label"]').text()).toBe('Web カメラ')
  })

  it('カメラを開けないときは理由を出す。例外が null でも「開けませんでした」', async () => {
    getUserMedia.mockImplementation(async (c: MediaStreamConstraints) => {
      if (c.video) throw null
      return stream([mic])
    })
    const w = await mount()
    expect(w.find('[data-testid="media-test-cam-error"]').text()).toBe('カメラを開けませんでした')
    expect(w.find('[data-testid="media-test-mic-label"]').text()).toBe('USB マイク')
  })

  it('名前の無い機器は「名前のわからない…」と出し、一覧が引けなければ一覧を出さない', async () => {
    mic = track('audio', '')
    cam = track('video', '')
    enumerateDevices.mockRejectedValue(new Error('x'))
    const w = await mount()
    expect(w.find('[data-testid="media-test-mic-label"]').text()).toBe('名前のわからないマイク')
    expect(w.find('[data-testid="media-test-cam-label"]').text()).toBe('名前のわからないカメラ')
    expect(w.find('[data-testid="media-test-devices"]').exists()).toBe(false)
  })

  it('★ 閉じるボタンで close を出し、画面が消えたらマイク・カメラ・音を手放す', async () => {
    const w = await mount()
    await w.find('[data-testid="media-test-record"]').trigger('click')
    vi.advanceTimersByTime(3000)
    await flushPromises()
    await w.find('[data-testid="media-test-close"]').trigger('click')
    expect(w.text()).toContain('通常点呼に戻る')
    expect(w.emitted('close')).toHaveLength(1)
    w.unmount()
    expect(mic.stop).toHaveBeenCalled()
    expect(cam.stop).toHaveBeenCalled()
    expect(ctxClose).toHaveBeenCalled()
    expect(cancelAnimationFrame).toHaveBeenCalled()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:rec')
  })

  it('機器を開く前に画面が消えたら、遅れて開いたマイク・カメラはすぐ閉じ、一覧も引かない', async () => {
    let resolveMic!: (s: unknown) => void
    let resolveCam!: (s: unknown) => void
    getUserMedia.mockImplementation((c: MediaStreamConstraints) => new Promise((r) => {
      if (c.audio) resolveMic = r
      else resolveCam = r
    }))
    const w = await mountSuspended(MediaDeviceTest, { props: { closeLabel: '戻る' } })
    w.unmount()
    resolveMic(stream([mic]))
    resolveCam(stream([cam]))
    await flushPromises()
    expect(mic.stop).toHaveBeenCalled()
    expect(cam.stop).toHaveBeenCalled()
    expect(enumerateDevices).not.toHaveBeenCalled()
    expect(cancelAnimationFrame).not.toHaveBeenCalled()
  })

  it('録音の途中で画面が消えたら、録音は再生しない', async () => {
    const w = await mount()
    await w.find('[data-testid="media-test-record"]').trigger('click')
    w.unmount()
    vi.advanceTimersByTime(3000)
    await flushPromises()
    expect(URL.createObjectURL).not.toHaveBeenCalled()
  })
})
