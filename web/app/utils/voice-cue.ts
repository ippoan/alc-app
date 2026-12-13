// 顔認証の「目を閉じてください」「目を開けてください」を声で言う (Refs ippoan/alc-app#975)。
// 目を閉じている間は画面が見えないので、合図は声で出す。日本語の声が無い端末では短い知らせの音で代える

import { playChime } from '~/utils/chime'
import type { EyeCue } from '~/utils/eye-close-challenge'

export const EYE_CUE_TEXT: Record<EyeCue, string> = {
  close: '目を閉じてください',
  open: '目を開けてください',
}

interface VoiceLike { lang: string }

/** 日本語の声を選ぶ (ja-JP を優先、無ければ ja で始まるもの)。無ければ null */
export function pickJapaneseVoice<V extends VoiceLike>(voices: readonly V[]): V | null {
  const norm = (l: string) => l.replace('_', '-').toLowerCase()
  return voices.find(v => norm(v.lang) === 'ja-jp') ?? voices.find(v => norm(v.lang).startsWith('ja')) ?? null
}

export interface VoiceCueDeps {
  synth?: Pick<SpeechSynthesis, 'getVoices' | 'speak' | 'cancel'>
  Utterance?: new (text: string) => SpeechSynthesisUtterance
  chime: () => void
}

function defaultDeps(): VoiceCueDeps {
  return {
    synth: typeof speechSynthesis === 'undefined' ? undefined : speechSynthesis,
    Utterance: typeof SpeechSynthesisUtterance === 'undefined' ? undefined : SpeechSynthesisUtterance,
    chime: playChime,
  }
}

/** 声の一覧を先に読み込ませる (Chrome は最初の getVoices が空のことがある) */
export function primeVoices(deps: VoiceCueDeps = defaultDeps()): void {
  deps.synth?.getVoices()
}

/** 文を日本語の声で言う。直前の読み上げは止める。声が出せなければ知らせの音。どちらで出したかを返す */
export function speakCue(text: string, deps: VoiceCueDeps = defaultDeps()): 'voice' | 'chime' {
  const voice = deps.synth && deps.Utterance ? pickJapaneseVoice(deps.synth.getVoices()) : null
  if (!voice) {
    deps.chime()
    return 'chime'
  }
  const u = new deps.Utterance!(text)
  u.voice = voice
  u.lang = voice.lang
  deps.synth!.cancel()
  deps.synth!.speak(u)
  return 'voice'
}

/** 目の合図を言う */
export function speakEyeCue(cue: EyeCue, deps?: VoiceCueDeps): 'voice' | 'chime' {
  return speakCue(EYE_CUE_TEXT[cue], deps)
}
