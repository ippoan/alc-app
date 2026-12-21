/**
 * 点呼簿から relay に頼む口 (`server/api/dtako/operations-import*`・`vehicle-log-backfill*`) の共通の前段と後段
 * (Refs ippoan/alc-app#1214): introspect → 通してよい人かを決める → tenant (introspect の値だけ) と relay の binding を返す。
 * 通さないときは投げる。relay の応答は {@link passRelay} でそのまま返す。
 *
 * 管理者と運行管理者席の鍵は role だけで、LINE WORKS でログインした運行管理者は結び付いた社員の権限で通す
 * (`linked-manager.ts`。旧検知機の口 `legacy-alc-access.ts` と同じ)。
 * ★ INTERNAL_SHARED_SECRET はこの中と route だけ (ブラウザに返さない・ログしない)
 */
import type { H3Event } from 'h3'
// setResponseStatus は h3 から明示的に取る (vein-fleet/request.post.ts と同じ理由)
import { setResponseStatus } from 'h3'
import { introspectCaller } from './introspect-route'
import { decideWithLinkedManager } from './linked-manager'
import { decideOperationsImportAccess } from './operations-import'
import type { Forward } from './print-relay'

type Relay = { fetch: typeof fetch }

export async function introspectOperationsImporter(event: H3Event): Promise<{ tenantId: string, sharedSecret: string, relay: Relay }> {
  const relay = (event.context.cloudflare as { env?: Record<string, unknown> } | undefined)?.env?.SCRAPER_RELAY as Relay | undefined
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

/** relay へ送り、応答 (状態・本文) をそのまま返す */
export async function passRelay(event: H3Event, relay: Relay, fwd: Forward): Promise<string> {
  const res = await relay.fetch(fwd.url, fwd.init)
  setResponseStatus(event, res.status)
  setResponseHeader(event, 'Content-Type', 'application/json')
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return await res.text()
}
