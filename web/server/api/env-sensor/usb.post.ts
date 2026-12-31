/**
 * 環境センサー端末を USB でつかんでいる PC が、渡す Wi-Fi を取りに来る (`{mac, result?}` → `{offer}`)。
 * `result` は端末が試した結果。**端末の token だけ** — 返事にパスワードが入るので利用者の token には返さない
 */
import { envSensorBody, envSensorCaller, isEnvSensorMac } from '../../utils/env-sensor'

export default defineEventHandler(async (event) => {
  const { rpc, tenantId } = await envSensorCaller(event, 'device')
  const { mac, result } = await envSensorBody(event)
  if (!isEnvSensorMac(mac)) {
    throw createError({ statusCode: 400, statusMessage: 'mac がありません' })
  }
  return { offer: await rpc.usb(tenantId, mac, result ?? null) }
})
