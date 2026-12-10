import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { nextTick, ref } from 'vue'
import { withSetup } from '../helpers/with-setup'
import { CALL_RECORDING_RETRY_MS, CALL_RECORDING_SEGMENT_MS, useCallRecording } from '~/composables/useCallRecording'

// 通話の録画 (Refs ippoan/alc-app#870)。MediaRecorder・AudioContext・MediaStream を差し替え、
// 区切り・差し替え・上げる・止めるの順番を確かめる。

const uploadMock = vi.fn()
vi.mock('~/utils/api', () => ({
  uploadCallRecording: (...args: unknown[]) => uploadMock(...args),
}))

// --- MediaStream ---

class FakeTrack {
  constructor(public kind: 'video' | 'audio', public id: string) {}
}
class FakeMediaStream {
  constructor(public tracks: FakeTrack[] = []) {}
  getTracks() { return this.tracks }
  getVideoTracks() { return this.tracks.filter(t => t.kind === 'video') }
  getAudioTracks() { return this.tracks.filter(t => t.kind === 'audio') }
}
const stream = (...tracks: FakeTrack[]) => new FakeMediaStream(tracks) as unknown as MediaStream

// --- MediaRecorder (useVideoRecorder.test.ts と同じ形。止めたときに出すデータを差し替えられる) ---

let nextData: Blob = new Blob(['seg'], { type: 'video/webm' })
let throwOnConstruct = false
const recorders: MockMediaRecorder[] = []
class MockMediaRecorder {
  state = 'inactive' as 'inactive' | 'recording'
  ondataavailable: ((e: any) => void) | null = null
  onstop: ((e: any) => void) | null = null
  onerror: ((e: any) => void) | null = null
  static isTypeSupported = vi.fn(() => true)
  constructor(public stream: FakeMediaStream, _options: any) {
    if (throwOnConstruct) {
      throwOnConstruct = false
      throw new Error('boom')
    }
    recorders.push(this)
  }

  start() { this.state = 'recording' }
  stop() {
    this.state = 'inactive'
    this.ondataavailable?.({ data: nextData })
    this.onstop?.(new Event('stop'))
  }
}
const trackIds = (r: MockMediaRecorder) => r.stream.tracks.map(t => t.id)

// --- AudioContext ---

const MIXED = new FakeTrack('audio', 'mixed')
const contexts: FakeAudioContext[] = []
let audioContextThrows = false
let resumeRejects = false
let closeRejects = false
class FakeSource {
  connect = vi.fn()
  disconnect = vi.fn()
  constructor(public stream: MediaStream) {}
}
class FakeAudioContext {
  sources: FakeSource[] = []
  dest = { stream: new FakeMediaStream([MIXED]) }
  resume = vi.fn(() => (resumeRejects ? Promise.reject(new Error('x')) : Promise.resolve()))
  close = vi.fn(() => (closeRejects ? Promise.reject(new Error('x')) : Promise.resolve()))
  constructor() {
    if (audioContextThrows) throw new Error('no audio')
    contexts.push(this)
  }

  createMediaStreamDestination() { return this.dest }
  createMediaStreamSource(s: MediaStream) {
    const src = new FakeSource(s)
    this.sources.push(src)
    return src
  }
}

const OPTS = { sessionId: 's1', side: 'driver' as const, scope: 'default' as const }
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('MediaRecorder', MockMediaRecorder)
  vi.stubGlobal('MediaStream', FakeMediaStream)
  vi.stubGlobal('AudioContext', FakeAudioContext)
  uploadMock.mockReset().mockResolvedValue({ name: 'x' })
  recorders.length = 0
  contexts.length = 0
  nextData = new Blob(['seg'], { type: 'video/webm' })
  throwOnConstruct = false
  audioContextThrows = false
  resumeRejects = false
  closeRejects = false
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('useCallRecording', () => {
  it('★ 相手の映像 + 相手と自分の声を混ぜて録り、60 秒ごとに区切って seq 順に上げる', async () => {
    const remote = ref<MediaStream | null>(stream(new FakeTrack('video', 'rv'), new FakeTrack('audio', 'ra')))
    const local = stream(new FakeTrack('audio', 'mic'))
    const [rec] = withSetup(() => useCallRecording())

    rec.start({ ...OPTS, localAudio: local, remoteStream: remote, scope: 'manager-device', side: 'manager' })
    await flush()

    const ctx = contexts[0]!
    expect(ctx.sources.map(s => s.stream)).toEqual([local, remote.value])
    expect(ctx.sources.every(s => s.connect.mock.calls[0]![0] === ctx.dest)).toBe(true)
    expect(recorders).toHaveLength(1)
    expect(trackIds(recorders[0]!)).toEqual(['rv', 'mixed'])

    await vi.advanceTimersByTimeAsync(CALL_RECORDING_SEGMENT_MS)
    expect(uploadMock).toHaveBeenCalledWith('s1', 'manager', 0, expect.any(Blob), 'manager-device')
    expect(recorders).toHaveLength(2)

    await vi.advanceTimersByTimeAsync(CALL_RECORDING_SEGMENT_MS)
    expect(uploadMock).toHaveBeenLastCalledWith('s1', 'manager', 1, expect.any(Blob), 'manager-device')
    expect(recorders).toHaveLength(3)
  })

  it('★ 相手のストリームが差し替わったらその場で区切り、古い声を外して新しい声をつなぐ', async () => {
    const remote = ref<MediaStream | null>(stream(new FakeTrack('video', 'v1'), new FakeTrack('audio', 'a1')))
    const [rec] = withSetup(() => useCallRecording())
    rec.start({ ...OPTS, localAudio: null, remoteStream: remote })
    await flush()
    const ctx = contexts[0]!
    const first = ctx.sources[0]!

    remote.value = stream(new FakeTrack('video', 'v2'), new FakeTrack('audio', 'a2'))
    await nextTick()
    await flush()

    expect(uploadMock).toHaveBeenCalledWith('s1', 'driver', 0, expect.any(Blob), 'default')
    expect(first.disconnect).toHaveBeenCalled()
    expect(ctx.sources).toHaveLength(2)
    expect(trackIds(recorders[1]!)).toEqual(['v2', 'mixed'])

    // 相手が居なくなった: 自分の声も無いので録らない。60 秒経っても何も上げない
    remote.value = null
    await nextTick()
    await flush()
    expect(recorders).toHaveLength(2)
    expect(uploadMock).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(CALL_RECORDING_SEGMENT_MS)
    expect(uploadMock).toHaveBeenCalledTimes(2)
    expect(recorders).toHaveLength(2)

    // 映像だけ届いた (声なし): 映像だけ録る
    remote.value = stream(new FakeTrack('video', 'v3'))
    await nextTick()
    await flush()
    expect(trackIds(recorders[2]!)).toEqual(['v3'])
  })

  it('自分のマイクだけ (相手がまだ来ていない) でも録る。音声トラックの無いマイクはつながない', async () => {
    const remote = ref<MediaStream | null>(null)
    const [rec] = withSetup(() => useCallRecording())
    rec.start({ ...OPTS, localAudio: stream(new FakeTrack('audio', 'mic')), remoteStream: remote })
    await flush()
    expect(trackIds(recorders[0]!)).toEqual(['mixed'])

    rec.start({ ...OPTS, localAudio: stream(), remoteStream: remote })
    await flush()
    expect(contexts[1]!.sources).toHaveLength(0)
  })

  it('★ 空の区切りは上げない。録画を作れなかった区切りも上げない', async () => {
    const remote = ref<MediaStream | null>(stream(new FakeTrack('video', 'v')))
    const [rec] = withSetup(() => useCallRecording())
    rec.start({ ...OPTS, localAudio: null, remoteStream: remote })
    await flush()

    nextData = new Blob([])
    await vi.advanceTimersByTimeAsync(CALL_RECORDING_SEGMENT_MS)
    expect(uploadMock).not.toHaveBeenCalled()

    throwOnConstruct = true
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await vi.advanceTimersByTimeAsync(CALL_RECORDING_SEGMENT_MS)
    await vi.advanceTimersByTimeAsync(CALL_RECORDING_SEGMENT_MS)
    expect(uploadMock).not.toHaveBeenCalled()
  })

  it('★ 上げるのに失敗したら 5 秒後に 1 回だけやり直す', async () => {
    const remote = ref<MediaStream | null>(stream(new FakeTrack('video', 'v')))
    const [rec] = withSetup(() => useCallRecording())
    rec.start({ ...OPTS, localAudio: null, remoteStream: remote })
    await flush()
    uploadMock.mockRejectedValueOnce(new Error('net'))

    await vi.advanceTimersByTimeAsync(CALL_RECORDING_SEGMENT_MS)
    expect(uploadMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(CALL_RECORDING_RETRY_MS)
    expect(uploadMock).toHaveBeenCalledTimes(2)
    expect(uploadMock.mock.calls[1]![2]).toBe(0)
  })

  it('やり直しも失敗したら [call-rec] で警告して捨てる (通話は止めない)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const remote = ref<MediaStream | null>(stream(new FakeTrack('video', 'v')))
    const [rec] = withSetup(() => useCallRecording())
    rec.start({ ...OPTS, localAudio: null, remoteStream: remote })
    await flush()
    uploadMock.mockRejectedValue(new Error('net'))

    await vi.advanceTimersByTimeAsync(CALL_RECORDING_SEGMENT_MS + CALL_RECORDING_RETRY_MS)

    expect(uploadMock).toHaveBeenCalledTimes(2)
    expect(warn.mock.calls[0]![0]).toMatch(/^\[call-rec\] /)
    expect(recorders).toHaveLength(2)
  })

  it('★ stop は最後の区切りを上げ終えてから AudioContext を閉じる。止めた後は区切らない', async () => {
    let finish!: () => void
    uploadMock.mockReturnValue(new Promise<void>((r) => { finish = r }))
    const remote = ref<MediaStream | null>(stream(new FakeTrack('video', 'v')))
    const [rec] = withSetup(() => useCallRecording())
    rec.start({ ...OPTS, localAudio: null, remoteStream: remote })
    await flush()

    const done = rec.stop()
    await flush()
    expect(uploadMock).toHaveBeenCalledWith('s1', 'driver', 0, expect.any(Blob), 'default')
    expect(contexts[0]!.close).not.toHaveBeenCalled()
    finish()
    await done
    expect(contexts[0]!.close).toHaveBeenCalled()

    remote.value = stream(new FakeTrack('video', 'v2'))
    await nextTick()
    await vi.advanceTimersByTimeAsync(CALL_RECORDING_SEGMENT_MS)
    expect(recorders).toHaveLength(1)
    expect(uploadMock).toHaveBeenCalledTimes(1)

    // 録っていないときの stop は何もしない
    await rec.stop()
  })

  it('録っている間にもう一度 start したら前の通話を止めてから録り始める (前の通話の始めは捨てる)', async () => {
    const [rec] = withSetup(() => useCallRecording())
    rec.start({ ...OPTS, localAudio: null, remoteStream: ref(stream(new FakeTrack('video', 'a'))) })
    rec.start({ ...OPTS, sessionId: 's2', localAudio: null, remoteStream: ref(stream(new FakeTrack('video', 'b'))) })
    await flush()

    expect(contexts[0]!.close).toHaveBeenCalled()
    expect(recorders.map(trackIds)).toEqual([['b']])
  })

  it('AudioContext を作れなくても投げない ([call-rec] で警告)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    audioContextThrows = true
    const [rec] = withSetup(() => useCallRecording())

    expect(() => rec.start({ ...OPTS, localAudio: null, remoteStream: ref(null) })).not.toThrow()
    expect(warn.mock.calls[0]![0]).toMatch(/^\[call-rec\] /)
  })

  it('resume・close の失敗は握りつぶす', async () => {
    resumeRejects = true
    closeRejects = true
    const [rec] = withSetup(() => useCallRecording())
    rec.start({ ...OPTS, localAudio: null, remoteStream: ref(null) })
    await flush()

    await expect(rec.stop()).resolves.toBeUndefined()
    expect(contexts[0]!.close).toHaveBeenCalled()
  })

  it('unmount でも止めて最後の区切りを上げる', async () => {
    const [rec, app] = withSetup(() => useCallRecording())
    rec.start({ ...OPTS, localAudio: null, remoteStream: ref(stream(new FakeTrack('video', 'v'))) })
    await flush()

    app.unmount()
    await flush()

    expect(uploadMock).toHaveBeenCalledWith('s1', 'driver', 0, expect.any(Blob), 'default')
    expect(contexts[0]!.close).toHaveBeenCalled()
  })

  it('★ 同じ点呼・同じ側を録り直すときは seq を 0 に戻さず続きから振る (別の点呼は 0 から)', async () => {
    const [rec] = withSetup(() => useCallRecording())
    const remote = ref<MediaStream | null>(stream(new FakeTrack('video', 'v')))
    rec.start({ ...OPTS, localAudio: null, remoteStream: remote })
    await flush()
    await rec.stop()
    rec.start({ ...OPTS, localAudio: null, remoteStream: remote })
    await flush()
    await rec.stop()
    rec.start({ ...OPTS, sessionId: 's2', localAudio: null, remoteStream: remote })
    await flush()
    await rec.stop()

    expect(uploadMock.mock.calls.map(c => [c[0], c[2]])).toEqual([['s1', 0], ['s1', 1], ['s2', 0]])
  })
})
