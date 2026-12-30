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
 * 名乗れない回は、この PC で最後に取れた席の鍵の ID を先頭の行 (`[diag] key=lapsed last=…`) に書き、
 * 鍵が切れている間のログがどの席のものか分かるようにする (確かめた名乗りではないので device_id には入れない)。
 * 送れなかった行は送り待ちへ戻し、次の周期で送り直す。
 */
import { decodeJwtPayloadFromToken } from '@ippoan/auth-client'
import { readDiag, returnDiagOutbox, takeDiagOutbox } from '~/utils/serialDiagLog'
import { lastDeviceId } from '~/utils/token-selection'

/** 送る周期 */
export const DIAG_UPLOAD_INTERVAL_MS = 60_000
/** `/device-log` の 1 回の上限 (signaling が 200 行で切る)。先頭に席の行を足せるよう 1 行空ける */
const MAX_LINES_PER_POST = 199
const TAG = 'pwa-diag'
/** 端末の鍵が取れず名乗れないときの device_id */
const NO_DEVICE_ID = '(none)'

let started = false

/**
 * 端末の鍵の token の `sub`。キオスクの鍵が無ければ運行管理者席の鍵 (Vein Base を席にした PC など)。
 * どちらも無い・読めなければ `(none)`
 */
async function deviceIdOf(): Promise<string> {
  try {
    const token = (await useDeviceToken().getDeviceJwt()) ?? (await useManagerDeviceToken().getManagerJwt())
    const sub = token ? (decodeJwtPayloadFromToken(token) as { sub?: unknown } | null)?.sub : null
    return typeof sub === 'string' ? sub : NO_DEVICE_ID
  }
  catch {
    return NO_DEVICE_ID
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

/**
 * 送り待ちを 1 回送る。送れなかった分は戻す。
 * `withHistory` なら端末の中の診断ログの履歴 (`readDiag`、最大 200 行) を前に足して一緒に送る
 * (右下の「ログ送信」用。履歴にしか無い開発端末のファーム自動更新の記録などを遠隔で読むため)。
 * 戻すのは送り待ちの行だけで、履歴は消さない・戻さない
 */
export async function flushDiagOutbox(signalingUrl: string, { withHistory = false } = {}): Promise<DiagFlushResult | null> {
  const outbox = takeDiagOutbox()
  const history = withHistory ? readDiag() : []
  const lines = [...history, ...outbox]
  if (lines.length === 0) return null
  const url = `${signalingUrl.replace(/^wss/, 'https').replace(/^ws:/, 'http:').replace(/\/$/, '')}/device-log`
  const deviceId = await deviceIdOf()
  const lastSeat = deviceId === NO_DEVICE_ID ? lastDeviceId('manager-device') : null
  // lines には混ぜない (失敗したときに戻す行の位置と、送れた行の数がずれる)
  const head = lastSeat ? [`[diag] key=lapsed last=${lastSeat}`] : []
  for (let i = 0; i < lines.length; i += MAX_LINES_PER_POST) {
    const chunk = lines.slice(i, i + MAX_LINES_PER_POST)
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_id: deviceId, tag: TAG, lines: [...head, ...chunk] }),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
    }
    catch {
      returnDiagOutbox(outbox.slice(Math.max(0, i - history.length)))
      return { deviceId, sent: i, failed: true }
    }
  }
  return { deviceId, sent: lines.length, failed: false }
}

/** 送る周期を始める (app.vue から 1 回。2 回目以降は何もしない) */
export function useDiagUpload(): void {
  if (started) return
  started = true
  const signalingUrl = String(useRuntimeConfig().public.signalingUrl)
  setInterval(() => { void flushDiagOutbox(signalingUrl) }, DIAG_UPLOAD_INTERVAL_MS)
}
