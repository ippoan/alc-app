/**
 * 管理者の「強制で開き直す」: 1 台の端末へ、画面を F5 と同じく読み込み直す命令 (`page_reload`) を送る。
 * 「画面を更新」と違い、入力途中でも開き直す。点呼・測定・通話などの使用中は端末が断る (`utils/kiosk-remote.ts`)。
 * 返事は画面の更新と同じ `GET /api/vein-fleet/study-check/:commandId` (命令の id で読むだけ)。
 *
 * 経路: 管理者 (browser JWT を Bearer + `{device_id}`)
 *   → 本 route: introspect → **role が `admin` の token だけ**通す (`decideVeinFleetAdminAccess`)
 *   → cf-alc-recorder `POST /tenants/:t/kiosk-command` (`{id}` を返す。購読 0 本なら 404)
 *
 * ★ tenant は **introspect の tenant_id** だけから決める (body の値を path に使わない)
 * ★ op は `page_reload` に固定 (body から op を読まない)。宛先は 1 台だけ (`*` 不可)
 */
// setResponseStatus は h3 から明示的に取る (request.post.ts と同じ理由)
import { setResponseStatus } from 'h3'
import { introspectCaller } from '../../utils/introspect-route'
import { PAGE_RELOAD_OP, buildVeinAdminCommandForward, decideVeinFleetAdminAccess, parseVeinDeviceBody } from '../../utils/vein-fleet-relay'

export default defineEventHandler(async (event) => {
  const { claims, sharedSecret, recorder } = await introspectCaller(event)
  const access = decideVeinFleetAdminAccess(claims)
  if (!access.ok) {
    throw createError({ statusCode: access.status, statusMessage: access.status === 401 ? access.message : '画面の開き直しは管理者のみ実行できます' })
  }
  const parsed = parseVeinDeviceBody(await readBody(event).catch(() => undefined))
  if (!parsed.ok) {
    throw createError({ statusCode: 400, statusMessage: parsed.message })
  }

  const fwd = buildVeinAdminCommandForward(PAGE_RELOAD_OP, { sharedSecret, tenantId: access.tenantId, deviceId: parsed.deviceId }, {})
  const res = await recorder.fetch(fwd.url, fwd.init)
  setResponseStatus(event, res.status)
  setResponseHeader(event, 'Content-Type', 'application/json')
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return await res.text()
})
