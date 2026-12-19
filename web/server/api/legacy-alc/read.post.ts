/**
 * 運行管理者の画面の「旧検知機」(Refs ippoan/alc-app#1114): 旧検知機の PC の画面に、記録をその場で読むよう頼む。
 * 返事は `GET /api/legacy-alc/read/:commandId`。
 *
 * 経路: 管理者か運行管理者席 (token を Bearer)
 *   → 本 route: introspect → **role が `admin` か `device-tenko-manager` だけ**通す
 *   → cf-alc-recorder `POST /tenants/:t/kiosk-command` (`{id}` を返す。購読 0 本なら 404)
 *
 * ★ tenant は **introspect の tenant_id** だけから決める。★ op・宛先は固定で、**body は読まない**
 */
// setResponseStatus は h3 から明示的に取る (vein-fleet/request.post.ts と同じ理由)
import { setResponseStatus } from 'h3'
import { introspectCaller } from '../../utils/introspect-route'
import { buildLegacyAlcReadForward, decideLegacyAlcAccess } from '../../utils/legacy-alc-relay'

export default defineEventHandler(async (event) => {
  const { claims, sharedSecret, recorder } = await introspectCaller(event)
  const access = decideLegacyAlcAccess(claims)
  if (!access.ok) {
    throw createError({ statusCode: access.status, statusMessage: access.message })
  }
  const fwd = buildLegacyAlcReadForward({ sharedSecret, tenantId: access.tenantId })
  const res = await recorder.fetch(fwd.url, fwd.init)
  setResponseStatus(event, res.status)
  setResponseHeader(event, 'Content-Type', 'application/json')
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return await res.text()
})
