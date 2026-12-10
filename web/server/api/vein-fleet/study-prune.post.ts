/**
 * 管理者の「合わない覚えを消す」(Refs ippoan/alc-app#813): 1 台の端末へ、枠の覚えのうち持ち主の指でない件
 * (持ち主に合格しない・他の人とも合う) を消す命令 (`vein_study_prune`) を送る。確かめに通った件だけで同じ枠を書き直す。
 * 返事は覚えの確かめと同じ `GET /api/vein-fleet/study-check/:commandId` (命令の id で読むだけ)。
 *
 * 経路: 管理者 (browser JWT を Bearer + `{device_id, id}`)
 *   → 本 route: introspect → **role が `admin` の token だけ**通す (`decideVeinFleetAdminAccess`)
 *   → cf-alc-recorder `POST /tenants/:t/kiosk-command` (`{id}` を返す。購読 0 本なら 404)
 *
 * ★ tenant は **introspect の tenant_id** だけから決める (body の値を path に使わない)
 * ★ op は `vein_study_prune` に固定 (body から op を読まない)。宛先は 1 台だけ (`*` 不可)
 */
// setResponseStatus は h3 から明示的に取る (request.post.ts と同じ理由)
import { setResponseStatus } from 'h3'
import { introspectCaller } from '../../utils/introspect-route'
import { buildVeinStudyPruneForward, decideVeinFleetAdminAccess, parseVeinStudyCheckBody } from '../../utils/vein-fleet-relay'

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

  const fwd = buildVeinStudyPruneForward({ sharedSecret, tenantId: access.tenantId, deviceId: parsed.deviceId, id: parsed.id })
  const res = await recorder.fetch(fwd.url, fwd.init)
  setResponseStatus(event, res.status)
  setResponseHeader(event, 'Content-Type', 'application/json')
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return await res.text()
})
