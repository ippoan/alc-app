import { flushDiagOutbox } from '~/composables/useDiagUpload'

/** 「ログ送信」で recorder へ上げたことの印。recorder はこの reason の分だけを MCP events (`alc.device_upload`) に知らせる */
export const DIAG_BUTTON_REASON = 'button'

function hhmm(): string {
  return new Date().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

/**
 * 「ログ送信」: 診断の送り待ちに端末の中の診断ログの履歴を前に足して今すぐ送り (`flushDiagOutbox` の `withHistory`)、
 * 送った時刻と名乗った端末の 1 行を返す (Cloudflare のログをその時刻と端末で探す手がかり)。
 * 右下の版の表示 (`BadgeDiagUpload`) と顔認証の確認 (`FaceTestPanel`) の両方から呼ぶ
 */
export async function sendDiagNow(signalingUrl: string): Promise<string> {
  const r = await flushDiagOutbox(signalingUrl, { withHistory: true })
  return !r
    ? `${hhmm()} 送るログなし`
    : r.failed
      ? `${hhmm()} 送れませんでした (${r.sent} 行は送信済み)`
      : `${hhmm()} ${r.sent} 行 送信 (${r.deviceId})`
}
