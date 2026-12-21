/**
 * 点呼簿の「運行を取り込む」(Refs ippoan/alc-app#1214) の純粋ロジック。副作用 (introspect / relay への fetch) は
 * server/api/dtako/operations-import*.ts。乗務員マスタ同期 (`driver-master-sync.ts`) の写し。
 *
 * デジタコの運行は relay が毎日 JST 1:00 に前の日の分を取り込むだけなので、その日に読んだ運行は翌 1:00 まで
 * 点呼簿に出ない。画面から relay の `POST /kintai-relay/dtako-alc-upload-recent` (`{tenant_id, read_date}`) を
 * 叩いて、指定した読取日 (JST) の運行を取り込ませ、`GET /kintai-relay/dtako-alc-upload-recent-status` で待つ。
 *
 * ★ tenant_id は auth-worker introspect の結果だけを使う — ブラウザからは読取日しか読まない。
 */
import type { FirmwareAccess } from './firmware-relay'
import type { Forward, IntrospectClaims } from './print-relay'

const RELAY_BASE = 'https://scraper-relay.internal'

/**
 * role だけで取り込みを起こせるもの: 管理者 (`admin`) と、管理者ログインの無い運行管理者席の鍵 (`device-tenko-manager`)。
 * LINE WORKS でログインした運行管理者 (`viewer`) は route 側で `decideWithLinkedManager` が通す。
 * キオスクの鍵 (`device-kiosk`) と、運行管理者でない閲覧者は 403
 */
export const OPERATIONS_IMPORT_ROLES: ReadonlySet<string> = new Set(['admin', 'device-tenko-manager'])

/** introspect 結果から「取り込みを起こしてよいか」と tenant_id を決める (pure) */
export function decideOperationsImportAccess(claims: IntrospectClaims): FirmwareAccess {
  if (!claims.active || !claims.tenant_id) {
    return { ok: false, status: 401, message: 'token が無効です' }
  }
  if (typeof claims.role !== 'string' || !OPERATIONS_IMPORT_ROLES.has(claims.role)) {
    return { ok: false, status: 403, message: '運行の取り込みは、運行管理者か管理者だけができます。運行管理者の LINE WORKS でログインし直してください' }
  }
  return { ok: true, tenantId: claims.tenant_id }
}

/** JST の今日 `YYYY-MM-DD` (サーバーの時計は UTC なので +9 時間してから切る) */
function jstToday(now: Date): string {
  return new Date(now.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

/**
 * 読取日 (JST の `YYYY-MM-DD`) を検査する (pure)。形・実在する日付・JST の今日以下。通れば日付、だめなら null。
 * `new Date('YYYY-MM-DD')` は UTC 0 時なので使わず、暦日として組み立て直して比べる
 */
export function parseReadDate(value: unknown, now: Date = new Date()): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const [y, m, d] = value.split('-').map(Number) as [number, number, number]
  if (new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10) !== value) return null
  return value <= jstToday(now) ? value : null
}

/** relay `POST /kintai-relay/dtako-alc-upload-recent` への forward。body は `{tenant_id, read_date}` だけ */
export function buildOperationsImportForward(input: { sharedSecret: string, tenantId: string, readDate: string }): Forward {
  return {
    url: `${RELAY_BASE}/kintai-relay/dtako-alc-upload-recent`,
    init: {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Alc-Proxy-Secret': input.sharedSecret },
      body: JSON.stringify({ tenant_id: input.tenantId, read_date: input.readDate }),
    },
  }
}

/** relay `GET /kintai-relay/dtako-alc-upload-recent-status?tenant_id=…` への forward */
export function buildOperationsImportStatusForward(input: { sharedSecret: string, tenantId: string }): Forward {
  return {
    url: `${RELAY_BASE}/kintai-relay/dtako-alc-upload-recent-status?${new URLSearchParams({ tenant_id: input.tenantId })}`,
    init: { method: 'GET', headers: { 'X-Alc-Proxy-Secret': input.sharedSecret } },
  }
}
