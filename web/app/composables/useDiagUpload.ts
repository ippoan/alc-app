/**
 * 診断ログの送り待ち (utils/serialDiagLog の `dev ` 行) を、1 分ごとに signaling の `/device-log` へ送る。
 * signaling はそれを 1 行ずつ Cloudflare のログに出し、7 日残る (端末と時刻で検索して読む)。
 *
 * 体温が PC に届かなかった回 (`EVT THERMO_CONN try` の後に `THERMO_RX` が来ない等) を、
 * 端末の前に居なくても後から追うため。入る行は機体の状態だけで、測定値や利用者の情報は入らない
 * (何を置き場に入れるかは useCoreS3Serial / useVeinSerial が決める)。
 *
 * 端末は自分の鍵の token の `sub` で名乗る (取れなければ `(none)`)。`/device-log` は認証なしの
 * 診断用の口なので、名乗りは参考で、ここから何かを書き換えることはない。
 * 送れなかった行は送り待ちへ戻し、次の周期で送り直す。
 */
import { decodeJwtPayloadFromToken } from '@ippoan/auth-client'
import { readDiag, returnDiagOutbox, takeDiagOutbox } from '~/utils/serialDiagLog'

/** 送る周期 */
export const DIAG_UPLOAD_INTERVAL_MS = 60_000
/** `/device-log` の 1 回の上限 (signaling が 200 行で切る) */
const MAX_LINES_PER_POST = 200
const TAG = 'pwa-diag'
/** 端末の中の履歴 (`readDiag`) を送るときの tag。1 分ごとの送り待ち (`pwa-diag`) と見分ける */
const HISTORY_TAG = 'pwa-diag-history'

let started = false

/**
 * 端末の鍵の token の `sub`。キオスクの鍵が無ければ運行管理者席の鍵 (Vein Base を席にした PC など)。
 * どちらも無い・読めなければ `(none)`
 */
async function deviceIdOf(): Promise<string> {
  try {
    const token = (await useDeviceToken().getDeviceJwt()) ?? (await useManagerDeviceToken().getManagerJwt())
    const sub = token ? (decodeJwtPayloadFromToken(token) as { sub?: unknown } | null)?.sub : null
    return typeof sub === 'string' ? sub : '(none)'
  }
  catch {
    return '(none)'
  }
}

/** 1 回送った結果 (右下の「ログ送信」が、ログを探す手がかりとして出す) */
export interface DiagFlushResult {
  /** 名乗った端末 (`(none)` なら名乗れなかった) */
  deviceId: string
  /** 送れた行の数 */
  sent: number
  /** 送れなかった (残りは送り待ちへ戻した) */
  failed: boolean
}

/** 行を 200 行ずつ `/device-log` へ送る。失敗した塊で止め、それまでに送れた行数を返す */
async function postDiagLines(signalingUrl: string, tag: string, lines: string[]): Promise<DiagFlushResult> {
  const url = `${signalingUrl.replace(/^wss/, 'https').replace(/^ws:/, 'http:').replace(/\/$/, '')}/device-log`
  const deviceId = await deviceIdOf()
  for (let i = 0; i < lines.length; i += MAX_LINES_PER_POST) {
    const chunk = lines.slice(i, i + MAX_LINES_PER_POST)
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_id: deviceId, tag, lines: chunk }),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
    }
    catch {
      return { deviceId, sent: i, failed: true }
    }
  }
  return { deviceId, sent: lines.length, failed: false }
}

/** 送り待ちを 1 回送る。送れなかった分は戻す */
export async function flushDiagOutbox(signalingUrl: string): Promise<DiagFlushResult | null> {
  const lines = takeDiagOutbox()
  if (lines.length === 0) return null
  const r = await postDiagLines(signalingUrl, TAG, lines)
  if (r.failed) returnDiagOutbox(lines.slice(r.sent))
  return r
}

/**
 * 端末の中の診断ログの履歴 (`readDiag` の全行、古い順) を tag `pwa-diag-history` で送る。
 * 右下の「ログ送信」用。送り待ちと違い、履歴は消さず、送れなくても何も戻さない
 * (開発端末のファームの自動更新の記録など、履歴にしか無い行を遠隔で読むため)
 */
export async function sendDiagHistory(signalingUrl: string): Promise<DiagFlushResult | null> {
  const lines = readDiag()
  if (lines.length === 0) return null
  return await postDiagLines(signalingUrl, HISTORY_TAG, lines)
}

/** 送る周期を始める (app.vue から 1 回。2 回目以降は何もしない) */
export function useDiagUpload(): void {
  if (started) return
  started = true
  const signalingUrl = String(useRuntimeConfig().public.signalingUrl)
  setInterval(() => { void flushDiagOutbox(signalingUrl) }, DIAG_UPLOAD_INTERVAL_MS)
}
