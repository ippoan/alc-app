/**
 * 運行管理者の画面の「旧検知機」(Refs ippoan/alc-app#1114) の返事を読む。
 *
 * 経路: 頼む口 (`read.post.ts`) と同じ人 → 本 route: introspect → 見てよい人か (`utils/legacy-alc-access.ts`)
 *   → cf-alc-recorder `GET /tenants/:t/commands/:commandId/result`
 *
 * 返事がまだなら `{ pending: true }`、揃ったら `{ replies }`。**先に中身を見て、この命令の返事だと確かめてから**
 * `?take=1` で取り出して消す (氏名が載るので残さない)。ほかの命令の結果は 404 で、消しもしない。
 * `take` を知らない古い recorder は消さずに同じ中身を返すので、表は出る
 */
// setResponseStatus は h3 から明示的に取る (vein-fleet/request.post.ts と同じ理由)
import { getRouterParam, setResponseStatus } from 'h3'
import { introspectLegacyAlcViewer } from '../../../utils/legacy-alc-access'
import { readLegacyAlcReplies } from '../../../utils/legacy-alc-relay'
import { buildVeinStudyCheckResultForward } from '../../../utils/vein-fleet-relay'

export default defineEventHandler(async (event) => {
  const { tenantId, sharedSecret, recorder } = await introspectLegacyAlcViewer(event)
  const fwd = buildVeinStudyCheckResultForward({ sharedSecret, tenantId, commandId: getRouterParam(event, 'commandId') })
  if (!fwd) {
    throw createError({ statusCode: 400, statusMessage: '命令の id がありません' })
  }
  setResponseHeader(event, 'Content-Type', 'application/json')
  setResponseHeader(event, 'Cache-Control', 'no-store')

  const peek = await recorder.fetch(fwd.url, fwd.init)
  if (peek.status === 404) return JSON.stringify({ pending: true })
  if (!peek.ok) {
    setResponseStatus(event, peek.status)
    return await peek.text()
  }
  const replies = readLegacyAlcReplies(await peek.json())
  if (replies === 'not_found') {
    throw createError({ statusCode: 404, statusMessage: '旧検知機の記録の返事ではありません' })
  }
  if (replies === 'pending') return JSON.stringify({ pending: true })
  // 消すだけ (中身は上で読んだもの)。消せなくても表は出す
  await recorder.fetch(`${fwd.url}?take=1`, fwd.init).catch(() => {})
  return JSON.stringify({ replies })
})
