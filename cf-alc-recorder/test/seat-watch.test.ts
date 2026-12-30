import { beforeEach, describe, it, expect, vi } from "vitest";
import { env } from "cloudflare:test";
import { hubStub } from "../src/hub-stub";
import {
  jst,
  runSeatWatchCron,
  SEAT_WATCH_CONFIG_KEY,
  seatStateKey,
  type SeatWatchEnv,
  type WatchedSeat,
} from "../src/seat-watch";

/** 送ったメールの件名。テストの workerd に mimetext が使う node:os が無いので、組み立てだけ差し替える */
const subjects = vi.hoisted(() => [] as string[]);
vi.mock("mimetext", () => ({
  createMimeMessage: () => ({
    setSender: () => {},
    setRecipient: () => {},
    setSubject: (s: string) => { subjects.push(s); },
    addMessage: () => {},
    asRaw: () => "From: from@example.com\r\nTo: to@example.com\r\nMessage-ID: <1@example.com>\r\n\r\nx",
  }),
}));
beforeEach(() => { subjects.length = 0; });

const FAST = { pollMs: 10, polls: 5, retryAfterMs: 10 };

async function setup(tenant: string, over: Partial<SeatWatchEnv> = {}) {
  const seat: WatchedSeat = { tenant_id: tenant, device_id: "alarm-0000000000000001", label: "test-seat" };
  await env.CRASH_LOGS.put(SEAT_WATCH_CONFIG_KEY, JSON.stringify({ seats: [seat] }));
  const mails: string[] = [];
  const watchEnv = {
    RECORDER_HUB: env.RECORDER_HUB,
    CRASH_LOGS: env.CRASH_LOGS,
    CRASH_EMAIL: { send: async () => { mails.push(subjects.at(-1)!); } },
    NOTIFY_EMAIL_FROM: "from@example.com",
    NOTIFY_EMAIL_TO: "to@example.com",
    ...over,
  } as unknown as SeatWatchEnv;
  const state = async () => (await env.CRASH_LOGS.get(seatStateKey(seat)))?.json<{ up: boolean; last_seen_ms: number | null }>();
  return { seat, mails, watchEnv, state };
}

/** 席の画面の代わり: 購読をつなぎ、来た命令に本番の席と同じ断りの返事をする */
async function openSeat(seat: WatchedSeat): Promise<WebSocket> {
  const stub = hubStub(env, seat.tenant_id);
  const res = await stub.fetch("https://recorder-hub.internal/watch", {
    headers: {
      Upgrade: "websocket",
      "X-Recorder-Tenant-Id": seat.tenant_id,
      "X-Recorder-Watcher-Kind": "manager-seat",
    },
  });
  const ws = res.webSocket!;
  ws.accept();
  ws.addEventListener("message", (event) => {
    const cmd = JSON.parse(event.data as string) as { type: string; id: string; device_id: string };
    if (cmd.type !== "kiosk_command" || cmd.device_id !== seat.device_id) return;
    void stub.fetch("https://recorder-hub.internal/kiosk-command-result", {
      method: "POST",
      headers: { "X-Recorder-Device-Id": seat.device_id },
      body: JSON.stringify({ id: cmd.id, payload: { done: true, ok: false, error: "not_accepted" } }),
    }).then((r) => r.text());
  });
  return ws;
}

describe("seat-watch", () => {
  it("設定が無ければ何もしない", async () => {
    await env.CRASH_LOGS.delete(SEAT_WATCH_CONFIG_KEY);
    await runSeatWatchCron(env as unknown as SeatWatchEnv, FAST);
  });

  it("落ちたら 1 通、落ちたままなら黙り、戻ったら 1 通、動いたままなら黙る", async () => {
    const { seat, mails, watchEnv, state } = await setup("seat-watch-cycle");
    await runSeatWatchCron(watchEnv, FAST);
    expect(mails).toHaveLength(1);
    expect(await state()).toEqual({ up: false, last_seen_ms: null });
    await runSeatWatchCron(watchEnv, FAST);
    expect(mails).toHaveLength(1);

    const ws = await openSeat(seat);
    await runSeatWatchCron(watchEnv, FAST);
    expect(mails).toHaveLength(2);
    const up = await state();
    expect(up).toEqual({ up: true, last_seen_ms: expect.any(Number) });
    await runSeatWatchCron(watchEnv, FAST);
    expect(mails).toHaveLength(2);
    expect(mails).toEqual(["[alc] 応答なし: test-seat", "[alc] 復旧: test-seat"]);
    ws.close(1000);
  });

  it("別の端末だけがつながっていて返事が無いときも、落ちたとみなす", async () => {
    const { seat, mails, watchEnv } = await setup("seat-watch-other");
    const ws = await openSeat({ ...seat, device_id: "alarm-0000000000000002" });
    await runSeatWatchCron(watchEnv, FAST);
    expect(mails).toHaveLength(1);
    ws.close(1000);
  });

  it("メールを送れなければ状態を進めず、次の周期で送り直す", async () => {
    const { watchEnv, state } = await setup("seat-watch-mail-fail", {
      CRASH_EMAIL: { send: async () => { throw new Error("boom"); } } as unknown as SendEmail,
    });
    await runSeatWatchCron(watchEnv, FAST);
    expect(await state()).toBeUndefined();
  });

  it("hub の失敗は、落ちたことにしない", async () => {
    const { mails, watchEnv, state } = await setup("seat-watch-hub-fail", {
      RECORDER_HUB: {
        idFromName: () => ({}),
        get: () => ({ fetch: async () => new Response("{}", { status: 500 }) }),
      } as unknown as DurableObjectNamespace,
    });
    await runSeatWatchCron(watchEnv, FAST);
    expect(mails).toHaveLength(0);
    expect(await state()).toBeUndefined();
  });

  it("時刻は日本時間で出す", () => {
    expect(jst(Date.UTC(2026, 11, 29, 15, 8))).toBe("12/30 00:08");
  });
});
