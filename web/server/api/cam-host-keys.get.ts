/**
 * 録画タブの端末候補: テナントに登録済みの機体の鍵 (用途 kiosk / bp-station。label と `alarm:<fingerprint>`)。
 *
 * 経路: 管理者 (browser JWT を Bearer)
 *   → 本 route: introspect → **role が `admin` の token** を通す (運行管理者は下)
 *   → auth-worker `GET /device/setup/alarm-keys` (同じ JWT を cookie に載せる。`~/server/utils/cam-host-keys`)
 *
 * LINE WORKS でログインした運行管理者 (`linked-manager.ts`) には、**端末の名前を出すための `names` (id・名前・失効の印) だけ**を返す。
 * 担当付けの候補 (`keys`) と、ログイン中のアカウントが載る `seats` は管理者だけ。一覧が引けなければ 503。
 *
 * 一覧の失敗は (管理者には) status をそのまま返す (画面は候補が出ないだけで、カメラの登録はできる)。
 */
import { setResponseStatus } from 'h3'
import { buildAlarmKeysForward, parseAlarmKeyNames, parseCamHostKeys, parseDeskSeats, parseSeatKeys } from '../utils/cam-host-keys'
import { decideFirmwareAdminAccess } from '../utils/firmware-relay'
import { introspectCaller } from '../utils/introspect-route'
import { decideWithLinkedManager } from '../utils/linked-manager'

export default defineEventHandler(async (event) => {
  const caller = await introspectCaller(event)
  const { token, claims, authWorker } = caller
  const access = await decideWithLinkedManager(event, caller, decideFirmwareAdminAccess)
  if (!access.ok) {
    throw createError({ statusCode: access.status, statusMessage: access.status === 401 ? access.message : '管理者のみ参照できます' })
  }

  const fwd = buildAlarmKeysForward(token)
  setResponseHeader(event, 'Content-Type', 'application/json')
  setResponseHeader(event, 'Cache-Control', 'no-store')
  // 絞るのは「admin でない」ときすべて (通す role が増えても、名前以外を渡さない)
  if (claims.role !== 'admin') {
    const res = await authWorker.fetch(fwd.url, fwd.init).catch(() => null)
    if (res?.status !== 200) throw createError({ statusCode: 503, statusMessage: '端末の名前を取得できませんでした' })
    return { keys: [], names: parseAlarmKeyNames(await res.json()) }
  }
  const res = await authWorker.fetch(fwd.url, fwd.init)
  if (res.status !== 200) {
    setResponseStatus(event, res.status)
    return await res.text()
  }
  const json = await res.json()
  // keys = カメラの担当付けの候補 (kiosk だけ) / names = 名前付け用 (全用途・失効済み)
  // seats = テスト着信の宛先 (運行管理者席の鍵・失効を除く + 点呼受付のログインを保っている PC)
  return { keys: parseCamHostKeys(json), names: parseAlarmKeyNames(json), seats: [...parseSeatKeys(json), ...parseDeskSeats(json)] }
})
