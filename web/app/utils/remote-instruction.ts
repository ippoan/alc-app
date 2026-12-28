/**
 * 遠隔点呼で始める業務前の点呼の指示事項の既定の文 (点呼受付で登録していないとき。Refs ippoan/alc-app#1317)。
 * 点呼に入れるのはサーバー (alc-measurements-worker の `REMOTE_INSTRUCTION_DEFAULT`。同じ文にする)。
 * 画面は点呼受付で「未登録のときの文」として見せるのに使う
 */
export const REMOTE_INSTRUCTION_DEFAULT = '安全運転でお願いします。体調や車両に異常を感じたら、すぐに運行管理者へ連絡してください。'
