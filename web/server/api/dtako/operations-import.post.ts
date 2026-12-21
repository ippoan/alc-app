/**
 * 点呼簿の「運行を取り込む」(Refs ippoan/alc-app#1214): 指定した読取日 (JST) にカードを読んだ運行を、今すぐ取り込ませる。
 * 進み具合は `GET /api/dtako/operations-import-status`。
 *
 * 経路: 管理者・運行管理者 (LINE WORKS ログイン)・運行管理者席 (token を Bearer + `{read_date}`)
 *   → 本 route: introspect → 通してよい人か (`utils/operations-import-access.ts`) → 読取日の検査
 *   → dtako-scraper-relay `POST /kintai-relay/dtako-alc-upload-recent` (SCRAPER_RELAY + X-Alc-Proxy-Secret) に `{tenant_id, read_date}`
 *   → relay の応答 (202 `{queued}` / 404 / 5xx) を素通しする
 *
 * ★ tenant は introspect の tenant_id だけ。body からは `read_date` しか読まない
 */
// setResponseStatus は h3 から明示的に取る (vein-fleet/request.post.ts と同じ理由)
import { setResponseStatus } from 'h3'
import { introspectOperationsImporter } from '../../utils/operations-import-access'
import { buildOperationsImportForward, parseReadDate } from '../../utils/operations-import'

export default defineEventHandler(async (event) => {
  const { tenantId, sharedSecret, relay } = await introspectOperationsImporter(event)
  const body = (await readBody(event).catch(() => undefined)) as { read_date?: unknown } | null | undefined
  const readDate = parseReadDate(body?.read_date)
  if (!readDate) {
    throw createError({ statusCode: 400, statusMessage: '読取日は今日までの日付を YYYY-MM-DD で指定してください' })
  }
  const fwd = buildOperationsImportForward({ sharedSecret, tenantId, readDate })
  const res = await relay.fetch(fwd.url, fwd.init)
  setResponseStatus(event, res.status)
  setResponseHeader(event, 'Content-Type', 'application/json')
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return await res.text()
})
