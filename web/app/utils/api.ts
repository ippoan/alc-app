import type {
  ApiMeasurement, ApiEmployee, MeasurementsResponse, MeasurementFilter, MeasurementResult, FaceDataEntry,
  // Tenko
  TenkoSchedule, CreateTenkoSchedule, UpdateTenkoSchedule, TenkoScheduleFilter, TenkoSchedulesResponse,
  TenkoSession, StartTenkoSession, SubmitMedicalData, SubmitSelfDeclaration,
  SubmitDailyInspection, SubmitOperationReport, CancelTenkoSession, InterruptSession, ResumeSession,
  SubmitManagerJudgment, UpdateTenkoSessionVehicle, TenkoSettings, EmployeeInstruction, EmployeeInstructionInput, InstructionHistoryRow,
  TenkoOffice, TenkoOfficeInput, TenkoOfficesResponse, SeatManagerMethod, SeatManagerChangesQuery, SeatManagerChangesResponse, TenkoCompany, TenkoCompanyInput, TenkoConsignment, TenkoConsignmentInput, InPersonScope, VehicleCandidate,
  TenkoRemoteEscalationReason, TenkoVitalsEscalationReason,
  TenkoSessionFilter, TenkoSheetRun, TenkoSessionsResponse,
  TenkoRecordFilter, TenkoRecord,
  WebhookConfig, CreateWebhookConfig, WebhookDelivery,
  TenkoDashboard,
  EmployeeHealthBaseline, CreateHealthBaseline, UpdateHealthBaseline,
  EquipmentFailure, EquipmentFailureHistory, CreateEquipmentFailure, UpdateEquipmentFailure, EquipmentFailureFilter, EquipmentFailuresResponse,
  // Timecard
  TimecardCard, CreateTimecardCard, TimePunchFilter, TimePunchesResponse,
  // Device Registration
  Device, DeviceRegistrationRequest, CreateRegistrationResponse, RegistrationStatusResponse,
  ClaimRegistrationRequest, ClaimRegistrationResponse, CreateTokenResponse, CreatePermanentQrResponse, ApproveDeviceResponse,
  DeviceSettingsResponse, CallSchedule, SeatAlarmDelivery,
  AuthorizeRepairResponse, RePairRequest, RePairResponse,
  DailyHealthResponse, VehicleCategories, CarInspectionLookupResponse,
  GuidanceRecord, CreateGuidanceRecord, GuidanceRecordsResponse, GuidanceRecordAttachment,
  CommunicationItem, CreateCommunicationItem, CommunicationItemsResponse,
  PhoneCall, PhoneCallInput, PhoneCallPhone, PhoneCallPoint, PhoneBookEntry, OfficeShortName, ManagerShortName, ManagerRoster, ManagerRosterOffice, ManagerShift, ManagerShiftGroup, ManagerShiftGroupInput, ManagerShiftInput, MeasurementMark, MeasurementVehicle,
  // Hub measurements (CoreS3 統合ハブ)
  HubMeasurementsResponse,
  // Driver master sync (Refs ippoan/alc-app-s3#125)
  DriverMasterSyncResult,
  OperationsImportCompStatus,
  VehicleLogBackfillCompStatus,
  DtakoOperation,
  DtakoVehicleLog,
  DtakoCurrentVehicle,
} from '~/types'
import type { EnvHistoryRow, EnvSensorDevice, EnvWifiOffer, EnvWifiResult } from '~/types/env-sensor'
import type {
  CamClipsCameraList, CamClipsCameraSummaryList, CamClipsCamera, CamClipsCreateBody, CamClipsPatchBody, CamClipsDeviceCandidate, CamClipsClip, CamClipsEvent, CamClipsAutoRun, CamHostKey,
  TenkoIdentityClips,
} from '~/utils/cam-clips'
import type { LegacyAlcReply } from '~/utils/legacy-alc'
import type { KnownDeviceName } from '~/utils/device-name'
import type { PhoneHistoryItem } from '~/utils/phone-bridge-frame'
import type { TestCallSeat } from '~/utils/test-call-stream'
import type { DeviceKeyStatus } from '~/utils/device-key-status'
import type { FilingKind, FilingSettings } from '~/utils/tenko-forms'
import type { PunchCardKind } from '~/utils/card-kind'
import type { PrintDoc, PrintDocKind, PrinterProtocol, PrinterSides } from '~/utils/print-docs'
import { toPrinterProtocol, toPrinterSides } from '~/utils/print-docs'
import { createAuthFetch } from '@ippoan/auth-client'
import {
  withTimeout, asTimeoutError, fetchWithTimeout, UPLOAD_FETCH_TIMEOUT_MS,
} from '~/utils/fetch-timeout'
import { failureStatus, noPendingSchedule } from '~/utils/employee-lookup-messages'
import { toColonDeviceId } from '~/utils/vein-device-label'
import { isDevDevice, isKioskDeviceKeyRequired, selectSendToken, usesAdminToken, type DeviceTokenKind } from '~/utils/token-selection'
import { DEV_AXIS_HEADER, DEV_AXIS_READ_ONLY_CODE, DEV_AXIS_READ_ONLY_MESSAGE, isAdminDevAxisOn } from '~/utils/admin-dev-axis'

let apiBase = ''
let getAccessToken: (() => string | null) | null = null
let getDeviceTenantId: (() => string | null) | null = null
let tokenRefresher: (() => Promise<void>) | null = null
// キオスク device JWT getter (#434 3b)。設定されていて admin JWT が無い時、
// JSON リクエストを same-origin proxy (/api/proxy) 経由に切替える。
let getKioskDeviceJwt: (() => Promise<string | null>) | null = null
// 運行管理者席 (VoiceS3R) の device JWT getter (Refs #337)。**キオスクの getter とは別物**で、
// `scope: 'manager-device'` を渡した呼び出しだけがこちらを使う。admin JWT が無いときだけ動く。
let getManagerDeviceJwt: (() => Promise<string | null>) | null = null
// 血圧測定台 (ATOM S3) の device JWT getter (Refs #353)。**上の 2 つとは別物**で、
// `scope: 'bp-station'` を渡した呼び出しだけがこちらを使う。admin JWT が無いときだけ動く。
//
// ★ **測定台と決着した画面だけがこの getter を入れる**。`scope: 'bp-station'` を付けた
// 4 本は**キオスクの点呼と共用**の口なので、CoreS3 のキオスクでは getter が未設定のまま
// = 下の `&& getBpStationDeviceJwt` で素通りし、従来どおりキオスクの鍵へ進む
// (キオスクの挙動は 1 ミリも変わらない)。
//
// 入れ方は 2 つある (Refs ippoan/alc-app#368):
//   - `initApi` の引数 … `?station=bp` 付きで開いた画面 (起動の時点で分かっている)
//   - {@link setBpStationJwtGetter} … 端末の名乗り (`DEVICE bp-station`) で決着した画面。
//     **決着は起動の数秒後**なので、`initApi` (起動時 1 回きり) では間に合わない
let getBpStationDeviceJwt: (() => Promise<string | null>) | null = null

// JSON 経路の transport (ヘッダー付与 + 401→refresh→retry single-flight) は
// @ippoan/auth-client の createAuthFetch に集約 (Refs ippoan/auth-worker#257)。
// blob / FormData 系の raw fetch (uploadFacePhoto 等) は proxyRawFetch を使用
let authFetch: (<T>(path: string, init?: RequestInit) => Promise<T>) | null = null
// admin browser JWT を same-origin proxy (/api/proxy) 経由で送るための 2 つ目のインスタンス
// (#434 step 3d caller #3)。baseUrl='' で same-origin、X-Tenant-ID は付けない (proxy が注入)。
// authFetch と同じ 401→refresh→retry を再利用するため createAuthFetch をもう 1 個作る。
let proxyAuthFetch: (<T>(path: string, init?: RequestInit) => Promise<T>) | null = null

/** `/api/...` を same-origin proxy path `/api/proxy/...` に書き換える (proxyRequest と同規約)。 */
function toProxyPath(path: string): string {
  return path.replace(/^\/api\//, '/api/proxy/')
}

export function initApi(
  baseUrl: string,
  tokenGetter?: () => string | null,
  tenantGetter?: () => string | null,
  refresher?: () => Promise<void>,
  deviceJwtGetter?: () => Promise<string | null>,
  managerDeviceJwtGetter?: () => Promise<string | null>,
  bpStationDeviceJwtGetter?: () => Promise<string | null>,
) {
  apiBase = baseUrl.replace(/\/$/, '')
  getAccessToken = tokenGetter || null
  getDeviceTenantId = tenantGetter || null
  tokenRefresher = refresher || null
  getKioskDeviceJwt = deviceJwtGetter || null
  getManagerDeviceJwt = managerDeviceJwtGetter || null
  getBpStationDeviceJwt = bpStationDeviceJwtGetter || null
  // authFetch は **admin JWT が無い fallback 経路専用** (admin は proxyAuthFetch へ行く)。
  // よって token は常に付けず、X-Tenant-ID kiosk fallback だけ載せる。
  authFetch = apiBase
    ? createAuthFetch({
        baseUrl: apiBase,
        tokenGetter: () => null,
        tenantIdGetter: () => getDeviceTenantId?.() ?? null,
        tokenRefresher: refresher,
        errorLabel: 'API エラー',
      })
    : null
  // proxy 経路は same-origin (/api/proxy) なので apiBase 非依存。admin JWT があるときだけ
  // 呼ばれる (request() の guard 後) ので getAccessToken は non-null。X-Tenant-ID は
  // proxy (auth-worker /alc-proxy) が検証済み JWT から注入するため consumer は送らない。
  proxyAuthFetch = createAuthFetch({
    baseUrl: '',
    tokenGetter: () => getAccessToken!(),
    tenantIdGetter: () => null,
    tokenRefresher: refresher,
    errorLabel: 'API エラー',
  })
}

/**
 * 測定台の device JWT getter を**後から**入れ替える (Refs ippoan/alc-app#368)。
 *
 * # なぜ後入れの口が要るか
 *
 * `initApi` は**起動時 1 回きり**だが、「この PC が測定台か」が決まるのはその数秒後 —
 * 端末の名乗り (`DEVICE bp-station`) は `useSerialArbiter` の probe が 1 秒ごとに
 * 最大 8 回撃って決着する (`arbitratedDeviceKind`)。`?station=bp` を付けない URL で
 * 開いた画面 (ハンバーガーの「血圧測定」から入った画面) は、決着した時点でここから
 * getter を入れる (呼ぶのは `pages/index.vue`)。
 *
 * # 未確定のあいだは入れないこと
 *
 * `scope: 'bp-station'` の 4 本は**キオスクの点呼と共用**で、getter が在るのに JWT が
 * 取れなければ `request()` は**投げる** (暗黙のフォールバックを作らない、Refs #337)。
 * ⇒ **未確定のまま入れると、CoreS3 キオスクの点呼 4 本が全部落ちる。**
 * 入れるのは「測定台と決着したとき」だけで、未確定・キオスクのときは入れない。
 *
 * `null` を渡せば外せる (従来どおりキオスクの鍵へ進む形に戻る)。
 */
export function setBpStationJwtGetter(getter: (() => Promise<string | null>) | null): void {
  getBpStationDeviceJwt = getter
}

/** 認証ヘッダーを構築 */
// proxyRawFetch の fallback (= admin/device JWT が無い経路) でだけ使う。JWT がある場合は
// proxyRawFetch が proxy 経由にするためここには来ない。残るは X-Tenant-ID kiosk fallback のみ。
function buildAuthHeaders(): Record<string, string> {
  const headers: Record<string, string> = {}
  const tenantId = getDeviceTenantId?.()
  if (tenantId) headers['X-Tenant-ID'] = tenantId
  return headers
}

/**
 * その呼び出しが**どの資格で通るか**を明示する印 (Refs #337)。
 *
 * - `'default'` … 従来どおり `admin JWT` → `キオスクの device JWT` → 直 fetch。
 *   **キオスクの点呼 (`useTenkoKiosk`) は全部これ** — 運行管理者トークンには絶対に触れない
 * - `'manager-device'` … **運行管理者席 (VoiceS3R) の鍵で通す口**。auth-worker#573 が
 *   role `device-tenko-manager` に許した**予定の口だけ**に付ける。admin JWT があれば
 *   従来どおりそちらが優先 (admin タブは今までと 1 ミリも変わらない)
 *
 * **例外は dev端末だけ** (Refs ippoan/alc-app#387): その scope が使うはずの端末の鍵が dev
 * (トークンに claim `dev_device`) だと分かっているあいだは、admin JWT があっても端末の鍵で送る
 * — admin JWT で送ると本番の行になるため。規則は `~/utils/token-selection` の 1 か所にあり、
 * ここは {@link deviceTokenKindOf} で「どの鍵を見るか」を渡すだけ。
 *
 * - `'bp-station'` … **血圧測定台 (ATOM S3 を挿した PC) の鍵で通す口** (Refs #353)。
 *   測定台は `devices` に行を持たず `deviceId` が構造的に空なので、admin JWT も
 *   キオスクの device JWT も持たない。auth-worker の `BP_STATION_ROUTES` が role
 *   `device-bp-station` に許した**4 本すべて**に付ける:
 *   `POST /api/employees/lookup` / `GET /api/employees/face-data` /
 *   `POST /api/measurements/start` / `PUT /api/measurements/{id}`。
 *   **1 本でも付け忘れると、その口だけ下の `authFetch` (X-Tenant-ID 直 fetch) に落ちる** —
 *   測定台は admin JWT も キオスクの鍵も持たないので、付け忘れた口は必ず無認証経路になる。
 *   4 本は点呼と共用なので、**getter を入れるのは測定台と決着した画面だけ**
 *   (`?station=bp` 付きの URL なら `initApi` で、端末の名乗りで決着したなら
 *   {@link setBpStationJwtGetter} で。どちらも `pages/index.vue`)。**未確定のあいだと
 *   キオスクでは getter が無く素通りする** (Refs ippoan/alc-app#368)
 *
 * **暗黙のフォールバックを作らない**のが肝。`'manager-device'` の呼び出しが
 * キオスクの鍵へ落ちると、サーバは `device-kiosk` の許可表で弾いて 403 を返すだけで、
 * 画面には理由が出ない (= #337 の症状そのもの)。だから落とさずに理由を投げる。
 * `'bp-station'` も同じ — getter が在るのに JWT が取れなければ**投げる**。キオスクの鍵や
 * 無認証 fetch へ落とすと、サーバは 403 を返すか tenant だけで通してしまう。
 *
 * **だから getter は「測定台と決着したとき」にしか入れない** — 未確定のまま入れると、
 * この fail-closed がそのままキオスクの点呼 4 本を落とす
 * ({@link setBpStationJwtGetter}、Refs ippoan/alc-app#368)。
 *
 * - `'tenko-monitor'` … **遠隔点呼モニターの口** (Refs ippoan/alc-app#387)。それ自体の送り方は
 *   持たず、`request()` の冒頭で上のどちらかに解決する ({@link resolveTenkoMonitorScope}):
 *   運行管理者席の鍵が dev でなければ `'default'` (今までと同じ)、dev なら `'manager-device'`
 *   (運行管理者席の鍵で送る)。ただし管理者ログインの無い PC では、dev でない席の鍵が取れれば
 *   先にそれで送る ({@link prodSeatJwt})。付けてよいのは auth-worker の運行管理者の鍵の許可表に在る口だけ
 * - `'admin'` … **管理画面の口** (一覧・承認・削除など、記録を作らない操作。Refs ippoan/alc-app#436)。
 *   admin JWT があれば**端末の鍵の dev の印に関係なく** admin JWT で送る — #387 が守るのは
 *   「dev 端末の**記録**を本番の行にしない」ことで、管理画面の操作は記録を作らないため。
 *   admin JWT が無ければ `'default'` と全く同じ (着信通知モードの一覧を壊さないため)。
 *   **点呼・測定・打刻など記録を作る口には付けない**
 */
export type RequestTokenScope = 'default' | 'manager-device' | 'bp-station' | 'tenko-monitor' | 'admin'
  | 'measurement' | 'measurement-bp'

/**
 * 測定を作る・更新する 4 口 (`POST /api/measurements/start`・`POST /api/measurements`・
 * `PUT /api/measurements/{id}`・`POST /api/measurements/{id}/tenko`) の印。
 * Refs ippoan/alc-cam#2 (設計書 §5.5)。
 *
 * - `'measurement'` … 土台は `'default'` (キオスクの鍵)
 * - `'measurement-bp'` … 土台は `'bp-station'` (測定台と決着した画面なら測定台の鍵)
 *
 * 規則: 管理者の JWT で送ることになる場面 (`usesAdminToken`) でも、**端末の鍵の JWT が取れれば
 * そちらで送る** (auth-worker が検証済みの sub を `X-Device-Id` に付けるため。ブラウザは端末 ID を
 * 名乗らない)。取れない・端末の鍵が拒まれた (401/403) ときは今までどおり管理者の経路で送る
 * (測定を止めない)。dev 端末 (管理者へ戻さない側) の規則と、測定以外の口には触れない
 * (例外: 携帯で点呼の値と検算 {@link getPhoneTenkoValues} はキオスクの鍵の口なので `'measurement'` を使う)。
 */
const MEASUREMENT_BASE_SCOPE: Record<'measurement' | 'measurement-bp', 'default' | 'bp-station'> = {
  'measurement': 'default',
  'measurement-bp': 'bp-station',
}

/** 測定の口が管理者の経路へ行く前に試す端末の鍵の JWT。取れなければ null (投げない)。 */
async function measurementDeviceJwt(scope: RequestTokenScope): Promise<string | null> {
  // 測定台の getter が入っている画面だけ測定台の鍵。それ以外はキオスクの鍵 (`request()` の分岐と同じ)
  const getter = deviceTokenKindOf(scope) === 'bp-station' ? getBpStationDeviceJwt : getKioskDeviceJwt
  if (!getter) return null
  try {
    return await getter()
  }
  catch {
    return null
  }
}

/**
 * 運行管理者席の端末で認証できなかったときの文言 (#338 と同じ趣旨 —
 * **無言で 403 にしない**)。`/device/setup` で用途「運行管理者席」の登録がまだの鍵も、
 * auth-worker が 401 を返すので (403 ではなく) このメッセージになる。
 */
export const MANAGER_DEVICE_AUTH_FAILED_MESSAGE
  = 'この席の端末を確認できませんでした。警告デバイスが USB でつながっているか確認してください。'
    + 'つながっていても直らないときは、管理者に連絡してください'

/**
 * 血圧測定台で認証できなかったときの文言 (Refs #353)。**無言で 403 にも
 * 無認証 fetch にも落とさない** — `/device/setup` で用途「測定台」の登録がまだの鍵も、
 * auth-worker が 401 を返すのでこのメッセージになる。
 */
export const BP_STATION_DEVICE_AUTH_FAILED_MESSAGE
  = '血圧測定台の端末で認証できませんでした。この測定台の ATOM S3 が USB でつながっていて、'
    + '用途「測定台」で鍵が登録されているか確認してください'

/**
 * Vein Station が繋がっているのに、その鍵で認証できなかったときの文言 (Refs ippoan/alc-app#436)。
 * **無認証 fetch に落とさない** — 用途「運行者端末 (kiosk)」の登録がまだの鍵も、
 * auth-worker が 401 を返すのでこのメッセージになる。
 */
export const KIOSK_DEVICE_AUTH_FAILED_MESSAGE
  = 'Vein Station で認証できませんでした。Vein Station が USB でつながっていて、'
    + '用途「運行者端末 (kiosk)」で鍵が登録されているか確認してください'

/**
 * その scope の送信が**もともと使うはずだった端末の鍵**の種類 (Refs ippoan/alc-app#387)。
 * `request()` の分岐の条件と同じ — getter が入っていない scope はキオスクの鍵へ進むので、
 * 見る印もキオスクのもの。
 */
function deviceTokenKindOf(scope: RequestTokenScope): DeviceTokenKind {
  if (scope === 'manager-device' && getManagerDeviceJwt) return 'manager-device'
  if (scope === 'bp-station' && getBpStationDeviceJwt) return 'bp-station'
  return 'kiosk'
}

/**
 * `'tenko-monitor'` をどの scope で送るかに解決する (Refs ippoan/alc-app#387)。
 *
 * - 運行管理者席の鍵が dev でない → `'default'`。**今までの送り方と同じ**
 * - dev で、運行管理者席の getter が入っている → `'manager-device'` (既存の分岐がそのまま
 *   運行管理者席の鍵で送る。取れなければ既存の throw)
 * - dev なのに getter が入っていない → **ここで投げる**。`'manager-device'` のまま進めると
 *   {@link deviceTokenKindOf} がキオスクの鍵を見て admin JWT → キオスクの鍵へ落ち、
 *   dev の席の送信が本番の行になる
 */
function resolveTenkoMonitorScope(): 'default' | 'manager-device' {
  if (!isDevDevice('manager-device')) return 'default'
  if (!getManagerDeviceJwt) throw new Error(MANAGER_DEVICE_AUTH_FAILED_MESSAGE)
  return 'manager-device'
}

/**
 * 本番の運行管理者席 (席の鍵が dev でない) の PC で `'tenko-monitor'` を送るときの席の鍵の JWT。
 * **管理者ログインが無く、席の鍵が取れたときだけ**返す。試さない場面は (Promise ではなく) null を
 * 同期で返し、ほかの送信に待ちを足さない。取れなければ null で、呼び出し側は今までどおり
 * `'default'` (キオスクの鍵 → 無認証) に進む — 席の鍵の無い PC と管理者ログインのある PC の送り方は
 * 変えない。管理者ログインもキオスクの鍵も無い本番の席が、無認証の直叩きに落ちて
 * 「Failed to fetch」になっていたのを塞ぐ。dev の席は {@link resolveTenkoMonitorScope} が先に
 * `'manager-device'` へ解くのでここは通らない。本番の席の鍵で触れる範囲は auth-worker の許可表と
 * backend が絞る (取り消し・中断・再開・判定は IT点呼 だけ)。
 */
function prodSeatJwt(scope: RequestTokenScope): Promise<string | null> | null {
  if (scope !== 'tenko-monitor' || isDevDevice('manager-device')) return null
  if (getAccessToken?.() || !getManagerDeviceJwt) return null
  return getManagerDeviceJwt()
}

/**
 * ログインの鍵 (admin JWT) で送る要求に {@link DEV_AXIS_HEADER} を付けるか (Refs ippoan/alc-app#983)。
 * **規則はここ 1 か所** — `request()` のログインの鍵の分岐と `proxyRawFetch` の両方がこれを通す。
 *
 * システム管理者の画面で「開発用の記録」が選ばれているときだけ付ける。運行管理者席・測定台の
 * scope には付けない (それらは鍵の claim で軸が決まる)。端末の鍵で送る要求には呼び出し側が
 * そもそも呼ばない。
 */
function sendsDevAxis(scope: RequestTokenScope): boolean {
  return isAdminDevAxisOn() && scope !== 'manager-device' && scope !== 'bp-station'
}

/** `request()` のログインの鍵の経路の init に {@link sendsDevAxis} を当てる (createAuthFetch は headers を object で受ける) */
function withDevAxis(init: RequestInit, scope: RequestTokenScope): RequestInit {
  if (!sendsDevAxis(scope)) return init
  return { ...init, headers: { ...(init.headers as Record<string, string> | undefined), [DEV_AXIS_HEADER]: '1' } }
}

/** サーバーが開発用の記録の間の書き込みを断った (403 `dev_axis_read_only`) なら案内の文言に置き換える */
function asDevAxisReadOnlyError(e: unknown): unknown {
  const message = (e as { message?: unknown } | null)?.message
  if (typeof message !== 'string' || !message.includes('(403)') || !message.includes(DEV_AXIS_READ_ONLY_CODE)) return e
  return Object.assign(new Error(DEV_AXIS_READ_ONLY_MESSAGE), { status: 403 })
}

/**
 * 要求ごとの開発の軸の扱い (Refs ippoan/alc-app#983)。`'follow'` (既定) は {@link sendsDevAxis} の規則のまま、
 * `'never'` は切替に関係なく {@link DEV_AXIS_HEADER} を付けない (本番と開発用で共通の表を読み書きする口だけが使う)。
 * token の選び方 (scope) とは別の印なので、送る鍵は変わらない
 */
type DevAxisMode = 'follow' | 'never'

async function request<T>(
  path: string,
  options: RequestInit = {},
  scope: RequestTokenScope = 'default',
  devAxisMode: DevAxisMode = 'follow',
): Promise<T> {
  if (!authFetch) throw new Error('API 未初期化: initApi() を呼んでください')
  const seatJwtPending = prodSeatJwt(scope)
  if (scope === 'tenko-monitor') scope = resolveTenkoMonitorScope()
  // 測定の 4 口は土台の scope に解く (端末の鍵を先に試す印だけ持ち越す)
  const preferDeviceKey = scope === 'measurement' || scope === 'measurement-bp'
  if (scope === 'measurement' || scope === 'measurement-bp') scope = MEASUREMENT_BASE_SCOPE[scope]
  // 管理画面の口: admin JWT が無ければ 'default' と同じ経路へ (Refs ippoan/alc-app#436)
  if (scope === 'admin' && !getAccessToken?.()) scope = 'default'
  // 上限 (timeout) の `AbortSignal.timeout()` はここ 1 箇所で載せる
  // (実装は `~/utils/fetch-timeout`。Refs ippoan/alc-app#338)。下の 3 経路はどれも
  // この init をそのまま fetch へ素通しする (createAuthFetch も `{ ...init }` で signal を
  // 渡す) ので、admin / device JWT / X-Tenant-ID fallback の全部に同じ上限が効く。
  const opts = withTimeout(options)
  try {
    // 本番の運行管理者席 (管理者ログインなし) は席の鍵で送る ({@link prodSeatJwt})
    if (seatJwtPending) {
      const seatJwt = await seatJwtPending
      if (seatJwt) return await proxyRequest<T>(path, seatJwt, opts)
    }
    // admin browser JWT があれば same-origin proxy (/api/proxy, #434 step 3d) 経由にする。
    // proxy (auth-worker /alc-proxy) が JWT を検証して X-Tenant-ID + X-User-* を注入し
    // OIDC mint する (Cloud Run IAM lockdown 後も到達可)。401→refresh→retry を効かせるため
    // proxyAuthFetch (createAuthFetch インスタンス) を使う。
    // **dev端末は例外**で、admin JWT があっても下の端末の鍵の分岐へ進む (規則は
    // `usesAdminToken`、Refs ippoan/alc-app#387)。ただし管理画面の口 (scope 'admin') は
    // 記録を作らないので dev端末でも admin JWT で送る (ここに来る 'admin' は admin JWT あり)。
    if (scope === 'admin' || usesAdminToken(getAccessToken?.(), deviceTokenKindOf(scope))) {
      // 測定の 4 口: 端末の鍵が取れればそちらで送る (X-Device-Id は auth-worker が付ける)。
      // 取れない・拒まれたときは管理者の経路のまま (測定を止めない)
      if (preferDeviceKey) {
        const deviceJwt = await measurementDeviceJwt(scope)
        if (deviceJwt) {
          try {
            return await proxyRequest<T>(path, deviceJwt, opts)
          }
          catch (e) {
            const status = (e as { status?: number }).status
            if (status !== 401 && status !== 403) throw e
          }
        }
      }
      // proxyAuthFetch は authFetch と同時に initApi で必ず設定される (上の guard を
      // 通過 = initApi 済み) ので non-null。
      return await proxyAuthFetch!<T>(toProxyPath(path), devAxisMode === 'never' ? opts : withDevAxis(opts, scope))
    }
    // 運行管理者タブ: admin JWT が無く、この呼び出しが運行管理者の口なら
    // **運行管理者席の鍵**で通す (#337)。**キオスクの鍵へは落とさない** — 落としても
    // auth-worker の `device-kiosk` 許可表で 403 になるだけで、理由が画面に出ないため。
    // getter 自体が未設定の環境 (初期化で渡していない) は従来どおり下へ抜ける。
    if (scope === 'manager-device' && getManagerDeviceJwt) {
      const managerJwt = await getManagerDeviceJwt()
      if (!managerJwt) throw new Error(MANAGER_DEVICE_AUTH_FAILED_MESSAGE)
      return await proxyRequest<T>(path, managerJwt, opts)
    }
    // 血圧測定台: admin JWT が無く、この呼び出しが測定台の口なら **測定台の鍵**で通す
    // (#353)。**キオスクの鍵にも無認証 fetch にも落とさない** — 落としても
    // auth-worker の許可表で 403 になるか、tenant だけの無認証経路になるため。
    // getter 自体が未設定の環境 (= 測定台として開いていない画面) は従来どおり下へ抜ける。
    if (scope === 'bp-station' && getBpStationDeviceJwt) {
      const bpJwt = await getBpStationDeviceJwt()
      if (!bpJwt) throw new Error(BP_STATION_DEVICE_AUTH_FAILED_MESSAGE)
      return await proxyRequest<T>(path, bpJwt, opts)
    }
    // キオスク: admin JWT が無く device JWT があれば same-origin proxy 経由。
    // proxy が device JWT を検証して X-Tenant-ID に変換する。
    if (getKioskDeviceJwt) {
      const jwt = await getKioskDeviceJwt()
      if (jwt) return await proxyRequest<T>(path, jwt, opts)
      // Vein Station が繋がっているのに鍵で取れなかった (未登録・鍵なし・応答なし):
      // **無認証 fetch へ落とさない** — tenant だけの経路で黙って記録しないため (#436)
      if (isKioskDeviceKeyRequired()) throw new Error(KIOSK_DEVICE_AUTH_FAILED_MESSAGE)
    }
    // 認証情報なし: 従来の X-Tenant-ID 直 fetch に fallback (段階移行で非破壊)。
    return await authFetch<T>(path, opts)
  }
  catch (e) {
    // timeout は素の `TimeoutError` のままだと画面に出せないので文言に置き換える。
    // 書き込み (POST 等) は**サーバ側で成功していることがある**ので、method を渡して
    // 「もう一度お試しください」と書かない口に振り分ける (Refs ippoan/alc-app#338)。
    throw asTimeoutError(asDevAxisReadOnlyError(e), options.method)
  }
}

/** device JWT を Bearer に載せて same-origin proxy (/api/proxy) に転送する。 */
async function proxyRequest<T>(path: string, jwt: string, options: RequestInit): Promise<T> {
  return bearerRequest<T>(toProxyPath(path), jwt, options)
}

/** JWT を Bearer に載せて same-origin URL を叩く (proxy 経路と server route 直叩きの共通部)。 */
async function bearerRequest<T>(url: string, jwt: string, options: RequestInit): Promise<T> {
  const headers = new Headers(options.headers)
  headers.set('Authorization', `Bearer ${jwt}`)
  // 文字列の本文 (このモジュールでは JSON.stringify したもの) に Content-Type が無いと、
  // ブラウザは text/plain を付けて送り、/api/proxy はそれをそのまま転送するので上流が
  // JSON として受けない (415 になっていた。Refs #238)。管理者の経路 (createAuthFetch) と
  // 同じく JSON を付ける。明示された Content-Type と FormData / Blob の本文は触らない
  if (typeof options.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  const res = await fetchWithTimeout(url, { ...options, headers })
  if (!res.ok) {
    const body = await res.text()
    // **status を Error に載せる。** 呼び出し側 (TimecardManager 等) は既に
    // `e?.status === 409` の形で見ているのに、ここが文字列しか投げていなかった
    throw Object.assign(new Error(`API エラー (${res.status}): ${body || res.statusText}`), {
      status: res.status,
    })
  }
  if (res.status === 204) return undefined as T
  return (await res.json()) as T
}

/**
 * 端末登録前 (認証情報が一切無い) の public ingest 経路専用。alc-app 自身の Nitro server
 * route (`server/api/devices/register/{request,status/[code],claim}`) を same-origin で
 * 叩く。これらの route は auth-worker `/alc-internal-proxy` 経由で rust に forward される
 * (Refs ippoan/rust-alc-api#480)。
 *
 * `request()` の X-Tenant-ID 直 fetch fallback をここで使うと、rust-alc-api の Cloud Run
 * IAM lockdown 後は直叩きが 403 (CORS ヘッダー無し) になり「Failed to fetch」になる —
 * この関数はその bug を踏まないための専用経路。
 */
async function publicIngestRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers)
  if (options.body) headers.set('Content-Type', 'application/json')
  const res = await fetchWithTimeout(path, { ...options, headers })
  if (!res.ok) {
    const body = await res.text()
    throw Object.assign(new Error(`API エラー (${res.status}): ${body || res.statusText}`), { status: res.status })
  }
  if (res.status === 204) return undefined as T
  return (await res.json()) as T
}

/**
 * raw fetch (`proxyRawFetch` と CSV) に付ける token を `scope` で選ぶ (`request()` と同じ規則)。
 *
 * - `'tenko-monitor'` は、本番の席の鍵が取れればそれ ({@link prodSeatJwt})。それ以外は
 *   {@link resolveTenkoMonitorScope} で `'default'` / `'manager-device'` に解く
 * - `'manager-device'` (getter あり): 管理者の token を使う場面 (`usesAdminToken`) は管理者の token、
 *   それ以外は**運行管理者席の鍵**。取れなければ {@link MANAGER_DEVICE_AUTH_FAILED_MESSAGE} を投げる —
 *   キオスクの鍵にも無認証にも落とさない (fail-closed)
 * - それ以外: 今までどおり (管理者 → キオスクの鍵。無ければ null)
 */
async function rawSendToken(scope: RequestTokenScope): Promise<string | null> {
  const seatJwtPending = prodSeatJwt(scope)
  if (seatJwtPending) {
    const seatJwt = await seatJwtPending
    if (seatJwt) return seatJwt
  }
  if (scope === 'tenko-monitor') scope = resolveTenkoMonitorScope()
  if (scope === 'manager-device' && getManagerDeviceJwt) {
    const jwt = await selectSendToken(getAccessToken?.(), 'manager-device', getManagerDeviceJwt)
    if (!jwt) throw new Error(MANAGER_DEVICE_AUTH_FAILED_MESSAGE)
    return jwt
  }
  return selectSendToken(getAccessToken?.(), 'kiosk', getKioskDeviceJwt)
}

/**
 * blob / FormData 系の raw fetch を認証付きで投げ Response をそのまま返す (#434 step 3d)。
 * admin browser JWT or device JWT があれば same-origin proxy (/api/proxy) 経由
 * (proxy が X-Tenant-ID 注入 + OIDC mint)。どちらも無ければ従来の `${apiBase}` 直叩き
 * (X-Tenant-ID fallback) に倒す (lockdown 前の非破壊)。
 * どちらを付けるかは `request()` と同じ規則 (`selectSendToken`、Refs ippoan/alc-app#387)。
 */
async function proxyRawFetch(
  path: string,
  init: RequestInit = {},
  timeoutMs?: number,
  scope: RequestTokenScope = 'default',
): Promise<Response> {
  const jwt = await rawSendToken(scope)
  if (jwt) {
    const headers = new Headers(init.headers)
    headers.set('Authorization', `Bearer ${jwt}`)
    // ログインの鍵で送るときだけ (端末の鍵・席の鍵には付けない。規則は sendsDevAxis)
    if (jwt === getAccessToken?.() && sendsDevAxis(scope)) headers.set(DEV_AXIS_HEADER, '1')
    return fetchWithTimeout(toProxyPath(path), { ...init, headers }, timeoutMs)
  }
  // Vein Station が繋がっているのに鍵で取れなかった: 無認証へ落とさない (request() と同じ、#436)
  if (isKioskDeviceKeyRequired()) throw new Error(KIOSK_DEVICE_AUTH_FAILED_MESSAGE)
  // 認証情報なし: 直叩き fallback
  if (!apiBase) throw new Error('API 未初期化')
  const headers = new Headers(init.headers)
  for (const [k, v] of Object.entries(buildAuthHeaders())) headers.set(k, v)
  return fetchWithTimeout(`${apiBase}${path}`, { ...init, headers }, timeoutMs)
}

/** 測定結果を保存 */
export async function saveMeasurement(result: MeasurementResult, facePhotoBlob?: Blob): Promise<ApiMeasurement> {
  let facePhotoUrl: string | undefined

  if (facePhotoBlob) {
    facePhotoUrl = await uploadFacePhoto(facePhotoBlob)
  }

  return request<ApiMeasurement>('/api/measurements', {
    method: 'POST',
    body: JSON.stringify({
      employee_id: result.employeeId,
      alcohol_value: result.alcoholValue,
      result_type: result.resultType,
      device_use_count: result.deviceUseCount,
      face_photo_url: facePhotoUrl || result.facePhotoUrl,
      measured_at: result.measuredAt.toISOString(),
      temperature: result.temperature,
      systolic: result.systolic,
      diastolic: result.diastolic,
      pulse: result.pulse,
      medical_measured_at: result.medicalMeasuredAt?.toISOString(),
      record_as_tenko: true,
      tenko_type: result.tenkoType ?? 'normal',
      carins_cert_no: result.carinsCertNo,
      carins_vehicle_id: result.carinsVehicleId,
    }),
  }, 'measurement')
}

/**
 * 測定を開始 (status: started)。
 *
 * **血圧測定台の 4 本のうちの 1 本** (`scope: 'bp-station'`、Refs #353)。測定台として
 * 開いた画面だけが測定台の鍵で通り、キオスクの点呼では getter が無いので従来どおり
 * キオスクの鍵へ進む。
 */
export async function startMeasurement(employeeId: string): Promise<ApiMeasurement> {
  return request<ApiMeasurement>('/api/measurements/start', {
    method: 'POST',
    body: JSON.stringify({ employee_id: employeeId }),
  }, 'measurement-bp')
}

/** 測定台の血圧の回数 (`GET /api/measurements/bp-count`) の応答 */
export interface BpCount {
  /** 有効時間内の血圧の数 (外した血圧は数えない。同じ時刻は 1 回) */
  count: number
  /** 有効時間内に測れる数 (最初 + 測り直し 1 回) */
  limit: number
  /** 有効時間 (分。基準値の行が無ければ 30) */
  validity_minutes: number
  /** `count >= limit`。もう測れない */
  reached: boolean
}

/**
 * 乗務員の有効時間内の測定台の血圧の数 (Refs ippoan/alc-app#676)。静脈認証が通った直後に問い、上限に達していれば
 * 測定に進ませない。数え方は保存 (`updateMeasurement`) の 422 と同じ。鍵は `startMeasurement` と同じ (測定台の鍵)
 */
export async function getBpCount(employeeId: string): Promise<BpCount> {
  return request<BpCount>(`/api/measurements/bp-count?employee_id=${encodeURIComponent(employeeId)}`, {}, 'measurement-bp')
}

/**
 * 測定レコードを更新 (血圧測定台の 4 本のうちの 1 本、Refs #353)。
 * `keepalive` = 画面を離れる瞬間 (pagehide / unmount) の送信。ページが消えても送り切る (Refs ippoan/alc-app#857)
 */
export async function updateMeasurement(
  id: string,
  data: Record<string, unknown>,
  opts: { keepalive?: boolean } = {},
): Promise<UpdatedMeasurement> {
  return request<UpdatedMeasurement>(`/api/measurements/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
    ...opts,
  }, 'measurement-bp')
}

/**
 * 完了の PUT の応答。`tenko_pending` = body に `defer_tenko: true` を足し、点呼の記録を作らず
 * 確定待ちにした (Refs ippoan/alc-app#436)。この欄を返さない backend では undefined。
 * `tenko_session` = body に `tenko_session_id` (自動点呼・遠隔点呼の本人確認済みのセッション) を付けた保存で、
 * 測定の行の結果からアルコールの段を進めた後のセッション (Refs ippoan/rust-alc-api#680)。付けない保存では undefined
 */
export type UpdatedMeasurement = ApiMeasurement & {
  tenko_pending?: boolean
  tenko_session_id?: string | null
  tenko_session?: TenkoSession
}

/** 点呼の確定の方法。完了の PUT に `defer_tenko: true` を足して後回しにした点呼を、どちらで記録するか */
export type TenkoConfirmMethod = '通常点呼' | 'IT点呼'

/**
 * 後回しにした点呼を確定する (Refs ippoan/alc-app#436)。完了の PUT (`updateMeasurement`) に
 * `defer_tenko: true` を足した測定だけが対象。409 = 既に別の方法で確定済み (サーバーの見回りが
 * 通常点呼で確定した等)。口は `updateMeasurement` と同じ
 */
export async function confirmMeasurementTenko(id: string, tenkoMethod: TenkoConfirmMethod): Promise<{ tenko_session_id: string | null, tenko_method: string }> {
  return request(`/api/measurements/${id}/tenko`, {
    method: 'POST',
    body: JSON.stringify({ tenko_method: tenkoMethod }),
  }, 'measurement-bp')
}

/** 測定履歴を取得 */
export async function getMeasurements(filter: MeasurementFilter = {}, scope: RequestTokenScope = 'default'): Promise<MeasurementsResponse> {
  const params = new URLSearchParams()
  if (filter.employee_id) params.set('employee_id', filter.employee_id)
  if (filter.result_type) params.set('result_type', filter.result_type)
  if (filter.date_from) params.set('date_from', filter.date_from)
  if (filter.date_to) params.set('date_to', filter.date_to)
  if (filter.page) params.set('page', String(filter.page))
  if (filter.per_page) params.set('per_page', String(filter.per_page))
  if (filter.status) params.set('status', filter.status)

  const qs = params.toString()
  return request<MeasurementsResponse>(`/api/measurements${qs ? '?' + qs : ''}`, {}, scope)
}

/** 測定結果詳細を取得 */
export async function getMeasurement(id: string, scope: RequestTokenScope = 'default'): Promise<ApiMeasurement> {
  return request<ApiMeasurement>(`/api/measurements/${id}`, {}, scope)
}

/**
 * 測定台の血圧を「本人の測定ではない」(テレコ) として外す (運行管理者のログインだけ。Refs ippoan/alc-app#676)。
 * 理由は必須。`excluded_by_name` を省くと backend がログインの氏名 (無ければメール) を入れる。
 * 外した後の測定を返す。二度外すと 409 (`already_excluded`)、血圧の無い測定は 400
 */
export async function excludeMeasurementBp(
  id: string,
  body: { reason: string, excluded_by_name?: string },
): Promise<ApiMeasurement> {
  return request<ApiMeasurement>(`/api/measurements/${id}/exclude-bp`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

/** 乗務員一覧を取得 */
export async function getEmployees(scope: RequestTokenScope = 'default'): Promise<ApiEmployee[]> {
  return request<ApiEmployee[]>('/api/employees', {}, scope)
}

/**
 * NFC ID で乗務員を検索する (Refs ippoan/rust-alc-api#644)。**NFC ID を URL
 * (request log) に載せないよう POST** — 免許証 IC 由来の 16 桁が Worker / auth-worker /
 * API / Cloud Run の各層のアクセスログと devtools に平文で残るのを避ける
 * (`lookupCarInspection` と同じ判断)。NFC ID は console に出さない
 * (simplify-reviewer の検査点)
 *
 * **血圧測定台が最初に叩く口** (`scope: 'bp-station'`、Refs #353) — ここが素通りすると
 * 測定台は 1 本目から無認証経路に落ちる。
 */
export async function getEmployeeByNfcId(nfcId: string, scope: RequestTokenScope = 'bp-station'): Promise<ApiEmployee> {
  return request<ApiEmployee>('/api/employees/lookup', {
    method: 'POST',
    body: JSON.stringify({ nfc_id: nfcId }),
  }, scope)
}

/**
 * カード (社員証の IC カード / 運転免許証) の id で社員を引く (Refs ippoan/alc-app#387)。
 * **読み取り専用で、打刻はしない**。打刻用の台帳に在ればその社員、無ければ社員の NFC ID と
 * 一致する社員が返る。未登録・退職は 404。
 *
 * id は body に載せる (URL = 各層のアクセスログに残さない。{@link getEmployeeByNfcId} と同じ判断)。
 * console にも出さない。口は呼び手が選ぶ — IT点呼 の受け画面は `'manager-device'` (席の鍵)。
 */
export async function lookupEmployeeByCard(cardId: string, scope: RequestTokenScope): Promise<ApiEmployee> {
  return request<ApiEmployee>('/api/timecard/cards/lookup', {
    method: 'POST',
    body: JSON.stringify({ card_id: cardId }),
  }, scope)
}

/** 社員番号で乗務員を検索 */
export async function getEmployeeByCode(code: string, scope: RequestTokenScope = 'default'): Promise<ApiEmployee> {
  return request<ApiEmployee>(`/api/employees/by-code/${encodeURIComponent(code)}`, {}, scope)
}

/**
 * アルコール検知器の点検で測定の名義にする乗務員 (社員番号 99999「点検用」)。テナントに居なければ
 * サーバー (alc-people-worker) がその場で作って返す。キオスクの鍵で呼べるのはこの 1 人の作成だけ
 */
export async function ensureInspectionEmployee(): Promise<ApiEmployee> {
  return request<ApiEmployee>('/api/employees/inspection', { method: 'POST' })
}

/** 乗務員をIDで取得 */
export async function getEmployeeById(id: string, scope: RequestTokenScope = 'default'): Promise<ApiEmployee> {
  return request<ApiEmployee>(`/api/employees/${encodeURIComponent(id)}`, {}, scope)
}

/** 乗務員を登録 */
export async function createEmployee(data: { code?: string; nfc_id?: string; name: string; role?: string[] }): Promise<ApiEmployee> {
  return request<ApiEmployee>('/api/employees', {
    method: 'POST',
    body: JSON.stringify(data),
  })
}

/** 乗務員情報を更新 */
export async function updateEmployee(id: string, data: { name: string; code?: string | null; role?: string[] }): Promise<ApiEmployee> {
  return request<ApiEmployee>(`/api/employees/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  })
}

/** 乗務員を削除 (論理削除) */
export async function deleteEmployee(id: string): Promise<void> {
  await request<void>(`/api/employees/${id}`, {
    method: 'DELETE',
  })
}

/**
 * 乗務員の顔写真 URL + 特徴量を更新。`scope` は画面の鍵 (運行管理者席・血圧台から登録するときはその鍵。
 * auth-worker の許可表が席・測定台の鍵にも `PUT /api/employees/{id}/face` を開けている)
 */
export async function updateEmployeeFace(
  id: string,
  facePhotoUrl?: string,
  faceEmbedding?: number[],
  faceModelVersion?: string,
  scope: RequestTokenScope = 'default',
): Promise<ApiEmployee> {
  return request<ApiEmployee>(`/api/employees/${id}/face`, {
    method: 'PUT',
    body: JSON.stringify({
      face_photo_url: facePhotoUrl ?? null,
      face_embedding: faceEmbedding ?? null,
      face_model_version: faceModelVersion ?? null,
    }),
  }, scope)
}

/** 顔登録を承認 */
export async function approveFace(employeeId: string): Promise<ApiEmployee> {
  return request<ApiEmployee>(`/api/employees/${employeeId}/face/approve`, { method: 'PUT' })
}

/** 運行管理者が端末で確かめた方法 (顔 1:1 / 指静脈 1:N) */
export type FaceApproverMethod = 'face' | 'vein'

/**
 * 運行管理者が端末で自分の顔か指静脈を確かめてから、承認待ちの顔を承認する (Refs ippoan/alc-app#1033)。
 * サーバーは承認者が運行管理者 (manager / admin) で、確かめた方法の登録が承認済みで、自分自身でないことを確かめる。
 * `faceEmbeddingAt` は一覧で見た版 (撮り直されていたら 409)
 */
export async function approveFaceByEmployee(employeeId: string, approverEmployeeId: string, method: FaceApproverMethod, faceEmbeddingAt: string, scope: RequestTokenScope = 'default'): Promise<ApiEmployee> {
  return request<ApiEmployee>(`/api/employees/${encodeURIComponent(employeeId)}/face/approve-by-employee`, {
    method: 'POST',
    body: JSON.stringify({ approver_employee_id: approverEmployeeId, method, face_embedding_at: faceEmbeddingAt }),
  }, scope)
}

/** 顔登録を却下 */
export async function rejectFace(employeeId: string): Promise<ApiEmployee> {
  return request<ApiEmployee>(`/api/employees/${employeeId}/face/reject`, { method: 'PUT' })
}

/**
 * 全乗務員の顔特徴量を取得 (同期用。血圧測定台の 4 本のうちの 1 本、Refs #353)。
 * 運行管理者席の顔認証は `manager-device` で取る (Refs ippoan/alc-app#1015)
 */
export async function getFaceData(scope: RequestTokenScope = 'bp-station'): Promise<FaceDataEntry[]> {
  return request<FaceDataEntry[]>('/api/employees/face-data', {}, scope)
}

/** 乗務員の NFC ID を更新 */
export async function updateEmployeeNfcId(id: string, nfcId: string): Promise<ApiEmployee> {
  return request<ApiEmployee>(`/api/employees/${id}/nfc`, {
    method: 'PUT',
    body: JSON.stringify({ nfc_id: nfcId }),
  })
}

/** 乗務員の免許証情報を更新 */
export async function updateEmployeeLicense(
  id: string,
  licenseIssueDate?: string | null,
  licenseExpiryDate?: string | null,
): Promise<ApiEmployee> {
  return request<ApiEmployee>(`/api/employees/${id}/license`, {
    method: 'PUT',
    body: JSON.stringify({
      license_issue_date: licenseIssueDate ?? null,
      license_expiry_date: licenseExpiryDate ?? null,
    }),
  })
}

/**
 * 乗務員の免許証登録を解除 (交付年月日・有効期限・nfc_id を消す)。
 * `updateEmployeeLicense` (PUT) は backend が COALESCE なので null では消せない。
 * 消すのは専用の DELETE (Refs ippoan/rust-alc-api#611)。
 */
export async function clearEmployeeLicense(id: string): Promise<ApiEmployee> {
  return request<ApiEmployee>(`/api/employees/${id}/license`, { method: 'DELETE' })
}

/**
 * 指静脈テンプレートを登録 (登録画面から 2 回分の特徴量をまとめて PUT、
 * Refs ippoan/vein-match#20, ippoan/rust-alc-api#678)。
 *
 * 422 (`{"error": "…", "message": "…"}`) は呼び出し側が {@link apiErrorCode} /
 * {@link apiErrorMessage} で読める。404 (`employee_not_found`) は `apiErrorCode` が
 * そのまま拾う (本文が `{"error":"employee_not_found"}` 形式のため)。
 */
export async function putVeinTemplate(
  employeeId: string,
  charas: string[],
  consentVersion: string,
  scope: RequestTokenScope = 'default',
): Promise<{ employee_id: string; updated_at: string }> {
  return request<{ employee_id: string; updated_at: string }>(`/api/vein/templates/${encodeURIComponent(employeeId)}`, {
    method: 'PUT',
    body: JSON.stringify({ charas, consent_version: consentVersion }),
  }, scope)
}

/**
 * 指静脈で 1:N 照合する (キオスクの本人確認、Refs ippoan/vein-match#20,
 * ippoan/rust-alc-api#678)。当たりは `employee_id` と `name`、外れは `employee_id: null`
 * (どちらも 200)。当たるとサーバー側で学習してテンプレートを書き戻す。
 *
 * 422 (`unsupported_chara_format` など) は呼び出し側が {@link apiErrorMessage} で読める。
 */
export async function identifyVein(
  chara: string,
): Promise<{ employee_id: string | null; name?: string }> {
  return request<{ employee_id: string | null; name?: string }>('/api/vein/identify', {
    method: 'POST',
    body: JSON.stringify({ chara }),
  })
}

/** 指静脈テンプレートの一覧 (1 件分)。`template` は base64 */
export interface ApiVeinTemplate {
  employee_id: string
  template: string
  updated_at: string
}

/**
 * 指静脈テンプレートを全件取る (キオスクがオフラインの照合用に手元へ写す、
 * Refs ippoan/vein-match#20)。`logic_version` はサーバーの照合ロジックの版。
 */
export async function getVeinTemplates(scope: RequestTokenScope = 'default'): Promise<{ logic_version: string; templates: ApiVeinTemplate[] }> {
  return request<{ logic_version: string; templates: ApiVeinTemplate[] }>('/api/vein/templates', {}, scope)
}

/** バイト列を base64 に (指静脈のモジュールの記録を JSON で送る) */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary)
}

/**
 * 端末の指静脈モジュールの記録全体 (`VEIN ENROLL` の `VEIN RECORD` 行を集めたもの) を預ける
 * (照合をモジュールに移す M-b、Refs ippoan/alc-app#436, ippoan/alc-vein-worker#16)。登録は管理者が
 * 承認するまで `GET /api/vein/module-templates` に載らない。
 *
 * 上限 (モジュールの記録が 91 人) を超える新規の登録は 409 (`too_many_module_records`)。
 * 呼び出し側が {@link apiErrorCode} で読める
 */
/**
 * モジュールの記録の登録の返事。承認済みの記録が在る乗務員を端末で登録すると、サーバーは乗務員の記録を上書きせず
 * その端末の記録として預かり (`device_record`)、承認済みの記録と 4 件以上合えば自動で承認する (`approved`・`auto_approved`。
 * 合わなければその端末の分だけ承認待ち)。`matched` / `entries` は合った件数と件の総数 (Refs ippoan/alc-app-s3#352)
 */
export interface VeinModuleRegistered {
  employee_id: string
  updated_at: string
  /** 作った世代の番号 (その人の通し番号)。世代を知らない古いサーバーは無い (Refs ippoan/alc-app#745) */
  generation?: number
  generation_id?: string
  device_record?: boolean
  approved?: boolean
  auto_approved?: boolean
  matched?: number
  entries?: number
  /** 他の人の承認済みの記録で、今の記録に合格した人 (近い順、最大 3 件)。警告をログに出すだけで、承認は変えない。古いサーバーは無い */
  near?: VeinEnrollNear[]
  /**
   * 端末ごとの記録を自動で承認しなかった理由 (ippoan/alc-vein-worker#36)。`too_few_matches` = 本人の記録と合った件が足りない /
   * `near_other` = 他の人の承認済みの記録に合った / `others_check_failed` = 他の人との見比べができなかった。自動承認なら無い
   */
  auto_approve_blocked?: string
  /** `near_other` のとき、合った他の人の数と、最多の人の合った件数 */
  others_people?: number
  others_matched?: number
}

/** 登録した記録に合格した他の人 1 人 (`near`)。`coarse` は小さいほど近い */
export interface VeinEnrollNear {
  employee_id: string
  rule: string | null
  scores: number[] | null
  coarse: number | null
}

export async function putVeinModuleRecord(
  employeeId: string,
  record: Uint8Array,
  consentVersion: string,
  scope: RequestTokenScope = 'default',
): Promise<VeinModuleRegistered> {
  const path = `/api/vein/templates/${encodeURIComponent(employeeId)}/module`
  const options: RequestInit = { method: 'PUT', body: JSON.stringify({ record: bytesToBase64(record), consent_version: consentVersion }) }
  // 運行管理者席 (Vein Base) は席の鍵だけで送る (キオスクの鍵も管理者ログインも無い。取れなければ投げる)
  if (scope === 'manager-device') {
    const seatJwt = await getManagerDeviceJwt?.()
    if (!seatJwt) throw new Error(MANAGER_DEVICE_AUTH_FAILED_MESSAGE)
    return proxyRequest<VeinModuleRegistered>(path, seatJwt, options)
  }
  // **端末の token を先に使う** — サーバーは token の端末を「登録した端末」として記録に残す
  // (`registered_device_id`)。管理者がログインしていても、管理者の token では端末が分からない。
  // 端末の token が取れなければ今までどおり (`request` の規則)
  const deviceJwt = await getKioskDeviceJwt?.()
  if (deviceJwt) return proxyRequest<VeinModuleRegistered>(path, deviceJwt, options)
  return request<VeinModuleRegistered>(path, options)
}

/**
 * 端末の口へ送る鍵の JWT を scope で選んで取る: `'manager-device'` = 運行管理者席、`'bp-station'` = 測定台、
 * それ以外 = キオスク。取れなければ、その scope の `*_DEVICE_AUTH_FAILED_MESSAGE` を投げる
 * (サーバーは端末を token の `X-Device-Id` から取るので、管理者の token や無認証には落とさない)
 */
async function requireDeviceJwt(scope: RequestTokenScope): Promise<string> {
  const [getter, failed] = scope === 'manager-device'
    ? [getManagerDeviceJwt, MANAGER_DEVICE_AUTH_FAILED_MESSAGE] as const
    : scope === 'bp-station'
      ? [getBpStationDeviceJwt, BP_STATION_DEVICE_AUTH_FAILED_MESSAGE] as const
      : [getKioskDeviceJwt, KIOSK_DEVICE_AUTH_FAILED_MESSAGE] as const
  const jwt = await getter?.()
  if (!jwt) throw new Error(failed)
  return jwt
}

/** {@link putVeinModuleDeviceRecord} の応答。足した記録は承認済みの新しい世代になる (`generation`。古いサーバーは無い) */
export interface VeinDeviceRecordAdded {
  employee_id: string
  updated_at: string
  generation?: number
  generation_id?: string
  near?: VeinEnrollNear[]
}

/**
 * この端末の指を足す: 端末のモジュールで今撮った記録を、**この端末の分として**サーバーへ預ける
 * (`PUT /api/vein/templates/{id}/module/devices`、Refs ippoan/alc-app#558)。承認は挟まない。
 *
 * サーバーは端末を token の `X-Device-Id` から取るので、**必ず端末の token で送る**
 * (管理者の token や無認証には落とさない)。`scope` で使う鍵を選ぶ: `'manager-device'` = 運行管理者席、
 * `'bp-station'` = 測定台、それ以外 = キオスク。鍵が取れなければ、その scope の
 * `*_DEVICE_AUTH_FAILED_MESSAGE` を投げる。
 *
 * 承認済みのモジュールの記録がまだ無い人は 409 (`no_approved_module_record`)、記録が壊れていれば 422。
 * 呼び出し側が {@link apiErrorCode} で読める
 */
export async function putVeinModuleDeviceRecord(
  employeeId: string,
  record: Uint8Array,
  scope: RequestTokenScope = 'default',
): Promise<VeinDeviceRecordAdded> {
  const jwt = await requireDeviceJwt(scope)
  return proxyRequest<VeinDeviceRecordAdded>(
    `/api/vein/templates/${encodeURIComponent(employeeId)}/module/devices`,
    jwt,
    { method: 'PUT', body: JSON.stringify({ record: bytesToBase64(record) }) },
  )
}

/**
 * 照合が通った 1 回の置き方で撮った 1 本で、この端末へ配っている記録の一番古い 1 本を入れ替え、この端末の記録として
 * 預ける (`POST /api/vein/templates/{employee_id}/module/devices/rotate`)。返すのは入れ替えた記録 (base64) と版。
 * `studyRecord` (枠を覚えごと読んだ記録) を渡すと `study_record` で載せ、サーバーは撮った 1 本の入れ替えをせず、覚えから
 * 本人の件を選んで良くなるときだけ 1 本入れ替える (結果は `refine`。Refs ippoan/alc-app#817)。`record` が null (素の照合で
 * 当たった回は撮った 1 本が無い) なら body に入れず、覚えから選ぶだけになる (Refs ippoan/alc-app#813)。
 * 元にする記録はサーバーが決める (この端末で撮った記録、無ければ他の端末と基のうち新しいほう)。鍵の選び方は
 * {@link putVeinModuleDeviceRecord} と同じ
 */
export async function rotateVeinModuleDeviceRecord(
  employeeId: string,
  record: Uint8Array | null,
  scope: RequestTokenScope = 'default',
  studyRecord?: Uint8Array,
): Promise<VeinRotateResult> {
  const jwt = await requireDeviceJwt(scope)
  return proxyRequest<VeinRotateResult>(
    `/api/vein/templates/${encodeURIComponent(employeeId)}/module/devices/rotate`,
    jwt,
    {
      method: 'POST',
      body: JSON.stringify({
        ...(record ? { record: bytesToBase64(record) } : {}),
        ...(studyRecord ? { study_record: bytesToBase64(studyRecord) } : {}),
      }),
    },
  )
}

/**
 * 枠を覚えごと読んだ記録 (`study_record`) を、書き換えずにサーバーに照らさせる
 * (`POST /api/vein/templates/{employee_id}/module/devices/study-check`)。覚えの各件が持ち主本人に合うか
 * (`owner_pass`) と、合った他の人 (`others`、employee_id) を返す。遠隔命令 `vein_study_check` から使う
 * (Refs ippoan/alc-app#817)。読めない記録は 422 (`invalid_study_record`)。鍵の選び方は
 * {@link putVeinModuleDeviceRecord} と同じ
 */
export async function checkVeinModuleStudy(
  employeeId: string,
  studyRecord: Uint8Array,
  scope: RequestTokenScope = 'default',
  opts: VeinStudyCheckOptions = {},
): Promise<VeinStudyCheckResult> {
  const jwt = await requireDeviceJwt(scope)
  return proxyRequest<VeinStudyCheckResult>(
    `/api/vein/templates/${encodeURIComponent(employeeId)}/module/devices/study-check`,
    jwt,
    { method: 'POST', body: JSON.stringify({ study_record: bytesToBase64(studyRecord), keep: opts.keep, slot: opts.slot }) },
  )
}

/**
 * {@link checkVeinModuleStudy} の任意の指定 (ippoan/alc-vein-worker#58)。`keep` = 越えた件をこの端末の履歴に足し、
 * 覚え込みの記録 (`kept_study`) を組んで返させる (既定 false)。
 * `slot` = 確かめる枠 (日報の「覚えの確かめ」に載せる。Refs ippoan/alc-app#813)
 */
export interface VeinStudyCheckOptions {
  keep?: boolean
  slot?: number
}

/**
 * 照合 1 回の結果 (`POST /api/vein/match-events`、Refs ippoan/alc-app#813)。毎朝の指静脈の日報で端末ごと・人ごとの成否と
 * 不一致の型を分析するため、モジュールの判定の項目だけを預ける (生体データは含まない)。値の無い項目は送らない
 */
export interface VeinMatchEvent {
  /** 本人が決まっている照合 (`verify`) か、決まっていない 1:N (`identify`) か */
  mode: 'verify' | 'identify'
  expected_employee_id?: string
  result: 'IDENTIFIED' | 'NOMATCH' | 'ERROR'
  slot?: number
  slot_employee_id?: string
  via?: 'FV' | 'FP'
  rule?: string
  score?: number
  threshold?: number
  thresholds?: number[]
  fv_slot?: number
  fp_slot?: number
  fv_score?: number
  learned_slot?: number
  gray?: number
  ir?: number
  frames?: number
  xg?: number
  bh?: number
  bl?: number
  ident_ms?: number
  error?: string
  firmware?: string
  /** 照合を始めた画面の名前 (`kiosk` / `bp` / `manager` / `it-tenko` / `enroll-try` / `remote`、Refs ippoan/alc-app#953) */
  screen?: string
  /** 照合したときの画面の URL (path + query、300 文字まで) */
  page_url?: string
  /** 照合を始めたときに撮った写真の URL (顔の記録と同じ置き場。撮れなければ無し。Refs yhonda-ohishi-alc/alc-app#676) */
  photo_url?: string
  captured_at: string
}

/** 照合 1 回の結果を alc-vein-worker へ預ける ({@link VeinMatchEvent})。端末の鍵が要る */
export async function postVeinMatchEvent(event: VeinMatchEvent, scope: RequestTokenScope = 'default'): Promise<void> {
  const jwt = await requireDeviceJwt(scope)
  await proxyRequest<unknown>('/api/vein/match-events', jwt, { method: 'POST', body: JSON.stringify(event) })
}

/**
 * 顔認証が通らずに終わった理由 (Refs ippoan/alc-app#975)。`low_similarity` = 照合したが顔が合わない、
 * `liveness_timeout` = 「目を閉じて → 開けて」まで進んだが通らなかった、`no_face` = 顔が 1 度も映らなかった、
 * `cancelled` = 「× 中止」・画面を閉じた、`camera_error` = カメラが起動しない、`model_error` = 顔のモデルが読めない
 */
export type FaceEventReason = 'low_similarity' | 'liveness_timeout' | 'no_face' | 'cancelled' | 'camera_error' | 'model_error'

/**
 * 顔認証 1 回 (1:1) か顔の登録 1 回の結果 (`POST /api/vein/face-events`、Refs ippoan/alc-app#975)。
 * `photo_url` は照合のときの顔の写真。通った回も通らなかった回も、撮れれば付ける (点呼の顔写真と同じ置き場、{@link uploadFacePhoto} が返した URL)
 */
export interface FaceEvent {
  kind: 'auth' | 'enroll'
  result: 'match' | 'nomatch' | 'success' | 'failure'
  employee_id: string
  reason?: FaceEventReason
  /** その回で一番近かった一致度 (0〜1。照合まで進まなかった回は無し) */
  best_similarity?: number
  photo_url?: string
  /** 顔認証を始めた画面の名前 (指静脈の `screen` と同じ語: `kiosk` / `bp` / `manager` / `remote` / `admin` …) */
  screen?: string
  /** そのときの画面の URL (path + query、300 文字まで) */
  page_url?: string
  captured_at: string
}

/** 顔認証・顔の登録の結果を alc-vein-worker へ預ける ({@link FaceEvent})。呼ぶ側は待たず投げない (`reportFaceEvent`) */
export async function postFaceEvent(event: FaceEvent, scope: RequestTokenScope = 'default'): Promise<void> {
  await request<unknown>('/api/vein/face-events', { method: 'POST', body: JSON.stringify(event) }, scope)
}

/**
 * `…/module/devices/study-check` の応答。`learned` = 覚えの件数、`entries` = 覚えの 1 件ごとの照らし合わせ。
 * `keep` を送った回だけ `kept_study` (この端末で越えた件の新しい 6 件と登録部で組んだ覚え込みの記録、base64。0 件なら null) と
 * `kept` (その件数) が付く
 */
export interface VeinStudyCheckResult {
  learned: number
  entries: { index: number; owner_pass: boolean; others: string[] }[]
  kept_study?: string | null
  kept?: number
  /**
   * 育てた (`keep` のとき、越えた件を本へ移して承認済みの新しい世代にした。Refs ippoan/alc-app#745)。`record` = 新しい本 (base64)、
   * `updated_at` = その世代の版、`generation` = 世代の番号、`moved` = 覚えから消す件の位置 (`kept_study` はもう移した件を含まず、
   * 登録部は新しい本)。古いサーバーは付けない (= 今までどおり)
   */
  grown?: { record: string, updated_at: string, generation: number, generation_id: string, moved: number[] }
}

/**
 * 覚え込みの記録 (`study_record`) を送った回の選び方の結果。`learned` = 覚えの件数、`accepted` = 本人と確かめた件数、
 * `replaced` = 入れ替えた登録の本の位置 (入れ替えなければ空。そのとき `record` は配っている記録そのまま)、
 * `before_pairs` / `after_pairs` = 登録の本の総当たりで厳しい線に合格した組の数 (入れ替えの前と後)
 */
export interface VeinRotateRefine {
  learned: number
  accepted: number
  replaced: number[]
  before_pairs?: number
  after_pairs?: number
}

/** `…/module/devices/rotate` の応答 */
export interface VeinRotateResult {
  employee_id: string
  record: string
  updated_at: string
  /**
   * `false` = 入れ替えを止めてある (世代の記録は書き換えない。配っている記録をそのまま返しただけ)。
   * 古いサーバーは付けない (= 入れ替えた)
   */
  rotated?: boolean
  generation?: number
  record_kind?: 'trimmed'
  refine?: VeinRotateRefine
}

/**
 * 認証ログ (撮影 + 状態をサーバーへ送って保存する) の対象のテナントか (`GET /api/vein/auth-log/enabled`、auth-worker が答える)。
 * 対象外・失敗は呼び出し側が false 扱い (Refs ippoan/alc-app-s3#352)
 */
export async function getVeinAuthLogEnabled(scope: RequestTokenScope = 'default'): Promise<{ enabled: boolean }> {
  return request<{ enabled: boolean }>('/api/vein/auth-log/enabled', {}, scope)
}

/**
 * 認証ログ 1 件 (`POST /api/vein/auth-shots`)。撮影はちょうど片方: `shot` は `VEIN IDENTIFY KEEP ALL` で撮った生の記録、
 * `study_record` + `study_index` は素の `VEIN IDENTIFY` で当たった枠を覚えごと読んだ記録 (`VEIN SYNC READ <id> STUDY`) と、
 * 照合の撮影を書いた覚えの位置 (1 本撮りの記録に組むのはサーバー。Refs ippoan/alc-app#813)。送るとき base64 にする
 */
export type VeinAuthShot = VeinAuthShotFields & (
  | { shot: Uint8Array; study_record?: never; study_index?: never }
  | { shot?: never; study_record: Uint8Array; study_index: number }
)

/** {@link VeinAuthShot} の撮影以外の項目 */
export interface VeinAuthShotFields {
  employee_id: string
  module: {
    result: 'IDENTIFIED' | 'NOMATCH'
    slot: number | null
    hit: 'self' | 'other' | 'none'
    score: number | null
    thresholds: readonly number[] | null
    /** どの層で当たったか・静脈の行の規則・各層が当てた枠・違う枠の静脈の点数 (ファームの `VIA= RULE= FV= FP= FVSCORE=`。古いファームは null) */
    via?: 'FV' | 'FP' | null
    rule?: string | null
    fv_slot?: number | null
    fp_slot?: number | null
    fv_score?: number | null
    /** 静脈の層・指紋互換の層が当てた枠の持ち主 (この端末の対応表で引いた乗務員。無い枠は null) */
    fv_employee_id?: string | null
    fp_employee_id?: string | null
  }
  firmware: string | null
  captured_at: string
}

/**
 * サーバーの本人との判定に付く、撮影と記録の件のうちいちばん重なった件との位置のずれ
 * (置き方の診断。撮影が記録より右・下なら正。重なりは千分率)
 */
export interface VeinShotShift {
  entry: number
  dx: number
  dy: number
  overlap: number
  overlap0: number
}

/**
 * 認証ログを 1 件送る。対象外のテナントは 204 (保存しない)。返すのは本人との判定に付いた位置のずれ
 * (無い・古いサーバー・204 は null)
 */
export async function postVeinAuthShot(shot: VeinAuthShot, scope: RequestTokenScope = 'default'): Promise<VeinShotShift | null> {
  const res = await request<{ judgment?: { candidates?: { shift?: VeinShotShift }[] } } | undefined>('/api/vein/auth-shots', { method: 'POST', body: authShotBody(shot) }, scope)
  return res?.judgment?.candidates?.[0]?.shift ?? null
}

/** 認証ログの body (撮影を base64 に。持っている方だけ載せる) */
function authShotBody(shot: VeinAuthShot): string {
  if (shot.study_record) return JSON.stringify({ ...shot, study_record: bytesToBase64(shot.study_record) })
  return JSON.stringify({ ...shot, shot: bytesToBase64(shot.shot) })
}

/** 本人の記録とだけ比べた 1:1 の結果 (`POST /api/vein/verify-shot`)。記録が無い人は matched=false・rule/scores は null */
export interface VeinVerifyShotResult {
  matched: boolean
  rule: string | null
  scores: [number, number, number] | null
  /** 粗い位置合わせの点数 (古いサーバーは無し) */
  coarse?: number | null
}

/** `detail: true` の verify-shot の、本人の記録の 1 枚との比べ (Refs ippoan/alc-app-s3#390) */
export interface VeinShotDetailEntry {
  /** 記録の中の何枚目か (0 から) */
  index: number
  scores: [number, number, number] | null
  coarse: number | null
  rule: string | null
  verified: boolean
  /** 点数と粗い位置合わせの両方で通ったか */
  pass: boolean
  shift: { dx: number; dy: number; overlap: number; overlap0: number } | null
}

/** `detail: true` の verify-shot の上位 10 人の 1 人 (氏名は返らない。画面が社員一覧から引く) */
export interface VeinShotTop10Candidate {
  rank: number
  employee_id: string
  /** 名指しした本人か */
  is_self: boolean
  scores: [number, number, number] | null
  coarse: number | null
  rule: string | null
  matched: boolean
}

export interface VeinShotTop10 {
  result: string
  error: string | null
  logic_version: string
  candidates: VeinShotTop10Candidate[]
}

/** `detail: true` の verify-shot の応答。古いサーバーは entries / top10 / logic_version が無い */
export interface VeinShotDetail extends VeinVerifyShotResult {
  entries?: VeinShotDetailEntry[]
  top10?: VeinShotTop10 | null
  logic_version?: string
}

/**
 * 撮った 1 本を、本人の承認済みの記録の 1 枚ずつ・テナントの上位 10 人と比べた詳細を受け取る (`POST /api/vein/verify-shot`
 * の `detail: true`。指静脈の診断が使う。**保存しない** — 認証ログ (`auth-shots`) には残らない。Refs ippoan/alc-app-s3#390)
 */
export async function postVeinShotDetail(employeeId: string, shot: Uint8Array, scope: RequestTokenScope = 'default'): Promise<VeinShotDetail> {
  return request<VeinShotDetail>('/api/vein/verify-shot', { method: 'POST', body: JSON.stringify({ employee_id: employeeId, shot: bytesToBase64(shot), detail: true }) }, scope)
}

/**
 * 撮った 1 本 (`VEIN IDENTIFY KEEP ALL` の記録) を、その人の承認済みの記録とだけサーバーで比べる (1:1。保存しない)。
 * 免許証などで本人が決まった照合でモジュールが外れたときの確かめに使う
 */
export async function postVeinVerifyShot(employeeId: string, shot: Uint8Array, scope: RequestTokenScope = 'default'): Promise<VeinVerifyShotResult> {
  return request<VeinVerifyShotResult>('/api/vein/verify-shot', { method: 'POST', body: JSON.stringify({ employee_id: employeeId, shot: bytesToBase64(shot) }) }, scope)
}

/** 指静脈のモジュールの記録 (1 件分)。`record` は base64 */
export interface ApiVeinModuleRecord {
  employee_id: string
  record: string
  updated_at: string
  /** 登録した端末の id (端末の token の sub)。分からなければ null / 無し (古いサーバー) */
  registered_device_id?: string | null
  /**
   * 端末の token で取ったときの出どころ (`own` = その端末で撮った記録 / `other` = 他の端末から引き継いだ記録。混ぜていない)。
   * 基の記録・端末の token でない・古いサーバーでは無し
   */
  source?: 'own' | 'other'
  /**
   * `trimmed` = この端末で管理者が本を抜いた記録 (混ぜ直していない。Refs ippoan/alc-app#745)。
   * `replaced` = 診断の画面で記録の弱い 1 枚を置き換えた世代 (Refs ippoan/alc-app-s3#390)。
   * どちらでもない・古いサーバーでは無し
   */
  record_kind?: 'trimmed' | 'replaced'
  /** 配っている世代の番号 (その人の通し番号)。世代を知らない古いサーバーは無い (Refs ippoan/alc-app#745) */
  generation?: number
  generation_id?: string
  /**
   * `approved` = 承認済みの世代 / `pending_own` = この端末で登録した承認待ちの世代 (`?generations=1` を付けた端末にだけ配る。
   * 照合には使わない)。古いサーバーは無い (承認済みだけを配る)
   */
  generation_state?: 'approved' | 'pending_own'
}

/**
 * 承認済みのモジュールの記録を全件取る (端末のモジュールへ書き戻す元、Refs ippoan/alc-app#436)。
 * 配るのは承認済みの一番新しい世代 1 つ (端末ごとの記録は無い)。この端末で登録した承認待ちの世代はそれより新しければ配られ、
 * `generation_state` が `pending_own` になる (Refs ippoan/alc-app#745)。
 * 端末の鍵で取ると、その端末で外している人 (`excluded_employee_ids`) と本を抜いた記録にしている人
 * (`trimmed_employee_ids`) が付く (Refs ippoan/alc-app#745。古いサーバーは付けない)
 */
export async function getVeinModuleTemplates(scope: RequestTokenScope = 'default'): Promise<VeinModuleTemplatesResponse> {
  // `generations=1`: この端末で登録した承認待ちの世代も配ってもらう (承認待ちを見分けられる新しい画面だけが付ける)
  return request<VeinModuleTemplatesResponse>('/api/vein/module-templates?generations=1', {}, scope)
}

/** {@link getVeinModuleTemplates} の応答 */
export interface VeinModuleTemplatesResponse {
  templates: ApiVeinModuleRecord[]
  excluded_employee_ids?: string[]
  trimmed_employee_ids?: string[]
}

/**
 * 1 人の承認済みのモジュールの記録を取る (免許証・社員番号で決まった人をモジュールへ書く元。Refs ippoan/alc-app-s3#352)。
 * 全員分 (100 人で 1 MB) を取らずに済む。`employee_id` で絞れない古いサーバーは全件を返すので、その中から引く。
 * 承認済みの記録が無ければ undefined
 */
export async function getVeinModuleTemplate(employeeId: string, opts: { scope?: RequestTokenScope } = {}): Promise<ApiVeinModuleRecord | undefined> {
  return (await getVeinModuleTemplateOrExclusion(employeeId, opts)).template
}

/**
 * {@link getVeinModuleTemplate} と同じ 1 人の記録に、**この端末でその人が一時除外中か** (`excluded`) を添えて返す
 * (Refs ippoan/alc-app#745)。管理者が重複の相手をこの端末だけ外すと、端末の鍵で取ったときサーバーは記録を返さず
 * `excluded: true` を付ける。古いサーバー・端末の鍵でない取り方は `excluded` を付けないので false。
 * `trimmed` は、この端末でその人の記録から管理者が本を抜いているか (照合は抜いた記録で通す。登録し直しを案内する)。
 * 付けないサーバーでは false
 */
export async function getVeinModuleTemplateOrExclusion(employeeId: string, opts: { scope?: RequestTokenScope } = {}): Promise<{ template: ApiVeinModuleRecord | undefined; excluded: boolean; trimmed: boolean }> {
  const query = new URLSearchParams({ employee_id: employeeId })
  const res = await request<{ templates: ApiVeinModuleRecord[]; excluded?: boolean; trimmed?: boolean }>(`/api/vein/module-templates?${query}`, {}, opts.scope ?? 'default')
  return { template: res.templates.find(t => t.employee_id === employeeId), excluded: res.excluded === true, trimmed: res.trimmed === true }
}

/** 指静脈の登録の重複 (モジュールの `RC=0A`) を知らせた結果。`reason` は送らなかった理由 (`no_recipients` / `throttled`) */
export interface VeinEnrollCollisionSent {
  sent: boolean
  delivered?: number
  failed?: number
  reason?: string
}

/** 登録の結果のメールの、似ていた相手 (乗務員 id と点数 s0, s1, s2・粗い比較) */
export interface VeinEnrollReportRival {
  employee_id: string
  scores: [number, number, number]
  coarse: number | null
}

/**
 * 登録の結果 (`POST /api/vein/enroll-reports`、Refs ippoan/alc-app#745 #813)。成功・失敗とも、登録の終わりに管理者へ
 * メールで知らせるための材料。氏名は送らない (サーバーが乗務員 id から引く)。生体データは失敗のときの `shot_images` だけ
 */
export interface VeinEnrollReport {
  result: 'success' | 'failure'
  employee_id: string
  /** 登録 1 回ごとの番号 (UUID)。機体ログの `PC VEIN ENROLL <種類> run=<この値>` の行と結ぶ (Refs ippoan/alc-app-s3#390) */
  run_id: string
  /** 失敗の理由 (`not_enough` / `others_unavailable` / `collision` / 短い文) */
  reason?: string
  shots?: number
  kept?: number
  line?: string
  outcome?: 'pending' | 'auto_approved' | 'device_pending'
  others_skipped?: number
  /** 撮った順の枚ごとの判定 (`ok` / `self` = 自分の他の枚と合わない / `other` = 他の人と似ている) */
  shot_results?: { n: number; verdict: 'ok' | 'self' | 'other'; rival?: VeinEnrollReportRival }[]
  /** 規則 A はかすったが厳しい線に届かなかった相手 (参考) */
  near?: ({ shot: number } & VeinEnrollReportRival)[]
  /**
   * 失敗のときだけ: その回に撮った枚の記録 (抜いた枚も。`n` は撮った順 1 始まり、`shot` は記録のバイト列の base64)。
   * サーバーが 24 時間だけ置き、失敗の理由を後から確かめる (Refs ippoan/alc-app-s3#390)。成功のときは付けない
   */
  shot_images?: { n: number; shot: string }[]
}

/** 24 時間以内の登録の失敗の 1 件 (`GET /api/vein/enroll-reports`。撮影は返らない。Refs ippoan/alc-app-s3#390) */
export interface VeinEnrollTrail {
  run_id: string | null
  created_at_ms: number
  device_id: string | null
  reason: string | null
  shots: number | null
  kept: number | null
  line: string | null
  outcome: string | null
  shot_results: NonNullable<VeinEnrollReport['shot_results']>
  near: NonNullable<VeinEnrollReport['near']>
  /** 撮った枚がサーバーに残っているか */
  has_shot_images: boolean
}

/** その人の 24 時間以内の登録の失敗を新しい順に読む (`limit` は 1〜50) */
export async function getVeinEnrollTrails(employeeId: string, limit = 10, scope: RequestTokenScope = 'default'): Promise<VeinEnrollTrail[]> {
  const q = new URLSearchParams({ employee_id: employeeId, limit: String(limit) })
  const res = await request<{ reports?: VeinEnrollTrail[] }>(`/api/vein/enroll-reports?${q}`, {}, scope)
  return res?.reports ?? []
}

/** 登録の結果を管理者へメールで知らせる (alc-vein-worker)。端末の鍵が要る。`reason` は送らなかった理由 */
export async function postVeinEnrollReport(report: VeinEnrollReport, scope: RequestTokenScope = 'default'): Promise<VeinEnrollCollisionSent> {
  const jwt = await requireDeviceJwt(scope)
  return proxyRequest<VeinEnrollCollisionSent>('/api/vein/enroll-reports', jwt, { method: 'POST', body: JSON.stringify(report) })
}

/**
 * 指静脈の診断の結果 (`POST /api/vein/diagnosis-reports`、Refs ippoan/alc-app-s3#390)。画面の「結果を送信」を押したときだけ送る。
 * サーバーは R2 に 1 日だけ暗号化して置き、Claude が読んで「奥まで入っていない」「指を変える」などを提案する。
 * 氏名は入れない (`employee_id` だけ)。`results` の中身は画面の計測の回ごとの結果、`shot_images` は撮った記録 (base64) で上限 20 枚
 */
export interface VeinDiagnosisReport {
  /** 計測 1 回ごとの番号 (同じ run の再送はサーバーで別の key になる) */
  run_id: string
  employee_id: string
  results: {
    app_version?: string
    count: number
    shots: Record<string, unknown>[]
  }
  shot_images: { n: number; shot: string }[]
}

/** 診断の結果を alc-vein-worker へ送る ({@link VeinDiagnosisReport})。端末の鍵が要る */
export async function postVeinDiagnosisReport(report: VeinDiagnosisReport, scope: RequestTokenScope = 'default'): Promise<unknown> {
  const jwt = await requireDeviceJwt(scope)
  return proxyRequest<unknown>('/api/vein/diagnosis-reports', jwt, { method: 'POST', body: JSON.stringify(report) })
}

/** 記録の置き換えの前後の合格の数 (`passes` / `total`) */
export interface VeinRecordReplacePasses {
  passes: number
  total: number
}

/**
 * 記録の弱い 1 枚の置き換えの提案 (`POST /api/vein/diagnosis-reports/replace` の `dry_run: true`、Refs ippoan/alc-app-s3#390)。
 * `weak_index` は記録の枚 (0 始まり)、`pick_shot_n` は診断の回 (1 始まり)。残す枚と合わない撮影は worker が候補にしない
 */
export interface VeinRecordReplaceProposal {
  weak_index: number
  weak_stats: { passes: number; coarse_median: number | null }
  pick_shot_n: number
  pick_matches: number
  kept_matches_median: number | null
  before: VeinRecordReplacePasses
  after: VeinRecordReplacePasses
  per_shot: { n: number; before_pass: boolean; after_pass: boolean; before_coarse: number | null; after_coarse: number | null }[]
}

/** 提案が無い理由: 置き換えても良くならない / 撮れた回が少なすぎる / 残す枚と合いきる撮影が無い / 他の枚と大差のある (外れる) 枚が無い */
export type VeinRecordReplaceReason = 'no_improvement' | 'too_few_shots' | 'no_fitting_shot' | 'no_outlier'

/** 記録の 1 枚が診断の回とどれだけ合ったか (`index` は 0 始まり) */
export interface VeinRecordReplaceEntry {
  index: number
  passes: number
  coarse_median: number | null
}

export interface VeinRecordReplaceDryRun {
  proposal: VeinRecordReplaceProposal | null
  reason?: VeinRecordReplaceReason
  /** いちばん合わない枚 (0 始まり)。提案の有無にかかわらず返す。古い worker は返さない */
  weak_index?: number
  weak_stats?: VeinRecordReplaceProposal['weak_stats']
  /** 記録の枚それぞれの合い方。古い worker は返さない */
  entries?: VeinRecordReplaceEntry[]
}

/** 置き換えた結果。`approved` = すぐ配る世代 / `pending` = 管理者の承認を待つ世代 */
export interface VeinRecordReplaceResult {
  generation_state: 'approved' | 'pending'
  weak_index: number
  pick_shot_n: number
  before: VeinRecordReplacePasses
  after: VeinRecordReplacePasses
}

export interface VeinRecordReplaceRequest {
  employee_id: string
  /** 送信済みの診断の回 ({@link VeinDiagnosisReport} の `run_id`) */
  run_id: string
  dry_run: boolean
}

/**
 * 診断で送った回の撮影で、記録の弱い 1 枚を置き換える (`POST /api/vein/diagnosis-reports/replace`、alc-vein-worker)。
 * `dry_run: true` は提案だけ返す。`false` は新しい世代を作る (古い世代は履歴から戻せる)。端末の鍵が要る
 */
export async function postVeinRecordReplace(req: VeinRecordReplaceRequest & { dry_run: true }, scope?: RequestTokenScope): Promise<VeinRecordReplaceDryRun>
export async function postVeinRecordReplace(req: VeinRecordReplaceRequest & { dry_run: false }, scope?: RequestTokenScope): Promise<VeinRecordReplaceResult>
export async function postVeinRecordReplace(req: VeinRecordReplaceRequest, scope: RequestTokenScope = 'default'): Promise<VeinRecordReplaceDryRun | VeinRecordReplaceResult> {
  const jwt = await requireDeviceJwt(scope)
  return proxyRequest<VeinRecordReplaceDryRun | VeinRecordReplaceResult>('/api/vein/diagnosis-reports/replace', jwt, { method: 'POST', body: JSON.stringify(req) })
}

/**
 * 端末が記録をモジュールの枠に書き直した報告 (`POST /api/vein/device-sync-reports`、Refs ippoan/alc-app#745)。
 * 生体データは送らない: `record_hash` はサーバーが配った記録 (base64 の文字列) の SHA-256 の先頭 6 バイトの 16 進 12 文字
 * (`veinRecordHash`)、`record_updated_at` は配られた版、`written_at` は端末が枠に書いた時刻
 */
export interface VeinDeviceSyncReport {
  employee_id: string
  slot: number
  record_hash: string
  record_updated_at: string
  written_at: string
}

/** 書き直した報告を alc-vein-worker へ預ける ({@link VeinDeviceSyncReport})。端末の鍵が要る */
export async function postVeinDeviceSyncReport(report: VeinDeviceSyncReport, scope: RequestTokenScope = 'default'): Promise<void> {
  const jwt = await requireDeviceJwt(scope)
  await proxyRequest<unknown>('/api/vein/device-sync-reports', jwt, { method: 'POST', body: JSON.stringify(report) })
}

/**
 * 端末 1 台に配っている世代の見え方 (`GET /api/vein/templates/{id}/served-devices` の 1 件)。
 * 配るのは承認済みの一番新しい世代 1 つで、この端末で登録した承認待ちの世代がそれより新しければ、その端末だけがそれを使う
 */
export interface ApiVeinServedDevice {
  device_id: string
  /** `base` 承認済みの世代 / `own` この端末だけ承認待ちの世代 / `trimmed` 印 (外した枚) が効いている / `excluded` 一時除外で何も配らない / `none` 配る世代が無い */
  record_kind: 'base' | 'own' | 'trimmed' | 'excluded' | 'none'
  /** 配っている世代の番号 (配らなければ null) */
  generation: number | null
  /** `approved` 承認済み / `pending_own` この端末だけ承認待ち (配らなければ null) */
  generation_state: 'approved' | 'pending_own' | null
  record_count: number | null
  updated_at: string | null
  record_hash: string | null
  /** 配っている世代から外してある枚の位置 (0 始まり) */
  removed_indexes: number[]
  /** 端末の最後の報告との比べ: `synced` 配っている記録と同じ / `stale` 報告はあるが違う (古い版) / `none` 報告なし */
  sync: {
    state: 'synced' | 'stale' | 'none'
    slot: number | null
    record_hash: string | null
    record_updated_at: string | null
    written_at: string | null
    reported_at: string | null
  }
}

/** 承認待ちの世代 (`served-devices` の `pending`) */
export interface ApiVeinServedPending {
  generation: number
  generation_id: string
  registered_device_id: string | null
  created_at: string
  /** 承認済みで配っている世代より新しいか (新しければ、承認すると、この世代を登録した端末と、登録した世代を持たない端末がこの世代になる) */
  newer_than_serving: boolean
}

/** {@link getVeinServedDevices} の応答 */
export interface ApiVeinServedDevices {
  employee_id: string
  /** いま全体の最新として配っている世代 (承認済みの一番新しい世代)。無ければ null */
  base: { generation: number, generation_id: string, updated_at: string, record_count: number | null, record_hash: string, base_trim: { removed_indexes: number[], trimmed_at: string } | null } | null
  pending: ApiVeinServedPending[]
  devices: ApiVeinServedDevice[]
}

/**
 * 乗務員 1 人の記録を各端末へ何として配っているかと、端末が最後に書いた版を取る (管理者だけ。Refs ippoan/alc-app#745)。
 * `deviceIds` は端末の一覧 (サーバーが知っている端末には足される)。承認済みの記録が無い (404) ときは null
 */
export async function getVeinServedDevices(employeeId: string, deviceIds: string[] = []): Promise<ApiVeinServedDevices | null> {
  const query = deviceIds.length > 0 ? `?${new URLSearchParams({ device_ids: deviceIds.join(',') })}` : ''
  try {
    return await request<ApiVeinServedDevices>(`/api/vein/templates/${encodeURIComponent(employeeId)}/served-devices${query}`, {}, 'admin')
  }
  catch (e) {
    if (failureStatus(e) === 404) return null
    throw e
  }
}

/**
 * 指静脈の登録がモジュールの重複検査 (`RC=0A`) で止まったとき、照合で当たった相手 (B) を管理者へ知らせる
 * (`POST /api/vein/enroll-collisions`、Refs ippoan/alc-app#745)。サーバーは端末を token の `X-Device-Id` から取るので
 * 端末の鍵で送る (鍵の選び方は {@link putVeinModuleDeviceRecord} と同じ)。`moduleId` は照合で当たったモジュールの ID。
 * `capture` は相手を確かめるときに撮った登録しようとした人 (A) の 1 本 (`VEIN RECORD 1` の中身)。管理者が B の記録の
 * どの本が A と合うかを見るのに使う (撮れなければ null で、送らない)
 */
export async function postVeinEnrollCollision(
  enrollingEmployeeId: string,
  collidingEmployeeId: string,
  moduleId: number | null,
  scope: RequestTokenScope = 'default',
  capture: Uint8Array | null = null,
): Promise<VeinEnrollCollisionSent> {
  const jwt = await requireDeviceJwt(scope)
  return proxyRequest<VeinEnrollCollisionSent>('/api/vein/enroll-collisions', jwt, {
    method: 'POST',
    body: JSON.stringify({
      enrolling_employee_id: enrollingEmployeeId,
      colliding_employee_id: collidingEmployeeId,
      ...(moduleId === null ? {} : { module_id: moduleId }),
      ...(capture === null ? {} : { enrolling_capture: bytesToBase64(capture) }),
    }),
  })
}

/** 指静脈の端末ごとの一時除外 1 件 (管理者が重複の相手をその端末だけ外したもの)。一覧では `name` (社員の氏名) が付く */
/** 同意の記録 1 件 (`GET /api/vein/consents`)。生体認証符号・体温・血圧の取扱いへの同意を、登録のたびに 1 行残したもの */
export interface ApiBiometricConsent {
  id: string
  employee_id: string
  code: string | null
  name: string
  /** 同意した文面の版 (`utils/biometric-consent` の `BIOMETRIC_CONSENT_VERSION`) */
  consent_version: string
  agreed_at: string
  /** 同意した端末 (端末の鍵でない登録は null) */
  device_id: string | null
}

/** 同意の記録の一覧 (管理者だけ。新しい順。`limit` はサーバーが 1〜1000 に丸める、既定 200) */
export async function listBiometricConsents(opts: { employeeId?: string; limit?: number } = {}): Promise<ApiBiometricConsent[]> {
  const q = new URLSearchParams()
  if (opts.employeeId) q.set('employee_id', opts.employeeId)
  if (opts.limit !== undefined) q.set('limit', String(opts.limit))
  const qs = q.toString()
  return (await request<{ consents: ApiBiometricConsent[] }>(`/api/vein/consents${qs ? `?${qs}` : ''}`, {}, 'admin')).consents
}

/** 「同意がまだの人」から外した社員 1 人 */
export interface ApiBiometricConsentExclusion {
  employee_id: string
  excluded_at: string
}

/** 「同意がまだの人」から外した社員の一覧 (管理者だけ。新しい順。全管理者で共有。Refs ippoan/alc-app#785) */
export async function listBiometricConsentExclusions(): Promise<ApiBiometricConsentExclusion[]> {
  return (await request<{ exclusions: ApiBiometricConsentExclusion[] }>('/api/vein/consent-exclusions', {}, 'admin')).exclusions
}

/** 社員を「同意がまだの人」から外す (管理者だけ。既に外していれば何もしない) */
export async function excludeFromBiometricConsent(employeeId: string): Promise<void> {
  await request<void>(`/api/vein/consent-exclusions/${encodeURIComponent(employeeId)}`, { method: 'PUT' }, 'admin')
}

/** 外した社員を「同意がまだの人」に戻す (管理者だけ) */
export async function unexcludeFromBiometricConsent(employeeId: string): Promise<void> {
  await request<void>(`/api/vein/consent-exclusions/${encodeURIComponent(employeeId)}`, { method: 'DELETE' }, 'admin')
}

export interface ApiVeinDeviceExclusion {
  id: string
  employee_id: string
  name?: string
  device_id: string
  excluded_at: string
  excluded_by_user_id: string | null
  reason: string | null
}

/** 社員をその端末だけ一時除外する (管理者だけ、`POST /api/vein/device-exclusions`。Refs ippoan/alc-app#745) */
export async function createVeinDeviceExclusion(employeeId: string, deviceId: string, reason?: string): Promise<ApiVeinDeviceExclusion> {
  return request<ApiVeinDeviceExclusion>('/api/vein/device-exclusions', {
    method: 'POST',
    body: JSON.stringify({ employee_id: employeeId, device_id: toColonDeviceId(deviceId), ...(reason ? { reason } : {}) }),
  }, 'admin')
}

/** 除外中の一覧 (管理者だけ、`GET /api/vein/device-exclusions`) */
export async function listVeinDeviceExclusions(): Promise<ApiVeinDeviceExclusion[]> {
  return (await request<{ exclusions: ApiVeinDeviceExclusion[] }>('/api/vein/device-exclusions', {}, 'admin')).exclusions
}

/**
 * 認証の履歴の 1 件 (指静脈か顔の、照合 1 回か登録 1 回)。`at` は UTC、`employee_name` は名簿に無ければ null。
 * `employee_id` は 1:N で誰にも当たらなかった照合では null。
 * `kind` 以下は新しいサーバー (Refs ippoan/alc-app#953) だけが返す。`kind` が無ければ照合 (`auth`)
 */
export interface ApiVeinAuthLogEntry {
  /** 記録の ID (写真の口 {@link fetchAuthLogPhoto} に使う。`method` ごとの表の ID) */
  id: string
  at: string
  /** 管理者の token で届いた登録の報告は端末が無く null (そのとき `device_name` は空) */
  device_id: string | null
  device_name: string
  employee_id: string | null
  employee_name: string | null
  /** 照合: `IDENTIFIED` / `NOMATCH` / `ERROR`、登録: `success` / `failure` */
  module_result: string
  kind?: 'auth' | 'enroll'
  /** 照合の形 (`verify` = 1:1 / `identify` = 1:N) */
  mode?: string | null
  /** `FP` = 指紋互換で通した */
  via?: string | null
  /** モジュールが当てた枠の持ち主 */
  hit_employee_id?: string | null
  hit_employee_name?: string | null
  /** 登録の失敗の理由 (登録のみ) */
  reason?: string | null
  /** 承認の扱い (`pending` / `auto_approved` / `device_pending`。登録のみ) */
  outcome?: string | null
  /** 撮った回数 (登録のみ) */
  shots?: number | null
  /** 残した枚数 (登録のみ) */
  kept?: number | null
  /** 照合を始めた画面の名前 (照合のみ。古いサーバーは返さない) */
  screen?: string | null
  /** 照合したときの画面の URL (照合のみ。古いサーバーは返さない) */
  page_url?: string | null
  /** 本人確認の方法 (Refs ippoan/alc-app#975)。古いサーバーは返さない (= 指静脈) */
  method?: 'vein' | 'face'
  /** 顔: その回で一番近かった一致度 (0〜1) */
  best_similarity?: number | null
  /** 照合のときの写真の URL (点呼の顔写真と同じ置き場)。顔・指静脈とも撮れた回すべて (顔の通った回は 2026-12-20 より前の行には無い) */
  photo_url?: string | null
}

/** 指静脈の履歴の 1 日ぶん (`more` は 1000 件を超えて切ったとき true) */
export interface ApiVeinAuthLog {
  day: string
  device_id: string | null
  entries: ApiVeinAuthLogEntry[]
  more: boolean
}

/**
 * 何時に・どの端末で・誰が指静脈で照合・登録したか (`GET /api/vein/auth-log`)。
 * `day` は日本時間の YYYY-MM-DD (省くと今日)、`deviceId` を省くと全端末。
 * `scope` はシステム管理者の画面は管理者、運行管理者の画面は席の鍵 (管理者でログインしていればそちら。{@link AlertMailScope} と同じ)
 */
export async function getVeinAuthLog(opts: { day?: string; deviceId?: string } = {}, scope: AlertMailScope = 'admin'): Promise<ApiVeinAuthLog> {
  const q = new URLSearchParams()
  if (opts.day) q.set('day', opts.day)
  if (opts.deviceId) q.set('device_id', opts.deviceId)
  const qs = q.toString()
  return request<ApiVeinAuthLog>(`/api/vein/auth-log${qs ? `?${qs}` : ''}`, {}, scope)
}

/** 一時除外を取り消す (管理者だけ、`DELETE /api/vein/device-exclusions/{id}`) */
export async function deleteVeinDeviceExclusion(id: string): Promise<void> {
  await request<void>(`/api/vein/device-exclusions/${encodeURIComponent(id)}`, { method: 'DELETE' }, 'admin')
}

/** 本 1 本と、ある人の指との点数 (`scores` は照合の点数、`pass` は合格したか) */
export interface ApiVeinTrimScore {
  scores: number[]
  pass: boolean
  /** 日報の厳しい線の粗い比較 (小さいほど近い。古いサーバーは無い) */
  coarse?: number | null
  /** 端末のモジュールと同じ規則 (A/B/C) で本人の他の本のどれかと合うか (古いサーバーは無い) */
  verified?: boolean
  /** 合った規則 (`A`/`B`/`C`。合わなければ null) */
  rule?: string | null
}

/**
 * 記録の本 1 本の見立て (Refs ippoan/alc-app#745)。`self` = 本人の他の本との点数、`partner` = 登録しようとした人 (A) の
 * 指との点数 (比べる相手が無ければ null)、`suggested` = 抜くことを勧める本か
 */
export interface ApiVeinTrimTemplate {
  index: number
  self: ApiVeinTrimScore | null
  partner: ApiVeinTrimScore | null
  suggested: boolean
}

/** その端末で効いている、本を抜いた記録 (元に戻すまで端末へ配る) */
export interface ApiVeinActiveTrim {
  id: string
  removed_indexes: number[]
  created_at: string
}

/**
 * B の記録のどの本を抜くかの候補 (`GET /api/vein/record-trims/candidates`)。`partner_source` は A の指をどこから取ったか
 * (`record` = A の登録 / `capture` = 重複のときに撮った 1 本 / null = 無い)
 */
export interface ApiVeinTrimCandidates {
  employee_id: string
  device_id: string
  record_kind: 'own' | 'other' | 'stored'
  templates: ApiVeinTrimTemplate[]
  partner_source: 'record' | 'capture' | null
  active_trim: ApiVeinActiveTrim | null
}

/**
 * 重複の相手 (B) の、その端末へ配っている記録の本ごとの見立てを取る (管理者だけ。Refs ippoan/alc-app#745)。
 * `partnerId` は登録しようとした人 (A。省略すると相手なしで、本人の他の本との点数だけ。付けないとクエリに出さない)。
 * 口が無い古いサーバー・B に承認済みの記録が無い (どちらも 404) ときは null (画面は節を出さない)
 */
export async function getVeinTrimCandidates(employeeId: string, deviceId: string, partnerId?: string): Promise<ApiVeinTrimCandidates | null> {
  const query = new URLSearchParams({ employee_id: employeeId, device_id: toColonDeviceId(deviceId) })
  if (partnerId) query.set('partner_id', partnerId)
  try {
    return await request<ApiVeinTrimCandidates>(`/api/vein/record-trims/candidates?${query}`, {}, 'admin')
  }
  catch (e) {
    if (failureStatus(e) === 404) return null
    throw e
  }
}

/** 本を抜いた記録 1 件 (一覧では `name` = 社員の氏名が付く) */
export interface ApiVeinRecordTrim {
  id: string
  employee_id: string
  name?: string
  device_id: string
  removed_indexes: number[]
  created_at: string
  created_by_user_id: string | null
}

/**
 * B の記録からその端末の分だけ本を抜く (管理者だけ、`POST /api/vein/record-trims`。Refs ippoan/alc-app#745)。
 * 端末は次の同期で抜いた記録に書き直す。元に戻すまで、または B がその端末で登録し直すまで効く
 */
export async function createVeinRecordTrim(employeeId: string, deviceId: string, removeIndexes: number[]): Promise<ApiVeinRecordTrim> {
  return request<ApiVeinRecordTrim>('/api/vein/record-trims', {
    method: 'POST',
    body: JSON.stringify({ employee_id: employeeId, device_id: toColonDeviceId(deviceId), remove_indexes: removeIndexes }),
  }, 'admin')
}

/** 本を抜いた記録を元に戻す (管理者だけ、`POST /api/vein/record-trims/{id}/revert`) */
export async function revertVeinRecordTrim(id: string): Promise<void> {
  await request<void>(`/api/vein/record-trims/${encodeURIComponent(id)}/revert`, { method: 'POST' }, 'admin')
}

/** 効いている本を抜いた記録の一覧 (管理者だけ、`GET /api/vein/record-trims`。新しい順) */
export async function listVeinRecordTrims(): Promise<ApiVeinRecordTrim[]> {
  return (await request<{ trims: ApiVeinRecordTrim[] }>('/api/vein/record-trims', {}, 'admin')).trims
}

/** 基の記録 (`vein_templates`) から抜いている本 (承認済み・承認待ちの一覧の行にも、抜いているときだけ付く) */
export interface ApiVeinBaseTrim {
  /** 元の記録の中での、抜いている本の位置 */
  removed_indexes: number[]
  trimmed_at: string
  trimmed_by_user_id: string | null
}

/** 世代の印の応答の形 (`created_at` = 付けた時刻)。画面の {@link ApiVeinBaseTrim} は `trimmed_at` で持つ */
interface RawGenerationTrim {
  removed_indexes: number[]
  created_at?: string
  trimmed_at?: string
  created_by_user_id?: string | null
  trimmed_by_user_id?: string | null
}

/**
 * 基の記録の本ごとの見立て (`GET /api/vein/templates/{employee_id}/base-trim`)。端末も pick も無い。
 * `templates` は抜いている間も元の記録の全本 (位置は元の記録の中の順)。抜いている本は `base_trim.removed_indexes`
 */
export interface ApiVeinBaseTrimCandidates {
  employee_id: string
  /** 見立てた世代 (いま全体の最新として配っている世代 = 承認済みの一番新しい世代)。世代を知らない古いサーバーは無い */
  generation?: number
  generation_id?: string
  record_kind: 'base' | 'generation'
  templates: ApiVeinTrimTemplate[]
  partner_source: 'record' | 'capture' | null
  base_trim: ApiVeinBaseTrim | null
}

/**
 * 基の記録の本ごとの見立てを取る (管理者だけ。Refs ippoan/alc-app#745)。`partnerId` は比べる相手 (省略すると本人の他の本との点数だけ)。
 * 承認済みの記録が無い (404) ときは null
 */
export async function getVeinBaseTrimCandidates(employeeId: string, partnerId?: string): Promise<ApiVeinBaseTrimCandidates | null> {
  const query = partnerId ? `?${new URLSearchParams({ partner_id: partnerId })}` : ''
  try {
    const res = await request<Omit<ApiVeinBaseTrimCandidates, 'base_trim'> & { base_trim: RawGenerationTrim | null }>(`/api/vein/templates/${encodeURIComponent(employeeId)}/base-trim${query}`, {}, 'admin')
    const t = res.base_trim
    return { ...res, base_trim: t ? { removed_indexes: t.removed_indexes, trimmed_at: t.trimmed_at ?? t.created_at ?? '', trimmed_by_user_id: t.trimmed_by_user_id ?? t.created_by_user_id ?? null } : null }
  }
  catch (e) {
    if (failureStatus(e) === 404) return null
    throw e
  }
}

/** 基の記録から本を抜いた結果 */
export interface ApiVeinBaseTrimResult {
  employee_id: string
  removed_indexes: number[]
  base_trimmed_at: string
  updated_at: string
}

/**
 * 基の記録から本を抜く (管理者だけ、`POST /api/vein/templates/{employee_id}/base-trim`)。最大 2 本・残り 4 本以上。
 * `removeIndexes` は元の記録の中での、抜きたい本の全部 (既に抜いていれば元の記録から組み直す。差分ではない)。
 * 読んだ後に基の記録が変わっていれば 409 `base_changed` (読み直す)
 */
export async function createVeinBaseTrim(employeeId: string, removeIndexes: number[]): Promise<ApiVeinBaseTrimResult> {
  return request<ApiVeinBaseTrimResult>(`/api/vein/templates/${encodeURIComponent(employeeId)}/base-trim`, {
    method: 'POST',
    body: JSON.stringify({ removed_indexes: removeIndexes }),
  }, 'admin')
}

/** 基の記録から抜いた本を元に戻す (管理者だけ、`POST /api/vein/templates/{employee_id}/base-trim/revert`) */
export async function revertVeinBaseTrim(employeeId: string): Promise<void> {
  await request<void>(`/api/vein/templates/${encodeURIComponent(employeeId)}/base-trim/revert`, { method: 'POST' }, 'admin')
}

/** 指静脈の登録 (1 件分、承認待ち・承認済みの一覧で共通)。`updated_at` は承認するときの版 */
export interface ApiVeinTemplateVersion {
  employee_id: string
  updated_at: string
  /** 基の記録から本を抜いているときだけ付く */
  base_trim?: ApiVeinBaseTrim
}

/**
 * 承認待ちの指静脈の登録を全件取る (管理者だけ、Refs ippoan/alc-app#436)。
 * 登録は管理者が承認するまで照合に使われない。口がまだ無い backend (404) は 0 件として扱う。
 */
export async function getPendingVeinTemplates(): Promise<ApiVeinTemplateVersion[]> {
  try {
    return await request<ApiVeinTemplateVersion[]>('/api/vein/templates/pending', {}, 'admin')
  } catch (e) {
    if (failureStatus(e) === 404) return []
    throw e
  }
}

/**
 * 承認済みの指静脈の登録を全件取る (管理者だけ、Refs ippoan/alc-app#436)。
 * 乗務員一覧で承認済みの指静脈を削除するのに使う。口がまだ無い backend (404) は 0 件として扱う。
 */
export async function getApprovedVeinTemplates(): Promise<ApiVeinTemplateVersion[]> {
  try {
    return await request<ApiVeinTemplateVersion[]>('/api/vein/templates/approved', {}, 'admin')
  } catch (e) {
    if (failureStatus(e) === 404) return []
    throw e
  }
}

/**
 * 指静脈の登録を承認する (管理者だけ、Refs ippoan/alc-app#436)。`updatedAt` は一覧で見た版で、
 * そのあいだに登録し直されていたら 409 になる (見ていない版を承認しないため)。
 * `deviceId` があれば、その端末の記録 (端末ごとの記録の承認待ち) を承認する
 */
export async function approveVeinTemplate(employeeId: string, updatedAt: string, deviceId?: string): Promise<void> {
  await request<void>(`/api/vein/templates/${encodeURIComponent(employeeId)}/approve`, {
    method: 'POST',
    body: JSON.stringify({ updated_at: updatedAt, ...(deviceId ? { device_id: deviceId } : {}) }),
  }, 'admin')
}

/** 承認待ちのモジュールの記録 (1 件分、記録の中身は持たない)。`updated_at` は承認するときの版 */
export interface ApiVeinPendingModule {
  employee_id: string
  name: string
  updated_at: string
  registered_device_id?: string | null
  /** 承認待ちの世代の番号 (その人の通し番号) と id。世代を知らない古いサーバーは無い (Refs ippoan/alc-app#745) */
  generation?: number
  generation_id?: string
  /** 端末ごとの記録の承認待ちなら、その端末 (承認の body に返す)。乗務員の記録の承認待ちは無し */
  device_id?: string
}

/**
 * 承認待ちのモジュールの記録の一覧 (端末の画面で運行管理者が承認する元、Refs ippoan/alc-app#436)。
 * 端末の token でも呼べる (管理画面の `getPendingVeinTemplates` は管理者だけ)
 */
export async function getPendingVeinModuleTemplates(scope: RequestTokenScope = 'default'): Promise<ApiVeinPendingModule[]> {
  return (await request<{ templates: ApiVeinPendingModule[] }>('/api/vein/module-templates/pending', {}, scope)).templates
}

/**
 * 運行管理者が端末で自分の指静脈を照合してから承認する。承認者は照合で決まった社員。
 * サーバーは承認者が運行管理者 (役割 manager / admin) で、自分の記録が承認済みで、自分自身でないことを確かめる。
 * `updatedAt` は一覧で見た版 (登録し直されていたら 409)
 */
export async function approveVeinByEmployee(employeeId: string, approverEmployeeId: string, updatedAt: string, deviceId?: string, scope: RequestTokenScope = 'default'): Promise<void> {
  await request<void>(`/api/vein/templates/${encodeURIComponent(employeeId)}/approve-by-employee`, {
    method: 'POST',
    body: JSON.stringify({ approver_employee_id: approverEmployeeId, updated_at: updatedAt, ...(deviceId ? { device_id: deviceId } : {}) }),
  }, scope)
}

/** 世代 1 つ (`GET /api/vein/templates/{id}/generations`)。記録そのものは持たない (Refs ippoan/alc-app#745) */
export interface ApiVeinGeneration {
  id: string
  /** その人の通し番号 (1 から) */
  generation: number
  /** `pending` 承認待ち / `approved` 承認済み / `revoked` 取り消し */
  status: 'pending' | 'approved' | 'revoked'
  /** `register` 登録 / `add_finger` この端末の指を足す / `grow` 覚えから育てた / `migrated` 移行 */
  origin: string
  /** `auto` 自動承認 / `strict_line` 厳しい線を通った枚だけで組んだので判定なしで承認 / `admin` 管理者 / `manager` 運行管理者 / `migrated` 移行。承認待ちは null */
  approval_kind: string | null
  registered_device_id: string | null
  created_at: string
  approved_at: string | null
  revoked_at: string | null
  /** `manual` 手動 / `rollback` 1 つ前に戻した / `replaced` 同じ端末の新しい登録に置き換わった */
  revoke_reason: string | null
  content_version: string
  /** 登録した元の枚数 */
  entry_count: number | null
  /** 配る枚数 (印が効いていれば外した後) */
  served_count: number | null
  record_hash: string
  /** 効いている印 (外した枚)。無ければ null */
  trim: { id: string, removed_indexes: number[], created_at: string, created_by_user_id: string | null } | null
  /** いま全体の最新として配っている世代か (承認済みの一番新しい) */
  serving: boolean
  note_count: number
}

/** 乗務員 1 人の世代の一覧 (新しい順。取り消しも含む。管理者だけ) */
export async function getVeinGenerations(employeeId: string): Promise<ApiVeinGeneration[]> {
  const res = await request<{ generations: ApiVeinGeneration[] }>(`/api/vein/templates/${encodeURIComponent(employeeId)}/generations`, {}, 'admin')
  return res.generations
}

/** 世代を承認する (承認待ちの世代と、取り消した世代の承認し直し。管理者だけ)。承認待ちでも取り消しでもなければ 409 `approve_conflict` */
export async function approveVeinGeneration(generationId: string): Promise<void> {
  await request<void>(`/api/vein/generations/${encodeURIComponent(generationId)}/approve`, { method: 'POST' }, 'admin')
}

/**
 * 世代を取り消す (管理者だけ)。承認済みの最後の 1 つは `allowEmpty` が無いと 409 `would_leave_no_approved_generation`
 * (取り消すと全端末からその人の指静脈が消える)
 */
export async function revokeVeinGeneration(generationId: string, allowEmpty = false): Promise<void> {
  await request<void>(`/api/vein/generations/${encodeURIComponent(generationId)}/revoke`, {
    method: 'POST',
    body: JSON.stringify(allowEmpty ? { allow_empty: true } : {}),
  }, 'admin')
}

/** 1 つ前に戻す (管理者だけ): 承認済みの一番新しい世代を取り消し、1 つ前の承認済みの世代を配る。1 つ前が無ければ 409 `no_previous_generation` */
export async function rollbackVeinGeneration(employeeId: string): Promise<{ revoked_generation: number, serving_generation: number }> {
  return request<{ revoked_generation: number, serving_generation: number }>(`/api/vein/templates/${encodeURIComponent(employeeId)}/rollback`, { method: 'POST' }, 'admin')
}

/** 世代に印を付ける (元の記録から `removedIndexes` の枚を外した記録を配る。管理者だけ。その世代を配る端末に効く) */
export async function createVeinGenerationTrim(generationId: string, removedIndexes: number[]): Promise<void> {
  await request<unknown>(`/api/vein/generations/${encodeURIComponent(generationId)}/trim`, {
    method: 'POST',
    body: JSON.stringify({ removed_indexes: removedIndexes }),
  }, 'admin')
}

/** 世代の印を戻す (外す前の枚を配る。管理者だけ)。印が無ければ 404 `trim_not_found` */
export async function revertVeinGenerationTrim(generationId: string): Promise<void> {
  await request<void>(`/api/vein/generations/${encodeURIComponent(generationId)}/trim/revert`, { method: 'POST' }, 'admin')
}

/** 世代の備考 1 件 (書くのは管理画面だけ。追記と取り下げだけで消さない) */
export interface ApiVeinGenerationNote {
  id: string
  generation_id: string
  employee_id: string
  generation: number
  body: string
  tags: string[]
  /** 書いたログイン管理者 */
  author_user_id: string
  created_at: string
  retracted_at: string | null
  retracted_by_user_id: string | null
}

/** 世代の備考の一覧 (古い順。取り下げたものも `retracted_at` つき。管理者だけ) */
export async function getVeinGenerationNotes(generationId: string): Promise<ApiVeinGenerationNote[]> {
  return (await request<{ notes: ApiVeinGenerationNote[] }>(`/api/vein/generations/${encodeURIComponent(generationId)}/notes`, {}, 'admin')).notes
}

/** 世代に備考を書く (本文 1〜1000 文字、タグは 10 個まで・各 1〜32 文字。管理者だけ) */
export async function addVeinGenerationNote(generationId: string, body: string, tags: string[] = []): Promise<ApiVeinGenerationNote> {
  return request<ApiVeinGenerationNote>(`/api/vein/generations/${encodeURIComponent(generationId)}/notes`, {
    method: 'POST',
    body: JSON.stringify({ body, tags }),
  }, 'admin')
}

/** 備考を取り下げる (消さずに取り下げ済みにする。書いた管理者か admin) */
export async function retractVeinGenerationNote(noteId: string): Promise<void> {
  await request<unknown>(`/api/vein/generation-notes/${encodeURIComponent(noteId)}/retract`, { method: 'POST' }, 'admin')
}

/** 指静脈の登録を消す (管理者の却下・承認済みの削除、Refs ippoan/alc-app#436) */
export async function deleteVeinTemplate(employeeId: string): Promise<void> {
  await request<void>(`/api/vein/templates/${encodeURIComponent(employeeId)}`, { method: 'DELETE' }, 'admin')
}

/** 血圧の通知の設定 (社員 1 人分、Refs ippoan/alc-app#436) */
export interface ApiBpNotifyEmployee {
  employee_id: string
  name: string
  code: string
  role: string[]
  lineworks_user_id: string | null
  lineworks_name: string | null
  email: string | null
  notify_self: boolean
  daily_report: boolean
}

/** 血圧の通知の設定の更新 (省略した項目は変えない) */
export interface ApiBpNotifyUpdate {
  lineworks_user_id?: string | null
  lineworks_name?: string | null
  email?: string | null
  notify_self?: boolean
}

/** LINE WORKS のユーザー (結び付け先の候補) */
export interface ApiLineworksUser {
  user_id: string
  name: string
  email: string | null
}

/** 氏名での結び付けの結果。`dry_run` なら候補を返すだけで何も変えない */
export interface ApiBpNotifyLinkResult {
  dry_run: boolean
  candidates: {
    employee_id: string
    employee_name: string
    lineworks_user_id: string
    lineworks_name: string
    email: string | null
  }[]
  skipped: {
    employee_id: string
    employee_name: string
    reason: 'no_lineworks_user' | 'multiple_lineworks_users' | 'lineworks_user_taken'
  }[]
  linked: number
}

/** アルコール検知メールの宛先 1 件 (メールのある宛先だけ。`member` = グループ「アルコール検知」に入っているか) */
export interface ApiAlertMailRecipient {
  id: string
  name: string
  email: string
  member: boolean
  enabled: boolean
}

/** アルコール検知メールの宛先の口の鍵。システム管理者の画面は管理者、運行管理者の画面は席の鍵 (管理者でログインしていればそちら) */
export type AlertMailScope = 'admin' | 'manager-device'

/**
 * メールの宛先の組の種類。`alcohol` = グループ「アルコール検知」、
 * `tenko-anomaly` = グループ「点呼の異常」(予定超過・日常点検の異常・安全判定の中断・遠隔点呼への切り替え・点呼の取消・安全運転判定の不合格)、
 * `tenko-notice` = グループ「IT点呼通知」(IT点呼・遠隔点呼の着信と判定、毎朝の判定待ちのまとめ)、
 * `tenko-normal` = グループ「通常点呼通知」(点呼の完了。全区分)、
 * `equipment-failure` = グループ「機器故障」(機器の故障の記録)
 */
export type AlertMailKind = 'alcohol' | 'tenko-anomaly' | 'tenko-notice' | 'tenko-normal' | 'equipment-failure'

/**
 * 宛先の組を選ぶ query。アルコール検知以外は `?group=<kind>` (`?group=tenko-anomaly` など。どれも開発用の組は無い)。
 * アルコール検知は開発用の組 (グループ「アルコール検知 (開発用)」。開発用の端末の検知はこちらへ届く) なら `?dev=1`
 */
function alertMailQuery(dev: boolean, kind: AlertMailKind = 'alcohol'): string {
  if (kind !== 'alcohol') return `?group=${kind}`
  return dev ? '?dev=1' : ''
}

/** メールの宛先の一覧 (alc-notify-worker の `GET /api/notify/alert-mail`) */
export async function getAlertMailRecipients(scope: AlertMailScope, dev = false, kind: AlertMailKind = 'alcohol'): Promise<{ group_exists: boolean, recipients: ApiAlertMailRecipient[] }> {
  return request<{ group_exists: boolean, recipients: ApiAlertMailRecipient[] }>(`/api/notify/alert-mail${alertMailQuery(dev, kind)}`, {}, scope)
}

/** メールの宛先を足して組 (「アルコール検知」/「点呼の異常」/「IT点呼通知」/「通常点呼通知」/「機器故障」) に入れる (同じメールの宛先が居ればそれを入れる) */
export async function addAlertMailRecipient(scope: AlertMailScope, body: { name: string, email: string }, dev = false, kind: AlertMailKind = 'alcohol'): Promise<ApiAlertMailRecipient> {
  return request<ApiAlertMailRecipient>(`/api/notify/alert-mail${alertMailQuery(dev, kind)}`, {
    method: 'POST',
    body: JSON.stringify(body),
  }, scope)
}

/** 宛先を組 (「アルコール検知」/「点呼の異常」/「IT点呼通知」/「通常点呼通知」/「機器故障」) に入れる / 外す */
export async function setAlertMailMember(scope: AlertMailScope, recipientId: string, member: boolean, dev = false, kind: AlertMailKind = 'alcohol'): Promise<void> {
  await request<void>(`/api/notify/alert-mail/${encodeURIComponent(recipientId)}${alertMailQuery(dev, kind)}`, {
    method: 'PUT',
    body: JSON.stringify({ member }),
  }, scope)
}

/** アルコール検知メールのテストを宛先全員に送る (alc-measurements-worker の `POST /api/measurements/alert-test`) */
export async function sendAlertMailTest(scope: AlertMailScope, dev = false): Promise<{ sent: number, failed: number }> {
  return request<{ sent: number, failed: number }>(`/api/measurements/alert-test${alertMailQuery(dev)}`, { method: 'POST' }, scope)
}

/** 名前の無い着信の LINE WORKS の知らせの宛先 1 人 (`member` = 知らせのグループに入っているか) */
export interface ApiLineworksNoticeRecipient {
  lineworks_user_id: string
  name: string
  member: boolean
  enabled: boolean
}

/** LINE WORKS のメンバー 1 人 (知らせの宛先に足す候補) */
export interface ApiLineworksNoticeCandidate {
  user_id: string
  user_name: string
}

/**
 * LINE WORKS の知らせのグループ (alc-notify-worker の `?group=`)。
 * `phone-unnamed` = 名前の無い着信 (既定)、`tenko-sheet` = 点呼簿の振り分けの 13 時の知らせ、`bug-report` = 不具合報告 (システム管理者の画面だけ)
 */
export type LineworksNoticeGroup = 'phone-unnamed' | 'tenko-sheet' | 'bug-report'

/** 既定 (名前の無い着信) は `?group=` を付けない (運行管理者席の鍵の口を今のまま通す) */
function lineworksNoticeQuery(group: LineworksNoticeGroup): string {
  return group === 'phone-unnamed' ? '' : `?group=${group}`
}

/** LINE WORKS の知らせの宛先の一覧 (alc-notify-worker の `GET /api/notify/lineworks-notice`)。`bot` = 使える LINE WORKS の bot が在るか */
export async function getLineworksNotice(scope: AlertMailScope, group: LineworksNoticeGroup = 'phone-unnamed'): Promise<{ bot: boolean, recipients: ApiLineworksNoticeRecipient[] }> {
  return request<{ bot: boolean, recipients: ApiLineworksNoticeRecipient[] }>(`/api/notify/lineworks-notice${lineworksNoticeQuery(group)}`, {}, scope)
}

/** LINE WORKS の知らせの宛先に足せる LINE WORKS のメンバー */
export async function getLineworksNoticeCandidates(scope: AlertMailScope, group: LineworksNoticeGroup = 'phone-unnamed'): Promise<{ users: ApiLineworksNoticeCandidate[] }> {
  return request<{ users: ApiLineworksNoticeCandidate[] }>(`/api/notify/lineworks-notice/candidates${lineworksNoticeQuery(group)}`, {}, scope)
}

/** LINE WORKS の知らせに 1 人を入れる / 外す (宛先に居ない人は作って入れる) */
export async function setLineworksNoticeMember(scope: AlertMailScope, body: { lineworks_user_id: string, name: string, member: boolean }, group: LineworksNoticeGroup = 'phone-unnamed'): Promise<void> {
  await request<void>(`/api/notify/lineworks-notice${lineworksNoticeQuery(group)}`, { method: 'PUT', body: JSON.stringify(body) }, scope)
}

/** 血圧の通知の設定を全社員分取る (管理者だけ) */
export async function getBpNotifySettings(): Promise<{ employees: ApiBpNotifyEmployee[] }> {
  return request<{ employees: ApiBpNotifyEmployee[] }>('/api/bp-notify/settings', {}, 'admin')
}

/** 1 人分の血圧の通知の設定を更新する (管理者だけ)。LINE WORKS のユーザーが他の社員に結び付いていれば 409 */
export async function updateBpNotifySetting(employeeId: string, body: ApiBpNotifyUpdate): Promise<ApiBpNotifyEmployee> {
  return request<ApiBpNotifyEmployee>(`/api/bp-notify/settings/${encodeURIComponent(employeeId)}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  }, 'admin')
}

/** 結び付け先にできる LINE WORKS のユーザーの一覧 (管理者だけ)。取れないときは 502/503 */
export async function getLineworksUsers(): Promise<{ users: ApiLineworksUser[] }> {
  return request<{ users: ApiLineworksUser[] }>('/api/bp-notify/lineworks-users', {}, 'admin')
}

/** 携帯の番号 (の一部、4 桁以上) から LINE WORKS のユーザーを探す。番号は返らない */
export async function searchLineworksUsersByPhone(phone: string): Promise<{ user_ids: string[] }> {
  return request<{ user_ids: string[] }>('/api/bp-notify/lineworks-users', { method: 'POST', body: JSON.stringify({ phone }) }, 'admin')
}

/** ログイン中の LINE WORKS のユーザーに結び付いた社員 (血圧の通知の設定で結び付けた人)。無ければ null */
export interface ApiLinkedEmployee {
  id: string
  name: string
  role: string[]
}

/**
 * ログイン中のユーザーに結び付いた社員を引く (運行管理者の入口の LINE WORKS ログイン)。
 * 権限は問わない口 (ログインしていれば引ける)。Google のログインなど結び付けの無い人は null
 */
export async function getMyLinkedEmployee(): Promise<{ employee: ApiLinkedEmployee | null }> {
  return request<{ employee: ApiLinkedEmployee | null }>('/api/bp-notify/me', {}, 'admin')
}

/** 社員の氏名と LINE WORKS のユーザーの名前で結び付ける (管理者だけ)。`dryRun` なら候補を見るだけ */
export async function linkBpNotifyByName(dryRun: boolean): Promise<ApiBpNotifyLinkResult> {
  return request<ApiBpNotifyLinkResult>('/api/bp-notify/link-by-name', {
    method: 'POST',
    body: JSON.stringify({ dry_run: dryRun }),
  }, 'admin')
}

/** 事業者の点呼の届出・認定申請に差し込む値 (管理者だけ)。保存が無ければ既定値 */
export async function getTenkoFilingSettings(companyId: string): Promise<FilingSettings> {
  return request<FilingSettings>(`/api/tenko/filing-settings?company_id=${encodeURIComponent(companyId)}`, {}, 'admin')
}

/** 事業者の点呼の届出・認定申請に差し込む値を保存する (管理者だけ。全部の欄を置き換える)。欄が外れていれば 400 */
export async function putTenkoFilingSettings(companyId: string, body: FilingSettings): Promise<FilingSettings> {
  return request<FilingSettings>(`/api/tenko/filing-settings?company_id=${encodeURIComponent(companyId)}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  }, 'admin')
}

/** 届出の申請 1 件 (`/api/tenko/filings`)。営業所の名称・所在地は作成時のマスタの写し */
export interface TenkoFiling {
  id: string
  company_id: string
  kind: FilingKind
  apply_date: string
  start_date: string | null
  offices: { office_id: string, role: number, name: string, address: string | null }[]
  /** e-Gov の到達番号。無ければ下書き */
  arrive_id: string | null
  created_by: string | null
  created_by_name: string | null
  created_at: string
  updated_at: string
}

/** 申請を作る本文。営業所は点呼の営業所の表の id と実施・被実施の別 */
export interface TenkoFilingInput {
  company_id: string
  kind: FilingKind
  apply_date: string
  start_date?: string | null
  offices: { office_id: string, role: number }[]
  created_by_name?: string
}

/** 事業者の届出の申請の一覧 (管理者だけ。新しい順) */
export async function listTenkoFilings(companyId: string): Promise<TenkoFiling[]> {
  return request<TenkoFiling[]>(`/api/tenko/filings?company_id=${encodeURIComponent(companyId)}`, {}, 'admin')
}

/** 届出の申請を作る (管理者だけ。営業所はマスタから名称・所在地を写す) */
export async function createTenkoFiling(body: TenkoFilingInput): Promise<TenkoFiling> {
  return request<TenkoFiling>('/api/tenko/filings', {
    method: 'POST',
    body: JSON.stringify(body),
  }, 'admin')
}

/** 申請に e-Gov の到達番号を付ける (管理者だけ。別の申請に付いていれば 409) */
export async function setTenkoFilingArriveId(id: string, arriveId: string): Promise<TenkoFiling> {
  return request<TenkoFiling>(`/api/tenko/filings/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ arrive_id: arriveId }),
  }, 'admin')
}

/** 下書きの申請を消す (管理者だけ。到達番号付きは 409) */
export async function deleteTenkoFiling(id: string): Promise<void> {
  await request<void>(`/api/tenko/filings/${encodeURIComponent(id)}`, { method: 'DELETE' }, 'admin')
}

/** 点呼の事業者の一覧 (管理者だけ。名称順。営業所の振り分け付き) */
export async function listTenkoCompanies(): Promise<TenkoCompany[]> {
  return request<TenkoCompany[]>('/api/tenko/companies', {}, 'admin')
}

/** 事業者を足す (管理者だけ) */
export async function createTenkoCompany(body: TenkoCompanyInput): Promise<TenkoCompany> {
  return request<TenkoCompany>('/api/tenko/companies', { method: 'POST', body: JSON.stringify(body) }, 'admin')
}

/** 事業者を置き換える (管理者だけ。営業所の振り分けも全部置き換える。既定にすると、ほかの事業者の既定は外れる) */
export async function updateTenkoCompany(id: string, body: TenkoCompanyInput): Promise<TenkoCompany> {
  return request<TenkoCompany>(`/api/tenko/companies/${id}`, { method: 'PUT', body: JSON.stringify(body) }, 'admin')
}

/** 事業者を消す (管理者だけ。書き込む値と控えの振り分けも消え、営業所は振り分け前に戻る) */
export async function deleteTenkoCompany(id: string): Promise<void> {
  await request<void>(`/api/tenko/companies/${id}`, { method: 'DELETE' }, 'admin')
}

/** 受委託 (事業者間遠隔点呼) の一覧 (管理者だけ) */
export async function listTenkoConsignments(): Promise<TenkoConsignment[]> {
  return request<TenkoConsignment[]>('/api/tenko/consignments', {}, 'admin')
}

/** 受委託を足す (管理者だけ) */
export async function createTenkoConsignment(body: TenkoConsignmentInput): Promise<TenkoConsignment> {
  return request<TenkoConsignment>('/api/tenko/consignments', { method: 'POST', body: JSON.stringify(body) }, 'admin')
}

/** 受委託を置き換える (管理者だけ) */
export async function updateTenkoConsignment(id: string, body: TenkoConsignmentInput): Promise<TenkoConsignment> {
  return request<TenkoConsignment>(`/api/tenko/consignments/${id}`, { method: 'PUT', body: JSON.stringify(body) }, 'admin')
}

/** 受委託を消す (管理者だけ) */
export async function deleteTenkoConsignment(id: string): Promise<void> {
  await request<void>(`/api/tenko/consignments/${id}`, { method: 'DELETE' }, 'admin')
}

/** 点呼の届出の申請済みの控え (e-Gov の zip を到達番号で R2 に置いたもの) */
export interface FilingArchive {
  /** 到達番号 */
  id: string
  name: string
  size: number
  saved_at: string
  saved_by: string | null
  meta: Record<string, unknown> | null
  /** この控えを付けた事業者 (どれにも付けていなければ空) */
  company_ids: string[]
}

/** 点呼の届出の申請済みの控えの一覧 (管理者だけ。保存の新しい順) */
export async function listFilingArchives(): Promise<FilingArchive[]> {
  return request<FilingArchive[]>('/api/tenko/filing-archives', {}, 'admin')
}

/**
 * 申請済みの控えの zip を到達番号で保存する (管理者だけ。同じ到達番号は上書き)。
 * 名前と要約はクエリで送る (auth-worker の代理はヘッダーを作り直すため)
 */
export async function saveFilingArchive(
  arriveId: string,
  bytes: Uint8Array,
  name: string,
  meta: Record<string, unknown>,
): Promise<FilingArchive> {
  const qs = `?name=${encodeURIComponent(name)}&meta=${encodeURIComponent(JSON.stringify(meta))}`
  const res = await proxyRawFetch(`/api/tenko/filing-archives/${encodeURIComponent(arriveId)}${qs}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/zip' },
    body: bytes as BodyInit,
  }, undefined, 'admin')
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`控えの保存に失敗しました (${res.status}): ${body || res.statusText}`)
  }
  return await res.json() as FilingArchive
}

/** 申請済みの控えの zip をブラウザに保存する (管理者だけ) */
export async function downloadFilingArchive(arriveId: string, filename: string): Promise<void> {
  await saveBlobResponse(
    await proxyRawFetch(`/api/tenko/filing-archives/${encodeURIComponent(arriveId)}`, {}, undefined, 'admin'),
    filename,
    '控えのダウンロード',
  )
}

/** 申請済みの控えを付ける事業者を置き換える (管理者だけ。控えの zip が未保存でも振り分けだけ持てる) */
export async function setFilingArchiveCompanies(arriveId: string, companyIds: string[]): Promise<{ id: string, company_ids: string[] }> {
  return request<{ id: string, company_ids: string[] }>(`/api/tenko/filing-archives/${encodeURIComponent(arriveId)}/companies`, {
    method: 'PUT',
    body: JSON.stringify({ company_ids: companyIds }),
  }, 'admin')
}

/** 申請済みの控えの zip の中身 (管理者だけ)。その到達番号の控えが未保存なら null */
export async function fetchFilingArchive(arriveId: string): Promise<Uint8Array | null> {
  const res = await proxyRawFetch(`/api/tenko/filing-archives/${encodeURIComponent(arriveId)}`, {}, undefined, 'admin')
  if (res.status === 404) return null
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`控えを取得できませんでした (${res.status}): ${body || res.statusText}`)
  }
  return new Uint8Array(await res.arrayBuffer())
}

/** 到達番号ごとの e-Gov での状況 (server/api/egov/apply の応答。server/utils/egov-session.ts の EgovApplySummary) */
export interface EgovApplyStatus {
  status: string
  arrive_date: string
  proc_name: string
  submission_destination: string
  corporation_name: string
  applicant_name: string
  applied_account: string
  pay_status: string
  notice_count: number
  doc_count: number
  notices: { title: string, type: string, issue_date: string, issuer: string, correct_expired_date: string }[]
  documents: { title: string, issue_date: string, expired_date: string, downloaded_date: string }[]
}

/**
 * 到達番号の e-Gov での状況 (管理者だけ)。e-Gov のトークンは HttpOnly の cookie にあり、この JS には無い。
 * e-Gov へのログインが要るときは null
 */
export async function getEgovApplyStatus(arriveId: string): Promise<EgovApplyStatus | null> {
  const jwt = getAccessToken?.()
  if (!jwt) throw new Error('ログインが必要です')
  try {
    return await bearerRequest<EgovApplyStatus>(`/api/egov/apply/${encodeURIComponent(arriveId)}`, jwt, { method: 'GET' })
  }
  catch (e) {
    if ((e as Error).message.includes('egov_login_required')) return null
    throw e
  }
}

/** e-Gov からログアウトする (このブラウザの e-Gov の cookie を消す) */
export async function logoutEgov(): Promise<void> {
  await fetchWithTimeout('/api/egov/logout', { method: 'POST' })
}

/** 点呼の営業所と、車両の選択肢 (管理者だけ) */
export async function getTenkoOffices(scope: RequestTokenScope = 'admin'): Promise<TenkoOfficesResponse> {
  return request<TenkoOfficesResponse>('/api/tenko/offices', {}, scope)
}

// --- 日報・ETC利用明細書の印刷 (通常点呼の画面の表。Refs ippoan/alc-app#1191) ---

/**
 * 直近 `minutes` 分に読み取った運行の PDF の一覧 (read_at の新しい順)。キオスクはキオスクの鍵で読む。
 * 管理画面のテスト印刷は `scope: 'admin'` (管理者の JWT)
 */
export async function listRecentPrintDocs(minutes = 60, scope: RequestTokenScope = 'default'): Promise<PrintDoc[]> {
  const res = await request<{ docs: PrintDoc[] }>(`/api/dtako/print-docs/recent?minutes=${minutes}`, {}, scope)
  return res.docs
}

/** この端末 (キオスクの鍵) が所属する点呼の営業所の車両の登録番号。端末が営業所に無ければ空 */
export async function getDeviceVehicles(): Promise<string[]> {
  const res = await request<{ registration_numbers: string[] }>('/api/tenko/device-vehicles')
  return res.registration_numbers
}

/** 運行一覧の 1 ページの件数 (サーバーの上限) */
const OPERATIONS_PER_PAGE = 200

/**
 * 読取日 (帰着してカードを読んだ日、`YYYY-MM-DD`) が `readFrom`〜`readTo` の運行を全部読む (点呼簿の行の振り分け用。Refs ippoan/alc-app#1214)。
 * 1 ページ 200 件ずつ、`total` に達するか空のページが返るまで読み足す。鍵は電話の一覧と同じ席の鍵
 */
export async function listOperations(readFrom: string, readTo: string): Promise<DtakoOperation[]> {
  const all: DtakoOperation[] = []
  for (let page = 1; ; page++) {
    const q = new URLSearchParams({ date_from: readFrom, date_to: readTo, page: String(page), per_page: String(OPERATIONS_PER_PAGE) })
    const res = await request<{ operations: DtakoOperation[], total: number }>(`/api/operations?${q}`, {}, 'manager-device')
    all.push(...res.operations)
    if (!res.operations.length || all.length >= res.total) return all
  }
}

/**
 * 1 台の、日本時間の `date` (YYYY-MM-DD) 1 日分の動態 (位置のログ。約 10 分ごと)。点呼簿の車番の下に出す (Refs ippoan/alc-app#1214)。
 * 鍵は運行の一覧と同じ席の鍵
 */
export async function listVehicleLogs(vehicleCd: string, date: string): Promise<DtakoVehicleLog[]> {
  const q = new URLSearchParams({ start_date_time: `${date}T00:00:00+09:00`, end_date_time: `${date}T23:59:59+09:00`, vehicle_cd: vehicleCd })
  return request<DtakoVehicleLog[]>(`/api/dtako-logs/by-date-range?${q}`, {}, 'manager-device')
}

/**
 * 日本時間の `date` の動態のうち、`since` (前の応答の `until`) より後にサーバーへ入った行だけ (車は `vehicleCds`)。0 なら 1 日分の全部。
 * `until` は、その日の行がサーバーの表に無ければ null。手元の分への継ぎ足しに使う (`~/utils/vehicle-log-cache`。Refs ippoan/alc-app#1214)
 */
export async function listAddedVehicleLogs(date: string, since: number, vehicleCds: readonly string[]): Promise<{ until: number | null, rows: DtakoVehicleLog[] }> {
  const q = new URLSearchParams({ date, since: String(since), vehicle_cds: vehicleCds.join(',') })
  return request(`/api/dtako-logs/added?${q}`, {}, 'manager-device')
}

/** 全車の現在地 (車番から車の CD を引くのに使う)。鍵は運行の一覧と同じ席の鍵 */
export async function listCurrentVehicles(): Promise<DtakoCurrentVehicle[]> {
  return request<DtakoCurrentVehicle[]>('/api/dtako-logs/current', {}, 'manager-device')
}

/** 運行 1 件の日報 / ETC利用明細書の PDF (バイト列)。管理画面のテスト印刷は `scope: 'admin'` */
export async function fetchPrintDocPdf(unkoNo: string, kind: PrintDocKind, scope: RequestTokenScope = 'default'): Promise<Uint8Array> {
  const res = await proxyRawFetch(`/api/dtako/print-docs/${encodeURIComponent(unkoNo)}/${kind}`, {}, undefined, scope)
  if (!res.ok) {
    // 失敗の理由 (本文の `error`、JSON でなければ本文の頭) を添える (テスト印刷でどこが悪いかを見るため)
    const body = (await res.text().catch(() => '')).trim()
    let detail = body.slice(0, 200)
    try {
      const error = (JSON.parse(body) as { error?: unknown } | null)?.error
      if (typeof error === 'string' && error) detail = error
    }
    catch { /* JSON でなければ本文の頭のまま */ }
    throw Object.assign(new Error(`API エラー (${res.status})${detail ? `: ${detail}` : ''}`), { status: res.status })
  }
  return new Uint8Array(await res.arrayBuffer())
}

/**
 * この端末のプリンターの宛先 (未設定は null)。auth-worker (`/device-data-proxy/api/device/printer`) が
 * **送ってきた鍵の端末の記録**から返すので、管理者ログインがあっても**キオスクの鍵だけ**で送る
 */
export async function getDevicePrinter(): Promise<{ printer: string | null, sides: PrinterSides, fit: boolean, auto: boolean, protocol: PrinterProtocol }> {
  const jwt = await getKioskDeviceJwt?.()
  if (!jwt) throw new Error('端末の登録が必要です')
  // cookie を送らない: 管理者ログインの cookie が残った PC でも、proxy が鍵の経路 (`/device-data-proxy`) へ振るように
  // (cookie があると `/alc-proxy` へ行き、この口は無い)
  const res = await proxyRequest<{ printer?: string | null, sides?: unknown, fit?: unknown, auto?: unknown, protocol?: unknown }>('/api/device/printer', jwt, { method: 'GET', credentials: 'omit' })
  // 用紙に合わせて縮小: 未設定 (欄が無い) は縮小する
  // 自動印刷: 未設定 (欄が無い) は刷らない
  // 送り方: 未設定 (欄が無い・古い auth-worker) は IPP
  return { printer: res.printer ?? null, sides: toPrinterSides(res.sides), fit: res.fit !== false, auto: res.auto === true, protocol: toPrinterProtocol(res.protocol) }
}

/** 機種ごとにテナント内で共有するプリンターの設定 (送り方・片面両面・縮小) */
export interface PrinterModelSetting {
  protocol: PrinterProtocol
  sides: PrinterSides
  fit: boolean
}

/**
 * 機種 `model` の共有設定を読む (管理者だけ。Refs ippoan/alc-app#1191)。まだ無ければ null。
 * 値は端末の設定と同じ正規化 (知らない値は IPP・片面、縮小は false でなければ縮小する) で揃える
 */
export async function getPrinterModelSetting(model: string): Promise<PrinterModelSetting | null> {
  const jwt = getAccessToken?.()
  if (!jwt) throw new Error('ログインが必要です')
  const res = await bearerRequest<{ setting?: { protocol?: unknown, sides?: unknown, fit?: unknown } | null }>(
    `/api/printer-models?${new URLSearchParams({ model })}`, jwt, { method: 'GET' },
  )
  const s = res.setting
  return s ? { protocol: toPrinterProtocol(s.protocol), sides: toPrinterSides(s.sides), fit: s.fit !== false } : null
}

/** 機種 `model` の共有設定を書き換える (管理者だけ。テスト印刷が通った端末の保存済みの値を渡す) */
export async function savePrinterModelSetting(model: string, setting: PrinterModelSetting): Promise<void> {
  const jwt = getAccessToken?.()
  if (!jwt) throw new Error('ログインが必要です')
  await bearerRequest<unknown>('/api/printer-models', jwt, {
    method: 'POST',
    body: JSON.stringify({ model, ...setting }),
  })
}

/** 管理画面「プリンター」の 1 行 (用途 kiosk の失効していない鍵) */
export interface DevicePrinter {
  device_id: string
  label: string | null
  printer: string | null
  /** 片面・両面 (未設定は片面) */
  sides: PrinterSides
  /** 用紙に合わせて縮小する (未設定は true) */
  fit: boolean
  /** 通常点呼の画面で新しい運行を自動で印刷する (未設定は false) */
  auto: boolean
  /** プリンターへの送り方 (未設定は IPP) */
  protocol: PrinterProtocol
}

/** 端末ごとのプリンターの宛先の一覧 (管理者だけ。`server/api/device-printers.get.ts` が auth-worker の鍵の一覧を中継する) */
export async function listDevicePrinters(): Promise<DevicePrinter[]> {
  const jwt = getAccessToken?.()
  if (!jwt) throw new Error('ログインが必要です')
  const res = await bearerRequest<{ devices: DevicePrinter[] }>('/api/device-printers', jwt, { method: 'GET' })
  return res.devices
}

/**
 * 端末のプリンターの宛先 (`null` で外す)・片面・両面・用紙に合わせて縮小するか・自動印刷・送り方 (IPP / LPR) を保存する。
 * 宛先が規則に合わなければ 400 `invalid_printer`、片面・両面が 3 値でなければ 400 `invalid_sides`
 */
export async function saveDevicePrinter(deviceId: string, printer: string | null, sides: PrinterSides, fit: boolean, auto: boolean, protocol: PrinterProtocol): Promise<void> {
  const jwt = getAccessToken?.()
  if (!jwt) throw new Error('ログインが必要です')
  await bearerRequest<unknown>('/api/device-printers', jwt, {
    method: 'POST',
    body: JSON.stringify({ device_id: deviceId, printer, sides, fit, auto, protocol }),
  })
}

/**
 * 同じ一覧を運行管理者席の鍵で読む (管理者ログインがあればその JWT)。点呼受付の画面の「遠隔点呼の試験」が
 * 相手の営業所を選び、その営業所の端末の拠点カメラを出すのに使う。書き込みの口は席の鍵に開いていない
 */
export async function getTenkoOfficesForSeat(): Promise<TenkoOfficesResponse> {
  return request<TenkoOfficesResponse>('/api/tenko/offices', {}, 'manager-device')
}

/**
 * IT点呼の受け画面で「この席の運行管理者」を登録したことを交代の記録に残す (運行管理者席の鍵だけ)。
 * 席はサーバが鍵から決める。直前と同じ人ならサーバは書かない (`changed: false`)
 */
export async function recordSeatManagerChange(
  employeeId: string,
  method: SeatManagerMethod,
): Promise<{ changed: boolean, id?: string }> {
  return request<{ changed: boolean, id?: string }>('/api/tenko/seat-manager-changes', {
    method: 'POST',
    body: JSON.stringify({ employee_id: employeeId, method }),
  }, 'manager-device')
}

// --- 携帯への電話の着信履歴 (点呼受付の席の鍵か管理者) ---

const PHONE_CALLS_PATH = '/api/tenko/phone-calls'

/**
 * 着信履歴 (新しい順) と、携帯の名前、デジタコの一番新しい記録の時刻 (記録が無ければ null。古いサーバーの応答には無い)。
 * `range` は鳴り始めの時刻 (ISO) の `from` 以上・`to` 未満。`limit` は 1000 まで
 */
export async function listPhoneCalls(limit: number, range?: { from: string, to: string }): Promise<{ calls: PhoneCall[], phones: PhoneCallPhone[], dtako_updated_at?: string | null }> {
  return request(`${PHONE_CALLS_PATH}?${new URLSearchParams({ limit: String(limit), ...range })}`, {}, 'manager-device')
}

/**
 * 着信を自動で残す 2 口の鍵。ふだんは席の鍵 (管理者ログインがあればその JWT) で、**席の鍵が取れず、キオスクの鍵が
 * 取れる PC だけ**キオスクの鍵で送る (携帯の橋渡しをキオスクにつないだとき)。サーバーがキオスクの鍵に開けているのは
 * この 2 口だけなので、ほかの着信履歴の口には使わない。開発用の席の印がある PC は席の鍵のまま (本番の行にしない)
 */
async function phoneRecordScope(): Promise<RequestTokenScope> {
  if (getAccessToken?.() || isDevDevice('manager-device') || !getManagerDeviceJwt) return 'manager-device'
  if (await getManagerDeviceJwt()) return 'manager-device'
  return await getKioskDeviceJwt?.() ? 'default' : 'manager-device'
}

/** 自動の 1 件を残す (同じ id で、分かったことが増えるたびに送る) */
export async function putPhoneCall(id: string, call: PhoneCallInput): Promise<void> {
  await request(`${PHONE_CALLS_PATH}/${id}`, { method: 'PUT', body: JSON.stringify(call) }, await phoneRecordScope())
}

/** 携帯の中の着信履歴を送り、記録の無い着信だけをサーバーに足させる */
export async function sendPhoneHistory(phoneMac: string, calls: readonly PhoneHistoryItem[]): Promise<{ added: number }> {
  return request(`${PHONE_CALLS_PATH}/history`, { method: 'POST', body: JSON.stringify({ phone_mac: phoneMac, calls }) }, await phoneRecordScope())
}

/** 着信の番号から、社員の名前を今すぐ引き直す (`linked` = 付いた・変わった件数) */
export async function relinkPhoneCalls(): Promise<{ linked: number }> {
  return request(`${PHONE_CALLS_PATH}/history`, { method: 'POST', body: JSON.stringify({ relink: true }) }, 'manager-device')
}

/** 手入力の 1 件を足す (`id` なし) か、1 件を書き直す */
export async function savePhoneCall(call: PhoneCallInput, id?: string): Promise<void> {
  await request(id ? `${PHONE_CALLS_PATH}/${id}` : PHONE_CALLS_PATH, { method: id ? 'PATCH' : 'POST', body: JSON.stringify(call) }, 'manager-device')
}

/** 携帯に名前を付ける (空なら消す) */
export async function setPhoneName(phoneMac: string, name: string): Promise<void> {
  await request(`/api/tenko/phone-call-phones/${phoneMac}`, { method: 'PUT', body: JSON.stringify({ name }) }, 'manager-device')
}

/** 着信した社員の車両の、電話の前後 1 時間の位置 (時刻の順)。社員が決まっていなければ空 */
export async function listPhoneCallPositions(id: string): Promise<{ points: PhoneCallPoint[] }> {
  return request(`${PHONE_CALLS_PATH}/${id}/positions`, {}, 'manager-device')
}

/** 着信の番号の持ち主 (LINE WORKS の人) の名前と、もう社員と結び付いているか。1 人に決まらなければ 404 */
export async function getPhoneCallOwner(id: string): Promise<{ name: string | null, linked: boolean }> {
  return request(`${PHONE_CALLS_PATH}/${id}/lineworks-owner`, {}, 'manager-device')
}

/** 着信の番号の持ち主と社員を結び付ける (持ち主はサーバーが引き直す。血圧の結果の宛先にもなる) */
export async function linkPhoneCallOwner(id: string, employeeId: string): Promise<void> {
  await request(`${PHONE_CALLS_PATH}/${id}/link`, { method: 'POST', body: JSON.stringify({ employee_id: employeeId }) }, 'manager-device')
}

/** 人が打った電話番号を揃える (全角の数字・空白・かっこ入りでも受ける)。番号でない文字が在れば投げる */
export function cleanPhoneNumber(raw: string): string {
  const number = raw.normalize('NFKC').replace(/[‐－ー−–—]/g, '-').replace(/[\s()]/g, '')
  if (number && !/^[0-9+*#-]{1,32}$/.test(number)) throw new Error('電話番号は数字とハイフンで入れてください')
  return number
}

/** 電話帳 (名前の順) */
export async function listPhoneBook(): Promise<{ entries: PhoneBookEntry[] }> {
  return request(`${PHONE_CALLS_PATH}/phone-book`, {}, 'manager-device')
}

/** 電話帳に足す。同じ番号が在れば名前を書き換える */
export async function savePhoneBookEntry(number: string, name: string): Promise<void> {
  await request(`${PHONE_CALLS_PATH}/phone-book`, { method: 'POST', body: JSON.stringify({ number, name }) }, 'manager-device')
}

/** 電話帳から消す */
export async function deletePhoneBookEntry(id: string): Promise<void> {
  await request(`${PHONE_CALLS_PATH}/phone-book/${id}`, { method: 'DELETE' }, 'manager-device')
}

/** 在籍の社員の営業所と、着信履歴に出す略称 (コードの順) */
export async function listOfficeShortNames(): Promise<{ offices: OfficeShortName[] }> {
  return request('/api/tenko/office-short-names', {}, 'manager-device')
}

/** 営業所の略称を付ける (20 文字まで。空なら消す) */
export async function saveOfficeShortName({ source, code }: Pick<OfficeShortName, 'source' | 'code'>, shortName: string): Promise<void> {
  await request('/api/tenko/office-short-names', { method: 'PUT', body: JSON.stringify({ source, code, short_name: shortName }) }, 'manager-device')
}

/** 在籍の運行管理者と、点呼簿の点呼者の欄に入れる略称 (社員コードの順) */
export async function listManagerShortNames(): Promise<{ managers: ManagerShortName[] }> {
  return request('/api/tenko/manager-short-names', {}, 'manager-device')
}

/** 運行管理者の略称を付ける (20 文字まで。空なら消す) */
export async function saveManagerShortName(employeeId: string, shortName: string): Promise<void> {
  await request('/api/tenko/manager-short-names', { method: 'PUT', body: JSON.stringify({ employee_id: employeeId, short_name: shortName }) }, 'manager-device')
}

/** 勤務割のシフトとグループ (論理削除を除く全営業所ぶん) と、選べる点呼の営業所 (名称順) */
export async function listManagerShifts(): Promise<{ offices: ManagerRosterOffice[], groups: ManagerShiftGroup[], shifts: ManagerShift[] }> {
  return request('/api/tenko/manager-shifts', {}, 'manager-device')
}

/** シフトを足す (`id` があれば直す) */
export async function saveManagerShift(input: ManagerShiftInput, id?: string): Promise<ManagerShift> {
  return id
    ? request(`/api/tenko/manager-shifts/${id}`, { method: 'PUT', body: JSON.stringify(input) }, 'manager-device')
    : request('/api/tenko/manager-shifts', { method: 'POST', body: JSON.stringify(input) }, 'manager-device')
}

/** シフトを消す (過去の勤務割には削除済みとして残る) */
export async function deleteManagerShift(id: string): Promise<void> {
  await request(`/api/tenko/manager-shifts/${id}`, { method: 'DELETE' }, 'manager-device')
}

/** シフトのグループを足す (`id` があれば名前と並び順を直す) */
export async function saveManagerShiftGroup({ office_id, name, sort_order }: ManagerShiftGroupInput, id?: string): Promise<ManagerShiftGroup> {
  return id
    ? request(`/api/tenko/manager-shift-groups/${id}`, { method: 'PUT', body: JSON.stringify({ name, sort_order }) }, 'manager-device')
    : request('/api/tenko/manager-shift-groups', { method: 'POST', body: JSON.stringify({ office_id, name, sort_order }) }, 'manager-device')
}

/** シフトのグループを消す (グループのシフトも消える。過去の勤務割には削除済みとして残る) */
export async function deleteManagerShiftGroup(id: string): Promise<void> {
  await request(`/api/tenko/manager-shift-groups/${id}`, { method: 'DELETE' }, 'manager-device')
}

/** 営業所の、`from`〜`to` (日本時間 `YYYY-MM-DD`、両端を含み 62 日まで) の勤務割 */
export async function getManagerRoster(officeId: string, from: string, to: string): Promise<ManagerRoster> {
  const q = new URLSearchParams({ office_id: officeId, from, to })
  return request(`/api/tenko/manager-roster?${q}`, {}, 'manager-device')
}

/**
 * 日 (1〜62) × シフト (1〜20) の運行管理者を上書きする (`employee_id` が null なら消す)。
 * - `group_id` を送ると (`entries` は 0 件でも可) 日のグループをそれにし、ほかのグループのシフトの勤務割を消す。
 *   null なら未定に戻す (日のグループとグループ付きシフトの勤務割を消す)
 * - `group_id` を省くと日のグループは変えない。シフトのグループが日のグループと違えば 400 `invalid_day_group`
 *   (グループなしのシフトは未定の日だけ)
 */
export async function saveManagerRoster(body: { office_id: string, group_id?: string | null, dates: string[], entries: { shift_id: string, employee_id: string | null }[] }): Promise<void> {
  await request('/api/tenko/manager-roster', { method: 'PUT', body: JSON.stringify(body) }, 'manager-device')
}

/**
 * 期間 (`from` 以上・`to` 未満、8 日まで) の、印の付いた測定の全部と、`rows` (500 件まで) と同じ順の車両。
 * アルコールの値は送らない (サーバーも受けない)
 */
export async function lookupMeasurementMarks(body: {
  from: string
  to: string
  rows: { employee_code: string | null, measured_at: string }[]
}): Promise<{ marks: MeasurementMark[], vehicles: (MeasurementVehicle | null)[] }> {
  return request('/api/tenko/measurement-marks/lookup', { method: 'POST', body: JSON.stringify(body) }, 'manager-device')
}

/** 測定 1 件の印を置き換える (空なら消す)。載せる日付と手で選んだ車番は送らなければ今のまま、`""` で外す。`tenko_auto` なら、人が付けた印は変えない */
export async function saveMeasurementMark(
  mark: Pick<MeasurementMark, 'source' | 'ref' | 'employee_code' | 'measured_at' | 'tenko_kinds'> & { sheet_date?: string, sheet_vehicle?: string, tenko_auto?: boolean },
): Promise<void> {
  await request('/api/tenko/measurement-marks', { method: 'PUT', body: JSON.stringify(mark) }, 'manager-device')
}

/** 点呼簿 (Excel) の振り分けの実行の記録 (点呼簿の日付の `from`〜`to`、両端を含む) */
export async function listTenkoSheetRuns(from: string, to: string): Promise<TenkoSheetRun[]> {
  return (await request<{ runs: TenkoSheetRun[] }>(`/api/tenko/sheet-runs?${new URLSearchParams({ from, to })}`, {}, 'manager-device')).runs
}

/** 点呼簿の 1 日を振り分けたことを、今の時刻で残す */
export async function saveTenkoSheetRun(run: Omit<TenkoSheetRun, 'ran_at'>): Promise<void> {
  await request('/api/tenko/sheet-runs', { method: 'PUT', body: JSON.stringify(run) }, 'manager-device')
}

/** 遠隔点呼の乗務員ごとの指示事項のうち、これから出る分 (登録の順。Refs ippoan/alc-app#1317) */
export async function listEmployeeInstructions(): Promise<EmployeeInstruction[]> {
  return (await request<{ instructions: EmployeeInstruction[] }>('/api/tenko/employee-instructions', {}, 'manager-device')).instructions
}

/** 乗務員ごとの指示事項を登録する。`id` を渡すとその登録を置き換える (id は新しくなるので、呼んだ後は一覧を引き直す) */
export async function saveEmployeeInstruction(body: EmployeeInstructionInput, id?: string): Promise<void> {
  await request(`/api/tenko/employee-instructions${id ? `/${id}` : ''}`, { method: id ? 'PUT' : 'POST', body: JSON.stringify(body) }, 'manager-device')
}

export async function deleteEmployeeInstruction(id: string): Promise<void> {
  await request(`/api/tenko/employee-instructions/${id}`, { method: 'DELETE' }, 'manager-device')
}

/** 遠隔点呼の指示事項の登録の履歴 (共通・乗務員ごと。動きの新しい順に 200 件まで) */
export async function listInstructionHistory(): Promise<InstructionHistoryRow[]> {
  return (await request<{ history: InstructionHistoryRow[] }>('/api/tenko/instruction-history', {}, 'manager-device')).history
}

/** IT点呼の席の運行管理者の交代の記録 (管理者だけ。新しい順) */
export async function listSeatManagerChanges(query: SeatManagerChangesQuery = {}): Promise<SeatManagerChangesResponse> {
  const params = new URLSearchParams()
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== '') params.set(k, String(v))
  }
  const qs = params.toString()
  return request<SeatManagerChangesResponse>(`/api/tenko/seat-manager-changes${qs ? `?${qs}` : ''}`, {}, 'admin')
}

/** 営業所を足す (管理者だけ)。所属の運行管理者・車両も一緒に決める */
export async function createTenkoOffice(body: TenkoOfficeInput): Promise<TenkoOffice> {
  return request<TenkoOffice>('/api/tenko/offices', {
    method: 'POST',
    body: JSON.stringify(body),
  }, 'admin')
}

/** 営業所を置き換える (管理者だけ。所属の運行管理者・車両も全部置き換える) */
export async function updateTenkoOffice(id: string, body: TenkoOfficeInput): Promise<TenkoOffice> {
  return request<TenkoOffice>(`/api/tenko/offices/${id}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  }, 'admin')
}

/** 営業所を消す (管理者だけ。所属の運行管理者・車両は外れる) */
export async function deleteTenkoOffice(id: string): Promise<void> {
  await request<void>(`/api/tenko/offices/${id}`, { method: 'DELETE' }, 'admin')
}

/**
 * 免許証タブ「theearth から乗務員マスタを同期」(Refs ippoan/alc-app-s3#125)。
 * rust-alc-api ではなく alc-app 自身の server route `/api/driver-master/run` を
 * same-origin で叩く (proxy 経由にしない)。route が admin browser JWT を introspect
 * して tenant_id を決め、dtako-scraper-relay に同期を依頼する — ここからは
 * tenant_id を送らない (送っても route は読まない)。
 */
export async function runDriverMasterSync(): Promise<DriverMasterSyncResult> {
  const jwt = getAccessToken?.()
  if (!jwt) throw new Error('ログインが必要です')
  return bearerRequest<DriverMasterSyncResult>('/api/driver-master/run', jwt, { method: 'POST' })
}

// --- CoreS3 / 指静脈端末のファームの更新 (Refs ippoan/alc-app#403, ippoan/alc-app-s3#352) ---
// 3 つとも alc-app 自身の server route (`/api/firmware/*`) を same-origin で叩く
// (`runDriverMasterSync` と同型。proxy 経由にしない)。tenant_id は route が token から
// 決めるので、ここからは送らない。

/** 機体の更新の状態。値は cf-alc-recorder の `OTA_PHASES` と同じ。 */
export type FirmwarePhase =
  | 'idle' | 'downloading' | 'writing' | 'rebooting' | 'confirming' | 'done' | 'failed' | 'skipped'

/**
 * キオスクが送る報告 (繋がっている機体の版・更新の状態)。
 * `kind` が `timecard` (指静脈端末、Refs ippoan/alc-app-s3#352) の `device_id` は route が端末の token から
 * 決め直す (送った値は使われない)。
 */
export interface FirmwareReport {
  device_id: string
  kind: 'cores3' | 'timecard'
  board?: string
  flavor?: string
  version?: string
  phase: FirmwarePhase
  pct?: number
  reason?: string
  target_version?: string
  /** 報告したキオスクの画面の版 (`kioskAppVersion()`。`timecard` だけ。Refs ippoan/alc-app#813) */
  app_version?: string
  /** 報告したブラウザの Chrome の major 版 (`chromeMajor()`。Chrome でなければ無し。Refs ippoan/alc-app#1062) */
  chrome_version?: number
}

/** 管理者の一覧の 1 行。報告に無かった値は key ごと無い。`label` は登録簿に無ければ null。 */
export interface FirmwareDevice {
  device_id: string
  label: string | null
  kind: string
  board?: string
  flavor?: string
  version?: string
  target_version?: string
  phase: FirmwarePhase
  pct?: number
  reason?: string
  reported_at_ms: number
  /** 最後に届いた更新の結果 (後の idle の報告でも消えない。Refs ippoan/alc-app#813) */
  last_outcome?: { phase: FirmwarePhase, reason?: string, target_version?: string, at_ms: number }
  /** 管理者がこの端末へ最後に更新の合図を出した時刻 (Refs ippoan/alc-app#813) */
  requested_at_ms?: number
  /** その端末 (Vein Station) を開いているキオスクの画面の版 (Refs ippoan/alc-app#813)。古い画面は送らない */
  app_version?: string
  /** その端末を開いているブラウザの Chrome の major 版 (Refs ippoan/alc-app#1062)。古い画面・Chrome 以外は無し */
  chrome_version?: number
}

/** 管理者の一覧 (報告の新しい順)。admin の token が要る。 */
export async function listFirmwareDevices(): Promise<{ devices: FirmwareDevice[] }> {
  const jwt = getAccessToken?.()
  if (!jwt) throw new Error('ログインが必要です')
  return bearerRequest<{ devices: FirmwareDevice[] }>('/api/firmware/devices', jwt, { method: 'GET' })
}

/** 端末の登録簿 (鍵) のラベル。画面で端末に名前を付ける用。管理者か、LINE WORKS でログインした運行管理者の token が要る。 */
export async function listDeviceLabels(): Promise<{ devices: { device_id: string, label: string | null, revoked?: boolean }[] }> {
  const jwt = getAccessToken?.()
  if (!jwt) throw new Error('ログインが必要です')
  return bearerRequest<{ devices: { device_id: string, label: string | null, revoked?: boolean }[] }>('/api/device-labels', jwt, { method: 'GET' })
}

/**
 * 端末 1 台の名前 (Refs ippoan/alc-app-s3#352。右下の版の表示用)。名前が無ければ `name: null`。
 * token は版の報告 (`reportFirmware`) と同じ順: キオスクの鍵 → 運行管理者席の鍵。どちらも無ければ利用者の token
 * (route は端末の token と管理者だけ通す)
 */
export async function getDeviceName(deviceId: string): Promise<{ device_id: string, name: string | null }> {
  const jwt = (await getKioskDeviceJwt?.()) ?? (await getManagerDeviceJwt?.()) ?? getAccessToken?.()
  if (!jwt) throw new Error('端末の登録が必要です')
  return bearerRequest<{ device_id: string, name: string | null }>(
    `/api/device-name?device_id=${encodeURIComponent(deviceId)}`, jwt, { method: 'GET' })
}

/**
 * 端末の名前を変える (Refs ippoan/alc-app-s3#352)。admin の token が要る。
 * `alarm-<指紋>` の端末は鍵のラベル、それ以外は登録簿のラベルが変わる (振り分けは server route)。
 * 409 (`duplicate_label` / `revoked`) は status 付きの Error で投げる (本文に `error` が入る)。
 */
export async function renameDevice(deviceId: string, label: string): Promise<{ ok: true, device_id: string, label: string }> {
  const jwt = getAccessToken?.()
  if (!jwt) throw new Error('ログインが必要です')
  return bearerRequest<{ ok: true, device_id: string, label: string }>('/api/device-labels/rename', jwt, {
    method: 'POST',
    body: JSON.stringify({ device_id: deviceId, label }),
  })
}

/**
 * 指定した 1 台を更新する合図を出す。admin の token が要る。
 * `sent` は合図を送ったキオスクの数 (0 でも成功 — 購読中のキオスクが居ないだけ)。
 */
export async function updateFirmware(deviceId: string): Promise<{ sent: number }> {
  const jwt = getAccessToken?.()
  if (!jwt) throw new Error('ログインが必要です')
  return bearerRequest<{ sent: number }>('/api/firmware/update', jwt, {
    method: 'POST',
    body: JSON.stringify({ device_id: deviceId }),
  })
}

/**
 * キオスクが、繋がっている機体の状態を報告する。
 *
 * **キオスクの端末の token だけで送る** (`selectSendToken` を通さない)。利用者が
 * ログインしていると利用者の token が選ばれることがあり、route はそれを 403 にする。
 */
export async function reportFirmware(
  report: FirmwareReport,
  scope: 'default' | 'manager-device' = 'default',
): Promise<void> {
  // 運行管理者席の Vein Base は席の鍵で送る (Refs ippoan/alc-app-s3#352。route は timecard だけ席を通す)
  const jwt = await (scope === 'manager-device' ? getManagerDeviceJwt : getKioskDeviceJwt)?.()
  if (!jwt) throw new Error('端末の登録が必要です')
  await bearerRequest<unknown>('/api/firmware/report', jwt, {
    method: 'POST',
    body: JSON.stringify(report),
  })
}

/** 指静脈の対応表の 1 行 (どの ID に誰を置いたか。生体データは持たない。Refs ippoan/alc-app#436) */
export interface VeinFleetEntry {
  module_id: number
  employee_id: string
  approved: boolean
  version?: string
  /** 記録を登録した端末の id (サーバーの `registered_device_id`)。分からなければ無し */
  registered_device_id?: string
  /** 置いている記録の世代の番号 (その人の通し番号)。世代を知らない古い画面の報告は無し (Refs ippoan/alc-app#745) */
  generation?: number
  /** その場で撮った記録 (指紋互換の部分つき。同期が書き換えない) を置いている。そうでなければ無し */
  native?: true
}

/** キオスク 1 台が報告した対応表 */
export interface VeinFleetDevice {
  device_id: string
  label: string | null
  entries: VeinFleetEntry[]
  /** モジュールが答えた登録人数・上限。読めなかったキオスクは送らない */
  module_users?: number
  module_max?: number
  /** 報告したキオスクの画面の版 (`v0.0.639` 等)。この項目より古い画面は送らない (= 版が無い。Refs ippoan/alc-app#813) */
  app_version?: string
  reported_at_ms: number
}

/** 管理者の一覧 (報告の新しい順)。admin の token が要る。 */
export async function listVeinFleet(): Promise<{ devices: VeinFleetDevice[] }> {
  const jwt = getAccessToken?.()
  if (!jwt) throw new Error('ログインが必要です')
  return bearerRequest<{ devices: VeinFleetDevice[] }>('/api/vein-fleet', jwt, { method: 'GET' })
}

/**
 * 購読中の全キオスクへ「対応表を送って」の合図を出す。admin の token が要る。
 * `sent` は合図を送ったキオスクの数 (0 でも成功 — 購読中のキオスクが居ないだけ)。
 */
export async function requestVeinFleet(): Promise<{ sent: number }> {
  const jwt = getAccessToken?.()
  if (!jwt) throw new Error('ログインが必要です')
  return bearerRequest<{ sent: number }>('/api/vein-fleet/request', jwt, { method: 'POST', body: '{}' })
}

/** 端末が返す覚えの確かめの結果 (`vein_study_check` の `result`。記録の中身・点数は無い。Refs ippoan/alc-app#813) */
export interface VeinStudyCheckDeviceResult {
  id: number
  employee_id?: string
  learned?: number
  entries?: VeinStudyCheckResult['entries']
  /** 覚えを消した (`vein_relearn_reset` で同じ枠に書き直した) */
  rewritten?: true
  /**
   * 合わない覚えを消した結果 (`vein_study_prune`)。`clean` = 消す件が無かった、`rewrote` = 書き直した (`bad` 件を消し `kept` 件を残した。
   * `wrote` が `relearn` なら覚えを全部消した)、`skip` = 覚えを読めなかった、`failed` = 書き直せなかった (`reason`)、`other` / `no_owner` は来ない想定
   */
  kind?: 'clean' | 'rewrote' | 'skip' | 'failed' | 'other' | 'no_owner'
  bad?: number
  kept?: number
  wrote?: 'study' | 'relearn' | 'none'
  /** `no_owner` / `study_unsupported` / `study_failed` / `device_busy` / `no_record` */
  error?: string
  /** `study_failed` のときの短い理由 (`TIMEOUT`・`READ_FAIL` 等) */
  reason?: string
}

/** 端末の返事 (`{done, ok, result}` か `{done, ok: false, error}`)。まだ返事が無ければ `pending: true` */
export interface VeinStudyCheckReply {
  pending?: true
  payload?: {
    done?: boolean
    ok?: boolean
    result?: VeinStudyCheckDeviceResult
    /** `not_accepted` は端末が自分宛ての命令を受けなかった (画面が古い・本番の端末に来た開発用の命令) */
    error?: string
    /** `not_accepted` のときの端末の画面の版 */
    app_version?: string
    /** 遠隔印刷 (`print_doc`) の宛先のプリンター (設定が読めない・未設定なら null) */
    target?: string | null
    /** 遠隔印刷の成功で拡張が送った形式 (古い拡張・古い端末の画面は無い) */
    format?: string
    /** 遠隔印刷の失敗の段 (`utils/print-docs.ts` の PrintStage) と生の理由 */
    stage?: string
    reason?: string
    /** 機種を調べる (`printer_info`) の成功で、プリンターが名乗った機種名 (名乗らなければ null) */
    model?: string | null
    /** 同じく、プリンターが受ける形式 (IPP の document-format-supported) */
    formats?: string[]
  } | null
}

/**
 * 1 台の端末へ「枠 `id` の覚えを確かめて」の命令を出す (Refs ippoan/alc-app#813)。admin の token が要る。
 * 返り値の `id` は命令の id ({@link getVeinStudyCheck} で返事を読む)
 */
export async function requestVeinStudyCheck(deviceId: string, id: number): Promise<{ id: string }> {
  const jwt = getAccessToken?.()
  if (!jwt) throw new Error('ログインが必要です')
  return bearerRequest<{ id: string }>('/api/vein-fleet/study-check', jwt, {
    method: 'POST',
    body: JSON.stringify({ device_id: deviceId, id }),
  })
}

/**
 * 1 台の端末へ「枠 `id` の覚えを消して」(持ち主の記録で同じ枠を書き直す) の命令を出す (Refs ippoan/alc-app#813)。
 * admin の token が要る。返事は覚えの確かめと同じ口 ({@link getVeinStudyCheck}) で読む
 */
export async function requestVeinRelearnReset(deviceId: string, id: number): Promise<{ id: string }> {
  const jwt = getAccessToken?.()
  if (!jwt) throw new Error('ログインが必要です')
  return bearerRequest<{ id: string }>('/api/vein-fleet/relearn-reset', jwt, {
    method: 'POST',
    body: JSON.stringify({ device_id: deviceId, id }),
  })
}

/**
 * 1 台の端末へ「枠 `id` の覚えのうち持ち主の指でない件を消して」の命令を出す (Refs ippoan/alc-app#813)。
 * admin の token が要る。返事は覚えの確かめと同じ口 ({@link getVeinStudyCheck}) で読む
 */
export async function requestVeinStudyPrune(deviceId: string, id: number): Promise<{ id: string }> {
  const jwt = getAccessToken?.()
  if (!jwt) throw new Error('ログインが必要です')
  return bearerRequest<{ id: string }>('/api/vein-fleet/study-prune', jwt, {
    method: 'POST',
    body: JSON.stringify({ device_id: deviceId, id }),
  })
}

/**
 * 1 台の端末へ「画面を新しい版へ読み込み直して」の命令を出す (Refs ippoan/alc-app#813)。admin の token が要る。
 * 返事は覚えの確かめと同じ口 ({@link getVeinStudyCheck}) で読む (`result.from_version` か `error: no_update | device_busy`)
 */
export async function requestPageUpdate(deviceId: string): Promise<{ id: string }> {
  const jwt = getAccessToken?.()
  if (!jwt) throw new Error('ログインが必要です')
  return bearerRequest<{ id: string }>('/api/vein-fleet/page-update', jwt, {
    method: 'POST',
    body: JSON.stringify({ device_id: deviceId }),
  })
}

/**
 * 1 台の端末へ「画面を F5 と同じく開き直して」の命令を出す (入力途中でも開き直す)。admin の token が要る。
 * 返事は {@link getVeinStudyCheck} で読む (`result.from_version` か `error: device_busy | not_accepted`)
 */
export async function requestPageReload(deviceId: string): Promise<{ id: string }> {
  const jwt = getAccessToken?.()
  if (!jwt) throw new Error('ログインが必要です')
  return bearerRequest<{ id: string }>('/api/vein-fleet/page-reload', jwt, {
    method: 'POST',
    body: JSON.stringify({ device_id: deviceId }),
  })
}

/**
 * 1 台の運行管理者席に「点呼受付に登録されている運行管理者は誰か・拡張の版はいくつか」を聞く命令を出す (読むだけ)。admin の token が要る。
 * 返事は {@link getVeinStudyCheck} で読む (`result.employee_id`。未登録は null。`result.extension_version` は拡張が無ければ null、古い画面は欄ごと無い)
 */
export async function requestSeatManagerInfo(deviceId: string): Promise<{ id: string }> {
  const jwt = getAccessToken?.()
  if (!jwt) throw new Error('ログインが必要です')
  return bearerRequest<{ id: string }>('/api/vein-fleet/seat-manager-info', jwt, {
    method: 'POST',
    body: JSON.stringify({ device_id: deviceId }),
  })
}

/**
 * 1 台の運行管理者席へ「その PC の Windows のログを読んで、報告メールで送って」の命令を出す (Refs ippoan/alc-app#1324)。
 * admin の token が要る。期間は UTC のミリ秒で 48 時間以内。返事は {@link getVeinStudyCheck} で読む
 * (`result.{count, truncated}` か `error`。文言は `utils/windows-log`)
 */
export async function requestWindowsLog(deviceId: string, fromMs: number, toMs: number): Promise<{ id: string }> {
  const jwt = getAccessToken?.()
  if (!jwt) throw new Error('ログインが必要です')
  return bearerRequest<{ id: string }>('/api/vein-fleet/windows-log', jwt, {
    method: 'POST',
    body: JSON.stringify({ device_id: deviceId, from_ms: fromMs, to_ms: toMs }),
  })
}

/**
 * 1 台の運行管理者席へ「その PC の拠点カメラ拡張に、更新の確認を始めさせて」の命令を出す (Refs ippoan/alc-app#1324)。admin の token が要る。
 * 返事は {@link getVeinStudyCheck} で読む (`result.started` か `error`。文言は `utils/windows-log`)
 */
export async function requestExtensionUpdate(deviceId: string): Promise<{ id: string }> {
  const jwt = getAccessToken?.()
  if (!jwt) throw new Error('ログインが必要です')
  return bearerRequest<{ id: string }>('/api/vein-fleet/extension-update', jwt, {
    method: 'POST',
    body: JSON.stringify({ device_id: deviceId }),
  })
}

/**
 * 1 台の運行管理者席へ「点呼受付の、いまの運行管理者をログアウトして」の命令を出す。admin の token が要る。
 * 返事は {@link getVeinStudyCheck} で読む (`result.cleared` か `error: device_busy | not_accepted`)
 */
export async function requestSeatManagerLogout(deviceId: string): Promise<{ id: string }> {
  const jwt = getAccessToken?.()
  if (!jwt) throw new Error('ログインが必要です')
  return bearerRequest<{ id: string }>('/api/vein-fleet/seat-manager-logout', jwt, {
    method: 'POST',
    body: JSON.stringify({ device_id: deviceId }),
  })
}

/**
 * 管理画面「プリンター」の「拠点 PC で刷る」(Refs ippoan/alc-app#1191): 1 台の点呼端末へ、その端末のプリンターで
 * 日報・ETC を刷る命令を送る (`device_id` は鍵の端末 ID `alarm:<指紋>`)。命令の id を返す (返事は {@link getVeinStudyCheck})。
 * 端末の画面が開いていない (購読 0 本) と 404 の Error (`status` 付き)
 */
export async function requestRemotePrint(deviceId: string, unkoNo: string, kind: PrintDocKind, label: string): Promise<{ id: string }> {
  const jwt = getAccessToken?.()
  if (!jwt) throw new Error('ログインが必要です')
  return bearerRequest<{ id: string }>('/api/printers/remote-print', jwt, {
    method: 'POST',
    body: JSON.stringify({ device_id: deviceId, unko_no: unkoNo, kind, label }),
  })
}

/**
 * 管理画面「プリンター」の「機種を調べる」(Refs ippoan/alc-app#1191): 1 台の点呼端末へ、その端末の保存済みのプリンターの
 * 機種名を拠点カメラ拡張に問い合わせる命令を送る。命令の id を返す (返事は {@link getVeinStudyCheck})。
 * 端末の画面が開いていない (購読 0 本) と 404 の Error (`status` 付き)
 */
export async function requestPrinterInfo(deviceId: string): Promise<{ id: string }> {
  const jwt = getAccessToken?.()
  if (!jwt) throw new Error('ログインが必要です')
  return bearerRequest<{ id: string }>('/api/printers/printer-info', jwt, {
    method: 'POST',
    body: JSON.stringify({ device_id: deviceId }),
  })
}

/** {@link requestVeinStudyCheck} / {@link requestVeinRelearnReset} / {@link requestPageUpdate} の返事を読む。admin の token が要る */
export async function getVeinStudyCheck(commandId: string): Promise<VeinStudyCheckReply> {
  const jwt = getAccessToken?.()
  if (!jwt) throw new Error('ログインが必要です')
  return bearerRequest<VeinStudyCheckReply>(`/api/vein-fleet/study-check/${encodeURIComponent(commandId)}`, jwt, { method: 'GET' })
}

/**
 * キオスクが自分の対応表を報告する。**端末の token だけで送る** (`reportFirmware` と同じ) — キオスクの鍵、
 * 運行管理者席は `scope: 'manager-device'` で席の鍵 (Refs ippoan/alc-app#862)。
 * どの端末の表かは server が token から決める。
 */
export async function reportVeinFleet(report: {
  entries: VeinFleetEntry[]
  module_users?: number
  module_max?: number
  /** この画面の版 (`kioskAppVersion()`) */
  app_version?: string
}, scope: 'default' | 'manager-device' = 'default'): Promise<void> {
  const jwt = await (scope === 'manager-device' ? getManagerDeviceJwt : getKioskDeviceJwt)?.()
  if (!jwt) throw new Error('端末の登録が必要です')
  await bearerRequest<unknown>('/api/vein-fleet/report', jwt, {
    method: 'POST',
    body: JSON.stringify(report),
  })
}

/**
 * 開発用の遠隔操作の返事を送る (Refs ippoan/alc-app-s3#352)。**端末の token だけで送る** — キオスクの鍵
 * (`reportVeinFleet` と同じ)、運行管理者席は `scope: 'manager-device'` で席の鍵。どの端末の返事かは server が token から決める
 */
export async function reportKioskCommandResult(
  id: string,
  payload: Record<string, unknown>,
  scope: 'default' | 'manager-device' = 'default',
): Promise<void> {
  const jwt = await (scope === 'manager-device' ? getManagerDeviceJwt : getKioskDeviceJwt)?.()
  if (!jwt) throw new Error('端末の登録が必要です')
  await bearerRequest<unknown>('/api/kiosk-remote/result', jwt, {
    method: 'POST',
    body: JSON.stringify({ id, payload }),
  })
}

/** 管理画面「環境センサー」の一覧。admin の token が要る */
export async function listEnvSensors(): Promise<EnvSensorDevice[]> {
  const jwt = getAccessToken?.()
  if (!jwt) throw new Error('ログインが必要です')
  return (await bearerRequest<{ devices: EnvSensorDevice[] }>('/api/env-sensor/devices', jwt, { method: 'GET' })).devices
}

/** 環境センサー端末 1 台の `from` 以上 `to` 未満 (epoch ms) の測定。`stepMs` ごとの平均、0 なら測定そのまま。admin の token が要る */
export async function envSensorHistory(id: string, from: number, to: number, stepMs: number): Promise<EnvHistoryRow[]> {
  const jwt = getAccessToken?.()
  if (!jwt) throw new Error('ログインが必要です')
  return (await bearerRequest<{ rows: EnvHistoryRow[] }>(`/api/env-sensor/history?id=${id}&from=${from}&to=${to}&step=${stepMs}`, jwt, { method: 'GET' })).rows
}

/** USB でつないだ環境センサー端末を登録する (`token` は端末にも入れる鍵)。admin の token が要る */
export async function registerEnvSensor(mac: string, name: string, token: string): Promise<void> {
  const jwt = getAccessToken?.()
  if (!jwt) throw new Error('ログインが必要です')
  await bearerRequest<unknown>('/api/env-sensor/register', jwt, { method: 'POST', body: JSON.stringify({ mac, name, token }) })
}

/** 環境センサー端末 1 台の名前を変える。admin の token が要る */
export async function renameEnvSensor(id: string, name: string): Promise<void> {
  const jwt = getAccessToken?.()
  if (!jwt) throw new Error('ログインが必要です')
  await bearerRequest<unknown>('/api/env-sensor/rename', jwt, { method: 'POST', body: JSON.stringify({ id, name }) })
}

/** 環境センサー端末 1 台を、配布中の最新のファームへ Wi-Fi で更新させる。admin の token が要る */
export async function updateEnvSensor(id: string): Promise<void> {
  const jwt = getAccessToken?.()
  if (!jwt) throw new Error('ログインが必要です')
  await bearerRequest<unknown>('/api/env-sensor/update', jwt, { method: 'POST', body: JSON.stringify({ id }) })
}

/** 環境センサー端末 1 台に次の Wi-Fi を入れ、その番号を返す。admin の token が要る */
export async function setEnvSensorWifi(id: string, ssid: string, password: string): Promise<number> {
  const jwt = getAccessToken?.()
  if (!jwt) throw new Error('ログインが必要です')
  return (await bearerRequest<{ rev: number }>('/api/env-sensor/wifi', jwt, { method: 'POST', body: JSON.stringify({ id, ssid, password }) })).rev
}

/**
 * USB でつないだ環境センサー端末の結果を伝え、渡す Wi-Fi があれば受け取る。キオスクの鍵、無ければ運行管理者席の
 * 鍵 (`useVeinFirmwareReport` と同じ選び方)。どちらも無い PC は管理者の鍵で結果だけを伝える (Wi-Fi は返らない)
 */
export async function exchangeEnvSensorWifi(mac: string, result: EnvWifiResult | null): Promise<EnvWifiOffer | null> {
  const jwt = await getKioskDeviceJwt?.() ?? await getManagerDeviceJwt?.() ?? getAccessToken?.()
  if (!jwt) throw new Error('ログインか端末の登録が必要です')
  return (await bearerRequest<{ offer: EnvWifiOffer | null }>('/api/env-sensor/usb', jwt, { method: 'POST', body: JSON.stringify({ mac, result }) })).offer
}

/** 旧アルコール検知機の口 (`server/api/legacy-alc`)・地図の鍵の口 (`server/api/map-key`)・運行の取り込みの口 (`server/api/dtako`) に付ける token: 管理者ログインがあればその鍵、無ければ運行管理者席の鍵 */
async function legacyAlcToken(): Promise<string> {
  const jwt = await rawSendToken('manager-device')
  if (!jwt) throw new Error(MANAGER_DEVICE_AUTH_FAILED_MESSAGE)
  return jwt
}

/**
 * 旧アルコール検知機の PC の画面に、記録をその場で読むよう頼む (Refs ippoan/alc-app#1114)。返り値の `id` で
 * {@link getLegacyAlcReplies} を引く。購読している画面が 1 つも無ければ 404 (`status`)
 */
export async function requestLegacyAlcRead(): Promise<{ id: string }> {
  return bearerRequest<{ id: string }>('/api/legacy-alc/read', await legacyAlcToken(), { method: 'POST' })
}

/** {@link requestLegacyAlcRead} の返事。揃うまで `pending`。揃った返事を受け取るとサーバーからは消える */
export async function getLegacyAlcReplies(commandId: string): Promise<{ pending?: boolean, replies?: LegacyAlcReply[] }> {
  return bearerRequest(`/api/legacy-alc/read/${encodeURIComponent(commandId)}`, await legacyAlcToken(), { method: 'GET' })
}

/** このテナントに旧アルコール検知機の PC が在るか (「旧検知機」タブを出すかだけに使う) */
export async function getLegacyAlcSource(): Promise<{ present: boolean }> {
  return bearerRequest<{ present: boolean }>('/api/legacy-alc/source', await legacyAlcToken(), { method: 'GET' })
}

/** 着信の位置の地図 (Google マップ) の鍵。サーバーに設定が無ければ null */
export async function getMapKey(): Promise<string | null> {
  return (await bearerRequest<{ key: string | null }>('/api/map-key', await legacyAlcToken(), { method: 'GET' })).key
}

/**
 * 点呼簿の「運行を取り込む」(Refs ippoan/alc-app#1214): 読取日 `readDate` (JST の `YYYY-MM-DD`) にカードを読んだ運行を
 * 今すぐ取り込ませる。alc-app 自身の server route を same-origin で叩く。tenant は route が token から決める。
 * token は管理者ログインがあればその鍵、無ければ運行管理者席の鍵。会社の設定が無ければ 404 (`status`)
 */
export async function startOperationsImport(readDate: string): Promise<{ queued: string[] }> {
  return bearerRequest('/api/dtako/operations-import', await legacyAlcToken(), {
    method: 'POST',
    body: JSON.stringify({ read_date: readDate }),
  })
}

/** {@link startOperationsImport} の進み具合 (会社ごとの最後の取り込み) */
export async function getOperationsImportStatus(): Promise<{ results: OperationsImportCompStatus[] }> {
  return bearerRequest('/api/dtako/operations-import-status', await legacyAlcToken(), { method: 'GET' })
}

/**
 * 点呼簿の「動態を取り直す」(Refs ippoan/alc-app#1214): 車番 `vehicleNo` (数字。車輌CD の補助番号つきも可) の車の、
 * `readDate` (JST の `YYYY-MM-DD`) の動態を取り直させる。token は {@link startOperationsImport} と同じ
 */
export async function startVehicleLogBackfill(readDate: string, vehicleNo: string): Promise<{ queued: string[] }> {
  return bearerRequest('/api/dtako/vehicle-log-backfill', await legacyAlcToken(), {
    method: 'POST',
    body: JSON.stringify({ read_date: readDate, vehicle_no: vehicleNo }),
  })
}

/** {@link startVehicleLogBackfill} の進み具合 (会社ごとの最後の取り直し) */
export async function getVehicleLogBackfillStatus(): Promise<{ results: VehicleLogBackfillCompStatus[] }> {
  return bearerRequest('/api/dtako/vehicle-log-backfill-status', await legacyAlcToken(), { method: 'GET' })
}

/** この席が旧アルコール検知機の PC である (`true`)・やめた (`false`) ことを知らせる。**席の鍵だけで送る** (どの端末かは鍵で決まる) */
export async function reportLegacyAlcSource(present: boolean): Promise<void> {
  await bearerRequest<unknown>('/api/legacy-alc/source', await requireDeviceJwt('manager-device'), {
    method: 'POST',
    body: JSON.stringify({ present }),
  })
}

/** 認証付きプロキシ経由でバイナリを取得し、object URL にする (顔写真・録画動画で共用)。 */
async function fetchObjectUrl(path: string, scope: RequestTokenScope, timeoutMs?: number): Promise<string | null> {
  if (!apiBase) return null

  try {
    const res = await proxyRawFetch(path, { cache: 'no-store' }, timeoutMs, scope)
    if (!res.ok) return null
    const blob = await res.blob()
    return URL.createObjectURL(blob)
  } catch {
    return null
  }
}

/** 測定の顔写真を取得 (認証付きプロキシ経由) */
export async function fetchFacePhoto(measurementId: string, scope: RequestTokenScope = 'default'): Promise<string | null> {
  return fetchObjectUrl(`/api/measurements/${measurementId}/face-photo`, scope)
}

/**
 * 認証の履歴の行の写真 (`GET /api/auth-log/{vein|face}/{id}/photo`。Refs yhonda-ohishi-alc/alc-app#676)。
 * 置き場は非公開なので鍵付きで取り、object URL にする。写真が無い・読めないときは null。使い終えたら revokeObjectURL する
 */
export async function fetchAuthLogPhoto(method: 'vein' | 'face', id: string, scope: RequestTokenScope = 'admin'): Promise<string | null> {
  return fetchObjectUrl(`/api/auth-log/${method}/${encodeURIComponent(id)}/photo`, scope)
}

/**
 * 顔の登録のとき撮った社員の顔写真 (`employees.face_photo_url`。Refs ippoan/alc-app#975)。管理者が顔の承認で本人かを見る。
 * 写真が無い・社員が居ないときは null (口は 404)。管理者のログインと、端末の鍵 (「未承認の顔」。Refs ippoan/alc-app#1033) で読める。
 * 使い終えたら revokeObjectURL する
 */
export async function fetchEmployeeFacePhoto(employeeId: string, scope: RequestTokenScope = 'default'): Promise<string | null> {
  return fetchObjectUrl(`/api/employees/${encodeURIComponent(employeeId)}/face-photo`, scope)
}

/**
 * 点呼の本人確認 (指静脈の照合) のとき端末のカメラで撮った顔写真 (自己点検表 ト①。Refs ippoan/alc-app#720)。
 * 写真が無い本人確認は null (口は 404)。使い終えたら revokeObjectURL する
 */
export async function fetchIdentityFacePhoto(identityId: string, scope: RequestTokenScope = 'tenko-monitor'): Promise<string | null> {
  return fetchObjectUrl(`/api/tenko/identity-events/${identityId}/face-photo`, scope)
}

/** 業務後点呼の運行報告の音声の種類 (`vehicle_road` = 運行の状況、`driver_alternation` = 交替する運転者への通告) */
export type ReportAudioKind = 'vehicle_road' | 'driver_alternation'

/**
 * 業務後点呼の運行報告で録音した音声 (audio/webm。Refs yhonda-ohishi-alc/alc-app#676)。
 * 音声が無い・点呼が無いときは null (口は 404)。使い終えたら revokeObjectURL する
 */
export async function fetchReportAudio(sessionId: string, kind: ReportAudioKind, scope: RequestTokenScope = 'tenko-monitor'): Promise<string | null> {
  return fetchObjectUrl(`/api/tenko/sessions/${encodeURIComponent(sessionId)}/report-audio/${kind}`, scope)
}

/** 測定の録画動画を取得 (認証付きプロキシ経由) */
export async function fetchMeasurementVideo(measurementId: string, scope: RequestTokenScope = 'default'): Promise<string | null> {
  return fetchObjectUrl(`/api/measurements/${measurementId}/video`, scope)
}

/** 顔写真をアップロード。`scope` は画面の鍵 (運行管理者席・血圧台の画面ではその鍵で送る) */
export async function uploadFacePhoto(blob: Blob, scope: RequestTokenScope = 'default'): Promise<string> {
  const formData = new FormData()
  formData.append('file', blob, 'face.jpg')

  const res = await proxyRawFetch(`/api/upload/face-photo`, {
    method: 'POST',
    body: formData,
  }, UPLOAD_FETCH_TIMEOUT_MS, scope)

  if (!res.ok) throw new Error(`アップロード失敗 (${res.status})`)
  const data = await res.json()
  return data.url
}

/** 運行報告の音声をアップロード */
export async function uploadReportAudio(blob: Blob): Promise<string> {
  const formData = new FormData()
  formData.append('file', blob, 'report.webm')

  const res = await proxyRawFetch(`/api/upload/report-audio`, {
    method: 'POST',
    body: formData,
  }, UPLOAD_FETCH_TIMEOUT_MS)

  if (!res.ok) throw new Error(`音声アップロード失敗 (${res.status})`)
  const data = await res.json()
  return data.url
}

export async function uploadBlowVideo(blob: Blob): Promise<string> {
  const formData = new FormData()
  formData.append('file', blob, 'blow.webm')

  const res = await proxyRawFetch(`/api/upload/blow-video`, {
    method: 'POST',
    body: formData,
  }, UPLOAD_FETCH_TIMEOUT_MS)

  if (!res.ok) throw new Error(`録画アップロード失敗 (${res.status})`)
  const data = await res.json()
  return data.url
}

/** 通話の録画を録った側。運転者の端末か、運行管理者の側か (Refs ippoan/alc-app#870) */
export type CallRecordingSide = 'driver' | 'manager'

/** 通話の録画 1 区切り (60 秒ごと)。7 日で R2 から消える */
export interface CallRecording {
  name: string
  side: CallRecordingSide
  seq: number
  size: number
  uploaded: string
}

/**
 * 遠隔点呼・IT点呼の通話の録画を 1 区切り上げる (本文は生の webm)。
 * 席 (運行管理者) から呼ぶので scope を取る (`uploadBlowVideo` は scope を取らず鍵を取り違えるため使わない)
 */
export async function uploadCallRecording(
  sessionId: string,
  side: CallRecordingSide,
  seq: number,
  blob: Blob,
  scope: RequestTokenScope = 'default',
): Promise<{ name: string }> {
  const res = await proxyRawFetch(
    `/api/tenko-call-recordings/${encodeURIComponent(sessionId)}?side=${side}&seq=${seq}`,
    { method: 'POST', headers: { 'Content-Type': 'video/webm' }, body: blob },
    UPLOAD_FETCH_TIMEOUT_MS,
    scope,
  )
  if (!res.ok) throw new Error(`通話の録画のアップロード失敗 (${res.status})`)
  return res.json()
}

/** 点呼 1 件の通話の録画の一覧 */
export async function listCallRecordings(sessionId: string, scope: RequestTokenScope = 'tenko-monitor'): Promise<CallRecording[]> {
  return request<CallRecording[]>(`/api/tenko-call-recordings/${encodeURIComponent(sessionId)}`, {}, scope)
}

/** 通話の録画 1 区切りを取り、object URL にする。取れなければ null。使い終えたら revokeObjectURL する */
export async function fetchCallRecording(sessionId: string, name: string, scope: RequestTokenScope = 'tenko-monitor'): Promise<string | null> {
  return fetchObjectUrl(
    `/api/tenko-call-recordings/${encodeURIComponent(sessionId)}/${encodeURIComponent(name)}`, scope, UPLOAD_FETCH_TIMEOUT_MS,
  )
}

// ============================================================
// 自動点呼 (Tenko) API
// ============================================================

/** フィルタを URLSearchParams に変換 */
function toParams(filter: object): string {
  const params = new URLSearchParams()
  for (const [k, v] of Object.entries(filter)) {
    if (v != null && v !== '') params.set(k, String(v))
  }
  const qs = params.toString()
  return qs ? `?${qs}` : ''
}

/** CSV ダウンロード (blob → ブラウザ保存) */
async function downloadCsv(path: string, filename: string, scope: RequestTokenScope = 'default'): Promise<void> {
  await saveCsvResponse(await proxyRawFetch(path, {}, undefined, scope), filename)
}

/** CSV の応答を検査してブラウザに保存する (失敗は本文付きで投げる) */
async function saveCsvResponse(res: Response, filename: string): Promise<void> {
  await saveBlobResponse(res, filename, 'CSV ダウンロード')
}

/** 応答を検査してブラウザに保存する (失敗は `{what}失敗 (status): 本文` で投げる) */
async function saveBlobResponse(res: Response, filename: string, what: string): Promise<void> {
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`${what}失敗 (${res.status}): ${body || res.statusText}`)
  }
  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

// --- スケジュール ---
//
// ★ 予定の口は**運行管理者の権限** (Refs #337)。運行管理者タブは admin browser JWT を
// 持たない (NFC + 顔認証で入る) ので、admin JWT が無いときは**運行管理者席の鍵**
// (`scope: 'manager-device'`) で通す。auth-worker#573 が role `device-tenko-manager` に
// 許したのは下の 6 本 (`GET,POST /api/tenko/schedules` / `POST .../batch` /
// `GET,PUT,DELETE .../{id}`) だけで、**ここに付ける印とサーバの許可表は 1 対 1** に対応する。
//
// **`getPendingSchedules` だけは `default` のまま。** あれはキオスクが点呼の入口で自分の
// 予定を引く口で、`KIOSK_ROUTES` に元から入っている — **キオスクの点呼が運行管理者
// トークンを使ってはいけない** (使えば運行管理者席の鍵が乗務員端末にも要ることになる)。

/**
 * 予定の口の送り方 (Refs ippoan/alc-app#983)。「開発用の記録」が選ばれているときだけ**ログインの鍵**
 * (`'admin'`: 開発用の端末でも admin JWT で送る) にして X-Dev-Axis: 1 を付け、開発用の予定を読み書きする
 * (サーバーは開発者の Google ログインの開発の軸の書き込みを予定の口だけ通す)。それ以外は席の鍵 (`'manager-device'`)。
 * 超過の分数 (`getTenkoSettings` / `updateTenkoSettings`) は開発用で分けていないので常に席の鍵のまま
 */
function scheduleScope(): RequestTokenScope {
  return isAdminDevAxisOn() ? 'admin' : 'manager-device'
}

export async function createSchedule(data: CreateTenkoSchedule): Promise<TenkoSchedule> {
  return request<TenkoSchedule>('/api/tenko/schedules', {
    method: 'POST',
    body: JSON.stringify(data),
  }, scheduleScope())
}

export async function batchCreateSchedules(schedules: CreateTenkoSchedule[]): Promise<TenkoSchedule[]> {
  return request<TenkoSchedule[]>('/api/tenko/schedules/batch', {
    method: 'POST',
    body: JSON.stringify({ schedules }),
  }, scheduleScope())
}

export async function listSchedules(filter: TenkoScheduleFilter = {}): Promise<TenkoSchedulesResponse> {
  return request<TenkoSchedulesResponse>(`/api/tenko/schedules${toParams(filter)}`, {}, scheduleScope())
}

export async function getSchedule(id: string): Promise<TenkoSchedule> {
  return request<TenkoSchedule>(`/api/tenko/schedules/${id}`, {}, scheduleScope())
}

export async function updateSchedule(id: string, data: UpdateTenkoSchedule): Promise<TenkoSchedule> {
  return request<TenkoSchedule>(`/api/tenko/schedules/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  }, scheduleScope())
}

export async function deleteSchedule(id: string): Promise<void> {
  await request<void>(`/api/tenko/schedules/${id}`, { method: 'DELETE' }, scheduleScope())
}

/** キオスクが点呼の入口で引く「自分の未消化の予定」。**運行管理者トークンは使わない** (#337)。 */
export async function getPendingSchedules(employeeId: string): Promise<TenkoSchedule[]> {
  return request<TenkoSchedule[]>(`/api/tenko/schedules/pending/${employeeId}`)
}

/**
 * 予定超過とみなすまでの分数 (1〜1440、設定が無ければ 60)。予定の口と同じ権限なので
 * 予定 CRUD と同じく運行管理者席の鍵 (`'manager-device'`) で通す。
 */
export async function getTenkoSettings(): Promise<TenkoSettings> {
  return request<TenkoSettings>('/api/tenko/settings', {}, 'manager-device')
}

/**
 * キオスクが点呼を始めるときに読む同じ設定 (体温・血圧が平時の範囲外のときの動き。Refs yhonda-ohishi-alc/alc-app#676)。
 * **キオスクの鍵** (既定) で送る — 運行管理者席の鍵を乗務員端末に持たせない (#337)。読めなければ呼び出し側が ① 扱いにする
 */
export async function getKioskTenkoSettings(): Promise<TenkoSettings> {
  return request<TenkoSettings>('/api/tenko/settings')
}

export async function updateTenkoSettings(data: TenkoSettings): Promise<TenkoSettings> {
  return request<TenkoSettings>('/api/tenko/settings', {
    method: 'PUT',
    body: JSON.stringify(data),
  }, 'manager-device')
}

// --- セッション (キオスク) ---

export async function startTenkoSession(data: StartTenkoSession): Promise<TenkoSession> {
  return request<TenkoSession>('/api/tenko/sessions/start', {
    method: 'POST',
    body: JSON.stringify(data),
  })
}

export async function getTenkoSession(id: string, scope: RequestTokenScope = 'default'): Promise<TenkoSession> {
  return request<TenkoSession>(`/api/tenko/sessions/${id}`, {}, scope)
}

export async function submitMedical(sessionId: string, data: SubmitMedicalData): Promise<TenkoSession> {
  return request<TenkoSession>(`/api/tenko/sessions/${sessionId}/medical`, {
    method: 'PUT',
    body: JSON.stringify(data),
  })
}

export async function submitSelfDeclaration(sessionId: string, data: SubmitSelfDeclaration): Promise<TenkoSession> {
  return request<TenkoSession>(`/api/tenko/sessions/${sessionId}/self-declaration`, {
    method: 'PUT',
    body: JSON.stringify(data),
  })
}

export async function submitDailyInspection(sessionId: string, data: SubmitDailyInspection): Promise<TenkoSession> {
  return request<TenkoSession>(`/api/tenko/sessions/${sessionId}/daily-inspection`, {
    method: 'PUT',
    body: JSON.stringify(data),
  })
}

export async function confirmInstruction(sessionId: string): Promise<TenkoSession> {
  return request<TenkoSession>(`/api/tenko/sessions/${sessionId}/instruction-confirm`, {
    method: 'PUT',
    body: JSON.stringify({}),
  })
}

export async function submitReport(sessionId: string, data: SubmitOperationReport): Promise<TenkoSession> {
  return request<TenkoSession>(`/api/tenko/sessions/${sessionId}/report`, {
    method: 'PUT',
    body: JSON.stringify(data),
  })
}

/**
 * 自動点呼を遠隔点呼へ切り替えたことをサーバへ伝える (Refs ippoan/alc-app-s3#135)。
 *
 * 血圧を必須にすると血圧計が壊れた日に全車が出庫できなくなるため、測れないときは
 * 運行管理者が遠隔で対応する経路へ移す。**セッションは切り替えず同じ id のまま**で、
 * サーバは「この点呼は途中から遠隔になった」ことだけを記録する。
 *
 * `reason` は**必須** (サーバが空文字を弾く)。呼び出し側は
 * `TENKO_REMOTE_ESCALATION_REASONS` から選ばせた語を渡すこと。
 *
 * サーバ側の口は別 PR。**まだ無くても画面は遠隔へ入れる** — 呼び出し側は失敗を握り潰す。
 *
 * 体温・血圧が平時の範囲外で中断した点呼を乗務員が「遠隔点呼へ移行」で切り替えるときも同じ口を使う
 * (`reason` は `TENKO_VITALS_ESCALATION_REASONS`。Refs yhonda-ohishi-alc/alc-app#676)。こちらは失敗したら中断のまま
 */
export async function escalateTenkoSessionToRemote(
  sessionId: string,
  reason: TenkoRemoteEscalationReason | TenkoVitalsEscalationReason,
): Promise<TenkoSession> {
  return request<TenkoSession>(`/api/tenko/sessions/${sessionId}/escalate-remote`, {
    method: 'PUT',
    body: JSON.stringify({ reason }),
  })
}

/**
 * 点呼を取り消す。キオスク (乗務員がやめる) は既定の送り方、運行管理者の点呼の一覧は `'tenko-monitor'`
 * (席の鍵で送る。触れる範囲は判定と同じで、開発用の席の鍵はどの点呼も、本番の席の鍵は IT点呼 だけ)
 */
export async function cancelTenkoSession(
  sessionId: string,
  data: CancelTenkoSession,
  scope: RequestTokenScope = 'default',
): Promise<TenkoSession> {
  return request<TenkoSession>(`/api/tenko/sessions/${sessionId}/cancel`, {
    method: 'POST',
    body: JSON.stringify(data),
  }, scope)
}

/**
 * 運行管理者が点呼の OK/NG を判定して記録する (Refs ippoan/alc-app#315)。
 * NG でも `status` は変えない (点呼は完了扱いのまま、判定だけ記録する)。
 */
/** 対面点呼に切り替えた点呼で、その運行管理者が判定したときの範囲 (車両と運行管理者の所属営業所の照合) */
export async function getInPersonScope(
  sessionId: string,
  judgeId: string,
  scope: RequestTokenScope = 'default',
): Promise<InPersonScope> {
  return request<InPersonScope>(`/api/tenko/sessions/${sessionId}/in-person-scope?judge=${judgeId}`, {}, scope)
}

export async function submitManagerJudgment(
  sessionId: string,
  data: SubmitManagerJudgment,
  scope: RequestTokenScope = 'default',
): Promise<TenkoSession> {
  return request<TenkoSession>(`/api/tenko/sessions/${sessionId}/judgment`, {
    method: 'POST',
    body: JSON.stringify(data),
  }, scope)
}

// --- セッション (管理者) ---

export async function listTenkoSessions(
  filter: TenkoSessionFilter = {},
  scope: RequestTokenScope = 'default',
): Promise<TenkoSessionsResponse> {
  // `judgment_pending` は true だけが意味を持つので、false は query に出さない
  const { judgment_pending: pending, ...rest } = filter
  const query: TenkoSessionFilter = pending ? { ...rest, judgment_pending: true } : rest
  return request<TenkoSessionsResponse>(`/api/tenko/sessions${toParams(query)}`, {}, scope)
}

export async function getTenkoDashboard(scope: RequestTokenScope = 'default'): Promise<TenkoDashboard> {
  return request<TenkoDashboard>('/api/tenko/dashboard', {}, scope)
}

/** 点呼を中断する。運行管理者の点呼の一覧は `'tenko-monitor'` で送る ({@link cancelTenkoSession} と同じ範囲) */
export async function interruptTenkoSession(
  sessionId: string,
  data: InterruptSession = {},
  scope: RequestTokenScope = 'default',
): Promise<TenkoSession> {
  return request<TenkoSession>(`/api/tenko/sessions/${sessionId}/interrupt`, {
    method: 'POST',
    body: JSON.stringify(data),
  }, scope)
}

/**
 * 中断した点呼を再開する (管理者ログインか運行管理者席の鍵)。運行管理者の点呼の一覧は `'tenko-monitor'` で送る
 * ({@link cancelTenkoSession} と同じ範囲)。席の鍵で再開したときは `resumed_by_user_id` が空のまま
 */
export async function resumeTenkoSession(
  sessionId: string,
  data: ResumeSession,
  scope: RequestTokenScope = 'default',
): Promise<TenkoSession> {
  return request<TenkoSession>(`/api/tenko/sessions/${sessionId}/resume`, {
    method: 'POST',
    body: JSON.stringify(data),
  }, scope)
}

/**
 * 中断した点呼を再開せずに「中断で終了」とする (管理者ログインか運行管理者席の鍵。Refs yhonda-ohishi-alc/alc-app#676)。
 * 運行管理者の画面は `'tenko-monitor'` で送る ({@link resumeTenkoSession} と同じ範囲)。終えられない点呼は 400 `session_not_closable`。
 * 「従事できないと判断した理由」`reason`・「代替措置の内容」`alternative_measure`・氏名 `closed_by_name` は必須
 * (国交省の自動点呼機器認定要領 二十 タ)。欠けると 400 `reason_and_alternative_required` / `closed_by_name_required`
 */
export async function closeInterruptedTenkoSession(
  sessionId: string,
  data: { reason: string, alternative_measure: string, closed_by_name: string },
  scope: RequestTokenScope = 'default',
): Promise<TenkoSession> {
  return request<TenkoSession>(`/api/tenko/sessions/${sessionId}/close-interrupted`, {
    method: 'POST',
    body: JSON.stringify(data),
  }, scope)
}

/**
 * キオスクが自分で拾った点呼を「続きから再開」したことをサーバに残す
 * (Refs ippoan/alc-app#351、口は ippoan/rust-alc-api#676)。
 *
 * 上の `resumeTenkoSession` (管理者用 `/resume`) とは**別の口**。あちらは管理者ログインか運行管理者席の鍵で
 * `status` を書き換えるが、こちらは `resumed_at` と `resume_reason` だけを書き、**`status` に
 * 触らない** (段の復元はキオスクがローカルでやる)。キオスクの device token で通る
 * (`auth-worker` の `KIOSK_ROUTES` に登録済み)。
 *
 * **再開は 1 セッションにつき 1 回まで** — 2 回目は 400 (`already_resumed`) が返る。
 */
export async function selfResumeTenkoSession(sessionId: string, data: ResumeSession): Promise<TenkoSession> {
  return request<TenkoSession>(`/api/tenko/sessions/${sessionId}/self-resume`, {
    method: 'POST',
    body: JSON.stringify(data),
  })
}

/**
 * 点呼セッションの車両番号を登録する。終わっていないセッションだけ。キオスクの鍵・ログインで通る
 * (`scope` の既定はキオスクの口)。`carins_cert_no` が車検証に一致すればその登録番号、
 * 無ければ `vehicle_number` を使う (どちらも無ければ 400)。応答は更新後のセッション。
 */
export async function updateTenkoSessionVehicle(
  sessionId: string,
  data: UpdateTenkoSessionVehicle,
  scope: RequestTokenScope = 'default',
): Promise<TenkoSession> {
  return request<TenkoSession>(`/api/tenko/sessions/${sessionId}/vehicle`, {
    method: 'PUT',
    body: JSON.stringify(data),
  }, scope)
}

/**
 * キオスクの車両番号の候補。`q` はテンキーで打った数字 (1〜8 桁)。端末の鍵で送ると端末の営業所の車両が先に並ぶ
 * (`scope` の既定はキオスクの口)
 */
export async function getVehicleCandidates(
  sessionId: string,
  q: string,
  scope: RequestTokenScope = 'default',
): Promise<VehicleCandidate[]> {
  const res = await request<{ candidates: VehicleCandidate[] }>(
    `/api/tenko/sessions/${sessionId}/vehicle-candidates?q=${encodeURIComponent(q)}`, {}, scope)
  return res.candidates
}

/**
 * rust-alc-api が 4xx で返す body (`{"error": "…", "message": "…"}`) を Error.message から
 * 取り出す ({@link apiErrorCode} / {@link apiErrorMessage} の共通実装)。
 *
 * この層は失敗を `API エラー (400): <body>` という **Error の文言**にして投げるので、
 * 呼び出し側が分岐したい「どの 4xx か」はそこからしか読めない。文言の作り方を知っているのは
 * この module なので、**取り出しもここに置く** (呼び出し側に書式を写さない)。
 *
 * 本文が JSON として読めなければ (プロキシの HTML エラーページ等) `null` —
 * 呼び出し側は「分からない失敗」として扱う (**分からない失敗を既知の 1 つに丸めない**)。
 */
function parseApiErrorBody(e: unknown): { error?: unknown; message?: unknown } | null {
  const text = e instanceof Error ? e.message : ''
  const start = text.indexOf('{')
  if (start < 0) return null
  try {
    return JSON.parse(text.slice(start)) as { error?: unknown; message?: unknown }
  }
  catch {
    return null
  }
}

/** {@link parseApiErrorBody} の `error` (コード) だけを取り出す。読めなければ `null`。 */
export function apiErrorCode(e: unknown): string | null {
  const body = parseApiErrorBody(e)
  return body && typeof body.error === 'string' ? body.error : null
}

/**
 * 中断の点呼 (中断中・再開済み・子で続けた・中断で終了) を取消・遠隔点呼へ移行しようとしたときの文言
 * (サーバーの 409 `session_interrupted`。Refs yhonda-ohishi-alc/alc-app#676)。一覧を引いた後に別の端末で中断された、
 * といった行き違いで起きる。中断の点呼は取消さず「再開」か「中断で終了」で扱う
 */
export const SESSION_INTERRUPTED_MESSAGE
  = 'この点呼は中断されているため取り消せません。再開するか「中断で終了」にしてください (画面を更新すると最新の状態が出ます)'

/**
 * 遠隔点呼の開始に予定を付けたときの文言 (サーバーの 400 `schedule_not_allowed_for_remote`。
 * Refs yhonda-ohishi-alc/alc-app#676)。遠隔点呼は予定と結びつけない
 */
export const SCHEDULE_NOT_ALLOWED_FOR_REMOTE_MESSAGE
  = '遠隔点呼は点呼予定と結びつけて始められません。画面を更新してやり直してください'

/** コードだけで本文の文言が無い (または画面の文言で出したい) 4xx の表示用文言 */
const API_ERROR_CODE_MESSAGES: Record<string, string> = {
  session_interrupted: SESSION_INTERRUPTED_MESSAGE,
  // 自動点呼に予定が無い (409)。点呼は始めず、予定を入れてもらう案内を出す
  schedule_required: noPendingSchedule(),
  schedule_not_allowed_for_remote: SCHEDULE_NOT_ALLOWED_FOR_REMOTE_MESSAGE,
  // 企業設定の「業務後の予定の時刻」が 1〜1440 分の外 (PUT /tenko/settings の 400。Refs yhonda-ohishi-alc/alc-app#676)
  invalid_post_operation_offset_minutes: '業務後の予定の時刻は 24 時間以内 (1 分以上) で入力してください',
}

/**
 * {@link parseApiErrorBody} の `message` (表示用文言) だけを取り出す。読めなければ `null`
 * (指静脈テンプレート登録の 422 表示用、Refs ippoan/rust-alc-api#678)。
 * {@link API_ERROR_CODE_MESSAGES} にあるコード (409 `session_interrupted` 等) は画面の文言を優先する
 */
export function apiErrorMessage(e: unknown): string | null {
  const body = parseApiErrorBody(e)
  if (!body) return null
  if (typeof body.error === 'string' && Object.hasOwn(API_ERROR_CODE_MESSAGES, body.error)) return API_ERROR_CODE_MESSAGES[body.error]!
  return typeof body.message === 'string' ? body.message : null
}

// --- レコード ---

/**
 * 点呼の記録の一覧 (`GET /api/tenko/records`。記録の新しい順)。絞り込みは社員・種別・状態・記録日時だけで、
 * 点呼 (session_id) では絞れない — 1 件が要るときは {@link findTenkoRecordForSession} を使う
 */
export async function listTenkoRecords(
  filter: TenkoRecordFilter = {},
  scope: RequestTokenScope = 'default',
): Promise<{ records: TenkoRecord[], total: number, page: number, per_page: number }> {
  return request(`/api/tenko/records${toParams(filter)}`, {}, scope)
}

/** 記録は点呼の終わり (完了・取消) に作られる。点呼の最後の更新からこの幅の中で探す */
const RECORD_LOOKUP_MARGIN_MS = 10 * 60 * 1000

/**
 * 点呼 1 件の記録 (指示事項など、点呼のセッションに無い欄を持つ)。1 件を引く口は無いので、
 * 同じ乗務員・点呼の時間帯の一覧から session_id が一致するものを採る。無ければ null
 */
export async function findTenkoRecordForSession(
  session: Pick<TenkoSession, 'id' | 'employee_id' | 'created_at' | 'updated_at' | 'completed_at'>,
  scope: RequestTokenScope = 'default',
): Promise<TenkoRecord | null> {
  const start = new Date(session.created_at).getTime() - RECORD_LOOKUP_MARGIN_MS
  const end = Math.max(new Date(session.updated_at).getTime(), new Date(session.completed_at ?? session.updated_at).getTime()) + RECORD_LOOKUP_MARGIN_MS
  const res = await listTenkoRecords({
    employee_id: session.employee_id,
    date_from: new Date(start).toISOString(),
    date_to: new Date(end).toISOString(),
    per_page: 100,
  }, scope)
  return res.records.find(r => r.session_id === session.id) ?? null
}

/**
 * 点呼記録の CSV を保存する。`filter.format: 'ja'` のときはサーバーが見出し・値を日本語にし BOM を付ける
 * (時刻は形式によらず日本時間。Refs #676)。応答はそのまま保存する。
 */
export async function downloadTenkoRecordsCsv(
  filter: TenkoRecordFilter = {},
  scope: RequestTokenScope = 'default',
): Promise<void> {
  await downloadCsv(`/api/tenko/records/csv${toParams(filter)}`, 'tenko-records.csv', scope)
}

// --- Webhook ---

export async function createWebhook(data: CreateWebhookConfig): Promise<WebhookConfig> {
  return request<WebhookConfig>('/api/tenko/webhooks', {
    method: 'POST',
    body: JSON.stringify(data),
  })
}

export async function listWebhooks(): Promise<WebhookConfig[]> {
  return request<WebhookConfig[]>('/api/tenko/webhooks')
}

export async function getWebhook(id: string): Promise<WebhookConfig> {
  return request<WebhookConfig>(`/api/tenko/webhooks/${id}`)
}

export async function deleteWebhook(id: string): Promise<void> {
  await request<void>(`/api/tenko/webhooks/${id}`, { method: 'DELETE' })
}

export async function getWebhookDeliveries(configId: string): Promise<WebhookDelivery[]> {
  return request<WebhookDelivery[]>(`/api/tenko/webhooks/${configId}/deliveries`)
}

// --- 健康基準値 ---
// 下の 5 本は「開発用の記録」を選んでいても X-Dev-Axis を付けない (`'never'`。Refs ippoan/alc-app#983):
// 健康基準 (employee_health_baselines) は本番と開発用で共通の表で、書き込みを 403 dev_axis_read_only で断らせないため

export async function createBaseline(data: CreateHealthBaseline): Promise<EmployeeHealthBaseline> {
  return request<EmployeeHealthBaseline>('/api/tenko/health-baselines', {
    method: 'POST',
    body: JSON.stringify(data),
  }, 'default', 'never')
}

export async function listBaselines(scope: RequestTokenScope = 'default'): Promise<EmployeeHealthBaseline[]> {
  return request<EmployeeHealthBaseline[]>('/api/tenko/health-baselines', {}, scope, 'never')
}

export async function getBaseline(employeeId: string): Promise<EmployeeHealthBaseline> {
  return request<EmployeeHealthBaseline>(`/api/tenko/health-baselines/${employeeId}`, {}, 'default', 'never')
}

export async function updateBaseline(employeeId: string, data: UpdateHealthBaseline): Promise<EmployeeHealthBaseline> {
  return request<EmployeeHealthBaseline>(`/api/tenko/health-baselines/${employeeId}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  }, 'default', 'never')
}

export async function deleteBaseline(employeeId: string): Promise<void> {
  await request<void>(`/api/tenko/health-baselines/${employeeId}`, { method: 'DELETE' }, 'default', 'never')
}

// --- 機器故障記録 ---

export async function createFailure(data: CreateEquipmentFailure): Promise<EquipmentFailure> {
  return request<EquipmentFailure>('/api/tenko/equipment-failures', {
    method: 'POST',
    body: JSON.stringify(data),
  })
}

/**
 * キオスクが機器の故障を自動で記録する口。`createFailure` と同じ `POST` だが、
 * 呼び手がキオスクの鍵 (admin JWT が無ければ device の鍵) で送ることをここで固定する。
 */
export async function reportEquipmentFailure(data: CreateEquipmentFailure): Promise<EquipmentFailure> {
  return request<EquipmentFailure>('/api/tenko/equipment-failures', {
    method: 'POST',
    body: JSON.stringify(data),
  }, 'default')
}

export async function listFailures(filter: EquipmentFailureFilter = {}, scope: RequestTokenScope = 'default'): Promise<EquipmentFailuresResponse> {
  return request<EquipmentFailuresResponse>(`/api/tenko/equipment-failures${toParams(filter)}`, {}, scope)
}

export async function getFailure(id: string): Promise<EquipmentFailure> {
  return request<EquipmentFailure>(`/api/tenko/equipment-failures/${id}`)
}

/** 故障記録の変更履歴 (古い順)。解決を記録するたびに変更前の行が 1 件残る */
export async function getEquipmentFailureHistory(
  id: string,
  scope: RequestTokenScope = 'default',
): Promise<EquipmentFailureHistory[]> {
  return request<EquipmentFailureHistory[]>(`/api/tenko/equipment-failures/${id}/history`, {}, scope)
}

export async function resolveFailure(id: string, data: UpdateEquipmentFailure): Promise<EquipmentFailure> {
  return request<EquipmentFailure>(`/api/tenko/equipment-failures/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  })
}

export async function downloadFailuresCsv(filter: EquipmentFailureFilter = {}, scope: RequestTokenScope = 'default'): Promise<void> {
  await downloadCsv(`/api/tenko/equipment-failures/csv${toParams(filter)}`, 'equipment-failures.csv', scope)
}

// --- タイムカード ---

export async function createTimecardCard(data: CreateTimecardCard): Promise<TimecardCard> {
  return request<TimecardCard>('/api/timecard/cards', {
    method: 'POST',
    body: JSON.stringify(data),
  })
}

export async function listTimecardCards(employeeId?: string, scope: RequestTokenScope = 'default'): Promise<TimecardCard[]> {
  const params = employeeId ? `?employee_id=${employeeId}` : ''
  return request<TimecardCard[]>(`/api/timecard/cards${params}`, {}, scope)
}

export async function deleteTimecardCard(id: string): Promise<void> {
  await request<void>(`/api/timecard/cards/${id}`, { method: 'DELETE' })
}

/**
 * 打刻の失敗理由。**画面の文言を決めるためだけでなく、現地での切り分けのため**に
 * 分けてある — 「打刻に失敗しました」だけだと、未ペアリング・権限不足・通信障害が
 * 区別できず、実機の前に立った人が次に何をすればよいか分からない
 * (Refs ippoan/alc-app-s3#134 の実機確認で実際に詰まった)。
 */
export type PunchFailure =
  /** 端末に資格情報が無い / token が無効。ペアリングが要る */
  | 'unpaired'
  /** 認証は通ったが、この端末では打刻できない role */
  | 'forbidden'
  /** それ以外 (通信・上流エラー) */
  | 'failed'

/** `punchFailure` を載せた Error を作る。 */
function punchError(failure: PunchFailure, message: string, status?: number): Error {
  return Object.assign(new Error(message), { punchFailure: failure, status })
}

/**
 * 打刻する (Refs ippoan/alc-app-s3#134)。
 *
 * **rust-alc-api ではなく alc-app 自身の server route** (`/api/timecard/punch`) を
 * same-origin で叩く (`runDriverMasterSync` と同型)。route が cf-alc-recorder →
 * Durable Object と通し、**そこで打刻更新の合図 (`/watch-timecard`) が出る** —
 * rust に直行すると、この打刻だけ他の画面に即時反映されない。
 *
 * **応答は使わない (void)。** 端末の打刻と同じ ingest 経路に乗るので、
 * 社員名も当日一覧も返らない (社員の解決は ingest 側で凍結される)。
 * 呼び出し側は打刻後に `listTimePunches` を引き直すこと。
 *
 * tenant_id / device_id は route が JWT から決めるので**ここからは送らない**。
 *
 * `measurementId` は、この打刻の時点で画面が始めている測定の id。渡せば打刻と点呼が
 * 1 対 1 で結ばれる (Refs ippoan/alc-app#436)。無ければ body に載せない (今どおり)。
 *
 * `cardKind` はかざしたカードの種別。渡せば打刻履歴に免許証/IC の印が出る。
 * 分からない (素の読み取り) ときは渡さない — body に載せない。
 *
 * 失敗は `punchFailure` を載せて投げる (上の型を参照)。
 */
export async function punchTimecard(cardId: string, measurementId?: string | null, cardKind?: PunchCardKind): Promise<void> {
  // 付けるトークンは `request()` と同じ規則で選ぶ (dev端末なら端末の鍵が先、
  // Refs ippoan/alc-app#387)
  const jwt = await selectSendToken(getAccessToken?.(), 'kiosk', getKioskDeviceJwt)
  // **ここを 'failed' に落とさない。** 未ペアリング端末はこの分岐にだけ来るので、
  // 一緒くたにすると「ペアリングすれば直る」と分からなくなる
  if (!jwt) throw punchError('unpaired', '端末がペアリングされていません')
  try {
    await bearerRequest<unknown>('/api/timecard/punch', jwt, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        card_id: cardId,
        ...(measurementId ? { measurement_id: measurementId } : {}),
        ...(cardKind ? { card_kind: cardKind } : {}),
      }),
    })
  }
  catch (e) {
    const status = (e as { status?: number })?.status
    const message = (e as Error)?.message || '打刻に失敗しました'
    if (status === 401) throw punchError('unpaired', message, status)
    if (status === 403) throw punchError('forbidden', message, status)
    throw punchError('failed', message, status)
  }
}

export async function listTimePunches(filter: TimePunchFilter = {}, scope: RequestTokenScope = 'default'): Promise<TimePunchesResponse> {
  return request<TimePunchesResponse>(`/api/timecard/punches${toParams(filter)}`, {}, scope)
}

/**
 * 打刻の CSV。token があれば alc-app 自身の server route (`/api/timecard/punches/csv`) を叩く —
 * backend の CSV の「デバイス」列を、端末の名前 (機体の鍵のラベル) に替えて返すのはその route
 * (鍵のラベルは auth-worker にしか無く、backend は名前を持たない)。
 * token が無いときは従来どおり backend の CSV を proxy 経由でそのまま落とす。
 */
export async function downloadTimePunchesCsv(filter: TimePunchFilter = {}, scope: RequestTokenScope = 'default'): Promise<void> {
  // 付ける token は他の proxy 経路 (`proxyRawFetch`) と同じ規則で選ぶ。route はその Bearer をそのまま proxy へ流す
  const jwt = await rawSendToken(scope)
  if (!jwt) {
    await downloadCsv(`/api/timecard/punches/csv${toParams(filter)}`, 'time-punches.csv', scope)
    return
  }
  const res = await fetchWithTimeout(`/api/timecard/punches/csv${toParams(filter)}`, { headers: { Authorization: `Bearer ${jwt}` } })
  await saveCsvResponse(res, 'time-punches.csv')
}

// ============================================================
// 中間点呼 (TenkoCall) 管理 API (admin)
// ============================================================
// 管理画面 (TenkoCallManager / EmployeeList) の admin 操作。request() 経由で
// same-origin proxy (/api/proxy → auth-worker /alc-proxy) に通す (#434 step 3d)。
// public な register / tenko (キオスク端末側) はここには含めない。

export interface TenkoCallNumber {
  id: number
  call_number: string
  tenant_id: string
  label: string | null
  created_at: string
}

export interface TenkoCallDriver {
  id: number
  phone_number: string
  driver_name: string
  call_number: string | null
  employee_code: string | null
  tenant_id: string
  created_at: string
}

export async function getTenkoCallNumbers(): Promise<TenkoCallNumber[]> {
  return request<TenkoCallNumber[]>('/api/tenko-call/numbers')
}

export async function addTenkoCallNumber(body: {
  call_number: string
  label: string | null
}): Promise<unknown> {
  return request<unknown>('/api/tenko-call/numbers', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export async function deleteTenkoCallNumber(id: number): Promise<void> {
  await request<void>(`/api/tenko-call/numbers/${id}`, { method: 'DELETE' })
}

export async function getTenkoCallDrivers(): Promise<TenkoCallDriver[]> {
  return request<TenkoCallDriver[]>('/api/tenko-call/drivers')
}

// ============ Device Registration ============

// 公開API (認証不要、端末登録前なので admin/device JWT が無い。same-origin Nitro
// server route 経由で叩く。Refs ippoan/rust-alc-api#480)
export async function createDeviceRegistrationRequest(deviceName?: string): Promise<CreateRegistrationResponse> {
  return publicIngestRequest<CreateRegistrationResponse>('/api/devices/register/request', {
    method: 'POST',
    body: JSON.stringify({ device_name: deviceName }),
  })
}

export async function checkDeviceRegistrationStatus(code: string): Promise<RegistrationStatusResponse> {
  return publicIngestRequest<RegistrationStatusResponse>(`/api/devices/register/status/${code}`)
}

export async function claimDeviceRegistration(data: ClaimRegistrationRequest): Promise<ClaimRegistrationResponse> {
  return publicIngestRequest<ClaimRegistrationResponse>('/api/devices/register/claim', {
    method: 'POST',
    body: JSON.stringify(data),
  })
}

// ============ 携帯で点呼 (Refs ippoan/alc-app#1237) ============

export interface ApiEmployeePhone {
  id: string
  label: string
  registered_at: string
  /** アプリを開いたときに携帯が知らせた状態。まだ知らせていなければ null (自己申告なので、見せるだけ) */
  status?: {
    app: string
    android: string
    /** ユーザー補助がオン (サポートで管理者が操作できる) */
    can_control: boolean
    notifications: boolean
    /** 無い機種・要らない Android では null */
    nfc: boolean | null
    nearby: boolean | null
  } | null
  status_at?: string | null
}

/** 登録の済んだ携帯だけが返る (QR を出しただけの行は出ない) */
export async function listEmployeePhones(employeeId: string): Promise<ApiEmployeePhone[]> {
  return request<ApiEmployeePhone[]>(`/api/employee-phones?employee_id=${encodeURIComponent(employeeId)}`, {}, 'admin')
}

/** 在籍の人の登録済みの携帯の全部。運行管理者席の鍵でも読める (見るだけ) */
export async function listAllEmployeePhones(): Promise<(ApiEmployeePhone & { employee_name: string })[]> {
  return request('/api/employee-phones/overview', {}, 'manager-device')
}

/** 携帯の登録に使う 1 回限りのコード (10 分)。キオスクが、免許証と顔認証で本人を確かめた後にだけ呼ぶ */
export async function createEmployeePhoneCode(employeeId: string): Promise<{ code: string }> {
  return request<{ code: string }>('/api/employee-phones/register-codes', {
    method: 'POST',
    body: JSON.stringify({ employee_id: employeeId }),
  })
}

export async function deleteEmployeePhone(id: string): Promise<void> {
  await request<void>(`/api/employee-phones/${encodeURIComponent(id)}`, { method: 'DELETE' }, 'admin')
}

/** 本人の携帯が、QR のコードで鍵を受け取る。★ 返った鍵は橋へ渡すだけにし、残さない・ログに出さない */
export async function claimEmployeePhone(code: string, label: string): Promise<{ tenant_id: string, phone_id: string, key: string }> {
  return publicIngestRequest('/api/employee-phones/claim', {
    method: 'POST',
    body: JSON.stringify({ code, label }),
  })
}

/** ビーコンに載せる 1 分ごとの値 (16 進 16 桁) と、その期間 (unix ミリ秒) */
export interface PhoneTenkoValue {
  value: string
  from_ms: number
  until_ms: number
}

/** 携帯の値と検算を、どちらの端末の鍵で送るか */
export type PhoneTenkoKey = 'kiosk' | 'bp' | 'seat'

/**
 * 携帯の値と検算の送り方。どちらも**端末の鍵だけの口** (ログインの鍵では auth-worker が通さない)。
 * - `kiosk`: scope は測定と同じ — 管理者のログインが残った点呼端末でも、端末の鍵を先に使う
 * - `bp`: 血圧測定台の鍵 (その鍵の無い画面ではキオスクの鍵)。選び方は `kiosk` と同じ
 * - `seat`: 運行管理者席の鍵。ログインが残っていても席の鍵で送り、取れなければほかの鍵へ落とさず投げる
 */
async function phoneTenkoRequest<T>(path: string, options: RequestInit, key: PhoneTenkoKey): Promise<T> {
  if (key !== 'seat') return request<T>(path, options, key === 'bp' ? 'measurement-bp' : 'measurement')
  const seatJwt = await getManagerDeviceJwt?.()
  if (!seatJwt) throw new Error(MANAGER_DEVICE_AUTH_FAILED_MESSAGE)
  return proxyRequest<T>(path, seatJwt, withTimeout(options))
}

/** いまの分から 5 分ぶんの値 */
export async function getPhoneTenkoValues(key: PhoneTenkoKey = 'kiosk'): Promise<{ now_ms: number, values: PhoneTenkoValue[] }> {
  return phoneTenkoRequest('/api/phone-tenko/values', {}, key)
}

export interface PhoneTenkoPerson {
  employee_id: string
  name: string
  nfc_id: string | null
  /** 携帯の見分けの印 (16 進 16 桁)。同じ携帯なら要求をまたいで同じ。携帯の ID ではない */
  handle: string
  /** サーバーが開いた状態 (bit7 = 画面オン、bit0-6 = 電池 %)。記録にだけ使う。古いサーバーは返さない */
  status?: number
}

/**
 * 携帯の答えの検算 (1 回 100 件まで)。通った分だけ、送った順の番号 `index` 付きで返る。
 * `cardId` = 一緒に読めた、台帳に無いカード。答えが 1 つだけ通れば、サーバーがその携帯の中のカードとして覚える
 * (次からの照会は `isPhoneCardResponse`。携帯の登録を消すと忘れる)
 */
export async function verifyPhoneTenkoAnswers(
  answers: { value: string, status: number, nonce: string, mac: string }[],
  cardId?: string,
  key: PhoneTenkoKey = 'kiosk',
): Promise<(PhoneTenkoPerson & { index: number })[]> {
  return (await phoneTenkoRequest<{ results: (PhoneTenkoPerson & { index: number })[] }>('/api/phone-tenko/verify', {
    method: 'POST',
    body: JSON.stringify({ answers, card_id: cardId }),
  }, key)).results
}

// テナント認証付きAPI
export async function listDevices(scope: RequestTokenScope = 'default'): Promise<Device[]> {
  return request<Device[]>('/api/devices', {}, scope)
}

export async function listPendingDeviceRegistrations(scope: RequestTokenScope = 'default'): Promise<DeviceRegistrationRequest[]> {
  return request<DeviceRegistrationRequest[]>('/api/devices/pending', {}, scope)
}

export async function createDeviceUrlToken(deviceName?: string, opts?: { is_device_owner?: boolean; is_dev_device?: boolean }): Promise<CreateTokenResponse> {
  return request<CreateTokenResponse>('/api/devices/register/create-token', {
    method: 'POST',
    body: JSON.stringify({ device_name: deviceName, ...opts }),
  })
}

export async function createPermanentQr(deviceName?: string, opts?: { is_device_owner?: boolean; is_dev_device?: boolean }): Promise<CreatePermanentQrResponse> {
  return request<CreatePermanentQrResponse>('/api/devices/register/create-permanent-qr', {
    method: 'POST',
    body: JSON.stringify({ device_name: deviceName, ...opts }),
  })
}

export async function createDeviceOwnerToken(deviceName?: string, opts?: { is_dev_device?: boolean }): Promise<CreatePermanentQrResponse> {
  return request<CreatePermanentQrResponse>('/api/devices/register/create-device-owner-token', {
    method: 'POST',
    body: JSON.stringify({ device_name: deviceName, ...opts }),
  })
}

export async function approveDevice(id: string, deviceName?: string): Promise<ApproveDeviceResponse> {
  return request<ApproveDeviceResponse>(`/api/devices/approve/${id}`, {
    method: 'POST',
    body: JSON.stringify({ device_name: deviceName }),
  })
}

export async function approveDeviceByCode(code: string): Promise<ApproveDeviceResponse> {
  return request<ApproveDeviceResponse>(`/api/devices/approve-by-code/${code}`, {
    method: 'POST',
  })
}

export async function rejectDevice(id: string): Promise<void> {
  return request<void>(`/api/devices/reject/${id}`, { method: 'POST' })
}

export async function disableDevice(id: string): Promise<void> {
  return request<void>(`/api/devices/disable/${id}`, { method: 'POST' })
}

export async function enableDevice(id: string): Promise<void> {
  return request<void>(`/api/devices/enable/${id}`, { method: 'POST' })
}

export async function deleteDevice(id: string): Promise<void> {
  return request<void>(`/api/devices/${id}`, { method: 'DELETE' })
}

// --- 再認証 (re-pair、Refs rust-alc-api#495) ---

// 管理者: 対象端末に時限 window を開ける (admin JWT 必須、テナント認証付き API)
export async function authorizeRepair(id: string, resetBinding = false): Promise<AuthorizeRepairResponse> {
  return request<AuthorizeRepairResponse>(`/api/devices/${id}/authorize-repair`, {
    method: 'POST',
    body: JSON.stringify({ reset_binding: resetBinding }),
  })
}

// 端末: window 内で device credential を再取得 (認証不要、public ingest 経路)
export async function rePairDevice(data: RePairRequest): Promise<RePairResponse> {
  return publicIngestRequest<RePairResponse>('/api/devices/re-pair', {
    method: 'POST',
    body: JSON.stringify(data),
  })
}

export async function getDeviceSettings(
  deviceId: string,
  settingsToken?: string | null,
): Promise<DeviceSettingsResponse> {
  // 承認時に発行された device 保有 token を X-Device-Token で送る (Refs rust-alc-api#388)。
  // 未発行の旧端末は従来どおりヘッダ無しで呼べる (backend 側が移行期互換)
  const options: RequestInit = settingsToken
    ? { headers: { 'X-Device-Token': settingsToken } }
    : {}
  return request<DeviceSettingsResponse>(`/api/devices/settings/${deviceId}`, options)
}

export async function updateDeviceCallSettings(
  id: string,
  callEnabled: boolean,
  callSchedule?: CallSchedule | null,
  alwaysOn?: boolean,
  bpEnabled?: boolean,
  seatAlarmEnabled?: boolean,
): Promise<void> {
  // always_on / bp_enabled / seat_alarm_enabled は省略すると backend 側の COALESCE で現在値が保たれる
  // (rust-alc-api#642)。呼び元が触らない項目は渡さないこと。
  const body: Record<string, unknown> = { call_enabled: callEnabled, call_schedule: callSchedule }
  if (alwaysOn !== undefined) body.always_on = alwaysOn
  if (bpEnabled !== undefined) body.bp_enabled = bpEnabled
  if (seatAlarmEnabled !== undefined) body.seat_alarm_enabled = seatAlarmEnabled
  return request<void>(`/api/devices/${id}/call-settings`, {
    method: 'PUT',
    body: JSON.stringify(body),
  })
}

export async function updateDeviceLastLogin(
  deviceId: string,
  employeeId: string,
  employeeName: string,
  employeeRole: string[],
): Promise<void> {
  return request<void>('/api/devices/update-last-login', {
    method: 'PUT',
    body: JSON.stringify({ device_id: deviceId, employee_id: employeeId, employee_name: employeeName, employee_role: employeeRole }),
  })
}

export async function testFcmNotification(id: string): Promise<{ success: boolean; error?: string }> {
  return request<{ success: boolean; error?: string }>(`/api/devices/${id}/test-fcm`, {
    method: 'POST',
  })
}

/** その 1 台だけで席の警報を鳴らす (Refs ippoan/alc-app#1340) */
export async function testSeatAlarm(id: string): Promise<{ success: boolean; error?: string }> {
  return request<{ success: boolean; error?: string }>(`/api/devices/${id}/seat-alarm-test`, { method: 'POST' })
}

/** テナントの携帯で鳴っている席の警報を全部止める */
export async function stopSeatAlarms(): Promise<{ sent: number; errors: number }> {
  return request<{ sent: number; errors: number }>('/api/devices/seat-alarm-stop', { method: 'POST' })
}

/** 席の警報と IT点呼の呼び出しを送った記録 (新しい順に、それぞれ 50 件まで) */
export async function listSeatAlarmDeliveries(): Promise<SeatAlarmDelivery[]> {
  const { deliveries } = await request<{ deliveries: SeatAlarmDelivery[] }>('/api/devices/seat-alarm-deliveries?limit=50')
  return deliveries
}

export interface TestFcmAllResult {
  device_id: string
  device_name: string
  success: boolean
  error?: string
}

export async function testFcmAll(): Promise<{ sent: number; skipped: number; errors: number; results: TestFcmAllResult[] }> {
  return request(`/api/devices/test-fcm-all`, { method: 'POST' })
}

export interface TriggerUpdateResult {
  sent: number
  skipped: number
  already_updated: number
  errors: number
  results: TestFcmAllResult[]
}

export async function triggerUpdate(opts?: { device_ids?: string[]; dev_only?: boolean }): Promise<TriggerUpdateResult> {
  return request(`/api/devices/trigger-update`, { method: 'POST', body: JSON.stringify(opts ?? {}) })
}

// --- 携行品 ---

import type { CarryingItem, CreateCarryingItem, UpdateCarryingItem, CarryingItemCheckInput, DriverInfo } from '~/types'

export async function getCarryingItems(scope: RequestTokenScope = 'default'): Promise<CarryingItem[]> {
  return request('/api/carrying-items', {}, scope)
}

export async function createCarryingItem(data: CreateCarryingItem): Promise<CarryingItem> {
  return request('/api/carrying-items', { method: 'POST', body: JSON.stringify(data) })
}

export async function updateCarryingItem(id: string, data: UpdateCarryingItem): Promise<CarryingItem> {
  return request(`/api/carrying-items/${id}`, { method: 'PUT', body: JSON.stringify(data) })
}

export async function deleteCarryingItem(id: string): Promise<void> {
  return request(`/api/carrying-items/${id}`, { method: 'DELETE' })
}

export async function submitCarryingItemChecks(sessionId: string, checks: CarryingItemCheckInput[]): Promise<any> {
  return request(`/api/tenko/sessions/${sessionId}/carrying-items`, {
    method: 'PUT',
    body: JSON.stringify({ checks }),
  })
}

// --- 運転者情報 ---

export async function getDriverInfo(employeeId: string, scope: RequestTokenScope = 'default'): Promise<DriverInfo> {
  return request(`/api/tenko/driver-info/${employeeId}`, {}, scope)
}

// --- 労働時間 (dtako) ---

import type { DtakoDriver, DtakoDailyHoursResponse } from '~/types'

export async function getDtakoDrivers(scope: RequestTokenScope = 'default'): Promise<DtakoDriver[]> {
  return request('/api/drivers', {}, scope)
}

export async function getDtakoDailyHours(filter: {
  driver_id?: string
  date_from?: string
  date_to?: string
  page?: number
  per_page?: number
}, scope: RequestTokenScope = 'default'): Promise<DtakoDailyHoursResponse> {
  return request(`/api/daily-hours${toParams(filter)}`, {}, scope)
}

// --- 車両分類 ---

export async function getVehicleCategories(scope: RequestTokenScope = 'default'): Promise<VehicleCategories> {
  return request<VehicleCategories>('/api/car-inspections/vehicle-categories', {}, scope)
}

/**
 * 電子車検証の管理番号 / 車両 ID で車検期限を照合する (運行者端末の vehicle 段、
 * Refs ippoan/alc-app-s3#110)。**番号を URL (request log) に載せないよう POST**。
 * 404 (未配備) / 403 (kiosk 未許可) / 405 (D が A より先に出た) / ネットワークエラーの
 * どれでも警告を出さず点呼を進めたいので、ここで吸収して null を返す。番号は console に
 * 出さない (simplify-reviewer の検査点)
 */
export async function lookupCarInspection(certNo?: string, carId?: string): Promise<CarInspectionLookupResponse | null> {
  if (!certNo && !carId) return null
  try {
    return await request<CarInspectionLookupResponse>('/api/car-inspections/lookup', {
      method: 'POST',
      body: JSON.stringify({ cert_no: certNo, car_id: carId }),
    })
  } catch {
    console.warn('[CarInspection] lookup failed (警告なしで点呼を進める)')
    return null
  }
}

// --- 日常健康状態 ---

export async function getDailyHealthStatus(date?: string): Promise<DailyHealthResponse> {
  const params = date ? toParams({ date }) : ''
  return request<DailyHealthResponse>(`/api/tenko/daily-health-status${params}`)
}

// --- 指導監督の記録 ---

export async function listGuidanceRecords(filter: {
  employee_id?: string
  guidance_type?: string
  date_from?: string
  date_to?: string
  page?: number
  per_page?: number
} = {}): Promise<GuidanceRecordsResponse> {
  return request<GuidanceRecordsResponse>(`/api/guidance-records${toParams(filter)}`)
}

export async function createGuidanceRecord(data: CreateGuidanceRecord): Promise<GuidanceRecord> {
  return request<GuidanceRecord>('/api/guidance-records', {
    method: 'POST',
    body: JSON.stringify(data),
  })
}

export async function deleteGuidanceRecord(id: string): Promise<void> {
  await request<void>(`/api/guidance-records/${id}`, { method: 'DELETE' })
}

export async function uploadGuidanceAttachment(recordId: string, file: File): Promise<GuidanceRecordAttachment> {
  // FormData 構築前に未初期化を fail-fast する。Node の undici FormData は append 値の
  // 型検証が厳格 (Node 24 で File を弾くケースあり) なので、proxyRawFetch まで進めると
  // 'API 未初期化' ではなく append エラーで落ちる。proxyRawFetch fallback と同じ条件。
  if (!apiBase && !getAccessToken?.() && !getKioskDeviceJwt) throw new Error('API 未初期化')
  const formData = new FormData()
  formData.append('file', file, file.name)
  const res = await proxyRawFetch(`/api/guidance-records/${recordId}/attachments`, {
    method: 'POST',
    body: formData,
  }, UPLOAD_FETCH_TIMEOUT_MS)
  if (!res.ok) throw new Error(`Upload failed: ${res.status}`)
  return res.json()
}

export async function deleteGuidanceAttachment(recordId: string, attachmentId: string): Promise<void> {
  await request<void>(`/api/guidance-records/${recordId}/attachments/${attachmentId}`, { method: 'DELETE' })
}

// --- 伝達事項 ---

export async function listCommunicationItems(filter: {
  is_active?: boolean
  target_employee_id?: string
  page?: number
  per_page?: number
} = {}): Promise<CommunicationItemsResponse> {
  return request<CommunicationItemsResponse>(`/api/communication-items${toParams(filter)}`)
}

export async function getActiveCommunicationItems(targetEmployeeId?: string): Promise<CommunicationItem[]> {
  const params = targetEmployeeId ? toParams({ target_employee_id: targetEmployeeId }) : ''
  return request<CommunicationItem[]>(`/api/communication-items/active${params}`)
}

export async function createCommunicationItem(data: CreateCommunicationItem): Promise<CommunicationItem> {
  return request<CommunicationItem>('/api/communication-items', {
    method: 'POST',
    body: JSON.stringify(data),
  })
}

export async function updateCommunicationItem(id: string, data: Partial<CommunicationItem>): Promise<CommunicationItem> {
  return request<CommunicationItem>(`/api/communication-items/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  })
}

export async function deleteCommunicationItem(id: string): Promise<void> {
  await request<void>(`/api/communication-items/${id}`, { method: 'DELETE' })
}

// --- Hub measurements (CoreS3 統合ハブ、Refs ippoan/rust-alc-api#592) ---

/**
 * CoreS3 ハブ測定の一覧。並びは `created_at DESC` 固定。
 *
 * `from` / `to` は `created_at` に対する閉区間 (端末計時 `recorded_at` は時計未同期で
 * null になり得るため基準に使わない)。`limit` は backend が 1〜200 に clamp し、
 * 実際に適用された値がレスポンスの `limit` に入る。総件数は返らないので、
 * 次ページの有無は `has_more` を見る。
 */
export async function listHubMeasurements(filter: {
  device_id?: string
  kind?: string
  from?: string
  to?: string
  /** 点呼の営業所に所属する機体の鍵の行だけにする */
  office_id?: string
  /** この kind を除く (点呼の画面が打刻を外す。除いた後の件数が total に入る) */
  exclude_kind?: string
  /** true なら limit・offset を 1 回の点呼の数で数え、その点呼の測定を全部返す */
  per_session?: boolean
  limit?: number
  offset?: number
} = {}, scope: RequestTokenScope = 'default'): Promise<HubMeasurementsResponse> {
  return request<HubMeasurementsResponse>(`/api/hub/measurements${toParams(filter)}`, {}, scope)
}

// --- 拠点カメラの録画 (Refs ippoan/alc-cam#2) ---
// 口は alc-cam の Worker (auth-worker の /api/cam-clips/ → Service Binding)。admin JWT で same-origin proxy 経由

export async function listCamClipsCameras(): Promise<CamClipsCameraList> {
  return request<CamClipsCameraList>('/api/cam-clips/cameras', {}, 'admin')
}

/**
 * 遠隔点呼の管理者画面向けのカメラ一覧 (読み取りだけ)。予定の口と同じく運行管理者席の鍵
 * (`device-tenko-manager`) で送る (管理者ログインがあればそちら)。返るのは id・name・device_ids だけ
 */
export async function listCamClipsCamerasForTenko(): Promise<CamClipsCameraSummaryList> {
  return request<CamClipsCameraSummaryList>('/api/cam-clips/cameras', {}, 'manager-device')
}

export async function createCamClipsCamera(body: CamClipsCreateBody): Promise<CamClipsCamera> {
  return request<CamClipsCamera>('/api/cam-clips/cameras', { method: 'POST', body: JSON.stringify(body) }, 'admin')
}

export async function updateCamClipsCamera(id: string, body: CamClipsPatchBody): Promise<CamClipsCamera> {
  return request<CamClipsCamera>(`/api/cam-clips/cameras/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  }, 'admin')
}

export async function listCamClipsDeviceCandidates(days = 30): Promise<CamClipsDeviceCandidate[]> {
  return request<CamClipsDeviceCandidate[]>(`/api/cam-clips/device-candidates?days=${days}`, {}, 'admin')
}

/**
 * 管理画面「端末の鍵の状態」タブ。どの鍵で記録が来ているかを端末ごとに数えた結果 (設計書 §7.2)。
 * 口は alc-cam ingest の `GET /device-key-status` (候補と同じく `/api/cam-clips/` の経路)。管理者だけ
 */
export async function getDeviceKeyStatus(days = 7): Promise<DeviceKeyStatus> {
  return request<DeviceKeyStatus>(`/api/cam-clips/device-key-status?days=${days}`, {}, 'admin')
}

/**
 * 録画タブの端末候補に出す機体の鍵 (CoreS3・Vein Station・測定台の ATOM S3。拠点 PC の拡張に渡す cam-host の鍵の元)。管理者の token が要る
 * (LINE WORKS でログインした運行管理者には `names` だけが返り、`keys` は空・`seats` は無い)。
 * 中身は auth-worker の鍵の一覧 (`server/api/cam-host-keys.get.ts` が中継する)。
 * `keys` = 担当付けの候補 (kiosk だけ) / `names` = 名前付け用 (全用途・失効済み)
 */
export async function listCamHostKeys(): Promise<{ keys: CamHostKey[], names?: KnownDeviceName[], seats?: TestCallSeat[] }> {
  const jwt = getAccessToken?.()
  if (!jwt) throw new Error('ログインが必要です')
  return bearerRequest<{ keys: CamHostKey[], names?: KnownDeviceName[], seats?: TestCallSeat[] }>('/api/cam-host-keys', jwt, { method: 'GET' })
}

/**
 * カメラ 1 台の、JST の暦日 (`YYYY-MM-DD`) 1 日ぶんのイベントと自動切り出しの結果 (時刻順)。
 * 運行管理者の画面は `'manager-device'` で送る (管理者ログインが無い席は席の鍵。ingest は席の鍵に一覧と再生だけを許す)
 */
export async function listCamClipsEvents(
  cameraId: string,
  date: string,
  scope: 'admin' | 'manager-device' = 'admin',
): Promise<CamClipsEvent[]> {
  return request<CamClipsEvent[]>(
    `/api/cam-clips/events?camera_id=${encodeURIComponent(cameraId)}&date=${encodeURIComponent(date)}`, {}, scope,
  )
}

/**
 * 切り出し 1 本 (`key` = `clips/<tenant>/<camera_id>/<開始>_<終了>.mp4`) を席の鍵で取り、object URL にする。
 * `<video src>` は Bearer を付けられないので、管理者ログインの無い運行管理者席はこちらで再生する。
 * 取り終えるまで再生できないので上限は UPLOAD と同じ 120 秒。取れなければ null。使い終えたら revokeObjectURL する
 */
export async function fetchCamClip(key: string, scope: RequestTokenScope = 'manager-device'): Promise<string | null> {
  return fetchObjectUrl(`/api/cam-clips/${key}`, scope, UPLOAD_FETCH_TIMEOUT_MS)
}

/**
 * 点呼 1 件の本人確認 (指静脈の照合) と、そのときの監視カメラの切り出し (自己点検表 ト①。Refs ippoan/alc-app#720)。
 * 口は alc-cam ingest の `GET /tenko-identity?session_id=`。点呼の詳細 (遠隔点呼モニター) から `'tenko-monitor'` で引く
 */
export async function listTenkoIdentityClips(
  sessionId: string,
  scope: RequestTokenScope = 'tenko-monitor',
): Promise<TenkoIdentityClips[]> {
  return request<TenkoIdentityClips[]>(
    `/api/cam-clips/tenko-identity?session_id=${encodeURIComponent(sessionId)}`, {}, scope,
  )
}

/** 手動の切り出し。カメラから元ファイルを取り込むので、通常の 30 秒では足りない (上限は UPLOAD と同じ 120 秒) */
export async function createCamClipsClip(body: { camera_id: string, from: string, to: string }): Promise<CamClipsClip> {
  return request<CamClipsClip>('/api/cam-clips/clips', {
    method: 'POST',
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(UPLOAD_FETCH_TIMEOUT_MS),
  }, 'admin')
}

/**
 * 自動切り出し (cron と同じもの) を手動で回す。SD から取り込むので上限は手動の切り出しと同じ 120 秒。
 * `date` (JST の `YYYY-MM-DD`) を渡すとその 1 日を切る。省くと直近 24 時間 (Refs ippoan/alc-cam#35)
 */
export async function runCamClipsAuto(cameraId: string, date?: string): Promise<CamClipsAutoRun> {
  return request<CamClipsAutoRun>('/api/cam-clips/auto-run', {
    method: 'POST',
    body: JSON.stringify(date ? { camera_id: cameraId, date } : { camera_id: cameraId }),
    signal: AbortSignal.timeout(UPLOAD_FETCH_TIMEOUT_MS),
  }, 'admin')
}

// ============ 会社の携帯の台帳と対処の記録 (「スマホの画面を共有」) ============

export interface ApiCompanyPhone {
  id: string
  phone_number: string | null
  model: string
  os_version: string
  build: string
  manager_version: string
  redirect_set: boolean
  wifi_connected: boolean
  first_connected_at: string
  last_connected_at: string
}

export interface ApiCompanyPhoneEvent {
  id: string
  kind: 'connected' | 'os_updated' | 'manager_updated' | 'redirect_set' | 'wifi_connected' | 'synced' | 'debugging_off' | 'memo'
  before_value: string | null
  after_value: string | null
  detail: string | null
  created_at: string
}

export interface CompanyPhoneReport {
  /** 携帯の製造番号の SHA-256 (hex)。製造番号そのものは送らない */
  device_key: string
  phone_number: string | null
  model: string
  os_version: string
  build: string
  manager_version: string
  redirect_set: boolean
  wifi_connected: boolean
  /** つないだ直後の 1 回だけ true */
  connected: boolean
}

let getPhoneShareKey: (() => string | null) | null = null
/** 「スマホの画面を共有」の一時鍵の出どころ (`usePhoneShareKey`) */
export function setPhoneShareKeyGetter(get: () => string | null): void {
  getPhoneShareKey = get
}

/** つないだ 1 台の読み書き。一時鍵があればそれで (機体の USB を抜いていて、端末の鍵が無いため)、無ければ今までの鍵で送る */
async function phoneShareRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const key = getPhoneShareKey?.()
  return key ? await proxyRequest<T>(path, key, withTimeout(init)) : await request<T>(path, init)
}

/** 携帯の今の状態を書く。版の変化などはサーバーが前回と比べて記録する */
export async function reportCompanyPhone(body: CompanyPhoneReport): Promise<ApiCompanyPhone> {
  return phoneShareRequest<ApiCompanyPhone>('/api/company-phones', { method: 'POST', body: JSON.stringify(body) })
}

export async function listCompanyPhoneEvents(id: string, scope: 'default' | 'admin' = 'default'): Promise<ApiCompanyPhoneEvent[]> {
  const path = `/api/company-phones/${encodeURIComponent(id)}/events`
  return scope === 'admin' ? request<ApiCompanyPhoneEvent[]>(path, {}, scope) : phoneShareRequest<ApiCompanyPhoneEvent[]>(path)
}

export async function addCompanyPhoneEvent(id: string, kind: 'synced' | 'debugging_off' | 'memo', detail?: string): Promise<void> {
  await phoneShareRequest<void>(`/api/company-phones/${encodeURIComponent(id)}/events`, {
    method: 'POST',
    body: JSON.stringify({ kind, detail: detail ?? null }),
  })
}

/** 電話番号が並ぶので、ログインした管理画面だけ (端末の鍵では開けない) */
export async function listCompanyPhones(): Promise<ApiCompanyPhone[]> {
  return request<ApiCompanyPhone[]>('/api/company-phones', {}, 'admin')
}
