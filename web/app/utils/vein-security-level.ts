import { isClient } from '~/utils/env'

/**
 * 指静脈モジュールの照合の厳しさ (安全レベル) の端末設定 (Refs ippoan/alc-app-s3#352)。端末ごとに
 * localStorage へ持つ (デバイス設定で切り替える)。
 *
 * - `'enroll2'` (既定) … 登録のときだけ 2 (最も厳しい) にし、終わったら 1 (工場の既定) に戻す。認証は 1。
 *   登録の重複検査 (`RC=0A`) もこの値に従い、1 だと似た別の人の記録で登録が止まった (Refs ippoan/alc-app#745)。
 *   登録の記録のそろい方を上げる狙いもある (効き目は認証ログで測る)
 * - `'keep'` … モジュールの値を変えない (読んでログに残すだけ)
 * - `0`〜`2` … つながったときにモジュールがその値でなければ書く (`VEIN SECURITY <n>`、ファームは
 *   ippoan/alc-app-s3 の `VEIN SECURITY`)。0 が最も緩く、2 が最も厳しい。工場の既定は 1
 *
 * モジュールは照合ごとに `th[s0, s1, s2]` (レベル 0〜2 の閾値) を出し、合否は今のレベルの値で決まる。
 * 1 だと点数 80 が閾値 85 で落ちた回があった。
 */
export type VeinSecurityLevel = 0 | 1 | 2
export type VeinSecuritySetting = 'keep' | 'enroll2' | VeinSecurityLevel

/** 既定の設定 (未設定・読めない値・localStorage が使えない環境) */
export const DEFAULT_VEIN_SECURITY_SETTING: VeinSecuritySetting = 'enroll2'

const STORAGE_KEY = 'alc-vein-security-level'

/** 文字列 (select の値・保存した値) を設定に。読めなければ既定 ({@link DEFAULT_VEIN_SECURITY_SETTING}) */
export function parseVeinSecuritySetting(v: string | null | undefined): VeinSecuritySetting {
  if (v === '0' || v === '1' || v === '2') return Number(v) as VeinSecurityLevel
  if (v === 'keep' || v === 'enroll2') return v
  return DEFAULT_VEIN_SECURITY_SETTING
}

/** 保存された値。未設定・壊れた値・localStorage が使えない環境は既定 */
export function readVeinSecuritySetting(): VeinSecuritySetting {
  if (!isClient) return DEFAULT_VEIN_SECURITY_SETTING
  try {
    return parseVeinSecuritySetting(localStorage.getItem(STORAGE_KEY))
  }
  catch {
    return DEFAULT_VEIN_SECURITY_SETTING
  }
}

/** 認証のとき (つながっている間ふだん) のモジュールの値。`'keep'` は変えない (null) */
export function veinAuthLevel(v: VeinSecuritySetting): VeinSecurityLevel | null {
  if (v === 'keep') return null
  return v === 'enroll2' ? 1 : v
}

/** 登録の間だけ書くモジュールの値。ふだんと同じ (書き換えない) なら null */
export function veinEnrollLevel(v: VeinSecuritySetting): VeinSecurityLevel | null {
  return v === 'enroll2' ? 2 : null
}

/** 保存する。保存できない環境でも例外にしない */
export function writeVeinSecuritySetting(v: VeinSecuritySetting): void {
  if (!isClient) return
  try {
    localStorage.setItem(STORAGE_KEY, String(v))
  }
  catch {
    // 保存できなくても続ける
  }
}
