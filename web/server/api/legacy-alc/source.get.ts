/**
 * このテナントに旧アルコール検知機の PC が在るか (`{present}`) を返す (Refs ippoan/alc-app#1114)。端末の一覧は返さない。
 * 「旧検知機」タブを出すかだけに使う。**見た目のためで、守りではない** — 記録を読む口 (`read`) の認可はこれに関係しない
 * (条件と注意は `app/components/ManagerDashboard.vue` のタブの定義の所)。
 *
 * 経路: `read` と同じ人 (`utils/legacy-alc-access.ts`) → cf-alc-recorder `GET /tenants/:t/legacy-alc-source`
 * ★ tenant は introspect の tenant_id だけから決める
 */
// setResponseStatus は h3 から明示的に取る (vein-fleet/request.post.ts と同じ理由)
import { setResponseStatus } from 'h3'
import { introspectLegacyAlcViewer } from '../../utils/legacy-alc-access'
import { buildLegacyAlcSourceForward } from '../../utils/legacy-alc-relay'

export default defineEventHandler(async (event) => {
  const { tenantId, sharedSecret, recorder } = await introspectLegacyAlcViewer(event)
  const fwd = buildLegacyAlcSourceForward({ sharedSecret, tenantId })
  const res = await recorder.fetch(fwd.url, fwd.init)
  setResponseStatus(event, res.status)
  setResponseHeader(event, 'Content-Type', 'application/json')
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return await res.text()
})
