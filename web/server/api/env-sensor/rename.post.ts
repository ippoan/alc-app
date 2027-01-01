/** 管理画面「環境センサー」で、1 台の名前を変える (`{id, name}`)。管理者だけ。鍵と測定はそのまま */
import { envSensorBody, envSensorCaller, envSensorName, isEnvSensorMac } from '../../utils/env-sensor'

export default defineEventHandler(async (event) => {
  const { rpc, tenantId } = await envSensorCaller(event, 'admin')
  const { id, name } = await envSensorBody(event)
  const label = envSensorName(name)
  if (!isEnvSensorMac(id) || !label) {
    throw createError({ statusCode: 400, statusMessage: '名前は 1〜40 文字で入れてください' })
  }
  if (!await rpc.rename(tenantId, id, label)) {
    throw createError({ statusCode: 404, statusMessage: '端末が見つかりません' })
  }
  return { ok: true }
})
