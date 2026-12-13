import { describe, it, expect, vi, afterEach } from 'vitest'
import { EYE_CUE_TEXT, pickJapaneseVoice, primeVoices, speakCue, speakEyeCue, type VoiceCueDeps } from '~/utils/voice-cue'

// 顔認証の目の合図を声で言う (Refs ippoan/alc-app#975)。声・音は差し替え

const chimeMock = vi.hoisted(() => vi.fn())
vi.mock('~/utils/chime', () => ({ playChime: chimeMock }))

class FakeUtterance {
  text: string
  voice: unknown = null
  lang = ''
  constructor(text: string) { this.text = text }
}

function deps(voices: Array<{ lang: string, name?: string }>) {
  const synth = { getVoices: vi.fn(() => voices), speak: vi.fn(), cancel: vi.fn() }
  const d: VoiceCueDeps = {
    synth: synth as unknown as VoiceCueDeps['synth'],
    Utterance: FakeUtterance as unknown as VoiceCueDeps['Utterance'],
    chime: vi.fn(),
  }
  return { d, synth }
}

afterEach(() => {
  vi.unstubAllGlobals()
  chimeMock.mockReset()
})

describe('voice-cue', () => {
  it('合図の文言', () => {
    expect(EYE_CUE_TEXT).toEqual({ close: '目を閉じてください', open: '目を開けてください' })
  })

  it('pickJapaneseVoice: ja-JP (ja_JP も) を優先し、無ければ ja で始まるもの、無ければ null', () => {
    const jaJP = { lang: 'ja-JP' }
    const ja = { lang: 'ja' }
    expect(pickJapaneseVoice([{ lang: 'en-US' }, ja, jaJP])).toBe(jaJP)
    const underscore = { lang: 'ja_JP' }
    expect(pickJapaneseVoice([ja, underscore])).toBe(underscore)
    expect(pickJapaneseVoice([{ lang: 'en-US' }, ja])).toBe(ja)
    expect(pickJapaneseVoice([{ lang: 'en-US' }])).toBeNull()
    expect(pickJapaneseVoice([])).toBeNull()
  })

  it('★ 日本語の声があれば直前の読み上げを止めて読み上げる', () => {
    const { d, synth } = deps([{ lang: 'en-US' }, { lang: 'ja-JP', name: 'Kyoko' }])
    expect(speakEyeCue('close', d)).toBe('voice')
    expect(synth.cancel).toHaveBeenCalled()
    const u = synth.speak.mock.calls[0]![0] as FakeUtterance
    expect(u.text).toBe('目を閉じてください')
    expect(u.lang).toBe('ja-JP')
    expect(u.voice).toEqual({ lang: 'ja-JP', name: 'Kyoko' })
    expect(d.chime).not.toHaveBeenCalled()
  })

  it('日本語の声が無ければ知らせの音', () => {
    const { d, synth } = deps([{ lang: 'en-US' }])
    expect(speakCue('目を開けてください', d)).toBe('chime')
    expect(d.chime).toHaveBeenCalled()
    expect(synth.speak).not.toHaveBeenCalled()
  })

  it('speechSynthesis / SpeechSynthesisUtterance が無ければ知らせの音', () => {
    const chime = vi.fn()
    expect(speakCue('x', { chime })).toBe('chime')
    const { d } = deps([{ lang: 'ja-JP' }])
    expect(speakCue('x', { ...d, Utterance: undefined })).toBe('chime')
    expect(chime).toHaveBeenCalledTimes(1)
  })

  it('既定はブラウザの speechSynthesis を使う', () => {
    const synth = { getVoices: vi.fn(() => [{ lang: 'ja-JP' }]), speak: vi.fn(), cancel: vi.fn() }
    vi.stubGlobal('speechSynthesis', synth)
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance)
    primeVoices()
    expect(synth.getVoices).toHaveBeenCalledTimes(1)
    expect(speakEyeCue('open')).toBe('voice')
    expect((synth.speak.mock.calls[0]![0] as FakeUtterance).text).toBe('目を開けてください')
  })

  it('既定で speechSynthesis が無い環境では playChime。primeVoices も投げない', () => {
    vi.stubGlobal('speechSynthesis', undefined)
    vi.stubGlobal('SpeechSynthesisUtterance', undefined)
    expect(() => primeVoices()).not.toThrow()
    expect(speakEyeCue('close')).toBe('chime')
    expect(chimeMock).toHaveBeenCalled()
  })
})
