/**
 * 旧アルコール検知機の記録を、旧検知機の PC の画面にその場で読ませる (Refs ippoan/alc-app#1114) の純粋ロジック。
 * 副作用 (introspect / fetch) は server/api/legacy-alc/* と server/utils/legacy-alc-access.ts。
 *
 * 流れ: 見る側 `POST /api/legacy-alc/read` → recorder の `kiosk-command` (宛先 `*`) → フォルダを設定した
 * 運行管理者席の画面だけが読んで `POST /api/kiosk-remote/result` → 見る側が `GET /api/legacy-alc/read/:commandId`。
 * 記録はどこにも保存しない。返事は recorder に一時的に載り、渡したら消す。
 *
 * 見える範囲 (テナントごと。同じテナントの中の会社・営業所では分かれない) とタブを隠す条件は、
 * `app/components/ManagerDashboard.vue` のタブの定義の所に書いてある。
 */
import type { FirmwareAccess } from './firmware-relay'
import type { Forward, IntrospectClaims } from './print-relay'
import { RECORDER_BASE } from './print-relay'

/** 端末へ送る命令。**この 1 種類に固定する** (body から読まない)。`app/utils/legacy-alc.ts` と同じ値 */
export const LEGACY_ALC_READ_OP = 'legacy_alc_read'

/** role だけで見てよいもの (利用者の管理者と、運行管理者席の鍵)。運行管理者の LINE WORKS ログインは `legacy-alc-access.ts` */
const LEGACY_ALC_ROLES: ReadonlySet<string> = new Set(['admin', 'device-tenko-manager'])

export function decideLegacyAlcAccess(claims: IntrospectClaims): FirmwareAccess {
  if (!claims.active || !claims.tenant_id) return { ok: false, status: 401, message: 'token が無効です' }
  if (typeof claims.role !== 'string' || !LEGACY_ALC_ROLES.has(claims.role)) {
    return { ok: false, status: 403, message: '旧検知機の記録は、運行管理者か管理者だけが見られます。運行管理者の LINE WORKS でログインし直してください' }
  }
  return { ok: true, tenantId: claims.tenant_id }
}

/** `GET /api/bp-notify/me` の応答の社員が運行管理者か管理者か (pure)。結び付きが無い・形が違うなら false */
export function isLinkedManager(body: unknown): boolean {
  const role = (body as { employee?: { role?: unknown } | null } | null)?.employee?.role
  return Array.isArray(role) && (role.includes('manager') || role.includes('admin'))
}

/** 「旧検知機の PC が在る」を書いてよいか: **運行管理者席の鍵だけ** (管理者の token では書けない) */
export function decideLegacyAlcSourceAccess(claims: IntrospectClaims): FirmwareAccess {
  const access = decideLegacyAlcAccess(claims)
  if (access.ok && claims.role !== 'device-tenko-manager') {
    return { ok: false, status: 403, message: '運行管理者席の鍵で送ってください' }
  }
  return access
}

/** recorder `/tenants/:t/legacy-alc-source` への forward request。`report` を渡したら書き込み、無ければ在るかを読む */
export function buildLegacyAlcSourceForward(input: {
  sharedSecret: string
  tenantId: string
  report?: { device_id: string, present: boolean }
}): Forward {
  const url = `${RECORDER_BASE}/tenants/${encodeURIComponent(input.tenantId)}/legacy-alc-source`
  if (!input.report) return { url, init: { method: 'GET', headers: { Authorization: input.sharedSecret } } }
  return {
    url,
    init: {
      method: 'POST',
      headers: { 'Authorization': input.sharedSecret, 'Content-Type': 'application/json' },
      body: JSON.stringify(input.report),
    },
  }
}

/** recorder `POST /tenants/:t/kiosk-command` への forward request (op・宛先・args は固定) */
export function buildLegacyAlcReadForward(input: { sharedSecret: string, tenantId: string }): Forward {
  return {
    url: `${RECORDER_BASE}/tenants/${encodeURIComponent(input.tenantId)}/kiosk-command`,
    init: {
      method: 'POST',
      headers: { 'Authorization': input.sharedSecret, 'Content-Type': 'application/json' },
      body: JSON.stringify({ device_id: '*', op: LEGACY_ALC_READ_OP, args: {} }),
    },
  }
}

/**
 * recorder の結果 (`{payload: {devices: {<端末>: <返事>}}}`) から、この命令の返事だけを取り出す (pure)。
 *
 * - `not_found` … 別の命令の結果 (席の鍵でほかの命令の結果を読めないように 404 にする)
 * - `pending` … まだ読んでいる PC がある
 * - それ以外 … 全 PC の返事。端末の id は渡さない。この命令を知らない古い画面の断り (`result` も `reason` も無い) は数えない
 */
export function readLegacyAlcReplies(stored: unknown): 'not_found' | 'pending' | unknown[] {
  const devices = (stored as { payload?: { devices?: unknown } } | null)?.payload?.devices
  if (!devices || typeof devices !== 'object') return 'not_found'
  const replies = (Object.values(devices) as (Record<string, unknown> | null)[]).filter(r => r?.op === LEGACY_ALC_READ_OP)
  if (!replies.length) return 'not_found'
  const known = replies.filter(r => r!.done === false || r!.result || r!.reason)
  return !known.length || known.some(r => r!.done === false) ? 'pending' : known
}
