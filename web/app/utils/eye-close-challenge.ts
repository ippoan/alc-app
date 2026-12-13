// 顔認証の生きた顔の確かめ: 「目を閉じてください → (閉じたのを確かめて) 目を開けてください」(Refs ippoan/alc-app#975)
//
// 以前の「まばたき」は、最初の 1 フレームの目の開き具合を基準に固定し、短い閉眼をフレームの間で取り逃がして
// 2 回に 1 回くらい通らなかった。ここでは基準を顔の位置が合ったフレーム 5 枚の中央値で取り、
// 利用者に目を閉じたままにしてもらい (2 フレーム続けて閉じている)、合図で開けてもらう (2 フレーム続けて開いている)。

/** 基準に対する開き具合がこれを下回れば「閉じている」。実機の値で決め直す */
export const EYE_CLOSE_RATIO = 0.6
/** 基準に対する開き具合がこれを上回れば「開いている」。実機の値で決め直す */
export const EYE_REOPEN_RATIO = 0.85
/** 基準に使う枚数 (中央値をとる) */
export const EYE_BASELINE_FRAMES = 5
/** 閉じている・開いているを確かめる連続フレーム数 */
export const EYE_STREAK_FRAMES = 2
/** 「閉じて」から閉じないまま、これだけたったらやり直す (ms) */
export const EYE_CLOSE_TIMEOUT_MS = 8000
/** 「開けて」から開かないまま、これだけたったらもう一度言う (ms)。その倍でやり直す */
export const EYE_REOPEN_RECUE_MS = 3000
/** 顔の位置が外れたまま、これだけたったらやり直す (ms) */
export const EYE_UNGATED_RESET_MS = 1000

export type EyePhase = 'collect' | 'close' | 'open' | 'done'
export type EyeCue = 'close' | 'open'

export interface EyeChallengeState {
  phase: EyePhase
  /** 基準を取るためにためた開き具合 */
  samples: number[]
  /** 目を開けているときの開き具合 (samples の中央値)。collect の間は null */
  baseline: number | null
  /** 閉じている (close の段)・開いている (open の段) が続いたフレーム数 */
  streak: number
  /** 今の段に入った時刻 */
  phaseAt: number
  /** 最後に合図を出した時刻 */
  cuedAt: number
  /** open の段で合図を出し直したか */
  recued: boolean
  /** 顔の位置が外れ始めた時刻。合っていれば null */
  ungatedSince: number | null
  /** 最後に見た基準比 (ログ用)。基準が無ければ null */
  lastRatio: number | null
}

export interface EyeFrame {
  /** 目の開き具合 (左右の平均。顔の大きさで割った値) */
  open: number
  /** 顔が 1 つ・信頼度・大きさ・正面向きがそろっている */
  gated: boolean
  /** フレームの時刻 (ms) */
  t: number
}

export interface EyeStepResult {
  state: EyeChallengeState
  /** 利用者に言うこと (段が変わった・言い直す) */
  cue?: EyeCue
}

export function initialEyeChallenge(): EyeChallengeState {
  return { phase: 'collect', samples: [], baseline: null, streak: 0, phaseAt: 0, cuedAt: 0, recued: false, ungatedSince: null, lastRatio: null }
}

/** 中央値 (EYE_BASELINE_FRAMES は奇数なので真ん中の 1 枚) */
function median(values: number[]): number {
  return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!
}

/** 1 フレームぶん進める */
export function stepEyeChallenge(state: EyeChallengeState, frame: EyeFrame): EyeStepResult {
  if (state.phase === 'done') return { state }

  if (!frame.gated) {
    const since = state.ungatedSince ?? frame.t
    if (frame.t - since >= EYE_UNGATED_RESET_MS) return { state: initialEyeChallenge() }
    return { state: { ...state, ungatedSince: since } }
  }
  // 目が取れなかったフレーム (分母 0 等) は数えない
  if (!Number.isFinite(frame.open) || frame.open <= 0) return { state }

  const s: EyeChallengeState = { ...state, ungatedSince: null }

  if (s.phase === 'collect') {
    const samples = [...s.samples, frame.open]
    if (samples.length < EYE_BASELINE_FRAMES) return { state: { ...s, samples } }
    return {
      state: { ...s, samples, baseline: median(samples), phase: 'close', streak: 0, phaseAt: frame.t, cuedAt: frame.t, recued: false, lastRatio: 1 },
      cue: 'close',
    }
  }

  const r = frame.open / s.baseline!
  s.lastRatio = r

  if (s.phase === 'close') {
    s.streak = r < EYE_CLOSE_RATIO ? s.streak + 1 : 0
    if (s.streak >= EYE_STREAK_FRAMES) {
      return { state: { ...s, phase: 'open', streak: 0, phaseAt: frame.t, cuedAt: frame.t, recued: false }, cue: 'open' }
    }
    if (frame.t - s.phaseAt >= EYE_CLOSE_TIMEOUT_MS) return { state: initialEyeChallenge() }
    return { state: s }
  }

  // open の段
  s.streak = r > EYE_REOPEN_RATIO ? s.streak + 1 : 0
  if (s.streak >= EYE_STREAK_FRAMES) return { state: { ...s, phase: 'done' } }
  if (frame.t - s.phaseAt >= EYE_REOPEN_RECUE_MS * 2) return { state: initialEyeChallenge() }
  if (!s.recued && frame.t - s.cuedAt >= EYE_REOPEN_RECUE_MS) {
    return { state: { ...s, recued: true, cuedAt: frame.t }, cue: 'open' }
  }
  return { state: s }
}
