/** 戻り先に足してよい `tab` の値 (タブの key は英数字と `_` だけ)。それ以外は足さない */
const TAB_KEY_PATTERN = /^[A-Za-z0-9_]+$/

/**
 * LINE WORKS ログイン (auth-worker 経由) の開始 URL。ログイン後は同じ origin の `/?role=<role>` へ戻る
 * (戻った画面で `useAuth().handleLineworksHash` が hash のトークンを受け取る)。
 * 汎用管理・運行管理者・点呼受付の入口が使う。
 *
 * `tab` を渡すと戻り先を `/?role=<role>&tab=<tab>` にして、ログイン前に開いていたタブへ戻す
 * (運行管理者の `?role=manager&tab=baselines` 等。Refs yhonda-ohishi-alc/alc-app#676)。
 * auth-worker は戻り先の origin だけを見てクエリはそのまま返すので、認証の仕組みは変わらない。
 * 値がタブの key の形 (英数字と `_`) でなければ足さない。
 *
 * `keep` は auth-worker に覚えさせるログインの種類。`tenko_desk` = 点呼受付の「翌朝まで保つ」(`useDeskLogin`)、
 * `bt_phone` = 携帯が呼び出しに応答する間だけ (`useBtLogin`)。無ければふつうのログイン
 */
export function lineworksLoginUrl(authWorkerUrl: string, origin: string, address: string, role: string, tab?: string | null, keep?: 'tenko_desk' | 'bt_phone'): string {
  const query = new URLSearchParams({ role })
  if (tab && TAB_KEY_PATTERN.test(tab)) query.set('tab', tab)
  const redirectUri = encodeURIComponent(`${origin}/?${query.toString()}`)
  const base = (authWorkerUrl || 'https://auth.ippoan.org').replace(/\/$/, '')
  return `${base}/oauth/lineworks/redirect?address=${encodeURIComponent(address)}&redirect_uri=${redirectUri}${keep ? `&keep=${keep}` : ''}`
}

/** 前回入れた LINE WORKS のドメイン/メールを置く場所 (この端末のブラウザだけ。運行管理者と汎用管理で共有) */
const ADDRESS_KEY = 'alc:lineworks-address'

/** 前回ログインに使ったドメイン/メール。保存が無い・localStorage が使えなければ空文字 */
export function loadLineworksAddress(): string {
  try {
    return localStorage.getItem(ADDRESS_KEY) ?? ''
  } catch {
    return ''
  }
}

/** ログインに使ったドメイン/メールを次回の入力欄に出すため残す。使えない環境では何もしない */
export function saveLineworksAddress(address: string): void {
  try {
    localStorage.setItem(ADDRESS_KEY, address)
  } catch {
    // private mode・容量超過: 次回また入れてもらうだけ
  }
}
