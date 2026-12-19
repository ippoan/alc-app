/**
 * 旧アルコール検知機の記録を見る口 (`server/api/legacy-alc/read*`・`source.get`) の共通の前段 (Refs ippoan/alc-app#1114):
 * introspect → 見てよい人かを決める → tenant (introspect の値だけ) を返す。通さないときは投げる。
 *
 * 管理者と運行管理者席の鍵は role だけで、LINE WORKS でログインした運行管理者は結び付いた社員の権限で通す
 * (`linked-manager.ts`)。ほかの role は照会もせずに断る
 */
import type { H3Event } from 'h3'
import { introspectCaller, type IntrospectedCaller } from './introspect-route'
import { decideLegacyAlcAccess } from './legacy-alc-relay'
import { decideWithLinkedManager } from './linked-manager'

export async function introspectLegacyAlcViewer(event: H3Event): Promise<IntrospectedCaller & { tenantId: string }> {
  const caller = await introspectCaller(event)
  const access = await decideWithLinkedManager(event, caller, decideLegacyAlcAccess)
  if (!access.ok) {
    throw createError({ statusCode: access.status, statusMessage: access.message })
  }
  return { ...caller, tenantId: access.tenantId }
}
