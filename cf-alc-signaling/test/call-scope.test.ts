import { describe, it, expect, afterEach, vi } from "vitest";
import { SELF, env, runInDurableObject } from "cloudflare:test";
import { DEVICE_TEST_ROOM_PREFIX, decideLoginAuth } from "../src/auth";

/**
 * 端末の管理の画面の口 (呼び出しの試し・受ける時間帯・つながっている端末) は、ログインした人の鍵だけを受け、
 * 同じ会社の端末だけを扱う。着信の FCM には部屋の会社を付ける (Refs ippoan/alc-app#1340)
 */

const BASE = "https://alc-signaling.test";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const OFF = { enabled: false, startHour: 0, startMin: 0, endHour: 24, endMin: 0, days: [] };
const registry = () => env.ROOM_REGISTRY.get(env.ROOM_REGISTRY.idFromName("registry"));

const opened: WebSocket[] = [];
let seq = 0;
const newDevice = () => `dev-${Date.now()}-${seq++}`;

async function ws(path: string) {
  const res = await SELF.fetch(`${BASE}${path}`, { headers: { Upgrade: "websocket" } });
  const socket = res.webSocket!;
  opened.push(socket);
  const all: Array<{ type?: string; rooms?: string[] }> = [];
  socket.addEventListener("message", (e) => all.push(JSON.parse((e as MessageEvent).data as string)));
  socket.accept();
  return { socket, calls: () => all.filter((m) => m.rooms?.some((id) => id.startsWith("test-call-"))).length };
}
const watch = (deviceId: string, token = "kiosk-token") => ws(`/watch-rooms?device_id=${deviceId}&token=${token}`);
const call = (method: string, path: string, token?: string, body?: unknown) =>
  SELF.fetch(`${BASE}${path}${token === undefined ? "" : `?token=${token}`}`, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
/** 試しの結果: 止められたか */
const blocked = async (deviceId: string, token = "viewer-token") =>
  (await (await call("POST", `/test-call/${deviceId}`, token)).json<{ blocked: boolean }>()).blocked;

afterEach(async () => {
  for (const s of opened.splice(0)) s.close(1000, "done");
  await sleep(50);
});

it("decideLoginAuth: ログインした人の鍵だけがテナントを返す", () => {
  const key = { active: true, tenant_id: "t" };
  expect(decideLoginAuth(null)).toBe(401);
  expect(decideLoginAuth({ ...key, active: false, role: "admin" })).toBe(401);
  expect(decideLoginAuth({ active: true, role: "admin" })).toBe(403);
  expect(decideLoginAuth(key)).toBe(403);
  expect(decideLoginAuth({ ...key, role: "device-tenko-manager" })).toBe(403);
  expect(decideLoginAuth({ ...key, role: "viewer" })).toBe("t");
  expect(decideLoginAuth({ ...key, role: "admin" })).toBe("t");
});

describe("鍵の種類", () => {
  const device = newDevice();
  it.each([
    ["GET", "/watchers", undefined],
    ["POST", "/test-call-all", undefined],
    ["POST", `/test-call/${device}`, undefined],
    ["PUT", `/device-schedule/${device}`, OFF],
    ["DELETE", `/device-schedule/${device}`, undefined],
  ])("★ %s %s: 鍵なし・不正は 401、端末の鍵は 403 で、何も起きない", async (method, path, body) => {
    const target = await watch(device);
    for (const [token, status] of [[undefined, 401], ["", 401], ["unknown", 401], ["kiosk-token", 403], ["seat-token", 403]] as const) {
      const res = await call(method, path, token, body);
      expect([token, res.status]).toEqual([token, status]);
      expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
      await res.text();
    }
    await sleep(50);
    expect(target.calls()).toBe(0);
    // 時間帯も書かれていない (書かれていれば止められる)
    expect(await blocked(device)).toBe(false);
  });
});

describe("会社の一致", () => {
  it("★ 1 台の試し: 同じ会社なら鳴り、別の会社からは 404 で鳴らない", async () => {
    const device = newDevice();
    const target = await watch(device);
    const other = await call("POST", `/test-call/${device}`, "other-tenant-token");
    expect([other.status, await other.json()]).toEqual([404, { error: "device_not_connected" }]);
    expect(await blocked(device, "prod-token")).toBe(false);
    await vi.waitFor(() => expect(target.calls()).toBe(1));
  });

  it("★ 全部の試し・つながっている端末: 同じ会社の分だけ", async () => {
    const [a, b] = [newDevice(), newDevice()];
    const mine = await watch(a);
    const theirs = await watch(b, "other-seat-token");
    const ids = async (token: string) =>
      (await (await call("GET", "/watchers", token)).json<{ count: number; watchers: Array<{ deviceId: string }> }>());
    expect(await ids("viewer-token")).toEqual({ count: 1, watchers: [{ deviceId: a }] });
    expect(await ids("other-tenant-token")).toEqual({ count: 1, watchers: [{ deviceId: b }] });

    const { results } = await (await call("POST", "/test-call-all", "viewer-token")).json<{ results: Array<{ device_id: string }> }>();
    expect(results.map((r) => r.device_id)).toEqual([a]);
    await vi.waitFor(() => expect(mine.calls()).toBe(1));
    expect(theirs.calls()).toBe(0);
  });

  it("★ 時間帯: つながっている別の会社の端末には 404、同じ会社なら効いて、消せる", async () => {
    const device = newDevice();
    await watch(device);
    expect((await call("PUT", `/device-schedule/${device}`, "other-tenant-token", OFF)).status).toBe(404);
    expect((await call("DELETE", `/device-schedule/${device}`, "other-tenant-token")).status).toBe(404);
    expect(await blocked(device)).toBe(false);
    expect((await call("PUT", `/device-schedule/${device}`, "viewer-token", OFF)).status).toBe(204);
    expect(await blocked(device)).toBe(true);
    expect((await call("DELETE", `/device-schedule/${device}`, "viewer-token")).status).toBe(204);
    expect(await blocked(device)).toBe(false);
  });

  it("★ つながっていない端末の時間帯: 書けるが、別の会社が書いた分は効かない", async () => {
    const device = newDevice();
    expect((await call("PUT", `/device-schedule/${device}`, "other-tenant-token", OFF)).status).toBe(204);
    await watch(device);
    expect(await blocked(device)).toBe(false);

    const offline = newDevice();
    expect((await call("PUT", `/device-schedule/${offline}`, "viewer-token", OFF)).status).toBe(204);
    await watch(offline);
    expect(await blocked(offline)).toBe(true);
  });

  it("壊れた本文は 400", async () => {
    const res = await SELF.fetch(`${BASE}/device-schedule/${newDevice()}?token=viewer-token`, { method: "PUT", body: "{" });
    expect(res.status).toBe(400);
  });

  it("端末が自分で送る時間帯 (set_schedule) も、その端末の会社の分として効く", async () => {
    const device = newDevice();
    const { socket } = await watch(device);
    socket.send(JSON.stringify({ type: "set_schedule", schedule: OFF }));
    await sleep(50);
    expect(await blocked(device)).toBe(true);
  });

  // JST の日曜 23:00 / 水曜 10:30
  it.each([
    ["時間帯なしのオン", { enabled: true }, { sunday: false, wednesday: false }],
    ["欄が null のオン", { enabled: true, startHour: null, days: null }, { sunday: false, wednesday: false }],
    ["オフ", { enabled: false }, { sunday: true, wednesday: true }],
    ["時間帯ありのオン", { enabled: true, startHour: 8, startMin: 0, endHour: 17, endMin: 0, days: [1, 2, 3, 4, 5] }, { sunday: true, wednesday: false }],
    ["一部の欄だけのオン (残りは平日 8〜17 時で埋める)", { enabled: true, endHour: 20 }, { sunday: true, wednesday: false }],
  ])("★ set_schedule %s: 日曜の夜と水曜の昼に止めるか", async (_name, schedule, want) => {
    const device = newDevice();
    const { socket } = await watch(device);
    // 前の設定 (オフ) が残っていても、新しく送った分に替わる
    socket.send(JSON.stringify({ type: "set_schedule", schedule: OFF }));
    socket.send(JSON.stringify({ type: "set_schedule", schedule }));
    await sleep(50);
    const at = async (iso: string) => {
      vi.setSystemTime(new Date(iso));
      return blocked(device);
    };
    try {
      vi.useFakeTimers({ toFake: ["Date"] });
      expect({ sunday: await at("2027-01-03T14:00:00Z"), wednesday: await at("2027-01-06T01:30:00Z") }).toEqual(want);
    } finally {
      vi.useRealTimers();
    }
  });

  it("会社の付いていない古い時間帯は、新しく書くか消すまで読む", async () => {
    const device = newDevice();
    await runInDurableObject(registry(), (_i, state) => state.storage.put(`schedule:${device}`, OFF));
    await watch(device);
    expect(await blocked(device)).toBe(true);
    await call("DELETE", `/device-schedule/${device}`, "viewer-token");
    expect(await blocked(device)).toBe(false);
  });
});

it("★ FCM には部屋の会社を付け、会社の分からない部屋は渡さない", async () => {
  const [legacy, mine, theirs] = [`legacy-${Date.now()}`, `it-a-${Date.now()}`, `it-b-${Date.now()}`];
  await runInDurableObject(registry(), (_i, state) => state.storage.put(`room:${legacy}`, Date.now()));
  await ws(`/room/${mine}?role=device&token=kiosk-token`);
  await ws(`/room/${theirs}?role=device&token=other-tenant-token`);
  const spy = () => env.ALC_DEVICES!.fetch("https://alc-devices/__spy/fcm");
  await vi.waitFor(async () => {
    const calls = await (await spy()).json<Array<Record<string, unknown>>>();
    expect(calls.at(-1)).toMatchObject({
      rooms: [{ room_id: mine, tenant_id: "tenant-1" }, { room_id: theirs, tenant_id: "tenant-2" }],
    });
    expect(calls.at(-1)).not.toHaveProperty("room_ids");
    expect(JSON.stringify(calls)).not.toContain(legacy);
  });
});

describe("呼び出しの記録 (FCM に載せる new_room_id)", () => {
  type Call = { rooms: Array<{ room_id: string }>; new_room_id?: string };
  const spy = async () => (await env.ALC_DEVICES!.fetch("https://alc-devices/__spy/fcm")).json<Call[]>();
  const enter = async (room: string, token = "kiosk-token") => (await ws(`/room/${room}?role=device&token=${token}`)).socket;
  /** `act` で増えた送信 (`count` 回ぶん待つ) */
  const during = async (count: number, act: () => Promise<unknown>) => {
    const before = (await spy()).length;
    await act();
    await vi.waitFor(async () => expect((await spy()).length).toBe(before + count));
    await sleep(100);
    return (await spy()).slice(before);
  };

  it("★ 端末が部屋に入るたびに渡し (同じ部屋の 2 回目も)、部屋が消えたときの送り直しでは渡さない", async () => {
    const [kept, room] = [`it-kept-${Date.now()}`, `it-again-${Date.now()}`];
    const sockets: WebSocket[] = [];
    expect((await during(1, () => enter(kept))).map((c) => c.new_room_id)).toEqual([kept]);
    for (let i = 0; i < 2; i++) {
      const entered = await during(1, async () => sockets.push(await enter(room)));
      expect(entered.map((c) => c.new_room_id)).toEqual([room]);
      const left = await during(1, async () => sockets.pop()!.close(1000, "done"));
      expect(left[0].rooms.map((r) => r.room_id)).toContain(kept);
      expect(left[0]).not.toHaveProperty("new_room_id");
    }
  });

  it("★ 画面共有と、FCM で知らせない部屋 (dev・テスト発信) では渡さない", async () => {
    await during(1, () => enter(`it-kept2-${Date.now()}`));
    for (const [room, token] of [
      [`screen-${Date.now()}`, "kiosk-token"],
      [`screen-sys-${Date.now()}`, "seat-token"],
      [`it-dev-${Date.now()}`, "dev-token"],
      [`${DEVICE_TEST_ROOM_PREFIX}${Date.now()}`, "kiosk-token"],
    ]) {
      const [call] = await during(1, () => enter(room, token));
      expect([room, call.new_room_id]).toEqual([room, undefined]);
    }
  });
});
