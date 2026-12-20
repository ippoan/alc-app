/**
 * 携帯の橋渡しの音声 (8 kHz の PCM) と WebRTC の `MediaStream` の変換。
 *
 * AudioContext を 8 kHz で作り、WebRTC との標本化周波数の変換はブラウザに任せる。20 ms ごとの出し入れは
 * `public/phone-bridge-worklet.js` が音声のスレッドで行う (画面の処理が詰まっても、背景のタブでも途切れにくい)。
 */
import { PHONE_SAMPLE_RATE } from '~/utils/phone-bridge-frame'

export function usePhoneBridgeAudio(onChunk: (samples: Float32Array) => void) {
  /** ブラウザの自動再生の制限で音が止まっている (画面を 1 度押せば動く) */
  const isBlocked = ref(false)

  let ctx: AudioContext | null = null
  let node: AudioWorkletNode | null = null
  let starting: Promise<MediaStream> | null = null
  let remoteSource: MediaStreamAudioSourceNode | null = null
  let sink: HTMLAudioElement | null = null

  function resume(): void {
    void ctx?.resume()
  }

  async function open(): Promise<MediaStream> {
    const c = new AudioContext({ sampleRate: PHONE_SAMPLE_RATE })
    ctx = c
    const update = () => { isBlocked.value = ctx === c && c.state === 'suspended' }
    c.addEventListener('statechange', update)
    update()
    window.addEventListener('pointerdown', resume)
    window.addEventListener('keydown', resume)
    await c.audioWorklet.addModule('/phone-bridge-worklet.js')
    node = new AudioWorkletNode(c, 'phone-bridge', { outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit' })
    node.port.onmessage = e => onChunk(e.data)
    const dest = c.createMediaStreamDestination()
    node.connect(dest)
    return dest.stream
  }

  /** 用意する (2 回目からは同じもの)。返すのは携帯の音を載せた、WebRTC で送るストリーム */
  function start(): Promise<MediaStream> {
    starting ??= open().catch((e) => {
      stop()
      throw e
    })
    return starting
  }

  /** 携帯から届いた音を鳴らす側 (WebRTC) へ */
  function play(samples: Float32Array<ArrayBuffer>): void {
    node?.port.postMessage(samples, [samples.buffer])
  }

  /** 携帯へ返す声 (WebRTC で届いたストリーム) をつなぐ。null で外す (無音を送り続ける) */
  function setRemote(stream: MediaStream | null): void {
    remoteSource?.disconnect()
    remoteSource = null
    if (sink) sink.srcObject = null
    if (!stream || !ctx || !node) return
    // Chrome は WebRTC で届いた音を、要素につながない限り Web Audio へ流さない。二重に鳴らないよう消音にする
    sink ??= new Audio()
    sink.muted = true
    sink.srcObject = stream
    void sink.play().catch(() => {})
    remoteSource = ctx.createMediaStreamSource(stream)
    remoteSource.connect(node)
  }

  function stop(): void {
    setRemote(null)
    window.removeEventListener('pointerdown', resume)
    window.removeEventListener('keydown', resume)
    void ctx?.close()
    ctx = null
    node = null
    starting = null
    isBlocked.value = false
  }

  return { isBlocked: readonly(isBlocked), start, play, setRemote, stop }
}
