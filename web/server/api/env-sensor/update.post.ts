/**
 * 管理画面「環境センサー」で、1 台を配布中の最新のファームへ Wi-Fi で更新させる (`{id}`)。管理者だけ。
 * 端末は次の送信 (1 分以内) の返事で受け取る。新しい版で送信できなければ、端末が前の版へ戻す
 */
import { envSensorBody, envSensorCaller, isEnvSensorMac } from '../../utils/env-sensor'

export default defineEventHandler(async (event) => {
  const { rpc, tenantId } = await envSensorCaller(event, 'admin')
  const { id } = await envSensorBody(event)
  if (!isEnvSensorMac(id)) {
    throw createError({ statusCode: 400, statusMessage: 'id がありません' })
  }
  const version = await rpc.update(tenantId, id).catch((e: Error) => {
    throw createError({ statusCode: 502, statusMessage: '配布中のファームを取り込めません', message: e.message })
  })
  if (version === null) {
    throw createError({ statusCode: 404, statusMessage: '端末が見つかりません' })
  }
  return { version }
})
