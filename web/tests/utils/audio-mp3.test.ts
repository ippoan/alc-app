import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// 運行報告の音声 (webm) をブラウザの中で MP3 にする (Refs yhonda-ohishi-alc/alc-app#676)。
// AudioContext と lamejs を mock して、PCM → Mp3Encoder の呼び出しと Blob の type を確かめる

const encoders: Array<{ args: number[], buffers: Int16Array[] }> = []
let flushBytes = new Uint8Array([9, 9])
let chunkBytes = (pcm: Int16Array) => new Uint8Array(pcm.length ? [1] : [])

vi.mock('@breezystack/lamejs', () => ({
  Mp3Encoder: class {
    rec: { args: number[], buffers: Int16Array[] }
    constructor(...args: number[]) {
      this.rec = { args, buffers: [] }
      encoders.push(this.rec)
    }
    encodeBuffer(pcm: Int16Array) {
      this.rec.buffers.push(pcm)
      return chunkBytes(pcm)
    }
    flush() { return flushBytes }
  },
}))

import { toMonoInt16, webmBlobToMp3, MP3_KBPS } from '~/utils/audio-mp3'

function fakeAudio(channels: number[][], sampleRate = 48000): AudioBuffer {
  return {
    numberOfChannels: channels.length,
    length: channels[0]!.length,
    sampleRate,
    getChannelData: (i: number) => Float32Array.from(channels[i]!),
  } as unknown as AudioBuffer
}

let decoded: AudioBuffer | Error
const close = vi.fn(async () => {})

beforeEach(() => {
  encoders.length = 0
  flushBytes = new Uint8Array([9, 9])
  chunkBytes = (pcm: Int16Array) => new Uint8Array(pcm.length ? [1] : [])
  close.mockReset()
  close.mockResolvedValue(undefined)
  vi.stubGlobal('AudioContext', class {
    decodeAudioData = vi.fn(async () => {
      if (decoded instanceof Error) throw decoded
      return decoded
    })

    close = close
  })
})

afterEach(() => vi.unstubAllGlobals())

describe('toMonoInt16', () => {
  it('モノラルは 16bit に (負は 0x8000・正は 0x7fff 倍。範囲外は切る)', () => {
    expect(Array.from(toMonoInt16(fakeAudio([[0, 1, -1, 0.5, 2, -2]])))).toEqual([0, 32767, -32768, 16383, 32767, -32768])
  })

  it('ステレオは左右の平均', () => {
    expect(Array.from(toMonoInt16(fakeAudio([[1, -1, 0.5], [0, -1, -0.5]])))).toEqual([16383, -32768, 0])
  })
})

describe('webmBlobToMp3', () => {
  it('128kbps・モノラル・元のサンプルレートで 1152 サンプルずつ符号化し、audio/mpeg の Blob を返す', async () => {
    decoded = fakeAudio([new Array(2500).fill(0.5), new Array(2500).fill(-0.5)], 44100)
    const mp3 = await webmBlobToMp3(new Blob(['webm'], { type: 'audio/webm' }))
    expect(encoders).toHaveLength(1)
    expect(encoders[0]!.args).toEqual([1, 44100, MP3_KBPS])
    expect(MP3_KBPS).toBe(128)
    expect(encoders[0]!.buffers.map(b => b.length)).toEqual([1152, 1152, 196])
    expect(encoders[0]!.buffers[0]![0]).toBe(0)
    expect(mp3.type).toBe('audio/mpeg')
    expect(Array.from(new Uint8Array(await mp3.arrayBuffer()))).toEqual([1, 1, 1, 9, 9])
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('符号化が空のフレームと空の flush は捨てる', async () => {
    decoded = fakeAudio([[0.1, 0.2]])
    chunkBytes = () => new Uint8Array([])
    flushBytes = new Uint8Array([])
    const mp3 = await webmBlobToMp3(new Blob(['x']))
    expect(mp3.size).toBe(0)
    expect(mp3.type).toBe('audio/mpeg')
  })

  it('decodeAudioData が読めなければ reject し、AudioContext は閉じる (close の失敗は無視)', async () => {
    decoded = new Error('EncodingError')
    close.mockRejectedValueOnce(new Error('closed'))
    await expect(webmBlobToMp3(new Blob(['x']))).rejects.toThrow('EncodingError')
    expect(encoders).toHaveLength(0)
    expect(close).toHaveBeenCalledTimes(1)
  })
})
