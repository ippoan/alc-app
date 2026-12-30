/**
 * 開発用の遠隔操作 (Refs ippoan/alc-app-s3#352)。auth-worker の MCP の tool (`kiosk_command`) から、
 * このキオスクがつかんでいる Vein Station を、本物の画面と同じ道具 (端末の鍵・対応表・同期) のまま操る。
 *
 * 経路: MCP → recorder `POST /kiosk-command` → 購読 WS に `kiosk_command` → **ここ** →
 *   `POST /api/kiosk-remote/result` (端末の token) → recorder の `cmdres:<id>` → MCP が取る
 *
 * ★ **開発用の端末 (鍵に `dev_device` の印) で、端末設定をオンにしたキオスクだけ**が実行する (既定はオフ)。
 *   本番の端末は設定をオンにしても実行しない (印は端末の localStorage ではなく、サーバーが発行した鍵の中身で見る)
 * ★ 宛先 (`device_id`) が自分でない命令は実行しない (`*` は全キオスク)。購読の合図は全キオスクに届くため
 * ★ 指静脈の記録の中身 (16 進) は返さない。シリアルの行は `redactVeinLine` で伏せてから返す
 * ★ **例外は `vein_study_check` と `vein_relearn_reset` と `vein_study_prune` の 3 種類だけ** (Refs ippoan/alc-app#813)。システム管理者の画面
 *   (`VeinFleetManager`) から本番の端末の枠の覚えを確かめる・消すため、**本番の鍵でも・端末設定がオフでも**受ける。
 *   確かめは読むだけで枠を書き換えない。消すは枠の持ち主の記録をサーバーから取り直して**同じ枠に**書き直すだけ
 *   (対応表の持ち主・番号は変えない)。どちらも記録の中身も点数も返さない。宛先は自分 1 台だけ (`*` は受けない)。
 *   機体が使用中 (照合中・登録中) なら触らずに `error: 'device_busy'` を返す
 * ★ `page_update` (管理者の「画面を更新」) も同じ扱いで本番の端末でも受ける。生体データは扱わず、画面を新しい版へ
 *   読み込み直すだけ (判定と入れ替えは `~/plugins/app-update.client` の gate。新しい reload の経路は作らない)
 * ★ `seat_manager_logout` (管理者の「相手の運行管理者をログアウト」) も同じ扱い (自分 1 台宛てだけ)。点呼受付の「いまの運行管理者」を
 *   未登録に戻すだけで、点呼・通話・確認の途中なら `error: 'device_busy'` で断る (`utils/seat-manager-logout`)
 * ★ `seat_manager_info` (管理者の画面の「いまの運行管理者」) も同じ扱い (自分 1 台宛てだけ)。登録されている社員の id と、
 *   この PC の拠点カメラ拡張の版だけを返し、何も変えない
 * ★ `extension_update` (管理者の「拡張を更新」。Refs ippoan/alc-app#1324) も同じ扱い (自分 1 台宛てだけ)。拠点カメラ拡張に更新の確認を
 *   始めさせるだけ (画面には何も出さない・点呼や通話の途中でも受ける)。入れ替わるのは待たない
 * ★ `page_reload` (管理者の「強制で開き直す」= F5) も同じ扱い (自分 1 台宛てだけ)。新しい版の有無・入力途中・別のタブは見ない。
 *   断るのは、点呼・測定・通話などの使用中と、機体の更新中・途中で切れない処理の最中だけ (`isForceReloadRefused`)
 * ★ `print_doc` (管理者の「拠点 PC で刷る」。Refs ippoan/alc-app#1191) も同じ扱いで本番の端末でも受ける (自分 1 台宛てだけ)。
 *   どのタブ・通常点呼の表が出ているかに関係なく、この端末の保存済みのプリンターの設定で、日報・ETC の PDF を
 *   拠点カメラ拡張へ送るだけ (画面には何も出さない・確認も求めない)。結果は段・宛先・理由で返す
 * ★ `printer_info` (管理者の「機種を調べる」。Refs ippoan/alc-app#1191) も同じ扱い (自分 1 台宛てだけ)。宛先は命令から運ばず、
 *   この端末の保存済みのプリンターを拠点カメラ拡張に問い合わせ、機種名と受ける形式を返すだけ
 * ★ `windows_log` (管理者の「Windows のログを取る」。Refs ippoan/alc-app#1324) も同じ扱い (自分 1 台宛てだけ)。この PC の Windows のログを
 *   拠点カメラ拡張に読ませて報告メールで送るだけ (画面には何も出さない・点呼や通話の途中でも受ける)。返事は件数だけ
 * ★ `log_upload` (溜めた行を今すぐ上げる) も、自分 1 台宛てなら本番の端末でも受ける。中身は 10 分ごとに自動で上げている
 *   ものと同じ (生体の中身は `redactVeinLine` で伏せてある)。`*` 宛ては今までどおり開発用の端末だけ
 * ★ `legacy_alc_read` (旧アルコール検知機の記録を読む。Refs ippoan/alc-app#1114) は、**フォルダを設定した運行管理者席だけ**が
 *   本番の鍵でも・端末設定がオフでも・`*` 宛てでも受ける。命令の args は使わず、読むのはその PC に保存したフォルダだけ
 */
import type { DeepReadonly, Ref } from 'vue'
import type { RequestTokenScope } from '~/utils/api'
import { attemptPrintDoc } from '~/utils/print-send'
import { PRINT_MESSAGES, pickPrintFormat, printReplyOutcome, type PrintDocKind } from '~/utils/print-docs'
import { askExtension, readExtensionVersion, startExtensionUpdate } from '~/utils/alc-cam-extension'
import { isDevDeviceToken } from '~/utils/token-selection'
import { identifyVeinModuleEmployee, matchVeinModuleEmployee, prepareVeinModuleRecord, readVeinModuleStudy, relearnOnHit, relearnVeinModuleSlot, setVeinMatchScreen } from '~/utils/vein-module'
import { checkVeinModuleStudy, getDevicePrinter } from '~/utils/api'
import { addThisDeviceFinger } from '~/composables/useVeinAddDevice'
import type { VeinModulePort } from '~/utils/vein-module'
import { deleteVeinModuleEntry, loadVeinModuleEntries } from '~/utils/vein-db'
import { redactVeinLine, snapshotVeinLines } from '~/utils/vein-line-log'
import type { VeinMatchResult } from '~/composables/useVeinSerial'
import { holdVeinAuto } from '~/composables/useVeinSerial'
import { isSerialOtaRunning } from '~/composables/useSerialOta'
import { holdReloadWhile, isForceReloadRefused, useKioskScreen } from '~/composables/useKioskScreen'
import type { AppUpdateApplyNowResult } from '~/utils/app-update-gate'
import { LEGACY_ALC_READ_OP } from '~/utils/legacy-alc'
import { logoutSeatManager, storedSeatManagerId } from '~/utils/seat-manager-logout'
// 型だけ。実物を import すると、報告メールの鍵 (useShareKeyResponder) から端末の鍵 (useDeviceToken) へ戻る import の輪ができる
import type { runWindowsLog } from '~/utils/windows-log'
import { isOwnLegacyAlcRequest } from '~/utils/legacy-alc-request'
import { answerLegacyAlcRead, hasLegacyAlcDir, type LegacyAlcDirs } from '~/utils/legacy-alc-source'

/** 本番の端末でも (端末設定に関係なく) 受ける、読むだけの op (Refs ippoan/alc-app#813) */
export const KIOSK_STUDY_CHECK_OP = 'vein_study_check'

/** 本番の端末でも (端末設定に関係なく) 受ける、枠の覚えを消す op (持ち主の記録で同じ枠を書き直す。Refs ippoan/alc-app#813) */
export const KIOSK_RELEARN_RESET_OP = 'vein_relearn_reset'

/**
 * 本番の端末でも (端末設定に関係なく) 受ける、枠の覚えのうち持ち主の指でない件を消す op (確かめに通った件だけで同じ枠を
 * 書き直す。照合の後の手入れ `relearnOnHit` と同じ処理。Refs ippoan/alc-app#813)
 */
export const KIOSK_STUDY_PRUNE_OP = 'vein_study_prune'

/** 本番の端末でも (端末設定に関係なく) 受ける、画面を新しい版へ読み込み直す op (Refs ippoan/alc-app#813) */
export const KIOSK_PAGE_UPDATE_OP = 'page_update'

/** 本番の端末でも (端末設定に関係なく) 受ける、画面を F5 と同じく開き直す op */
export const KIOSK_PAGE_RELOAD_OP = 'page_reload'

/** 本番の端末でも (端末設定に関係なく) 受ける、日報・ETC を自分のプリンターで刷る op (Refs ippoan/alc-app#1191) */
export const KIOSK_PRINT_DOC_OP = 'print_doc'

/** 本番の端末でも (端末設定に関係なく) 受ける、自分のプリンターの機種を拡張に問い合わせる op (Refs ippoan/alc-app#1191) */
export const KIOSK_PRINTER_INFO_OP = 'printer_info'

/** 本番の端末でも (端末設定に関係なく) 受ける、点呼受付の席の運行管理者をログアウトさせる op */
export const KIOSK_SEAT_MANAGER_LOGOUT_OP = 'seat_manager_logout'

/** 本番の端末でも (端末設定に関係なく) 受ける、点呼受付の席の運行管理者 (社員の id) と拡張の版を返す op */
export const KIOSK_SEAT_MANAGER_INFO_OP = 'seat_manager_info'

/** 本番の端末でも (端末設定に関係なく) 受ける、この PC の Windows のログを報告メールで送る op (Refs ippoan/alc-app#1324) */
export const KIOSK_WINDOWS_LOG_OP = 'windows_log'

/** 本番の端末でも (端末設定に関係なく) 受ける、この PC の拠点カメラ拡張に更新の確認を始めさせる op (Refs ippoan/alc-app#1324) */
export const KIOSK_EXTENSION_UPDATE_OP = 'extension_update'

/** システム管理者の画面から本番の端末へ送る op (自分 1 台宛てなら端末設定・開発用の鍵に関係なく受ける) */
const ADMIN_SLOT_OPS: ReadonlySet<string> = new Set([KIOSK_STUDY_CHECK_OP, KIOSK_RELEARN_RESET_OP, KIOSK_STUDY_PRUNE_OP, KIOSK_PAGE_UPDATE_OP, KIOSK_PRINT_DOC_OP, KIOSK_PRINTER_INFO_OP, KIOSK_SEAT_MANAGER_LOGOUT_OP, KIOSK_SEAT_MANAGER_INFO_OP, KIOSK_PAGE_RELOAD_OP, KIOSK_WINDOWS_LOG_OP, KIOSK_EXTENSION_UPDATE_OP])

/** 拡張の `printer_info` の返事を待つ上限 (拡張がプリンターへ問い合わせる上限 15 秒より少し長く) */
export const PRINTER_INFO_TIMEOUT_MS = 20_000

/** `print_doc` の args。`unko_no` は数字だけ 32 桁まで (theearth の運行NO は 22 桁)・`kind` は daily / etc・`label` (文書名に添える車両) は 40 字まで */
export function parsePrintDocArgs(args: Record<string, unknown>): { unkoNo: string, kind: PrintDocKind, label: string } | null {
  const { unko_no: unkoNo, kind, label } = args
  if (typeof unkoNo !== 'string' || !/^[0-9]{1,32}$/.test(unkoNo)) return null
  if (kind !== 'daily' && kind !== 'etc') return null
  if (label !== undefined && (typeof label !== 'string' || label.length > 40)) return null
  return { unkoNo, kind, label: label || `運行 ${unkoNo}` }
}

/**
 * `print_doc` を実行して返事の中身を返す。投げない。
 * `{done, ok, op, target, format?, stage?, reason?}` (段・宛先・理由・送った形式は通常点呼の表と同じ中身)。args の形が違えば `error: 'bad_args'`
 */
async function runPrintDoc(cmd: KioskCommand): Promise<Record<string, unknown>> {
  const args = parsePrintDocArgs(cmd.args)
  if (!args) return { done: true, ok: false, op: cmd.op, error: 'bad_args' }
  const { target, outcome } = await attemptPrintDoc(getDevicePrinter, { unko_no: args.unkoNo, registration_number: null, vehicle_name: args.label }, args.kind)
  console.log(`[kiosk-remote] 印刷 id=${cmd.id} ok=${outcome.ok}${outcome.ok ? '' : ` stage=${outcome.stage}`}`)
  return outcome.ok
    ? { done: true, ok: true, op: cmd.op, target, ...pickPrintFormat(outcome.format) }
    : { done: true, ok: false, op: cmd.op, target, stage: outcome.stage, reason: outcome.reason }
}

/**
 * `printer_info` を実行して返事の中身を返す。投げない。宛先は {@link runPrintDoc} と同じく端末の保存済みのプリンター。
 * 拡張の返事は `{ok: true, model, formats}` か `{ok: false, error}` (旧拡張は `{error: 'unknown'}`)。
 * 成功は `{done, ok: true, op, target, model, formats}` (機種名はプリンターが名乗らなければ null)、
 * 失敗は `{done, ok: false, op, target, stage, reason}` (段は印刷と同じ: 設定 / 拡張 (無い・古い・返事が無い) / プリンター)
 */
async function runPrinterInfo(cmd: KioskCommand): Promise<Record<string, unknown>> {
  const fail = (target: string | null, stage: string, reason: string) => ({ done: true, ok: false, op: cmd.op, target, stage, reason })
  let printer: string | null
  try {
    printer = (await getDevicePrinter()).printer
  }
  catch (e) {
    return fail(null, 'setting', (e as Error).message)
  }
  if (!printer) return fail(null, 'setting', PRINT_MESSAGES.noPrinter)
  const sent = await askExtension({ type: 'printer_info', printer }, PRINTER_INFO_TIMEOUT_MS)
  if (sent.kind === 'absent') return fail(printer, 'extension', '拠点カメラ拡張が見つかりません (absent)')
  if (sent.kind === 'timeout') return fail(printer, 'extension', `${PRINTER_INFO_TIMEOUT_MS / 1000} 秒待っても返事がありません (timeout)`)
  const r = sent.reply as { ok?: unknown, model?: unknown, formats?: unknown } | null
  const outcome = printReplyOutcome(r)
  // 古い拡張 (`{error: 'unknown'}`)・形の違う返事・`{ok: false, error}` (宛先が不正・古い host・プリンターの失敗) は、印刷の返事と同じ段と理由にする
  if (!outcome.ok) return fail(printer, outcome.stage, outcome.reason)
  const model = typeof r!.model === 'string' && r!.model ? r!.model : null
  const formats = Array.isArray(r!.formats) ? r!.formats.filter(f => typeof f === 'string') : []
  console.log(`[kiosk-remote] 機種 id=${cmd.id} model=${model ?? '(none)'}`)
  return { done: true, ok: true, op: cmd.op, target: printer, model, formats }
}

/**
 * 管理者の命令を受けられる最初の画面の版 (Refs ippoan/alc-app#813)。これより古い画面は命令を知らずに黙って捨てる
 * ので、管理画面 (`VeinFleetManager`) はボタンを押させない
 */
export const KIOSK_OP_MIN_VERSION: Readonly<Record<typeof KIOSK_STUDY_CHECK_OP | typeof KIOSK_RELEARN_RESET_OP | typeof KIOSK_STUDY_PRUNE_OP | typeof KIOSK_PAGE_UPDATE_OP | typeof KIOSK_PAGE_RELOAD_OP, string>> = {
  [KIOSK_STUDY_CHECK_OP]: 'v0.0.637',
  [KIOSK_RELEARN_RESET_OP]: 'v0.0.639',
  [KIOSK_STUDY_PRUNE_OP]: 'v0.0.686',
  [KIOSK_PAGE_UPDATE_OP]: 'v0.0.646',
  [KIOSK_PAGE_RELOAD_OP]: 'v0.0.1064',
}

/** この画面の版 (`runtimeConfig.public.appVersion`。画面の右下の版の表示と同じ値。本番はタグ、staging は commit SHA、手元は `dev`) */
export function kioskAppVersion(): string {
  return String(useRuntimeConfig().public.appVersion)
}

/**
 * 画面の版 `version` が `min` (`v0.0.637` の形) 以上か。版が無い (報告に載らない古い画面) は false。
 * タグの形でない版 (`dev`・staging の commit SHA) は main から作った開発中の画面なので比べずに true
 */
export function kioskVersionAtLeast(version: string | null | undefined, min: string): boolean {
  if (!version) return false
  const parse = (v: string) => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v)?.slice(1).map(Number)
  const have = parse(version)
  if (!have) return version === 'dev' || /^[0-9a-f]{40}$/.test(version)
  const want = parse(min)!
  for (let i = 0; i < 3; i++) {
    if (have[i] !== want[i]) return have[i]! > want[i]!
  }
  return true
}

/** 端末設定の key (localStorage)。`'1'` でオン */
export const KIOSK_REMOTE_KEY = 'alc-kiosk-remote'

/** 指静脈の端末 (Vein Station / Vein Base) のファームの更新の target (機体の FLAVOR で中身を引き分ける) */
export const VEIN_FIRMWARE_TARGET = 'timecard-station'

/** `serial` の応答を待てる上限 (MCP 側の待ちより短く) */
const SERIAL_WAIT_MAX_MS = 100_000

export function readKioskRemoteEnabled(): boolean {
  try {
    return localStorage.getItem(KIOSK_REMOTE_KEY) === '1'
  }
  catch {
    return false
  }
}

export function writeKioskRemoteEnabled(on: boolean): void {
  try {
    if (on) localStorage.setItem(KIOSK_REMOTE_KEY, '1')
    else localStorage.removeItem(KIOSK_REMOTE_KEY)
  }
  catch {
    // 保存できない環境 (プライベートウィンドウ等) はオフのまま
  }
}

/**
 * 端末の token の `sub` から recorder の端末の id を作る (server/api/vein-fleet/report.post.ts と同じ決め方):
 * 鍵で取った token (`alarm:<16 hex>`) は `alarm-<16 hex>`、それ以外は `sub` のまま
 */
export function kioskDeviceIdFromSub(sub: unknown): string | null {
  if (typeof sub !== 'string' || !sub) return null
  const m = /^alarm:([0-9a-f]{16})$/.exec(sub)
  return m ? `alarm-${m[1]}` : sub
}

/** JWT の payload の `sub` から端末の id を作る (署名は確かめない。宛先の見分けにだけ使う) */
export function kioskDeviceIdFromJwt(jwt: string | null | undefined): string | null {
  const part = jwt?.split('.')[1]
  if (!part) return null
  try {
    const json = atob(part.replace(/-/g, '+').replace(/_/g, '/'))
    return kioskDeviceIdFromSub((JSON.parse(json) as { sub?: unknown }).sub)
  }
  catch {
    return null
  }
}

export interface KioskCommand {
  id: string
  device_id: string
  op: string
  args: Record<string, unknown>
}

/** 購読 WS の `kiosk_command` を読む。形が外れていれば null */
export function parseKioskCommand(data: unknown): KioskCommand | null {
  if (!data || typeof data !== 'object') return null
  const d = data as Record<string, unknown>
  if (typeof d.id !== 'string' || !d.id || typeof d.device_id !== 'string' || typeof d.op !== 'string') return null
  const args = d.args && typeof d.args === 'object' && !Array.isArray(d.args) ? d.args as Record<string, unknown> : {}
  return { id: d.id, device_id: d.device_id, op: d.op, args }
}

/** 遠隔操作に使う Vein Station の口 (`useVeinSerial` の一部) */
export interface KioskRemotePort extends VeinModulePort {
  say: (x: 'PLACE' | 'AGAIN' | 'FAILED' | 'ENROLLED') => Promise<void>
  enroll: (id: number, onPlace?: (n: number, total?: number) => void) => Promise<Uint8Array>
  verify: (id: number) => Promise<boolean>
  identify: (onAgain?: () => void) => Promise<number | null>
  syncInfo: () => Promise<{ users: number, max: number }>
  request: (line: string, matchPrefix: string, timeoutMs: number) => Promise<string>
  lastMatch: Readonly<Ref<DeepReadonly<VeinMatchResult> | null>>
}

export interface KioskRemoteDeps {
  port: KioskRemotePort
  deviceId: string
  /** 途中経過を返す (指を待っている等)。失敗は無視してよい */
  progress: (payload: Record<string, unknown>) => Promise<void>
  /** 照合データと当たった人の照会に使う鍵 */
  scope?: RequestTokenScope
  /**
   * 指静脈の端末のファームを最新にする (`useSerialOta().run('timecard-station')`、画面の更新と同じ手順)。
   * 渡さない画面では `firmware_update` を断る
   */
  firmwareUpdate?: () => Promise<string>
  /**
   * 溜めた Vein Station の行を今すぐ recorder の `/device-log` (R2) へ上げる
   * (`useVeinLogUpload().upload`)。送れたら true。渡さない画面では `log_upload` を断る
   */
  logUpload?: (reason: string) => Promise<boolean>
  /** 機体が使用中 (照合中・登録中など) か。真なら `vein_study_check` / `vein_relearn_reset` / `vein_study_prune` は触らずに `device_busy` を返す */
  isBusy?: () => boolean
}

/** 自分 1 台宛てなら本番の端末でも受ける、溜めた行を今すぐ上げる op (Refs ippoan/alc-app#1250) */
const KIOSK_LOG_UPLOAD_OP = 'log_upload'

/** `log_upload` で上げるときの理由 (R2 の記録の `reason`) */
export const KIOSK_REMOTE_LOG_REASON = 'on_demand'

function moduleId(v: unknown): number {
  const n = Number(v)
  if (!Number.isInteger(n) || n < 10 || n > 100) throw new Error('id は 10〜100 で指定してください')
  return n
}

function employeeId(v: unknown): string {
  if (typeof v !== 'string' || !/^[0-9a-f-]{36}$/.test(v)) throw new Error('employee_id (UUID) が要ります')
  return v
}

/**
 * 「指を置いて」を案内する (`VEIN SAY PLACE`)。本番の照合と同じく指を待たずに、この後すぐ照合の命令を送る
 * (指の待ちはファームの照合がする。Refs ippoan/alc-app#813)。案内・途中経過の失敗は無視する
 */
async function promptFinger(deps: KioskRemoteDeps): Promise<void> {
  await deps.progress({ done: false, stage: 'waiting_finger' }).catch(() => {})
  await deps.port.say('PLACE').catch(() => {})
}

/** 照合の結果 (点数まで)。モジュールが返した最後の結果 */
function matchOf(port: KioskRemotePort): Record<string, unknown> | null {
  const m = port.lastMatch.value
  return m ? { ...m } : null
}

/**
 * 命令を 1 つ実行して返事の中身を返す (`done: true`)。失敗は `ok: false` と理由。投げない。
 * 照合の op (`vein_verify` / `kiosk_flow`) の間は、画面が待機中の照合をファームに任せない ({@link holdVeinAuto})
 *
 * | op | args | 中身 |
 * |---|---|---|
 * | `hello` | | 端末の id・Vein Station がつながっているか |
 * | `vein_info` | | モジュールの登録人数と上限 |
 * | `vein_entries` | | 対応表 (誰をどの ID に置いたか。記録の中身は無い) |
 * | `vein_clear` | `id` | モジュールの ID の登録と、対応表のその ID の行を消す (モジュールが既に空でも対応表は消す。次の用意が書き直す) |
 * | `vein_prepare` | `employee_id` | キオスクと同じ手順でその人の記録をモジュールに用意する |
 * | `vein_verify` | `id?` | 「指を置いて」の後すぐ照合 (id で 1:1、無ければ 1:N) |
 * | `kiosk_flow` | `employee_id` | 免許証で決まった後のキオスクの照合 (用意 → 「指を置いて」→ 本番と同じ `matchVeinModuleEmployee` → 乗務員の照会) |
 * | `serial` | `line`, `prefix`, `timeout_ms?` | 1 行送って応答 1 行 (伏せて返す) |
 * | `lines` | `n?` | 直近のシリアルの行 (伏せた写し) |
 * | `firmware_update` | | 指静脈の端末のファームを最新にする (数分かかる。書き終えると画面を読み込み直す) |
 * | `vein_add_finger` | `employee_id` | 「この端末の指を足す」と同じ手順で、その人の指をこの端末で撮り直して預け、モジュールに置く (置くたびに途中経過) |
 * | `log_upload` | | 溜めた行を今すぐ R2 の device-log へ上げる (10 分ごと・不一致のときを待たずに読むため) |
 * | `vein_study_check` | `id` | 枠を書き換えずに覚えごと読み、覚えの各件が持ち主本人か・他の誰に合うかをサーバーに照らさせる (記録の中身は返さない)。機体が使用中なら `error: 'device_busy'`、持ち主が居なければ `error: 'no_owner'`、ファームが覚えの読み出しを知らなければ `error: 'study_unsupported'`、読み取りに失敗したら `error: 'study_failed'` と `reason` (短い理由) |
 * | `vein_relearn_reset` | `id` | 枠の持ち主の記録をサーバーから取り直して同じ枠に書き直す (覚えが 0 に戻る。対応表の持ち主・番号は変えない。記録の中身は返さない)。機体が使用中なら `error: 'device_busy'`、持ち主が居なければ `error: 'no_owner'`、記録が取れなければ `error: 'no_record'` |
 * | `vein_study_prune` | `id` | 枠の覚えのうち持ち主の指でない件 (持ち主に合格しない・他の人とも合う) を消す (`relearnOnHit` と同じ。確かめに通った件だけで覚えごと書き直し、書けなければ覚えを全部消す)。`result: {id, employee_id, kind, bad?, kept?, wrote?, reason?}` (`kind` は `clean` / `rewrote` / `skip` / `failed`)。機体が使用中なら `error: 'device_busy'`、持ち主が居なければ `error: 'no_owner'` |
 */
export async function runKioskCommand(cmd: KioskCommand, deps: KioskRemoteDeps): Promise<Record<string, unknown>> {
  const { port, scope = 'default' } = deps
  const a = cmd.args
  console.log(`[kiosk-remote] 実行開始 id=${cmd.id} op=${cmd.op}`)
  try {
    let result: unknown
    switch (cmd.op) {
      case 'hello':
        result = { device_id: deps.deviceId, vein_connected: port.isConnected.value }
        break
      case 'vein_info':
        result = await port.syncInfo()
        break
      case 'vein_entries':
        result = (await loadVeinModuleEntries()).map(e => ({
          employee_id: e.employeeId,
          module_id: e.moduleId,
          version: e.updatedAt,
          approved: e.approved,
          native: e.native ?? false,
          registered_device_id: e.registeredDeviceId ?? null,
          last_used_at: e.lastUsedAt ?? null,
          source: e.source ?? null,
        }))
        break
      case 'vein_clear': {
        const id = moduleId(a.id)
        // モジュールが既に空 (未登録の失敗) でも、対応表の行は消す。行だけ残ると、版が同じなので用意が書き直さず空の ID と照合する
        let module = 'cleared'
        try {
          await port.syncClear(id)
        }
        catch (e) {
          module = (e as Error).message
        }
        const owners = (await loadVeinModuleEntries()).filter(e => e.moduleId === id)
        for (const e of owners) await deleteVeinModuleEntry(e.employeeId)
        result = { cleared: id, module, entries_removed: owners.length }
        break
      }
      case 'vein_prepare':
        result = { module_id: await prepareVeinModuleRecord(port, employeeId(a.employee_id), scope) }
        break
      case 'vein_verify': {
        const id = a.id === undefined || a.id === 0 ? null : moduleId(a.id)
        result = await holdVeinAuto(async () => {
          await promptFinger(deps)
          const hit = id === null ? await port.identify() : (await port.verify(id) ? id : null)
          return { module_id: hit, match: matchOf(port) }
        })
        break
      }
      case 'kiosk_flow': {
        const emp = employeeId(a.employee_id)
        const id = await prepareVeinModuleRecord(port, emp, scope)
        if (id === null) {
          result = { module_id: null, reason: 'no_approved_record' }
          break
        }
        result = await holdVeinAuto(async () => {
          await promptFinger(deps)
          // 本番のキオスク (useVeinEmployeeIdentify の 1:1) と同じ照合: 1:N で当たった枠がその人のときだけ通し、外れたら
          // 「もう一度」を鳴らして 1 回だけやり直す
          setVeinMatchScreen('remote')
          const match = await matchVeinModuleEmployee(port, emp, undefined, () => port.say('AGAIN').catch(() => {}), scope)
          const outcome = match ? await identifyVeinModuleEmployee(match.id, scope) : { kind: 'miss' as const }
          return {
            module_id: id,
            verified: match !== null,
            match: matchOf(port),
            outcome: outcome.kind,
            ...(outcome.kind === 'hit' ? { expected: outcome.employee.id === emp } : {}),
          }
        })
        break
      }
      case 'serial': {
        if (typeof a.line !== 'string' || typeof a.prefix !== 'string') throw new Error('line と prefix が要ります')
        const timeout = Math.min(Number(a.timeout_ms) > 0 ? Number(a.timeout_ms) : 10_000, SERIAL_WAIT_MAX_MS)
        result = { line: redactVeinLine(await port.request(a.line, a.prefix, timeout)) }
        break
      }
      case 'lines': {
        const n = Math.min(Number(a.n) > 0 ? Number(a.n) : 50, 500)
        result = { lines: snapshotVeinLines().split('\n').filter(Boolean).slice(-n) }
        break
      }
      case 'firmware_update': {
        if (!deps.firmwareUpdate) throw new Error('この画面ではファームを更新できません')
        await deps.progress({ done: false, stage: 'updating' }).catch(() => {})
        result = { outcome: await deps.firmwareUpdate() }
        break
      }
      case 'vein_add_finger': {
        const emp = employeeId(a.employee_id)
        await deps.progress({ done: false, stage: 'waiting_finger' }).catch(() => {})
        try {
          await addThisDeviceFinger(port, emp, scope, (n, total) => {
            void deps.progress({ done: false, stage: 'place_again', n, total }).catch(() => {})
          })
        }
        catch (e) {
          await port.say('FAILED').catch(() => {})
          throw e
        }
        await port.say('ENROLLED').catch(() => {})
        result = { added: true }
        break
      }
      case KIOSK_LOG_UPLOAD_OP: {
        if (!deps.logUpload) throw new Error('この画面ではログを上げられません')
        result = { uploaded: await deps.logUpload(KIOSK_REMOTE_LOG_REASON) }
        break
      }
      case 'vein_study_check': {
        const id = moduleId(a.id)
        if (deps.isBusy?.()) {
          result = { id, error: 'device_busy' }
          break
        }
        const owner = (await loadVeinModuleEntries()).find(e => e.moduleId === id)
        if (!owner) {
          result = { id, error: 'no_owner' }
          break
        }
        const read = await readVeinModuleStudy(port, id)
        if (read.kind === 'unsupported') {
          result = { id, employee_id: owner.employeeId, error: 'study_unsupported' }
          break
        }
        if (read.kind === 'failed') {
          result = { id, employee_id: owner.employeeId, error: 'study_failed', reason: read.reason }
          break
        }
        const checked = await checkVeinModuleStudy(owner.employeeId, read.study, scope, { slot: id })
        result = { id, employee_id: owner.employeeId, learned: checked.learned, entries: checked.entries }
        break
      }
      case 'vein_relearn_reset': {
        const id = moduleId(a.id)
        if (deps.isBusy?.()) {
          result = { id, error: 'device_busy' }
          break
        }
        const outcome = await relearnVeinModuleSlot(port, id, scope)
        result = outcome.rewritten
          ? { id, employee_id: outcome.employeeId, rewritten: true }
          : { id, ...(outcome.employeeId ? { employee_id: outcome.employeeId } : {}), error: outcome.error }
        break
      }
      case 'vein_study_prune': {
        const id = moduleId(a.id)
        if (deps.isBusy?.()) {
          result = { id, error: 'device_busy' }
          break
        }
        const owner = (await loadVeinModuleEntries()).find(e => e.moduleId === id)
        if (!owner) {
          result = { id, error: 'no_owner' }
          break
        }
        result = { id, employee_id: owner.employeeId, ...await relearnOnHit(port, id, owner.employeeId, scope) }
        break
      }
      default:
        throw new Error(`知らない op です: ${cmd.op}`)
    }
    console.log(`[kiosk-remote] 実行終了 id=${cmd.id} op=${cmd.op} ok=true${resultError(result)}`)
    return { done: true, ok: true, op: cmd.op, result }
  }
  catch (e) {
    console.log(`[kiosk-remote] 実行終了 id=${cmd.id} op=${cmd.op} ok=false error=${(e as Error).message}`)
    return { done: true, ok: false, op: cmd.op, error: (e as Error).message }
  }
}

/** 実行終了のログに添える、結果の `error` (`device_busy` 等。記録の中身は載せない)。無ければ空 */
function resultError(result: unknown): string {
  // どの op の結果もオブジェクト (配列を含む)
  const error = (result as { error?: unknown }).error
  return typeof error === 'string' ? ` error=${error}` : ''
}

/**
 * 購読 WS で受けた `kiosk_command` に答える (キオスクの VeinFleetHost と運行管理者席の ManagerSeatRemoteHost で共通)。
 * 形が外れた命令・自分宛てでない命令・端末の token が無いときは何もしない。自分宛てでも端末設定がオフ・開発用の鍵でない
 * (本番の端末に来た開発用の命令・知らない op) ときは実行せず `{error: 'not_accepted', app_version}` で断る (`*` 宛ては黙って捨てる)。
 * 返事の失敗は握る。
 * ただし `vein_study_check` と `vein_relearn_reset` と `vein_study_prune` と `page_update` と `print_doc` と `seat_manager_logout` と `seat_manager_info` と `page_reload` と `windows_log` と `extension_update` と `log_upload` だけは端末設定と開発用の鍵の判定を飛ばし、**自分 1 台宛て**なら受ける (Refs ippoan/alc-app#813)。
 * 実行してから返事を送り終えるまで (断るときも返事を送り終えるまで)、新しい版への載せ替えを止める (`holdReloadWhile`)。
 * `page_update` だけは、その止める前に gate で判定する (自分の止めを数えないため): 新しい版が waiting でなければ
 * その場で見に行って (`checkUpdate`) 判定し直し、それでも無ければ `{ok: false, error: 'no_update'}`、いま入れ替えると失うものがあれば `{ok: false, error: 'device_busy'}`、
 * 入れ替えを許す画面でなければ (どの画面も「安全」を申告していない。運行管理者の点呼タブなど) `{ok: false, error: 'wrong_screen'}`、入れ替えられるなら
 * `{ok: true, result: {from_version}}` の返事を送り終えてから gate で 1 回だけ入れ替える (告知と猶予は飛ばす)。
 * 受信・見送り・実行の始まりと終わり・返事の成否を `[kiosk-remote] …` で 1 行ずつ残す (生体データ・記録の中身は載せない)
 */
export async function respondToKioskCommand(data: unknown, deps: {
  /** この端末の token (宛先の見分けに使う) */
  jwt: () => Promise<string | null>
  port: KioskRemotePort
  /** 照合データと当たった人の照会に使う鍵 */
  scope: RequestTokenScope
  /** 返事を送る (途中経過も同じ口) */
  report: (id: string, payload: Record<string, unknown>) => Promise<void>
  /** 指静脈の端末のファームを最新にする ({@link KioskRemoteDeps.firmwareUpdate}) */
  firmwareUpdate?: () => Promise<string>
  /** 溜めた行を今すぐ上げる ({@link KioskRemoteDeps.logUpload}) */
  logUpload?: (reason: string) => Promise<boolean>
  /** 画面を新しい版へ入れ替える gate の入口 (`$appUpdate.applyNow`。`dry` は判定だけ) */
  pageUpdate: (dry: boolean) => AppUpdateApplyNowResult
  /** 新しい版をその場で見に行き、waiting になるのを待つ (`$appUpdate.checkForUpdate`)。`page_update` で新しい版がまだ無いときに使う */
  checkUpdate: () => Promise<boolean>
  /** この PC の Windows のログを報告メールで送る (`utils/windows-log` の `runWindowsLog`)。`windows_log` で使う */
  windowsLog: typeof runWindowsLog
  /** 画面を F5 と同じく開き直す (`$appUpdate.reloadNow`)。`page_reload` で使う */
  reload: () => void
  /** この PC の旧アルコール検知機のフォルダ (未設定は空)。運行管理者席だけが渡す */
  legacyAlcDirs?: () => LegacyAlcDirs
}): Promise<void> {
  const cmd = parseKioskCommand(data)
  if (!cmd) return
  const busy = useKioskScreen().isDeviceBusy.value
  console.log(`[kiosk-remote] 受信 id=${cmd.id} op=${cmd.op} to=${cmd.device_id} busy=${busy}`)
  const token = await deps.jwt().catch(() => null)
  const deviceId = kioskDeviceIdFromJwt(token)
  if (!deviceId) {
    console.log(`[kiosk-remote] 見送り id=${cmd.id} 端末の token が無い`)
    return
  }
  const toMe = cmd.device_id === deviceId
  const send = (payload: Record<string, unknown>) => deps.report(cmd.id, payload)
  /** 返事を送る。送り終えるまで新しい版への載せ替え (画面の読み込み直し) を止める。読み込み直すと命令ごと消える (Refs ippoan/alc-app#813) */
  const reply = (produce: () => Promise<Record<string, unknown>>) => holdReloadWhile(async () => {
    try {
      await send(await produce())
      console.log(`[kiosk-remote] 返事 id=${cmd.id} op=${cmd.op} sent=true`)
    }
    catch (e) {
      console.log(`[kiosk-remote] 返事 id=${cmd.id} op=${cmd.op} sent=false`)
      console.warn('[kiosk-remote] 返事を送れませんでした:', e)
    }
  })
  if (cmd.op === LEGACY_ALC_READ_OP) {
    // 全端末に届くので、フォルダの無い席とキオスクは黙って捨てる (返事をすると見る側が待つ相手を間違える)
    const dirs = deps.legacyAlcDirs?.()
    if (!dirs || !hasLegacyAlcDir(dirs) || (!toMe && cmd.device_id !== '*')) return
    if (await isOwnLegacyAlcRequest(cmd.id)) {
      console.log(`[kiosk-remote] 見送り id=${cmd.id} この画面が出した依頼`)
      return
    }
    await reply(async () => {
      // 読み始めたことを先に知らせる (見る側は、知らせた PC 全部の返事が揃うのを待つ)
      await send({ done: false, op: cmd.op }).catch(() => {})
      return { op: cmd.op, ...await answerLegacyAlcRead(dirs, 'relay') }
    })
    return
  }
  // システム管理者の覚えの確かめ・消すは、本番の端末でも端末設定に関係なく受ける (宛先は自分 1 台だけ)。
  // それ以外は端末設定がオンの開発用の端末の鍵だけ (本番の端末は設定がオンでも受けない)
  const adminSlot = ADMIN_SLOT_OPS.has(cmd.op) || (cmd.op === KIOSK_LOG_UPLOAD_OP && toMe)
  const refusal = adminSlot ? null : !readKioskRemoteEnabled() ? '端末設定がオフ' : !isDevDeviceToken(token) ? '開発用の鍵でない' : null
  if (refusal) {
    console.log(`[kiosk-remote] 見送り id=${cmd.id} ${refusal}`)
    // 自分宛てなのに受けない命令は、黙って捨てずに断る (管理画面が 60 秒待って「返事がありません」にならないように)。
    // * 宛て・他の端末宛ては今までどおり黙って捨てる
    if (toMe) await reply(async () => ({ done: true, ok: false, op: cmd.op, error: 'not_accepted', app_version: kioskAppVersion() }))
    return
  }
  const mine = toMe || (!adminSlot && cmd.device_id === '*')
  console.log(`[kiosk-remote] 宛先 id=${cmd.id} self=${deviceId} mine=${mine}`)
  if (!mine) return
  if (cmd.op === KIOSK_PAGE_UPDATE_OP) {
    // holdReloadWhile (reply) に入る前に判定する。入ってからだと自分の止めで必ず「使用中」になる
    let verdict = deps.pageUpdate(true)
    if (verdict === 'no_update') {
      // 定期の確認 (5 分おき) を待たずに、その場で見に行く。待つ間は定期の入れ替えを止める (返事の前に読み込み直さないように)
      const found = await holdReloadWhile(deps.checkUpdate)
      console.log(`[kiosk-remote] 画面の更新 id=${cmd.id} 新しい版を確認 found=${found}`)
      verdict = deps.pageUpdate(true)
    }
    console.log(`[kiosk-remote] 画面の更新 id=${cmd.id} verdict=${verdict}`)
    if (verdict !== 'ready') {
      const error = verdict === 'no_update' ? 'no_update' : verdict === 'unsupported_screen' ? 'wrong_screen' : 'device_busy'
      // 画面の版も添える。管理画面は「更新を始めました」のあと同じ命令で問い直し、no_update + 新しい版で完了を知る
      await reply(async () => ({ done: true, ok: false, op: cmd.op, error, app_version: kioskAppVersion() }))
      return
    }
    await reply(async () => ({ done: true, ok: true, op: cmd.op, result: { from_version: kioskAppVersion() } }))
    // 返事を送り終えてから 1 回だけ (読み込み直すと返事ごと消えるため)。送れなかったときも管理者が押した操作なので入れ替える
    console.log(`[kiosk-remote] 画面の更新 id=${cmd.id} apply=${deps.pageUpdate(false)}`)
    return
  }
  if (cmd.op === KIOSK_PAGE_RELOAD_OP) {
    // reply (holdReloadWhile) に入る前に判定する。入ってからだと自分の止めで必ず断る
    const refused = isForceReloadRefused() || isSerialOtaRunning()
    console.log(`[kiosk-remote] 強制の開き直し id=${cmd.id} refused=${refused}`)
    await reply(async () => refused
      ? { done: true, ok: false, op: cmd.op, error: 'device_busy' }
      : { done: true, ok: true, op: cmd.op, result: { from_version: kioskAppVersion() } })
    if (!refused) deps.reload()
    return
  }
  if (cmd.op === KIOSK_SEAT_MANAGER_INFO_OP) {
    await reply(async () => ({ done: true, ok: true, op: cmd.op, result: { employee_id: storedSeatManagerId(), extension_version: await readExtensionVersion() } }))
    return
  }
  if (cmd.op === KIOSK_EXTENSION_UPDATE_OP) {
    await reply(async () => {
      const outcome = await startExtensionUpdate()
      console.log(`[kiosk-remote] 拡張の更新 id=${cmd.id} outcome=${outcome}`)
      return outcome === 'started'
        ? { done: true, ok: true, op: cmd.op, result: { started: true } }
        : { done: true, ok: false, op: cmd.op, error: outcome }
    })
    return
  }
  if (cmd.op === KIOSK_SEAT_MANAGER_LOGOUT_OP) {
    await reply(async () => {
      const outcome = logoutSeatManager()
      console.log(`[kiosk-remote] 席のログアウト id=${cmd.id} outcome=${outcome}`)
      return outcome === 'busy'
        ? { done: true, ok: false, op: cmd.op, error: 'device_busy' }
        : { done: true, ok: true, op: cmd.op, result: { cleared: outcome === 'done' } }
    })
    return
  }
  if (cmd.op === KIOSK_PRINT_DOC_OP) {
    await reply(() => runPrintDoc(cmd))
    return
  }
  if (cmd.op === KIOSK_PRINTER_INFO_OP) {
    await reply(() => runPrinterInfo(cmd))
    return
  }
  if (cmd.op === KIOSK_WINDOWS_LOG_OP) {
    await reply(async () => ({ ...await deps.windowsLog(cmd) }))
    return
  }
  await reply(() => runKioskCommand(cmd, {
    port: deps.port,
    deviceId,
    progress: send,
    scope: deps.scope,
    firmwareUpdate: deps.firmwareUpdate,
    logUpload: deps.logUpload,
    isBusy: () => useKioskScreen().isDeviceBusy.value,
  }))
}
