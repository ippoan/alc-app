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
import { chara_verify_shot, create_template_b64, template_charas } from '~/vendor/vein-match/vein_match_wasm'
import { loadVeinWasm } from '~/utils/vein-match'
import { base64ToBytes } from '~/utils/vein-module'
import { passesVeinEnrollLine, type VeinEnrollLine } from '~/utils/vein-enroll-line'

/** 残す枚数 (モジュールの 1 人あたりの枠) */
export const VEIN_ENROLL_KEEP = 6
/** 撮る枚数の上限 (抜いた分も数える) */
export const VEIN_ENROLL_MAX_SHOTS = 10
/** 本人どうしの比較で枚を抜き始める枚数 (これだけ撮ってから) */
export const VEIN_ENROLL_FIRST_BATCH = 4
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
  record: Uint8Array
}

/** `chara_verify` の結果。読めない撮影・取り込めない登録データは null */
export type VeinEnrollVerify = (enroll: Uint8Array, shot: Uint8Array) => { matched: boolean; scores: [number, number, number] } | null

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
  scores?: [number, number, number]
}

export class VeinEnrollScorer {
  /** `${登録データの枚}:${撮影の枚}` → 線を越えるか */
  private readonly pairs = new Map<string, boolean>()
  /** 撮影の枚 → 線を越えた他の人の枠 (越えなければ null) */
  private readonly otherHits = new Map<number, { slot: number | '?'; emp: string; scores: [number, number, number] } | null>()

  constructor(
    private readonly others: readonly VeinEnrollOther[],
    private readonly line: VeinEnrollLine,
    private readonly verify: VeinEnrollVerify = veinEnrollVerify,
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

  /** 線を越えた他の人 (最初の 1 人) の枠。越えなければ null (結果は覚える) */
  private otherHit(shot: VeinEnrollShot): { slot: number | '?'; emp: string; scores: [number, number, number] } | null {
    let hit = this.otherHits.get(shot.id)
    if (hit === undefined) {
      hit = null
      for (const o of this.others) {
        const scores = this.passScores(o.record, shot.record)
        if (scores) {
          hit = { slot: o.slot ?? '?', emp: o.emp ?? '?', scores }
          break
        }
      }
      this.otherHits.set(shot.id, hit)
    }
    return hit
  }

  /**
   * `kept` の各枚の判定。`decisive` が偽の間 (撮り始め) は、本人の他の枚と合う枚だけ `ok`、合う相手がまだ無い枚は `pending`
   * (`ng` にしない)。真なら、合う相手が無い枚は `ng` (比べる相手が他に居なければ `pending`)
   */
  judge(kept: readonly VeinEnrollShot[], decisive: boolean): VeinEnrollVerdict[] {
    return kept.map((shot) => {
      const partners = kept.filter(p => p.id !== shot.id)
      const self = partners.some(p => this.pairPasses(p, shot)) ? 'ok' : decisive && partners.length > 0 ? 'ng' : 'pending'
      return { id: shot.id, self, other: this.otherHit(shot)?.slot ?? null }
    })
  }

  /**
   * 悪い枚を抜く。他の人に線を越える枚を全部抜き、続けて、本人の他の枚のどれとも線を越えない枚を全部抜く。
   * 抜くと他の枚の相手が減るので、悪い枚が無くなるまで繰り返す。`decisive` が偽なら他の人に合う枚だけ抜く
   */
  prune(shots: readonly VeinEnrollShot[], decisive: boolean): { kept: VeinEnrollShot[]; removed: VeinEnrollRemoved[] } {
    const removed: VeinEnrollRemoved[] = []
    let kept = shots.filter((shot) => {
      const hit = this.otherHit(shot)
      if (hit === null) return true
      removed.push({ id: shot.id, reason: 'other', slot: hit.slot, emp: hit.emp, scores: hit.scores })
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
