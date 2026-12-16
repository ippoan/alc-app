/** Windows 7 / 8.1 の最後の Chrome の major 版。これ以下は古い席として扱う (`isWindows7`・管理画面の「端末のファーム」) */
export const LEGACY_CHROME_MAX = 109

/**
 * Windows 7 / 8.1 のブラウザか。これらの最後の Chrome は 109 なので、「Windows の Chrome で 109 以下」で見分ける。
 * Chrome 107 から UA の OS の版は Windows の版によらず `Windows NT 10.0` に揃えられる (User-Agent Reduction) ため、
 * `Windows NT 6.1` では見分けられない (2026-12-10 実機: Win7 の席で拠点カメラが出た)。
 *
 * Win7 の IT点呼 PC は拠点カメラ (alc-cam・str0m) と ICE が通らない — 回線・TURN・FW は潔白で、
 * Chrome 109 との組み合わせの問題 (2026-12 調査)。その席では拠点カメラを出さない
 */
export function isWindows7(userAgent: string = navigator.userAgent): boolean {
  if (/Windows NT 6\.[0-3]\b/.test(userAgent)) return true
  const major = chromeMajor(userAgent)
  return userAgent.includes('Windows NT') && major !== null && major <= LEGACY_CHROME_MAX
}

/**
 * UA の `Chrome/<major>.` の major 版。Chrome でなければ null。
 * User-Agent Reduction 後も UA は major を残すので UA だけで取る (Refs ippoan/alc-app#1062)
 */
export function chromeMajor(userAgent: string = navigator.userAgent): number | null {
  const chrome = /Chrome\/(\d+)\./.exec(userAgent)
  return chrome ? Number(chrome[1]) : null
}
