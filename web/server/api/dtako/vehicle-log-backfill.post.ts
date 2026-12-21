/**
 * 点呼簿の「動態を取り直す」(Refs ippoan/alc-app#1214): 1 台の、指定した日 (JST) の動態を取り直させる。
 * 動態は 10 分おきにしか取らないので、始業・終業の点が抜けることがある。取り直した点は「無い時刻だけ」足される。
 * 進み具合は `GET /api/dtako/vehicle-log-backfill-status`。
 *
 * 経路: 「運行を取り込む」(`operations-import.post.ts`) と同じ人・同じ前段 → 読取日と車番の検査
 *   → dtako-scraper-relay `POST /kintai-relay/vehicle-log-backfill` に `{tenant_id, read_date, vehicle_no}`
 *   → relay の応答 (202 `{queued}` / 404 / 5xx) を素通しする
 *
 * ★ tenant は introspect の tenant_id だけ。body からは `read_date` と `vehicle_no` しか読まない
 */
import { introspectOperationsImporter, passRelay } from '../../utils/operations-import-access'
import { VEHICLE_LOG_BACKFILL_PATH, buildRelayPostForward, parseReadDate, parseVehicleNo } from '../../utils/operations-import'

export default defineEventHandler(async (event) => {
  const caller = await introspectOperationsImporter(event)
  const body = (await readBody(event).catch(() => undefined)) as { read_date?: unknown, vehicle_no?: unknown } | null | undefined
  const readDate = parseReadDate(body?.read_date)
  if (!readDate) {
    throw createError({ statusCode: 400, statusMessage: '日付は今日までの日付を YYYY-MM-DD で指定してください' })
  }
  const vehicleNo = parseVehicleNo(body?.vehicle_no)
  if (!vehicleNo) {
    throw createError({ statusCode: 400, statusMessage: '車番は数字 6 桁までで指定してください' })
  }
  return passRelay(event, caller.relay, buildRelayPostForward(VEHICLE_LOG_BACKFILL_PATH, caller, { read_date: readDate, vehicle_no: vehicleNo }))
})
