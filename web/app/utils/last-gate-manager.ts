/**
 * この PC で前に運行管理者の画面へ入った人の控え (Refs ippoan/alc-app#1114)。次に「○○さんとして顔認証で入る」を出すため。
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

/** 控えを消す (権限を失った・「この人の控えを消す」・端末登録リセット) */
export function clearLastGateManager(): void {
  try {
    localStorage.removeItem(LAST_GATE_MANAGER_STORAGE_KEY)
  }
  catch {
    // 消せない環境では保存もできていない
  }
}
