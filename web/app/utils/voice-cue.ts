// 顔認証の「目を閉じてください」「目を開けてください」を声で言う (Refs ippoan/alc-app#975)。
// 目を閉じている間は画面が見えないので、合図は声で出す。声は Vein Station の案内と同じ
// VOICEVOX:四国めたん (ノーマル、話速 0.9) の録音 (`public/sounds/`。作り方は web/README.md の「音声」)。
// 再生できない (自動再生の制限等) ときは短い知らせの音で代える

import { playChime } from '~/utils/chime'
import type { EyeCue } from '~/utils/eye-close-challenge'

export const EYE_CUE_SOUND: Record<EyeCue, string> = {
  close: '/sounds/eye_close.wav',
  open: '/sounds/eye_open.wav',
}

interface AudioLike {
  play: () => Promise<void>
  pause: () => void
  preload: string
}

export interface VoiceCueDeps {
  createAudio: (src: string) => AudioLike
  chime: () => void
}

function defaultDeps(): VoiceCueDeps {
  return {
    createAudio: (src) => {
      if (typeof Audio === 'undefined') throw new Error('Audio が使えない')
      return new Audio(src)
    },
    chime: playChime,
  }
}

/** 再生中の合図 (次の合図で止める) */
let current: AudioLike | null = null

/** 合図の音声を先に読み込ませる (最初の合図が遅れないように)。読めなくても投げない */
export function preloadEyeCues(deps: VoiceCueDeps = defaultDeps()): void {
  for (const src of Object.values(EYE_CUE_SOUND)) {
    try {
      deps.createAudio(src).preload = 'auto'
    }
    catch { /* 再生のときに知らせの音で代える */ }
  }
}

/** 目の合図を言う。直前の合図は止める。再生できなければ知らせの音。どちらで出したかを返す */
export async function playEyeCue(cue: EyeCue, deps: VoiceCueDeps = defaultDeps()): Promise<'voice' | 'chime'> {
  current?.pause()
  current = null
  try {
    const audio = deps.createAudio(EYE_CUE_SOUND[cue])
    current = audio
    await audio.play()
    return 'voice'
  }
  catch {
    current = null
    deps.chime()
    return 'chime'
  }
}
