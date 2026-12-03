/**
 * 生体認証符号・体温・血圧の取扱いへの同意 (点呼の告示が求める、対象者からの事前の同意)。
 *
 * 指静脈の登録のたびに同意の画面 (`BiometricConsent`) を出し、同意した版をサーバーへの登録の要求に載せる。
 * サーバー (vein-worker) は登録ごとに `biometric_consents` へ 1 行残し、版の無い登録は断る。
 *
 * **文面を変えたら版を上げる** (どの文面に同意したかを後から示すため。版は 32 文字まで)。
 */

/** 同意の文面の版 (下の文面と対) */
export const BIOMETRIC_CONSENT_VERSION = '2026-12-03'

/** 同意の画面の題 */
export const BIOMETRIC_CONSENT_TITLE = '個人情報の取扱いについての同意'

/** 取得・記録する情報 */
export const BIOMETRIC_CONSENT_ITEMS: readonly string[] = [
  '指静脈・顔の情報 (本人確認に使います)',
  '体温・血圧の測定結果',
]

/** 使う目的と、同意しない場合 */
export const BIOMETRIC_CONSENT_PURPOSE = 'これらの情報は、点呼で本人を確かめ、健康状態を確認し、点呼の記録を残すために使います。'
export const BIOMETRIC_CONSENT_DECLINE_NOTE = '同意しない場合は登録しません。管理者に申し出てください。'
