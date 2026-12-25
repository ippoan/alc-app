/**
 * 管理者の「相手の運行管理者をログアウト」: 1 台の運行管理者席へ、点呼受付の「いまの運行管理者」を未登録に戻す命令
 * (`seat_manager_logout`) を送る。席は点呼・通話・確認の途中なら断る (`utils/seat-manager-logout.ts`)。
 * 返事は画面の更新と同じ `GET /api/vein-fleet/study-check/:commandId` (命令の id で読むだけ)。
 *
 * 経路: 管理者 (browser JWT を Bearer + `{device_id}`)
 *   → 本 route: introspect → **role が `admin` の token だけ**通す (`decideVeinFleetAdminAccess`)
 *   → cf-alc-recorder `POST /tenants/:t/kiosk-command` (`{id}` を返す。購読 0 本なら 404)
 *
 * ★ tenant は **introspect の tenant_id** だけから決める (body の値を path に使わない)
 * ★ op は `seat_manager_logout` に固定 (body から op を読まない)。宛先は 1 台だけ (`*` 不可)
 */
// setResponseStatus は h3 から明示的に取る (request.post.ts と同じ理由)
import { setResponseStatus } from 'h3'
import { introspectCaller } from '../../utils/introspect-route'
import { SEAT_MANAGER_LOGOUT_OP, buildVeinAdminCommandForward, decideVeinFleetAdminAccess, parseVeinDeviceBody } from '../../utils/vein-fleet-relay'

export default defineEventHandler(async (event) => {
  const { claims, sharedSecret, recorder } = await introspectCaller(event)
  const access = decideVeinFleetAdminAccess(claims)
  if (!access.ok) {
    throw createError({ statusCode: access.status, statusMessage: access.status === 401 ? access.message : '席のログアウトは管理者のみ実行できます' })
  }
  const parsed = parseVeinDeviceBody(await readBody(event).catch(() => undefined))
  if (!parsed.ok) {
    throw createError({ statusCode: 400, statusMessage: parsed.message })
  }

  const fwd = buildVeinAdminCommandForward(SEAT_MANAGER_LOGOUT_OP, { sharedSecret, tenantId: access.tenantId, deviceId: parsed.deviceId }, {})
  const res = await recorder.fetch(fwd.url, fwd.init)
  setResponseStatus(event, res.status)
  setResponseHeader(event, 'Content-Type', 'application/json')
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return await res.text()
})
