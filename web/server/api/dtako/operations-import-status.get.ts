/**
 * 点呼簿の「運行を取り込む」の進み具合 (Refs ippoan/alc-app#1214)。会社ごとの最後の取り込み
 * `{results: [{comp_id, read_date, requested_at, started_at, finished_at, listed, skipped, uploaded, failed, error?}]}`。
 *
 * 経路: `operations-import.post.ts` と同じ人 → dtako-scraper-relay `GET /kintai-relay/dtako-alc-upload-recent-status`
 * ★ tenant は introspect の tenant_id だけ (query は読まない)
 */
// setResponseStatus は h3 から明示的に取る (vein-fleet/request.post.ts と同じ理由)
import { setResponseStatus } from 'h3'
import { introspectOperationsImporter } from '../../utils/operations-import-access'
import { buildOperationsImportStatusForward } from '../../utils/operations-import'

export default defineEventHandler(async (event) => {
  const { tenantId, sharedSecret, relay } = await introspectOperationsImporter(event)
  const fwd = buildOperationsImportStatusForward({ sharedSecret, tenantId })
  const res = await relay.fetch(fwd.url, fwd.init)
  setResponseStatus(event, res.status)
  setResponseHeader(event, 'Content-Type', 'application/json')
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return await res.text()
})
