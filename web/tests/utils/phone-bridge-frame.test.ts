import { describe, it, expect } from 'vitest'
import { FRAME, FRAME_MAX_PAYLOAD, OTA_CHUNK, PHONE_OTA, PhoneFrameParser, crc16, encodeFrame, floatToPcm, macBytes, otaChunk, otaErrorText, pcmToFloat, readHistory, readMac, readMacs, readNumber, readOta, readVersion, u32le } from '~/utils/phone-bridge-frame'

const hex = (b: Uint8Array) => [...b].map(v => v.toString(16).padStart(2, '0')).join('')
const bytes = (...parts: (Uint8Array | string)[]) =>
  Uint8Array.from(parts.flatMap(p => typeof p === 'string' ? [...new TextEncoder().encode(p)] : [...p]))
/** 先頭の印 (HB) が中身に何度も出る payload */
const tricky = Uint8Array.from({ length: FRAME_MAX_PAYLOAD }, (_, i) => i % 3 ? 0x48 : 0x42)

describe('phone-bridge-frame', () => {
  it('CRC-16/CCITT-FALSE の検査値', () => {
    expect(crc16(new TextEncoder().encode('123456789'))).toBe(0x29B1)
  })

  // hfp-webrtc-bridge の firmware/main/frame.h を gcc で通して作ったバイト列
  it('★ ファームの frame_encode と 1 バイトも違わない', () => {
    expect(hex(encodeFrame(FRAME.EVENT, 8, Uint8Array.of(3)))).toBe('484202080100031fd7')
    expect(hex(encodeFrame(FRAME.COMMAND, 255, Uint8Array.of(1)))).toBe('484282ff010001ed1b')
    expect(hex(encodeFrame(FRAME.AUDIO_UP, 7, bytes(Uint8Array.of(0, 0, 0xFF, 0x7F, 0, 0x80), 'HB')))).toBe('4842010708000000ff7f00804842031f')
    expect(hex(encodeFrame(FRAME.LOG, 256, new Uint8Array(0)))).toBe('4842030000001c1f')
  })

  it('512 バイトを超える payload は作らない', () => {
    expect(() => encodeFrame(FRAME.AUDIO_DOWN, 0, new Uint8Array(FRAME_MAX_PAYLOAD + 1))).toThrow(RangeError)
  })

  it('★ どこで切れて届いても同じフレームになる (起動時のごみも読み飛ばす)', () => {
    const stream = bytes('ets Jun HHBH', encodeFrame(FRAME.AUDIO_UP, 7, tricky), encodeFrame(FRAME.EVENT, 8, Uint8Array.of(3)))
    for (const size of [1, 2, 3, 5, 64, 255, stream.length]) {
      const parser = new PhoneFrameParser()
      const got = []
      for (let i = 0; i < stream.length; i += size) got.push(...parser.feed(stream.subarray(i, i + size)))
      expect(got.map(f => [f.type, f.seq])).toEqual([[FRAME.AUDIO_UP, 7], [FRAME.EVENT, 8]])
      expect(got[0]!.payload).toEqual(tricky)
    }
  })

  it('★ 壊れたフレーム・途中で切れたフレームの後ろを拾う', () => {
    const event = encodeFrame(FRAME.EVENT, 1, Uint8Array.of(5))
    const broken = encodeFrame(FRAME.AUDIO_UP, 0, tricky)
    broken[20]! ^= 1
    expect(new PhoneFrameParser().feed(bytes(broken, event)).map(f => f.seq)).toEqual([1])

    const cut = encodeFrame(FRAME.AUDIO_UP, 0, new Uint8Array(4)).subarray(0, 9)
    expect(new PhoneFrameParser().feed(bytes(cut, event, event)).map(f => f.seq)).toEqual([1, 1])

    const tooLong = Uint8Array.of(0x48, 0x42, 1, 0, 0xFF, 0xFF)
    expect(new PhoneFrameParser().feed(bytes(tooLong, event)).map(f => f.seq)).toEqual([1])
  })

  it('携帯の MAC アドレス', () => {
    expect(readMac(Uint8Array.of(2, 0, 0, 0, 0xAB, 0x0F, 9))).toBe('02:00:00:00:ab:0f')
    expect(readMac(new Uint8Array(6))).toBeNull()
    expect(readMac(Uint8Array.of(1, 2, 3))).toBeNull()
  })

  it('電話番号: 使わない文字を除き、数字が残らなければ番号なし', () => {
    const read = (s: string) => readNumber(new TextEncoder().encode(s))
    expect(read('0300000000')).toBe('0300000000')
    expect(read('+81 (3) 0000')).toBe('+8130000')
    expect(read('1'.repeat(40))).toHaveLength(32)
    for (const s of ['', '非通知', '#-*']) expect(read(s)).toBeNull()
  })

  it('★ 携帯の履歴: 日本時間として読む (Z なら UTC)。形が違えば捨てる', () => {
    const read = (kind: number, s: string) => readHistory(bytes(Uint8Array.of(kind, 2, 0, 0, 0, 0, 0x0A), s))
    const of = (item: object) => ({ phoneMac: '02:00:00:00:00:0a', item })
    expect(read(1, '20261220T160336,0300000000')).toEqual(of({ started_at: '2026-12-20T07:03:36.000Z', caller_number: '0300000000', answered: true }))
    expect(read(2, '20261220T160336Z,')).toEqual(of({ started_at: '2026-12-20T16:03:36.000Z', caller_number: null, answered: false }))
    for (const s of ['', '2026-12-20,03', '20261399T160336,03']) expect(read(1, s)).toBeNull()
  })

  it('★ 着信履歴の連絡先の名前: 新しい形は番号と名前を分け、古い形・空は名前を付けない', () => {
    const read = (s: string) => readHistory(bytes(Uint8Array.of(1, 2, 0, 0, 0, 0, 0x0A), s))?.item
    expect(read('20261220T160336,09012345678')).not.toHaveProperty('contact_name')
    expect(read('20261220T160336,09012345678,山田 太郎')).toMatchObject({ caller_number: '09012345678', contact_name: '山田 太郎' })
    expect(read('20261220T160336,09012345678, 田中2号-車 ')).toMatchObject({ caller_number: '09012345678', contact_name: '田中2号-車' })
    expect(read('20261220T160336,09012345678,')).not.toHaveProperty('contact_name')
    expect(read('20261220T160336,09012345678,  ')).not.toHaveProperty('contact_name')
    expect(read(`20261220T160336,,${'名'.repeat(101)}`)).toMatchObject({ caller_number: null, contact_name: '名'.repeat(100) })
  })

  it('携帯の MAC の並びと、命令に付ける 6 バイト', () => {
    expect(readMacs(Uint8Array.of(2, 0, 0, 0, 0, 0x0A, 2, 0, 0, 0, 0, 0x0B, 9))).toEqual(['02:00:00:00:00:0a', '02:00:00:00:00:0b'])
    expect(macBytes('02:00:00:00:00:0a')).toEqual([2, 0, 0, 0, 0, 0x0A])
  })

  it('音声の変換: 往復で変わらず、はみ出しは端に丸める', () => {
    const pcm = Uint8Array.of(0, 0, 0xFF, 0x7F, 0, 0x80, 0x34, 0x12)
    expect([...pcmToFloat(pcm)].slice(0, 3)).toEqual([0, 0x7FFF / 0x8000, -1])
    expect(floatToPcm(pcmToFloat(pcm))).toEqual(pcm)
    expect(floatToPcm(Float32Array.of(2, -2))).toEqual(Uint8Array.of(0xFF, 0x7F, 0, 0x80))
    // 途中から切り出したバイト列・端数の 1 バイト
    expect(pcmToFloat(Uint8Array.of(9, 0, 0x40, 1).subarray(1))).toEqual(Float32Array.of(0.5))
  })

  describe('ファームの更新', () => {
    it('★ VERSION の 1 バイト目は確定待ち、続けて版', () => {
      const v = (pending: number, text: string) => readVersion(Uint8Array.of(pending, ...new TextEncoder().encode(text)))
      expect(v(1, '20261221-d71dbf0')).toEqual({ version: '20261221-d71dbf0', pendingConfirm: true })
      expect(v(0, '0.1\0\0')).toEqual({ version: '0.1', pendingConfirm: false })
      expect(v(0, '')).toEqual({ version: null, pendingConfirm: false })
    })

    it('★ OTA は結果 1 バイト + 書けたバイト数 (4 バイト LE)。途中から切り出しても読める', () => {
      expect(readOta(Uint8Array.of(PHONE_OTA.ACK, 0xFC, 0x01, 0, 0))).toEqual({ result: 1, written: 508 })
      expect(readOta(Uint8Array.of(9, PHONE_OTA.DONE, 0, 0, 0x0A, 0).subarray(1))).toEqual({ result: 2, written: 0x0A0000 })
      expect(readOta(Uint8Array.of(PHONE_OTA.BUSY))).toEqual({ result: 0x81, written: 0 })
      expect(readOta(new Uint8Array(0))).toEqual({ result: 0, written: 0 })
    })

    it('★ OTA_DATA は位置 (4 バイト LE) + 508 バイトまで。1 フレームに収まる', () => {
      const image = Uint8Array.from({ length: 1200 }, (_, i) => i & 0xFF)
      expect(OTA_CHUNK).toBe(508)
      const first = otaChunk(image, 0)
      expect([first.length, ...first.subarray(0, 6)]).toEqual([512, 0, 0, 0, 0, 0, 1])
      const last = otaChunk(image, 1016)
      expect([last.length, ...last.subarray(0, 5)]).toEqual([188, 0xF8, 0x03, 0, 0, 1016 & 0xFF])
      expect(() => encodeFrame(FRAME.OTA_DATA, 0, first)).not.toThrow()
      expect([...u32le(660_000)]).toEqual([0x20, 0x12, 0x0A, 0])
    })

    it('失敗の結果を画面の文に', () => {
      expect(otaErrorText(PHONE_OTA.SIZE)).toContain('大きさ')
      expect(otaErrorText(PHONE_OTA.BUSY)).toContain('通話中')
      expect(otaErrorText(PHONE_OTA.WRITE)).toContain('書き込めません')
      expect(otaErrorText(PHONE_OTA.VERIFY)).toContain('別の機種')
      expect(otaErrorText(PHONE_OTA.STATE)).toContain('途中で止まり')
      expect(otaErrorText(0x90)).toContain('番号 144')
    })
  })
})
