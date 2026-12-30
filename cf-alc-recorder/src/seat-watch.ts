/**
 * 点呼の席の PC (夜も止めない席) が生きているかを cron で見て、落ちたとき・戻ったときにメールする。
 *
 * - 席の画面へ `kiosk_command` の `hello` を送り、返事が来れば生きている。本番の席は `hello` を
 *   `not_accepted` で断るが、断りの返事も「画面が動いている」証拠なので、中身は見ない
 * - 見張る席は R2 (`CRASH_LOGS`) の {@link SEAT_WATCH_CONFIG_KEY} に置く。repo は public なので、テナントと端末の
 *   ID をコードにも wrangler.toml にも書かない。無ければ何もしない
 * - 返事には席の鍵が要るので、機械 (指静脈の機械など) が止まって鍵が切れた席も「返事なし」になる。画面が動いているかは
 *   購読の keep-alive の ping (鍵が切れても続く) の時刻で分かるので、「応答なし」のメールの文面だけをこれで分ける
 * - メールは状態が変わったときだけ (落ちて 1 通・戻って 1 通)。送れなかったら状態を進めず、次の周期で送り直す
 * - 結果は出すたびに席の警報 (`seat-alarm.ts`) へも渡す。メールとは独立で、どちらが失敗してももう片方は止めない
 * - 宛先は crash_log と同じシステム管理者 (`NOTIFY_EMAIL_TO`)
 */
import { hubStub } from "./hub-stub";
import { type CrashEmailEnv, sendTextEmail } from "./measurements";
import type { SeatAlarmSignal } from "./seat-alarm";

export const SEAT_WATCH_CONFIG_KEY = "seat-watch/config.json";

export interface WatchedSeat {
  tenant_id: string;
  /** 席の鍵の ID (`alarm-<指紋>`) */
  device_id: string;
  /** メールに出す名前 */
  label: string;
}

interface SeatState {
  up: boolean;
  /** 最後に返事があった時刻。見張り始めてから一度も無ければ null */
  last_seen_ms: number | null;
}

export interface SeatWatchEnv extends CrashEmailEnv {
  RECORDER_HUB: DurableObjectNamespace;
  CRASH_LOGS: R2Bucket;
}

/** 待ち方。画面の読み込み直しと重なっても落ちたと言わないよう、間をおいて 2 回試す */
export interface SeatWatchTiming {
  pollMs: number;
  polls: number;
  retryAfterMs: number;
}
const TIMING: SeatWatchTiming = { pollMs: 1_000, polls: 20, retryAfterMs: 60_000 };

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function seatStateKey(seat: WatchedSeat): string {
  return `seat-watch/state/${seat.tenant_id}/${seat.device_id}.json`;
}

/** 日本時間の `MM/DD HH:MM` */
export function jst(ms: number): string {
  const iso = new Date(ms + 9 * 3600_000).toISOString();
  return `${iso.slice(5, 7)}/${iso.slice(8, 10)} ${iso.slice(11, 16)}`;
}

/** 1 回問い合わせる。つながっている画面が 1 つも無い (404) のも「返事なし」。hub 自体の失敗は投げる */
async function probe(env: SeatWatchEnv, seat: WatchedSeat, t: SeatWatchTiming): Promise<boolean> {
  const stub = hubStub(env, seat.tenant_id);
  const res = await stub.fetch("https://recorder-hub.internal/kiosk-command", {
    method: "POST",
    body: JSON.stringify({ device_id: seat.device_id, op: "hello" }),
  });
  const { id } = (await res.json()) as { id?: string };
  if (res.status === 404) return false;
  if (!id) throw new Error(`kiosk-command status=${res.status}`);
  for (let i = 0; i < t.polls; i++) {
    await sleep(t.pollMs);
    const result = await stub.fetch(`https://recorder-hub.internal/command-result/${id}`);
    await result.body?.cancel();
    if (result.status === 200) return true;
  }
  return false;
}

/** 確かめを始めた後に席の画面から ping が来ているか。読めなければ false (メールは止めない) */
async function screenAliveSince(env: SeatWatchEnv, seat: WatchedSeat, startedAt: number): Promise<boolean> {
  try {
    const res = await hubStub(env, seat.tenant_id).fetch(
      `https://recorder-hub.internal/seat-ping?device_id=${encodeURIComponent(seat.device_id)}`,
    );
    const { last_ping_ms: last } = (await res.json()) as { last_ping_ms?: number | null };
    return typeof last === "number" && last > startedAt;
  } catch (e) {
    console.log(`[seat_watch] ${seat.label} ping unreadable`, e);
    return false;
  }
}

/** 「応答なし」のメールの、次にすること */
function whatToDo(screenAlive: boolean): string[] {
  return screenAlive
    ? [
        `席の画面は動いています。席の機械 (指静脈の機械など) との通信が止まっている見込みです。`,
        `機械の USB を抜き差ししてください。それでも戻らなければ、画面を開き直してください。`,
      ]
    : [
        `PC の電源・スリープ、点呼受付の画面が開いているか、ネットワークを確かめてください。`,
        `PC が動いているのに戻らないときは、機械の USB を抜き差ししてください。`,
      ];
}

/** 確かめた結果を席の警報へ渡す (要るときだけ携帯へ送るのは受け側)。失敗してもメールと状態の保存は止めない */
async function reportSeatAlarm(env: SeatWatchEnv, seat: WatchedSeat, up: boolean, startedAt: number): Promise<void> {
  try {
    const signal: SeatAlarmSignal = { tenantId: seat.tenant_id, seatId: seat.device_id, active: !up, checkedAt: startedAt };
    const res = await hubStub(env, seat.tenant_id).fetch("https://recorder-hub.internal/seat-alarm", {
      method: "POST",
      body: JSON.stringify(signal),
    });
    await res.body?.cancel();
    if (!res.ok) throw new Error(`seat-alarm status=${res.status}`);
  } catch (e) {
    console.log(`[seat_watch] ${seat.label} alarm failed`, e);
  }
}

async function checkSeat(env: SeatWatchEnv, seat: WatchedSeat, t: SeatWatchTiming): Promise<void> {
  // 返事が無い回の確かめは約 100 秒かかるので、動いている画面の ping (30 秒ごと) は必ずこの後に入る
  const startedAt = Date.now();
  let up = await probe(env, seat, t);
  if (!up) {
    await sleep(t.retryAfterMs);
    up = await probe(env, seat, t);
  }
  await Promise.all([reportSeatAlarm(env, seat, up, startedAt), mailAndSave(env, seat, up, startedAt)]);
}

/** 状態が変わっていればメールし、状態を保存する */
async function mailAndSave(env: SeatWatchEnv, seat: WatchedSeat, up: boolean, startedAt: number): Promise<void> {
  const now = Date.now();
  const key = seatStateKey(seat);
  const before = await (await env.CRASH_LOGS.get(key))?.json<SeatState>();
  const lastSeen = before?.last_seen_ms ?? null;
  // 初めて見る席は「動いていた」とみなす (見張り始めに落ちていれば知らせ、動いていれば黙る)
  if (up !== (before?.up ?? true)) {
    const seen = lastSeen === null ? "記録なし" : jst(lastSeen);
    const sent = await sendTextEmail(
      env,
      up ? `[alc] 復旧: ${seat.label}` : `[alc] 応答なし: ${seat.label}`,
      up
        ? `${seat.label} から返事が来るようになりました。\n\n確認: ${jst(now)}\n止まる前の最後の返事: ${seen}`
        : [
            `${seat.label} から返事がありません。この席は IT点呼の着信を受けられない可能性があります。`,
            ``,
            `確認: ${jst(now)}`,
            `最後の返事: ${seen}`,
            ``,
            ...whatToDo(await screenAliveSince(env, seat, startedAt)),
            `戻ったら、もう 1 通お知らせします。`,
          ].join("\n"),
    );
    console.log(`[seat_watch] ${seat.label} up=${up} mail=${sent}`);
    if (!sent) return;
  }
  const state: SeatState = { up, last_seen_ms: up ? now : lastSeen };
  await env.CRASH_LOGS.put(key, JSON.stringify(state));
}

/** cron の入口。確かめられなかった席 (hub の失敗) は落ちたことにせず、次の周期に譲る */
export async function runSeatWatchCron(env: SeatWatchEnv, timing: SeatWatchTiming = TIMING): Promise<void> {
  const config = await env.CRASH_LOGS.get(SEAT_WATCH_CONFIG_KEY);
  if (!config) return;
  const { seats } = await config.json<{ seats: WatchedSeat[] }>();
  await Promise.all(
    seats.map((seat) =>
      checkSeat(env, seat, timing).catch((e) => console.log(`[seat_watch] ${seat.label} check failed`, e)),
    ),
  );
}
