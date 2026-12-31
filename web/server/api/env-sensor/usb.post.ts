/**
 * 環境センサー端末を USB でつかんでいる PC が、渡す Wi-Fi を取りに来る (`{mac, result?}` → `{offer}`)。
 * `result` は端末が試した結果。返事にパスワードが入るので、**`offer` を返すのは端末の token だけ**。
 * 管理者の token (鍵の無い PC で管理画面を開いている) は結果を伝えられるだけ
 */
import { envSensorBody, envSensorCaller, isEnvSensorMac } from '../../utils/env-sensor'

export default defineEventHandler(async (event) => {
  const { rpc, tenantId, isDevice } = await envSensorCaller(event, 'usb')
  const { mac, result } = await envSensorBody(event)
  if (!isEnvSensorMac(mac)) {
    throw createError({ statusCode: 400, statusMessage: 'mac がありません' })
  }
  const offer = await rpc.usb(tenantId, mac, result ?? null)
  return { offer: isDevice ? offer : null }
})
