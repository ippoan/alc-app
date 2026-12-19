/**
 * 旧アルコール検知機の記録を、旧検知機の PC の画面にその場で読ませる (Refs ippoan/alc-app#1114) の純粋ロジック。
 * 副作用 (introspect / fetch) は server/api/legacy-alc/*。
 *
 * 流れ: 見る側 `POST /api/legacy-alc/read` → recorder の `kiosk-command` (宛先 `*`) → フォルダを設定した
 * 運行管理者席の画面だけが読んで `POST /api/kiosk-remote/result` → 見る側が `GET /api/legacy-alc/read/:commandId`。
 * 記録はどこにも保存しない。返事は recorder に一時的に載り、渡したら消す。
 */
import type { FirmwareAccess } from './firmware-relay'
import type { Forward, IntrospectClaims } from './print-relay'
import { RECORDER_BASE } from './print-relay'

/** 端末へ送る命令。**この 1 種類に固定する** (body から読まない)。`app/utils/legacy-alc.ts` と同じ値 */
export const LEGACY_ALC_READ_OP = 'legacy_alc_read'

/** 見てよい role (利用者の管理者と、運行管理者席の鍵) */
const LEGACY_ALC_ROLES: ReadonlySet<string> = new Set(['admin', 'device-tenko-manager'])

export function decideLegacyAlcAccess(claims: IntrospectClaims): FirmwareAccess {
  if (!claims.active || !claims.tenant_id) return { ok: false, status: 401, message: 'token が無効です' }
  if (typeof claims.role !== 'string' || !LEGACY_ALC_ROLES.has(claims.role)) {
    return { ok: false, status: 403, message: '旧検知機の記録は運行管理者と管理者のみ見られます' }
  }
  return { ok: true, tenantId: claims.tenant_id }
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
