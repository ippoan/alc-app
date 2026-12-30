/**
 * 不具合の報告の受け口 `POST /bug-report`。
 *
 * alc の全画面の右下の「報告 システム管理者」から、文字と画面の写し (自動で撮った 1 枚 + 貼った画像) を受け、
 * R2 (`CRASH_LOGS`) の `bug-report/` に残して、システム管理者へメールで知らせる。
 * メールは crash_log の通知と同じ send_email binding (`CRASH_EMAIL`) に相乗りする (宛先は `NOTIFY_EMAIL_TO`)。
 *
 * **鍵は任意** — ログイン前の画面・鍵の無い端末からも送れるようにする。鍵があれば introspect して
 * tenant・送り主 (sub / role / email) を本文に書く。鍵が無い (または無効な) ときは匿名として受け、
 * 送り元の IP ごとの回数制限 (`BUG_REPORT_LIMIT`) で連打を止める。
 * 送り主の名乗り (本文の `reporter`) は表示用で、身元の判定には使わない。
 *
 * LINE WORKS でログインした人の報告 (introspect の `idp === "lineworks"`) は、R2 とメールの後に
 * alc-notify の内部口 (Service Binding `ALC_NOTIFY`) へも渡し、報告者のグループ「alc報告 <報告者名>」に届ける。
 * 応答は待たせず (waitUntil)、失敗してもログだけで受付は成功のまま。
 *
 * 届け先は画面のボタンごとに分かれる (form の `channel`): `mail` = メールだけ、`lineworks` = LINE WORKS の
 * グループだけ (LINE WORKS のログインが要る)、無し = 両方 (ボタンが 1 つだった古い版の画面)。R2 にはどれも残す。
 *
 * 画像のほかのファイル (ログ・表など。form の `file`) は `channel=mail` のときだけ受ける。相手が付けた Content-Type は
 * 信用せず、拡張子の許可リストで絞って `application/octet-stream` で置く・添付する。
 */
import type { IntrospectResult } from "./auth";
import type { CrashEmailEnv } from "./measurements";

/** 受け付ける画像の形式 (Content-Type → 拡張子) */
export const BUG_REPORT_IMAGE_TYPES: ReadonlyMap<string, string> = new Map([
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/webp", "webp"],
  ["image/gif", "gif"],
]);

/** 画像の枚数の上限 */
export const BUG_REPORT_MAX_IMAGES = 5;
/** 画像のほかのファイルの個数の上限 */
export const BUG_REPORT_MAX_FILES = 5;
/**
 * 受け付けるファイルの拡張子 (画面の `web/app/utils/bug-report.ts` と同じ)。実行できるファイルや zip は、受け取る側の
 * メールに丸ごと断られて報告そのものが届かなくなるので入れない
 */
export const BUG_REPORT_FILE_EXTENSIONS: ReadonlySet<string> = new Set([
  "txt", "log", "csv", "tsv", "json", "xml", "md", "pdf", "xlsx", "xls", "docx", "doc", "evtx", "etl",
]);
/** 画像とファイルを合わせた合計の上限 (バイト)。メールに添付するので、base64 で膨らんでも送れる大きさに抑える */
export const BUG_REPORT_MAX_IMAGE_BYTES = 12 * 1024 * 1024;
/** 本文の上限 (文字数) */
export const BUG_REPORT_MAX_TEXT = 4000;
/** 付帯の欄 (画面の path・版・UA・名乗り) の上限 (文字数) */
const FIELD_MAX = 500;
/** ファイルの元の名前の上限 (文字数。拡張子を含む) */
const FILE_NAME_MAX = 100;
const FILE_CONTENT_TYPE = "application/octet-stream";

export interface BugReportImage {
  name: string;
  contentType: string;
  ext: string;
  data: ArrayBuffer;
}

export interface BugReportFile {
  /** R2 の key に使う名前 (`file1.log` の連番) */
  name: string;
  /** 元の名前 (無害化したもの) */
  originalName: string;
  data: ArrayBuffer;
}

/** 届け先 (画面のボタン)。null = 指定なし (両方) */
export type BugReportChannel = "mail" | "lineworks";

export interface BugReport {
  channel: BugReportChannel | null;
  text: string;
  path: string;
  version: string;
  userAgent: string;
  reporter: string;
  images: BugReportImage[];
  files: BugReportFile[];
}

export type ParseBugReportResult =
  | { ok: true; report: BugReport }
  | {
      ok: false;
      status: 400 | 413;
      error:
        | "invalid_form"
        | "invalid_channel"
        | "empty_text"
        | "text_too_long"
        | "too_many_images"
        | "invalid_image"
        | "images_too_large"
        | "files_not_allowed"
        | "too_many_files"
        | "invalid_file";
    };

function field(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === "string" ? v.trim().slice(0, FIELD_MAX) : "";
}

/**
 * 相手が付けたファイル名から、パスの区切り・制御文字・文字の向きを変える文字・`"` を除き、長さを切る (拡張子は残す)。
 * 許可した拡張子でなければ null
 */
export function safeBugReportFileName(name: string): { name: string; ext: string } | null {
  const clean = name.replace(/[/\\"\p{Cc}\u202A-\u202E\u2066-\u2069]/gu, "").trim();
  const dot = clean.lastIndexOf(".");
  const ext = clean.slice(dot + 1).toLowerCase();
  if (dot < 0 || !BUG_REPORT_FILE_EXTENSIONS.has(ext)) return null;
  const stem = [...clean.slice(0, dot)].slice(0, FILE_NAME_MAX - ext.length - 1).join("").trim();
  return { name: `${stem || "file"}${clean.slice(dot)}`, ext };
}

/** multipart/form-data の本文を検査する (`text` 必須、`image` は 0〜5 枚、`file` は `channel=mail` のときだけ 0〜5 個) */
export async function parseBugReport(request: Request): Promise<ParseBugReportResult> {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return { ok: false, status: 400, error: "invalid_form" };
  }
  const rawChannel = field(form, "channel");
  const channel: BugReportChannel | null = rawChannel === "mail" || rawChannel === "lineworks" ? rawChannel : null;
  if (rawChannel && !channel) return { ok: false, status: 400, error: "invalid_channel" };
  const rawText = form.get("text");
  const text = typeof rawText === "string" ? rawText.trim() : "";
  if (!text) return { ok: false, status: 400, error: "empty_text" };
  if (text.length > BUG_REPORT_MAX_TEXT) return { ok: false, status: 400, error: "text_too_long" };

  // workers-types は getAll を string[] と書くが、実物はファイルなら File を返す
  const rawImages = form.getAll("image") as unknown as (File | string)[];
  if (rawImages.length > BUG_REPORT_MAX_IMAGES) return { ok: false, status: 400, error: "too_many_images" };
  const rawFiles = form.getAll("file") as unknown as (File | string)[];
  if (rawFiles.length > 0 && channel !== "mail") return { ok: false, status: 400, error: "files_not_allowed" };
  if (rawFiles.length > BUG_REPORT_MAX_FILES) return { ok: false, status: 400, error: "too_many_files" };
  const images: BugReportImage[] = [];
  let total = 0;
  for (const f of rawImages) {
    if (typeof f === "string") return { ok: false, status: 400, error: "invalid_image" };
    const contentType = f.type.split(";")[0]!.trim().toLowerCase();
    const ext = BUG_REPORT_IMAGE_TYPES.get(contentType);
    if (!ext || f.size === 0) return { ok: false, status: 400, error: "invalid_image" };
    total += f.size;
    if (total > BUG_REPORT_MAX_IMAGE_BYTES) return { ok: false, status: 413, error: "images_too_large" };
    images.push({ name: `${images.length + 1}.${ext}`, contentType, ext, data: await f.arrayBuffer() });
  }
  const files: BugReportFile[] = [];
  for (const f of rawFiles) {
    const safe = typeof f === "string" || f.size === 0 ? null : safeBugReportFileName(f.name);
    if (typeof f === "string" || !safe) return { ok: false, status: 400, error: "invalid_file" };
    total += f.size;
    if (total > BUG_REPORT_MAX_IMAGE_BYTES) return { ok: false, status: 413, error: "images_too_large" };
    files.push({ name: `file${files.length + 1}.${safe.ext}`, originalName: safe.name, data: await f.arrayBuffer() });
  }
  return {
    ok: true,
    report: {
      channel,
      text,
      path: field(form, "path"),
      version: field(form, "version"),
      userAgent: field(form, "user_agent"),
      reporter: field(form, "reporter"),
      images,
      files,
    },
  };
}

/** 送り主。鍵が通ったときだけ tenant などが入る */
export interface BugReportSender {
  tenantId: string | null;
  sub: string | null;
  role: string | null;
  email: string | null;
  /** ログインの方法 (`"google"` / `"lineworks"`)。端末の鍵・鍵なしは null */
  idp: string | null;
}

export const ANONYMOUS_SENDER: BugReportSender = { tenantId: null, sub: null, role: null, email: null, idp: null };

/** introspect の結果から送り主を作る (無効な鍵は匿名) */
export function senderFromIntrospect(result: IntrospectResult | null): BugReportSender {
  if (!result || result.active !== true || !result.tenant_id) return ANONYMOUS_SENDER;
  return {
    tenantId: result.tenant_id,
    sub: result.sub ?? null,
    role: typeof result.role === "string" ? result.role : null,
    email: result.email ? result.email : null,
    idp: typeof result.idp === "string" ? result.idp : null,
  };
}

/** R2 の置き場所。`bug-report/<tenant か anonymous>/<受けた時刻 13 桁>/` */
export function bugReportPrefix(sender: BugReportSender, receivedAtMs: number): string {
  return `bug-report/${sender.tenantId ?? "anonymous"}/${String(receivedAtMs).padStart(13, "0")}/`;
}

/** 本文 (report.json) と画像・ファイルを R2 へ保存して prefix を返す */
export async function storeBugReport(
  bucket: R2Bucket,
  report: BugReport,
  sender: BugReportSender,
  receivedAtMs: number,
): Promise<string> {
  const prefix = bugReportPrefix(sender, receivedAtMs);
  for (const img of report.images) {
    await bucket.put(`${prefix}${img.name}`, img.data, { httpMetadata: { contentType: img.contentType } });
  }
  for (const file of report.files) {
    await bucket.put(`${prefix}${file.name}`, file.data, { httpMetadata: { contentType: FILE_CONTENT_TYPE } });
  }
  const json = {
    received_at: new Date(receivedAtMs).toISOString(),
    channel: report.channel,
    sender,
    text: report.text,
    path: report.path,
    version: report.version,
    user_agent: report.userAgent,
    reporter: report.reporter,
    images: report.images.map((i) => i.name),
    files: report.files.map((f) => ({ name: f.name, original_name: f.originalName, size: f.data.byteLength })),
  };
  await bucket.put(`${prefix}report.json`, JSON.stringify(json, null, 2), {
    httpMetadata: { contentType: "application/json" },
  });
  console.log(`[bug_report] stored prefix=${prefix} images=${report.images.length} files=${report.files.length}`);
  return prefix;
}

/** 届け先ごとに、メールと LINE WORKS のどちらへ送るか (指定なしは両方) */
export function bugReportDestinations(channel: BugReportChannel | null): { mail: boolean; lineworks: boolean } {
  return { mail: channel !== "lineworks", lineworks: channel !== "mail" };
}

/** 日本時間の「YYYY-MM-DD HH:MM:SS」 */
export function formatJst(ms: number): string {
  return new Date(ms + 9 * 3600_000).toISOString().replace("T", " ").slice(0, 19);
}

/** メールの本文。`attached` = false は、添付つきで送れなかった後の送り直し */
export function bugReportMailBody(
  report: BugReport,
  sender: BugReportSender,
  prefix: string,
  receivedAtMs: number,
  attached = true,
): string {
  const mark = attached ? " (添付)" : "";
  return [
    `alc の画面から不具合の報告が届きました。`,
    ``,
    `日時:     ${formatJst(receivedAtMs)} (日本時間)`,
    `報告者:   ${report.reporter || "(名乗りなし)"}`,
    `画面:     ${report.path || "?"}`,
    `版:       ${report.version || "?"}`,
    `テナント: ${sender.tenantId ?? "(鍵なし)"}`,
    `鍵:       ${sender.role ?? "-"} ${sender.sub ?? ""} ${sender.email ?? ""}`.trimEnd(),
    `ブラウザ: ${report.userAgent || "?"}`,
    `画像:     ${report.images.length} 枚${mark}`,
    ...(report.files.length ? [`ファイル: ${report.files.length} 個${mark}`] : []),
    ...report.files.map((f) => `  - ${f.originalName} (${f.data.byteLength.toLocaleString("en-US")} バイト)`),
    `R2:       alc-crash-logs/${prefix}`,
    ...(attached ? [] : [``, `添付は付けられませんでした。R2 の alc-crash-logs/${prefix} にあります。`]),
    ``,
    `--- 内容 ---`,
    report.text,
  ].join("\n");
}

/** ArrayBuffer → base64 (添付用) */
export function toBase64(data: ArrayBuffer): string {
  const bytes = new Uint8Array(data);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

/** 1 行に入れる `filename*` の値の上限 (文字数)。メールの 1 行は 998 文字まで */
const EXT_VALUE_MAX = 900;
/** encoded-word 1 つに入れる UTF-8 のバイト数。`filename="…";` と合わせても 1 行 76 文字に収まる */
const ENCODED_WORD_MAX_BYTES = 36;

/** 文字の途中で切らずに、`size` の合計が `max` を超えないように分ける */
function splitChars(text: string, max: number, size: (char: string) => number): string[] {
  const parts: string[] = [];
  let part = "";
  let total = 0;
  for (const char of text) {
    const n = size(char);
    if (part && total + n > max) {
      parts.push(part);
      part = "";
      total = 0;
    }
    part += char;
    total += n;
  }
  parts.push(part);
  return parts;
}

const percentEncode = (text: string): string =>
  encodeURIComponent(text).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * 添付の名前のヘッダー (Content-Disposition と Content-Type)。Gmail は Content-Type の `name` も見るので両方をそろえる。
 * ASCII だけの名前はそのまま入れる。それ以外は RFC 2047 の encoded-word にし、`filename*` (RFC 2231) も付ける。
 * `eol` は mimetext がヘッダーの改行に使うもの
 */
export function attachmentHeaders(originalName: string, eol: string): { disposition: string; contentType: string } {
  const fold = `${eol} `;
  // `=?` を含む名前は、そのまま入れると encoded-word と取り違えられる
  if (/^[\x20-\x7e]*$/.test(originalName) && !originalName.includes("=?")) {
    return {
      disposition: `attachment;${fold}filename="${originalName}"`,
      contentType: `${FILE_CONTENT_TYPE};${fold}name="${originalName}"`,
    };
  }
  const utf8 = new TextEncoder();
  const words = splitChars(originalName, ENCODED_WORD_MAX_BYTES, (c) => utf8.encode(c).length)
    .map((part) => `=?UTF-8?B?${toBase64(utf8.encode(part).buffer as ArrayBuffer)}?=`)
    .join(fold);
  const values = splitChars(originalName, EXT_VALUE_MAX, (c) => percentEncode(c).length).map(percentEncode);
  const ext =
    values.length === 1
      ? [`filename*=UTF-8''${values[0]}`]
      : values.map((v, i) => `filename*${i}*=${i === 0 ? "UTF-8''" : ""}${v}`);
  return {
    disposition: ["attachment", `filename="${words}"`, ...ext].join(`;${fold}`),
    contentType: `${FILE_CONTENT_TYPE};${fold}name="${words}"`,
  };
}

/**
 * システム管理者へメールで知らせる。R2 が正なので、送れなくても報告は受け付けたことにする
 * (binding / 宛先が無い環境は送らない)。添付つきで送れなければ、報告そのものを失わないよう添付なしでもう 1 度送る。
 * 送れたかを返す
 */
export async function notifyBugReportByEmail(
  env: CrashEmailEnv,
  report: BugReport,
  sender: BugReportSender,
  prefix: string,
  receivedAtMs: number,
): Promise<boolean> {
  const binding = env.CRASH_EMAIL;
  const from = env.NOTIFY_EMAIL_FROM;
  const to = env.NOTIFY_EMAIL_TO;
  if (!binding || !from || !to) return false;
  const send = async (attached: boolean): Promise<boolean> => {
    try {
      const { EmailMessage } = await import("cloudflare:email");
      const { createMimeMessage } = await import("mimetext");
      const msg = createMimeMessage();
      msg.setSender({ name: "alc 不具合報告", addr: from });
      msg.setRecipient(to);
      const head = report.text.split("\n")[0]!.slice(0, 40);
      msg.setSubject(`[alc 不具合報告] ${head}`);
      msg.addMessage({
        contentType: "text/plain",
        data: bugReportMailBody(report, sender, prefix, receivedAtMs, attached),
      });
      if (attached) {
        for (const img of report.images) {
          msg.addAttachment({ filename: img.name, contentType: img.contentType, data: toBase64(img.data) });
        }
        for (const file of report.files) {
          const part = msg.addAttachment({ filename: file.name, contentType: FILE_CONTENT_TYPE, data: toBase64(file.data) });
          const headers = attachmentHeaders(file.originalName, msg.envctx.eol);
          part.setHeader("Content-Disposition", headers.disposition);
          part.setHeader("Content-Type", headers.contentType);
        }
      }
      await binding.send(new EmailMessage(from, to, msg.asRaw()));
      console.log(`[bug_report] email sent prefix=${prefix} attached=${attached}`);
      return true;
    } catch (e) {
      console.log(`[bug_report] email notify failed prefix=${prefix} attached=${attached}`, e);
      return false;
    }
  };
  if (await send(true)) return true;
  return report.images.length + report.files.length > 0 && (await send(false));
}

/** alc-notify の内部口 (Service Binding 専用。auth-worker の振り分けには載っていない) */
export const NOTIFY_BUG_REPORT_URL = "https://alc-notify.internal/api/internal/notify/bug-report";

/** LINE WORKS のグループにも届けるか (LINE WORKS でログインした人の鍵だけ) */
export function isLineworksSender(
  sender: BugReportSender,
): sender is BugReportSender & { tenantId: string; sub: string; idp: "lineworks" } {
  return sender.idp === "lineworks" && sender.tenantId !== null && !!sender.sub;
}

/** alc-notify の内部口へ渡す本文 */
export function bugReportNotifyBody(report: BugReport, sender: BugReportSender & { sub: string }) {
  return {
    reporter_user_id: sender.sub,
    reporter_name: report.reporter,
    text: report.text,
    path: report.path,
    images: report.images.map((i) => ({ content_type: i.contentType, data_base64: toBase64(i.data) })),
  };
}

/**
 * 報告者の LINE WORKS のグループ「alc報告 <報告者名>」に届ける (alc-notify が送る)。
 * 失敗はログ (固定の語と status だけ。本文は出さない) に残して false を返す
 */
export async function notifyBugReportByLineworks(
  notify: Fetcher,
  report: BugReport,
  sender: BugReportSender & { tenantId: string; sub: string },
): Promise<boolean> {
  try {
    const res = await notify.fetch(NOTIFY_BUG_REPORT_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Tenant-ID": sender.tenantId },
      body: JSON.stringify(bugReportNotifyBody(report, sender)),
    });
    if (!res.ok) {
      console.log(`[bug_report] lineworks notify failed status=${res.status}`);
      return false;
    }
    console.log(`[bug_report] lineworks notify sent`);
    return true;
  } catch {
    console.log(`[bug_report] lineworks notify failed status=fetch_error`);
    return false;
  }
}
