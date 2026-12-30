/**
 * 管理者の「Windows のログを取る」(Refs ippoan/alc-app#1324): 1 台の運行管理者席へ、その PC の Windows のログを読んで
 * 報告メールで送る命令 (`windows_log`) を送る。渡せるのは期間 (48 時間以内) だけ。ログの中身は返事に載らない (件数だけ)。
 * 返事は画面の更新と同じ `GET /api/vein-fleet/study-check/:commandId` (命令の id で読むだけ)。
 *
 * 経路: 管理者 (browser JWT を Bearer + `{device_id, from_ms, to_ms}`) → 本 route (**role が `admin` の token だけ**。`utils/vein-device-command.ts`)
 *   → cf-alc-recorder `POST /tenants/:t/kiosk-command` (`{id}` を返す。購読 0 本なら 404)
 */
import { sendVeinDeviceCommand } from '../../utils/vein-device-command'
import { WINDOWS_LOG_OP, parseWindowsLogArgs } from '../../utils/vein-fleet-relay'

export default defineEventHandler(event => sendVeinDeviceCommand(event, WINDOWS_LOG_OP, 'Windows のログは管理者のみ取れます', parseWindowsLogArgs))
