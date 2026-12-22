// 携帯で点呼: 本人の携帯が、管理者の QR の 1 回限りのコードで鍵を受け取る口 (Refs ippoan/alc-app#1237)。
// ログインも端末の鍵も持たない携帯が叩くので、画面用・端末用の proxy でなく auth-worker の public-ingest を通す
export default createInternalIngestHandler('/api/employee-phones/claim')
