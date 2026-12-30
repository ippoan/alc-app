import { DurableObject } from "cloudflare:workers";
import type { Env } from "./index";
import {
  DEV_HEADER_VALUE,
  RECORDER_DEV_HEADER,
  RECORDER_MACHINE_MISSING_HEADER,
  RECORDER_RECORD_DEVICE_HEADER,
  RECORDER_VIA_DEVICE_HEADER,
  RECORDER_WATCHER_DEVICE_HEADER,
  resolveSecret,
} from "./auth";
import {
  buildTimecardPunch,
  CRASH_LOG_KIND,
  forwardMeasurements,
  notifyCrashByEmail,
  parseMeasurementItem,
  storeCrashLog,
  TEST_KIND,
  TIMECARD_KIND,
  type TimecardPunchInput,
} from "./measurements";
import { SeatAlarm } from "./seat-alarm";

/**
 * RecorderHub — テナント単位の Durable Object (Hibernatable WebSockets)。
 *
 * 上り (CoreS3 → server):
 *   - `{ type: "measurement", seq, recorded_at_ms?, kind?, session_id?, payload }`
 *       → auth-worker `/alc-internal-proxy` 経由で rust-alc-api
 *         `POST /api/hub/measurements` へ転送 → `{ type: "ack", seq }` を返す。
 *       転送失敗時は `{ type: "error", seq, message }` (端末は同じ seq で再送する。
 *       rust 側 `UNIQUE (tenant_id, device_id, seq)` が重複を冪等に吸収する)。
 *       tenant_id / device_id は WS attachment (= introspect 済み JWT claims) から
 *       注入する — ペイロード値は信用しない。
 *   - `{ type: "command_result", id, payload? }` → DO storage に保存 (10 分 TTL、
 *       `GET /command-result/:id` で取得)。
 *   - `{ type: "ping" }` → `{ type: "pong" }` (setWebSocketAutoResponse で
 *       hibernation を起こさず応答。完全一致しない serialization は handler fallback)。
 *
 * 上り (ブラウザ → server、Refs ippoan/alc-app-s3#134):
 *   - `POST /timecard-punch` (worker の内部 HTTP API から) → 端末の WS 打刻と
 *     **同じ 1 か所**で ingest 転送 + 購読者への合図を行う。
 *
 * 上り (運行管理者席の購読 → server、Refs ippoan/alc-app#1340):
 *   - `{ type: "seat_alarm", active }` → 席が止まった・直った。選んだ携帯の警報を鳴らす・止める (`seat-alarm.ts`)。
 *       席の見張りの結果も `POST /seat-alarm` (worker の内部だけ) から同じ所へ入る。
 *
 * 下り (server → CoreS3、issue #106 設計レビュー決定):
 *   - `POST /command` (worker の内部 HTTP API から) → 接続中デバイスへ
 *     `{ type: "command", id, payload }` を push。
 *
 * ファームの更新の状態 (Refs ippoan/alc-app#403):
 *   - `POST /ota-report` (worker の内部 HTTP API から) → キオスクが繋いでいる端末の
 *     版・更新の状態を DO storage に保存 (端末ごとに 1 件、7 日 TTL、200 件まで)。
 *   - `GET /ota-status` → 保存した報告の一覧。
 *
 * 指静脈の対応表 (Refs ippoan/alc-app#436):
 *   - `POST /vein-list-request` → キオスクと運行管理者席の購読へ `{ type: "vein_list_request" }` の合図
 *     (席の Vein Base も対応表を報告する — Refs ippoan/alc-app#862)。
 *   - `POST /vein-list-report` → キオスクの対応表 (モジュールの ID ↔ 乗務員) を DO storage に
 *     保存 (端末ごとに 1 件、7 日 TTL、200 件まで) し、キオスク以外の購読へ
 *     `{ type: "vein_list_updated" }` の合図。
 *   - `GET /vein-list-status` → 保存した対応表の一覧。
 *   - `POST /kiosk-command` → キオスクの購読へ開発用の遠隔操作の命令 `{ type: "kiosk_command", id, device_id, op, args }`。
 *   - `POST /kiosk-command-result` → キオスクの返事を `cmdres:<id>` に保存 (`GET /command-result/:id` で取る)。
 *
 * Hibernation 復帰: 接続 identity は in-memory に持たず、毎メッセージ
 * `ws.deserializeAttachment()` から読む (= 復帰後も転送先 tenant/device が壊れない)。
 * dev端末かどうか (Refs ippoan/alc-app#387) も同じ attachment に持つ。
 *
 * 下り (server → browser、device/setup ページの live update、Refs auth-worker
 * live update 要望): `GET /events` は SSE で接続中デバイス一覧の変化を push する。
 * `sseControllers` は in-memory (DO storage 非永続) — SSE は接続維持中しか
 * hibernation しない (ハンドラの fetch が生きている間は isolate も生きる) ため
 * 一覧を毎回 `getWebSockets()` から再計算すれば問題ない。SSE 接続自体が切れたら
 * (タブを閉じる等) controller を配列から外すだけで DO 側の状態は増えない。
 */

/** WS attachment。hibernation を跨いで identity を保持する。 */
interface WsAttachment {
  tenantId: string;
  /**
   * device 接続のみ。**購読 (watcher) 接続では未設定にする** —
   * `currentDeviceIds()` が全ソケットから拾うので、載せるとブラウザが
   * 「接続中デバイス」一覧に現れる (Refs ippoan/alc-app-s3#134)。
   */
  deviceId?: string;
  /**
   * dev端末の接続なら `true` (Refs ippoan/alc-app#387)。**本番では欄ごと載せない。**
   * 値は worker が introspect の結果から立てたもので、接続の間は変わらない。
   */
  dev?: true;
  /**
   * 記録に書く端末の ID (機体の鍵の証明があれば `alarm:<fingerprint>`、Refs ippoan/alc-cam#2)。
   * 無ければ `deviceId` で記録する (この欄より前に張られた接続・購読)。
   */
  recordDeviceId?: string;
  /** 証明があったときだけ: 接続の hub の ID (`hub_measurements.via_device_id`)。 */
  viaDeviceId?: string;
  /** 鍵の証明が要る段なのに無い接続なら `true`。測定を ack しない (接続・下りは生かす)。 */
  machineMissing?: true;
  /**
   * 運行管理者席の購読のみ: 席の鍵の ID (`alarm:<指紋>`)。`handleSeatPing` と席の警報 (`seat_alarm`) が席を見分けるのに使う。
   * `deviceId` とは別の欄なので「接続中デバイス」には出ない。
   */
  watcherDeviceId?: string;
}

/** device 接続だけが持つ記録の欄 (購読は持たない)。 */
interface RecordFields {
  recordDeviceId?: string;
  viaDeviceId?: string;
  machineMissing?: boolean;
}

/** attachment を組み立てる (dev・記録の欄は在るときだけ欄を作る)。 */
function buildAttachment(
  tenantId: string,
  deviceId: string | undefined,
  dev: boolean,
  record: RecordFields = {},
): WsAttachment {
  return {
    tenantId,
    ...(deviceId !== undefined ? { deviceId } : {}),
    ...(dev ? { dev: true as const } : {}),
    ...(record.recordDeviceId !== undefined ? { recordDeviceId: record.recordDeviceId } : {}),
    ...(record.viaDeviceId !== undefined ? { viaDeviceId: record.viaDeviceId } : {}),
    ...(record.machineMissing ? { machineMissing: true as const } : {}),
  };
}

/**
 * device 接続の attachment (`deviceId` が必ずある)。
 *
 * `WsAttachment.deviceId` は watcher のために optional なので、device 経路の
 * ハンドラはこちらを受け取る。**`webSocketMessage` の guard を通った後だけ**
 * 作れる — guard を消すと型でも落ちる。
 */
type DeviceAttachment = WsAttachment & { deviceId: string };

/** 上りメッセージ (JSON parse 後、field は全て untrusted)。 */
interface InboundMessage {
  type?: unknown;
  seq?: unknown;
  recorded_at_ms?: unknown;
  session_id?: unknown;
  kind?: unknown;
  payload?: unknown;
  id?: unknown;
  active?: unknown;
}

/** getWebSockets の device 絞り込み用 tag。 */
const DEVICE_TAG_PREFIX = "device:";

/**
 * 打刻更新の購読者 (ブラウザ) の tag。**device とは別の tag にする** —
 * 下り command は `getWebSockets(DEVICE_TAG_PREFIX + ...)` で配るので、
 * 別 tag にしておけば watcher には構造的に届かない (Refs ippoan/alc-app-s3#134)。
 */
const WATCH_TAG = "watch:timecard";

/**
 * 同じ購読者のうち **dev端末** の tag (Refs ippoan/alc-app#387)。
 *
 * dev端末の打刻は backend で本番の行と分けて持たれるので、合図も分ける:
 * dev の打刻は dev の購読者にだけ、本番の打刻は本番の購読者にだけ届く。
 * **購読者はどちらか片方の tag しか持たない** — 両方に付けると、本番の画面が
 * dev の打刻のたびに引き直しに行く (逆も)。
 */
const WATCH_DEV_TAG = "watch:timecard:dev";

/** 打刻した側 / 購読する側の dev に対応する tag。 */
function watchTagFor(dev: boolean): string {
  return dev ? WATCH_DEV_TAG : WATCH_TAG;
}

/**
 * シリアル OTA の合図 (`POST /serial-ota`) を受けるキオスク購読者だけの tag。
 * **別 tag にしておけば、キオスク以外の購読者と device には構造的に届かない**
 * (Refs ippoan/alc-app-s3#279)。
 */
const KIOSK_TAG = "watch:kiosk";

/**
 * 運行管理者席 (`device-tenko-manager`) の購読だけの tag。受けるのは開発用の遠隔操作の命令
 * (`kiosk_command`) と対応表の合図 (`vein_list_request`、Refs ippoan/alc-app#862)。
 * 対応表の更新 (`vein_list_updated`) の合図の tag は付けない (Refs ippoan/alc-app-s3#352)。
 *
 * 打刻の合図 (`timecard_punch`) は届ける — 点呼受付の「昨日・今日の点呼履歴」が席の鍵で打刻一覧を
 * 持つため。`watchTag` は付けずに `notifyTimecardPunch` が attachment の dev で振り分けて送る
 * (付けると `watchTag` 宛ての他の合図 = 対応表の更新まで席に届く)
 */
const MANAGER_SEAT_TAG = "watch:manager-seat";

/**
 * 運行管理者席の購読にも届けるシリアル OTA の合図の target (Refs ippoan/alc-app-s3#352)。
 * **`device_id` 付きのときだけ** — 席の Vein Base を管理者の一覧から 1 台指定で更新する。
 */
const SEAT_SERIAL_OTA_TARGET = "timecard-station";

/** ファームの配信の合図の購読 (`/watch-firmware`) だけの tag。テナントに依らない部屋の DO で使う */
const FIRMWARE_TAG = "watch:firmware";

/**
 * 購読 WS のサブプロトコル名。ブラウザは `["alc.timecard.v1", "<jwt>"]` を送り、
 * サーバはこちらだけを echo し返す (トークンを応答ヘッダーに乗せない)。
 */
export const WATCH_SUBPROTOCOL = "alc.timecard.v1";

/** command_result の storage key prefix。 */
const CMD_RESULT_PREFIX = "cmdres:";

/** command_result の保持期間 (この時間を過ぎたら次の書き込み時に prune)。 */
const CMD_RESULT_TTL_MS = 10 * 60 * 1000;

/**
 * 開発用の遠隔操作 (`POST /kiosk-command`) で送った命令の宛先の storage key prefix。
 * 返事 (`POST /kiosk-command-result`) が宛先の端末から来たかをこれで確かめる。保持は返事と同じ
 * ([`CMD_RESULT_TTL_MS`])。
 */
const KIOSK_CMD_PREFIX = "kcmd:";

/**
 * 返事を期限で**必ず**消す命令 (氏名が載る。Refs ippoan/alc-app#1114)。ほかの命令の返事は、次に返事を書き込んだときに
 * 期限切れを掃除するだけなので、書き込みが無ければ残り続ける。この命令だけは DO の alarm で消す
 */
const EXPIRING_KIOSK_OPS: ReadonlySet<string> = new Set(["legacy_alc_read"]);

/**
 * alarm で消す命令の期限 `{ expires_at_ms }` の storage key prefix。宛先の控え (`kcmd:`) とは別に持つ —
 * 控えは次の命令のときの掃除で先に消えることがあり、そこに期限を載せると返事だけが残りうる
 */
const KIOSK_EXPIRE_PREFIX = "kexp:";

/** 遠隔操作の宛先「つながっている全キオスク」(返事は端末ごとに `devices` へまとめる)。 */
const KIOSK_CMD_ALL = "*";

/** 遠隔操作の返事 1 通の上限 (バイト)。指静脈の記録の 16 進はキオスクが伏せて送る */
const KIOSK_CMD_RESULT_MAX_BYTES = 64 * 1024;

/** ファームの更新の報告 (`POST /ota-report`) の storage key prefix。 */
const OTA_STATE_PREFIX = "ota-state:";

/** 更新の報告の保持期間 (過ぎたものは一覧に出さず、次の書き込み時に prune)。 */
const OTA_STATE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** 更新の報告の件数の上限 (1 テナント = 1 DO あたり)。超える書き込みは古いものから消す。 */
const OTA_STATE_MAX = 200;

/** `storage.delete(keys)` に 1 回で渡せる key の数 (Durable Objects の KV API の上限)。 */
const STORAGE_DELETE_BATCH = 128;

/** 更新の合図・報告に載る端末の指定の字種と長さ (Refs ippoan/alc-app#403)。 */
const OTA_DEVICE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** 更新の合図 (`serial_ota`) と報告で受け付ける `device_id` か。 */
export function isOtaDeviceId(value: unknown): value is string {
  return typeof value === "string" && OTA_DEVICE_ID_RE.test(value);
}

/** 更新の報告の `phase` で受け付ける値。 */
const OTA_PHASES = [
  "idle",
  "downloading",
  "writing",
  "rebooting",
  "confirming",
  "done",
  "failed",
  "skipped",
] as const;
type OtaPhase = (typeof OTA_PHASES)[number];

/** 更新の報告の `kind` の長さ上限。 */
const OTA_KIND_MAX_LEN = 32;

/** 更新の報告の任意の文字列の欄と、その長さ上限。 */
const OTA_TEXT_KEYS = ["board", "flavor", "version", "target_version", "reason"] as const;
const OTA_TEXT_MAX_LEN = 64;

/** 更新の報告 1 件 (検査済み)。**無い値は key ごと持たない。** */
export interface OtaReport {
  device_id: string;
  kind: string;
  board?: string;
  flavor?: string;
  version?: string;
  target_version?: string;
  phase: OtaPhase;
  pct?: number;
  reason?: string;
  /** 報告したキオスクの画面 (web) の版 (Vein Station の行だけ。Refs ippoan/alc-app#813)。形は {@link APP_VERSION_RE} */
  app_version?: string;
  /**
   * 報告したキオスクのブラウザの Chrome の major 版 (UA の `Chrome/<major>`。Refs ippoan/alc-app#1062)。
   * 1〜{@link CHROME_VERSION_MAX} の整数だけ
   */
  chrome_version?: number;
}

/** `chrome_version` の上限 (形の検査は整数の範囲だけ。Refs ippoan/alc-app#1062) */
const CHROME_VERSION_MAX = 999;

/** 更新の結果の phase (次の idle の報告で消さずに `last_outcome` に残す)。 */
const OTA_OUTCOME_PHASES: readonly OtaPhase[] = ["done", "failed", "skipped"];

/** 最後に届いた更新の結果 (Refs ippoan/alc-app#813)。 */
export interface OtaOutcome {
  phase: OtaPhase;
  reason?: string;
  target_version?: string;
  at_ms: number;
}

/**
 * DO storage に置く形 (`GET /ota-status` はこれをそのまま返す)。
 * `last_outcome` は最後の done / failed / skipped、`requested_at_ms` は管理者が最後に
 * この端末へ合図を出した時刻。どちらも報告が上書きされても引き継ぐ (Refs ippoan/alc-app#813)。
 */
type OtaState = OtaReport & {
  reported_at_ms: number;
  last_outcome?: OtaOutcome;
  requested_at_ms?: number;
};

/**
 * 新しい報告に、前の保存行の `last_outcome` / `requested_at_ms` を引き継いで足す。
 * 新しい報告が結果 (done / failed / skipped) ならそれで `last_outcome` を作り直す。
 */
export function carryOtaState(
  report: OtaReport,
  prev: Partial<OtaState> | undefined,
  now: number,
): OtaReport & Pick<OtaState, "last_outcome" | "requested_at_ms"> {
  const next: OtaReport & Pick<OtaState, "last_outcome" | "requested_at_ms"> = { ...report };
  if (OTA_OUTCOME_PHASES.includes(report.phase)) {
    next.last_outcome = {
      phase: report.phase,
      ...(report.reason !== undefined ? { reason: report.reason } : {}),
      ...(report.target_version !== undefined ? { target_version: report.target_version } : {}),
      at_ms: now,
    };
  } else if (prev?.last_outcome) {
    next.last_outcome = prev.last_outcome;
  }
  if (typeof prev?.requested_at_ms === "number") next.requested_at_ms = prev.requested_at_ms;
  return next;
}

export type ParseOtaReportResult =
  | { ok: true; report: OtaReport }
  | { ok: false; error: "invalid_body" | "invalid_device_id" | "invalid_kind" | "invalid_phase" };

/**
 * 更新の報告の body を検査する (Refs ippoan/alc-app#403)。
 *
 * - 必須 (`device_id` / `kind` / `phase`) は形が外れたら報告ごと弾く。
 * - 任意の欄は形が外れたら**その欄だけ捨てる** — 飾りの欄 1 つを理由に、更新の状態
 *   (`phase`) の報告そのものを失わないため (`normalizeSessionId` と同じ倒し方)。
 * - ここに挙げた key だけを取り出す。未知の key は保存しない。
 */
export function parseOtaReport(body: unknown): ParseOtaReportResult {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "invalid_body" };
  }
  const src = body as Record<string, unknown>;
  const deviceId = src.device_id;
  if (!isOtaDeviceId(deviceId)) {
    return { ok: false, error: "invalid_device_id" };
  }
  const kind = src.kind;
  if (typeof kind !== "string" || kind.length < 1 || kind.length > OTA_KIND_MAX_LEN) {
    return { ok: false, error: "invalid_kind" };
  }
  const phase = OTA_PHASES.find((p) => p === src.phase);
  if (phase === undefined) {
    return { ok: false, error: "invalid_phase" };
  }
  const report: OtaReport = { device_id: deviceId, kind, phase };
  for (const key of OTA_TEXT_KEYS) {
    const value = src[key];
    if (typeof value === "string" && value.length <= OTA_TEXT_MAX_LEN) report[key] = value;
  }
  const pct = src.pct;
  if (typeof pct === "number" && Number.isInteger(pct) && pct >= 0 && pct <= 100) {
    report.pct = pct;
  }
  if (typeof src.app_version === "string" && APP_VERSION_RE.test(src.app_version)) {
    report.app_version = src.app_version;
  }
  const chromeVersion = src.chrome_version;
  if (
    typeof chromeVersion === "number" &&
    Number.isInteger(chromeVersion) &&
    chromeVersion >= 1 &&
    chromeVersion <= CHROME_VERSION_MAX
  ) {
    report.chrome_version = chromeVersion;
  }
  return { ok: true, report };
}

/** 保存した時刻 (`stampKey` の欄) が無い、または TTL を過ぎた記録か。 */
function isExpired(value: unknown, stampKey: string, ttlMs: number, now: number): boolean {
  const stamp = (value as Record<string, unknown> | null | undefined)?.[stampKey];
  return typeof stamp !== "number" || !stamp || now - stamp > ttlMs;
}

/** 指静脈の対応表の報告 (`POST /vein-list-report`) の storage key prefix。 */
const VEIN_LIST_PREFIX = "vein-list:";

/**
 * 旧アルコール検知機の PC が在る印 (`POST /legacy-alc-source`、Refs ippoan/alc-app#1114) の storage key prefix。
 * 中身は端末の id と最後に知らせた時刻だけ (フォルダの場所・氏名は来ない)。この DO はテナントごとなので、別のテナントの
 * 印は見えない。**同じテナントの中の会社・営業所では分かれない**。画面の「旧検知機」タブを出すかだけに使い、記録を読む
 * 認可には関係しない (条件と注意は web の `ManagerDashboard.vue` のタブの定義の所)
 */
const LEGACY_ALC_SOURCE_PREFIX = "legacy-alc-src:";
/** 知らせが途絶えた端末を数えなくなるまで */
const LEGACY_ALC_SOURCE_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const LEGACY_ALC_SOURCE_MAX = 50;

/** 対応表の保持期間と件数の上限 (ファームの更新の報告と同じ)。 */
const VEIN_LIST_TTL_MS = OTA_STATE_TTL_MS;
const VEIN_LIST_MAX = OTA_STATE_MAX;

/** モジュールの ID の範囲 (ファームの `VEIN SYNC` が受ける 10〜100)。 */
const VEIN_MODULE_ID_MIN = 10;
const VEIN_MODULE_ID_MAX = 100;

/** 乗務員の id の字種と長さ (UUID を想定)。 */
const VEIN_EMPLOYEE_ID_RE = /^[A-Za-z0-9-]{1,64}$/;

/** 記録を登録した端末の id (端末の token の sub。`alarm:<鍵の指紋>` も有る) の字種と長さ。 */
const VEIN_REGISTERED_DEVICE_RE = /^[A-Za-z0-9:_-]{1,64}$/;

/** 世代の番号として受け付ける値の上限。 */
const VEIN_GENERATION_MAX = 100000;

/** 版 (サーバーの `updated_at`) の長さ上限。 */
const VEIN_VERSION_MAX_LEN = 64;

/** モジュールが答える登録人数・上限として受け付ける値の上限。 */
const VEIN_MODULE_COUNT_MAX = 1000;

/** 対応表の 1 行 (検査済み)。**生体データは持たない** — どの ID に誰を置いたかだけ。 */
export interface VeinListEntry {
  module_id: number;
  employee_id: string;
  approved: boolean;
  version?: string;
  /** 記録を登録した端末の id (サーバーの `registered_device_id`)。分からなければ持たない */
  registered_device_id?: string;
  /** 置いている記録の世代の番号 (その人の通し番号。Refs ippoan/alc-app#745)。古い端末は持たない */
  generation?: number;
  /** その場で撮った記録 (native) を置いている。古い端末は持たない */
  native?: true;
}

/** 対応表の報告 1 件 (検査済み)。モジュールが答えなかった値は key ごと持たない。 */
export interface VeinListReport {
  device_id: string;
  entries: VeinListEntry[];
  module_users?: number;
  module_max?: number;
  /** 報告したキオスクの画面 (web) の版 (本番はタグ `v0.0.639`、staging は commit SHA。Refs ippoan/alc-app#813)。古い画面は送らない */
  app_version?: string;
}

/** 画面の版の形 (字種 `[0-9A-Za-z.+-]`・長さ 64 まで。staging の commit SHA 40 字も入る)。外れたら捨てる */
const APP_VERSION_RE = /^[0-9A-Za-z.+-]{1,64}$/;

type VeinListState = VeinListReport & { reported_at_ms: number };

export type ParseVeinListReportResult =
  | { ok: true; report: VeinListReport }
  | { ok: false; error: "invalid_body" | "invalid_device_id" | "invalid_entries" };

function isVeinModuleCount(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= VEIN_MODULE_COUNT_MAX
  );
}

/** 対応表の 1 行を検査する。形が外れていれば null。 */
function parseVeinListEntry(value: unknown): VeinListEntry | null {
  const src = value as Record<string, unknown> | null | undefined;
  const moduleId = src?.module_id;
  const employeeId = src?.employee_id;
  if (
    typeof moduleId !== "number" ||
    !Number.isInteger(moduleId) ||
    moduleId < VEIN_MODULE_ID_MIN ||
    moduleId > VEIN_MODULE_ID_MAX ||
    typeof employeeId !== "string" ||
    !VEIN_EMPLOYEE_ID_RE.test(employeeId) ||
    typeof src?.approved !== "boolean"
  ) {
    return null;
  }
  const entry: VeinListEntry = { module_id: moduleId, employee_id: employeeId, approved: src.approved };
  const version = src.version;
  if (typeof version === "string" && version.length <= VEIN_VERSION_MAX_LEN) entry.version = version;
  const registered = src.registered_device_id;
  if (typeof registered === "string" && VEIN_REGISTERED_DEVICE_RE.test(registered)) {
    entry.registered_device_id = registered;
  }
  // 世代の番号と「その場で撮った記録」の印は任意。形が外れた値は、行ごと弾かずにその欄だけ捨てる
  const generation = src.generation;
  if (typeof generation === "number" && Number.isInteger(generation) && generation >= 1 && generation <= VEIN_GENERATION_MAX) {
    entry.generation = generation;
  }
  if (src.native === true) entry.native = true;
  return entry;
}

/**
 * 指静脈の対応表の報告を検査する (Refs ippoan/alc-app#436)。
 *
 * - **行が 1 つでも外れていたら報告ごと弾く** — 1 行を黙って落とすと、管理画面が
 *   「その ID は空いている」と誤って見せる。
 * - 行の数はモジュールの ID の数 (91) まで。
 * - モジュールの登録人数・上限は任意 (読めなかったキオスクは送らない)。形が外れたら
 *   その欄だけ捨てる。
 */
export function parseVeinListReport(body: unknown): ParseVeinListReportResult {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "invalid_body" };
  }
  const src = body as Record<string, unknown>;
  if (!isOtaDeviceId(src.device_id)) {
    return { ok: false, error: "invalid_device_id" };
  }
  const rows = src.entries;
  if (!Array.isArray(rows) || rows.length > VEIN_MODULE_ID_MAX - VEIN_MODULE_ID_MIN + 1) {
    return { ok: false, error: "invalid_entries" };
  }
  const entries: VeinListEntry[] = [];
  for (const row of rows) {
    const entry = parseVeinListEntry(row);
    if (!entry) return { ok: false, error: "invalid_entries" };
    entries.push(entry);
  }
  const report: VeinListReport = { device_id: src.device_id, entries };
  if (isVeinModuleCount(src.module_users)) report.module_users = src.module_users;
  if (isVeinModuleCount(src.module_max)) report.module_max = src.module_max;
  if (typeof src.app_version === "string" && APP_VERSION_RE.test(src.app_version)) {
    report.app_version = src.app_version;
  }
  return { ok: true, report };
}

/** 上り 1 メッセージの上限 (これ以上は parse せず reject)。 */
const MAX_MESSAGE_BYTES = 64 * 1024;

/**
 * `ws.close()` に**渡せない** close code。
 *
 * - `1005` … 相手が close frame に status を載せなかった
 * - `1006` … close frame 無しで切れた (異常終了)
 *
 * どちらも「受け取る側が状況を表すための値」で、送ることはできない。
 * workerd は `TypeError: Invalid WebSocket close code: 1005.` を投げる。
 */
const RESERVED_CLOSE_CODES = new Set([1005, 1006]);

/**
 * 相手の close code を、そのまま `ws.close()` へ渡せる値に丸める。
 *
 * **これは異常系の保険ではなく、定常的に通る経路。** ブラウザの
 * `ws.close()` を**引数なし**で呼ぶと相手側は `1005` になる — キオスクの購読は
 * まさにそれ (`web/app/composables/useTimecardWatch.ts` の `stop()`)。回線が
 * 黙って切れれば `1006`。
 *
 * 丸めずに投げると `webSocketClose` がそこで止まり、**続きの
 * `broadcastDevices()` に到達しない** → `/events` の「接続中デバイス一覧」が
 * 切断後も古いまま残る (Refs ippoan/rust-alc-api#644)。
 */
export function closeCodeForEcho(code: number): number {
  return RESERVED_CLOSE_CODES.has(code) ? 1000 : code;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

export class RecorderHub extends DurableObject<Env> {
  /** 接続中の SSE クライアント (`/events`)。DO storage には持たない (in-memory のみ)。 */
  private readonly sseControllers = new Set<ReadableStreamDefaultController<Uint8Array>>();

  /**
   * ブラウザ打刻に採番した直近の seq (in-memory)。**永続化しない** —
   * hibernation から復帰すると 0 に戻るが、そのときは `Date.now()` の方が
   * 大きいので単調性は壊れない。
   */
  private lastPunchSeq = 0;

  /** 席の警報の状態と送信 (`seat-alarm.ts`)。 */
  private readonly seatAlarm: SeatAlarm;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.seatAlarm = new SeatAlarm(ctx.storage, env, (atMs) => this.reserveAlarm(atMs));
    // keepalive ping は hibernation を起こさず runtime が応答する (文字列完全一致)。
    ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair(
        JSON.stringify({ type: "ping" }),
        JSON.stringify({ type: "pong" }),
      ),
    );
  }

  /**
   * worker (src/index.ts) からの内部呼び出しのみを想定。認証 (device JWT introspect /
   * INTERNAL_SHARED_SECRET) は worker 側で完了しており、identity は
   * `X-Recorder-Tenant-Id` / `X-Recorder-Device-Id` ヘッダーで受け取る。
   * dev端末かどうかは `X-Recorder-Dev` (worker が必ず上書きする) で受け取る。
   */
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/connect") {
      return this.handleConnect(request);
    }
    if (url.pathname === "/watch") {
      return this.handleWatch(request);
    }
    if (url.pathname === "/serial-ota" && request.method === "POST") {
      return this.handleSerialOta(request);
    }
    if (url.pathname === "/ota-report" && request.method === "POST") {
      return this.handleOtaReport(request);
    }
    if (url.pathname === "/ota-status" && request.method === "GET") {
      return this.handleOtaStatus();
    }
    if (url.pathname === "/vein-list-request" && request.method === "POST") {
      return this.handleVeinListRequest();
    }
    if (url.pathname === "/vein-list-report" && request.method === "POST") {
      return this.handleVeinListReport(request);
    }
    if (url.pathname === "/vein-list-status" && request.method === "GET") {
      return this.handleVeinListStatus();
    }
    if (url.pathname === "/legacy-alc-source" && request.method === "POST") {
      return this.handleLegacyAlcSourceReport(request);
    }
    if (url.pathname === "/legacy-alc-source" && request.method === "GET") {
      const sources = await this.listDeviceReports(LEGACY_ALC_SOURCE_PREFIX, LEGACY_ALC_SOURCE_TTL_MS);
      return json({ present: sources.length > 0 });
    }
    if (url.pathname === "/firmware-published" && request.method === "POST") {
      return this.handleFirmwarePublished(request);
    }
    if (url.pathname === "/kiosk-command" && request.method === "POST") {
      return this.handleKioskCommand(request);
    }
    if (url.pathname === "/kiosk-command-result" && request.method === "POST") {
      return this.handleKioskCommandResult(request);
    }
    if (url.pathname === "/timecard-punch" && request.method === "POST") {
      return this.handleTimecardPunch(request);
    }
    if (url.pathname === "/timecard-notify" && request.method === "POST") {
      // 点呼・測定の書き込みで、打刻一覧の行の表示が変わった (打刻は増えていない)
      this.notifyTimecardPunch(request.headers.get(RECORDER_DEV_HEADER) === DEV_HEADER_VALUE);
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/command" && request.method === "POST") {
      return this.handleCommand(request);
    }
    if (url.pathname === "/devices" && request.method === "GET") {
      return this.handleDevices();
    }
    if (url.pathname === "/seat-ping" && request.method === "GET") {
      return this.handleSeatPing(url.searchParams.get("device_id") ?? "");
    }
    if (url.pathname === "/seat-alarm" && request.method === "POST") {
      // 席の見張りの結果 (`seat-watch.ts` 専用。worker の外には出さない)
      await this.seatAlarm.set(await request.json());
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/events" && request.method === "GET") {
      return this.handleEvents();
    }
    const resultMatch = url.pathname.match(/^\/command-result\/([^/]+)$/);
    if (resultMatch && request.method === "GET") {
      return this.handleCommandResultGet(decodeURIComponent(resultMatch[1]), url.searchParams.get("take") === "1");
    }
    return json({ error: "not_found" }, 404);
  }

  // ── WS 受口 ────────────────────────────────────────────────────────────────

  /**
   * 打刻更新の購読 WS (上りは運行管理者席の `seat_alarm` だけ)。
   *
   * **attachment に `deviceId` を載せない。** `currentDeviceIds()` は全ソケットを
   * 走査して `attachment.deviceId` を拾うので、載せると**キオスクが「接続中
   * デバイス」一覧に現れ、SSE で管理画面に配信される**。
   *
   * その結果 `webSocketMessage` は (deviceId が無いので) この接続からの上りを
   * 1011 で切る。**それが意図した挙動** — 上りを受けると「ブラウザから DO を叩く口」になる。
   * 例外は運行管理者席 (`watcherDeviceId` を持つ購読) の `seat_alarm` だけ (Refs ippoan/alc-app#1340) —
   * 機械が止まった席は鍵を取り直せず HTTP では知らせられないので、張ってあるこの接続で受ける。
   * どの席かは attachment から決め、frame の中身では決めない。keep-alive の ping は constructor の
   * `setWebSocketAutoResponse` が `webSocketMessage` を通さずに返すので成立する。
   */
  private handleWatch(request: Request): Response {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket", { status: 426 });
    }
    const tenantId = request.headers.get("X-Recorder-Tenant-Id") ?? "";
    if (!tenantId) {
      return json({ error: "missing_identity" }, 400);
    }
    // worker (src/index.ts) が introspect 済み判定から必ず上書きして付けるヘッダー
    // (Refs #279)。kiosk だけ `KIOSK_TAG` を足す — シリアル OTA の合図の宛先になる。
    const kind = request.headers.get("X-Recorder-Watcher-Kind");
    const isKiosk = kind === "kiosk";
    // 合図の tag は dev / 本番のどちらか片方だけ (Refs ippoan/alc-app#387)。
    // `KIOSK_TAG` (シリアル OTA の合図) は dev を問わない — 端末の firmware の話で、
    // 記録の区別とは関係が無い。
    const dev = request.headers.get(RECORDER_DEV_HEADER) === DEV_HEADER_VALUE;
    const watchTag = watchTagFor(dev);
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(
      pair[1],
      kind === "firmware"
        ? [FIRMWARE_TAG]
        : kind === "manager-seat"
          ? [MANAGER_SEAT_TAG]
          : isKiosk
            ? [watchTag, KIOSK_TAG]
            : [watchTag],
    );
    const watcherDeviceId = kind === "manager-seat" ? request.headers.get(RECORDER_WATCHER_DEVICE_HEADER) : null;
    pair[1].serializeAttachment({
      ...buildAttachment(tenantId, undefined, dev),
      ...(watcherDeviceId ? { watcherDeviceId } : {}),
    } satisfies WsAttachment);
    // サブプロトコルを 1 つも返さないとブラウザが即座に閉じる。
    // **トークン側を返してはいけない** (応答ヘッダーに秘密が乗る)
    return new Response(null, {
      status: 101,
      webSocket: pair[0],
      headers: { "Sec-WebSocket-Protocol": WATCH_SUBPROTOCOL },
    });
  }

  /**
   * 席の画面が最後に keep-alive の ping を送った時刻 (席の見張り `seat-watch.ts` 専用。worker の外には出さない)。
   * 購読の認証は張るときだけなので、席の鍵が切れて返事ができない画面でも ping は続く。
   * `deviceId` は設定の書き方 (`alarm-<指紋>`)。つながっていない・ping がまだ無いなら null
   */
  private handleSeatPing(deviceId: string): Response {
    let last: number | null = null;
    for (const ws of this.ctx.getWebSockets(MANAGER_SEAT_TAG)) {
      const attachment = ws.deserializeAttachment() as WsAttachment | null;
      if (attachment?.watcherDeviceId?.replace(":", "-") !== deviceId) continue;
      const at = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime();
      if (at !== undefined && (last === null || at > last)) last = at;
    }
    return json({ last_ping_ms: last });
  }

  /**
   * 打刻が入った・打刻一覧の行の表示が変わったことを購読者へ知らせる (**合図のみ**)。
   *
   * # 何が通知され、何が通知されないか
   *
   * 通知するのは **この DO を通った打刻**:
   *
   * - WS 経由の打刻 (NFC タイムカード端末) — `handleMeasurement`
   * - ブラウザ (キオスク / 管理画面) の打刻 — `handleTimecardPunch`。
   *   alc-app の server route (`POST /api/timecard/punch`) が RECORDER binding
   *   でここへ回す。**rust-alc-api を直に叩かせない**のは、直行させると
   *   この合図が鳴らないため (Refs ippoan/alc-app-s3#134)
   * - 点呼・測定の書き込み (完了・判定・中断・取消) — `POST /timecard-notify`。
   *   alc-app の `/api/proxy` が書き込みの成功後に呼ぶ。打刻は作らない
   *
   * 通らないのは `POST /measurements` (Wi-Fi 客の上り) だけ — Worker 側で
   * 処理して DO を経由しない。あちらは打刻端末の経路ではない。
   *
   * **発生源はこの 1 メソッドのまま保つこと。** 呼び出し側を増やすのは
   * 「打刻を作る経路」がここを通るようにする形でだけ行う — 別の場所から
   * 合図を出し始めると、増えるたびに「鳴らない経路」が生まれる。
   *
   * # dev端末 (Refs ippoan/alc-app#387)
   *
   * `dev` は**打刻した側**の区別。同じ側の購読者 (`watchTagFor`) にだけ送る。
   */
  private notifyTimecardPunch(dev: boolean): void {
    for (const ws of this.ctx.getWebSockets(watchTagFor(dev))) {
      this.send(ws, { type: "timecard_punch" });
    }
    // 運行管理者席の購読にも、打刻した側と同じ dev の席にだけ送る (点呼受付の点呼履歴)
    for (const ws of this.ctx.getWebSockets(MANAGER_SEAT_TAG)) {
      const attachment = ws.deserializeAttachment() as WsAttachment | null;
      if ((attachment?.dev === true) === dev) this.send(ws, { type: "timecard_punch" });
    }
  }

  /**
   * シリアル OTA の合図 (内部 route `POST /serial-ota`、worker 側で
   * `INTERNAL_SHARED_SECRET` 認証 + target allowlist を検査済み)。
   *
   * **`KIOSK_TAG` の購読者にだけ**送る — device の下り command 経路
   * (`DEVICE_TAG_PREFIX`) にも admin/manager の watcher にも届かない。
   * ユーザー決定により宛先はテナント内の全キオスクへ一斉、結果はサーバに
   * 返さない (送った本数だけ返す。Refs ippoan/alc-app-s3#279)。
   *
   * `device_id` (どの端末を更新するか、Refs ippoan/alc-app#403) が在るときは合図に
   * 載せる。**宛先はここでは絞らない** — 購読の attachment は端末を持たないので、
   * キオスクの側が「自分に繋がっている端末か」を見て実行する。`device_id` が無い
   * 合図は今までどおりの形で、key ごと足さない。
   *
   * **指静脈端末 (`timecard-station`) を 1 台指定した合図だけは `MANAGER_SEAT_TAG` にも送る**
   * (Refs ippoan/alc-app-s3#352)。運行管理者席に繋がる Vein Base も管理者の一覧から 1 台ずつ
   * 更新するため。席の側も `device_id` が自分の端末と一致したときだけ実行する。
   * `device_id` の無い一斉配信と `cores3` は今までどおりキオスクだけ。
   */
  private async handleSerialOta(request: Request): Promise<Response> {
    let body: { target?: unknown; device_id?: unknown } = {};
    try {
      body = (await request.json()) as { target?: unknown; device_id?: unknown };
    } catch {
      // worker 側で JSON validity は検査済みだが、内部呼び出しの保険として fail-closed
      return json({ error: "invalid_json" }, 400);
    }
    const target = typeof body.target === "string" ? body.target : "";
    const deviceId = body.device_id;
    const toSeats = target === SEAT_SERIAL_OTA_TARGET && isOtaDeviceId(deviceId);
    const sockets = [
      ...this.ctx.getWebSockets(KIOSK_TAG),
      ...(toSeats ? this.ctx.getWebSockets(MANAGER_SEAT_TAG) : []),
    ];
    for (const ws of sockets) {
      this.send(ws, {
        type: "serial_ota",
        target,
        ...(isOtaDeviceId(deviceId) ? { device_id: deviceId } : {}),
      });
    }
    // 1 台指定の合図は、その端末の保存行に合図の時刻を残す (管理画面の「合図待ち」。
    // 行が無ければ何もしない。Refs ippoan/alc-app#813)
    if (isOtaDeviceId(deviceId)) {
      const key = OTA_STATE_PREFIX + deviceId;
      const state = await this.ctx.storage.get<OtaState>(key);
      if (state) await this.ctx.storage.put(key, { ...state, requested_at_ms: Date.now() });
    }
    return json({ sent: sockets.length });
  }

  private handleConnect(request: Request): Response {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket", { status: 426 });
    }
    const tenantId = request.headers.get("X-Recorder-Tenant-Id") ?? "";
    const deviceId = request.headers.get("X-Recorder-Device-Id") ?? "";
    if (!tenantId || !deviceId) {
      return json({ error: "missing_identity" }, 400);
    }

    // 同一 device の旧接続 (ネットワーク断後のゾンビ) は閉じて置き換える。
    for (const old of this.ctx.getWebSockets(DEVICE_TAG_PREFIX + deviceId)) {
      try {
        old.close(1012, "replaced by new connection");
      } catch {
        // already closed
      }
    }

    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1], [DEVICE_TAG_PREFIX + deviceId]);
    // identity は attachment に載せ、hibernation 復帰後も deserializeAttachment で読む。
    const dev = request.headers.get(RECORDER_DEV_HEADER) === DEV_HEADER_VALUE;
    // 記録の ID は接続の ID と違うときだけ持つ (証明の無い接続の attachment は従来の形のまま)
    const recordDeviceId = request.headers.get(RECORDER_RECORD_DEVICE_HEADER) || undefined;
    pair[1].serializeAttachment(
      buildAttachment(tenantId, deviceId, dev, {
        recordDeviceId: recordDeviceId !== deviceId ? recordDeviceId : undefined,
        viaDeviceId: request.headers.get(RECORDER_VIA_DEVICE_HEADER) || undefined,
        machineMissing: request.headers.get(RECORDER_MACHINE_MISSING_HEADER) === DEV_HEADER_VALUE,
      }),
    );
    this.send(pair[1], { type: "connected" });
    this.broadcastDevices();

    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string") {
      this.send(ws, { type: "error", message: "binary_not_supported" });
      return;
    }
    if (message.length > MAX_MESSAGE_BYTES) {
      this.send(ws, { type: "error", message: "message_too_large" });
      return;
    }

    let msg: InboundMessage;
    try {
      msg = JSON.parse(message) as InboundMessage;
    } catch {
      this.send(ws, { type: "error", message: "invalid_json" });
      return;
    }

    const raw = ws.deserializeAttachment() as WsAttachment | null;
    if (raw?.watcherDeviceId && msg?.type === "seat_alarm" && typeof msg.active === "boolean") {
      await this.seatAlarm.set({
        tenantId: raw.tenantId,
        seatId: raw.watcherDeviceId,
        active: msg.active,
        dev: raw.dev === true,
      });
      return;
    }
    if (!raw?.tenantId || !raw.deviceId) {
      // device 接続なら想定外 (accept 時に必ず載せている)。
      // **購読 (watcher) 接続はここに落ちるのが正しい** — deviceId を持たず、
      // 上で受けた席の `seat_alarm` のほかは上りを受け付けないため (Refs ippoan/alc-app-s3#134)。
      ws.close(1011, "missing attachment");
      return;
    }
    const attachment: DeviceAttachment = {
      tenantId: raw.tenantId,
      deviceId: raw.deviceId,
      ...(raw.dev === true ? { dev: true as const } : {}),
      ...(raw.recordDeviceId ? { recordDeviceId: raw.recordDeviceId } : {}),
      ...(raw.viaDeviceId ? { viaDeviceId: raw.viaDeviceId } : {}),
      ...(raw.machineMissing === true ? { machineMissing: true as const } : {}),
    };

    switch (msg.type) {
      case "measurement":
        await this.handleMeasurement(ws, attachment, msg);
        return;
      case "command_result":
        await this.handleCommandResult(ws, attachment, msg);
        return;
      case "ping":
        // auto-response (文字列完全一致) に乗らない serialization 向け fallback。
        this.send(ws, { type: "pong" });
        return;
      default:
        this.send(ws, { type: "error", message: "unknown_type" });
    }
  }

  /**
   * 切断の後始末。**`broadcastDevices()` に必ず到達させること**が本体。
   *
   * 相手の close code をそのまま `ws.close()` へ渡すと `1005` / `1006` で
   * 投げる (`closeCodeForEcho` の doc 参照)。丸めたうえで **try/catch でも
   * 囲む** — 将来 workerd が別の code を拒むようになっても、デバイス一覧の
   * 更新だけは落とさない。
   *
   * `console.log` は切断の切り分け用。**サーバが切ったのか回線が切れたのか**は
   * この code / reason でしか分からず、端末側のログは両者を区別せず
   * 「サーバ側から切断」と書く (alc-app-s3 `ws_uplink.rs` の
   * `WebSocketEventType::Disconnected | Close(_) | Closed` が 1 つに潰れる)。
   */
  async webSocketClose(ws: WebSocket, code: number, reason: string, wasClean: boolean): Promise<void> {
    console.log(`[ws] close code=${code} clean=${wasClean} reason=${reason}`);
    try {
      ws.close(closeCodeForEcho(code), reason);
    } catch (e) {
      // 閉じ返せなくても一覧の更新は続ける (相手は既に居ない)
      console.log(`[ws] close echo failed code=${code}`, e);
    }
    this.broadcastDevices();
  }

  async webSocketError(ws: WebSocket, _error: unknown): Promise<void> {
    ws.close(1011, "WebSocket error");
  }

  // ── 上り: ブラウザ打刻 → ingest 転送 + 合図 ───────────────────────────────

  /**
   * ブラウザ (キオスク / 管理画面) の打刻 (Refs ippoan/alc-app-s3#134)。
   *
   * 認証は worker 側で完了している (`INTERNAL_SHARED_SECRET` + browser/kiosk JWT
   * の introspect)。identity はヘッダーで受け取り、**body からは読まない**。
   *
   * **DO を経由させるのがこの経路の目的**: ingest 転送のあとに
   * `notifyTimecardPunch()` を呼ぶ 1 か所を、端末の WS 打刻と共有できる。
   *
   * 端末と違って再送の仕組みが無い (ブラウザは応答を見て諦める) ので、
   * seq は冪等キーではなく**衝突しない採番**でよい。`Date.now()` を基準に、
   * 同じミリ秒に 2 件来ても DO 内で単調増加させる
   * (`UNIQUE (tenant_id, device_id, seq)` に当たらないため)。
   */
  private async handleTimecardPunch(request: Request): Promise<Response> {
    const tenantId = request.headers.get("X-Recorder-Tenant-Id") ?? "";
    const deviceId = request.headers.get("X-Recorder-Device-Id") ?? "";
    if (!tenantId || !deviceId) {
      return json({ error: "missing_identity" }, 400);
    }
    // dev端末の打刻か (worker が caller の `X-Device-Dev: 1` から立てる、#387)
    const dev = request.headers.get(RECORDER_DEV_HEADER) === DEV_HEADER_VALUE;
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return json({ error: "invalid_json" }, 400);
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return json({ error: "invalid_body" }, 400);
    }
    const built = buildTimecardPunch(body as TimecardPunchInput, this.nextPunchSeq(Date.now()));
    if (!built.ok) {
      return json({ error: built.error }, 400);
    }
    const sharedSecret = await resolveSecret(this.env.INTERNAL_SHARED_SECRET);
    if (!sharedSecret) {
      return json({ error: "server_error" }, 503);
    }
    const result = await forwardMeasurements(
      this.env.AUTH_WORKER,
      sharedSecret,
      tenantId,
      deviceId,
      [built.item],
      dev,
    );
    if (!result.ok) {
      // 詳細 (上流 body) は echo しない。ブラウザは打ち直せる
      return json({ error: result.error }, 502);
    }
    // 合図は backend が受理した後 (WS 経路の ack と同じ順序)
    this.notifyTimecardPunch(dev);
    return json({ seq: built.item.seq }, 202);
  }

  /** ブラウザ打刻の seq を採番する (同ミリ秒でも DO 内で単調増加)。 */
  private nextPunchSeq(nowMs: number): number {
    const seq = Math.max(nowMs, this.lastPunchSeq + 1);
    this.lastPunchSeq = seq;
    return seq;
  }

  // ── 上り: measurement → ingest 転送 ───────────────────────────────────────

  private async handleMeasurement(
    ws: WebSocket,
    attachment: DeviceAttachment,
    msg: InboundMessage,
  ): Promise<void> {
    // 検証 + 転送は POST /measurements (Wi-Fi 客の上り) と共有 (measurements.ts)。
    const parsed = parseMeasurementItem(msg);
    if (!parsed.ok) {
      this.send(
        ws,
        parsed.seq !== undefined
          ? { type: "error", seq: parsed.seq, message: parsed.error }
          : { type: "error", message: parsed.error },
      );
      return;
    }
    const seq = parsed.item.seq;

    // crash_log (CoreS3 の異常リセット復帰レポート、alc-app-s3#43) は backend へ
    // 転送せず R2 へ直接保存して ack する。key は seq ベースで再送冪等
    if (parsed.item.kind === CRASH_LOG_KIND) {
      try {
        await storeCrashLog(
          this.env.CRASH_LOGS,
          attachment.tenantId,
          attachment.deviceId,
          parsed.item,
          Date.now(),
        );
      } catch (e) {
        console.log(
          `[crash_log] R2 put failed tenant=${attachment.tenantId} device=${attachment.deviceId} seq=${seq}`,
          e,
        );
        this.send(ws, { type: "error", seq, message: "storage_error" });
        return;
      }
      this.send(ws, { type: "ack", seq });
      // メール通知は best-effort (ack 済み。失敗は log のみ)
      await notifyCrashByEmail(this.env, attachment.tenantId, attachment.deviceId, parsed.item);
      return;
    }

    // 鍵の証明が要る段なのに無い接続 (Refs ippoan/alc-cam#2)。ack しないので端末はキューに残して再送する
    if (attachment.machineMissing === true) {
      this.send(ws, { type: "error", seq, message: "machine_token_required" });
      return;
    }

    const sharedSecret = await resolveSecret(this.env.INTERNAL_SHARED_SECRET);
    if (!sharedSecret) {
      this.send(ws, { type: "error", seq, message: "server_error" });
      return;
    }

    // tenant_id / device_id / dev は WS attachment (= introspect 済み JWT claims) から注入。
    // **frame の中身で dev を決めない** (Refs ippoan/alc-app#387)。例外は試験記録 (kind = test) だけで、
    // これは接続に関わらず開発の軸へ倒す。frame で動かせるのは本番 → 開発の向きだけで、
    // 開発の記録を本番に入れる向きは今どおり introspect だけで決まる。
    // device_id は記録の ID (機体の鍵の証明があれば鍵の sub)、via_device_id は接続の hub の ID (Refs ippoan/alc-cam#2)
    const dev = attachment.dev === true || parsed.item.kind === TEST_KIND;
    const result = await forwardMeasurements(
      this.env.AUTH_WORKER,
      sharedSecret,
      attachment.tenantId,
      attachment.recordDeviceId ?? attachment.deviceId,
      [parsed.item],
      dev,
      attachment.viaDeviceId,
    );
    if (!result.ok) {
      // 詳細 (body) は response に echo しない。status のみ端末へ返し log に残す。
      this.send(ws, { type: "error", seq, message: result.error });
      return;
    }
    this.send(ws, { type: "ack", seq });
    // 打刻だけ購読者へ合図を出す (ack の後 = backend が受理した後)
    if (parsed.item.kind === TIMECARD_KIND) {
      this.notifyTimecardPunch(dev);
    }
  }

  // ── 上り: command_result → storage 保存 ───────────────────────────────────

  private async handleCommandResult(
    ws: WebSocket,
    attachment: DeviceAttachment,
    msg: InboundMessage,
  ): Promise<void> {
    const id = typeof msg.id === "string" ? msg.id : "";
    if (!id || id.length > 128) {
      this.send(ws, { type: "error", message: "invalid_command_id" });
      return;
    }
    const now = Date.now();
    await this.pruneExpired<{ received_at_ms?: number }>(
      CMD_RESULT_PREFIX,
      CMD_RESULT_TTL_MS,
      "received_at_ms",
      now,
    );
    await this.ctx.storage.put(CMD_RESULT_PREFIX + id, {
      device_id: attachment.deviceId,
      received_at_ms: now,
      payload: msg.payload ?? null,
    });
  }

  /**
   * `prefix` の記録のうち TTL を過ぎたものを掃除し、残ったものを返す
   * (書き込みのたびに実行、件数は小さい)。command_result と更新の報告で共用する。
   * `stampKey` は保存した時刻 (ms) を持つ欄の名前。
   */
  private async pruneExpired<T>(
    prefix: string,
    ttlMs: number,
    stampKey: keyof T & string,
    now: number,
  ): Promise<Map<string, T>> {
    const entries = await this.ctx.storage.list<T>({ prefix });
    const kept = new Map<string, T>();
    const stale: string[] = [];
    for (const [key, value] of entries) {
      if (isExpired(value, stampKey, ttlMs, now)) stale.push(key);
      else kept.set(key, value);
    }
    await this.deleteKeys(stale);
    return kept;
  }

  /** storage の key をまとめて消す (1 回の上限ごとに分ける)。 */
  private async deleteKeys(keys: string[]): Promise<void> {
    for (let i = 0; i < keys.length; i += STORAGE_DELETE_BATCH) {
      await this.ctx.storage.delete(keys.slice(i, i + STORAGE_DELETE_BATCH));
    }
  }

  // ── ファームの更新の状態 (内部 HTTP API、Refs ippoan/alc-app#403) ──────────

  /**
   * キオスクからの報告 (繋いでいる端末の版・更新の状態) を保存する。
   *
   * 認証は worker 側で完了している (`INTERNAL_SHARED_SECRET`)。呼び手 (alc-app の
   * server route) が検査済みの値を送ってくるが、ここでも形を検査する。
   *
   * **DO storage に置く** — メモリの状態は hibernation で消える。端末ごとに 1 件
   * (同じ `device_id` は上書き) で、履歴は持たない。
   */
  private async handleOtaReport(request: Request): Promise<Response> {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return json({ error: "invalid_json" }, 400);
    }
    const parsed = parseOtaReport(body);
    if (!parsed.ok) {
      return json({ error: parsed.error }, 400);
    }
    const prev = await this.ctx.storage.get<OtaState>(OTA_STATE_PREFIX + parsed.report.device_id);
    await this.putDeviceReport(
      OTA_STATE_PREFIX,
      OTA_STATE_TTL_MS,
      OTA_STATE_MAX,
      carryOtaState(parsed.report, prev, Date.now()),
    );
    return json({ ok: true });
  }

  /** 保存した報告の一覧 (TTL 内のものだけ、`reported_at_ms` の新しい順)。 */
  private async handleOtaStatus(): Promise<Response> {
    return json({ devices: await this.listDeviceReports<OtaState>(OTA_STATE_PREFIX, OTA_STATE_TTL_MS) });
  }

  /**
   * 端末ごとに 1 件の報告を保存する (ファームの更新の報告と指静脈の対応表で共用)。
   * TTL を過ぎたものを掃除し、上限を超える書き込みはいちばん古い報告を消してから入れる
   * (同じ端末の上書きは件数が増えない)。
   */
  private async putDeviceReport(
    prefix: string,
    ttlMs: number,
    max: number,
    report: { device_id: string },
  ): Promise<void> {
    const now = Date.now();
    const key = prefix + report.device_id;
    const kept = await this.pruneExpired<{ reported_at_ms: number }>(
      prefix,
      ttlMs,
      "reported_at_ms",
      now,
    );
    if (!kept.has(key) && kept.size >= max) {
      const oldest = [...kept]
        .sort(([, a], [, b]) => a.reported_at_ms - b.reported_at_ms)
        .slice(0, kept.size - max + 1)
        .map(([k]) => k);
      await this.deleteKeys(oldest);
    }
    await this.ctx.storage.put(key, { ...report, reported_at_ms: now });
  }

  /** `prefix` の報告の一覧 (TTL 内のものだけ、`reported_at_ms` の新しい順)。 */
  private async listDeviceReports<T extends { device_id: string; reported_at_ms: number }>(
    prefix: string,
    ttlMs: number,
  ): Promise<T[]> {
    const now = Date.now();
    const entries = await this.ctx.storage.list<T>({ prefix });
    return [...entries.values()]
      .filter((state) => !isExpired(state, "reported_at_ms", ttlMs, now))
      .sort(
        (a, b) =>
          b.reported_at_ms - a.reported_at_ms || (a.device_id < b.device_id ? -1 : 1),
      );
  }

  // ── 指静脈の対応表 (内部 HTTP API、Refs ippoan/alc-app#436) ────────────────

  /**
   * 「対応表を送って」の合図。**`KIOSK_TAG` と `MANAGER_SEAT_TAG` の購読にだけ**送る
   * (席の Vein Base も一覧に出す — Refs ippoan/alc-app#862)。
   * どの端末の表かは報告側が載せる — 購読の attachment は端末を持たない。
   */
  private handleVeinListRequest(): Response {
    const sockets = [...this.ctx.getWebSockets(KIOSK_TAG), ...this.ctx.getWebSockets(MANAGER_SEAT_TAG)];
    for (const ws of sockets) {
      this.send(ws, { type: "vein_list_request" });
    }
    return json({ sent: sockets.length });
  }

  /**
   * キオスクの対応表を保存し、管理画面の購読へ「更新した」の**合図だけ**を送る
   * (中身は `GET /vein-list-status` で引き直させる。打刻の合図と同じ倒し方)。
   * キオスクの購読には送らない — 自分の報告で起こす必要が無い。
   */
  private async handleVeinListReport(request: Request): Promise<Response> {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return json({ error: "invalid_json" }, 400);
    }
    const parsed = parseVeinListReport(body);
    if (!parsed.ok) {
      return json({ error: parsed.error }, 400);
    }
    await this.putDeviceReport(VEIN_LIST_PREFIX, VEIN_LIST_TTL_MS, VEIN_LIST_MAX, parsed.report);
    for (const tag of [WATCH_TAG, WATCH_DEV_TAG]) {
      for (const ws of this.ctx.getWebSockets(tag)) {
        if (!this.ctx.getTags(ws).includes(KIOSK_TAG)) this.send(ws, { type: "vein_list_updated" });
      }
    }
    return json({ ok: true });
  }

  /**
   * ファームの配信の合図を、ファームの合図の購読へ流す (target は worker が allowlist で検査済み)。
   * 送った本数を返す
   */
  private async handleFirmwarePublished(request: Request): Promise<Response> {
    const { target } = (await request.json()) as { target: string };
    const sockets = this.ctx.getWebSockets(FIRMWARE_TAG);
    for (const ws of sockets) this.send(ws, { type: "firmware_published", target });
    return json({ sent: sockets.length });
  }

  // ── 開発用の遠隔操作 (内部 HTTP API、Refs ippoan/alc-app-s3#352) ─────────────

  /**
   * キオスクへ命令を送る。**`KIOSK_TAG` と `MANAGER_SEAT_TAG` の購読にだけ**送り、宛先 (`device_id`) は合図に載せる
   * (購読の attachment は端末を持たないので、キオスクの側が自分宛てか見る。シリアル OTA と同じ)。
   * 実行するのは端末設定で遠隔操作をオンにしたキオスクだけ。宛先は `kcmd:<id>` に残し、
   * 返事がその端末から来たかを確かめる。購読が 1 本も無ければ 404 `kiosk_not_connected`
   */
  private async handleKioskCommand(request: Request): Promise<Response> {
    let body: { device_id?: unknown; id?: unknown; op?: unknown; args?: unknown };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return json({ error: "invalid_json" }, 400);
    }
    const deviceId = body.device_id;
    if (typeof deviceId !== "string" || !deviceId || deviceId.length > 128) {
      return json({ error: "invalid_device_id" }, 400);
    }
    if (typeof body.op !== "string" || !/^[a-z_]{1,32}$/.test(body.op)) {
      return json({ error: "invalid_op" }, 400);
    }
    // キオスクと運行管理者席の購読の両方へ (宛先の見分けは受け手)
    const sockets = [...this.ctx.getWebSockets(KIOSK_TAG), ...this.ctx.getWebSockets(MANAGER_SEAT_TAG)];
    if (sockets.length === 0) return json({ error: "kiosk_not_connected" }, 404);
    const id =
      typeof body.id === "string" && body.id && body.id.length <= 128 ? body.id : crypto.randomUUID();
    const now = Date.now();
    await this.pruneExpired<{ sent_at_ms?: number }>(KIOSK_CMD_PREFIX, CMD_RESULT_TTL_MS, "sent_at_ms", now);
    await this.ctx.storage.put(KIOSK_CMD_PREFIX + id, { device_id: deviceId, sent_at_ms: now });
    if (EXPIRING_KIOSK_OPS.has(body.op)) await this.expireCommandAt(id, now + CMD_RESULT_TTL_MS);
    const args = body.args && typeof body.args === "object" && !Array.isArray(body.args) ? body.args : {};
    for (const ws of sockets) {
      this.send(ws, { type: "kiosk_command", id, device_id: deviceId, op: body.op, args });
    }
    return json({ id, sent: sockets.length }, 202);
  }

  /** alarm を予約する。alarm は DO に 1 つで、命令の期限切れと席の警報の送り直しが共用するので、早い方に合わせる */
  private async reserveAlarm(atMs: number): Promise<void> {
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > atMs) await this.ctx.storage.setAlarm(atMs);
  }

  /** 命令の控えと返事を `expiresAtMs` に消す予約をする */
  private async expireCommandAt(id: string, expiresAtMs: number): Promise<void> {
    await this.ctx.storage.put(KIOSK_EXPIRE_PREFIX + id, { expires_at_ms: expiresAtMs });
    await this.reserveAlarm(expiresAtMs);
  }

  /**
   * 期限の来た命令の控えと返事を消し、残りがあれば次の期限に合わせ直す。見る側が受け取って (`take`) 先に消えていても
   * 何も起きない。控えも消すので、期限の後に来た返事は `unknown_command` で弾かれ、残らない。
   * 席の警報の送り直しも同じ alarm で起きる。先に片方の次の予約を済ませ、もう片方が早ければ早める
   */
  async alarm(): Promise<void> {
    const now = Date.now();
    const entries = await this.ctx.storage.list<{ expires_at_ms: number }>({ prefix: KIOSK_EXPIRE_PREFIX });
    const due: string[] = [];
    let next = Infinity;
    for (const [key, { expires_at_ms }] of entries) {
      const id = key.slice(KIOSK_EXPIRE_PREFIX.length);
      if (expires_at_ms <= now) due.push(CMD_RESULT_PREFIX + id, KIOSK_CMD_PREFIX + id, key);
      else next = Math.min(next, expires_at_ms);
    }
    await this.deleteKeys(due);
    if (next !== Infinity) await this.reserveAlarm(next);
    await this.seatAlarm.resume();
  }

  /**
   * キオスクの返事を `cmdres:<id>` に保存する (`GET /command-result/:id` で取れる。途中経過は同じ id
   * への上書き)。返す端末は caller (web の server route が token から決めた) の `X-Recorder-Device-Id`。
   * 宛先と違う端末の返事は 403。宛先が全キオスク (`*`) の命令は、端末ごとに `payload.devices` へまとめる
   */
  private async handleKioskCommandResult(request: Request): Promise<Response> {
    const deviceId = request.headers.get("X-Recorder-Device-Id") ?? "";
    if (!deviceId) return json({ error: "missing_device_id" }, 400);
    const text = await request.text();
    if (text.length > KIOSK_CMD_RESULT_MAX_BYTES) return json({ error: "too_large" }, 413);
    let body: { id?: unknown; payload?: unknown };
    try {
      body = JSON.parse(text) as typeof body;
    } catch {
      return json({ error: "invalid_json" }, 400);
    }
    const id = typeof body.id === "string" ? body.id : "";
    const sent = id ? await this.ctx.storage.get<{ device_id: string }>(KIOSK_CMD_PREFIX + id) : undefined;
    if (!sent) return json({ error: "unknown_command" }, 404);
    if (sent.device_id !== KIOSK_CMD_ALL && sent.device_id !== deviceId) {
      return json({ error: "wrong_device" }, 403);
    }
    const now = Date.now();
    let payload = body.payload ?? null;
    if (sent.device_id === KIOSK_CMD_ALL) {
      const prev = await this.ctx.storage.get<{ payload?: { devices?: Record<string, unknown> } }>(
        CMD_RESULT_PREFIX + id,
      );
      payload = { devices: { ...(prev?.payload?.devices ?? {}), [deviceId]: payload } };
    }
    await this.pruneExpired<{ received_at_ms?: number }>(CMD_RESULT_PREFIX, CMD_RESULT_TTL_MS, "received_at_ms", now);
    await this.ctx.storage.put(CMD_RESULT_PREFIX + id, { device_id: sent.device_id, received_at_ms: now, payload });
    return json({ ok: true });
  }

  /** 旧アルコール検知機の PC が在る (`present: true`)・やめた (`false`) の知らせ。端末は呼び手 (web の server route) が token から決める */
  private async handleLegacyAlcSourceReport(request: Request): Promise<Response> {
    const body = (await request.json().catch(() => null)) as { device_id?: unknown; present?: unknown } | null;
    if (!isOtaDeviceId(body?.device_id)) return json({ error: "invalid_device_id" }, 400);
    if (typeof body.present !== "boolean") return json({ error: "invalid_present" }, 400);
    if (body.present) {
      await this.putDeviceReport(LEGACY_ALC_SOURCE_PREFIX, LEGACY_ALC_SOURCE_TTL_MS, LEGACY_ALC_SOURCE_MAX, { device_id: body.device_id });
    } else {
      await this.ctx.storage.delete(LEGACY_ALC_SOURCE_PREFIX + body.device_id);
    }
    return json({ ok: true });
  }

  /** 保存した対応表の一覧 (TTL 内のものだけ、新しい順)。 */
  private async handleVeinListStatus(): Promise<Response> {
    return json({
      devices: await this.listDeviceReports<VeinListState>(VEIN_LIST_PREFIX, VEIN_LIST_TTL_MS),
    });
  }

  // ── 下り: command push (内部 HTTP API) ────────────────────────────────────

  private async handleCommand(request: Request): Promise<Response> {
    const deviceId = request.headers.get("X-Recorder-Device-Id") ?? "";
    if (!deviceId) return json({ error: "missing_device_id" }, 400);

    let body: { id?: unknown; payload?: unknown } = {};
    try {
      body = (await request.json()) as { id?: unknown; payload?: unknown };
    } catch {
      // body なしは payload:null の command として扱う
    }
    const sockets = this.ctx.getWebSockets(DEVICE_TAG_PREFIX + deviceId);
    if (sockets.length === 0) {
      return json({ error: "device_not_connected" }, 404);
    }
    const id =
      typeof body.id === "string" && body.id && body.id.length <= 128
        ? body.id
        : crypto.randomUUID();
    const frame = { type: "command", id, payload: body.payload ?? null };
    for (const ws of sockets) {
      this.send(ws, frame);
    }
    return json({ id, delivered: sockets.length }, 202);
  }

  private currentDeviceIds(): string[] {
    const ids = new Set<string>();
    for (const ws of this.ctx.getWebSockets()) {
      const attachment = ws.deserializeAttachment() as WsAttachment | null;
      if (attachment?.deviceId) ids.add(attachment.deviceId);
    }
    return [...ids].sort();
  }

  private handleDevices(): Response {
    return json({ devices: this.currentDeviceIds() });
  }

  /** GET /events — 接続中デバイス一覧の変化を push する SSE ストリーム。 */
  private handleEvents(): Response {
    const encoder = new TextEncoder();
    const hub = this;
    let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controllerRef = controller;
        hub.sseControllers.add(controller);
        // 接続直後に現在のスナップショットを送る (browser 側の初期表示用)。
        controller.enqueue(
          encoder.encode(`event: devices\ndata: ${JSON.stringify({ devices: hub.currentDeviceIds() })}\n\n`),
        );
      },
      cancel() {
        if (controllerRef) hub.sseControllers.delete(controllerRef);
      },
    });
    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-store",
        Connection: "keep-alive",
      },
    });
  }

  /** 接続中デバイス一覧を全 SSE クライアントへ push する (接続/切断のたびに呼ぶ)。 */
  private broadcastDevices(): void {
    if (this.sseControllers.size === 0) return;
    const encoder = new TextEncoder();
    const frame = encoder.encode(
      `event: devices\ndata: ${JSON.stringify({ devices: this.currentDeviceIds() })}\n\n`,
    );
    for (const controller of this.sseControllers) {
      try {
        controller.enqueue(frame);
      } catch {
        this.sseControllers.delete(controller);
      }
    }
  }

  /**
   * 命令の返事。`take` なら渡した後に消す (氏名が載る返事を残さない。Refs ippoan/alc-app#1114)。
   * 命令の宛先の控えも消すので、後から来た返事は `unknown_command` で弾かれ、残らない
   */
  private async handleCommandResultGet(id: string, take: boolean): Promise<Response> {
    const stored = await this.ctx.storage.get(CMD_RESULT_PREFIX + id);
    if (!stored) return json({ error: "not_found" }, 404);
    if (take) await this.deleteKeys([CMD_RESULT_PREFIX + id, KIOSK_CMD_PREFIX + id, KIOSK_EXPIRE_PREFIX + id]);
    return json(stored);
  }

  private send(ws: WebSocket, message: Record<string, unknown>): void {
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // WebSocket already closed
    }
  }
}
