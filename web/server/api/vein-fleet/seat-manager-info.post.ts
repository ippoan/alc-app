/**
 * 管理者の画面に出す「いまの運行管理者」: 1 台の運行管理者席へ、点呼受付に登録されている運行管理者を聞く命令
 * (`seat_manager_info`) を送る。席は社員の id だけを返す (名前は管理者の画面が引く)。読むだけで席は変えない。
 * 返事は画面の更新と同じ `GET /api/vein-fleet/study-check/:commandId` (命令の id で読むだけ)。
 *
 * 経路: 管理者 (browser JWT を Bearer + `{device_id}`) → 本 route (**role が `admin` の token だけ**。`utils/vein-device-command.ts`)
 *   → cf-alc-recorder `POST /tenants/:t/kiosk-command` (`{id}` を返す。購読 0 本なら 404)
 */
import { sendVeinDeviceCommand } from '../../utils/vein-device-command'
import { SEAT_MANAGER_INFO_OP } from '../../utils/vein-fleet-relay'

export default defineEventHandler(event => sendVeinDeviceCommand(event, SEAT_MANAGER_INFO_OP, '席の運行管理者は管理者のみ見られます'))
