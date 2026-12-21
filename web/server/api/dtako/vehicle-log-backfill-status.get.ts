/**
 * 点呼簿の「動態を取り直す」の進み具合 (Refs ippoan/alc-app#1214)。会社ごとの最後の取り直し
 * `{results: [{comp_id, read_date, vehicle_no, requested_at, started_at, finished_at, vehicle_cd, vehicle_name, points, sent, error?}]}`。
 *
 * 経路: `vehicle-log-backfill.post.ts` と同じ人 → dtako-scraper-relay `GET /kintai-relay/vehicle-log-backfill-status`
 * ★ tenant は introspect の tenant_id だけ (query は読まない)
 */
import { introspectOperationsImporter, passRelay } from '../../utils/operations-import-access'
import { VEHICLE_LOG_BACKFILL_STATUS_PATH, buildRelayStatusForward } from '../../utils/operations-import'

export default defineEventHandler(async (event) => {
  const caller = await introspectOperationsImporter(event)
  return passRelay(event, caller.relay, buildRelayStatusForward(VEHICLE_LOG_BACKFILL_STATUS_PATH, caller))
})
