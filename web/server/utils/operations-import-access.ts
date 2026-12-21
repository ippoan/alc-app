/**
 * 点呼簿の「運行を取り込む」の口 (`server/api/dtako/operations-import*`) の共通の前段 (Refs ippoan/alc-app#1214):
 * introspect → 通してよい人かを決める → tenant (introspect の値だけ) と relay の binding を返す。通さないときは投げる。
 *
 * 管理者と運行管理者席の鍵は role だけで、LINE WORKS でログインした運行管理者は結び付いた社員の権限で通す
 * (`linked-manager.ts`。旧検知機の口 `legacy-alc-access.ts` と同じ)。
 * ★ INTERNAL_SHARED_SECRET はこの中と route だけ (ブラウザに返さない・ログしない)
 */
import type { H3Event } from 'h3'
import { introspectCaller } from './introspect-route'
import { decideWithLinkedManager } from './linked-manager'
import { decideOperationsImportAccess } from './operations-import'

export async function introspectOperationsImporter(event: H3Event): Promise<{ tenantId: string, sharedSecret: string, relay: { fetch: typeof fetch } }> {
  const relay = (event.context.cloudflare as { env?: Record<string, unknown> } | undefined)?.env?.SCRAPER_RELAY as { fetch: typeof fetch } | undefined
  if (!relay) {
    throw createError({ statusCode: 503, statusMessage: 'binding が未設定です' })
  }
  const caller = await introspectCaller(event)
  const access = await decideWithLinkedManager(event, caller, decideOperationsImportAccess)
  if (!access.ok) {
    throw createError({ statusCode: access.status, statusMessage: access.message })
  }
  return { tenantId: access.tenantId, sharedSecret: caller.sharedSecret, relay }
}
