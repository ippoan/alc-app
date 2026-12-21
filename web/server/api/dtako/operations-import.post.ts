/**
 * 点呼簿の「運行を取り込む」(Refs ippoan/alc-app#1214): 指定した読取日 (JST) にカードを読んだ運行を、今すぐ取り込ませる。
 * 進み具合は `GET /api/dtako/operations-import-status`。
 *
 * 経路: 管理者・運行管理者 (LINE WORKS ログイン)・運行管理者席 (token を Bearer + `{read_date}`)
 *   → 本 route: introspect → 通してよい人か (`utils/operations-import-access.ts`) → 読取日の検査
 *   → dtako-scraper-relay `POST /kintai-relay/dtako-alc-upload-recent` (SCRAPER_RELAY + X-Alc-Proxy-Secret) に `{tenant_id, read_date}`
 *   → relay の応答 (202 `{queued}` / 404 / 5xx) を素通しする
 *
 * ★ tenant は introspect の tenant_id だけ。body からは `read_date` しか読まない
 */
import { introspectOperationsImporter, passRelay } from '../../utils/operations-import-access'
import { OPERATIONS_IMPORT_PATH, buildRelayPostForward, parseReadDate } from '../../utils/operations-import'

export default defineEventHandler(async (event) => {
  const caller = await introspectOperationsImporter(event)
  const body = (await readBody(event).catch(() => undefined)) as { read_date?: unknown } | null | undefined
  const readDate = parseReadDate(body?.read_date)
  if (!readDate) {
    throw createError({ statusCode: 400, statusMessage: '読取日は今日までの日付を YYYY-MM-DD で指定してください' })
  }
  return passRelay(event, caller.relay, buildRelayPostForward(OPERATIONS_IMPORT_PATH, caller, { read_date: readDate }))
})
