/**
 * 管理者の「強制で開き直す」: 1 台の端末へ、画面を F5 と同じく読み込み直す命令 (`page_reload`) を送る。
 * 「画面を更新」と違い、入力途中でも開き直す。点呼・測定・通話などの使用中は端末が断る (`utils/kiosk-remote.ts`)。
 * 返事は画面の更新と同じ `GET /api/vein-fleet/study-check/:commandId` (命令の id で読むだけ)。
 *
 * 経路: 管理者 (browser JWT を Bearer + `{device_id}`) → 本 route (**role が `admin` の token だけ**。`utils/vein-device-command.ts`)
 *   → cf-alc-recorder `POST /tenants/:t/kiosk-command` (`{id}` を返す。購読 0 本なら 404)
 */
import { sendVeinDeviceCommand } from '../../utils/vein-device-command'
import { PAGE_RELOAD_OP } from '../../utils/vein-fleet-relay'

export default defineEventHandler(event => sendVeinDeviceCommand(event, PAGE_RELOAD_OP, '画面の開き直しは管理者のみ実行できます'))
