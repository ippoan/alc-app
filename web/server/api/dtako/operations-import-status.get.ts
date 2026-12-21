/**
 * 点呼簿の「運行を取り込む」の進み具合 (Refs ippoan/alc-app#1214)。会社ごとの最後の取り込み
 * `{results: [{comp_id, read_date, requested_at, started_at, finished_at, listed, skipped, uploaded, failed, error?}]}`。
 *
 * 経路: `operations-import.post.ts` と同じ人 → dtako-scraper-relay `GET /kintai-relay/dtako-alc-upload-recent-status`
 * ★ tenant は introspect の tenant_id だけ (query は読まない)
 */
import { introspectOperationsImporter, passRelay } from '../../utils/operations-import-access'
import { OPERATIONS_IMPORT_STATUS_PATH, buildRelayStatusForward } from '../../utils/operations-import'

export default defineEventHandler(async (event) => {
  const caller = await introspectOperationsImporter(event)
  return passRelay(event, caller.relay, buildRelayStatusForward(OPERATIONS_IMPORT_STATUS_PATH, caller))
})
