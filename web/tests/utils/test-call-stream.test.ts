import { describe, it, expect, vi, afterEach } from 'vitest'
import { createTestCallStream, seatTestRoomId, SEAT_TEST_ROOM_PREFIX } from '~/utils/test-call-stream'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('seatTestRoomId', () => {
  it('★ seat-test-<席>_<乱数> の形 (signaling の seatOfTestRoom が最後の _ で分ける)', () => {
    const id = seatTestRoomId('11111111-2222-3333-4444-555555555555')
    expect(id.startsWith(`${SEAT_TEST_ROOM_PREFIX}11111111-2222-3333-4444-555555555555_`)).toBe(true)
    const rand = id.slice(id.lastIndexOf('_') + 1)
    expect(rand).toMatch(/^[0-9a-f]{32}$/)
    expect(id).toMatch(/^[a-zA-Z0-9_-]+$/)
  })
})

describe('createTestCallStream', () => {
  it('見本の映像と無音の音声を 1 本にまとめ、stop で描画と track と AudioContext を止める', () => {
    vi.useFakeTimers()
    const ctx = { fillRect: vi.fn(), fillText: vi.fn(), fillStyle: '', textAlign: '', font: '' }
    const videoTrack = { kind: 'video', stop: vi.fn() }
    const audioTrack = { kind: 'audio', stop: vi.fn() }
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as never)
    ;(HTMLCanvasElement.prototype as unknown as { captureStream: unknown }).captureStream = vi.fn(() => ({ getVideoTracks: () => [videoTrack] }))
    const close = vi.fn(async () => {})
    vi.stubGlobal('AudioContext', class {
      createMediaStreamDestination() { return { stream: { getAudioTracks: () => [audioTrack] } } }
      close = close
    })
    vi.stubGlobal('MediaStream', class {
      constructor(public tracks: unknown[]) {}
      getTracks() { return this.tracks }
    })

    const { stream, stop } = createTestCallStream()
    expect((stream as unknown as { tracks: unknown[] }).tracks).toEqual([videoTrack, audioTrack])
    expect(ctx.fillText).toHaveBeenCalledWith('テスト着信', 320, 160)

    const drawn = ctx.fillRect.mock.calls.length
    vi.advanceTimersByTime(500)
    expect(ctx.fillRect.mock.calls.length).toBe(drawn + 1)

    stop()
    vi.advanceTimersByTime(1000)
    expect(ctx.fillRect.mock.calls.length).toBe(drawn + 1)
    expect(videoTrack.stop).toHaveBeenCalled()
    expect(audioTrack.stop).toHaveBeenCalled()
    expect(close).toHaveBeenCalled()
  })
})
