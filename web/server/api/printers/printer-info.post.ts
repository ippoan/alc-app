/**
 * 管理画面「プリンター」の「機種を調べる」(Refs ippoan/alc-app#1191): 1 台の点呼端末へ、その端末の保存済みのプリンターの
 * 機種名を拠点カメラ拡張に問い合わせる命令 (`printer_info`) を送る。端末は画面に何も出さずに問い合わせ、機種名と受ける形式を返す
 * (`utils/kiosk-remote.ts`)。返事は「拠点 PC で刷る」と同じ `GET /api/vein-fleet/study-check/:commandId` で読む。
 *
 * 経路: 管理者 (browser JWT を Bearer + `{device_id: "alarm:<指紋>"}`)
 *   → 本 route: introspect → **role が `admin` の token だけ** → dev ログインの token は 403
 *   → cf-alc-recorder `POST /tenants/:t/kiosk-command` (`{id}` を返す。購読 0 本なら 404)
 *
 * ★ tenant は **introspect の tenant_id** だけから決める (body の値を path に使わない)
 * ★ op は `printer_info` に固定 (body から op を読まない)。宛先は 1 台だけ (`*` 不可)。プリンターの宛先は body から運ばない
 */
// setResponseStatus は h3 から明示的に取る (page-update.post.ts と同じ理由)
import { setResponseStatus } from 'h3'
import { decideFirmwareAdminAccess, parseAlarmDeviceBody, PRINTER_INFO_OP } from '../../utils/firmware-relay'
import { introspectCaller } from '../../utils/introspect-route'
import { isDevLoginToken } from '../../utils/print-relay'
import { buildVeinAdminCommandForward } from '../../utils/vein-fleet-relay'

export default defineEventHandler(async (event) => {
  const { token, claims, sharedSecret, recorder } = await introspectCaller(event)
  const access = decideFirmwareAdminAccess(claims)
  if (!access.ok) {
    throw createError({ statusCode: access.status, statusMessage: access.status === 401 ? access.message : 'プリンターの機種は管理者のみ調べられます' })
  }
  if (isDevLoginToken(token)) {
    throw createError({ statusCode: 403, statusMessage: 'dev_token_write_forbidden' })
  }
  const parsed = parseAlarmDeviceBody(await readBody(event).catch(() => undefined))
  if (!parsed.ok) {
    throw createError({ statusCode: 400, statusMessage: parsed.message })
  }
  const fwd = buildVeinAdminCommandForward(PRINTER_INFO_OP, { sharedSecret, tenantId: access.tenantId, deviceId: parsed.deviceId }, {})
  const res = await recorder.fetch(fwd.url, fwd.init)
  setResponseStatus(event, res.status)
  setResponseHeader(event, 'Content-Type', 'application/json')
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return await res.text()
})
