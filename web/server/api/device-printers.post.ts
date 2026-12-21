/**
 * 管理画面「プリンター」: 端末 1 台のプリンターの宛先を保存する / 外す (Refs ippoan/alc-app#1191)。
 *
 * 経路: 管理者 (browser JWT を Bearer + `{device_id: "alarm:<指紋>", printer: string | null}`)
 *   → 本 route: introspect → **role が `admin` の token だけ** → dev ログインの token は 403
 *   → auth-worker `POST /device/setup/alarm-keys/printer` (`{fingerprint, printer}`。同じ JWT を cookie に載せる)
 *
 * ★ 宛先の規則の判定は auth-worker が持つ (400 `invalid_printer`)。画面も保存前に同じ規則で弾く。
 * ★ auth-worker の応答は status と本文をそのまま返す (400 の `error` を画面が読む)。
 */
import { setResponseStatus } from 'h3'
import { buildAlarmKeyPrinterForward, fingerprintOfDeviceId } from '../utils/cam-host-keys'
import { decideFirmwareAdminAccess } from '../utils/firmware-relay'
import { introspectCaller } from '../utils/introspect-route'
import { isDevLoginToken } from '../utils/print-relay'

export default defineEventHandler(async (event) => {
  const { token, claims, authWorker } = await introspectCaller(event)
  const access = decideFirmwareAdminAccess(claims)
  if (!access.ok) {
    throw createError({ statusCode: access.status, statusMessage: access.status === 401 ? access.message : 'プリンターの設定は管理者のみ変更できます' })
  }
  if (isDevLoginToken(token)) {
    throw createError({ statusCode: 403, statusMessage: 'dev_token_write_forbidden' })
  }
  const body = (await readBody(event).catch(() => undefined)) as { device_id?: unknown, printer?: unknown } | null | undefined
  const fingerprint = fingerprintOfDeviceId(body?.device_id)
  if (!fingerprint) {
    throw createError({ statusCode: 400, statusMessage: 'device_id がありません' })
  }
  const printer = body?.printer
  if (printer !== null && typeof printer !== 'string') {
    throw createError({ statusCode: 400, statusMessage: 'printer は文字列か null です' })
  }
  const fwd = buildAlarmKeyPrinterForward(token, fingerprint, printer === '' ? null : printer)
  const res = await authWorker.fetch(fwd.url, fwd.init)
  setResponseHeader(event, 'Content-Type', 'application/json')
  setResponseHeader(event, 'Cache-Control', 'no-store')
  setResponseStatus(event, res.status)
  return await res.text()
})
