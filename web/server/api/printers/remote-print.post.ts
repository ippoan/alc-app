/**
 * 管理画面「プリンター」の「拠点 PC で刷る」(Refs ippoan/alc-app#1191): 1 台の点呼端末へ、日報・ETC を
 * その端末の保存済みのプリンターで刷る命令 (`print_doc`) を送る。端末は通常点呼の画面のどのタブでも受け、
 * 画面には何も出さずに刷って結果 (段・宛先・理由) を返す (`utils/kiosk-remote.ts`)。
 * 返事は画面の更新と同じ `GET /api/vein-fleet/study-check/:commandId` (命令の id で読むだけ) で読む。
 *
 * 経路: 管理者 (browser JWT を Bearer + `{device_id: "alarm:<指紋>", unko_no, kind, label?}`)
 *   → 本 route: introspect → **role が `admin` の token だけ** → dev ログインの token は 403
 *   → cf-alc-recorder `POST /tenants/:t/kiosk-command` (`{id}` を返す。購読 0 本なら 404)
 *
 * ★ tenant は **introspect の tenant_id** だけから決める (body の値を path に使わない)
 * ★ op は `print_doc` に固定 (body から op を読まない)。宛先は 1 台だけ (`*` 不可)
 */
// setResponseStatus は h3 から明示的に取る (page-update.post.ts と同じ理由)
import { setResponseStatus } from 'h3'
import { buildRemotePrintForward, decideFirmwareAdminAccess, parseRemotePrintBody } from '../../utils/firmware-relay'
import { introspectCaller } from '../../utils/introspect-route'
import { isDevLoginToken } from '../../utils/print-relay'

export default defineEventHandler(async (event) => {
  const { token, claims, sharedSecret, recorder } = await introspectCaller(event)
  const access = decideFirmwareAdminAccess(claims)
  if (!access.ok) {
    throw createError({ statusCode: access.status, statusMessage: access.status === 401 ? access.message : '遠隔印刷は管理者のみ実行できます' })
  }
  if (isDevLoginToken(token)) {
    throw createError({ statusCode: 403, statusMessage: 'dev_token_write_forbidden' })
  }
  const parsed = parseRemotePrintBody(await readBody(event).catch(() => undefined))
  if (!parsed.ok) {
    throw createError({ statusCode: 400, statusMessage: parsed.message })
  }
  const fwd = buildRemotePrintForward({ sharedSecret, tenantId: access.tenantId, deviceId: parsed.deviceId, args: parsed.args })
  const res = await recorder.fetch(fwd.url, fwd.init)
  setResponseStatus(event, res.status)
  setResponseHeader(event, 'Content-Type', 'application/json')
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return await res.text()
})
