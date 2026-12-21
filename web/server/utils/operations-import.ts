/**
 * 点呼簿から relay に頼む仕事 (Refs ippoan/alc-app#1214) の純粋ロジック。副作用 (introspect / relay への fetch) は
 * `operations-import-access.ts` と server/api/dtako/*.ts。乗務員マスタ同期 (`driver-master-sync.ts`) の写し。
 *
 * - 運行を取り込む: デジタコの運行は relay が毎日 JST 1:00 に前の日の分を取り込むだけなので、その日に読んだ運行は
 *   翌 1:00 まで点呼簿に出ない。`POST /kintai-relay/dtako-alc-upload-recent` (`{tenant_id, read_date}`) で
 *   指定した読取日 (JST) の運行を取り込ませ、`GET /kintai-relay/dtako-alc-upload-recent-status` で待つ。
 * - 動態を取り直す: 動態は 10 分おきにしか取らないので、始業・終業の点が抜けることがある。
 *   `POST /kintai-relay/vehicle-log-backfill` (`{tenant_id, read_date, vehicle_no}`) で 1 台のその日の動態を
 *   取り直させ、`GET /kintai-relay/vehicle-log-backfill-status` で待つ。
 *
 * ★ tenant_id は auth-worker introspect の結果だけを使う — ブラウザからは読取日 (と車番) しか読まない。
 */
import type { FirmwareAccess } from './firmware-relay'
import type { Forward, IntrospectClaims } from './print-relay'

const RELAY_BASE = 'https://scraper-relay.internal'

/** 運行を取り込む (`{read_date}`) */
export const OPERATIONS_IMPORT_PATH = '/kintai-relay/dtako-alc-upload-recent'
export const OPERATIONS_IMPORT_STATUS_PATH = '/kintai-relay/dtako-alc-upload-recent-status'
/** 1 台の動態を取り直す (`{read_date, vehicle_no}`) */
export const VEHICLE_LOG_BACKFILL_PATH = '/kintai-relay/vehicle-log-backfill'
export const VEHICLE_LOG_BACKFILL_STATUS_PATH = '/kintai-relay/vehicle-log-backfill-status'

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

/** 車番 (数字 1〜6 桁の文字列。車輌CD の補助番号つき 13181 等も) を検査する (pure)。だめなら null */
export function parseVehicleNo(value: unknown): string | null {
  return typeof value === 'string' && /^\d{1,6}$/.test(value) ? value : null
}

/** relay `POST <path>` への forward。body は `{tenant_id, ...fields}` だけ */
export function buildRelayPostForward(path: string, input: { sharedSecret: string, tenantId: string }, fields: Record<string, string>): Forward {
  return {
    url: `${RELAY_BASE}${path}`,
    init: {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Alc-Proxy-Secret': input.sharedSecret },
      body: JSON.stringify({ tenant_id: input.tenantId, ...fields }),
    },
  }
}

/** relay `GET <path>?tenant_id=…` への forward */
export function buildRelayStatusForward(path: string, input: { sharedSecret: string, tenantId: string }): Forward {
  return {
    url: `${RELAY_BASE}${path}?${new URLSearchParams({ tenant_id: input.tenantId })}`,
    init: { method: 'GET', headers: { 'X-Alc-Proxy-Secret': input.sharedSecret } },
  }
}
