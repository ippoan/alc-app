// 席の警報 (Refs ippoan/alc-app#1340): 状態・送り直し・競合、購読の口、命令の期限切れとの alarm の共用
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { hubStub } from "../src/hub-stub";
import {
  SEAT_ALARM_MAX_RETRIES,
  SEAT_ALARM_PREFIX,
  SEAT_ALARM_RETRY_MS,
  SeatAlarm,
  type SeatAlarmSignal,
  type SeatAlarmState,
} from "../src/seat-alarm";

const SEAT = "alarm-0000000000000001";
const SEAT_COLON = "alarm:0000000000000001";
const KEY = SEAT_ALARM_PREFIX + SEAT;

interface Sent {
  tenant_id: string;
  seat_id: string;
  label: string;
  active: boolean;
  at: number;
}

/** alc-devices と auth-worker の代わり */
class Fakes {
  sent: Sent[] = [];
  secrets: (string | null)[] = [];
  labelUrls: string[] = [];
  /** 次の送信の答え (無ければ成功) */
  replies: (() => Response | Promise<Response>)[] = [];
  labelReply: () => Response = () => Response.json({ fingerprint: "x", label: "本社", revoked: false });
  env = {
    INTERNAL_SHARED_SECRET: "s3",
    ALC_DEVICES: {
      fetch: async (url: string, init: RequestInit) => {
        expect(url).toBe("https://alc-devices/api/devices/seat-alarm-notify");
        this.secrets.push(new Headers(init.headers).get("X-Internal-Secret"));
        this.sent.push(JSON.parse(init.body as string) as Sent);
        return (this.replies.shift() ?? (() => Response.json({ sent: 1, errors: 0 })))();
      },
    },
    AUTH_WORKER: {
      fetch: async (url: string, init: RequestInit) => {
        this.labelUrls.push(`${url} ${new Headers(init.headers).get("Authorization")}`);
        return this.labelReply();
      },
    },
  } as unknown as ConstructorParameters<typeof SeatAlarm>[1];
  actives = () => this.sent.map((s) => s.active);
}

let n = 0;
let tenant = "";
let fakes: Fakes;
const stub = () => hubStub(env, tenant);
beforeEach(() => {
  tenant = `tenant-seat-alarm-${++n}`;
  fakes = new Fakes();
});
/** 予約の残りが後のテストの間に動かないように消す */
afterEach(() => runInDurableObject(stub(), (_i, state) => state.storage.deleteAlarm()));

type Hub = { seatAlarm: SeatAlarm; reserveAlarm: (at: number) => Promise<void> };
/** DO の中で、偽の送り先につないだ警報を触る (DO が起き直したのと同じく、走っている送信は引き継がない) */
function inHub<T>(fn: (alarm: SeatAlarm, storage: DurableObjectStorage) => Promise<T>): Promise<T> {
  return runInDurableObject(stub(), (instance, state) => {
    const hub = instance as unknown as Hub;
    hub.seatAlarm = new SeatAlarm(state.storage, fakes.env, (at) => hub.reserveAlarm(at));
    return fn(hub.seatAlarm, state.storage);
  });
}
const signal = (active: boolean, over: Partial<SeatAlarmSignal> = {}): SeatAlarmSignal => ({
  tenantId: tenant, seatId: SEAT_COLON, active, dev: false, ...over,
});
const set = (active: boolean, over: Partial<SeatAlarmSignal> = {}) => inHub((a) => a.set(signal(active, over)));
const read = () => inHub(async (_a, s) => s.get<SeatAlarmState>(KEY));
const patch = (over: Partial<SeatAlarmState>) =>
  inHub(async (_a, s) => s.put(KEY, { ...(await s.get<SeatAlarmState>(KEY))!, ...over }));
const alarmAt = () => inHub((_a, s) => s.getAlarm());
const fail = () => new Response("x", { status: 503 });

describe("席の警報の状態と送信", () => {
  it("★ 止まったら 1 回だけ鳴らし、直ったら 1 回だけ止める。名前は席の登録から引く", async () => {
    await set(true);
    await set(true);
    await set(false);
    await set(false);
    expect(fakes.sent).toEqual([
      { tenant_id: tenant, seat_id: SEAT, label: "本社", active: true, at: expect.any(Number) },
      { tenant_id: tenant, seat_id: SEAT, label: "", active: false, at: expect.any(Number) },
    ]);
    expect(fakes.sent[1]!.at).toBeGreaterThan(fakes.sent[0]!.at);
    expect(fakes.secrets).toEqual(["s3", "s3"]);
    expect(fakes.labelUrls).toEqual([
      `https://auth-worker.internal/internal/alarm-keys/label?tenant_id=${tenant}&fingerprint=0000000000000001 s3`,
    ]);
  });

  it("★ 初めての「直った」では何も送らない", async () => {
    await set(false);
    expect(fakes.sent).toEqual([]);
  });

  it("★ `alarm:` と `alarm-` は同じ席", async () => {
    await set(true, { seatId: SEAT_COLON });
    await set(true, { seatId: SEAT });
    await set(false, { seatId: SEAT });
    expect(fakes.actives()).toEqual([true, false]);
    expect(await inHub(async (_a, s) => [...(await s.list({ prefix: SEAT_ALARM_PREFIX })).keys()])).toEqual([KEY]);
  });

  it("★ 別の席は独立に鳴らす", async () => {
    await set(true);
    await set(true, { seatId: "alarm:0000000000000002" });
    expect(fakes.sent.map((s) => s.seat_id)).toEqual([SEAT, "alarm-0000000000000002"]);
  });

  it("★ 開発用の席は名前の頭に付ける。見張りの結果 (dev が分からない) でも覚えている", async () => {
    await set(true, { dev: true });
    await set(false, { dev: undefined, checkedAt: Date.now() + 1 });
    await set(true, { dev: undefined, checkedAt: Date.now() + 2 });
    expect(fakes.sent.map((s) => s.label)).toEqual(["開発用 本社", "", "開発用 本社"]);
  });

  it.each([
    ["失敗", () => new Response("x", { status: 500 })],
    ["名前が null", () => Response.json({ fingerprint: "x", label: null, revoked: false })],
    ["例外", () => { throw new Error("boom"); }],
  ])("名前が引けなくても鳴らす (%s)", async (_name, reply) => {
    fakes.labelReply = reply;
    await set(true);
    expect(fakes.sent[0]!.label).toBe("点呼の席");
  });

  it("開発用の席で名前が引けなければ「開発用 点呼の席」", async () => {
    fakes.labelReply = () => new Response("x", { status: 500 });
    await set(true, { dev: true });
    expect(fakes.sent[0]!.label).toBe("開発用 点呼の席");
  });

  it("binding が無い環境では何もしない", async () => {
    (fakes.env as { ALC_DEVICES?: unknown }).ALC_DEVICES = undefined;
    await set(true);
    expect(await read()).toBeUndefined();
    expect(await alarmAt()).toBeNull();
  });
});

describe("席の警報の送り直し", () => {
  it.each([
    ["HTTP の失敗", fail],
    ["全部の携帯で失敗", () => Response.json({ sent: 0, errors: 2 })],
    ["応答が失われた", () => { throw new Error("lost"); }],
  ])("★ %s なら結果は分からないまま残し、alarm で送り直す", async (_name, reply) => {
    fakes.replies.push(reply);
    const before = Date.now();
    await set(true);
    expect(await read()).toMatchObject({ want: true, sent: "unknown", tries: 1 });
    expect(await alarmAt()).toBeGreaterThanOrEqual(before + SEAT_ALARM_RETRY_MS);
    await patch({ tried_at: 1 });
    await runDurableObjectAlarm(stub());
    expect(fakes.actives()).toEqual([true, true]);
    // 携帯に出す時刻は、送り直しても「止まったと分かった時刻」のまま
    expect(fakes.sent[1]!.at).toBe(fakes.sent[0]!.at);
    expect(await read()).toMatchObject({ want: true, sent: true });
  });

  it.each([
    ["一部だけ失敗", { sent: 1, errors: 1 }],
    ["鳴らす携帯が無い", { sent: 0, errors: 0 }],
  ])("%s は送れたとみなす", async (_name, body) => {
    fakes.replies.push(() => Response.json(body));
    await set(true);
    expect((await read())!.sent).toBe(true);
  });

  it("★ まだ時間の来ない席は送らず、予約し直す", async () => {
    fakes.replies.push(fail);
    await set(true);
    await runDurableObjectAlarm(stub());
    expect(fakes.sent).toHaveLength(1);
    expect(await alarmAt()).toBe((await read())!.tried_at + SEAT_ALARM_RETRY_MS);
  });

  it("★ 送り直しは上限まで。新しい合図が来たら数え直す", async () => {
    fakes.replies = Array.from({ length: 50 }, () => fail);
    await set(true);
    for (let i = 0; i < SEAT_ALARM_MAX_RETRIES + 3; i++) {
      await patch({ tried_at: 1 });
      await runDurableObjectAlarm(stub());
    }
    expect(fakes.sent).toHaveLength(1 + SEAT_ALARM_MAX_RETRIES);
    expect(await alarmAt()).toBeNull();
    fakes.replies = [];
    await set(true);
    expect(await read()).toMatchObject({ sent: true, tries: 1 });
  });

  it("送る時刻は必ず前より後 (前の時刻が今より先でも)", async () => {
    await set(true);
    const ahead = Date.now() + 5_000;
    await patch({ at: ahead });
    await set(false);
    expect(fakes.sent[1]!.at).toBe(ahead + 1);
  });
});

describe("席の警報の競合", () => {
  /** 1 回目の送信を止めておき、その間に `during` をしてから `reply` で答える */
  async function whileSending(first: boolean, during: (a: SeatAlarm, s: DurableObjectStorage) => Promise<unknown>, reply: () => Response) {
    await inHub(async (alarm, storage) => {
      let arrived!: () => void;
      let release!: () => void;
      const sending = new Promise<void>((r) => { arrived = r; });
      const gate = new Promise<void>((r) => { release = r; });
      fakes.replies.push(async () => {
        arrived();
        await gate;
        return reply();
      });
      const running = alarm.set(signal(first));
      await sending;
      const other = during(alarm, storage);
      // 途中の合図が storage に入るのを待つ
      await new Promise((r) => setTimeout(r, 20));
      release();
      await Promise.all([running, other]);
    });
  }

  it("★ 送信中は、storage に「分からない」と alarm の予約が先に入っている", async () => {
    let seen: { state?: SeatAlarmState; alarm: number | null } | undefined;
    await whileSending(true, async (_a, s) => {
      seen = { state: await s.get<SeatAlarmState>(KEY), alarm: await s.getAlarm() };
    }, () => Response.json({ sent: 1, errors: 0 }));
    expect(seen!.state).toMatchObject({ want: true, sent: "unknown", tries: 1, at: fakes.sent[0]!.at });
    expect(seen!.alarm).not.toBeNull();
  });

  it("★ 送信中に逆の合図が来たら、送り終えてから止める (同時には送らない)", async () => {
    await whileSending(true, async (a) => {
      const stop = a.set(signal(false));
      await new Promise((r) => setTimeout(r, 5));
      expect(fakes.sent).toHaveLength(1);
      await stop;
    }, () => Response.json({ sent: 1, errors: 0 }));
    expect(fakes.actives()).toEqual([true, false]);
    expect(await read()).toMatchObject({ want: false, sent: false });
  });

  it("★ 送信中に逆の合図が来て、その送信が失敗しても、待たずに止める", async () => {
    await whileSending(true, (a) => a.set(signal(false)), fail);
    expect(fakes.actives()).toEqual([true, false]);
    expect(await read()).toMatchObject({ want: false, sent: false });
  });

  it("★ 応答だけ失われた後に直ったら、必ず止める", async () => {
    fakes.replies.push(() => { throw new Error("lost"); });
    await set(true);
    await set(false);
    expect(fakes.actives()).toEqual([true, false]);
    expect(await read()).toMatchObject({ want: false, sent: false });
  });

  it.each([true, false])("★ 送信中に DO が落ちた (「分からない」のまま) 後の alarm で、今の want (%s) を送り直す", async (want) => {
    await set(true);
    await patch({ want, sent: "unknown", tried_at: 1 });
    await runDurableObjectAlarm(stub());
    expect(fakes.actives()).toEqual([true, want]);
    expect(await read()).toMatchObject({ want, sent: want });
  });

  it("★ 確かめている間に画面が「直った」と言ったら、古い見張りの「止まった」は捨てる (初めての席でも)", async () => {
    const checkedAt = Date.now() - 100_000;
    await set(false);
    await set(true, { seatId: SEAT, checkedAt });
    expect(fakes.sent).toEqual([]);
    expect((await read())!.want).toBe(false);
  });

  it("★ 確かめている間に画面が「止まった」と言ったら、古い見張りの「直った」は捨てる", async () => {
    const checkedAt = Date.now() - 100_000;
    await set(true);
    await set(false, { seatId: SEAT, checkedAt });
    expect(fakes.actives()).toEqual([true]);
    expect((await read())!.want).toBe(true);
  });

  it("後から始めた見張りの結果は通る", async () => {
    await set(true);
    await set(false, { seatId: SEAT, checkedAt: Date.now() + 1 });
    expect(fakes.actives()).toEqual([true, false]);
  });
});

describe("命令の期限切れと同じ alarm を使う", () => {
  const command = () =>
    stub().fetch("https://recorder-hub.internal/kiosk-command", {
      method: "POST",
      body: JSON.stringify({ device_id: SEAT, id: "cmd", op: "legacy_alc_read" }),
    }).then((r) => r.text());
  const openSeat = async (headers: Record<string, string> = {}) => {
    const res = await stub().fetch("https://recorder-hub.internal/watch", {
      headers: {
        Upgrade: "websocket",
        "X-Recorder-Tenant-Id": tenant,
        "X-Recorder-Watcher-Kind": "manager-seat",
        "X-Recorder-Watcher-Device": SEAT_COLON,
        ...headers,
      },
    });
    const ws = res.webSocket!;
    ws.accept();
    return ws;
  };
  const expireAt = () => inHub(async (_a, s) => (await s.get<{ expires_at_ms: number }>("kexp:cmd"))?.expires_at_ms);

  it("★ 席の送り直しが早ければ早め、送り終えたら命令の期限に戻る", async () => {
    const ws = await openSeat();
    await command();
    const expiry = (await expireAt())!;
    expect(await alarmAt()).toBe(expiry);
    fakes.replies.push(fail);
    await set(true);
    expect(await alarmAt()).toBeLessThan(expiry);
    await patch({ tried_at: 1 });
    await runDurableObjectAlarm(stub());
    expect((await read())!.sent).toBe(true);
    // 送り直しの予約 (1 分後) が先に残っているので、それを回すと命令の期限になる
    await runDurableObjectAlarm(stub());
    expect(await alarmAt()).toBe(expiry);
    expect(await expireAt()).toBe(expiry);
    ws.close(1000);
  });

  it("★ 命令の期限が来た alarm でも、席の送り直しの予約は消えない", async () => {
    const ws = await openSeat();
    fakes.replies.push(fail);
    await set(true);
    await command();
    await inHub((_a, s) => s.put("kexp:cmd", { expires_at_ms: 1 }));
    await runDurableObjectAlarm(stub());
    expect(await expireAt()).toBeUndefined();
    expect(await alarmAt()).toBe((await read())!.tried_at + SEAT_ALARM_RETRY_MS);
    ws.close(1000);
  });

  describe("購読の口", () => {
    const wait = async (ok: () => boolean) => {
      for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
      expect(ok()).toBe(true);
    };

    it("★ 運行管理者席の購読の seat_alarm を受け、どの席かは接続から決める (切らない)", async () => {
      await inHub(async () => {});
      const ws = await openSeat({ "X-Recorder-Dev": "1" });
      let closed = false;
      ws.addEventListener("close", () => { closed = true; });
      ws.send(JSON.stringify({ type: "seat_alarm", active: true, seat_id: "alarm:ffffffffffffffff", tenant_id: "other" }));
      await wait(() => fakes.sent.length === 1);
      expect(fakes.sent[0]).toMatchObject({ tenant_id: tenant, seat_id: SEAT, label: "開発用 本社", active: true });
      ws.send(JSON.stringify({ type: "seat_alarm", active: false }));
      await wait(() => fakes.sent.length === 2);
      expect(fakes.sent[1]!.active).toBe(false);
      expect(closed).toBe(false);
      ws.close(1000);
    });

    it.each([
      ["キオスク", { "X-Recorder-Watcher-Kind": "kiosk" }, { type: "seat_alarm", active: true }],
      ["ログインの購読", { "X-Recorder-Watcher-Kind": "" }, { type: "seat_alarm", active: true }],
      ["席でも active が真偽値でない", {}, { type: "seat_alarm", active: "true" }],
      ["席でもほかの上り", {}, { type: "measurement", active: true }],
      ["席でも null", {}, null],
    ])("★ %s は今までどおり 1011 で切る", async (_name, headers, frame) => {
      await inHub(async () => {});
      const ws = await openSeat(headers);
      const closed = new Promise<number>((resolve) => ws.addEventListener("close", (e) => resolve(e.code)));
      ws.send(JSON.stringify(frame));
      expect(await closed).toBe(1011);
      expect(fakes.sent).toEqual([]);
    });
  });

  it("★ 見張りの結果は /seat-alarm から同じ所へ入る", async () => {
    await inHub(async () => {});
    const res = await stub().fetch("https://recorder-hub.internal/seat-alarm", {
      method: "POST",
      body: JSON.stringify({ tenantId: tenant, seatId: SEAT, active: true, checkedAt: Date.now() }),
    });
    expect(res.status).toBe(204);
    expect(fakes.actives()).toEqual([true]);
  });
});
