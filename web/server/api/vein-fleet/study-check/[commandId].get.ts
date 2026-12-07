/**
 * 管理者の「覚えを確かめる」(Refs ippoan/alc-app#813) の返事を読む。
 *
 * 経路: 管理者 (browser JWT を Bearer) → 本 route: introspect → **role が `admin` の token だけ**
 *   → cf-alc-recorder `GET /tenants/:t/commands/:commandId/result`
 *
 * recorder が 404 (= 端末からまだ返事が無い) なら `{ pending: true }` を 200 で返す。返事があれば中身をそのまま返す。
 * ★ tenant は introspect の tenant_id だけから決める
 */
// setResponseStatus は h3 から明示的に取る (request.post.ts と同じ理由)
import { getRouterParam, setResponseStatus } from 'h3'
import { introspectCaller } from '../../../utils/introspect-route'
import { buildVeinStudyCheckResultForward, decideVeinFleetAdminAccess } from '../../../utils/vein-fleet-relay'

export default defineEventHandler(async (event) => {
  const { claims, sharedSecret, recorder } = await introspectCaller(event)
  const access = decideVeinFleetAdminAccess(claims)
  if (!access.ok) {
    throw createError({ statusCode: access.status, statusMessage: access.message })
  }
  const fwd = buildVeinStudyCheckResultForward({ sharedSecret, tenantId: access.tenantId, commandId: getRouterParam(event, 'commandId') })
  if (!fwd) {
    throw createError({ statusCode: 400, statusMessage: '命令の id がありません' })
  }

  const res = await recorder.fetch(fwd.url, fwd.init)
  setResponseHeader(event, 'Content-Type', 'application/json')
  setResponseHeader(event, 'Cache-Control', 'no-store')
  if (res.status === 404) return JSON.stringify({ pending: true })
  setResponseStatus(event, res.status)
  return await res.text()
})
