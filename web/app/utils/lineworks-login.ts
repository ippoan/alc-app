/**
 * LINE WORKS ログイン (auth-worker 経由) の開始 URL。ログイン後は同じ origin の `/?role=<role>` へ戻る
 * (戻った画面で `useAuth().handleLineworksHash` が hash のトークンを受け取る)。
 * 汎用管理と運行管理者の入口が使う。
 */
export function lineworksLoginUrl(authWorkerUrl: string, origin: string, address: string, role: string): string {
  const redirectUri = encodeURIComponent(`${origin}/?role=${role}`)
  const base = (authWorkerUrl || 'https://auth.ippoan.org').replace(/\/$/, '')
  return `${base}/oauth/lineworks/redirect?address=${encodeURIComponent(address)}&redirect_uri=${redirectUri}`
}
