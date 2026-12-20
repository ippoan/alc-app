/**
 * 携帯の橋渡し (ippoan/hfp-webrtc-bridge の ESP32) と USB シリアルでやり取りするフレームの読み書き (純粋部分)。
 *
 * 仕様の正本は hfp-webrtc-bridge の `docs/PROTOCOL.md` と `firmware/main/frame.h`・`hfp.h`。
 *
 * ```text
 * 48 42 | 種類 1 | 通し番号 1 | 長さ 2 (LE、最大 512) | payload | CRC-16/CCITT-FALSE 2 (LE、種類から payload の終わりまで)
 * ```
 *
 * 音声は s16le 8 kHz モノラル・20 ms = 320 バイト (毎秒 50 フレーム)。行指向の `useSerialArbiter` には載らない。
 */

const MAGIC0 = 0x48
const MAGIC1 = 0x42
const HEADER = 6
const OVERHEAD = 8
export const FRAME_MAX_PAYLOAD = 512

export const PHONE_SAMPLE_RATE = 8000
/** 20 ms ぶんのサンプル数 */
export const PHONE_CHUNK_SAMPLES = 160

export const FRAME = { AUDIO_UP: 0x01, EVENT: 0x02, LOG: 0x03, AUDIO_DOWN: 0x81, COMMAND: 0x82 } as const

export const PHONE_EVENT = {
  PHONE_CONNECTED: 1,
  PHONE_DISCONNECTED: 2,
  RINGING: 3,
  CALLER_ID: 4,
  CALL_ACTIVE: 5,
  CALL_ENDED: 6,
  AUDIO_ON: 7,
  AUDIO_OFF: 8,
} as const

export const PHONE_COMMAND = { ANSWER: 1, HANGUP: 2 } as const

export interface PhoneFrame {
  type: number
  seq: number
  payload: Uint8Array
}

/** CRC-16/CCITT-FALSE */
export function crc16(bytes: Uint8Array): number {
  let crc = 0xFFFF
  for (const b of bytes) {
    crc ^= b << 8
    for (let i = 0; i < 8; i++) crc = ((crc & 0x8000) ? (crc << 1) ^ 0x1021 : crc << 1) & 0xFFFF
  }
  return crc
}

export function encodeFrame(type: number, seq: number, payload: Uint8Array): Uint8Array {
  if (payload.length > FRAME_MAX_PAYLOAD) throw new RangeError(`payload が長すぎます (${payload.length})`)
  const out = new Uint8Array(payload.length + OVERHEAD)
  out.set([MAGIC0, MAGIC1, type, seq & 0xFF, payload.length & 0xFF, payload.length >> 8])
  out.set(payload, HEADER)
  const crc = crc16(out.subarray(2, HEADER + payload.length))
  out[HEADER + payload.length] = crc & 0xFF
  out[HEADER + payload.length + 1] = crc >> 8
  return out
}

/**
 * 受けたバイト列からフレームを取り出す。Web Serial の 1 回の読み取りはフレームの切れ目と揃わないので、続きを持ち越す。
 * 起動直後の ROM の出力などのごみと壊れたフレームは、1 バイトずつ読み飛ばして次の印を探す。
 */
export class PhoneFrameParser {
  private rest: Uint8Array = new Uint8Array(0)

  feed(chunk: Uint8Array): PhoneFrame[] {
    const buf = new Uint8Array(this.rest.length + chunk.length)
    buf.set(this.rest)
    buf.set(chunk, this.rest.length)

    const frames: PhoneFrame[] = []
    let at = 0
    while (at < buf.length) {
      const left = buf.length - at
      if (buf[at] !== MAGIC0 || (left >= 2 && buf[at + 1] !== MAGIC1)) {
        at += 1
        continue
      }
      if (left < HEADER) break
      const len = buf[at + 4]! | (buf[at + 5]! << 8)
      if (len > FRAME_MAX_PAYLOAD) {
        at += 1
        continue
      }
      if (left < len + OVERHEAD) break
      const end = at + HEADER + len
      if ((buf[end]! | (buf[end + 1]! << 8)) !== crc16(buf.subarray(at + 2, end))) {
        at += 1
        continue
      }
      frames.push({ type: buf[at + 2]!, seq: buf[at + 3]!, payload: buf.slice(at + HEADER, end) })
      at = end + 2
    }
    this.rest = buf.slice(at)
    return frames
  }
}

/** s16le のバイト列 → -1〜1 (端数の 1 バイトは捨てる) */
export function pcmToFloat(bytes: Uint8Array): Float32Array<ArrayBuffer> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const out = new Float32Array(bytes.byteLength >> 1)
  for (let i = 0; i < out.length; i++) out[i] = view.getInt16(i * 2, true) / 0x8000
  return out
}

/** -1〜1 → s16le のバイト列 (はみ出しは端に丸める) */
export function floatToPcm(samples: Float32Array): Uint8Array {
  const out = new Uint8Array(samples.length * 2)
  const view = new DataView(out.buffer)
  for (let i = 0; i < samples.length; i++) {
    view.setInt16(i * 2, Math.max(-0x8000, Math.min(0x7FFF, Math.round(samples[i]! * 0x8000))), true)
  }
  return out
}
