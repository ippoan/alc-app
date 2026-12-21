/**
 * 管理画面「プリンター」: 端末 (用途 kiosk の失効していない機体の鍵) ごとのプリンターの宛先 (Refs ippoan/alc-app#1191)。
 *
 * 経路: 管理者 (browser JWT を Bearer)
 *   → 本 route: introspect → **role が `admin` の token だけ**
 *   → auth-worker `GET /device/setup/alarm-keys` (同じ JWT を cookie に載せる。cam-host-keys.get.ts と同じ中継)
 *
 * 一覧の失敗は status と本文をそのまま返す。
 */
import { setResponseStatus } from 'h3'
import { buildAlarmKeysForward, parsePrinterKeys } from '../utils/cam-host-keys'
import { decideFirmwareAdminAccess } from '../utils/firmware-relay'
import { introspectCaller } from '../utils/introspect-route'

export default defineEventHandler(async (event) => {
  const { token, claims, authWorker } = await introspectCaller(event)
  const access = decideFirmwareAdminAccess(claims)
  if (!access.ok) {
    throw createError({ statusCode: access.status, statusMessage: access.status === 401 ? access.message : '管理者のみ参照できます' })
  }
  const fwd = buildAlarmKeysForward(token)
  const res = await authWorker.fetch(fwd.url, fwd.init)
  setResponseHeader(event, 'Content-Type', 'application/json')
  setResponseHeader(event, 'Cache-Control', 'no-store')
  if (res.status !== 200) {
    setResponseStatus(event, res.status)
    return await res.text()
  }
  return { devices: parsePrinterKeys(await res.json()) }
})
