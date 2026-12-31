/** 管理画面「環境センサー」の一覧 (端末と最新の値)。管理者だけ。Wi-Fi のパスワードは返らない */
import { envSensorCaller } from '../../utils/env-sensor'

export default defineEventHandler(async (event) => {
  const { rpc, tenantId } = await envSensorCaller(event, 'admin')
  return { devices: await rpc.devices(tenantId) }
})
