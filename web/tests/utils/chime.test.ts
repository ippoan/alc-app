import { describe, it, expect, vi, afterEach } from 'vitest'
import { playCardNg, playWarning, playCardOk, playChime } from '~/utils/chime'

// 画面の中だけの知らせの音 (システム管理者タブに画面共有が届いた・管理者から文字が届いた)

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function fakeAudioContext() {
  const oscillators: Array<{ frequency: { value: number }, connect: ReturnType<typeof vi.fn>, start: ReturnType<typeof vi.fn>, stop: ReturnType<typeof vi.fn> }> = []
  const ctx = {
    currentTime: 10,
    destination: {},
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    createOscillator: vi.fn(() => {
      const o = { frequency: { value: 0 }, connect: vi.fn(), start: vi.fn(), stop: vi.fn() }
      oscillators.push(o)
      return o
    }),
    createGain: vi.fn(() => ({ gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }, connect: vi.fn() })),
  }
  vi.stubGlobal('AudioContext', vi.fn(function () { return ctx }))
  return { ctx, oscillators }
}

describe('playChime', () => {
  it('★ 2 音を順に鳴らし、鳴り終わったら AudioContext を閉じる', () => {
    vi.useFakeTimers()
    const { ctx, oscillators } = fakeAudioContext()
    playChime()

    expect(ctx.resume).toHaveBeenCalled()
    expect(oscillators.map(o => o.frequency.value)).toEqual([880, 1320])
    expect(oscillators[0]!.start).toHaveBeenCalledWith(10)
    expect(oscillators[1]!.start).toHaveBeenCalledWith(10.25)
    expect(ctx.close).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1000)
    expect(ctx.close).toHaveBeenCalledTimes(1)
  })

  it('音を出せない環境 (AudioContext が無い) でも投げない', () => {
    vi.stubGlobal('AudioContext', undefined)
    expect(() => playChime()).not.toThrow()
  })
})

describe('カードの音 (スピーカーの無い機体の代わり)', () => {
  it('★ 読めた = 3000 Hz を短く 2 回', () => {
    vi.useFakeTimers()
    const { oscillators } = fakeAudioContext()
    playCardOk()
    expect(oscillators.map(o => o.frequency.value)).toEqual([3000, 3000])
    expect(oscillators[0]!.stop).toHaveBeenCalledWith(10.06)
    expect(oscillators[1]!.start).toHaveBeenCalledWith(10.1)
  })

  it('★ 2 枚重なり = 3000 Hz を長く 1 回', () => {
    vi.useFakeTimers()
    const { oscillators } = fakeAudioContext()
    playCardNg()
    expect(oscillators.map(o => o.frequency.value)).toEqual([3000])
    expect(oscillators[0]!.stop).toHaveBeenCalledWith(10.4)
  })
})

describe('手順の途中の警告音', () => {
  it('★ 3000 Hz を 3 回', () => {
    vi.useFakeTimers()
    const { oscillators } = fakeAudioContext()
    playWarning()
    expect(oscillators.map(o => o.frequency.value)).toEqual([3000, 3000, 3000])
  })
})
