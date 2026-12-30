/**
 * 指静脈の機械 (Vein Station) が自分で再起動したことを、システム管理者へメールする (Refs ippoan/alc-app#1324)。
 *
 * 機械は起動ごとに `EVT BOOT_REPORT seq=<n> reset=<name> cause=<cause>` を 1 回出し、画面がそれを含む行を
 * `POST /device-log` で上げてくる。ここはその本文から上の行を探すだけで、機械とは直接話さない。
 *
 * - メールするのは、ファームが自分の判断で再起動したとき (`cause` が `-` 以外) と異常の `reset` だけ。
 *   電源の入れ直し・更新・操作による再起動は知らせない
 * - 画面は溜めた行を消さずに毎回全部送ってくるので、見終えた最後の `seq` を R2 (`CRASH_LOGS`) に持つ。
 *   メールを送れなければ進めず、次に届いた本文で送り直す
 * - 宛先は crash_log と同じシステム管理者 (`NOTIFY_EMAIL_TO`)
 */
import { type CrashEmailEnv, sendTextEmail } from "./measurements";
import { jst, SEAT_WATCH_CONFIG_KEY, type WatchedSeat } from "./seat-watch";

export interface RebootNotifyEnv extends CrashEmailEnv {
  CRASH_LOGS: R2Bucket;
}

export interface BootReport {
  /** 起動の通し番号。0 は番号の保存に失敗した印 */
  seq: number;
  reset: string;
  cause: string;
  /** 正規表現に合った部分だけ (前後に連結された別の行を含まない) */
  line: string;
}

/**
 * ほかの行の途中に連結されることがあるので、行頭とは限らない。知っている `cause` を先に並べるのは、
 * 直後に小文字の文字列が連結されても余分に取り込まないため
 */
const BOOT_REPORT = /EVT BOOT_REPORT seq=(\d{1,10}) reset=([a-z_]+) cause=(-|usb_silence|nfc_stall|[a-z_]+)/g;

const CAUSE_TEXT = new Map([
  ["usb_silence", "PC からの合図が途切れたため"],
  ["nfc_stall", "カードの読み取りが止まったため"],
]);

const HUNG = "機械の処理が止まったため";
const POWER = "電源の電圧が下がったため";
/** 異常の `reset` (ここに無いものは、`cause` が `-` ならメールしない) */
const RESET_TEXT = new Map([
  ["panic", "プログラムの異常のため"],
  ["int_wdt", HUNG],
  ["task_wdt", HUNG],
  ["wdt", HUNG],
  ["cpu_lockup", HUNG],
  ["brownout", POWER],
  ["pwr_glitch", POWER],
]);

export function parseBootReports(text: string): BootReport[] {
  return [...text.matchAll(BOOT_REPORT)].map((m) => ({ seq: Number(m[1]), reset: m[2]!, cause: m[3]!, line: m[0] }));
}

/** メールに書く再起動の理由。知らせない種類なら null */
export function rebootReason(r: BootReport): string | null {
  if (r.cause !== "-") return CAUSE_TEXT.get(r.cause) ?? `機械の判断 (${r.cause})`;
  return RESET_TEXT.get(r.reset) ?? null;
}

/**
 * まだ見ていない行。`reports` は本文の順 (`seq=0` を除いたもの)。
 *
 * 番号が初期化された機体では、本文に「5, 6, 1」のように古い番号が残ったまま届き続ける。番号が下がった所より
 * 前はいつも古いので先に落とす (保存値が 1 に戻った後の 5, 6 を、新しいと取り違えない)
 */
export function newReports(reports: BootReport[], savedSeq: number): BootReport[] {
  let start = 0;
  for (let i = 1; i < reports.length; i++) {
    if (reports[i]!.seq < reports[i - 1]!.seq) start = i;
  }
  const latest = reports.slice(start);
  const last = latest.at(-1);
  if (!last || last.seq < savedSeq) return latest;
  return latest.filter((r) => r.seq > savedSeq);
}

export function rebootStateKey(tenantId: string, deviceId: string): string {
  return `reboot-notify/${tenantId}/${deviceId}.json`;
}

/** 席の見張りの設定に在る名前。設定の ID は `alarm-<指紋>`、端末の ID は `alarm:<指紋>`。読めなくてもメールは止めない */
async function seatLabel(env: RebootNotifyEnv, tenantId: string, deviceId: string): Promise<string | null> {
  try {
    const config = await (await env.CRASH_LOGS.get(SEAT_WATCH_CONFIG_KEY))?.json<{ seats: WatchedSeat[] }>();
    const id = deviceId.replace(":", "-");
    return config?.seats.find((s) => s.tenant_id === tenantId && s.device_id === id)?.label ?? null;
  } catch (e) {
    console.log("[reboot_notify] seat config unreadable", e);
    return null;
  }
}

async function check(
  env: RebootNotifyEnv,
  tenantId: string,
  deviceId: string,
  text: string,
  receivedAtMs: number,
): Promise<void> {
  const all = parseBootReports(text);
  for (const r of all) {
    if (r.seq === 0) console.log(`[reboot_notify] seq=0 (not mailed) device=${deviceId} ${r.line}`);
  }
  const reports = all.filter((r) => r.seq !== 0);
  if (reports.length === 0) return;

  const key = rebootStateKey(tenantId, deviceId);
  const saved = await (await env.CRASH_LOGS.get(key))?.json<{ seq: number }>();
  const fresh = newReports(reports, saved?.seq ?? 0);
  if (fresh.length === 0) return;

  const entries = fresh.flatMap((r) => {
    const reason = rebootReason(r);
    return reason === null ? [] : [`理由: ${reason}\n記録: ${r.line}`];
  });
  if (entries.length > 0) {
    const label = await seatLabel(env, tenantId, deviceId);
    const sent = await sendTextEmail(
      env,
      `[alc] 自動再起動: ${label ?? deviceId}`,
      [
        `指静脈の機械が自動で再起動しました。`,
        ``,
        `端末: ${label === null ? deviceId : `${label} (${deviceId})`}`,
        `届いた時刻: ${jst(receivedAtMs)} (日本時間)`,
        ``,
        entries.join("\n\n"),
      ].join("\n"),
    );
    console.log(`[reboot_notify] device=${deviceId} reports=${entries.length} mail=${sent}`);
    if (!sent) return;
  }
  await env.CRASH_LOGS.put(key, JSON.stringify({ seq: fresh.at(-1)!.seq }));
}

/** `/device-log` に届いた本文を見て、自動の再起動があればメールする。投げない (記録の応答に響かせない) */
export async function notifyReboots(
  env: RebootNotifyEnv,
  tenantId: string,
  deviceId: string,
  text: string,
  receivedAtMs: number,
): Promise<void> {
  try {
    await check(env, tenantId, deviceId, text, receivedAtMs);
  } catch (e) {
    console.log(`[reboot_notify] failed device=${deviceId}`, e);
  }
}
