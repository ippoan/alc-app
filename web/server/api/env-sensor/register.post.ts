/**
 * 管理画面「環境センサー」で、USB でつないだ端末を登録する (`{mac, name, token}`)。管理者だけ。
 * `token` は画面が作って端末にも入れる鍵 (小文字 hex 64 文字)。worker にはハッシュだけが残る。
 * 登録済みの端末は名前と鍵を入れ直す。★ 鍵はログにもエラーにも出さない
 */
import { envSensorBody, envSensorCaller, isEnvSensorMac } from '../../utils/env-sensor'

export default defineEventHandler(async (event) => {
  const { rpc, tenantId } = await envSensorCaller(event, 'admin')
  const { mac, name, token } = await envSensorBody(event)
  const label = typeof name === 'string' ? name.trim() : ''
  if (!isEnvSensorMac(mac) || !label || label.length > 40 || typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) {
    throw createError({ statusCode: 400, statusMessage: '名前か端末の形が違います' })
  }
  if (!await rpc.register(tenantId, mac, label, token)) {
    throw createError({ statusCode: 409, statusMessage: 'ほかで登録されている端末です' })
  }
  return { ok: true }
})
