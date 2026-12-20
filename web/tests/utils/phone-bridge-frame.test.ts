import { describe, it, expect } from 'vitest'
import { FRAME, FRAME_MAX_PAYLOAD, PhoneFrameParser, crc16, encodeFrame, floatToPcm, pcmToFloat } from '~/utils/phone-bridge-frame'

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

  it('音声の変換: 往復で変わらず、はみ出しは端に丸める', () => {
    const pcm = Uint8Array.of(0, 0, 0xFF, 0x7F, 0, 0x80, 0x34, 0x12)
    expect([...pcmToFloat(pcm)].slice(0, 3)).toEqual([0, 0x7FFF / 0x8000, -1])
    expect(floatToPcm(pcmToFloat(pcm))).toEqual(pcm)
    expect(floatToPcm(Float32Array.of(2, -2))).toEqual(Uint8Array.of(0xFF, 0x7F, 0, 0x80))
    // 途中から切り出したバイト列・端数の 1 バイト
    expect(pcmToFloat(Uint8Array.of(9, 0, 0x40, 1).subarray(1))).toEqual(Float32Array.of(0.5))
  })
})
