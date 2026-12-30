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
const bodies = vi.hoisted(() => [] as string[]);
vi.mock("mimetext", () => ({
  createMimeMessage: () => ({
    setSender: () => {},
    setRecipient: () => {},
    setSubject: (s: string) => { subjects.push(s); },
    addMessage: (m: { data: string }) => { bodies.push(m.data); },
    asRaw: () => "From: from@example.com\r\nTo: to@example.com\r\nMessage-ID: <1@example.com>\r\n\r\nx",
  }),
}));
beforeEach(() => { subjects.length = 0; bodies.length = 0; });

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

/** 席の鍵が切れた画面の代わり: 購読は残っているが、命令に返事をしない。`ping` は pong を受けるまで待つ */
async function openSilentSeat(tenant: string, deviceId: string) {
  const res = await hubStub(env, tenant).fetch("https://recorder-hub.internal/watch", {
    headers: {
      Upgrade: "websocket",
      "X-Recorder-Tenant-Id": tenant,
      "X-Recorder-Watcher-Kind": "manager-seat",
      "X-Recorder-Watcher-Device": deviceId,
    },
  });
  const ws = res.webSocket!;
  ws.accept();
  const ping = () => new Promise<void>((resolve) => {
    const onMessage = (event: MessageEvent) => {
      if (event.data !== '{"type":"pong"}') return;
      ws.removeEventListener("message", onMessage);
      resolve();
    };
    ws.addEventListener("message", onMessage);
    ws.send('{"type":"ping"}');
  });
  return { ws, ping };
}

const lastPing = async (tenant: string, deviceId: string) =>
  ((await (await hubStub(env, tenant).fetch(`https://recorder-hub.internal/seat-ping?device_id=${deviceId}`)).json()) as {
    last_ping_ms: number | null;
  }).last_ping_ms;

const SCREEN_ALIVE = "席の画面は動いています。";
const CHECK_PC = "PC の電源・スリープ、点呼受付の画面が開いているか、ネットワークを確かめてください。\nPC が動いているのに戻らないときは、機械の USB を抜き差ししてください。";

describe("seat-watch の「応答なし」の文面", () => {
  it("★ 確かめの間も画面の ping が続いていれば、機械の USB の抜き差しを案内する (判定は変わらず応答なし)", async () => {
    const { mails, watchEnv, state } = await setup("seat-watch-alive");
    const { ws, ping } = await openSilentSeat("seat-watch-alive", "alarm:0000000000000001");
    let running = true;
    const pinging = (async () => {
      while (running) {
        await ping();
        await new Promise((r) => setTimeout(r, 5));
      }
    })();
    await runSeatWatchCron(watchEnv, FAST);
    running = false;
    await pinging;
    expect(mails).toEqual(["[alc] 応答なし: test-seat"]);
    expect(bodies[0]).toContain(
      "席の画面は動いています。席の機械 (指静脈の機械など) との通信が止まっている見込みです。\n機械の USB を抜き差ししてください。それでも戻らなければ、画面を開き直してください。",
    );
    expect(bodies[0]).not.toContain("PC の電源");
    expect(await state()).toEqual({ up: false, last_seen_ms: null });
    ws.close(1000);
  });

  it("★ 確かめの直前まで ping があっても、その後途絶えた席は PC から確かめてもらう", async () => {
    const { watchEnv } = await setup("seat-watch-stopped");
    const { ws, ping } = await openSilentSeat("seat-watch-stopped", "alarm:0000000000000001");
    await ping();
    expect(await lastPing("seat-watch-stopped", "alarm-0000000000000001")).toEqual(expect.any(Number));
    await new Promise((r) => setTimeout(r, 5));
    await runSeatWatchCron(watchEnv, FAST);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain(CHECK_PC);
    expect(bodies[0]).not.toContain(SCREEN_ALIVE);
    ws.close(1000);
  });

  it("★ ping の時刻を読めなくても、メールは送る", async () => {
    const { mails, watchEnv, state } = await setup("seat-watch-ping-fail", {
      RECORDER_HUB: {
        idFromName: (n: string) => env.RECORDER_HUB.idFromName(n),
        get: (id: DurableObjectId) => ({
          fetch: async (url: string, init?: RequestInit) => {
            if (url.includes("/seat-ping")) throw new Error("boom");
            return env.RECORDER_HUB.get(id).fetch(url, init);
          },
        }),
      } as unknown as DurableObjectNamespace,
    });
    await runSeatWatchCron(watchEnv, FAST);
    expect(mails).toHaveLength(1);
    expect(bodies[0]).toContain(CHECK_PC);
    expect((await state())?.up).toBe(false);
  });

  it("seat-ping: 同じ席の画面のうち最も新しい ping を返す。別の席・ping 前・つながっていない席は null", async () => {
    const tenant = "seat-watch-ping";
    expect(await lastPing(tenant, "alarm-0000000000000001")).toBeNull();
    const a = await openSilentSeat(tenant, "alarm:0000000000000001");
    expect(await lastPing(tenant, "alarm-0000000000000001")).toBeNull();
    const b = await openSilentSeat(tenant, "alarm:0000000000000001");
    await a.ping();
    const first = (await lastPing(tenant, "alarm-0000000000000001"))!;
    await new Promise((r) => setTimeout(r, 20));
    await b.ping();
    const second = (await lastPing(tenant, "alarm-0000000000000001"))!;
    expect(second).toBeGreaterThan(first);
    await new Promise((r) => setTimeout(r, 20));
    await a.ping();
    expect(await lastPing(tenant, "alarm-0000000000000001")).toBeGreaterThan(second);
    expect(await lastPing(tenant, "alarm-0000000000000002")).toBeNull();
    expect(await lastPing(tenant, "")).toBeNull();
    a.ws.close(1000);
    b.ws.close(1000);
  });
});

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

  describe("席の警報へ渡す (Refs ippoan/alc-app#1340)", () => {
    /** hub への `/seat-alarm` を記録する (答えは `reply`)。ほかはそのまま通す */
    function spyHub(reply: () => Response) {
      const signals: Record<string, unknown>[] = [];
      const hub = {
        idFromName: (n: string) => env.RECORDER_HUB.idFromName(n),
        get: (id: DurableObjectId) => ({
          fetch: async (url: string, init?: RequestInit) => {
            if (!url.endsWith("/seat-alarm")) return env.RECORDER_HUB.get(id).fetch(url, init);
            signals.push(JSON.parse(init!.body as string) as Record<string, unknown>);
            return reply();
          },
        }),
      } as unknown as DurableObjectNamespace;
      return { signals, hub };
    }

    it("★ 結果を出すたびに、確かめを始めた時刻を付けて渡す", async () => {
      const { signals, hub } = spyHub(() => new Response(null, { status: 204 }));
      const { seat, watchEnv } = await setup("seat-watch-signal", { RECORDER_HUB: hub });
      const before = Date.now();
      await runSeatWatchCron(watchEnv, { ...FAST, retryAfterMs: 200 });
      const signal = { tenantId: seat.tenant_id, seatId: seat.device_id, checkedAt: expect.any(Number) };
      expect(signals).toEqual([{ ...signal, active: true }]);
      // 2 回目を試すまでの待ち (200 ms) より前の時刻
      expect(signals[0]!.checkedAt).toBeGreaterThanOrEqual(before);
      expect(signals[0]!.checkedAt).toBeLessThan(Date.now() - 150);
      const ws = await openSeat(seat);
      await runSeatWatchCron(watchEnv, FAST);
      expect(signals[1]).toEqual({ ...signal, active: false });
      ws.close(1000);
    });

    it.each([
      ["500", () => new Response("x", { status: 500 })],
      ["例外", () => { throw new Error("boom"); }],
    ])("★ 警報が失敗しても (%s)、メールと状態の保存は止めない", async (name, reply) => {
      const { hub } = spyHub(reply);
      const { mails, watchEnv, state } = await setup(`seat-watch-alarm-fail-${name === "500" ? 1 : 2}`, { RECORDER_HUB: hub });
      await runSeatWatchCron(watchEnv, FAST);
      expect(mails).toHaveLength(1);
      expect((await state())?.up).toBe(false);
    });

    it("★ メールが失敗しても、警報は渡す", async () => {
      const { signals, hub } = spyHub(() => new Response(null, { status: 204 }));
      const { watchEnv } = await setup("seat-watch-mail-fail-alarm", {
        RECORDER_HUB: hub,
        CRASH_EMAIL: { send: async () => { throw new Error("boom"); } } as unknown as SendEmail,
      });
      await runSeatWatchCron(watchEnv, FAST);
      expect(signals).toHaveLength(1);
    });
  });

  it("時刻は日本時間で出す", () => {
    expect(jst(Date.UTC(2026, 11, 29, 15, 8))).toBe("12/30 00:08");
  });
});
