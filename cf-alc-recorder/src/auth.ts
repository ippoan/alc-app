/**
 * WSS ハンドシェイク認証 + 内部 HTTP API 認証のヘルパー。
 *
 * device JWT の検証は auth-worker `POST /auth/introspect` に委譲する
 * (JWT_SECRET を本 Worker に配布しない、web/ の kiosk proxy と同パターン。
 * 認可判定の分離は nuxt-items workers/items-sync の auth-decision.ts に倣う)。
 *
 * introspect の認証は `Authorization: <INTERNAL_SHARED_SECRET>` (生の値、Bearer
 * prefix なし)。secret の値は log / response に一切出さない。
 */

/** auth-worker `/auth/introspect` 応答の必要 field。 */
export interface IntrospectResult {
  active: boolean;
  tenant_id?: string;
  role?: string;
  sub?: string;
  email?: string;
  exp?: number;
  /**
   * ログインの方法 (auth-worker の claim `idp`。`"google"` / `"lineworks"`)。端末の鍵には無い。
   * 不具合の報告を LINE WORKS のグループにも届けるかの判定に使う (`bug-report.ts`)
   */
  idp?: string;
  /**
   * 開発用の鍵 (「dev端末」) で発行された device JWT なら `true`
   * (auth-worker の claim `dev_device`、Refs ippoan/alc-app#387)。
   * 読むときは必ず `isDevIntrospect` を通す。
   */
  dev_device?: unknown;
}

/**
 * introspect 結果が dev端末のものか (Refs ippoan/alc-app#387)。
 *
 * **dev かどうかを決めるのはここだけ。** 端末が frame / body / ヘッダーで
 * 名乗った値は使わない。`=== true` 以外 (欄なし / `"true"` / `1`) は本番扱い —
 * 取り違えたときに本番の記録が dev 側へ隠れる方が、dev の記録が本番に出るより
 * 見つけにくいので、曖昧な値を dev に倒さない。
 */
export function isDevIntrospect(result: IntrospectResult | null | undefined): boolean {
  return result?.dev_device === true;
}

/**
 * worker 間で dev を運ぶヘッダーの値 (auth-worker `/alc-internal-proxy` と同じ作法)。
 * **ちょうどこの文字列のときだけ** dev として扱う (`true` / `0` / 空は本番)。
 */
export const DEV_HEADER_VALUE = "1";

/** backend (rust-alc-api) と caller (alc-app の server route) の間で使うヘッダー名。 */
export const DEVICE_DEV_HEADER = "X-Device-Dev";

/** worker → DO の内部ヘッダー名 (`X-Recorder-Tenant-Id` と同じく worker が必ず上書きする)。 */
export const RECORDER_DEV_HEADER = "X-Recorder-Dev";

/** worker → DO: 記録に書く端末の ID (`RecordIdentity.recordDeviceId`)。worker が必ず上書きする。 */
export const RECORDER_RECORD_DEVICE_HEADER = "X-Recorder-Record-Device-Id";

/** worker → DO: 接続の hub の ID (`RecordIdentity.viaDeviceId`)。無いときは worker が必ず消す。 */
export const RECORDER_VIA_DEVICE_HEADER = "X-Recorder-Via-Device-Id";

/**
 * worker → DO: 運行管理者席の購読の端末 ID (introspect の `sub`)。席の画面が動いているかを見るのに使う
 * (`seat-watch.ts`)。席以外の購読では worker が必ず消す。
 */
export const RECORDER_WATCHER_DEVICE_HEADER = "X-Recorder-Watcher-Device";

/** worker → DO: 鍵の証明が要るのに無い接続なら `"1"` (`machineTokenMissing`)。無いときは worker が必ず消す。 */
export const RECORDER_MACHINE_MISSING_HEADER = "X-Recorder-Machine-Missing";

/** WS ハンドシェイクの判定結果。`status === 101` の時だけ DO に routing する。 */
export interface RecorderAuthDecision {
  /** 101 = accept / 401 = token invalid / 403 = role 不許可 */
  status: 101 | 401 | 403;
  /** accept 時のみ非空。DO id (テナント単位) と ingest の X-Tenant-ID に使う。 */
  tenantId: string;
  /** accept 時のみ非空。ingest item の device_id に注入する (JWT の sub)。 */
  deviceId: string;
}

/** CoreS3 組み込みハブ role (auth-worker src/lib/device.ts の allowlist、#363)。 */
export const DEVICE_ROLE_HUB = "device-hub";

/** AtomS3 印刷ブリッジ role (ippoan/alc-app-s3#38。下り print/ota command の待受に WS 接続する)。 */
export const DEVICE_ROLE_PRINT = "device-print";

/** P4 GW (Unit PoE-P4) role (ippoan/alc-gw-p4#15。下り version/ota command の待受に WS 接続する)。 */
export const DEVICE_ROLE_GATEWAY = "device-gateway";

/**
 * NFC タイムカード端末 role (ippoan/alc-app-s3#134)。
 * 上りは `kind: "timecard"` の打刻イベント、下りは ota command の待受。
 * **印刷ブリッジと同じ role にしない** — /device/setup は role で firmware を
 * 分けるため、混ぜると打刻機へ印刷ブリッジを push できてしまう
 * (role と kind を 1:1 に保つ既存の設計)。
 */
export const DEVICE_ROLE_TIMECARD = "device-timecard";

/**
 * recorder への接続を許可する device role の allowlist。
 * kiosk / uploader 等の他 role は従来どおり 403 (blast radius 分離) —
 * 広げるのは「recorder の下り command で遠隔管理したいデバイス」だけ。
 */
export const RECORDER_DEVICE_ROLES: ReadonlySet<string> = new Set([
  DEVICE_ROLE_HUB,
  DEVICE_ROLE_PRINT,
  DEVICE_ROLE_GATEWAY,
  DEVICE_ROLE_TIMECARD,
]);

/**
 * CoreS3 が測定の記録を機体の鍵の ID で残すための証明の role (auth-worker の用途 `hub-record`、
 * Refs ippoan/alc-cam#2)。CoreS3 が自分の鍵 (用途 kiosk) で取り、WS 接続に hub の JWT と並べて
 * {@link MACHINE_TOKEN_HEADER} で添える。**`RECORDER_DEVICE_ROLES` には入れない** — この JWT 単独では
 * 接続できない (証明としてだけ読む)。
 */
export const DEVICE_ROLE_HUB_RECORD = "device-hub-record";

/** 機体の鍵の証明 (hub-record の JWT) を運ぶヘッダー。接続の主の JWT は従来どおり `Authorization`。 */
export const MACHINE_TOKEN_HEADER = "X-Machine-Token";

/** 機体の鍵の証明を受け付ける接続 role (いまは CoreS3 = device-hub だけ)。 */
export const MACHINE_TOKEN_ROLES: ReadonlySet<string> = new Set([DEVICE_ROLE_HUB]);

/** 記録に書く端末の ID。証明が無ければ接続の ID のまま (`viaDeviceId` なし)。 */
export interface RecordIdentity {
  /** `hub_measurements.device_id` に書く値 (鍵の証明があれば `alarm:<fingerprint>`)。 */
  recordDeviceId: string;
  /** 証明があったときだけ: 接続に使った hub の ID (`hub_measurements.via_device_id`)。 */
  viaDeviceId?: string;
}

/**
 * 記録に書く端末の ID を決める (純粋関数、Refs ippoan/alc-cam#2)。`primary` は
 * {@link decideRecorderAuth} が 101 を返した introspect の結果。
 *
 * - `machine` が `undefined` (ヘッダー無し) か、接続 role が {@link MACHINE_TOKEN_ROLES} に無い → 接続の ID のまま
 * - `machine` が次を全部満たす → 記録の ID = 鍵の sub、`viaDeviceId` = 接続の sub:
 *   active / role が {@link DEVICE_ROLE_HUB_RECORD} / sub が `alarm:` で始まる /
 *   tenant_id が接続と同じ / dev かどうか ({@link isDevIntrospect}) が接続と同じ
 * - それ以外 (`null` = 読めない を含む) → `null` (呼び出し側が 401 にする。**黙って接続の ID に倒さない** —
 *   混ざると録画の切り出しが静かに外れる)
 */
export function decideRecordIdentity(
  primary: IntrospectResult,
  machine: IntrospectResult | null | undefined,
): RecordIdentity | null {
  const deviceId = primary.sub ?? "";
  if (machine === undefined || typeof primary.role !== "string" || !MACHINE_TOKEN_ROLES.has(primary.role)) {
    return { recordDeviceId: deviceId };
  }
  if (
    !machine ||
    machine.active !== true ||
    machine.role !== DEVICE_ROLE_HUB_RECORD ||
    typeof machine.sub !== "string" ||
    !machine.sub.startsWith("alarm:") ||
    machine.tenant_id !== primary.tenant_id ||
    isDevIntrospect(machine) !== isDevIntrospect(primary)
  ) {
    return null;
  }
  return { recordDeviceId: machine.sub, viaDeviceId: deviceId };
}

/**
 * 鍵の証明の無い記録を受け付けない段か (Refs ippoan/alc-cam#2)。vars `REQUIRE_MACHINE_TOKEN` が
 * ちょうど `"1"` で、接続 role が {@link MACHINE_TOKEN_ROLES} にあり、証明が無いとき true。
 * **接続そのものは受ける** (下り command・OTA を生かす) — 測定を ack しないだけ。
 */
export function machineTokenMissing(
  requireFlag: string | undefined,
  role: string | undefined,
  identity: RecordIdentity,
): boolean {
  return (
    requireFlag === "1" &&
    typeof role === "string" &&
    MACHINE_TOKEN_ROLES.has(role) &&
    identity.viaDeviceId === undefined
  );
}

/**
 * キオスク端末 role。管理画面から self-pair して端末に保存する device credential
 * (`web/app/composables/useDeviceToken.ts`、Refs ippoan/alc-app#434)。
 *
 * **`RECORDER_DEVICE_ROLES` には入れない。** あれは「下り command を受け取って
 * よいデバイス」の allowlist なので、足すとキオスクが遠隔コマンドの対象になる。
 * キオスクに要るのは読み取り専用の購読だけ。
 *
 * キオスクは下り command の宛先にしない (`RECORDER_DEVICE_ROLES` に入れない) 方針は
 * 変えない。ただし `serial_ota` の合図だけは `KIOSK_TAG` (recorder-hub.ts) で受ける。
 * 運ぶのは target の allowlist 1 語だけで、URL・版・自由文字列は運ばない
 * (Refs ippoan/alc-app-s3#279)。
 */
export const DEVICE_ROLE_KIOSK = "device-kiosk";

/**
 * 運行管理者席の鍵 (VoiceS3R / Vein Base を用途「運行管理者席」で登録したもの) の role
 * (auth-worker#573)。recorder では機体の診断ログ (`POST /device-log`) を上げるのにだけ使う
 * — 席の Vein Base にはキオスクの鍵が無い (Refs ippoan/alc-app-s3#352)
 */
export const DEVICE_ROLE_TENKO_MANAGER = "device-tenko-manager";

/**
 * 打刻の更新通知を購読してよい **user** role。打刻履歴を出す画面と同じ範囲
 * (`AdminDashboard` / `ManagerDashboard` の「タイムカード」タブ)。
 */
export const WATCHER_USER_ROLES: ReadonlySet<string> = new Set(["admin", "manager"]);

/**
 * 同 **device** role。キオスクと運行管理者席。運行管理者席は開発用の遠隔操作の命令
 * (`kiosk_command`) だけを受ける — 打刻やシリアル OTA の合図の宛先にはしない (Refs ippoan/alc-app-s3#352)
 */
export const WATCHER_DEVICE_ROLES: ReadonlySet<string> = new Set([DEVICE_ROLE_KIOSK, DEVICE_ROLE_TENKO_MANAGER]);

/** watcher ハンドシェイクの判定結果。device と違い `deviceId` を持たない。 */
export interface WatcherAuthDecision {
  /** 101 = accept / 401 = token invalid / 403 = role 不許可 */
  status: 101 | 401 | 403;
  /** accept 時のみ非空。DO id (テナント単位) に使う。 */
  tenantId: string;
  /**
   * 購読者の区分。DO 側の tag 付け (`KIOSK_TAG` 追加の可否) に使う
   * (Refs ippoan/alc-app-s3#279)。**101 以外では意味を持たない** (`"user"` 固定)。
   */
  watcherKind: "kiosk" | "manager-seat" | "user";
}

/**
 * 打刻更新の購読 (`GET /watch-timecard`) の可否を決める (純粋関数)。
 *
 * `decideRecorderAuth` と**別関数にしてある**のは、あちらが「下り command を
 * 受け取ってよい device」の判定だから。混ぜると読み取り専用の購読者を増やす
 * たびに command の宛先が増える。
 *
 * **user role と device role を明示的に受ける。** 「role が何であれ tenant_id が
 * あれば通す」にすると、意図しない role (uploader 等) が入る。
 *
 * **`sub` は要求しない** — watcher に device 識別子は要らず、むしろ載せると
 * DO の「接続中デバイス一覧」(`currentDeviceIds`) に現れてしまう。
 */
export function decideWatcherAuth(
  result: IntrospectResult | null | undefined,
): WatcherAuthDecision {
  if (!result || result.active !== true || !result.tenant_id) {
    return { status: 401, tenantId: "", watcherKind: "user" };
  }
  const role = result.role;
  if (typeof role !== "string") return { status: 403, tenantId: "", watcherKind: "user" };
  if (role === DEVICE_ROLE_TENKO_MANAGER) {
    return { status: 101, tenantId: result.tenant_id, watcherKind: "manager-seat" };
  }
  if (WATCHER_DEVICE_ROLES.has(role)) {
    return { status: 101, tenantId: result.tenant_id, watcherKind: "kiosk" };
  }
  if (WATCHER_USER_ROLES.has(role)) {
    return { status: 101, tenantId: result.tenant_id, watcherKind: "user" };
  }
  return { status: 403, tenantId: "", watcherKind: "user" };
}

/**
 * Secrets Store binding の `.get()` 結果を isolate 内で使い回す cache。
 *
 * **key は binding そのもの** (`WeakMap`) — env をまたいで混ざらず、isolate が
 * 死ねば一緒に消える。`INTERNAL_SHARED_SECRET` は全テナント共通の 1 値なので、
 * テナント間で値が漏れる形にはならない。
 *
 * **解決中の Promise を入れる** (解決後の値ではない) — 同時に走った呼び出しが
 * 別々に `.get()` を撃たないようにするため。
 */
const secretCache = new WeakMap<object, Promise<string | null>>();

/**
 * Secrets Store binding (`.get()`) / 文字列 のいずれでも値を取り出す。
 *
 * binding の場合は **isolate 内で 1 回だけ `.get()` を撃ち、以後は使い回す**。
 * ここは打刻 1 件ごとに通る (`recorder-hub.ts` の `handleMeasurement` /
 * `handleTimecardPunch`、`index.ts` の `requireInternalAuth` /
 * `authenticateDevice`) ので、毎回 Secrets Store を叩く必要が無い。
 *
 * **これは遅延の対策ではない** — 打刻が DB に入るまでの実測は 96〜100ms で、
 * その中でここが占める割合は測っていない。単に無駄な往復を消すだけ。
 *
 * 失敗した Promise は cache に残さない (次の呼び出しでやり直せるようにする)。
 * 例外はそのまま呼び出し側へ投げる — 従来の挙動と同じ。
 */
export async function resolveSecret(binding: unknown): Promise<string | null> {
  if (typeof binding === "string") return binding;
  if (binding && typeof (binding as { get?: unknown }).get === "function") {
    const key = binding as object;
    const cached = secretCache.get(key);
    if (cached) return cached;
    const pending = (async () =>
      (await (key as { get(): Promise<string> }).get()) ?? null)();
    secretCache.set(key, pending);
    // catch を付けておかないと、呼び出し側が受ける前に unhandled rejection になる
    pending.catch(() => secretCache.delete(key));
    return pending;
  }
  return null;
}

/** 定数時間比較。短絡せず全文字を XOR して合算 (auth-worker と同実装)。 */
export function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Authorization ヘッダーから Bearer token を取り出す (無ければ null)。 */
export function bearerToken(authHeader: string | null): string | null {
  if (!authHeader) return null;
  const m = /^Bearer\s+(.+)$/i.exec(authHeader);
  return m ? m[1] : null;
}

/**
 * auth-worker `/auth/introspect` を service binding 経由で叩く。
 * 応答が 200 以外 / JSON でない場合は null (設定不備扱い、caller が 503 を返す)。
 */
export async function introspectToken(
  authWorker: Fetcher,
  sharedSecret: string,
  token: string,
  origin: string,
): Promise<IntrospectResult | null> {
  try {
    const res = await authWorker.fetch("https://auth-worker.internal/auth/introspect", {
      method: "POST",
      headers: {
        Authorization: sharedSecret,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ token, origin }),
    });
    if (res.status !== 200) return null;
    return (await res.json()) as IntrospectResult;
  } catch {
    return null;
  }
}

/**
 * introspect 結果から WS ハンドシェイクの可否を決める (純粋関数)。
 *
 * - `active` でない (署名不正 / exp 切れ / env 不一致 / ACL 不許可テナント) → 401
 * - role が allowlist (device-hub / device-print) 以外 (kiosk / uploader 等) →
 *   403 (blast radius 分離)
 * - tenant_id / sub (device_id) 欠落 → 401 (identity 注入に必須なので fail-closed)
 */
export function decideRecorderAuth(
  result: IntrospectResult | null | undefined,
): RecorderAuthDecision {
  if (!result || result.active !== true || !result.tenant_id || !result.sub) {
    return { status: 401, tenantId: "", deviceId: "" };
  }
  if (typeof result.role !== "string" || !RECORDER_DEVICE_ROLES.has(result.role)) {
    return { status: 403, tenantId: "", deviceId: "" };
  }
  return { status: 101, tenantId: result.tenant_id, deviceId: result.sub };
}
