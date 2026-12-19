/**
 * 旧アルコール検知機の PC (フォルダを保存した運行管理者席) が、自分が在ること・やめたことを知らせる (Refs ippoan/alc-app#1114)。
 * 見る側が「旧検知機」タブを出すかだけに使う (条件と注意は `app/components/ManagerDashboard.vue` のタブの定義の所)。
 *
 * 経路: 運行管理者席 (席の鍵の token を Bearer + `{present}`)
 *   → 本 route: introspect → **role が `device-tenko-manager` だけ**通す
 *   → cf-alc-recorder `POST /tenants/:t/legacy-alc-source` (端末の id と時刻だけを 90 日持つ)
 *
 * ★ tenant と端末は **introspect の値だけ**から決める (body からは `present` しか読まない)
 */
// setResponseStatus は h3 から明示的に取る (vein-fleet/request.post.ts と同じ理由)
import { setResponseStatus } from 'h3'
import { deviceIdFromTokenSub, isFirmwareDeviceId } from '../../utils/firmware-relay'
import { introspectCaller } from '../../utils/introspect-route'
import { buildLegacyAlcSourceForward, decideLegacyAlcSourceAccess } from '../../utils/legacy-alc-relay'

export default defineEventHandler(async (event) => {
  const { claims, sharedSecret, recorder } = await introspectCaller(event)
  const access = decideLegacyAlcSourceAccess(claims)
  if (!access.ok) {
    throw createError({ statusCode: access.status, statusMessage: access.message })
  }
  const { deviceId } = deviceIdFromTokenSub(claims.sub)
  if (!isFirmwareDeviceId(deviceId)) {
    throw createError({ statusCode: 400, statusMessage: '端末の id がありません' })
  }
  const body = (await readBody(event).catch(() => undefined)) as { present?: unknown } | null | undefined
  if (typeof body?.present !== 'boolean') {
    throw createError({ statusCode: 400, statusMessage: 'present がありません' })
  }
  const fwd = buildLegacyAlcSourceForward({ sharedSecret, tenantId: access.tenantId, report: { device_id: deviceId, present: body.present } })
  const res = await recorder.fetch(fwd.url, fwd.init)
  setResponseStatus(event, res.status)
  setResponseHeader(event, 'Content-Type', 'application/json')
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return await res.text()
})
