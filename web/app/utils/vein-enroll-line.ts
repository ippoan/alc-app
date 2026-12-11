import { isClient } from '~/utils/env'

/**
 * 指静脈の登録で、撮った 1 枚を「良い」とする線 (`chara_verify` の点数 s0, s1, s2。Refs ippoan/alc-app#745)。
 *
 * - `'A'` (既定) … s0, s1 が 55 以上、かつ s2 が 75 以上。粗い比較の条件は付けない
 * - `'C'` … s2 が 69 以上、s0, s1 が 49 以上、かつ `s0 + s1 + 2 * s2 - 150` が 110 以上 (A より緩い)
 *
 * 端末ごとに localStorage へ持つ (デバイス設定で切り替える)。登録の画面が読む。
 */
export type VeinEnrollLine = 'A' | 'C'

const STORAGE_KEY = 'alc-vein-enroll-line'

/** 保存された線。未設定・壊れた値・localStorage が使えない環境は既定の `'A'` */
export function readVeinEnrollLine(): VeinEnrollLine {
  if (!isClient) return 'A'
  try {
    return localStorage.getItem(STORAGE_KEY) === 'C' ? 'C' : 'A'
  }
  catch {
    return 'A'
  }
}

/** 保存する。保存できない環境でも例外にしない */
export function writeVeinEnrollLine(line: VeinEnrollLine): void {
  if (!isClient) return
  try {
    if (line === 'C') localStorage.setItem(STORAGE_KEY, 'C')
    else localStorage.removeItem(STORAGE_KEY)
  }
  catch {
    // 保存できなくても続ける
  }
}

/** 点数 (s0, s1, s2) が線を越えるか */
export function passesVeinEnrollLine(scores: readonly [number, number, number], line: VeinEnrollLine): boolean {
  const [s0, s1, s2] = scores
  if (line === 'A') return s0 >= 55 && s1 >= 55 && s2 >= 75
  return s2 >= 69 && s0 >= 49 && s1 >= 49 && s0 + s1 + 2 * s2 - 150 >= 110
}
