/**
 * 管理者の「覚えを確かめる」(Refs ippoan/alc-app#813): 1 台の端末へ、モジュールの枠の覚えを読んで
 * 誰の指かを照らす命令 (`vein_study_check`) を送る。返事は `GET /api/vein-fleet/study-check/:commandId`。
 *
 * 経路: 管理者 (browser JWT を Bearer + `{device_id, id}`)
 *   → 本 route: introspect → **role が `admin` の token だけ**通す (`decideVeinFleetAdminAccess`)
 *   → cf-alc-recorder `POST /tenants/:t/kiosk-command` (`{id}` を返す。購読 0 本なら 404)
 *
 * ★ tenant は **introspect の tenant_id** だけから決める (body の値を path に使わない)
 * ★ op は `vein_study_check` に固定 (body から op を読まない)。宛先は 1 台だけ (`*` 不可)
 */
// setResponseStatus は h3 から明示的に取る (request.post.ts と同じ理由)
import { setResponseStatus } from 'h3'
import { introspectCaller } from '../../utils/introspect-route'
import { buildVeinStudyCheckForward, decideVeinFleetAdminAccess, parseVeinStudyCheckBody } from '../../utils/vein-fleet-relay'

export default defineEventHandler(async (event) => {
  const { claims, sharedSecret, recorder } = await introspectCaller(event)
  const access = decideVeinFleetAdminAccess(claims)
  if (!access.ok) {
    throw createError({ statusCode: access.status, statusMessage: access.message })
  }
  const parsed = parseVeinStudyCheckBody(await readBody(event).catch(() => undefined))
  if (!parsed.ok) {
    throw createError({ statusCode: 400, statusMessage: parsed.message })
  }

  const fwd = buildVeinStudyCheckForward({ sharedSecret, tenantId: access.tenantId, deviceId: parsed.deviceId, id: parsed.id })
  const res = await recorder.fetch(fwd.url, fwd.init)
  setResponseStatus(event, res.status)
  setResponseHeader(event, 'Content-Type', 'application/json')
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return await res.text()
})
