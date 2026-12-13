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
 * ログインのメールが開発者か (開発用の宛先を扱える人と同じ判定)。
 * 開発用の端末で、運行管理者の画面へ指静脈なしで入るボタンを出すかに使う (Refs ippoan/alc-app#983)
 */
export function isDeveloperLogin(email: string | null | undefined): boolean {
  return canEditDevAlertMail(email)
}
