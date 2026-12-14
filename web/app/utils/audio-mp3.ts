// 録音 (audio/webm) をブラウザの中で MP3 にする (運行報告の音声の「MP3 で保存」。Refs yhonda-ohishi-alc/alc-app#676)。
// 画面の最初の読み込みを重くしないよう、呼び手は `await import('~/utils/audio-mp3')` で読む (lamejs もここでだけ読む)。
import { Mp3Encoder } from '@breezystack/lamejs'

/** MP3 のビットレート (kbps) */
export const MP3_KBPS = 128

/** lamejs に 1 回で渡すサンプル数 (MP3 の 1 フレーム) */
const FRAME = 1152

/** PCM (-1〜1 の float) をモノラルの 16bit 整数にする。ステレオ以上は全チャンネルの平均 */
export function toMonoInt16(audio: AudioBuffer): Int16Array {
  const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i))
  const out = new Int16Array(audio.length)
  for (let i = 0; i < audio.length; i++) {
    let sum = 0
    for (const ch of channels) sum += ch[i]!
    const s = Math.max(-1, Math.min(1, sum / channels.length))
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff
  }
  return out
}

/**
 * webm の録音を 128kbps・モノラルの MP3 (audio/mpeg) にする。
 * `decodeAudioData` が読めない (webm を読めないブラウザ等) ときは reject する — 呼び手は元の webm を保存する
 */
export async function webmBlobToMp3(blob: Blob): Promise<Blob> {
  const ctx = new AudioContext()
  try {
    const audio = await ctx.decodeAudioData(await blob.arrayBuffer())
    const pcm = toMonoInt16(audio)
    const encoder = new Mp3Encoder(1, audio.sampleRate, MP3_KBPS)
    const parts: Uint8Array[] = []
    for (let i = 0; i < pcm.length; i += FRAME) {
      const chunk = encoder.encodeBuffer(pcm.subarray(i, i + FRAME))
      if (chunk.length) parts.push(chunk)
    }
    const tail = encoder.flush()
    if (tail.length) parts.push(tail)
    return new Blob(parts as BlobPart[], { type: 'audio/mpeg' })
  } finally {
    ctx.close().catch(() => {})
  }
}
