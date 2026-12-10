/**
 * Windows 7 のブラウザか (UA の `Windows NT 6.1`。Chrome は 109 が最後)。
 * Win7 の IT点呼 PC は拠点カメラ (alc-cam・str0m) と ICE が通らない — 回線・TURN・FW は潔白で、
 * Chrome 109 との組み合わせの問題 (2026-12 調査)。その席では拠点カメラを出さない
 */
export function isWindows7(userAgent: string = navigator.userAgent): boolean {
  return /Windows NT 6\.1\b/.test(userAgent)
}
