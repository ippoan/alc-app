/**
 * 指静脈の登録で、撮った 1 枚ずつを採点して良い枚だけ残す (Refs ippoan/alc-app#745)。
 *
 * 流れ: 1 枚ずつ `VEIN ENROLL <id> 1` で撮る (1 本入りの記録) → 撮った枚どうし (本人の他の枚) と、他の人の承認済みの記録と
 * `chara_verify_shot` (ブラウザの wasm) で 1:1 にかける → 線 ({@link VeinEnrollLine}) を越えない枚を抜く →
 * 良い枚が {@link VEIN_ENROLL_KEEP} 枚そろったら {@link composeVeinEnrollRecord} で 1 つの記録に組み直す。
 *
 * - **本人の他の枚と合わない枚** (どの枚にも線を越えない) と **他の人に線を越える枚** を抜く。判定はサーバーの
 *   `entry_scores` (record-trims の candidates) と同じ向き: 判定したい枚を撮影、相手を登録データとして `chara_verify_shot` にかける。
 *   サーバーの合格 (粗い比較の条件つき) とは違い、ここは粗い比較を使わない (登録用の線)。
 * - 本人どうしの比較で枚を抜くのは、{@link VEIN_ENROLL_FIRST_BATCH} 枚撮ってから。それまでは比べる相手が少なすぎて、
 *   良い枚を落としかねない。他の人に合う枚は撮った時点で抜く (他の枚に左右されない)。
 * - 他の人の記録 (全員分、100 人で約 1 MB) はメモリにだけ持つ。呼び手が登録の間だけ持ち、終わったら捨てる。
 */
import { chara_verify_shot, coarse_score, create_template_b64, template_charas } from '~/vendor/vein-match/vein_match_wasm'
import { loadVeinWasm } from '~/utils/vein-match'
import { base64ToBytes } from '~/utils/vein-module'
import { passesVeinEnrollLine, type VeinEnrollLine } from '~/utils/vein-enroll-line'

/** 残す枚数 (モジュールの 1 人あたりの枠) */
export const VEIN_ENROLL_KEEP = 6
/** 撮る枚数の上限 (抜いた分も数える) */
export const VEIN_ENROLL_MAX_SHOTS = 10
/** 本人どうしの比較で枚を抜き始める枚数 (これだけ撮ってから) */
export const VEIN_ENROLL_FIRST_BATCH = 4
/**
 * 厳しい線 (サーバーの日報・認証ログの合格 `passes` と同じ。{@link passesStrictLine}): `chara_verify` が通し (規則は問わない)、
 * s2 が {@link VEIN_ENROLL_STRICT_S2_MIN} 以上、粗い比較の点数が {@link VEIN_ENROLL_STRICT_COARSE_MAX} 以下。
 * 他の人に似ているかをこの線で見る。本人の枚どうしの線 ({@link VeinEnrollLine}) より厳しくする: 良い相手 (規則 A すれすれ) に
 * 1 本かすっただけで、本人の良い枚を抜かないため
 */
export const VEIN_ENROLL_STRICT_S2_MIN = 76
export const VEIN_ENROLL_STRICT_COARSE_MAX = 30
/** 6 枚がそろった後に撮る照合の撮影の数 (1 回分。外れる枚が残って「もう一度」を選ぶと、さらにこの数を撮る) */
export const VEIN_ENROLL_CHECK_SHOTS = 3
/** 1 回の登録で撮る総数の上限 (照合の撮影も数える。サーバーの登録の報告の上限 `SHOTS_MAX` と同じ。超えると報告が通らない) */
export const VEIN_ENROLL_TOTAL_SHOTS_MAX = 20
/** 1 回の登録で置く回数の上限 (撮影の失敗も数える。照合の撮影が失敗し続けても「もう一度」を限りなく選べないように) */
export const VEIN_ENROLL_TOTAL_TRIES_MAX = 30
/**
 * 外れる枚とする差: 照合の撮影との粗い比較の中央値が、他の 5 枚の中央値の中央値よりこれ以上大きい枚 (Refs ippoan/alc-app-s3#390)。
 * 実例: 照合 10 回で 1 枚だけ中央値 約 72、他は 33〜50
 */
export const VEIN_ENROLL_OUTLIER_MARGIN = 20
/** 1 枚の特徴量の大きさ (0xbdbd 構造体) */
const CHARA_BYTES = 0x448

/** 撮った 1 枚 (`VEIN ENROLL <id> 1` が返した 1 本入りの記録)。`id` は撮った順の番号 (1 始まり) */
export interface VeinEnrollShot {
  id: number
  record: Uint8Array
}

/** 他の人の承認済みの記録。`slot` はその人のモジュールの枠 (対応表に無ければ null) */
export interface VeinEnrollOther {
  slot: number | null
  /** ログに書く相手の印 (乗務員 id の先頭 8 文字。氏名は持たない) */
  emp?: string
  /** 完全な乗務員 id (登録の結果のメールで、サーバーが氏名を引くために送る。ログには書かない) */
  employeeId?: string
  record: Uint8Array
}

/** `chara_verify` の結果。読めない撮影・取り込めない登録データは null */
export type VeinEnrollVerify = (enroll: Uint8Array, shot: Uint8Array) => { matched: boolean; scores: [number, number, number] } | null

/**
 * 厳しい線 (サーバーの `auth_shots.rs` の `passes` と同じ): 照合が通り (verified)、s2 ≥ {@link VEIN_ENROLL_STRICT_S2_MIN}、
 * 粗い比較 ≤ {@link VEIN_ENROLL_STRICT_COARSE_MAX}。粗い比較は s2 が届いたときだけ出す (`coarse` は遅く呼ぶ)
 */
export function passesStrictLine(r: ReturnType<VeinEnrollVerify>, coarse: () => number | null): boolean {
  if (r === null || !r.matched || r.scores[2] < VEIN_ENROLL_STRICT_S2_MIN) return false
  const c = coarse()
  return c !== null && c <= VEIN_ENROLL_STRICT_COARSE_MAX
}

/** 中央値 (空なら null。偶数個は真ん中 2 つの平均) */
export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}

/**
 * 記録全体の照合の判定 (Refs ippoan/alc-app-s3#390): 照合の撮影 `total` 回のうち厳しい線 ({@link passesStrictLine}) で
 * 合格した回数 `passes` と、一番悪い回の粗い比較 `worst` (大きいほど悪い。測れない回があれば null = 最悪)
 */
export interface VeinEnrollRecordJudge {
  passes: number
  worst: number | null
  total: number
}

/**
 * 組んだ記録 (6 本) を登録データ、照合の撮影を撮影として 1 本ずつかけ、記録全体の判定を出す。向きはサーバーの照合と同じ
 */
export function judgeVeinEnrollRecord(record: Uint8Array, checks: readonly VeinEnrollShot[], verify: VeinEnrollVerify = veinEnrollVerify, coarse: VeinEnrollCoarse = veinEnrollCoarse): VeinEnrollRecordJudge {
  let passes = 0
  let worst: number | null = null
  let unmeasured = false
  for (const check of checks) {
    const c = coarse(record, check.record)
    if (passesStrictLine(verify(record, check.record), () => c)) passes++
    if (c === null) unmeasured = true
    else worst = worst === null ? c : Math.max(worst, c)
  }
  return { passes, worst: unmeasured ? null : worst, total: checks.length }
}

/** `a` が `b` より良いか: 合格の回数が多い方、同数なら一番悪い回の粗い比較が小さい方 (測れない回のある方は悪い) */
export function betterVeinEnrollJudge(a: VeinEnrollRecordJudge, b: VeinEnrollRecordJudge): boolean {
  if (a.passes !== b.passes) return a.passes > b.passes
  return a.worst !== null && (b.worst === null || a.worst < b.worst)
}

/** 新しい記録を採ってよいか: 照合の撮影が全部合格、または今の記録 `old` より良い */
export function veinEnrollJudgeEnough(next: VeinEnrollRecordJudge, old: VeinEnrollRecordJudge): boolean {
  return next.passes === next.total || betterVeinEnrollJudge(next, old)
}

/** ログの形 (`<合格>/<回数>:<最悪>`。測れなければ `-`) */
export function veinEnrollJudgeLog(j: VeinEnrollRecordJudge): string {
  return `${j.passes}/${j.total}:${j.worst ?? '-'}`
}

/** 画面の 1 行 (`照合: 今の記録 <合格>/<回数> (最悪 <粗い比較>) → 新しい記録 …`) */
export function veinEnrollCompareText(cmp: { old: VeinEnrollRecordJudge; next: VeinEnrollRecordJudge }): string {
  const text = (j: VeinEnrollRecordJudge) => `${j.passes}/${j.total} (最悪 ${j.worst ?? '-'})`
  return `照合: 今の記録 ${text(cmp.old)} → 新しい記録 ${text(cmp.next)}`
}

/** 外れる枚 (照合の中央値が、他の枚の中央値の中央値より {@link VEIN_ENROLL_OUTLIER_MARGIN} 以上大きい枚) と、その差 */
export interface VeinEnrollOutlier {
  id: number
  /** その枚の照合の中央値 */
  median: number
  /** 他の枚の中央値の中央値との差 */
  excess: number
}

/**
 * 各枚の照合の中央値 (`id` → 中央値。測れない枚は null) から、外れる枚を差の大きい順に出す。
 * 測れない枚は外れる枚にせず、他の枚の比べる相手にも入れない
 */
export function veinEnrollOutliers(medians: ReadonlyMap<number, number | null>): VeinEnrollOutlier[] {
  const out: VeinEnrollOutlier[] = []
  for (const [id, med] of medians) {
    if (med === null) continue
    const rest = median([...medians].flatMap(([other, m]) => other !== id && m !== null ? [m] : []))
    if (rest !== null && med - rest >= VEIN_ENROLL_OUTLIER_MARGIN) out.push({ id, median: med, excess: med - rest })
  }
  return out.sort((a, b) => b.excess - a.excess)
}

/** 差し替えの候補を使わなかった理由 (`other` = 他の人に厳しい線で当たる / `loose` = 残す枚のどれとも登録用の線で合わない / `out` = 入れても外れる枚になる) */
export type VeinEnrollSwapReject = 'other' | 'loose' | 'out'

/** 差し替えの判定 (`chosen` = 入れる撮影と、入れた後のその中央値。無ければ null)。`rejected` は使わなかった候補 (ログ用) */
export interface VeinEnrollSwap {
  chosen: { shot: VeinEnrollShot; median: number } | null
  rejected: { id: number; reason: VeinEnrollSwapReject; median: number | null }[]
}

/** 撮影と登録データの粗い比較の点数 (小さいほど近い)。出せなければ null */
export type VeinEnrollCoarse = (enroll: Uint8Array, shot: Uint8Array) => number | null

/** 本物の wasm での粗い比較 (サーバーの `coarse_of` と同じ計算) */
export const veinEnrollCoarse: VeinEnrollCoarse = (enroll, shot) => coarse_score(enroll, shot) ?? null

/** 本物の wasm での 1:1。{@link loadVeinWasm} の後に呼ぶ */
export const veinEnrollVerify: VeinEnrollVerify = (enroll, shot) => {
  const r = chara_verify_shot(enroll, shot)
  if (!r) return null
  const out = { matched: r.matched, scores: [r.score0, r.score1, r.score2] as [number, number, number] }
  r.free()
  return out
}

/** 1 枚の判定。`self` は本人の他の枚との比較 (`pending` = まだ決められない)、`other` は線を越えた他の人の枠 (`'?'` = 枠不明、null = 越えない) */
export interface VeinEnrollVerdict {
  id: number
  self: 'ok' | 'ng' | 'pending'
  other: number | '?' | null
}

/** 抜いた枚と理由 (`self` = 本人の他の枚と合わない、`other` = 他の人に似ている) */
export interface VeinEnrollRemoved {
  id: number
  reason: 'self' | 'other'
  /** reason が `other` のとき、相手の枠 (`'?'` = 枠不明) */
  slot?: number | '?'
  /** reason が `other` のとき、相手の印 (乗務員 id の先頭 8 文字。無ければ `?`) と、そのときの点数 (s0, s1, s2) */
  emp?: string
  /** reason が `other` のとき、相手の完全な乗務員 id (登録の結果のメール用。ログには書かない) */
  employeeId?: string
  scores?: [number, number, number]
  /** reason が `other` のとき、粗い比較の点数 */
  coarse?: number
}

/** 他の人との点数 (ログ用。`coarse` は出せなければ null) */
export interface VeinEnrollOtherScore {
  slot: number | '?'
  emp: string
  /** 相手の完全な乗務員 id (ログには書かない) */
  employeeId?: string
  scores: [number, number, number]
  coarse: number | null
}

/** 撮影 1 枚の他の人との比較の結果: 厳しい線を越えた最初の人と、規則 A は越えたが厳しい線に届かなかった人 (参考。抜かない) */
interface OtherResult {
  hit: (VeinEnrollOtherScore & { coarse: number }) | null
  near: VeinEnrollOtherScore[]
}

export class VeinEnrollScorer {
  /** `${登録データの枚}:${撮影の枚}` → 線を越えるか */
  private readonly pairs = new Map<string, boolean>()
  /** 撮影の枚 → 他の人との比較の結果 */
  private readonly otherHits = new Map<number, OtherResult>()
  /** `${記録の枚}:${照合の撮影}` → 粗い比較の点数 */
  private readonly coarsePairs = new Map<string, number | null>()

  constructor(
    private readonly others: readonly VeinEnrollOther[],
    private readonly line: VeinEnrollLine,
    private readonly verify: VeinEnrollVerify = veinEnrollVerify,
    private readonly coarse: VeinEnrollCoarse = veinEnrollCoarse,
  ) {}

  /** 線を越えたときの点数 (越えなければ null) */
  private passScores(enroll: Uint8Array, shot: Uint8Array): [number, number, number] | null {
    const r = this.verify(enroll, shot)
    return r !== null && r.matched && passesVeinEnrollLine(r.scores, this.line) ? r.scores : null
  }

  private passes(enroll: Uint8Array, shot: Uint8Array): boolean {
    return this.passScores(enroll, shot) !== null
  }

  /** 撮影 `shot` を登録データとしての `from` にかけて線を越えるか (結果は覚える) */
  private pairPasses(from: VeinEnrollShot, shot: VeinEnrollShot): boolean {
    const key = `${from.id}:${shot.id}`
    let pass = this.pairs.get(key)
    if (pass === undefined) {
      pass = this.passes(from.record, shot.record)
      this.pairs.set(key, pass)
    }
    return pass
  }

  /**
   * 他の人との比較 (結果は覚える)。全員にかけ、厳しい線 ({@link passesStrictLine}) を越えた最初の人を `hit`、
   * 規則 (本人の線) は越えたが厳しい線に届かなかった人を `near` に入れる
   */
  private otherResult(shot: VeinEnrollShot): OtherResult {
    let result = this.otherHits.get(shot.id)
    if (result === undefined) {
      result = { hit: null, near: [] }
      for (const o of this.others) {
        const r = this.verify(o.record, shot.record)
        if (r === null || !r.matched) continue
        // 粗い比較は、線を越えた人にだけ出す (全員ぶん計算しない)
        let coarse: number | null | undefined
        const coarseOf = () => coarse === undefined ? (coarse = this.coarse(o.record, shot.record)) : coarse
        const strictOk = passesStrictLine(r, coarseOf)
        const ruleOk = passesVeinEnrollLine(r.scores, this.line)
        if (!ruleOk && !strictOk) continue
        const score: VeinEnrollOtherScore = { slot: o.slot ?? '?', emp: o.emp ?? '?', employeeId: o.employeeId, scores: r.scores, coarse: coarseOf() }
        if (strictOk) {
          // 抜く理由に出すのは最初の 1 人 (厳しい線を越えたので粗い比較は必ずある)
          if (!result.hit) result.hit = { ...score, coarse: score.coarse! }
        }
        else result.near.push(score)
      }
      this.otherHits.set(shot.id, result)
    }
    return result
  }

  /** 撮影が他の人に厳しい線で当たるなら、抜いた枚の形 (理由 `other`) で返す。当たらなければ null */
  othersHit(shot: VeinEnrollShot): VeinEnrollRemoved | null {
    const hit = this.otherResult(shot).hit
    return hit === null ? null : { id: shot.id, reason: 'other', slot: hit.slot, emp: hit.emp, employeeId: hit.employeeId, scores: hit.scores, coarse: hit.coarse }
  }

  /**
   * 記録の各枚の、照合の撮影との粗い比較の中央値 (`id` → 中央値。照合の撮影が無い・測れなければ null)。
   * 向きはサーバーの `shot_entries` と同じ: 記録の枚 (1 本入り) を登録データ、照合の撮影を撮影にする
   */
  checkMedians(kept: readonly VeinEnrollShot[], checks: readonly VeinEnrollShot[]): Map<number, number | null> {
    return new Map(kept.map(entry => [entry.id, median(checks.flatMap((check) => {
      const key = `${entry.id}:${check.id}`
      let c = this.coarsePairs.get(key)
      if (c === undefined) {
        c = this.coarse(entry.record, check.record)
        this.coarsePairs.set(key, c)
      }
      return c === null ? [] : [c]
    }))]))
  }

  /**
   * 外れる枚 `worstId` を、照合の撮影 `checks` のどれかで差し替えられるか。候補は、他の人に厳しい線で当たらず、
   * 残す枚のどれかと登録用の線で合い、入れた後 (候補以外の照合の撮影で測り直して) 外れる枚にならないもの。
   * 合う候補が複数なら、入れた後の中央値が小さいもの
   */
  swapCandidate(kept: readonly VeinEnrollShot[], worstId: number, checks: readonly VeinEnrollShot[]): VeinEnrollSwap {
    const rest = kept.filter(s => s.id !== worstId)
    const result: VeinEnrollSwap = { chosen: null, rejected: [] }
    for (const cand of checks) {
      const reject = this.swapReject(rest, cand)
      if (reject !== null) {
        result.rejected.push({ id: cand.id, reason: reject, median: null })
        continue
      }
      const medians = this.checkMedians([...rest, cand], checks.filter(c => c.id !== cand.id))
      const med = medians.get(cand.id)!
      if (med === null || veinEnrollOutliers(medians).some(o => o.id === cand.id)) {
        result.rejected.push({ id: cand.id, reason: 'out', median: med })
        continue
      }
      if (result.chosen === null || med < result.chosen.median) result.chosen = { shot: cand, median: med }
    }
    return result
  }

  /** 組んだ記録の、照合の撮影 `checks` での記録全体の判定 ({@link judgeVeinEnrollRecord}) */
  judgeRecord(record: Uint8Array, checks: readonly VeinEnrollShot[]): VeinEnrollRecordJudge {
    return judgeVeinEnrollRecord(record, checks, this.verify, this.coarse)
  }

  /**
   * 撮影 `cand` を記録 (残す枚 `rest` に足す) に入れてよいか。他の人に厳しい線で当たるなら `other`、残す枚のどれとも
   * 登録用の線で合わなければ `loose`、入れてよければ null
   */
  swapReject(rest: readonly VeinEnrollShot[], cand: VeinEnrollShot): 'other' | 'loose' | null {
    if (this.othersHit(cand)) return 'other'
    return rest.some(p => this.pairPasses(p, cand)) ? null : 'loose'
  }

  /** 撮影 `shotId` が規則は越えたが厳しい線に届かなかった他の人 (参考のログ用。抜かない) */
  nearOthers(shotId: number): readonly VeinEnrollOtherScore[] {
    return this.otherHits.get(shotId)?.near ?? []
  }

  /**
   * `kept` の各枚の判定。`decisive` が偽の間 (撮り始め) は、本人の他の枚と合う枚だけ `ok`、合う相手がまだ無い枚は `pending`
   * (`ng` にしない)。真なら、合う相手が無い枚は `ng` (比べる相手が他に居なければ `pending`)
   */
  judge(kept: readonly VeinEnrollShot[], decisive: boolean): VeinEnrollVerdict[] {
    return kept.map((shot) => {
      const partners = kept.filter(p => p.id !== shot.id)
      const self = partners.some(p => this.pairPasses(p, shot)) ? 'ok' : decisive && partners.length > 0 ? 'ng' : 'pending'
      return { id: shot.id, self, other: this.otherResult(shot).hit?.slot ?? null }
    })
  }

  /**
   * 悪い枚を抜く。他の人に線を越える枚を全部抜き、続けて、本人の他の枚のどれとも線を越えない枚を全部抜く。
   * 抜くと他の枚の相手が減るので、悪い枚が無くなるまで繰り返す。`decisive` が偽なら他の人に合う枚だけ抜く
   */
  prune(shots: readonly VeinEnrollShot[], decisive: boolean): { kept: VeinEnrollShot[]; removed: VeinEnrollRemoved[] } {
    const removed: VeinEnrollRemoved[] = []
    let kept = shots.filter((shot) => {
      const hit = this.othersHit(shot)
      if (hit === null) return true
      removed.push(hit)
      return false
    })
    while (decisive) {
      const bad = new Set(this.judge(kept, true).filter(v => v.self === 'ng').map(v => v.id))
      if (bad.size === 0) break
      for (const id of bad) removed.push({ id, reason: 'self' })
      kept = kept.filter(shot => !bad.has(shot.id))
    }
    return { kept, removed }
  }
}

/** 組み直しで採った組 (`replaced` を `shot` で置き換えた記録と、そのとき測った今の記録 `old`・組み直した記録 `next`) */
export interface VeinEnrollRebuild {
  kept: VeinEnrollShot[]
  record: Uint8Array
  shot: VeinEnrollShot
  replaced: number
  old: VeinEnrollRecordJudge
  next: VeinEnrollRecordJudge
}

/**
 * 記録の 1 枚を候補 `candidates` (照合の撮影と外した撮影) の 1 枚と入れ替えて組み直し、今の記録 `baseline` に対して
 * 足りる ({@link veinEnrollJudgeEnough}) 組を探す (Refs ippoan/alc-app-s3#390)。候補は外れる枚の差し替えと同じ条件
 * ({@link VeinEnrollScorer.swapReject}: 他の人に当たらない・残す枚と登録用の線で合う)。測るのは候補を除いた照合の撮影 `checks`
 * (今の記録も同じ撮影で測る)。足りる組が複数なら一番良いもの、無ければ null
 */
export async function rebuildVeinEnrollRecord(scorer: VeinEnrollScorer, kept: readonly VeinEnrollShot[], candidates: readonly VeinEnrollShot[], checks: readonly VeinEnrollShot[], baseline: Uint8Array): Promise<VeinEnrollRebuild | null> {
  let best: VeinEnrollRebuild | null = null
  for (const shot of candidates) {
    const measure = checks.filter(c => c.id !== shot.id)
    if (measure.length === 0) continue
    const old = scorer.judgeRecord(baseline, measure)
    for (const out of kept) {
      if (scorer.swapReject(kept.filter(s => s !== out), shot) !== null) continue
      const next = kept.map(s => s === out ? shot : s)
      const record = await composeVeinEnrollRecord(next)
      const judged = scorer.judgeRecord(record, measure)
      if (veinEnrollJudgeEnough(judged, old) && (best === null || betterVeinEnrollJudge(judged, best.next))) {
        best = { kept: next, record, shot, replaced: out.id, old, next: judged }
      }
    }
  }
  return best
}

/** 登録し直しが要る記録とする、合わない本の数 (`vein-trim-view.ts` の `REENROLL_MIN` と同じ) */
const SKIP_MISMATCH_MIN = 3

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

/** 記録 1 つの合わない本の数 (本ごとに、同じ記録の他の本 1 本だけの記録にかけて、端末の規則 (verified) で合う相手が無い本) */
function mismatchedBooks(record: Uint8Array, verify: VeinEnrollVerify): number {
  const all = template_charas(record)
  if (!all) return 0
  const charas = Array.from({ length: Math.floor(all.length / CHARA_BYTES) }, (_, i) => all.subarray(i * CHARA_BYTES, (i + 1) * CHARA_BYTES))
  const singles = charas.map(c => base64ToBytes(create_template_b64([toHex(c)], 0)))
  return charas.filter((c, i) => !singles.some((single, j) => j !== i && verify(single, c)?.matched === true)).length
}

/**
 * 比べる相手から、登録し直しが要る人 (記録の中で合わない本が 3 本以上。管理画面の `needsReenroll` と同じ) を外す。
 * そういう記録は誰の指にも合ってしまい、本人の良い撮影が「他の人と似ている」と抜かれ続ける。登録の開始時に 1 回だけ呼ぶ
 */
export function screenVeinEnrollOthers(others: readonly VeinEnrollOther[], verify: VeinEnrollVerify = veinEnrollVerify): { kept: VeinEnrollOther[]; skipped: number } {
  const kept = others.filter(o => mismatchedBooks(o.record, verify) < SKIP_MISMATCH_MIN)
  return { kept, skipped: others.length - kept.length }
}

/** 記録の枚の先頭 1 枚の特徴量 (16 進)。読めなければ null */
function firstCharaHex(record: Uint8Array): string | null {
  const charas = template_charas(record)
  if (!charas || charas.length < CHARA_BYTES) return null
  return toHex(charas.subarray(0, CHARA_BYTES))
}

/**
 * 残した枚 (1 本入りの記録) から、1 つの記録 (モジュールとサーバーが受ける形、mode 1) を組み直す。
 * 読めない枚があれば投げる (呼び手は登録を失敗にする)
 */
export async function composeVeinEnrollRecord(shots: readonly VeinEnrollShot[]): Promise<Uint8Array> {
  await loadVeinWasm()
  const charas = shots.map((s) => {
    const hex = firstCharaHex(s.record)
    if (hex === null) throw new Error('撮った指の記録を読めませんでした')
    return hex
  })
  return base64ToBytes(create_template_b64(charas, 0))
}
