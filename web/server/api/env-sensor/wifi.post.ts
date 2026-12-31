/**
 * 管理画面「環境センサー」で、1 台に次の Wi-Fi を入れる (`{id, ssid, password}`)。管理者だけ。
 * worker が端末ごとに 1 件預かり、端末の送信の返事か、USB でつないだ PC (`usb.post.ts`) から渡る。
 * ★ パスワードはログにもエラーにも出さない
 */
import { envSensorBody, envSensorCaller, isEnvSensorMac, isEnvSensorWifi } from '../../utils/env-sensor'

export default defineEventHandler(async (event) => {
  const { rpc, tenantId } = await envSensorCaller(event, 'admin')
  const { id, ssid, password } = await envSensorBody(event)
  if (!isEnvSensorMac(id) || !isEnvSensorWifi(ssid, password)) {
    throw createError({ statusCode: 400, statusMessage: 'Wi-Fi の名前かパスワードの形が違います' })
  }
  if (!await rpc.setWifi(tenantId, id, ssid as string, password as string)) {
    throw createError({ statusCode: 404, statusMessage: '端末が見つかりません' })
  }
  return { ok: true }
})
