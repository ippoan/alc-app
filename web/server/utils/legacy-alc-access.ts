/**
 * 旧アルコール検知機の記録を見る口 (`server/api/legacy-alc/read*`・`source.get`) の共通の前段 (Refs ippoan/alc-app#1114):
 * introspect → 見てよい人かを決める → tenant (introspect の値だけ) を返す。通さないときは投げる。
 *
 * 管理者と運行管理者席の鍵は role だけで通す。role が `viewer` の利用者は、LINE WORKS のユーザーに結び付いた社員を
 * **毎回ここで引き**、運行管理者か管理者なら通す — 画面の入口 (`RoleAuthGate.vue`) と同じ条件。画面の申告は使わない。
 * ほかの role は照会もせずに断る。上流の障害で確かめられなかったときは、権限が無い (403) と混ぜずに 503 にする
 */
import type { H3Event } from 'h3'
import { buildAlcProxyForward } from './device-proxy'
import { introspectCaller, type IntrospectedCaller } from './introspect-route'
import { decideLegacyAlcAccess, isLinkedManager } from './legacy-alc-relay'

/** 呼び手に結び付いた社員が運行管理者か管理者か。引けない・結び付きが無い・形が違うなら false */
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

export async function introspectLegacyAlcViewer(event: H3Event): Promise<IntrospectedCaller & { tenantId: string }> {
  const caller = await introspectCaller(event)
  const { claims } = caller
  if (claims.active && claims.tenant_id && claims.role === 'viewer' && await callerIsLinkedManager(event, caller)) {
    return { ...caller, tenantId: claims.tenant_id }
  }
  const access = decideLegacyAlcAccess(claims)
  if (!access.ok) {
    throw createError({ statusCode: access.status, statusMessage: access.message })
  }
  return { ...caller, tenantId: access.tenantId }
}
