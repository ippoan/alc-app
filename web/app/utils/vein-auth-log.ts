/**
 * 端末ごとの指静脈の認証の記録 (タイムカードの形) の見せ方。`/admin/vein-auth-log` が使う。
 * 記録そのものは alc-vein-worker の `GET /vein/auth-log` (認証ログ `vein_auth_shots` を読む。90 日で消える)。
 */
import type { ApiVeinAuthLogEntry } from '~/utils/api'

/** 端末 1 台ぶんの 1 日の記録 (古い順) */
export interface VeinAuthLogDevice {
  deviceId: string
  deviceName: string
  entries: ApiVeinAuthLogEntry[]
}

const JST_MS = 9 * 60 * 60 * 1000

/** `now` の日本時間の日付 (YYYY-MM-DD) */
export function jstToday(now: Date = new Date()): string {
  return new Date(now.getTime() + JST_MS).toISOString().slice(0, 10)
}

/** UTC の時刻を日本時間の HH:MM:SS にする。読めなければそのまま返す */
export function jstClock(at: string): string {
  const t = Date.parse(at)
  if (Number.isNaN(t)) return at
  return new Date(t + JST_MS).toISOString().slice(11, 19)
}

/** 名前 (名簿に無ければ社員 ID の先頭 8 文字に「名簿に無い」を添える) */
export function personLabel(e: Pick<ApiVeinAuthLogEntry, 'employee_id' | 'employee_name'>): string {
  return e.employee_name || `名簿に無い人 (${e.employee_id.slice(0, 8)})`
}

/** モジュールの判定の語を画面の言葉にする (知らない語はそのまま) */
export function resultLabel(result: string): string {
  switch (result) {
    case 'IDENTIFIED': return '本人'
    case 'NOMATCH': return '不一致'
    case 'ERROR': return 'エラー'
    default: return result
  }
}

/** 記録を端末ごとにまとめる。端末は名前の順、各端末の中は届いた順 (古い順) のまま */
export function groupByDevice(entries: ApiVeinAuthLogEntry[]): VeinAuthLogDevice[] {
  const byId = new Map<string, VeinAuthLogDevice>()
  for (const e of entries) {
    let d = byId.get(e.device_id)
    if (!d) {
      d = { deviceId: e.device_id, deviceName: e.device_name || e.device_id, entries: [] }
      byId.set(e.device_id, d)
    }
    d.entries.push(e)
  }
  return [...byId.values()].sort((a, b) => a.deviceName.localeCompare(b.deviceName, 'ja'))
}
