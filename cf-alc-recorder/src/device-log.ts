/**
 * 機体の診断ログの受け口 `POST /device-log` (Refs ippoan/alc-app-s3#352)。
 *
 * 回線を持たない Vein Station は `get_device_log` (recorder の下り `get_log`) で読めない。
 * キオスク PWA が USB で受けた Vein Station の行を時刻付きで溜め、ここへ上げる。保存先は
 * crash_log と同じ R2 (`CRASH_LOGS`) の `device-log/` の下で、backend へは転送しない。
 *
 * 送れる role は recorder に接続できる機体 ({@link RECORDER_DEVICE_ROLES})・キオスク
 * (`device-kiosk`)・運行管理者席 (`device-tenko-manager`。席の Vein Base の行を上げる)。キオスクを下り command の宛先にしない方針はそのまま — ここは上りの保存だけ。
 * tenant / 端末の ID は introspect 済みの JWT からだけ取り、本文には名乗らせない。
 */
import { DEVICE_ROLE_KIOSK, DEVICE_ROLE_TENKO_MANAGER, RECORDER_DEVICE_ROLES } from "./auth";

/** 送ってよい role */
export const DEVICE_LOG_ROLES: ReadonlySet<string> = new Set([
  ...RECORDER_DEVICE_ROLES,
  DEVICE_ROLE_KIOSK,
  DEVICE_ROLE_TENKO_MANAGER,
]);

/** どの機体のログか (本文の `source`)。自由文字列にしない */
export const DEVICE_LOG_SOURCES: ReadonlySet<string> = new Set(["vein-station", "cores3", "kiosk"]);

/** 本文 `text` の上限 (文字数)。キオスクが溜める行の上限に余裕を見た値 */
export const DEVICE_LOG_MAX_TEXT = 400_000;

/** `reason` (上げた理由の短い語) の字種と長さ */
const REASON_PATTERN = /^[\w.:-]{1,64}$/;

export interface DeviceLogBody {
  source: string;
  reason: string;
  text: string;
}

export type ParseDeviceLogResult =
  | { ok: true; body: DeviceLogBody }
  | { ok: false; error: "invalid_body" | "invalid_source" | "invalid_reason" | "invalid_text" | "text_too_large" };

/** 本文を検査する。形が違えば理由の語を返す */
export function parseDeviceLogBody(raw: unknown): ParseDeviceLogResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "invalid_body" };
  const { source, reason, text } = raw as Record<string, unknown>;
  if (typeof source !== "string" || !DEVICE_LOG_SOURCES.has(source)) return { ok: false, error: "invalid_source" };
  if (typeof reason !== "string" || !REASON_PATTERN.test(reason)) return { ok: false, error: "invalid_reason" };
  if (typeof text !== "string" || text.length === 0) return { ok: false, error: "invalid_text" };
  if (text.length > DEVICE_LOG_MAX_TEXT) return { ok: false, error: "text_too_large" };
  return { ok: true, body: { source, reason, text } };
}

/**
 * R2 の key。`device-log/<tenant>/<端末>/<受けた時刻 13 桁>-<source>.json` — 時刻を 0 詰めにして
 * prefix 一覧が古い順に並ぶようにする
 */
export function deviceLogKey(tenantId: string, deviceId: string, receivedAtMs: number, source: string): string {
  return `device-log/${tenantId}/${deviceId}/${String(receivedAtMs).padStart(13, "0")}-${source}.json`;
}

/** 1 件を R2 へ保存して key を返す */
export async function storeDeviceLog(
  bucket: R2Bucket,
  tenantId: string,
  deviceId: string,
  dev: boolean,
  body: DeviceLogBody,
  receivedAtMs: number,
): Promise<string> {
  const key = deviceLogKey(tenantId, deviceId, receivedAtMs, body.source);
  await bucket.put(
    key,
    JSON.stringify({
      tenant_id: tenantId,
      device_id: deviceId,
      dev,
      source: body.source,
      reason: body.reason,
      received_at_ms: receivedAtMs,
      text: body.text,
    }),
    { httpMetadata: { contentType: "application/json" } },
  );
  console.log(`[device_log] stored key=${key} reason=${body.reason} bytes=${body.text.length}`);
  return key;
}

/** 送ってよい画面の origin (キオスクの PWA。本番・staging・preview は ippoan.org の下) */
const DEVICE_LOG_ORIGIN = /^https:\/\/([a-z0-9-]+\.)*ippoan\.org$/;

/**
 * ブラウザから送るための CORS のヘッダー。許す origin でなければ空 (ブラウザが応答を読めない)。
 * 認証は Bearer の JWT で、cookie は使わないので credentials は許さない
 */
export function deviceLogCorsHeaders(origin: string | null): Record<string, string> {
  if (!origin || !DEVICE_LOG_ORIGIN.test(origin)) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "600",
    Vary: "Origin",
  };
}

// ---------------------------------------------------------------------------
// 読み出し `GET /tenants/:tenantId/device-log` (auth-worker の MCP `vein_station_log` から)
// ---------------------------------------------------------------------------

/** 読む端末の ID の形 (`alarm:` + 16 桁の 16 進) */
const QUERY_DEVICE_PATTERN = /^alarm:[0-9a-f]{16}$/;

export const DEVICE_LOG_DEFAULT_LIMIT = 2000;
export const DEVICE_LOG_MAX_LIMIT = 5000;
/** 1 回の問い合わせで読む object の上限 (超えたら新しい側を残す) */
export const DEVICE_LOG_MAX_OBJECTS = 200;

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface DeviceLogQuery {
  device: string;
  sinceMs: number;
  untilMs: number | null;
  grep: string | null;
  limit: number;
}

export type ParseDeviceLogQueryResult =
  | { ok: true; query: DeviceLogQuery }
  | { ok: false; error: "invalid_device" | "invalid_since_ms" | "invalid_until_ms" | "invalid_limit" };

function parseMs(raw: string | null): number | null {
  if (raw === null || !/^\d{1,13}$/.test(raw)) return null;
  return Number(raw);
}

/** 問い合わせの query string を検査する。形が違えば理由の語を返す */
export function parseDeviceLogQuery(params: URLSearchParams): ParseDeviceLogQueryResult {
  const device = params.get("device") ?? "";
  if (!QUERY_DEVICE_PATTERN.test(device)) return { ok: false, error: "invalid_device" };
  const sinceMs = parseMs(params.get("since_ms"));
  if (sinceMs === null) return { ok: false, error: "invalid_since_ms" };
  let untilMs: number | null = null;
  if (params.has("until_ms")) {
    untilMs = parseMs(params.get("until_ms"));
    if (untilMs === null) return { ok: false, error: "invalid_until_ms" };
  }
  let limit = DEVICE_LOG_DEFAULT_LIMIT;
  const rawLimit = params.get("limit");
  if (rawLimit !== null) {
    if (!/^\d{1,9}$/.test(rawLimit) || Number(rawLimit) < 1) return { ok: false, error: "invalid_limit" };
    limit = Math.min(Number(rawLimit), DEVICE_LOG_MAX_LIMIT);
  }
  const grep = params.get("grep");
  return { ok: true, query: { device, sinceMs, untilMs, grep: grep ? grep : null, limit } };
}

export interface DeviceLogResult {
  device_id: string;
  objects: number;
  lines: string[];
  truncated: boolean;
}

/** key の受けた時刻 (ms)。形が違えば null */
function keyReceivedMs(key: string): number | null {
  const m = key.match(/\/(\d{13})-[^/]+\.json$/);
  return m ? Number(m[1]) : null;
}

/** 行の前に付ける JST の `MM/DD `。行の時刻 (HH:MM:SS) が受けた時刻より 12 時間以上先なら前日 */
function datePrefix(receivedMs: number, line: string): string {
  const jst = receivedMs + JST_OFFSET_MS;
  let dayStart = jst - (jst % DAY_MS);
  const t = line.match(/^(\d{2}):(\d{2}):(\d{2})\./);
  if (t) {
    const lineSod = (Number(t[1]) * 3600 + Number(t[2]) * 60 + Number(t[3])) * 1000;
    if (lineSod > jst - dayStart + DAY_MS / 2) dayStart -= DAY_MS;
  }
  const d = new Date(dayStart);
  return `${String(d.getUTCMonth() + 1).padStart(2, "0")}/${String(d.getUTCDate()).padStart(2, "0")} `;
}

/**
 * R2 の `device-log/<tenant>/<端末>/` から `since_ms` 以降 (`until_ms` まで) の行を集める。
 * 行は時刻順・重複なし。`limit` / object 数の上限を超えたら新しい側を残して `truncated`
 */
export async function queryDeviceLog(
  bucket: R2Bucket,
  tenantId: string,
  query: DeviceLogQuery,
): Promise<DeviceLogResult> {
  const prefix = `device-log/${tenantId}/${query.device}/`;
  const startAfter = prefix + String(query.sinceMs).padStart(13, "0");
  const keys: Array<{ key: string; ms: number }> = [];
  let cursor: string | undefined;
  let pastUntil = false;
  while (!pastUntil) {
    const page: R2Objects = await bucket.list({ prefix, startAfter: cursor ? undefined : startAfter, cursor });
    for (const obj of page.objects) {
      const ms = keyReceivedMs(obj.key);
      if (ms === null) continue;
      if (query.untilMs !== null && ms > query.untilMs) {
        pastUntil = true;
        break;
      }
      keys.push({ key: obj.key, ms });
    }
    if (!page.truncated) break;
    cursor = page.cursor;
  }
  let truncated = keys.length > DEVICE_LOG_MAX_OBJECTS;
  const picked = keys.slice(-DEVICE_LOG_MAX_OBJECTS);

  const texts = await Promise.all(
    picked.map(async ({ key, ms }) => {
      const obj = await bucket.get(key);
      if (!obj) return null;
      try {
        const saved = JSON.parse(await obj.text()) as { text?: unknown };
        return typeof saved.text === "string" ? { ms, text: saved.text } : null;
      } catch {
        return null;
      }
    }),
  );

  const seen = new Set<string>();
  const lines: string[] = [];
  for (const item of texts) {
    if (!item) continue;
    for (const raw of item.text.split("\n")) {
      const line = raw.trimEnd();
      if (!line) continue;
      if (query.grep !== null && !line.includes(query.grep)) continue;
      const full = datePrefix(item.ms, line) + line;
      if (seen.has(full)) continue;
      seen.add(full);
      lines.push(full);
    }
  }
  // 同じ文字列の並びは時刻順 (MM/DD HH:MM:SS.mmm)。sort は安定なので同時刻は受けた順
  lines.sort((a, b) => (a.slice(0, 18) < b.slice(0, 18) ? -1 : a.slice(0, 18) > b.slice(0, 18) ? 1 : 0));
  let out = lines;
  if (out.length > query.limit) {
    out = out.slice(-query.limit);
    truncated = true;
  }
  return { device_id: query.device, objects: picked.length, lines: out, truncated };
}
