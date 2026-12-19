import { checkFaceApproval } from '~/utils/face-approval'

/**
 * この PC で最後に確かめた運行管理者の控え (Refs ippoan/alc-app#1114)。次に「○○さんとして顔認証で入る」を出すため。
 * 運行管理者の入口で入った人のほか、点呼受付の登録 (社員番号だけは除く) と遠隔点呼の通話前の確認で確かめた人も控える。
 *
 * 控えるのは**社員の id だけ** (氏名・社員番号は保存しない)。控えは「誰の顔と照合するか」を決めるだけで、通す根拠にはしない。
 * IT点呼 の「この席の運行管理者」(`useItTenkoManager`) とは意味が違うので key も別にする。
 */
export const LAST_GATE_MANAGER_STORAGE_KEY = 'alc_last_gate_manager_id'

export function readLastGateManager(): string | null {
  try {
    return localStorage.getItem(LAST_GATE_MANAGER_STORAGE_KEY) || null
  }
  catch {
    // private mode 等で localStorage が使えない環境では控え無し扱い
    return null
  }
}

export function writeLastGateManager(id: string): void {
  try {
    localStorage.setItem(LAST_GATE_MANAGER_STORAGE_KEY, id)
  }
  catch {
    // 保存できなければ、次も今までの入り方をするだけ
  }
}

/**
 * 入口の外 (点呼受付の登録・遠隔点呼の通話前の確認) で確かめた運行管理者を控える。権限は呼び手が見ておく。
 * 顔が登録・承認済みの人だけ — 顔の無い人に変えると、入口で誰も顔認証できなくなる
 */
export function rememberVerifiedManager(emp: { id: string, name: string, face_approval_status?: string }): void {
  if (checkFaceApproval(emp).kind === 'require_face') writeLastGateManager(emp.id)
}

/** 控えを消す (権限を失った・「この人の控えを消す」・端末登録リセット) */
export function clearLastGateManager(): void {
  try {
    localStorage.removeItem(LAST_GATE_MANAGER_STORAGE_KEY)
  }
  catch {
    // 消せない環境では保存もできていない
  }
}
