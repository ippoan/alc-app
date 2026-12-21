/**
 * CoreS3 と指静脈端末 (Vein Station) のファームを管理者の画面から 1 台ずつ更新する
 * (Refs ippoan/alc-app#403, ippoan/alc-app-s3#352) の
 * 純粋ロジック。副作用 (introspect / fetch) は server/api/firmware/* と
 * server/utils/introspect-route.ts。
 *
 * 登場する相手は 2 つ:
 * - cf-alc-recorder … キオスクからの報告の保存 (`ota-report`)・一覧 (`ota-status`)・
 *   キオスクへの更新の合図 (`serial-ota`)
 * - auth-worker … 端末の登録簿 (`/internal/device-labels`。未失効の端末とそのラベル)
 *
 * どちらも `Authorization: <INTERNAL_SHARED_SECRET>` の生の値で叩く (Bearer を付けない)。
 *
 * ★ tenant_id は auth-worker introspect の結果だけを使う。
 * ★ 報告の中身の検査 (key の選別・値の形) はここに写さない — recorder の
 *   `parseOtaReport` 1 か所が持つ。
 */
import type { Forward, IntrospectClaims } from './print-relay'
import { RECORDER_BASE } from './print-relay'
import { PUNCH_DEVICE_ROLES } from './timecard-relay'

const AUTH_WORKER_BASE = 'https://auth-worker.internal'

/** 一覧を見る・更新を指示してよい利用者の role。 */
const FIRMWARE_ADMIN_ROLE = 'admin'

/**
 * 報告の `kind` → 更新の合図の target (Refs ippoan/alc-app-s3#352)。
 * **target は呼び元から受け取らない** — 更新する端末の最後の報告の `kind` から引く。
 * - `cores3` … キオスクが USB で繋いだ CoreS3
 * - `timecard` … キオスクが USB で繋いだ指静脈端末 (Vein Station。機体の FLAVOR で中身を引き分ける)
 */
const FIRMWARE_KIND_TARGETS: Readonly<Record<string, string>> = {
  cores3: 'cores3',
  timecard: 'timecard-station',
}

/** 鍵で取った端末の token の `sub` (`alarm:<鍵の指紋 16 hex>`、auth-worker の device-alarm-token) */
const ALARM_SUB_RE = /^alarm:([0-9a-f]{16})$/

/** 端末の id の形 (recorder の検査と同じ: 英数字 `-` `_` の 1〜64 文字)。 */
const FIRMWARE_DEVICE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/

export type FirmwareAccess =
  | { ok: true, tenantId: string }
  | { ok: false, status: 401 | 403, message: string }

/**
 * 指静脈端末 (kind `timecard`) の版を報告してよい端末の role (Refs ippoan/alc-app-s3#352)。
 * キオスクの鍵に加えて、**運行管理者席の鍵** (`device-tenko-manager`。席の Vein Base は
 * 「運行管理者席」の用途で登録され、キオスクの鍵は取れない) も通す。CoreS3 の報告はキオスクだけ
 */
export const VEIN_FIRMWARE_REPORT_ROLES: ReadonlySet<string> = new Set([...PUNCH_DEVICE_ROLES, 'device-tenko-manager'])

/**
 * 報告を送ってよいか (pure)。**端末の token だけ** — 既定はキオスクの端末 (`roles` で広げる)。
 *
 * 利用者の token (admin / member / viewer) を通さないのは、報告が「この端末に
 * 繋がっている機体の状態」で、利用者の画面からは作れないものだから
 * (`decideTimecardPunchAccess` は利用者を通すので流用しない)。
 */
export function decideFirmwareReportAccess(
  claims: IntrospectClaims,
  roles: ReadonlySet<string> = PUNCH_DEVICE_ROLES,
): FirmwareAccess {
  if (!claims.active || !claims.tenant_id) {
    return { ok: false, status: 401, message: 'token が無効です' }
  }
  if (typeof claims.role !== 'string' || !roles.has(claims.role)) {
    return { ok: false, status: 403, message: 'この端末からは報告できません' }
  }
  return { ok: true, tenantId: claims.tenant_id }
}

/** 一覧を見る・更新を指示してよいか (pure)。**利用者の admin だけ。** */
export function decideFirmwareAdminAccess(claims: IntrospectClaims): FirmwareAccess {
  if (!claims.active || !claims.tenant_id) {
    return { ok: false, status: 401, message: 'token が無効です' }
  }
  if (claims.role !== FIRMWARE_ADMIN_ROLE) {
    return { ok: false, status: 403, message: 'ファームの更新は管理者のみ実行できます' }
  }
  return { ok: true, tenantId: claims.tenant_id }
}

export function isFirmwareDeviceId(v: unknown): v is string {
  return typeof v === 'string' && FIRMWARE_DEVICE_ID_RE.test(v)
}

/** 報告で受け付ける `kind` か */
export function isFirmwareKind(v: unknown): v is keyof typeof FIRMWARE_KIND_TARGETS {
  return typeof v === 'string' && Object.hasOwn(FIRMWARE_KIND_TARGETS, v)
}

/**
 * 端末の token の `sub` から recorder の端末の id を作る (pure)。
 * 鍵で取った token (`alarm:<16 hex>`) は `alarm-<16 hex>` (recorder の id の字種に `:` が無いため)、
 * それ以外は `sub` のまま。`keyed` は鍵で取った token か (登録簿 (devices) に行が無い)。
 * クライアントの宛先の見分け (`app/utils/kiosk-remote.ts` の `kioskDeviceIdFromSub`) と同じ決め方。
 */
export function deviceIdFromTokenSub(sub: unknown): { deviceId: unknown, keyed: boolean } {
  const fingerprint = typeof sub === 'string' ? ALARM_SUB_RE.exec(sub)?.[1] : undefined
  return fingerprint ? { deviceId: `alarm-${fingerprint}`, keyed: true } : { deviceId: sub, keyed: false }
}

/**
 * auth-worker の登録簿 (テナントの未失効の端末とラベル) への forward request を組む。
 * `all` = true で失効済みの鍵も返させる (`all=1`。名前を引くだけの画面用。照合には使わない)。
 */
export function buildDeviceLabelsForward(input: { sharedSecret: string, tenantId: string }, all = false): Forward {
  return {
    url: `${AUTH_WORKER_BASE}/internal/device-labels?tenant_id=${encodeURIComponent(input.tenantId)}${all ? '&all=1' : ''}`,
    init: { method: 'GET', headers: { Authorization: input.sharedSecret } },
  }
}

/**
 * auth-worker の登録簿の名前を変える `POST /internal/device-labels/rename` への forward request を組む
 * (Refs ippoan/alc-app-s3#352)。一覧と同じく shared secret の生の値で叩く。tenant は introspect の値。
 */
export function buildDeviceLabelRenameForward(input: { sharedSecret: string, tenantId: string, deviceId: string, label: string }): Forward {
  return {
    url: `${AUTH_WORKER_BASE}/internal/device-labels/rename`,
    init: {
      method: 'POST',
      headers: { Authorization: input.sharedSecret, 'Content-Type': 'application/json' },
      body: JSON.stringify({ tenant_id: input.tenantId, device_id: input.deviceId, label: input.label }),
    },
  }
}

/**
 * auth-worker の機体の鍵の名前を変える `POST /internal/alarm-keys/rename` への forward request を組む
 * (Refs ippoan/alc-app-s3#352)。{@link buildDeviceLabelRenameForward} と同じく shared secret の生の値で叩き、
 * tenant は introspect の値。cookie 版の `/device/setup/alarm-key/rename` は非 GET で Origin を検査するため、
 * Origin の無いサーバー間の転送では通らない。
 */
export function buildAlarmKeyRenameForward(input: { sharedSecret: string, tenantId: string, fingerprint: string, label: string }): Forward {
  return {
    url: `${AUTH_WORKER_BASE}/internal/alarm-keys/rename`,
    init: {
      method: 'POST',
      headers: { Authorization: input.sharedSecret, 'Content-Type': 'application/json' },
      body: JSON.stringify({ tenant_id: input.tenantId, fingerprint: input.fingerprint, label: input.label }),
    },
  }
}

/**
 * auth-worker の機体の鍵のプリンターの宛先を保存する `POST /internal/alarm-keys/printer` への forward request を組む
 * (Refs ippoan/alc-app#1191)。{@link buildAlarmKeyRenameForward} と同じく shared secret の生の値で叩き、
 * tenant は introspect の値。printer が null なら外す。sides・fit・auto・protocol を省くと変えない。
 * cookie 版の `/device/setup/alarm-keys/printer` は非 GET で Origin を検査するため、サーバー間の転送では通らない。
 */
export function buildAlarmKeyPrinterForward(
  input: { sharedSecret: string, tenantId: string, fingerprint: string, printer: string | null, sides?: string, fit?: boolean, auto?: boolean, protocol?: string },
): Forward {
  const { sharedSecret, tenantId, fingerprint, printer, sides, fit, auto, protocol } = input
  return {
    url: `${AUTH_WORKER_BASE}/internal/alarm-keys/printer`,
    init: {
      method: 'POST',
      headers: { Authorization: sharedSecret, 'Content-Type': 'application/json' },
      // 省いた欄は JSON.stringify が落とす (auth-worker は欄が無ければ変えない)
      body: JSON.stringify({ tenant_id: tenantId, fingerprint, printer, sides, fit, auto, protocol }),
    },
  }
}

/** 遠隔印刷の命令 (Refs ippoan/alc-app#1191)。**この 1 種類に固定する** — 端末は本番の鍵でもこの op は端末設定に関係なく受ける */
export const REMOTE_PRINT_OP = 'print_doc'

/**
 * 「拠点 PC で刷る」の body を読む (pure)。`device_id` は鍵の端末 ID (`alarm:<指紋>`) 1 台だけ、
 * `unko_no` は数字だけ 32 桁まで (theearth の運行NO は 22 桁。alc-dtako-worker・auth-worker と同じ)、`kind` は daily / etc、`label` (文書名に添える車両) は省略か 40 字までの文字列。
 * recorder の宛先は `alarm-<指紋>` (キオスクの購読が名乗る id。`utils/kiosk-remote.ts` の kioskDeviceIdFromSub と同じ)
 */
export function parseRemotePrintBody(body: unknown):
  | { ok: true, deviceId: string, args: { unko_no: string, kind: 'daily' | 'etc', label?: string } }
  | { ok: false, message: string } {
  const device = parseAlarmDeviceBody(body)
  if (!device.ok) return device
  const b = device.body
  if (typeof b.unko_no !== 'string' || !/^[0-9]{1,32}$/.test(b.unko_no)) return { ok: false, message: 'unko_no は数字です' }
  if (b.kind !== 'daily' && b.kind !== 'etc') return { ok: false, message: 'kind は daily か etc です' }
  if (b.label !== undefined && (typeof b.label !== 'string' || b.label.length > 40)) return { ok: false, message: 'label は 40 字までの文字列です' }
  const kind: 'daily' | 'etc' = b.kind
  const args = b.label === undefined ? { unko_no: b.unko_no, kind } : { unko_no: b.unko_no, kind, label: b.label }
  return { ok: true, deviceId: device.deviceId, args }
}

/**
 * 管理者が点呼端末 1 台へ出す命令の body の `device_id` を読む (pure)。鍵の端末 ID (`alarm:<指紋>`) 1 台だけ (`*` 不可)。
 * recorder の宛先は `alarm-<指紋>` (キオスクの購読が名乗る id。`utils/kiosk-remote.ts` の kioskDeviceIdFromSub と同じ)
 */
export function parseAlarmDeviceBody(body: unknown):
  | { ok: true, deviceId: string, body: Record<string, unknown> }
  | { ok: false, message: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, message: 'body がありません' }
  const b = body as Record<string, unknown>
  const m = typeof b.device_id === 'string' ? /^alarm:([0-9a-f]{16})$/.exec(b.device_id) : null
  if (!m) return { ok: false, message: '端末を 1 台選んでください' }
  return { ok: true, deviceId: `alarm-${m[1]}`, body: b }
}

/**
 * 「機種を調べる」の命令 (Refs ippoan/alc-app#1191)。**この 1 種類に固定する** — 端末は本番の鍵でもこの op は端末設定に関係なく受け、
 * 端末の保存済みのプリンターの機種を拡張に問い合わせるだけ (args は使わない)
 */
export const PRINTER_INFO_OP = 'printer_info'

/** 機種名の長さの上限 (形だけ見る。中身の判定は auth-worker) */
const PRINTER_MODEL_MAX = 200

/** 機種名の形 (空でない 200 字までの文字列) を見る (pure) */
export function isPrinterModel(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '' && value.length <= PRINTER_MODEL_MAX
}

/**
 * auth-worker の機種ごとの共有設定を読む `GET /internal/printer-models` への forward request (Refs ippoan/alc-app#1191)。
 * shared secret の生の値で叩き、tenant は introspect の値。応答は `{model, setting: {protocol, sides, fit, updated_at} | null}`
 */
export function buildPrinterModelGetForward(input: { sharedSecret: string, tenantId: string, model: string }): Forward {
  const q = new URLSearchParams({ tenant_id: input.tenantId, model: input.model })
  return {
    url: `${AUTH_WORKER_BASE}/internal/printer-models?${q}`,
    init: { method: 'GET', headers: { Authorization: input.sharedSecret } },
  }
}

/** 同じく書き換える `POST /internal/printer-models` への forward request。値の判定は auth-worker (400) */
export function buildPrinterModelSaveForward(input: {
  sharedSecret: string
  tenantId: string
  model: string
  protocol: string
  sides: string
  fit: boolean
}): Forward {
  const { sharedSecret, tenantId, model, protocol, sides, fit } = input
  return {
    url: `${AUTH_WORKER_BASE}/internal/printer-models`,
    init: {
      method: 'POST',
      headers: { 'Authorization': sharedSecret, 'Content-Type': 'application/json' },
      body: JSON.stringify({ tenant_id: tenantId, model, protocol, sides, fit }),
    },
  }
}

/** recorder `POST /tenants/:t/kiosk-command` への forward request (op は {@link REMOTE_PRINT_OP} 固定) */
export function buildRemotePrintForward(input: {
  sharedSecret: string
  tenantId: string
  deviceId: string
  args: Record<string, unknown>
}): Forward {
  return {
    url: recorderTenantUrl(input.tenantId, 'kiosk-command'),
    init: {
      method: 'POST',
      headers: { 'Authorization': input.sharedSecret, 'Content-Type': 'application/json' },
      body: JSON.stringify({ device_id: input.deviceId, op: REMOTE_PRINT_OP, args: input.args }),
    },
  }
}

/**
 * auth-worker の機体の鍵 1 本の名前を読む `GET /internal/alarm-keys/label` への forward request を組む
 * (Refs ippoan/alc-app-s3#352。右下の版の表示が「自分の端末の名前だけ」を読む口 `/api/device-name` 用)。
 * shared secret の生の値で叩き、tenant は introspect の値。応答は `{fingerprint, label, revoked}` / 404。
 */
export function buildAlarmKeyLabelForward(input: { sharedSecret: string, tenantId: string, fingerprint: string }): Forward {
  const q = new URLSearchParams({ tenant_id: input.tenantId, fingerprint: input.fingerprint })
  return {
    url: `${AUTH_WORKER_BASE}/internal/alarm-keys/label?${q}`,
    init: { method: 'GET', headers: { Authorization: input.sharedSecret } },
  }
}

/**
 * 端末の名前を 1 台ぶん読んでよい token の role (Refs ippoan/alc-app-s3#352)。
 * 版の報告と同じ端末の token (キオスク・運行管理者席) に、管理者を足したもの。一覧全体は管理者だけのまま
 */
export const DEVICE_NAME_READ_ROLES: ReadonlySet<string> = new Set([...VEIN_FIRMWARE_REPORT_ROLES, FIRMWARE_ADMIN_ROLE])

/**
 * `/internal/alarm-keys/label` の 200 の本文から表示名を作る (pure)。失効は「 (失効)」付き
 * (画面の `keyDeviceLabel` と同じ表記)。label が無い・形違いは null
 */
export function alarmKeyLabelName(json: unknown): string | null {
  const j = json as { label?: unknown, revoked?: unknown } | null | undefined
  if (typeof j?.label !== 'string' || !j.label) return null
  return j.revoked === true ? `${j.label} (失効)` : j.label
}

/** 端末の名前の最大文字数 (auth-worker の検査と揃える) */
export const DEVICE_LABEL_MAX = 64

/**
 * 端末の新しい名前 (pure): 前後の空白を落として 1〜{@link DEVICE_LABEL_MAX} 字。だめなら null。
 * 字数は UTF-16 の長さで数える (入力欄の maxlength と同じ。code point で数える相手より緩くならない)。
 */
export function normalizeDeviceLabel(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const label = v.trim()
  return label.length >= 1 && label.length <= DEVICE_LABEL_MAX ? label : null
}

/**
 * 名前を変える相手を device_id から決める (pure)。
 * - `alarm-<16 hex>` / `alarm:<16 hex>` … 機体の鍵 (指紋を返す)
 * - `alarm-` / `alarm:` で始まるが指紋の形でない … null (400)
 * - それ以外 … 登録簿の端末 (英数字 `-` `_` の 1〜64 字)。形が違えば null
 */
export function renameTargetOf(deviceId: unknown): { kind: 'key', fingerprint: string } | { kind: 'registry', deviceId: string } | null {
  if (typeof deviceId !== 'string') return null
  const m = /^alarm[-:](.*)$/.exec(deviceId)
  if (m) return /^[0-9a-f]{16}$/.test(m[1]!) ? { kind: 'key', fingerprint: m[1]! } : null
  return isFirmwareDeviceId(deviceId) ? { kind: 'registry', deviceId } : null
}

/**
 * 登録簿の応答 `{devices:[{device_id, label}]}` を `device_id → label` にする。
 * 形が違えば null (呼び元が「取れなかった」と区別できるように、空の Map にしない)。
 */
export function parseDeviceLabels(json: unknown): Map<string, string | null> | null {
  const rows = parseDeviceLabelRows(json)
  return rows && new Map(rows.map(r => [r.device_id, r.label]))
}

export interface DeviceLabelRow {
  device_id: string
  label: string | null
  /** 失効済みの鍵 (`all=1` のときだけ返る。無ければ false) */
  revoked: boolean
}

/** {@link parseDeviceLabels} の行のまま版。形が違えば null。 */
export function parseDeviceLabelRows(json: unknown): DeviceLabelRow[] | null {
  const devices = (json as { devices?: unknown } | null | undefined)?.devices
  if (!Array.isArray(devices)) return null
  const rows: DeviceLabelRow[] = []
  for (const d of devices as Array<{ device_id?: unknown, label?: unknown, revoked?: unknown } | null>) {
    if (typeof d?.device_id !== 'string') continue
    rows.push({ device_id: d.device_id, label: typeof d.label === 'string' ? d.label : null, revoked: d.revoked === true })
  }
  return rows
}

/**
 * 登録簿を引く。**取れなかったら (非 200・形違い・例外) null** — どう倒すかは呼び元が決める
 * (報告は fail-closed で 503、一覧はラベル無しで出す)。
 */
export async function loadDeviceLabelRows(
  authWorker: { fetch: typeof fetch },
  input: { sharedSecret: string, tenantId: string },
  all = false,
): Promise<DeviceLabelRow[] | null> {
  const fwd = buildDeviceLabelsForward(input, all)
  try {
    const res = await authWorker.fetch(fwd.url, fwd.init)
    if (res.status !== 200) return null
    return parseDeviceLabelRows(await res.json())
  }
  catch {
    return null
  }
}

/** {@link loadDeviceLabelRows} を `device_id → label` にしたもの。`all` の既定は false (照合の呼び元は変えない)。 */
export async function loadDeviceLabels(
  authWorker: { fetch: typeof fetch },
  input: { sharedSecret: string, tenantId: string },
  all = false,
): Promise<Map<string, string | null> | null> {
  const rows = await loadDeviceLabelRows(authWorker, input, all)
  return rows && new Map(rows.map(r => [r.device_id, r.label]))
}

function recorderTenantUrl(tenantId: string, leaf: string): string {
  return `${RECORDER_BASE}/tenants/${encodeURIComponent(tenantId)}/${leaf}`
}

/**
 * recorder `POST /tenants/:t/ota-report` への forward request を組む。
 * body はキオスクが送ってきた object をそのまま (選別と検査は recorder)。
 */
export function buildOtaReportForward(input: { sharedSecret: string, tenantId: string, report: unknown }): Forward {
  return {
    url: recorderTenantUrl(input.tenantId, 'ota-report'),
    init: {
      method: 'POST',
      headers: { Authorization: input.sharedSecret, 'Content-Type': 'application/json' },
      body: JSON.stringify(input.report),
    },
  }
}

/** recorder `GET /tenants/:t/ota-status` への forward request を組む。 */
export function buildOtaStatusForward(input: { sharedSecret: string, tenantId: string }): Forward {
  return {
    url: recorderTenantUrl(input.tenantId, 'ota-status'),
    init: { method: 'GET', headers: { Authorization: input.sharedSecret } },
  }
}

/**
 * recorder の一覧 `{devices:[…]}` から、指定した端末の最後の報告の `kind` に対応する
 * 更新の target を引く (pure)。報告が無い端末は `no_report`、知らない kind は `unknown_kind`。
 */
export function firmwareTargetForDevice(
  status: unknown,
  deviceId: string,
): { ok: true, target: string } | { ok: false, error: 'no_report' | 'unknown_kind' } {
  const devices = (status as { devices?: unknown } | null | undefined)?.devices
  const row = Array.isArray(devices)
    ? (devices as Array<{ device_id?: unknown, kind?: unknown } | null>).find(d => d?.device_id === deviceId)
    : undefined
  if (!row) return { ok: false, error: 'no_report' }
  return isFirmwareKind(row.kind) ? { ok: true, target: FIRMWARE_KIND_TARGETS[row.kind]! } : { ok: false, error: 'unknown_kind' }
}

/**
 * recorder `POST /tenants/:t/serial-ota` への forward request を組む。
 *
 * **`device_id` は必須。** recorder は device_id 無しを弾かないので、無しで送ると合図が
 * 端末の指定なしで全キオスクへ出る。`target` は {@link firmwareTargetForDevice} で引いたもの。
 */
export function buildSerialOtaForward(input: { sharedSecret: string, tenantId: string, deviceId: string, target: string }): Forward {
  return {
    url: recorderTenantUrl(input.tenantId, 'serial-ota'),
    init: {
      method: 'POST',
      headers: { Authorization: input.sharedSecret, 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: input.target, device_id: input.deviceId }),
    },
  }
}

/**
 * recorder の一覧 `{devices:[…]}` の各要素に `label` を足す。
 *
 * - `labels` が null (登録簿が取れなかった)、または Map に無い端末は `label: null`
 * - **recorder が省いた key は省いたまま** (null を足さない)
 * - `status` の形が違えば空の一覧
 */
export function mergeFirmwareDevices(
  status: unknown,
  labels: Map<string, string | null> | null,
): { devices: Array<Record<string, unknown>> } {
  const devices = (status as { devices?: unknown } | null | undefined)?.devices
  if (!Array.isArray(devices)) return { devices: [] }
  return {
    devices: devices
      .filter((d): d is Record<string, unknown> => !!d && typeof d === 'object' && !Array.isArray(d))
      .map(d => ({ ...d, label: labels?.get(d.device_id as string) ?? null })),
  }
}
