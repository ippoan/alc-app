// 携帯で点呼: 本人の携帯が、自分の登録を消す口 (Refs ippoan/alc-app#1237)。携帯の鍵の署名はサーバーが確かめる。
// アプリは 204 だけを成功とみなして鍵を消すので、上流の status をそのまま返す
export default createInternalIngestHandler('/api/employee-phones/unregister')
