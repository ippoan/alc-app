/**
 * 端末の管理から signaling (cf-alc-signaling) の呼び出しの口 (`/watchers`・`/test-call…`・`/device-schedule/…`) を呼ぶ URL。
 * ログイン中の人の鍵を、ほかの signaling の口 (`/active-rooms` など) と同じく `?token=` で付ける。
 */
export function signalingCallUrl(signalingUrl: string, path: string, token: string | null): string {
  const base = signalingUrl.replace(/^ws/, 'http').replace(/\/$/, '')
  return `${base}${path}${token ? `?token=${encodeURIComponent(token)}` : ''}`
}
