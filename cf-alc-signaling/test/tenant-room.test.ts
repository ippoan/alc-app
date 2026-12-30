import { describe, it, expect, afterEach, vi } from "vitest";
import { SELF, env } from "cloudflare:test";
import { decideMemberAuth, SYSADMIN_HEADER, TENANT_HEADER } from "../src/auth";

/**
 * どの部屋 (遠隔点呼・IT点呼・画面共有・携帯への電話) も、鍵が必須で、鍵のテナントが同じ相手とだけ繋がる。
 * 鍵は登録済みの端末でもログイン済みの人でもよい (test/mocks/auth-worker.mjs の表)
 */

const BASE = "https://alc-signaling.test";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const KINDS = ["", "it-", "screen-", "phone-"];

const opened: WebSocket[] = [];
let seq = 0;
const newRoom = (prefix: string) => `${prefix}t${Date.now()}-${seq++}`;

async function ws(path: string, headers: Record<string, string> = {}) {
  const res = await SELF.fetch(`${BASE}${path}`, { headers: { Upgrade: "websocket", ...headers } });
  const all: Array<{ type?: string; rooms?: string[] }> = [];
  if (res.webSocket) {
    opened.push(res.webSocket);
    res.webSocket.addEventListener("message", (e) => all.push(JSON.parse((e as MessageEvent).data as string)));
    res.webSocket.accept();
  }
  return { status: res.status, all };
}
const q = (token?: string) => (token === undefined ? "" : `&token=${token}`);
const join = (room: string, role: string, token?: string) => ws(`/room/${room}?role=${role}${q(token)}`);
const list = async (token: string, headers: Record<string, string> = {}) =>
  (await (await SELF.fetch(`${BASE}/active-rooms?token=${token}`, { headers })).json<{ rooms: string[] }>()).rooms;
const fcm = async () =>
  (await env.ALC_DEVICES!.fetch("https://alc-devices/__spy/fcm")).json<Array<{ rooms: Array<{ room_id: string; tenant_id: string }> }>>();

afterEach(async () => {
  for (const s of opened.splice(0)) s.close(1000, "done");
  await sleep(50);
});

describe("decideMemberAuth", () => {
  it("検証に落ちた鍵は 401、テナントの無い鍵は 403、それ以外はテナントを返す", () => {
    expect(decideMemberAuth(null)).toBe(401);
    expect(decideMemberAuth({ active: false, tenant_id: "t" })).toBe(401);
    expect(decideMemberAuth({ active: true })).toBe(403);
    expect(decideMemberAuth({ active: true, role: "viewer", tenant_id: "t" })).toBe("t");
  });
});

describe("鍵が無い・不正", () => {
  it("★ 部屋にも一覧にも入れず、部屋を一覧から消せない", async () => {
    for (const token of [undefined, "", "unknown"]) {
      for (const kind of KINDS) {
        expect((await join(newRoom(kind), "device", token)).status).toBe(401);
        expect((await join(newRoom(kind), "admin", token)).status).toBe(401);
      }
      expect((await ws(`/watch-rooms?device_id=x${q(token)}`)).status).toBe(401);
      expect((await SELF.fetch(`${BASE}/active-rooms?x=1${q(token)}`)).status).toBe(401);
      expect((await SELF.fetch(`${BASE}/active-rooms/r?x=1${q(token)}`, { method: "DELETE" })).status).toBe(401);
    }
  });
});

describe("会社 (テナント) の一致", () => {
  it.each(KINDS)("★ %s の部屋は同じ会社の一覧にだけ出て、同じ会社の席だけが入れる", async (kind) => {
    const room = newRoom(kind);
    const mine = await ws("/watch-rooms?token=seat-token");
    const other = await ws("/watch-rooms?token=other-seat-token");
    expect((await join(room, "device", "kiosk-token")).status).toBe(101);
    await sleep(100);
    const seen = (w: typeof mine) => w.all.some((m) => m.rooms?.includes(room));
    expect([seen(mine), seen(other)]).toEqual([true, false]);
    expect(await list("seat-token")).toContain(room);
    expect(await list("viewer-token")).toContain(room);
    expect(await list("other-tenant-token")).not.toContain(room);

    expect((await join(room, "admin", "other-seat-token")).status).toBe(403);
    expect((await join(room, "admin", "seat-token")).status).toBe(101);
  });

  it("★ 先に入って待っていた別の会社の席は、送る側が入ったら切られる", async () => {
    const room = newRoom("");
    const squatter = await join(room, "admin", "other-seat-token");
    expect(squatter.status).toBe(101);
    const device = await join(room, "device", "kiosk-token");
    await sleep(50);
    expect(squatter.all).toEqual([]);
    expect(device.all).toEqual([]);
    expect((await join(room, "admin", "seat-token")).status).toBe(101);
  });

  it("client が付けたヘッダは信じない", async () => {
    const room = newRoom("phone-");
    await join(room, "device", "kiosk-token");
    const sys = newRoom("screen-sys-");
    await join(sys, "device", "kiosk-token");
    await sleep(50);
    expect(await list("other-seat-token", { [TENANT_HEADER]: "tenant-1" })).not.toContain(room);
    expect(await list("seat-token", { [SYSADMIN_HEADER]: "1" })).not.toContain(sys);
  });

  it("★ 一覧から消せるのは同じ会社だけ。消しても通話は続く", async () => {
    const room = newRoom("phone-");
    const device = await join(room, "device", "kiosk-token");
    await join(room, "admin", "seat-token");
    await sleep(50);
    const del = (token: string) => SELF.fetch(`${BASE}/active-rooms/${room}?token=${token}`, { method: "DELETE" });
    expect((await del("other-seat-token")).status).toBe(403);
    expect(await list("seat-token")).toContain(room);
    expect((await del("seat-token")).status).toBe(204);
    expect(await list("seat-token")).not.toContain(room);
    opened.at(-1)!.send(JSON.stringify({ type: "sdp_answer", sdp: "x" }));
    await sleep(50);
    await vi.waitFor(() => expect(device.all).toContainEqual({ type: "sdp_answer", sdp: "x" }));
  });

  it("送る側が抜けたら一覧から消える", async () => {
    const room = newRoom("it-");
    await join(room, "device", "kiosk-token");
    await sleep(50);
    expect(await list("seat-token")).toContain(room);
    opened.at(-1)!.close(1000, "bye");
    await sleep(100);
    expect(await list("seat-token")).not.toContain(room);
  });
});

it("★ FCM は会社の端末すべてへ届くので、電話と端末のテスト発信の部屋は載せない。点呼の部屋は今までどおり載る", async () => {
  const phone = newRoom("phone-");
  const tenko = newRoom("it-");
  await join(phone, "device", "kiosk-token");
  const test = newRoom("device-test_it");
  await join(test, "device", "kiosk-token");
  await join(tenko, "device", "kiosk-token");
  await sleep(100);
  const ids = (await fcm()).flatMap((c) => c.rooms.map((r) => r.room_id));
  expect(ids).toContain(tenko);
  expect(ids).not.toContain(phone);
  expect(ids).not.toContain(test);
  expect(await list("seat-token")).toContain(test);
});
