/**
 * cf-alc-recorder — CoreS3 (alc-app-s3) 測定データの WebSocket 受口 Worker
 * (Refs ippoan/alc-app#106)。
 *
 * 経路: CoreS3 →(WSS + device JWT)→ 本 Worker →(AUTH_WORKER service binding)→
 *       auth-worker /alc-internal-proxy → rust-alc-api POST /api/hub/measurements
 *
 * endpoint:
 *   - GET  /health                                     … 死活
 *   - GET  /ws                                         … WS 受口 (Upgrade 必須)。
 *       `Authorization: Bearer <device JWT>` を auth-worker /auth/introspect で検証し、
 *       role=device-hub のみ accept → テナント単位の RecorderHub DO へ routing。
 *
 * dev端末 (Refs ippoan/alc-app#387): introspect の `dev_device === true` の端末が
 * 送った測定・打刻は backend へ `X-Device-Dev: 1` を付けて転送し、打刻の合図は
 * dev の購読者にだけ配る。**端末の申告 (frame / body / ヘッダー) は見ない。**
 *   - POST /measurements                                … Wi-Fi 客の上りバッチ (#109)。
 *       認証は /ws と同じ device JWT introspect。body は measurement の配列
 *       (WS measurement frame と同形)。下りが無いためステートレス (DO 不要、Worker 直)。
 *   - POST /tenants/:tenantId/devices/:deviceId/timecard-punch … ブラウザ打刻の受口
 *       (alc-app の server route から RECORDER binding 経由。kind はサーバが
 *        `timecard` を立て、DO で ingest 転送 + 購読者への合図を行う。
 *        caller の `X-Device-Dev: 1` で dev端末の打刻として扱う)
 *   - POST /tenants/:tenantId/timecard-notify           … 打刻は作らず、打刻一覧の引き直しの合図
 *       (`timecard_punch`) だけを購読者へ出す。alc-app の proxy が点呼・測定の書き込みの後に呼ぶ
 *       (`X-Device-Dev: 1` で dev 側。本文なし)
 *   - POST /tenants/:tenantId/devices/:deviceId/command … 接続中デバイスへの下り push
 *   - GET  /tenants/:tenantId/devices                   … 接続中デバイス一覧 (debug)
 *   - GET  /tenants/:tenantId/events                    … 接続中デバイス一覧の SSE push
 *     (auth-worker /device/setup/events が透過。接続/切断のたびに `devices` event を配信)
 *   - GET  /tenants/:tenantId/commands/:id/result       … command_result の取得
 *   - POST /tenants/:tenantId/serial-ota                … キオスクへシリアル OTA の合図
 *       (auth-worker /device/setup の「Vein Station を最新にする」から呼ばれる。
 *        body は `{ target, device_id? }` で、target は allowlist
 *        ["timecard-station", "cores3"] のみ許可。宛先はテナント内の購読キオスク全員
 *        (`KIOSK_TAG`)、応答は `{ sent }` のみで結果は返さない。Refs ippoan/alc-app-s3#279。
 *        `device_id` (任意) は「どの端末を更新するか」で、合図にそのまま載る —
 *        recorder では宛先を絞らず、キオスクが自分に繋がっている端末のときだけ実行する。
 *        Refs ippoan/alc-app#403)
 *   - GET  /tenants/:tenantId/device-log               … R2 に溜めた Vein Station の診断ログを
 *       端末・時間・語で絞って返す (auth-worker の MCP `vein_station_log` から)
 *   - POST /tenants/:tenantId/ota-report                … キオスクからの報告
 *       (繋いでいる端末の版・更新の状態) を DO storage に保存 (Refs ippoan/alc-app#403)
 *   - GET  /tenants/:tenantId/ota-status                … 保存した報告の一覧
 *   - POST /tenants/:tenantId/vein-list-request         … キオスクへ指静脈の対応表を求める合図
 *   - POST /tenants/:tenantId/vein-list-report          … キオスクの対応表を保存し、管理画面の
 *       購読へ「更新した」の合図 (Refs ippoan/alc-app#436)
 *   - GET  /tenants/:tenantId/vein-list-status          … 保存した対応表の一覧
 *   - GET  /watch-firmware                              … ファームの配信の合図の購読 (端末の token、
 *       テナントに依らない部屋 1 つ。Refs ippoan/alc-app-s3#352)
 *   - POST /firmware-published                          … CI がファームの配信を知らせる (専用の鍵
 *       FIRMWARE_NOTIFY_TOKEN、body `{ target }`)
 *   - POST /app-published                               … CI が AlcoholChecker の開発用のビルドを知らせる
 *       (GitHub Actions の OIDC の token。`app-published.ts`)
 *   - POST /tenants/:tenantId/kiosk-command             … キオスクへ開発用の遠隔操作の命令
 *       (auth-worker の MCP から。実行は端末設定でオンにしたキオスクだけ。Refs ippoan/alc-app-s3#352)
 *   - POST /tenants/:tenantId/kiosk-command-result      … キオスクの返事 (alc-app の server route から。
 *       返す端末は `X-Recorder-Device-Id`。返事は `commands/:id/result` で取る。`?take=1` なら渡した後に消す。
 *       旧検知機の記録の返事は、受け取られなくても 10 分で消す)
 *   - GET/POST /tenants/:tenantId/legacy-alc-source     … このテナントに旧アルコール検知機の PC が在るか
 *       (web の「旧検知機」タブを出すかだけに使う。Refs ippoan/alc-app#1114)
 *     (`/tenants/...` の 17 endpoint は `Authorization: <INTERNAL_SHARED_SECRET>` の
 *      内部 API。auth-worker /auth/introspect と同じ server-to-server shared secret
 *      認証で、呼び手は alc-app の server route など Worker 間に限られる)
 *
 * cron (`*` / prod のみ、Refs #121): CoreS3 電源/バッテリー状態を 30 分おきに
 * 定期取得し R2 (`BATTERY_HISTORY`) へ保存する (battery-snapshot.ts)。同じ cron で点呼の席の PC が
 * 生きているかを見て、落ちた・戻ったときにメールする (seat-watch.ts)。
 */
import {
  bearerToken,
  constantTimeEquals,
  decideRecordIdentity,
  decideRecorderAuth,
  decideWatcherAuth,
  DEVICE_DEV_HEADER,
  DEV_HEADER_VALUE,
  introspectToken,
  type IntrospectResult,
  isDevIntrospect,
  MACHINE_TOKEN_HEADER,
  machineTokenMissing,
  RECORDER_DEV_HEADER,
  RECORDER_MACHINE_MISSING_HEADER,
  RECORDER_RECORD_DEVICE_HEADER,
  RECORDER_VIA_DEVICE_HEADER,
  RECORDER_WATCHER_DEVICE_HEADER,
  type RecordIdentity,
  resolveSecret,
} from "./auth";
import {
  CRASH_LOG_KIND,
  forwardMeasurements,
  notifyCrashByEmail,
  parseMeasurementItem,
  storeCrashLog,
  type MeasurementInput,
  type ParsedMeasurement,
} from "./measurements";
import { runBatterySnapshotCron } from "./battery-snapshot";
import { runSeatWatchCron } from "./seat-watch";
import { notifyReboots } from "./reboot-notify";
import {
  DEVICE_LOG_ROLES,
  deviceLogCorsHeaders,
  parseDeviceLogBody,
  parseDeviceLogQuery,
  queryDeviceLog,
  storeDeviceLog,
} from "./device-log";
import { DEVICE_SCREENSHOT_MAX_BYTES, parseScreenshotRequest, storeDeviceScreenshot } from "./device-screenshot";
import { type AuthRpc, DEVICE_LOG_BUTTON_REASON, notifyDeviceUpload, scheduleNotify } from "./device-upload-notify";
import { hubStub } from "./hub-stub";
import { handleAppPublished } from "./app-published";
import {
  isLineworksSender,
  bugReportDestinations,
  notifyBugReportByEmail,
  notifyBugReportByLineworks,
  parseBugReport,
  senderFromIntrospect,
  storeBugReport,
} from "./bug-report";

export { RecorderHub } from "./recorder-hub";
import { isOtaDeviceId, WATCH_SUBPROTOCOL } from "./recorder-hub";

export interface Env {
  RECORDER_HUB: DurableObjectNamespace;
  AUTH_WORKER: Fetcher;
  /**
   * auth-worker の RPC (`entrypoint = "InternalEntrypoint"`)。画面下の「ログ送信」「画面送信」を
   * 保存したことを MCP events へ知らせる (`device-upload-notify.ts`)。無ければ知らせない
   */
  AUTH_RPC?: AuthRpc;
  /** CF Secrets Store binding (`.get()`)。テストでは文字列で注入する。 */
  INTERNAL_SHARED_SECRET: unknown;
  /**
   * CI がファームの配信を知らせる専用の鍵 (`POST /firmware-published`、CF Secrets Store binding)。
   * 合図を 1 種類出すことしかできない (Refs ippoan/alc-app-s3#352)。テストでは文字列で注入する
   */
  FIRMWARE_NOTIFY_TOKEN?: unknown;
  /** crash_log (kind=crash_log) の保存先。backend へは転送しない (alc-app-s3#43) */
  CRASH_LOGS: R2Bucket;
  /** crash_log のメール通知 (Email Routing send_email binding)。テスト環境は未設定 = skip */
  CRASH_EMAIL?: SendEmail;
  NOTIFY_EMAIL_FROM?: string;
  NOTIFY_EMAIL_TO?: string;
  /** バッテリー snapshot cron の保存先 (7日 lifecycle rule はバケット側で設定、Refs #121) */
  BATTERY_HISTORY: R2Bucket;
  /**
   * `"1"` のとき、機体の鍵の証明 (`X-Machine-Token`) の無い CoreS3 の測定を受け付けない
   * (接続は受ける。Refs ippoan/alc-cam#2)。全台のファームが証明を送るようになってから立てる。既定は無し
   */
  REQUIRE_MACHINE_TOKEN?: string;
  /**
   * 不具合の報告 (`POST /bug-report`) の回数制限 (Workers Rate Limiting binding)。
   * 鍵が通れば送り主ごと、通らなければ送り元の IP ごとに数える。無ければ制限しない
   */
  BUG_REPORT_LIMIT?: RateLimit;
  /**
   * alc-notify (Service Binding)。LINE WORKS でログインした人の不具合の報告を、報告者のグループ
   * 「alc報告 <報告者名>」にも届ける (`bug-report.ts`)。無ければ送らない
   */
  ALC_NOTIFY?: Fetcher;
  /**
   * alc-devices (Service Binding)。席が止まった・直ったことを、選んだ携帯の警報へ送る
   * (`seat-alarm.ts`、Refs ippoan/alc-app#1340)。開発用の端末へアプリの更新も知らせる (`app-published.ts`)。無ければ送らない
   */
  ALC_DEVICES?: Fetcher;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

/**
 * 下り HTTP API の認証。`Authorization: <INTERNAL_SHARED_SECRET>` (生の値) を
 * 定数時間比較する。認証 NG なら Response、OK なら null を返す。
 */
async function requireInternalAuth(request: Request, env: Env): Promise<Response | null> {
  const secret = await resolveSecret(env.INTERNAL_SHARED_SECRET);
  if (!secret) return json({ error: "server_error" }, 503);
  const authz = request.headers.get("Authorization") ?? "";
  if (!authz || !constantTimeEquals(authz, secret)) {
    return json({ error: "unauthorized" }, 401);
  }
  return null;
}

/** device JWT introspect の成功時 identity (+ 転送で再利用する shared secret)。 */
interface DeviceAuth {
  tenantId: string;
  deviceId: string;
  sharedSecret: string;
  /** dev端末か (introspect の `dev_device === true` のみ、Refs ippoan/alc-app#387)。 */
  dev: boolean;
  /** 記録に書く端末の ID と、あれば接続の hub の ID (Refs ippoan/alc-cam#2)。 */
  record: RecordIdentity;
  /** 鍵の証明が要る段なのに無い ({@link machineTokenMissing})。測定を受け付けない */
  machineMissing: boolean;
}

/**
 * DO へ渡す内部リクエストに dev の区別を載せる (Refs ippoan/alc-app#387)。
 *
 * `new Request(url, request)` は元リクエストのヘッダーをコピーするので、
 * **dev でないときは必ず消す** — クライアントが同名ヘッダーを付けていても
 * DO には届かない (X-Recorder-Tenant-Id と同じ不変条件)。
 */
function setRecorderDev(fwd: Request, dev: boolean): void {
  if (dev) fwd.headers.set(RECORDER_DEV_HEADER, DEV_HEADER_VALUE);
  else fwd.headers.delete(RECORDER_DEV_HEADER);
}

/**
 * device JWT (Bearer) の認証 — /ws と /measurements の共通部。
 * introspect → role/tenant 判定。NG 時はそのまま返せる Response を返す。
 */
async function authenticateDevice(
  request: Request,
  env: Env,
  origin: string,
): Promise<DeviceAuth | Response> {
  const token = bearerToken(request.headers.get("Authorization"));
  if (!token) {
    return json({ error: "missing_bearer_token" }, 401);
  }
  const sharedSecret = await resolveSecret(env.INTERNAL_SHARED_SECRET);
  if (!sharedSecret) {
    return json({ error: "server_error" }, 503);
  }
  // origin は APP_TENANT_ACL の per-app 判定に使われる (auth-worker 側で allowlist)。
  const result = await introspectToken(env.AUTH_WORKER, sharedSecret, token, origin);
  if (result === null) {
    // introspect 自体が失敗 (binding 未設定 / shared secret 不一致 / 5xx)。
    return json({ error: "server_error" }, 503);
  }
  const decision = decideRecorderAuth(result);
  if (decision.status !== 101) {
    return json({ error: decision.status === 403 ? "forbidden_role" : "invalid_token" }, decision.status);
  }
  // 機体の鍵の証明 (任意、Refs ippoan/alc-cam#2)。あれば同じ introspect で確かめる
  const machineToken = request.headers.get(MACHINE_TOKEN_HEADER);
  let machine: IntrospectResult | null | undefined;
  if (machineToken) {
    machine = await introspectToken(env.AUTH_WORKER, sharedSecret, machineToken, origin);
  }
  const record = decideRecordIdentity(result, machine);
  if (!record) {
    return json({ error: "invalid_machine_token" }, 401);
  }
  return {
    tenantId: decision.tenantId,
    deviceId: decision.deviceId,
    sharedSecret,
    dev: isDevIntrospect(result),
    record,
    machineMissing: machineTokenMissing(env.REQUIRE_MACHINE_TOKEN, result.role, record),
  };
}

/**
 * DO へ渡す内部リクエストに記録の ID を載せる (Refs ippoan/alc-cam#2)。`setRecorderDev` と同じく
 * **無いときは必ず消す** — クライアントが同名ヘッダーを付けていても DO には届かない。
 */
function setRecorderRecord(fwd: Request, auth: DeviceAuth): void {
  fwd.headers.set(RECORDER_RECORD_DEVICE_HEADER, auth.record.recordDeviceId);
  if (auth.record.viaDeviceId !== undefined) {
    fwd.headers.set(RECORDER_VIA_DEVICE_HEADER, auth.record.viaDeviceId);
  } else {
    fwd.headers.delete(RECORDER_VIA_DEVICE_HEADER);
  }
  if (auth.machineMissing) fwd.headers.set(RECORDER_MACHINE_MISSING_HEADER, DEV_HEADER_VALUE);
  else fwd.headers.delete(RECORDER_MACHINE_MISSING_HEADER);
}

/** WS ハンドシェイク: introspect → role/tenant 判定 → DO routing。 */
async function handleWebSocket(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
    return new Response("Expected WebSocket. Use GET /ws with Upgrade header", {
      status: 426,
    });
  }
  const auth = await authenticateDevice(request, env, url.origin);
  if (auth instanceof Response) return auth;

  // identity は introspect 済み claims から内部ヘッダーで DO に渡す (client 由来の
  // 同名ヘッダーが混ざらないよう必ず上書きする)。
  const fwd = new Request("https://recorder-hub.internal/connect", request);
  fwd.headers.set("X-Recorder-Tenant-Id", auth.tenantId);
  fwd.headers.set("X-Recorder-Device-Id", auth.deviceId);
  setRecorderDev(fwd, auth.dev);
  setRecorderRecord(fwd, auth);
  return hubStub(env, auth.tenantId).fetch(fwd);
}

/**
 * 打刻更新の購読 WS (`GET /watch-timecard`)。**読み取り専用**。
 *
 * ブラウザは WS にヘッダーを付けられないので、トークンは
 * `Sec-WebSocket-Protocol` で運ぶ: `["alc.timecard.v1", "<jwt>"]`。
 *
 * **サーバは `alc.timecard.v1` だけを echo し返す。** サブプロトコルを 1 つも
 * 返さないとブラウザが即座に接続を閉じる。**トークンの方を echo してはいけない**
 * (応答ヘッダーに秘密が乗る)。`?token=` にしないのは、常時表示のキオスクが
 * 1 時間ごとに mint する device 資格情報が Worker のログと分析に残り続けるため。
 */
async function handleWatchTimecard(
  request: Request,
  env: Env,
  url: URL,
  firmware = false,
): Promise<Response> {
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
    return new Response("Expected WebSocket. Use GET /watch-timecard with Upgrade header", {
      status: 426,
    });
  }
  const protocols = (request.headers.get("Sec-WebSocket-Protocol") ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  if (protocols[0] !== WATCH_SUBPROTOCOL || !protocols[1]) {
    return json({ error: "missing_token" }, 401);
  }
  const sharedSecret = await resolveSecret(env.INTERNAL_SHARED_SECRET);
  if (!sharedSecret) {
    return json({ error: "server_error" }, 503);
  }
  const result = await introspectToken(env.AUTH_WORKER, sharedSecret, protocols[1], url.origin);
  if (result === null) {
    return json({ error: "server_error" }, 503);
  }
  const decision = decideWatcherAuth(result);
  if (decision.status !== 101) {
    return json(
      { error: decision.status === 403 ? "forbidden_role" : "invalid_token" },
      decision.status,
    );
  }
  // ファームの合図の購読 (`/watch-firmware`) はテナントに依らない部屋 1 つに集める
  // (CI はテナントを知らない。Refs ippoan/alc-app-s3#352)。受けるのは配信の合図だけ
  if (firmware) {
    const fwd = new Request("https://recorder-hub.internal/watch", request);
    fwd.headers.set("X-Recorder-Tenant-Id", FIRMWARE_HUB);
    fwd.headers.delete("X-Recorder-Device-Id");
    fwd.headers.set("X-Recorder-Watcher-Kind", "firmware");
    fwd.headers.delete(RECORDER_WATCHER_DEVICE_HEADER);
    setRecorderDev(fwd, false);
    return hubStub(env, FIRMWARE_HUB).fetch(fwd);
  }
  // tenant は introspect 結果からのみ。**クライアントに名乗らせない** (既存の不変条件)
  const fwd = new Request("https://recorder-hub.internal/watch", request);
  fwd.headers.set("X-Recorder-Tenant-Id", decision.tenantId);
  // device 経路のヘッダーが混ざらないよう明示的に落とす
  fwd.headers.delete("X-Recorder-Device-Id");
  // 購読者の区分は introspect 済み判定からのみ。`new Request(url, request)` は
  // 元リクエストのヘッダーをコピーするので、クライアントが同名ヘッダーを付けて
  // いても **必ず上書きする** (X-Recorder-Tenant-Id と同じ不変条件、Refs #279)。
  fwd.headers.set("X-Recorder-Watcher-Kind", decision.watcherKind);
  // 運行管理者席だけ、どの席の購読かを introspect の `sub` で渡す (席の見張りが ping の時刻を読む)
  if (decision.watcherKind === "manager-seat" && result.sub) {
    fwd.headers.set(RECORDER_WATCHER_DEVICE_HEADER, result.sub);
  } else {
    fwd.headers.delete(RECORDER_WATCHER_DEVICE_HEADER);
  }
  // 購読者の dev も同じ — dev端末は dev の打刻の合図だけを受ける (Refs ippoan/alc-app#387)
  setRecorderDev(fwd, isDevIntrospect(result));
  return hubStub(env, decision.tenantId).fetch(fwd);
}

/** ファームの合図の部屋 (テナントに依らない DO の名前。テナントの id とは衝突しない形) */
const FIRMWARE_HUB = "__firmware__";

/** `POST /firmware-published` で受ける target (alc-app の `FIRMWARE_TARGETS` の語) */
const FIRMWARE_PUBLISHED_TARGETS: ReadonlySet<string> = new Set(["timecard-station", "cores3", "alarm"]);

/**
 * POST /firmware-published — CI がファームを配信したことを知らせる (Refs ippoan/alc-app-s3#352)。
 * `Authorization: Bearer <FIRMWARE_NOTIFY_TOKEN>` (この合図専用の鍵)。body `{ target }` は allowlist。
 * ファームの合図の部屋 (`/watch-firmware` の購読) へ `{ type: "firmware_published", target }` を流すだけで、
 * URL・版・自由文字列は運ばない (受けた端末は配布の manifest を自分で取りに行く)
 */
async function handleFirmwarePublished(request: Request, env: Env): Promise<Response> {
  const expected = await resolveSecret(env.FIRMWARE_NOTIFY_TOKEN);
  if (!expected) return json({ error: "server_error" }, 503);
  const token = bearerToken(request.headers.get("Authorization"));
  if (!token || !constantTimeEquals(token, expected)) return json({ error: "unauthorized" }, 401);
  let body: { target?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  if (typeof body.target !== "string" || !FIRMWARE_PUBLISHED_TARGETS.has(body.target)) {
    return json({ error: "invalid_target" }, 400);
  }
  return hubStub(env, FIRMWARE_HUB).fetch("https://recorder-hub.internal/firmware-published", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ target: body.target }),
  });
}

/**
 * POST /device-log — 機体の診断ログを R2 へ保存する (Refs ippoan/alc-app-s3#352、`device-log.ts`)。
 * 認証は `/measurements` と同じ introspect。role は {@link DEVICE_LOG_ROLES} (キオスクを含む)
 */
async function handleDeviceLogPost(request: Request, env: Env, url: URL, ctx?: ExecutionContext): Promise<Response> {
  const token = bearerToken(request.headers.get("Authorization"));
  if (!token) return json({ error: "missing_bearer_token" }, 401);
  const sharedSecret = await resolveSecret(env.INTERNAL_SHARED_SECRET);
  if (!sharedSecret) return json({ error: "server_error" }, 503);
  const result = await introspectToken(env.AUTH_WORKER, sharedSecret, token, url.origin);
  if (result === null) return json({ error: "server_error" }, 503);
  if (result.active !== true || !result.tenant_id || !result.sub) return json({ error: "invalid_token" }, 401);
  if (typeof result.role !== "string" || !DEVICE_LOG_ROLES.has(result.role)) {
    return json({ error: "forbidden_role" }, 403);
  }
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  const parsed = parseDeviceLogBody(raw);
  if (!parsed.ok) return json({ error: parsed.error }, 400);
  const receivedAt = Date.now();
  try {
    const key = await storeDeviceLog(
      env.CRASH_LOGS,
      result.tenant_id,
      result.sub,
      isDevIntrospect(result),
      parsed.body,
      receivedAt,
    );
    // 機械が自分で再起動した記録があればメールする (開発用の端末は知らせない。Refs ippoan/alc-app#1324)
    if (parsed.body.source === "vein-station" && !isDevIntrospect(result)) {
      await scheduleNotify(ctx, notifyReboots(env, result.tenant_id, result.sub, parsed.body.text, receivedAt));
    }
    // 画面下の「ログ送信」で上げた分だけ知らせる (10 分ごと・出来事・遠隔の指示の分は知らせない)
    if (parsed.body.reason === DEVICE_LOG_BUTTON_REASON) {
      await scheduleNotify(
        ctx,
        notifyDeviceUpload(env.AUTH_RPC, {
          tenant_id: result.tenant_id,
          device_id: result.sub,
          kind: "log",
          r2_key: key,
          dev: isDevIntrospect(result),
          size: parsed.body.text.length,
        }),
      );
    }
    return json({ stored: key });
  } catch (e) {
    console.log(`[device_log] R2 put failed tenant=${result.tenant_id}`, e);
    return json({ error: "storage_error" }, 502);
  }
}

/**
 * POST /device-screenshot — 開発用の端末の画面の写しを R2 へ保存する (`device-screenshot.ts`)。
 * 認証は `/device-log` と同じ introspect と role。**開発用の鍵でなければ 403** (本番の画面には氏名が映る)。
 * 本文は画像そのもの (Content-Type で形式)、`?path=` にどの画面か
 */
async function handleDeviceScreenshotPost(request: Request, env: Env, url: URL, ctx?: ExecutionContext): Promise<Response> {
  const token = bearerToken(request.headers.get("Authorization"));
  if (!token) return json({ error: "missing_bearer_token" }, 401);
  const sharedSecret = await resolveSecret(env.INTERNAL_SHARED_SECRET);
  if (!sharedSecret) return json({ error: "server_error" }, 503);
  const result = await introspectToken(env.AUTH_WORKER, sharedSecret, token, url.origin);
  if (result === null) return json({ error: "server_error" }, 503);
  if (result.active !== true || !result.tenant_id || !result.sub) return json({ error: "invalid_token" }, 401);
  if (typeof result.role !== "string" || !DEVICE_LOG_ROLES.has(result.role)) {
    return json({ error: "forbidden_role" }, 403);
  }
  if (!isDevIntrospect(result)) return json({ error: "dev_device_only" }, 403);
  const parsed = parseScreenshotRequest(request.headers.get("Content-Type"), url);
  if (!parsed.ok) return json({ error: parsed.error }, 400);
  const image = await request.arrayBuffer();
  if (image.byteLength === 0) return json({ error: "empty_image" }, 400);
  if (image.byteLength > DEVICE_SCREENSHOT_MAX_BYTES) return json({ error: "image_too_large" }, 413);
  try {
    const key = await storeDeviceScreenshot(env.CRASH_LOGS, result.tenant_id, result.sub, image, parsed, Date.now());
    // 画面送信は画面下のボタンからしか来ない
    await scheduleNotify(
      ctx,
      notifyDeviceUpload(env.AUTH_RPC, {
        tenant_id: result.tenant_id,
        device_id: result.sub,
        kind: "screenshot",
        r2_key: key,
        dev: true,
        path: parsed.path,
        size: image.byteLength,
      }),
    );
    return json({ stored: key });
  } catch (e) {
    console.log(`[device_screenshot] R2 put failed tenant=${result.tenant_id}`, e);
    return json({ error: "storage_error" }, 502);
  }
}

/**
 * POST /bug-report — 不具合の報告 (文字と画面の写し) を R2 に残し、システム管理者へメールで知らせる (`bug-report.ts`)。
 * 鍵は任意 (ログイン前の画面からも送れる)。鍵があれば introspect して送り主を本文に書く。
 * LINE WORKS でログインした人の報告は alc-notify へも渡す (応答は待たない。`lineworks` = 渡そうとしたか)。
 * 届け先は form の `channel` で分ける: `mail` = メールだけ / `lineworks` = alc-notify だけ (LINE WORKS のログインで
 * なければ 400 `lineworks_login_required`) / 無し = 両方 (古い版の画面)。`mailed` / `lineworks` は実際にやったこと。
 * 本文は multipart/form-data (`text` 必須・`image` 0〜5 枚・`file` 0〜5 個 (`mail` だけ。ほかは 400 `files_not_allowed`)・
 * `path` / `version` / `user_agent` / `reporter`)
 */
async function handleBugReportPost(request: Request, env: Env, url: URL, ctx?: ExecutionContext): Promise<Response> {
  const token = bearerToken(request.headers.get("Authorization"));
  let introspect = null;
  if (token) {
    const sharedSecret = await resolveSecret(env.INTERNAL_SHARED_SECRET);
    if (sharedSecret) introspect = await introspectToken(env.AUTH_WORKER, sharedSecret, token, url.origin);
  }
  const sender = senderFromIntrospect(introspect);
  if (env.BUG_REPORT_LIMIT) {
    const key = sender.sub
      ? `sub:${sender.tenantId}:${sender.sub}`
      : `ip:${request.headers.get("CF-Connecting-IP") ?? "unknown"}`;
    const { success } = await env.BUG_REPORT_LIMIT.limit({ key });
    if (!success) return json({ error: "rate_limited" }, 429);
  }
  const parsed = await parseBugReport(request);
  if (!parsed.ok) return json({ error: parsed.error }, parsed.status);
  const dest = bugReportDestinations(parsed.report.channel);
  // 「報告 LINE WORKS」は LINE WORKS のログインの人だけ (グループが報告者の LINE WORKS の id で決まるため)
  if (parsed.report.channel === "lineworks" && !isLineworksSender(sender)) {
    return json({ error: "lineworks_login_required" }, 400);
  }
  const receivedAtMs = Date.now();
  let prefix: string;
  try {
    prefix = await storeBugReport(env.CRASH_LOGS, parsed.report, sender, receivedAtMs);
  } catch (e) {
    console.log(`[bug_report] R2 put failed tenant=${sender.tenantId ?? "anonymous"}`, e);
    return json({ error: "storage_error" }, 502);
  }
  const mailed = dest.mail && (await notifyBugReportByEmail(env, parsed.report, sender, prefix, receivedAtMs));
  let lineworks = false;
  if (dest.lineworks && isLineworksSender(sender) && env.ALC_NOTIFY) {
    lineworks = true;
    await scheduleNotify(ctx, notifyBugReportByLineworks(env.ALC_NOTIFY, parsed.report, sender).then(() => undefined));
  }
  return json({ stored: prefix, mailed, lineworks });
}

/** POST /measurements 1 リクエストの item 数上限 (WS の 64KB message 上限に相当する暴走ガード)。 */
const MAX_BATCH_ITEMS = 100;

/**
 * POST /tenants/:tenantId/serial-ota で受け付ける target の allowlist (#279)。
 * URL・版・自由文字列は運ばない — allowlist の 1 語と、任意の端末の指定
 * (`device_id`、字種と長さを検査。Refs ippoan/alc-app#403) だけ。
 */
const SERIAL_OTA_TARGETS: ReadonlySet<string> = new Set(["timecard-station", "cores3"]);

/**
 * POST /measurements — Wi-Fi 客の上りバッチ (Refs ippoan/alc-app#109)。
 *
 * 1 件でも不正な item があれば batch ごと 400 で reject する (端末は同じ batch を
 * 再送する。同 seq 再送は rust 側 `UNIQUE (tenant, device, seq)` が冪等に吸収)。
 * 成功時は受理した seq の一覧を返す (デバイスの ack 消し込み用)。
 */
async function handleMeasurementsPost(request: Request, env: Env, url: URL): Promise<Response> {
  const auth = await authenticateDevice(request, env, url.origin);
  if (auth instanceof Response) return auth;
  if (auth.machineMissing) {
    return json({ error: "machine_token_required" }, 403);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  if (!Array.isArray(body)) {
    return json({ error: "invalid_body" }, 400);
  }
  if (body.length > MAX_BATCH_ITEMS) {
    return json({ error: "too_many_items" }, 400);
  }

  const items: ParsedMeasurement[] = [];
  for (let i = 0; i < body.length; i++) {
    const entry: unknown = body[i];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return json({ error: "invalid_item", index: i }, 400);
    }
    const parsed = parseMeasurementItem(entry as MeasurementInput);
    if (!parsed.ok) {
      return json({ error: parsed.error, index: i }, 400);
    }
    items.push(parsed.item);
  }
  if (items.length === 0) {
    // 空バッチは上流を叩かず即 accept (デバイス側の送信キュー空振り)。
    return json({ accepted: [] });
  }

  // crash_log は backend へ転送せず R2 に保存して完結 (alc-app-s3#43)。
  // R2 put 失敗は batch ごと 502 (端末が同じ batch を再送、put は seq key で冪等)。
  const crashItems = items.filter((item) => item.kind === CRASH_LOG_KIND);
  const forwardItems = items.filter((item) => item.kind !== CRASH_LOG_KIND);
  try {
    for (const item of crashItems) {
      await storeCrashLog(env.CRASH_LOGS, auth.tenantId, auth.deviceId, item, Date.now());
    }
  } catch (e) {
    console.log(`[crash_log] R2 put failed tenant=${auth.tenantId} device=${auth.deviceId}`, e);
    return json({ error: "storage_error" }, 502);
  }
  // メール通知は best-effort (失敗しても accept は返す)
  for (const item of crashItems) {
    await notifyCrashByEmail(env, auth.tenantId, auth.deviceId, item);
  }

  if (forwardItems.length > 0) {
    const result = await forwardMeasurements(
      env.AUTH_WORKER,
      auth.sharedSecret,
      auth.tenantId,
      auth.record.recordDeviceId,
      forwardItems,
      auth.dev,
      auth.record.viaDeviceId,
    );
    if (!result.ok) {
      // 詳細 (上流 body) は echo しない。端末は同じ batch を再送できる。
      return json({ error: result.error }, 502);
    }
  }
  return json({ accepted: items.map((item) => item.seq) });
}

export default {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      return new Response("ok");
    }

    if (url.pathname === "/ws") {
      return handleWebSocket(request, env, url);
    }
    if (url.pathname === "/watch-timecard") {
      return handleWatchTimecard(request, env, url);
    }
    if (url.pathname === "/watch-firmware") {
      return handleWatchTimecard(request, env, url, true);
    }
    if (url.pathname === "/firmware-published" && request.method === "POST") {
      return handleFirmwarePublished(request, env);
    }
    if (url.pathname === "/app-published" && request.method === "POST") {
      return handleAppPublished(request, env);
    }

    if (url.pathname === "/measurements" && request.method === "POST") {
      return handleMeasurementsPost(request, env, url);
    }
    if (url.pathname === "/device-screenshot") {
      const cors = deviceLogCorsHeaders(request.headers.get("Origin"));
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
      if (request.method === "POST") {
        const res = await handleDeviceScreenshotPost(request, env, url, ctx);
        for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
        return res;
      }
    }
    if (url.pathname === "/bug-report") {
      const cors = deviceLogCorsHeaders(request.headers.get("Origin"));
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
      if (request.method === "POST") {
        const res = await handleBugReportPost(request, env, url, ctx);
        for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
        return res;
      }
    }
    if (url.pathname === "/device-log") {
      const cors = deviceLogCorsHeaders(request.headers.get("Origin"));
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
      if (request.method === "POST") {
        const res = await handleDeviceLogPost(request, env, url, ctx);
        for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
        return res;
      }
    }

    // ── 内部 HTTP API (shared secret 認証) ──────────────────────────────────
    // ブラウザ打刻 (Refs ippoan/alc-app-s3#134)。alc-app の server route が
    // browser/kiosk JWT を introspect して tenant_id / device_id を決めた後に
    // 呼ぶ。**body は `{ card_id, measurement_id?, card_kind? }`** — kind も seq も DO 側が立てる。
    // dev端末の打刻かどうかは caller が introspect の結果から `X-Device-Dev: 1` で
    // 伝える (Refs ippoan/alc-app#387)。**ちょうど "1" のときだけ** dev として扱う。
    const punchMatch = url.pathname.match(
      /^\/tenants\/([^/]+)\/devices\/([^/]+)\/timecard-punch$/,
    );
    if (punchMatch && request.method === "POST") {
      const denied = await requireInternalAuth(request, env);
      if (denied) return denied;
      const fwd = new Request("https://recorder-hub.internal/timecard-punch", {
        method: "POST",
        headers: {
          "X-Recorder-Tenant-Id": decodeURIComponent(punchMatch[1]),
          "X-Recorder-Device-Id": decodeURIComponent(punchMatch[2]),
          "Content-Type": "application/json",
        },
        body: request.body,
      });
      setRecorderDev(fwd, request.headers.get(DEVICE_DEV_HEADER) === DEV_HEADER_VALUE);
      return hubStub(env, decodeURIComponent(punchMatch[1])).fetch(fwd);
    }

    const notifyMatch = url.pathname.match(/^\/tenants\/([^/]+)\/timecard-notify$/);
    if (notifyMatch && request.method === "POST") {
      const denied = await requireInternalAuth(request, env);
      if (denied) return denied;
      const fwd = new Request("https://recorder-hub.internal/timecard-notify", { method: "POST" });
      setRecorderDev(fwd, request.headers.get(DEVICE_DEV_HEADER) === DEV_HEADER_VALUE);
      return hubStub(env, decodeURIComponent(notifyMatch[1])).fetch(fwd);
    }

    const commandMatch = url.pathname.match(/^\/tenants\/([^/]+)\/devices\/([^/]+)\/command$/);
    if (commandMatch && request.method === "POST") {
      const denied = await requireInternalAuth(request, env);
      if (denied) return denied;
      const fwd = new Request("https://recorder-hub.internal/command", {
        method: "POST",
        headers: {
          "X-Recorder-Device-Id": decodeURIComponent(commandMatch[2]),
          "Content-Type": request.headers.get("Content-Type") ?? "application/json",
        },
        body: request.body,
      });
      return hubStub(env, decodeURIComponent(commandMatch[1])).fetch(fwd);
    }

    const serialOtaMatch = url.pathname.match(/^\/tenants\/([^/]+)\/serial-ota$/);
    if (serialOtaMatch && request.method === "POST") {
      const denied = await requireInternalAuth(request, env);
      if (denied) return denied;
      let body: { target?: unknown; device_id?: unknown };
      try {
        body = (await request.json()) as { target?: unknown; device_id?: unknown };
      } catch {
        return json({ error: "invalid_json" }, 400);
      }
      const target = typeof body.target === "string" ? body.target : "";
      if (!SERIAL_OTA_TARGETS.has(target)) {
        return json({ error: "invalid_target" }, 400);
      }
      // device_id は任意。**在るのに形が外れていたら合図ごと弾く** — 落として送ると
      // 「1 台だけ」のつもりの合図が端末の指定なしで全キオスクへ出る (Refs #403)
      const deviceId = body.device_id;
      if (deviceId !== undefined && !isOtaDeviceId(deviceId)) {
        return json({ error: "invalid_device_id" }, 400);
      }
      const fwd = new Request("https://recorder-hub.internal/serial-ota", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target, ...(deviceId !== undefined ? { device_id: deviceId } : {}) }),
      });
      return hubStub(env, decodeURIComponent(serialOtaMatch[1])).fetch(fwd);
    }

    // ファームの更新の状態 (Refs ippoan/alc-app#403)。body の検査と保存は DO 側
    const otaReportMatch = url.pathname.match(/^\/tenants\/([^/]+)\/ota-report$/);
    if (otaReportMatch && request.method === "POST") {
      const denied = await requireInternalAuth(request, env);
      if (denied) return denied;
      const fwd = new Request("https://recorder-hub.internal/ota-report", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: request.body,
      });
      return hubStub(env, decodeURIComponent(otaReportMatch[1])).fetch(fwd);
    }

    const otaStatusMatch = url.pathname.match(/^\/tenants\/([^/]+)\/ota-status$/);
    if (otaStatusMatch && request.method === "GET") {
      const denied = await requireInternalAuth(request, env);
      if (denied) return denied;
      return hubStub(env, decodeURIComponent(otaStatusMatch[1])).fetch(
        "https://recorder-hub.internal/ota-status",
      );
    }

    // 診断ログの読み出し (R2 `device-log/`、`device-log.ts`)。ota-status と同じ内部の口
    const deviceLogReadMatch = url.pathname.match(/^\/tenants\/([^/]+)\/device-log$/);
    if (deviceLogReadMatch && request.method === "GET") {
      const denied = await requireInternalAuth(request, env);
      if (denied) return denied;
      const tenantId = decodeURIComponent(deviceLogReadMatch[1]);
      if (tenantId.includes("/")) return json({ error: "invalid_tenant" }, 400);
      const parsed = parseDeviceLogQuery(url.searchParams);
      if (!parsed.ok) return json({ error: parsed.error }, 400);
      return json(await queryDeviceLog(env.CRASH_LOGS, tenantId, parsed.query));
    }

    // 指静脈の対応表 (Refs ippoan/alc-app#436)。body の検査と保存は DO 側
    const veinListMatch = url.pathname.match(
      /^\/tenants\/([^/]+)\/vein-list-(request|report|status)$/,
    );
    if (veinListMatch && request.method === (veinListMatch[2] === "status" ? "GET" : "POST")) {
      const denied = await requireInternalAuth(request, env);
      if (denied) return denied;
      const fwd = new Request(`https://recorder-hub.internal/vein-list-${veinListMatch[2]}`, {
        method: request.method,
        headers: { "Content-Type": "application/json" },
        body: veinListMatch[2] === "report" ? request.body : null,
      });
      return hubStub(env, decodeURIComponent(veinListMatch[1])).fetch(fwd);
    }

    // 旧アルコール検知機の PC が在るか (Refs ippoan/alc-app#1114)。body の検査と保存は DO 側
    const legacyAlcMatch = url.pathname.match(/^\/tenants\/([^/]+)\/legacy-alc-source$/);
    if (legacyAlcMatch && (request.method === "GET" || request.method === "POST")) {
      const denied = await requireInternalAuth(request, env);
      if (denied) return denied;
      const fwd = new Request("https://recorder-hub.internal/legacy-alc-source", {
        method: request.method,
        headers: { "Content-Type": "application/json" },
        body: request.method === "POST" ? request.body : null,
      });
      return hubStub(env, decodeURIComponent(legacyAlcMatch[1])).fetch(fwd);
    }

    // 開発用の遠隔操作 (Refs ippoan/alc-app-s3#352)。body の検査と宛先の確認は DO 側
    const kioskCmdMatch = url.pathname.match(/^\/tenants\/([^/]+)\/kiosk-command(-result)?$/);
    if (kioskCmdMatch && request.method === "POST") {
      const denied = await requireInternalAuth(request, env);
      if (denied) return denied;
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      const deviceId = request.headers.get("X-Recorder-Device-Id");
      if (kioskCmdMatch[2] && deviceId) headers["X-Recorder-Device-Id"] = deviceId;
      const fwd = new Request(`https://recorder-hub.internal/kiosk-command${kioskCmdMatch[2] ?? ""}`, {
        method: "POST",
        headers,
        body: request.body,
      });
      return hubStub(env, decodeURIComponent(kioskCmdMatch[1])).fetch(fwd);
    }

    const devicesMatch = url.pathname.match(/^\/tenants\/([^/]+)\/devices$/);
    if (devicesMatch && request.method === "GET") {
      const denied = await requireInternalAuth(request, env);
      if (denied) return denied;
      return hubStub(env, decodeURIComponent(devicesMatch[1])).fetch(
        "https://recorder-hub.internal/devices",
      );
    }

    const eventsMatch = url.pathname.match(/^\/tenants\/([^/]+)\/events$/);
    if (eventsMatch && request.method === "GET") {
      const denied = await requireInternalAuth(request, env);
      if (denied) return denied;
      return hubStub(env, decodeURIComponent(eventsMatch[1])).fetch(
        "https://recorder-hub.internal/events",
      );
    }

    const resultMatch = url.pathname.match(/^\/tenants\/([^/]+)\/commands\/([^/]+)\/result$/);
    if (resultMatch && request.method === "GET") {
      const denied = await requireInternalAuth(request, env);
      if (denied) return denied;
      return hubStub(env, decodeURIComponent(resultMatch[1])).fetch(
        `https://recorder-hub.internal/command-result/${resultMatch[2]}${url.searchParams.get("take") === "1" ? "?take=1" : ""}`,
      );
    }

    return new Response("Not Found", { status: 404 });
  },

  /**
   * cron (`wrangler.toml` `[triggers]`、30分おき・prod のみ、Refs #121)。
   * INTERNAL_SHARED_SECRET 未設定なら auth-worker を呼べないので何もしない
   * (server_error を返す先が無い cron なので log のみ)。
   */
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    // 点呼の席の見張り (seat-watch.ts)。バッテリーの取得とは独立に走らせる
    ctx.waitUntil(runSeatWatchCron(env));
    ctx.waitUntil(
      (async () => {
        const sharedSecret = await resolveSecret(env.INTERNAL_SHARED_SECRET);
        if (!sharedSecret) {
          console.log("[battery_cron] INTERNAL_SHARED_SECRET not configured, skip");
          return;
        }
        await runBatterySnapshotCron(env, sharedSecret, Date.now());
      })(),
    );
  },
} satisfies ExportedHandler<Env>;
