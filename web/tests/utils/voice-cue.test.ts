import { describe, it, expect, vi, afterEach } from 'vitest'
import { EYE_CUE_SOUND, playEyeCue, preloadEyeCues, type VoiceCueDeps } from '~/utils/voice-cue'

// 顔認証の目の合図を声で言う (Refs ippoan/alc-app#975)。音声・知らせの音は差し替え

const chimeMock = vi.hoisted(() => vi.fn())
vi.mock('~/utils/chime', () => ({ playChime: chimeMock }))

class FakeAudio {
  static created: FakeAudio[] = []
  static fail = false
  src: string
  preload = ''
  play = vi.fn(async () => { if (FakeAudio.fail) throw new Error('NotAllowedError') })
  pause = vi.fn()
  constructor(src: string) {
    this.src = src
    FakeAudio.created.push(this)
  }
}

function deps(): VoiceCueDeps {
  return { createAudio: src => new FakeAudio(src), chime: vi.fn() }
}

afterEach(() => {
  vi.unstubAllGlobals()
  chimeMock.mockReset()
  FakeAudio.created = []
  FakeAudio.fail = false
})

describe('voice-cue', () => {
  it('合図の音声は public/sounds の 2 本', () => {
    expect(EYE_CUE_SOUND).toEqual({ close: '/sounds/eye_close.wav', open: '/sounds/eye_open.wav' })
  })

  it('★ 合図の音声を再生し、次の合図で直前の再生を止める', async () => {
    const d = deps()
    expect(await playEyeCue('close', d)).toBe('voice')
    const first = FakeAudio.created[0]!
    expect(first.src).toBe('/sounds/eye_close.wav')
    expect(first.play).toHaveBeenCalled()
    expect(await playEyeCue('open', d)).toBe('voice')
    expect(first.pause).toHaveBeenCalled()
    expect(FakeAudio.created[1]!.src).toBe('/sounds/eye_open.wav')
    expect(d.chime).not.toHaveBeenCalled()
  })

  it('再生できない (自動再生の制限等) ときは知らせの音', async () => {
    FakeAudio.fail = true
    const d = deps()
    expect(await playEyeCue('close', d)).toBe('chime')
    expect(d.chime).toHaveBeenCalled()
    // 失敗した再生は次の合図で止めない
    FakeAudio.fail = false
    await playEyeCue('open', d)
    expect(FakeAudio.created[0]!.pause).not.toHaveBeenCalled()
  })

  it('preloadEyeCues は 2 本を先読みに回す。作れなくても投げない', () => {
    preloadEyeCues(deps())
    expect(FakeAudio.created.map(a => [a.src, a.preload])).toEqual([['/sounds/eye_close.wav', 'auto'], ['/sounds/eye_open.wav', 'auto']])
    expect(() => preloadEyeCues({ createAudio: () => { throw new Error('x') }, chime: vi.fn() })).not.toThrow()
  })

  it('既定はブラウザの Audio と playChime', async () => {
    vi.stubGlobal('Audio', FakeAudio)
    preloadEyeCues()
    expect(await playEyeCue('open')).toBe('voice')
    expect(FakeAudio.created.at(-1)!.src).toBe('/sounds/eye_open.wav')
  })

  it('既定で Audio が無い環境では playChime。preloadEyeCues も投げない', async () => {
    vi.stubGlobal('Audio', undefined)
    expect(() => preloadEyeCues()).not.toThrow()
    expect(await playEyeCue('close')).toBe('chime')
    expect(chimeMock).toHaveBeenCalled()
  })
})
