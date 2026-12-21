/**
 * 携帯の橋渡し (ippoan/hfp-webrtc-bridge の ESP32) と USB シリアルでやり取りするフレームの読み書き (純粋部分)。
 *
 * 仕様の正本は hfp-webrtc-bridge の `docs/PROTOCOL.md` と `firmware/main/frame.h`・`hfp.h`。
 *
 * ```text
 * 48 42 | 種類 1 | 通し番号 1 | 長さ 2 (LE、最大 512) | payload | CRC-16/CCITT-FALSE 2 (LE、種類から payload の終わりまで)
 * ```
 *
 * 音声は s16le 8 kHz モノラル・ふつう 20 ms = 320 バイト (毎秒 50 フレーム)。行指向の `useSerialArbiter` には載らない。
 */

const MAGIC0 = 0x48
const MAGIC1 = 0x42
const HEADER = 6
const OVERHEAD = 8
export const FRAME_MAX_PAYLOAD = 512

export const PHONE_SAMPLE_RATE = 8000
/** 20 ms ぶんのサンプル数 */
export const PHONE_CHUNK_SAMPLES = 160

export const FRAME = { AUDIO_UP: 0x01, EVENT: 0x02, LOG: 0x03, AUDIO_DOWN: 0x81, COMMAND: 0x82, OTA_DATA: 0x83 } as const

export const PHONE_EVENT = {
  PHONE_CONNECTED: 1,
  PHONE_DISCONNECTED: 2,
  RINGING: 3,
  CALLER_ID: 4,
  CALL_ACTIVE: 5,
  CALL_ENDED: 6,
  AUDIO_ON: 7,
  AUDIO_OFF: 8,
  STATUS: 9,
  HISTORY: 10,
  HISTORY_END: 11,
  PHONES: 12,
  PHONE_ADDED: 13,
  OTA: 14,
  VERSION: 15,
} as const

/** STATUS の 1 バイト目 (足し合わせ) */
export const PHONE_STATUS = { PAIRED: 0x01, CONNECTED: 0x02, RINGING: 0x04, IN_CALL: 0x08, AUDIO: 0x10, PAIRING: 0x20 } as const

export const PHONE_COMMAND = { ANSWER: 1, HANGUP: 2, CONNECT: 3, PAIR: 4, PAIR_CANCEL: 5, STATUS: 6, HISTORY: 7, PHONES: 8, REMOVE: 9, DISCONNECT: 10, VERSION: 11, OTA_BEGIN: 12, OTA_CONFIRM: 13 } as const

/** HISTORY_END の結果: 今は読めない (登録の受付中・着信中・通話中・前の読み取り中) */
export const PHONE_HISTORY_BUSY = 0xFE

/** OTA の結果 (0x80 から上は失敗。失敗したら OTA_BEGIN からやり直す) */
export const PHONE_OTA = { READY: 0, ACK: 1, DONE: 2, SIZE: 0x80, BUSY: 0x81, WRITE: 0x82, VERIFY: 0x83, STATE: 0x84 } as const

/** OTA_DATA 1 つに入れるファームの中身の上限 (位置の 4 バイトを除く) */
export const OTA_CHUNK = FRAME_MAX_PAYLOAD - 4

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

/** 携帯の MAC アドレス (6 バイト) を小文字・コロン区切りに。足りない・全部 0 (つながっていない) なら null */
export function readMac(bytes: Uint8Array): string | null {
  if (bytes.length < 6 || bytes.subarray(0, 6).every(b => b === 0)) return null
  return [...bytes.subarray(0, 6)].map(b => b.toString(16).padStart(2, '0')).join(':')
}

/** 携帯が断った (許可していない): `esp_pbac_status_t` の認証の失敗・401・403 */
const REFUSED = [0x06, 0xC1, 0xC3]
/** 携帯 1 台の履歴を読んだ結果の文 (`code` 0 = 成功) */
export function phoneReadText(code: number, count: number): string {
  if (code === 0) return count ? `${count} 件読めました` : '0 件でした。携帯で電話帳へのアクセスを許可しているか確かめてください'
  return REFUSED.includes(code)
    ? `携帯に断られました。電話帳へのアクセスを許可してください (番号 ${code})`
    : `読めませんでした。携帯を近づけ、Bluetooth がオンか確かめてください (番号 ${code})`
}

/** 並んだ携帯の MAC アドレス (登録済みの一覧) */
export function readMacs(bytes: Uint8Array): string[] {
  return Array.from({ length: Math.floor(bytes.length / 6) }, (_, i) => readMac(bytes.subarray(i * 6))).filter(m => m !== null)
}

/** `02:00:…` を 6 バイトに (命令に付ける) */
export const macBytes = (mac: string): number[] => mac.split(':').map(h => Number.parseInt(h, 16))

/** 届いた文字を電話番号に。番号に使わない文字は除き、残らなければ null (非通知・不明) */
export function readNumber(bytes: Uint8Array): string | null {
  const digits = new TextDecoder().decode(bytes).replace(/[^0-9+*#-]/g, '').slice(0, 32)
  return /\d/.test(digits) ? digits : null
}

/** 携帯の中の着信履歴 1 件 */
export interface PhoneHistoryItem {
  started_at: string
  caller_number: string | null
  answered: boolean
  /** 携帯が連絡先から付けてきた名前 (連絡先に無い・古いファームなら欄ごと無い) */
  contact_name?: string
}

/** 連絡先の名前の長さの上限 (字) */
const CONTACT_NAME_MAX = 100

/**
 * HISTORY の中身 (種類 1 バイト + 携帯の MAC 6 バイト + `20261220T160336,09012345678,山田 太郎`) を読む。日時は携帯の現地時刻 (日本時間)、末尾が `Z` なら UTC。
 * 名前 (UTF-8) は携帯の連絡先のもので、連絡先に無ければ空。古いファームは `日時,番号` で名前の欄ごと無い。
 * 形が違えば null
 */
export function readHistory(bytes: Uint8Array): { phoneMac: string, item: PhoneHistoryItem } | null {
  const m = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(Z?),/.exec(new TextDecoder().decode(bytes.subarray(7)))
  const phoneMac = readMac(bytes.subarray(1))
  if (!m || !phoneMac) return null
  const at = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}${m[7] || '+09:00'}`)
  if (Number.isNaN(at.getTime())) return null
  const rest = bytes.subarray(7 + m[0].length)
  const comma = rest.indexOf(0x2C)
  const number = comma < 0 ? rest : rest.subarray(0, comma)
  const name = comma < 0 ? '' : [...new TextDecoder().decode(rest.subarray(comma + 1)).trim()].slice(0, CONTACT_NAME_MAX).join('')
  const item: PhoneHistoryItem = { started_at: at.toISOString(), caller_number: readNumber(number), answered: bytes[0] === 1 }
  if (name) item.contact_name = name
  return { phoneMac, item }
}

/** VERSION の中身 (確定待ちなら 1 の 1 バイト + 版の ASCII) を読む */
export function readVersion(bytes: Uint8Array): { version: string | null, pendingConfirm: boolean } {
  const version = new TextDecoder().decode(bytes.subarray(1)).replace(/\0.*$/s, '').trim()
  return { version: version || null, pendingConfirm: bytes[0] === 1 }
}

/** OTA の中身 (結果 1 バイト + 書けたバイト数 4 バイト LE) を読む。書けたバイト数が無ければ 0 */
export function readOta(bytes: Uint8Array): { result: number, written: number } {
  const written = bytes.length >= 5 ? new DataView(bytes.buffer, bytes.byteOffset + 1, 4).getUint32(0, true) : 0
  return { result: bytes[0] ?? 0, written }
}

/** OTA の失敗の結果を画面の文に */
export function otaErrorText(code: number): string {
  switch (code) {
    case PHONE_OTA.SIZE: return 'ファームの大きさが合いませんでした'
    case PHONE_OTA.BUSY: return '着信中・通話中・履歴の読み取り中のため始められませんでした。少し待ってからもう一度押してください'
    case PHONE_OTA.WRITE: return 'ESP32 に書き込めませんでした'
    case PHONE_OTA.VERIFY: return 'ファームが壊れているか、別の機種用でした'
    case PHONE_OTA.STATE: return '書き込みが途中で止まりました'
    default: return `更新できませんでした (番号 ${code})`
  }
}

/** 4 バイトの little endian */
export function u32le(n: number): Uint8Array {
  const out = new Uint8Array(4)
  new DataView(out.buffer).setUint32(0, n, true)
  return out
}

/** OTA_DATA の中身: 位置 (4 バイト LE) + `image` の `offset` から {@link OTA_CHUNK} バイトまで */
export function otaChunk(image: Uint8Array, offset: number): Uint8Array {
  const body = image.subarray(offset, offset + OTA_CHUNK)
  const out = new Uint8Array(4 + body.length)
  out.set(u32le(offset))
  out.set(body, 4)
  return out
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
