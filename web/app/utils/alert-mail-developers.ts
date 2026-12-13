/**
 * アルコール検知メールの「開発用」の宛先の組を扱える人 (ログインのメール)。
 * 開発用の端末の検知メールは開発用の組にだけ届くので、その宛先を触るのは開発に関わる人に限る。
 *
 * - `m.tama.ramu@gmail.com` (Google のログイン)
 * - `ohishi.yoshitaka.honda@ohishiunyusouko…` (LINE WORKS のログイン。メールは LINE WORKS の ID の形で、
 *   ドメインの後ろが付かないことがあるので、`@` の前と、ドメインの先頭で見る)
 *
 * 大文字小文字と前後の空白は無視する。ログインしていない (席の鍵だけの) 画面では誰も当たらない
 */
export function canEditDevAlertMail(email: string | null | undefined): boolean {
  const e = (email ?? '').trim().toLowerCase()
  if (e === 'm.tama.ramu@gmail.com') return true
  const at = e.indexOf('@')
  if (at < 0) return false
  return e.slice(0, at) === 'ohishi.yoshitaka.honda' && e.slice(at + 1).startsWith('ohishiunyusouko')
}

/**
 * ログインが開発者の **Google の** ログインか (Refs ippoan/alc-app#983)。
 * auth-worker (`src/lib/developer.ts` の `DEVELOPER_EMAILS`) が開発の軸を開けるのはこの 1 件だけなので、
 * 画面の「本番 / 開発用の記録」の切替と、運行管理者の入口の開発者ボタンもこれで出す。LINE WORKS の ID の形は当たらない。
 * 大文字小文字と前後の空白は無視する
 */
export function isDeveloperGoogleLogin(email: string | null | undefined): boolean {
  return (email ?? '').trim().toLowerCase() === 'm.tama.ramu@gmail.com'
}
