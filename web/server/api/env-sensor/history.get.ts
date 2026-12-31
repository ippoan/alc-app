/**
 * 管理画面「環境センサー」の履歴 (`?id=&from=&to=&step=`、時刻と間隔は ms)。管理者だけ。
 * 1 回に 31 日まで。`step` ごとの平均、0 なら測定そのまま (CSV 用)
 */
import { envSensorCaller, isEnvSensorMac } from '../../utils/env-sensor'

const MAX_RANGE_MS = 31 * 24 * 3600 * 1000

export default defineEventHandler(async (event) => {
  const { rpc, tenantId } = await envSensorCaller(event, 'admin')
  const q = getRequestURL(event).searchParams
  const id = q.get('id')
  const [from, to, step] = ['from', 'to', 'step'].map(k => /^\d{1,15}$/.test(q.get(k) ?? '') ? Number(q.get(k)) : NaN) as [number, number, number]
  if (!isEnvSensorMac(id) || Number.isNaN(step) || !(to > from) || to - from > MAX_RANGE_MS) {
    throw createError({ statusCode: 400, statusMessage: '期間か端末の指定が違います' })
  }
  const rows = await rpc.history(tenantId, id, from, to, step)
  if (rows === null) {
    throw createError({ statusCode: 404, statusMessage: '端末が見つかりません' })
  }
  return { rows }
})
