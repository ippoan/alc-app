import type { MedicalDiffs } from '~/types'

/** 通常の値 (基準値) との差の 1 行 (画面の表示用) */
export interface MedicalDiffRow {
  label: string
  text: string
}

/** 符号付きの数 (0 は符号なし) */
function signed(n: number, digits: number): string {
  const v = n.toFixed(digits)
  return n > 0 ? `+${v}` : v
}

/**
 * 安全判定の `medical_diffs` を、体温・最高血圧・最低血圧の順の表示行にする (業務前 二十三 ヌ)。
 * 測っていない・基準値が無い項目 (null) は出さない。判定が無ければ空
 */
export function medicalDiffRows(diffs: MedicalDiffs | null | undefined): MedicalDiffRow[] {
  if (!diffs) return []
  const rows: MedicalDiffRow[] = []
  if (diffs.temperature_diff != null) rows.push({ label: '体温の差', text: `${signed(diffs.temperature_diff, 1)} ℃` })
  if (diffs.systolic_diff != null) rows.push({ label: '最高血圧の差', text: `${signed(diffs.systolic_diff, 0)} mmHg` })
  if (diffs.diastolic_diff != null) rows.push({ label: '最低血圧の差', text: `${signed(diffs.diastolic_diff, 0)} mmHg` })
  return rows
}

/**
 * 測った値と基準値 (平時の値) の差の文字列 (例 `+12`・`-0.3`)。差は {@link tenths} で整数にした値同士で引く。0 も `+0` / `+0.0` と符号を付ける。
 * 値か基準値が null なら空
 */
export function diffText(value: number | null | undefined, base: number | null | undefined, digits: number): string {
  if (value == null || base == null) return ''
  const diff = (tenths(value) - tenths(base)) / 10
  return `${diff >= 0 ? '+' : ''}${diff.toFixed(digits)}`
}

/**
 * 値を 0.1 単位の整数にする (36.8 → 368・120 → 1200)。差は丸めた値同士で引く — 浮動小数の誤差
 * (36.8 − 37.0 = −0.20000000000000284) で端ちょうどが外れにならないように。サーバーの判定と同じ規則 (Refs ippoan/alc-app#983)
 */
export function tenths(x: number): number {
  return Math.round(x * 10)
}

/**
 * 測った値と基準値の差が許容幅を超えたか (ちょうどは超えない)。値・基準値・許容幅を {@link tenths} で整数にしてから比べる。
 * 値・基準値・許容幅のどれかが null なら false
 */
export function isOverTolerance(value: number | null | undefined, base: number | null | undefined, tol: number | null | undefined): boolean {
  if (value == null || base == null || tol == null) return false
  return Math.abs(tenths(value) - tenths(base)) > tenths(tol)
}
