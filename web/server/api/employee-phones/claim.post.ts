// 携帯で点呼: 本人の携帯が、管理者の QR の 1 回限りのコードで鍵を受け取る口 (Refs ippoan/alc-app#1237)。
// ログインも端末の鍵も持たない携帯が叩くので、画面用・端末用の proxy でなく auth-worker の public-ingest を通す

/** サーバーが受ける機種名の長さ */
const LABEL_MAX = 64

/** 機種名を、サーバーが受ける形 (制御文字なし・前後の空白なし・1〜64 文字) にする。取れなければ「Android」 */
function phoneLabel(raw: unknown): string {
  const text = typeof raw === 'string' ? raw.replace(/\p{Cc}/gu, ' ').trim() : ''
  return [...text].slice(0, LABEL_MAX).join('').trim() || 'Android'
}

export default createInternalIngestHandler('/api/employee-phones/claim', {
  mapBody: ({ code, label }) => ({ code, label: phoneLabel(label) }),
})
