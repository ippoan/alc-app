/**
 * 着信の位置の地図 (Google マップ) の鍵を返す: `{"key": string | null}`。
 *
 * 通すのは旧検知機の記録と同じ人 (管理者・点呼受付と運行管理者の席の鍵・LINE WORKS でログインした運行管理者)。
 * 鍵の呼び出し元の制限 (Referer) は名乗れるので守りにならない — **相手を確かめてから鍵を読む**。
 *
 * - 鍵が未設定・読めないときは `null` (画面は地図だけ出さず、表はそのまま使える)
 * - 鍵をログに出さない。public runtimeConfig にも載せない (binding は文字列でなく、起動時の freeze で deploy が落ちる)
 */
import { introspectCaller, resolveSecret } from '../utils/introspect-route'
import { decideLegacyAlcAccess } from '../utils/legacy-alc-relay'
import { decideWithLinkedManager } from '../utils/linked-manager'

export default defineEventHandler(async (event) => {
  const access = await decideWithLinkedManager(event, await introspectCaller(event), decideLegacyAlcAccess)
  if (!access.ok) {
    throw createError({ statusCode: access.status, statusMessage: access.status === 401 ? access.message : '地図は、運行管理者か管理者だけが見られます' })
  }

  // introspectCaller が通った時点で env は在る
  const { env } = event.context.cloudflare as { env: Record<string, unknown> }
  const key = await resolveSecret(env.GOOGLEMAP_KEY_SECRET).catch(() => null)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return { key: key || null }
})
