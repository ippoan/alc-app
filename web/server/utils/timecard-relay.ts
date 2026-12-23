/**
 * ブラウザ打刻の中継 (Refs ippoan/alc-app-s3#134) の純粋ロジック。
 * 副作用 (introspect / recorder への fetch) は server/api/timecard/punch.post.ts。
 *
 * # なぜ rust-alc-api を直に叩かないのか
 *
 * 打刻の更新通知 (`/watch-timecard` の `timecard_punch`) は cf-alc-recorder の
 * Durable Object が出している。ブラウザが rust-alc-api へ直行すると **その打刻
 * だけ合図が鳴らない** ので、「NFC 端末で打つと他の画面も更新されるのに、
 * ブラウザで打つと更新されない」という経路依存の挙動になる。
 * ⇒ ブラウザ → 同一オリジンの server route → RECORDER binding → DO、と通す。
 *
 * 同一オリジンにするのは CORS を増やさないため。recorder には
 * `Access-Control-*` も OPTIONS も無いので、ブラウザから直に叩くと
 * `Authorization` ヘッダーの preflight が通らない。
 *
 * ★ tenant_id / device_id は auth-worker introspect の結果だけを使う —
 * ブラウザからの body は `card_id` と `measurement_id` (下の `normalizeMeasurementId`)、
 * `card_kind` (下の `normalizeCardKind`) しか読まない。
 */
import type { Forward, IntrospectClaims } from './print-relay'
import { RECORDER_BASE } from './print-relay'

/**
 * 打刻を作ってよい **device** role の allowlist。キオスク端末だけ。
 *
 * `device-hub` / `device-print` / `device-gateway` を入れないのは、
 * それらの資格情報が盗まれても打刻を捏造できないようにするため
 * (cf-alc-recorder の `WATCHER_DEVICE_ROLES` と同じ範囲に揃えてある)。
 * **NFC タイムカード端末 (`device-timecard`) もここには要らない** — あちらは
 * WS の measurement 経路で打つ。
 */
export const PUNCH_DEVICE_ROLES: ReadonlySet<string> = new Set(['device-kiosk'])

/** device role の接頭辞 (auth-worker の role 命名規約)。 */
const DEVICE_ROLE_PREFIX = 'device-'

/**
 * ログイン利用者の打刻に使う device_id。
 *
 * 従来 rust 側 (`create_punch`) がキオスク UUID の無いブラウザ打刻に付けていた
 * 値と同じ文字列にしてある — 変えると打刻履歴の「端末」列が経路の切り替え前後で
 * 割れる。**端末 (auth-worker 発行の device_id) とは名前空間が衝突しない。**
 */
export const BROWSER_DEVICE_ID = 'browser'

export type TimecardPunchAccess =
  | { ok: true, tenantId: string, deviceId: string }
  | { ok: false, status: 401 | 403, message: string }

/**
 * introspect 結果から「打刻してよいか」と書き先 (tenant_id / device_id) を決める (pure)。
 *
 * - inactive / tenant_id 無し → 401
 * - device role で allowlist 外 (印刷ブリッジ / ハブ / GW) → 403
 * - キオスクの device JWT → device_id は `sub` (= auth-worker の device_id)。
 *   端末が打った打刻と同じ列に、どの端末で打ったかが残る
 * - 利用者の browser JWT → device_id は `browser` (従来と同じ)
 *
 * **role で user / device を見分けるだけで、user 側の role は問わない。**
 * 打刻は「自分のテナントに 1 行足す」だけの最小操作で、切り替え前は
 * `X-Tenant-ID` だけで通っていた経路 — ここで user role の allowlist を
 * 発明すると、名前を知らない role の利用者が現場で打てなくなる方が高くつく。
 */
export function decideTimecardPunchAccess(claims: IntrospectClaims): TimecardPunchAccess {
  if (!claims.active || !claims.tenant_id) {
    return { ok: false, status: 401, message: 'token が無効です' }
  }
  const role = typeof claims.role === 'string' ? claims.role : ''
  if (role.startsWith(DEVICE_ROLE_PREFIX)) {
    if (!PUNCH_DEVICE_ROLES.has(role)) {
      return { ok: false, status: 403, message: 'この端末では打刻できません' }
    }
    // device 経路は sub (device_id) が要る。欠けたら fail-closed
    if (!claims.sub) {
      return { ok: false, status: 401, message: 'token が無効です' }
    }
    return { ok: true, tenantId: claims.tenant_id, deviceId: claims.sub }
  }
  return { ok: true, tenantId: claims.tenant_id, deviceId: BROWSER_DEVICE_ID }
}

/** 測定の id (UUID) の形。大文字小文字どちらも受ける。 */
const MEASUREMENT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * 打刻に添える測定の id を正規化する (pure、Refs ippoan/alc-app#436)。
 *
 * 画面がこの打刻の時点で始めている測定の id で、打刻と点呼を 1 対 1 で結ぶ。
 * **UUID の形のときだけ**小文字にして返し、それ以外は `undefined` (= 載せない)。
 * 形が違っても打刻そのものは止めない — 結べないだけで、打刻は今どおり残す。
 */
export function normalizeMeasurementId(value: unknown): string | undefined {
  return typeof value === 'string' && MEASUREMENT_ID_RE.test(value) ? value.toLowerCase() : undefined
}

/** 打刻に載せてよいカードの種別 (画面の `PunchCardKind`・recorder の同名の表と揃える。足し忘れると種別だけが黙って落ちる)。 */
const PUNCH_CARD_KINDS: ReadonlySet<string> = new Set(['license', 'felica_idm', 'nfca_uid', 'manual', 'phone'])

/**
 * 打刻に添えるカードの種別を正規化する (pure)。打刻履歴の免許証/IC の印になる。
 * **知っている語のときだけ**返し、それ以外は `undefined` (= 載せない)。打刻そのものは止めない。
 */
export function normalizeCardKind(value: unknown): string | undefined {
  return typeof value === 'string' && PUNCH_CARD_KINDS.has(value) ? value : undefined
}

/**
 * recorder `POST /tenants/:t/devices/:d/timecard-punch` への forward request を組む。
 * 認証は `Authorization: <INTERNAL_SHARED_SECRET>` (生の値、recorder が定数時間比較)。
 *
 * body は `card_id` (と、UUID の形のときだけ `measurement_id`、知っている語のときだけ
 * `card_kind`)。**`kind` も `seq` も
 * 送らない** — recorder 側が `timecard` を立てて採番する (クライアントに kind を選ばせない)。
 */
export function buildRecorderTimecardPunchForward(input: {
  sharedSecret: string
  tenantId: string
  deviceId: string
  cardId: string
  measurementId?: unknown
  cardKind?: unknown
}): Forward {
  const measurementId = normalizeMeasurementId(input.measurementId)
  const cardKind = normalizeCardKind(input.cardKind)
  const url = `${RECORDER_BASE}/tenants/${encodeURIComponent(input.tenantId)}/devices/${encodeURIComponent(
    input.deviceId,
  )}/timecard-punch`
  return {
    url,
    init: {
      method: 'POST',
      headers: { Authorization: input.sharedSecret, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        card_id: input.cardId,
        ...(measurementId ? { measurement_id: measurementId } : {}),
        ...(cardKind ? { card_kind: cardKind } : {}),
      }),
    },
  }
}

/** 打刻一覧に出る点呼・測定の行を変えうる書き込みの path (`/api/proxy/` の後ろ) */
const TENKO_WRITE_PATH_RE = /^(?:measurements|tenko\/sessions)(?:\/|$)/

/**
 * この書き込みのあと、打刻一覧 (点呼受付・運行者タブ・タイムカード) を引き直させるか (pure)。
 *
 * 打刻の合図は打刻の瞬間にしか出ない。点呼の完了・運行管理者の判定・中断・取消は同じ行の表示
 * (判定待ち・中止・アルコールの値) を変えるので、書き込みが成功したら同じ合図を出す。
 */
export function shouldNotifyTenkoWrite(method: string, path: string, status: number): boolean {
  return method !== 'GET' && method !== 'HEAD' && status >= 200 && status < 300 && TENKO_WRITE_PATH_RE.test(path)
}

/**
 * recorder `POST /tenants/:t/timecard-notify` (打刻を作らず、合図だけを出す) への forward request。
 * `dev` は introspect の `dev_device === true` だけから決める (同じ側の購読者にだけ届く)。
 */
export function buildRecorderTimecardNotifyForward(input: {
  sharedSecret: string
  tenantId: string
  dev: boolean
}): Forward {
  return {
    url: `${RECORDER_BASE}/tenants/${encodeURIComponent(input.tenantId)}/timecard-notify`,
    init: {
      method: 'POST',
      headers: { Authorization: input.sharedSecret, ...(input.dev ? { 'X-Device-Dev': '1' } : {}) },
    },
  }
}
