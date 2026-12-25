/**
 * 管理者の「相手の運行管理者をログアウト」: 1 台の運行管理者席へ、点呼受付の「いまの運行管理者」を未登録に戻す命令
 * (`seat_manager_logout`) を送る。席は点呼・通話・確認の途中なら断る (`utils/seat-manager-logout.ts`)。
 * 返事は画面の更新と同じ `GET /api/vein-fleet/study-check/:commandId` (命令の id で読むだけ)。
 *
 * 経路: 管理者 (browser JWT を Bearer + `{device_id}`) → 本 route (**role が `admin` の token だけ**。`utils/vein-device-command.ts`)
 *   → cf-alc-recorder `POST /tenants/:t/kiosk-command` (`{id}` を返す。購読 0 本なら 404)
 */
import { sendVeinDeviceCommand } from '../../utils/vein-device-command'
import { SEAT_MANAGER_LOGOUT_OP } from '../../utils/vein-fleet-relay'

export default defineEventHandler(event => sendVeinDeviceCommand(event, SEAT_MANAGER_LOGOUT_OP, '席のログアウトは管理者のみ実行できます'))
