/**
 * インストールした PWA のウィンドウを、アプリ自身が最小化・元に戻す (Chrome の Additional Windowing Controls)。
 *
 * `window.minimize()` / `window.restore()` は「ウィンドウの管理」(window-management) の許可が要る。許可は
 * `window.getScreenDetails()` で求める (初回だけ確認が出る)。2026-12 時点で Windows の Chrome には
 * まだ来ていない見込み (ChromeOS が先) — 無い端末では何もせず false を返し、呼ぶ側が「できない」として扱う。
 * Windows に来れば、コードを変えずに動き出す。
 */

interface WindowControls {
  minimize?: () => Promise<void> | void
  restore?: () => Promise<void> | void
  getScreenDetails?: () => Promise<unknown>
  focus: () => void
}

/** このウィンドウで最小化・元に戻すが使えるか (API があるか。許可は別) */
export function hasWindowControls(w: WindowControls = window as unknown as WindowControls): boolean {
  return typeof w.minimize === 'function' && typeof w.restore === 'function'
}

/** 最小化する。許可を求めてから最小化し、できたら true (API が無い・断られた・失敗したら false) */
export async function minimizeWindow(w: WindowControls = window as unknown as WindowControls): Promise<boolean> {
  if (!hasWindowControls(w)) return false
  try {
    await w.getScreenDetails?.()
  }
  catch { /* 断られた。下の minimize も失敗する */ }
  try {
    await w.minimize!()
    return true
  }
  catch {
    return false
  }
}

/** 元に戻して前に出す。できたら true */
export async function restoreWindow(w: WindowControls = window as unknown as WindowControls): Promise<boolean> {
  if (!hasWindowControls(w)) return false
  try {
    await w.restore!()
    w.focus()
    return true
  }
  catch {
    return false
  }
}
