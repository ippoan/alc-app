// 顔認証の生きた顔の確かめ: 「目を閉じてください → (閉じたのを確かめて) 目を開けてください」(Refs ippoan/alc-app#975, #1015)
//
// 開いた目 1 枚 → 閉じた目 1 枚 → 開いた目 1 枚で済ませる。写真は開→閉の変化を出せず、動画は枚数を増やしても防げないので、
// 基準の枚数・連続フレーム・時間切れは安全性を上げない。目を閉じると検出が顔を見失うことがあるが (信頼度が下がる)、
// 閉じて・開けての間は顔を見失っても・顔が 2 つ映っても最初からやり直さず、そのフレームを数えないだけにする。
// ほかの札は「閉じて」の前に全部確かめ済みで、開けた後に特徴量を取り直して照合するので、途中の入れ替わりは照合で落ちる。
//
// 目の開き具合は EAR (目の縦横比)。実機 (本社の IT点呼 PC、8 回) で開 0.27〜0.33・閉 0.18〜0.22。
// 基準を半分閉じかけの 1 枚で取ると閉じても割合が下がらないので、「閉じて」の間は位置の合ったフレームの一番大きい EAR まで基準を上げる。

/** 基準の EAR に対する割合がこれを下回れば「閉じている」 */
export const EYE_CLOSE_RATIO = 0.7
/** 基準の EAR に対する割合がこれを上回れば「開いている」 */
export const EYE_REOPEN_RATIO = 0.75
/** 「閉じて」「開けて」が済まないまま、これだけたつごとにもう一度言う (ms) */
export const EYE_REOPEN_RECUE_MS = 3000

export type EyePhase = 'collect' | 'close' | 'open' | 'done'
export type EyeCue = 'close' | 'open'

export interface EyeChallengeState {
  phase: EyePhase
  /**
   * 目を開けているときの EAR。collect で取った 1 枚から始め、close の段では位置の合ったフレーム (quality) の EAR が
   * 上回れば上げる。open の段では変えない。collect の間は null
   */
  ref: number | null
  /** 最後に合図を出した時刻 */
  cuedAt: number
  /** 最後に見た EAR / 基準 (ログ用)。基準が無ければ null */
  lastRatio: number | null
}

export interface EyeFrame {
  /** 目の開き具合 = EAR (左右の平均。eyeAspectRatio)。取れなければ NaN */
  open: number
  /** 目の確認以外の札 (顔が 1 つ・信頼度・大きさ・正面向き・特徴量) が全部そろっている */
  gated: boolean
  /**
   * このフレームの生の値で位置が合っている (信頼度・正面向き・大きさ)。閉じて・開けての間に保っている札ではなく
   * その場の値。close の段で基準を上げてよいフレーム
   */
  quality: boolean
  /** 顔がちょうど 1 つ映っている */
  present: boolean
  /** フレームの時刻 (ms) */
  t: number
}

export interface EyeStepResult {
  state: EyeChallengeState
  /** 利用者に言うこと (段が変わった・言い直す) */
  cue?: EyeCue
}

export function initialEyeChallenge(): EyeChallengeState {
  return { phase: 'collect', ref: null, cuedAt: 0, lastRatio: null }
}

/** 目が取れたフレームか (分母 0 等は数えない) */
function validOpen(open: number): boolean {
  return Number.isFinite(open) && open > 0
}

/** 1 フレームぶん進める */
export function stepEyeChallenge(state: EyeChallengeState, frame: EyeFrame): EyeStepResult {
  if (state.phase === 'done') return { state }

  if (state.phase === 'collect') {
    if (!frame.gated || !validOpen(frame.open)) return { state }
    return { state: { phase: 'close', ref: frame.open, cuedAt: frame.t, lastRatio: 1 }, cue: 'close' }
  }

  // close / open の段: 顔が 1 つで目が取れたフレームだけ見る。それ以外は数えないだけで、段も基準も保つ
  let s = state
  if (frame.present && validOpen(frame.open)) {
    // 基準は半分閉じた目で取れていることがあるので、閉じる前の位置の合った開いた目で上げる
    if (s.phase === 'close' && frame.quality && frame.open > s.ref!) s = { ...s, ref: frame.open }
    const r = frame.open / s.ref!
    if (s.phase === 'close' && r < EYE_CLOSE_RATIO) {
      return { state: { ...s, phase: 'open', cuedAt: frame.t, lastRatio: r }, cue: 'open' }
    }
    if (s.phase === 'open' && r > EYE_REOPEN_RATIO) {
      return { state: { ...s, phase: 'done', lastRatio: r } }
    }
    s = { ...s, lastRatio: r }
  }
  if (frame.t - s.cuedAt >= EYE_REOPEN_RECUE_MS) {
    return { state: { ...s, cuedAt: frame.t }, cue: s.phase as EyeCue }
  }
  return { state: s }
}

type Point = ArrayLike<number>

const RIGHT_EYE = [33, 160, 158, 133, 153, 144] as const
const LEFT_EYE = [362, 385, 387, 263, 373, 380] as const
/** 使う点のうち一番大きい番号 */
const MAX_INDEX = 387

function dist(a: Point, b: Point): number {
  return Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!)
}

/** 片目の EAR: (|p2-p6| + |p3-p5|) / (2|p1-p4|)。幅 0 なら NaN */
function earOf(mesh: Point[], idx: readonly number[]): number {
  const [p1, p2, p3, p4, p5, p6] = idx.map(i => mesh[i]!)
  const width = dist(p1!, p4!)
  if (width === 0) return Number.NaN
  return (dist(p2!, p6!) + dist(p3!, p5!)) / (2 * width)
}

/**
 * 目の縦横比 (Eye Aspect Ratio) の左右平均。顔のメッシュ (468 点) の 2D 座標から。「目を閉じて → 開けて」の判定に使う。
 * メッシュが無い・短い・目の幅が 0 なら NaN
 */
export function eyeAspectRatio(mesh: Point[] | null | undefined): number {
  if (!mesh || mesh.length <= MAX_INDEX) return Number.NaN
  return (earOf(mesh, RIGHT_EYE) + earOf(mesh, LEFT_EYE)) / 2
}
