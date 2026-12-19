/**
 * 管理者の画面で端末に名前を付ける: auth-worker の端末の登録簿 (鍵) のラベル一覧
 * (Refs ippoan/alc-cam#2)。
 *
 * 経路: 管理者・LINE WORKS でログインした運行管理者 (browser JWT を Bearer)
 *   → 本 route: introspect → **role が `admin` の token と、結び付いた社員が運行管理者の `viewer` だけ**通す (`linked-manager.ts`)
 *   → auth-worker `GET /internal/device-labels` (firmware/devices.get.ts と同じ登録簿)
 *
 * 応答にはテナントの全 role の端末が載る。**返すのは端末の id・名前・失効の印だけ** (運行管理者も読むので、ほかの物を足さない)。
 * ラベルは飾りなので、登録簿が取れなくても 200 `{devices: []}` で返す (画面は名前なしで出す)。
 *
 * ★ tenant_id は introspect の結果だけを使う。
 */
import { decideFirmwareAdminAccess, loadDeviceLabelRows } from '../utils/firmware-relay'
import { introspectCaller } from '../utils/introspect-route'
import { decideWithLinkedManager } from '../utils/linked-manager'

export default defineEventHandler(async (event) => {
  const caller = await introspectCaller(event)
  const { sharedSecret, authWorker } = caller
  const access = await decideWithLinkedManager(event, caller, decideFirmwareAdminAccess)
  if (!access.ok) {
    throw createError({ statusCode: access.status, statusMessage: access.message })
  }

  // 名前を引くだけの画面なので、失効済みの鍵も返させる (`revoked` で印を付ける)
  const rows = await loadDeviceLabelRows(authWorker, { sharedSecret, tenantId: access.tenantId }, true)
  setResponseHeader(event, 'Content-Type', 'application/json')
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return { devices: rows ?? [] }
})
