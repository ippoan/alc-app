import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { usePhoneBridgeAudio } from '~/composables/usePhoneBridgeAudio'

const OUT = { id: 'out' } as MediaStream
const VOICE = { id: 'voice' } as MediaStream

describe('usePhoneBridgeAudio', () => {
  let ctxs: FakeContext[]
  let nodes: FakeNode[]
  let sources: { connect: ReturnType<typeof vi.fn>, disconnect: ReturnType<typeof vi.fn> }[]
  let addModule: ReturnType<typeof vi.fn>
  const play = vi.fn(async () => {})

  class FakeNode {
    port = { postMessage: vi.fn(), onmessage: null as ((e: { data: Float32Array }) => void) | null }
    connect = vi.fn()
    constructor() { nodes.push(this) }
  }
  class FakeContext extends EventTarget {
    state = 'suspended'
    audioWorklet = { addModule }
    close = vi.fn(async () => {})
    resume = vi.fn(async () => { this.state = 'running'; this.dispatchEvent(new Event('statechange')) })
    constructor(public options: unknown) { super(); ctxs.push(this) }
    createMediaStreamDestination() { return { stream: OUT } }
    createMediaStreamSource() {
      const s = { connect: vi.fn(), disconnect: vi.fn() }
      sources.push(s)
      return s
    }
  }

  beforeEach(() => {
    ctxs = []
    nodes = []
    sources = []
    addModule = vi.fn(async () => {})
    vi.stubGlobal('AudioContext', FakeContext)
    vi.stubGlobal('AudioWorkletNode', FakeNode)
    vi.stubGlobal('Audio', class { muted = false; srcObject: unknown = null; play = play })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('★ 8 kHz で用意し、2 回目からは同じものを返す', async () => {
    const audio = usePhoneBridgeAudio(() => {})
    expect(await audio.start()).toBe(OUT)
    expect(await audio.start()).toBe(OUT)
    expect(ctxs).toHaveLength(1)
    expect(ctxs[0]!.options).toEqual({ sampleRate: 8000 })
    expect(addModule).toHaveBeenCalledWith('/phone-bridge-worklet.js')
    audio.stop()
  })

  it('★ 自動再生の制限で止まっていたら知らせ、画面を押すと動く', async () => {
    const audio = usePhoneBridgeAudio(() => {})
    await audio.start()
    expect(audio.isBlocked.value).toBe(true)
    window.dispatchEvent(new Event('pointerdown'))
    expect(audio.isBlocked.value).toBe(false)
    audio.stop()
    expect(ctxs[0]!.close).toHaveBeenCalled()
  })

  it('携帯の音は worklet へ、worklet の 20 ms ごとの声は呼び手へ', async () => {
    const chunks: Float32Array[] = []
    const audio = usePhoneBridgeAudio(c => chunks.push(c))
    audio.play(new Float32Array(1)) // 用意の前は捨てる
    await audio.start()
    const pcm = new Float32Array(160)
    audio.play(pcm)
    expect(nodes[0]!.port.postMessage).toHaveBeenCalledWith(pcm, [pcm.buffer])
    nodes[0]!.port.onmessage!({ data: pcm })
    expect(chunks).toEqual([pcm])
    audio.stop()
  })

  it('★ 席の声をつなぎ替え、外す (Chrome 用の消音の要素も付ける)', async () => {
    const audio = usePhoneBridgeAudio(() => {})
    audio.setRemote(VOICE) // 用意の前は何もしない
    expect(sources).toHaveLength(0)
    await audio.start()
    play.mockRejectedValueOnce(new Error('NotAllowed'))
    audio.setRemote(VOICE)
    expect(sources[0]!.connect).toHaveBeenCalledWith(nodes[0])
    audio.setRemote(VOICE)
    expect(sources[0]!.disconnect).toHaveBeenCalled()
    audio.setRemote(null)
    expect(sources[1]!.disconnect).toHaveBeenCalled()
    expect(sources).toHaveLength(2)
    audio.stop()
  })

  it('用意に失敗したら片付け、次の start で作り直す', async () => {
    addModule.mockRejectedValueOnce(new Error('404'))
    const audio = usePhoneBridgeAudio(() => {})
    await expect(audio.start()).rejects.toThrow('404')
    expect(await audio.start()).toBe(OUT)
    expect(ctxs).toHaveLength(2)
    audio.stop()
  })
})
