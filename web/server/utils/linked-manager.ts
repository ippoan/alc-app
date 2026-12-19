/**
 * LINE WORKS でログインした運行管理者 (token の role は `viewer`) を、server route で通すための共通部品
 * (Refs ippoan/alc-app#1114)。LINE WORKS のユーザーに結び付いた社員を**毎回ここで引き**、運行管理者か管理者なら通す —
 * 画面の入口 (`RoleAuthGate.vue`) と同じ条件。画面の申告は使わない。
 */
import type { H3Event } from 'h3'
import { buildAlcProxyForward } from './device-proxy'
import type { FirmwareAccess } from './firmware-relay'
import type { IntrospectedCaller } from './introspect-route'
import type { IntrospectClaims } from './print-relay'

/** `GET /api/bp-notify/me` の応答の社員が運行管理者か管理者か (pure)。結び付きが無い・形が違うなら false */
export function isLinkedManager(body: unknown): boolean {
  const role = (body as { employee?: { role?: unknown } | null } | null)?.employee?.role
  return Array.isArray(role) && (role.includes('manager') || role.includes('admin'))
}

/**
 * 呼び手に結び付いた社員が運行管理者か管理者か。引けない・結び付きが無い・形が違うなら false。
 * 上流の障害で確かめられなかったときは、権限が無い (403) と混ぜずに 503 を投げる
 */
async function callerIsLinkedManager(event: H3Event, { token, sharedSecret, authWorker }: IntrospectedCaller): Promise<boolean> {
  const { url, init } = buildAlcProxyForward({
    sharedSecret, token, origin: getRequestURL(event).origin, rustPath: '/api/bp-notify/me', method: 'GET',
  })
  const res = await authWorker.fetch(url, init).catch(() => null)
  if (!res || res.status >= 500) {
    throw createError({ statusCode: 503, statusMessage: '運行管理者かどうかを確かめられませんでした' })
  }
  return res.ok && isLinkedManager(await res.json().catch(() => null))
}

/**
 * role だけの判定 (`decide`) に、LINE WORKS でログインした運行管理者を足す。照会するのは role が `viewer` のときだけで、
 * ほかの role と、運行管理者でなかった viewer は `decide` のまま
 */
export async function decideWithLinkedManager(
  event: H3Event,
  caller: IntrospectedCaller,
  decide: (claims: IntrospectClaims) => FirmwareAccess,
): Promise<FirmwareAccess> {
  const { claims } = caller
  if (claims.active && claims.tenant_id && claims.role === 'viewer' && await callerIsLinkedManager(event, caller)) {
    return { ok: true, tenantId: claims.tenant_id }
  }
  return decide(claims)
}
