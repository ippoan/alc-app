/**
 * 管理者の「拡張を更新」(Refs ippoan/alc-app#1324): 1 台の運行管理者席へ、その PC の拠点カメラ拡張に更新の確認を
 * 始めさせる命令 (`extension_update`) を送る。始めたかどうかだけが返り、入れ替わるのは待たない。
 * 返事は画面の更新と同じ `GET /api/vein-fleet/study-check/:commandId` (命令の id で読むだけ)。
 *
 * 経路: 管理者 (browser JWT を Bearer + `{device_id}`) → 本 route (**role が `admin` の token だけ**。`utils/vein-device-command.ts`)
 *   → cf-alc-recorder `POST /tenants/:t/kiosk-command` (`{id}` を返す。購読 0 本なら 404)
 */
import { sendVeinDeviceCommand } from '../../utils/vein-device-command'
import { EXTENSION_UPDATE_OP } from '../../utils/vein-fleet-relay'

export default defineEventHandler(event => sendVeinDeviceCommand(event, EXTENSION_UPDATE_OP, '拡張の更新は管理者のみ行えます'))
