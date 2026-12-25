/**
 * 管理者が 1 台の端末へ、args の無い決まった命令を送る route の共通部分 (席のログアウト・席の運行管理者・強制で開き直す)。
 *
 * ★ tenant は **introspect の tenant_id** だけから決める (body の値を path に使わない)
 * ★ op は route が渡した固定の値 (body から読まない)。宛先は 1 台だけ (`*` 不可)
 */
import type { H3Event } from 'h3'
// setResponseStatus は h3 から明示的に取る (vein-fleet/request.post.ts と同じ理由)
import { setResponseStatus } from 'h3'
import { introspectCaller } from './introspect-route'
import { buildVeinAdminCommandForward, decideVeinFleetAdminAccess, parseVeinDeviceBody } from './vein-fleet-relay'

export async function sendVeinDeviceCommand(
  event: H3Event,
  op: Parameters<typeof buildVeinAdminCommandForward>[0],
  forbiddenMessage: string,
): Promise<string> {
  const { claims, sharedSecret, recorder } = await introspectCaller(event)
  const access = decideVeinFleetAdminAccess(claims)
  if (!access.ok) {
    throw createError({ statusCode: access.status, statusMessage: access.status === 401 ? access.message : forbiddenMessage })
  }
  const parsed = parseVeinDeviceBody(await readBody(event).catch(() => undefined))
  if (!parsed.ok) {
    throw createError({ statusCode: 400, statusMessage: parsed.message })
  }
  const fwd = buildVeinAdminCommandForward(op, { sharedSecret, tenantId: access.tenantId, deviceId: parsed.deviceId }, {})
  const res = await recorder.fetch(fwd.url, fwd.init)
  setResponseStatus(event, res.status)
  setResponseHeader(event, 'Content-Type', 'application/json')
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return await res.text()
}
