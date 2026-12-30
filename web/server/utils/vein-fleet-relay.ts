/**
 * 全端末の指静脈の対応表 (モジュールの ID ↔ 乗務員) を管理者の画面に集める
 * (Refs ippoan/alc-app#436) の純粋ロジック。副作用 (introspect / fetch) は
 * server/api/vein-fleet/* と server/utils/introspect-route.ts。
 *
 * 流れ (ファームの更新の報告と同じ形。firmware-relay.ts):
 * 1. 管理者が `POST /api/vein-fleet/request` → recorder が購読中のキオスクへ
 *    `vein_list_request` の合図 (WebSocket)
 * 2. キオスクが自分の対応表を `POST /api/vein-fleet/report` → recorder の DO storage に保存し、
 *    管理者の購読へ `vein_list_updated` の合図 (WebSocket)
 * 3. 管理者の画面が合図を受けて `GET /api/vein-fleet` で引き直す
 *
 * ★ 報告の端末は **token の `sub` (端末の id) だけ**から決める。body の device_id は読まない。
 * ★ 対応表の中身の検査は recorder の `parseVeinListReport` 1 か所が持つ。ここに写さない。
 * ★ 生体データ (記録の中身) は通さない。どの ID に誰を置いたかだけ。
 */
import type { Forward, IntrospectClaims } from './print-relay'
import { RECORDER_BASE } from './print-relay'
import type { FirmwareAccess, PRINTER_INFO_OP } from './firmware-relay'
import { isFirmwareDeviceId } from './firmware-relay'

/** 一覧を見る・合図を出してよい利用者の role。 */
const VEIN_FLEET_ADMIN_ROLE = 'admin'

/** 一覧を見る・合図を出してよいか (pure)。**利用者の admin だけ。** */
export function decideVeinFleetAdminAccess(claims: IntrospectClaims): FirmwareAccess {
  if (!claims.active || !claims.tenant_id) {
    return { ok: false, status: 401, message: 'token が無効です' }
  }
  if (claims.role !== VEIN_FLEET_ADMIN_ROLE) {
    return { ok: false, status: 403, message: '指静脈の一覧は管理者のみ見られます' }
  }
  return { ok: true, tenantId: claims.tenant_id }
}

/**
 * recorder `/tenants/:t/vein-list-{request,report,status}` への forward request を組む。
 * `report` を渡したときだけ POST の body に載せる (`request` は空の POST、`status` は GET)。
 */
export function buildVeinListForward(input: {
  sharedSecret: string
  tenantId: string
  leaf: 'request' | 'report' | 'status'
  report?: Record<string, unknown>
}): Forward {
  const url = `${RECORDER_BASE}/tenants/${encodeURIComponent(input.tenantId)}/vein-list-${input.leaf}`
  if (input.leaf === 'status') {
    return { url, init: { method: 'GET', headers: { Authorization: input.sharedSecret } } }
  }
  return {
    url,
    init: {
      method: 'POST',
      headers: { Authorization: input.sharedSecret, 'Content-Type': 'application/json' },
      body: JSON.stringify(input.report ?? {}),
    },
  }
}

/**
 * 管理者の「覚えを確かめる」(Refs ippoan/alc-app#813) で端末へ送る命令。**この 1 種類に固定する** —
 * 端末は本番の鍵でもこの op だけは遠隔操作の設定に関係なく受ける (`utils/kiosk-remote.ts`) ので、
 * ここで他の op を通せる形にしない。枠を読むだけで書き換えず、記録の中身は返らない
 */
export const VEIN_STUDY_CHECK_OP = 'vein_study_check'

/** 命令の id の形 (recorder が振る UUID。path に載せるので字種を絞る) */
const COMMAND_ID_RE = /^[A-Za-z0-9-]{1,128}$/

/**
 * `POST /api/vein-fleet/study-check` の body を読む (pure)。`device_id` は 1 台だけ (`*` = 全端末は不可)、
 * `id` はモジュールの枠 (整数 10〜100)
 */
export function parseVeinStudyCheckBody(
  body: unknown,
): { ok: true, deviceId: string, id: number } | { ok: false, message: string } {
  const device = parseVeinDeviceBody(body)
  if (!device.ok) return device
  const id = (body as Record<string, unknown>).id
  if (typeof id !== 'number' || !Number.isInteger(id) || id < 10 || id > 100) {
    return { ok: false, message: 'id は 10〜100 で指定してください' }
  }
  return { ok: true, deviceId: device.deviceId, id }
}

/**
 * 管理者の「覚えを消す」(Refs ippoan/alc-app#813) で端末へ送る命令。**この 1 種類に固定する** —
 * 端末は本番の鍵でもこの op は遠隔操作の設定に関係なく受ける (`utils/kiosk-remote.ts`)。枠の持ち主の記録を
 * サーバーから取り直して**同じ枠に**書き直す (覚えが 0 に戻る)。対応表は変えず、記録の中身は返らない
 */
export const VEIN_RELEARN_RESET_OP = 'vein_relearn_reset'

/**
 * 管理者の「合わない覚えを消す」(Refs ippoan/alc-app#813) で端末へ送る命令。**この 1 種類に固定する** —
 * 端末は本番の鍵でもこの op は遠隔操作の設定に関係なく受ける (`utils/kiosk-remote.ts`)。枠の覚えのうち持ち主の指でない件を
 * 消す (確かめに通った件だけで同じ枠を書き直す)。対応表は変えず、記録の中身は返らない
 */
export const VEIN_STUDY_PRUNE_OP = 'vein_study_prune'

/**
 * 管理者の「画面を更新」(Refs ippoan/alc-app#813) で端末へ送る命令。**この 1 種類に固定する** — 端末は本番の鍵でも
 * この op は遠隔操作の設定に関係なく受ける (`utils/kiosk-remote.ts`)。画面を新しい版へ読み込み直すだけで生体データは扱わない
 */
export const VEIN_PAGE_UPDATE_OP = 'page_update'

/**
 * 管理者の「相手の運行管理者をログアウト」で運行管理者席へ送る命令。**この 1 種類に固定する** — 席は本番の鍵でもこの op は
 * 遠隔操作の設定に関係なく受ける (`utils/kiosk-remote.ts`)。点呼受付の「いまの運行管理者」を未登録に戻すだけ
 */
export const SEAT_MANAGER_LOGOUT_OP = 'seat_manager_logout'

/** 管理者の画面が、席の点呼受付に登録されている運行管理者を聞く命令 (読むだけ。社員の id と拡張の版だけが返る)。**この 1 種類に固定する** */
export const SEAT_MANAGER_INFO_OP = 'seat_manager_info'

/**
 * 管理者の「強制で開き直す」で端末へ送る命令。**この 1 種類に固定する**。画面を F5 と同じく読み込み直すだけ
 * (点呼・測定・通話の途中は端末が断る。`utils/kiosk-remote.ts`)
 */
export const PAGE_RELOAD_OP = 'page_reload'

/**
 * 管理者の「Windows のログを取る」で運行管理者席へ送る命令 (Refs ippoan/alc-app#1324)。**この 1 種類に固定する**。席の PC の Windows の
 * ログ (読む送り元は拠点カメラ拡張が決める) を報告メールで送らせるだけで、中身は返事に載らない
 */
export const WINDOWS_LOG_OP = 'windows_log'

/**
 * 管理者の「拡張を更新」で運行管理者席へ送る命令 (Refs ippoan/alc-app#1324)。**この 1 種類に固定する**。席の PC の拠点カメラ拡張に、
 * 更新の確認を始めさせるだけ (入れる版は拡張が決める。ここから版や URL は渡さない)
 */
export const EXTENSION_UPDATE_OP = 'extension_update'

/** Windows のログを 1 回に取れる幅の上限 (拡張と同じ 48 時間) */
const WINDOWS_LOG_MAX_SPAN_MS = 48 * 60 * 60 * 1000

/** 命令の args を body から読んだ結果 */
export type VeinCommandArgs = { ok: true, args: Record<string, unknown> } | { ok: false, message: string }

/** `POST /api/vein-fleet/windows-log` の body の期間を読む (pure)。`from_ms`・`to_ms` は UTC のミリ秒の整数。ほかの値は運ばない */
export function parseWindowsLogArgs(body: unknown): VeinCommandArgs {
  const { from_ms: from, to_ms: to } = body as Record<string, unknown>
  if (typeof from !== 'number' || typeof to !== 'number' || !Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from >= to) {
    return { ok: false, message: '期間を指定してください' }
  }
  if (to - from > WINDOWS_LOG_MAX_SPAN_MS) return { ok: false, message: '期間は 48 時間までです' }
  return { ok: true, args: { from_ms: from, to_ms: to } }
}

/** 管理者の命令の op (body から op を読まないため、route ごとにどれかを固定で渡す) */
type VeinFleetAdminOp = typeof VEIN_STUDY_CHECK_OP | typeof VEIN_RELEARN_RESET_OP | typeof VEIN_STUDY_PRUNE_OP | typeof VEIN_PAGE_UPDATE_OP | typeof PRINTER_INFO_OP | typeof SEAT_MANAGER_LOGOUT_OP | typeof SEAT_MANAGER_INFO_OP | typeof PAGE_RELOAD_OP | typeof WINDOWS_LOG_OP | typeof EXTENSION_UPDATE_OP

/** recorder `POST /tenants/:t/kiosk-command` への forward request (`{device_id, op, args}`)。プリンターの「機種を調べる」も使う */
export function buildVeinAdminCommandForward(op: VeinFleetAdminOp, input: {
  sharedSecret: string
  tenantId: string
  deviceId: string
}, args: Record<string, unknown>): Forward {
  return {
    url: `${RECORDER_BASE}/tenants/${encodeURIComponent(input.tenantId)}/kiosk-command`,
    init: {
      method: 'POST',
      headers: { 'Authorization': input.sharedSecret, 'Content-Type': 'application/json' },
      body: JSON.stringify({ device_id: input.deviceId, op, args }),
    },
  }
}

/** `POST /api/vein-fleet/page-update` の body を読む (pure)。`device_id` は 1 台だけ (`*` = 全端末は不可) */
export function parseVeinDeviceBody(body: unknown): { ok: true, deviceId: string } | { ok: false, message: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, message: 'body がありません' }
  const deviceId = (body as Record<string, unknown>).device_id
  if (!isFirmwareDeviceId(deviceId)) return { ok: false, message: '端末を 1 台選んでください' }
  return { ok: true, deviceId }
}

/** recorder `POST /tenants/:t/kiosk-command` への forward request (op は {@link VEIN_PAGE_UPDATE_OP} 固定、args は空) */
export function buildVeinPageUpdateForward(input: {
  sharedSecret: string
  tenantId: string
  deviceId: string
}): Forward {
  return buildVeinAdminCommandForward(VEIN_PAGE_UPDATE_OP, input, {})
}

/** recorder `POST /tenants/:t/kiosk-command` への forward request (op は {@link VEIN_STUDY_CHECK_OP} 固定) */
export function buildVeinStudyCheckForward(input: {
  sharedSecret: string
  tenantId: string
  deviceId: string
  id: number
}): Forward {
  return buildVeinAdminCommandForward(VEIN_STUDY_CHECK_OP, input, { id: input.id })
}

/**
 * recorder `POST /tenants/:t/kiosk-command` への forward request (op は {@link VEIN_RELEARN_RESET_OP} 固定)。
 * body の形と検査は覚えの確かめと同じ ({@link parseVeinStudyCheckBody})。返事は同じ `study-check/:commandId` で読む
 */
export function buildVeinRelearnResetForward(input: {
  sharedSecret: string
  tenantId: string
  deviceId: string
  id: number
}): Forward {
  return buildVeinAdminCommandForward(VEIN_RELEARN_RESET_OP, input, { id: input.id })
}

/**
 * recorder `POST /tenants/:t/kiosk-command` への forward request (op は {@link VEIN_STUDY_PRUNE_OP} 固定)。
 * body の形と検査は覚えの確かめと同じ ({@link parseVeinStudyCheckBody})。返事は同じ `study-check/:commandId` で読む
 */
export function buildVeinStudyPruneForward(input: {
  sharedSecret: string
  tenantId: string
  deviceId: string
  id: number
}): Forward {
  return buildVeinAdminCommandForward(VEIN_STUDY_PRUNE_OP, input, { id: input.id })
}

/** recorder `GET /tenants/:t/commands/:id/result` への forward request。命令の id の形が外れていれば null */
export function buildVeinStudyCheckResultForward(input: {
  sharedSecret: string
  tenantId: string
  commandId: unknown
}): Forward | null {
  if (typeof input.commandId !== 'string' || !COMMAND_ID_RE.test(input.commandId)) return null
  return {
    url: `${RECORDER_BASE}/tenants/${encodeURIComponent(input.tenantId)}/commands/${input.commandId}/result`,
    init: { method: 'GET', headers: { Authorization: input.sharedSecret } },
  }
}
