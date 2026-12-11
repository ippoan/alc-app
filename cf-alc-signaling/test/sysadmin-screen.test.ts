import { describe, it, expect, afterEach } from "vitest";
import { SELF, env, runInDurableObject } from "cloudflare:test";
import { decideSysScreenAuth, viewerTenantOf, isSysAdminScreenRoom, TENANT_HEADER } from "../src/auth";
import type { SignalingRoom } from "../src/signaling-room";

/**
 * システム管理者に見せる画面共有の部屋 (`screen-sys-`) の鍵とテナント。
 *
 * - 送る側 (device) は端末の鍵 (`device-…`) が必須。鍵のテナントを部屋に残す
 * - 見る側 (admin) はシステム管理者の鍵 (`admin`) が必須で、テナントが送る側と一致するときだけ入れる
 * - 部屋の一覧 (`/active-rooms` `/watch-rooms`) には、テナントの一致するシステム管理者の鍵にだけ出す
 * - 運行管理者席向けの `screen-` の部屋・点呼の部屋は今までどおり (鍵を求めない)
 *
 * 鍵は test/mocks/auth-worker.mjs の表: prod-token = admin/tenant-1、other-tenant-token = admin/tenant-2、
 * kiosk-token・seat-token = 端末/tenant-1、other-seat-token = 端末/tenant-2、viewer-token = viewer/tenant-1
 */

const BASE = "https://alc-signaling.test";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Queue {
  ws: WebSocket;
  all: unknown[];
}

function collect(ws: WebSocket): Queue {
  const all: unknown[] = [];
  ws.addEventListener("message", (event) => {
    const data = (event as MessageEvent).data as string;
    try {
      all.push(JSON.parse(data));
    } catch {
      all.push(data);
    }
  });
  ws.accept();
  return { ws, all };
}

const opened: WebSocket[] = [];
const rooms: string[] = [];
let seq = 0;

function newRoom(prefix: string): string {
  const id = `${prefix}${Date.now()}-${seq++}`;
  rooms.push(id);
  return id;
}

async function ws(path: string, token?: string, headers: Record<string, string> = {}) {
  const sep = path.includes("?") ? "&" : "?";
  const res = await SELF.fetch(`${BASE}${path}${token !== undefined ? `${sep}token=${token}` : ""}`, {
    headers: { Upgrade: "websocket", ...headers },
  });
  if (!res.webSocket) return { res, q: null };
  opened.push(res.webSocket);
  return { res, q: collect(res.webSocket) };
}

const joinRoom = (roomId: string, role: "device" | "admin", token?: string, headers: Record<string, string> = {}) =>
  ws(`/room/${roomId}?role=${role}`, token, headers);

async function activeRooms(token?: string, headers: Record<string, string> = {}): Promise<string[]> {
  const res = await SELF.fetch(`${BASE}/active-rooms${token !== undefined ? `?token=${token}` : ""}`, { headers });
  expect(res.status).toBe(200);
  return (await res.json<{ rooms: string[] }>()).rooms;
}

function seenRoomIds(q: Queue): string[] {
  const ids: string[] = [];
  for (const m of q.all as Array<{ type?: string; rooms?: string[]; roomId?: string }>) {
    if (m.type === "rooms_updated") ids.push(...(m.rooms ?? []));
    if (m.type === "room_answered" && m.roomId) ids.push(m.roomId);
  }
  return ids;
}

const outbound = (path: string, init?: RequestInit) => env.ALC_DEVICES!.fetch(`https://alc-devices${path}`, init);
const fcmCalls = async () => (await outbound("/__spy/fcm")).json<Array<{ room_ids: string[] }>>();

afterEach(async () => {
  for (const s of opened.splice(0)) {
    try {
      s.close(1000, "test done");
    } catch {
      /* already closed */
    }
  }
  for (const id of rooms.splice(0)) {
    await SELF.fetch(`${BASE}/active-rooms/${id}`, { method: "DELETE" });
  }
  await sleep(50);
});

describe("decideSysScreenAuth / viewerTenantOf (純粋関数)", () => {
  it("active でなければ 401", () => {
    expect(decideSysScreenAuth(null, "device")).toBe(401);
    expect(decideSysScreenAuth(undefined, "admin")).toBe(401);
    expect(decideSysScreenAuth({ active: false, role: "admin", tenant_id: "t" }, "admin")).toBe(401);
  });

  it("テナントか role が無ければ 403", () => {
    expect(decideSysScreenAuth({ active: true, role: "device-kiosk" }, "device")).toBe(403);
    expect(decideSysScreenAuth({ active: true, tenant_id: "t" }, "admin")).toBe(403);
  });

  it("★ 送る側は端末の鍵 (device-…)、見る側はシステム管理者の鍵 (admin) だけ。通ればテナントを返す", () => {
    expect(decideSysScreenAuth({ active: true, role: "device-kiosk", tenant_id: "t" }, "device")).toBe("t");
    expect(decideSysScreenAuth({ active: true, role: "device-tenko-manager", tenant_id: "t" }, "device")).toBe("t");
    expect(decideSysScreenAuth({ active: true, role: "admin", tenant_id: "t" }, "device")).toBe(403);
    expect(decideSysScreenAuth({ active: true, role: "admin", tenant_id: "t" }, "admin")).toBe("t");
    expect(decideSysScreenAuth({ active: true, role: "device-tenko-manager", tenant_id: "t" }, "admin")).toBe(403);
    expect(decideSysScreenAuth({ active: true, role: "viewer", tenant_id: "t" }, "admin")).toBe(403);
  });

  it("一覧を見る側のテナントはシステム管理者の鍵のときだけ", () => {
    expect(viewerTenantOf(null)).toBeNull();
    expect(viewerTenantOf({ active: false, role: "admin", tenant_id: "t" })).toBeNull();
    expect(viewerTenantOf({ active: true, role: "device-tenko-manager", tenant_id: "t" })).toBeNull();
    expect(viewerTenantOf({ active: true, role: "admin" })).toBeNull();
    expect(viewerTenantOf({ active: true, role: "admin", tenant_id: "t" })).toBe("t");
  });

  it("screen-sys- で始まる部屋だけ", () => {
    expect(isSysAdminScreenRoom("screen-sys-a")).toBe(true);
    expect(isSysAdminScreenRoom("screen-a")).toBe(false);
  });
});

describe("screen-sys- の部屋に入る (送る側)", () => {
  it("★ 鍵が無い・端末の鍵でない・切れた鍵は入れない", async () => {
    const room = newRoom("screen-sys-");
    expect((await joinRoom(room, "device")).res.status).toBe(401);
    expect((await joinRoom(room, "device", "prod-token")).res.status).toBe(403);
    expect((await joinRoom(room, "device", "unknown-token")).res.status).toBe(401);
    expect(await activeRooms("prod-token")).not.toContain(room);
  });

  it("★ 端末の鍵なら入れて、同じテナントのシステム管理者の一覧にだけ出る", async () => {
    const room = newRoom("screen-sys-");
    const { res } = await joinRoom(room, "device", "seat-token");
    expect(res.status).toBe(101);
    await sleep(50);

    expect(await activeRooms("prod-token")).toContain(room);
    expect(await activeRooms()).not.toContain(room);
    expect(await activeRooms("other-tenant-token")).not.toContain(room);
    expect(await activeRooms("seat-token")).not.toContain(room);
    expect(await activeRooms("viewer-token")).not.toContain(room);
  });

  it("client が付けたテナントのヘッダは捨てる (鍵の無い一覧に出さない)", async () => {
    const room = newRoom("screen-sys-");
    await joinRoom(room, "device", "kiosk-token");
    await sleep(50);
    expect(await activeRooms(undefined, { [TENANT_HEADER]: "tenant-1" })).not.toContain(room);
  });

  it("★ FCM (運行管理者への着信) には screen-sys- の部屋を渡さない", async () => {
    await outbound("/__spy/reset", { method: "POST" });
    const room = newRoom("screen-sys-");
    await joinRoom(room, "device", "seat-token");
    await sleep(100);
    for (const call of await fcmCalls()) expect(call.room_ids).not.toContain(room);
  });
});

describe("screen-sys- の部屋を見る (見る側)", () => {
  it("★ 同じテナントのシステム管理者の鍵だけ入れる", async () => {
    const room = newRoom("screen-sys-");
    await joinRoom(room, "device", "seat-token");

    expect((await joinRoom(room, "admin")).res.status).toBe(401);
    expect((await joinRoom(room, "admin", "seat-token")).res.status).toBe(403);
    expect((await joinRoom(room, "admin", "other-tenant-token")).res.status).toBe(403);
    // client がテナントのヘッダを偽っても、worker が鍵のテナントで上書きする
    expect((await joinRoom(room, "admin", "other-tenant-token", { [TENANT_HEADER]: "tenant-1" })).res.status).toBe(403);

    const { res, q } = await joinRoom(room, "admin", "prod-token");
    expect(res.status).toBe(101);
    await sleep(50);
    expect((q!.all as Array<{ type?: string }>).some((m) => m.type === "peer_joined")).toBe(true);
  });

  it("送る側が居ない部屋には入れない", async () => {
    const room = newRoom("screen-sys-");
    expect((await joinRoom(room, "admin", "prod-token")).res.status).toBe(403);
  });

  it("別テナントの端末が送る部屋には、こちらのシステム管理者は入れない", async () => {
    const room = newRoom("screen-sys-");
    await joinRoom(room, "device", "other-seat-token");
    expect((await joinRoom(room, "admin", "prod-token")).res.status).toBe(403);
    expect((await joinRoom(room, "admin", "other-tenant-token")).res.status).toBe(101);
  });

  it("同じ部屋に、テナントの無い送る側が入り直したら、前のテナントは残さない", async () => {
    const room = newRoom("screen-sys-");
    const stub = env.SIGNALING_ROOM.get(env.SIGNALING_ROOM.idFromName(room));
    await runInDurableObject(stub, async (_i, state) => {
      await state.storage.put("tenant", "tenant-1");
    });
    // 運行管理者席向けの部屋と同じ道 (鍵なし) では screen-sys- に入れないので、DO を直に叩いて確かめる
    await runInDurableObject(stub, async (instance) => {
      const res = await (instance as unknown as SignalingRoom).fetch(new Request(`${BASE}/room/${room}?role=device`, { headers: { Upgrade: "websocket" } }));
      expect(res.status).toBe(101);
      res.webSocket?.accept();
      res.webSocket?.close();
    });
    await runInDurableObject(stub, async (_i, state) => {
      expect(await state.storage.get("tenant")).toBeUndefined();
    });
  });
});

describe("開発用の端末の screen-sys- の部屋 (dev の区別をしない)", () => {
  it("★ dev / dev でない両方のシステム管理者の一覧に出て、応答も両方に届く", async () => {
    const prod = await ws("/watch-rooms?device_id=", "prod-token");
    const dev = await ws("/watch-rooms?device_id=", "dev-token");
    const other = await ws("/watch-rooms?device_id=", "other-tenant-token");
    await sleep(50);

    const room = newRoom("screen-sys-");
    await joinRoom(room, "device", "dev-kiosk-token");
    await sleep(100);
    expect(seenRoomIds(prod.q!)).toContain(room);
    expect(seenRoomIds(dev.q!)).toContain(room);
    expect(seenRoomIds(other.q!)).not.toContain(room);

    expect(await activeRooms("prod-token")).toContain(room);
    expect(await activeRooms("dev-token")).toContain(room);
    expect(await activeRooms("other-tenant-token")).not.toContain(room);

    // 誰かが入ると room_answered が出る。それも両方に届く (もう一方の着信の知らせを止める)
    const answered = (q: Queue) => (q.all as Array<{ type?: string; roomId?: string }>).some((m) => m.type === "room_answered" && m.roomId === room);
    expect((await joinRoom(room, "admin", "prod-token")).res.status).toBe(101);
    await sleep(100);
    expect(answered(prod.q!)).toBe(true);
    expect(answered(dev.q!)).toBe(true);
    expect(answered(other.q!)).toBe(false);
  });

  it("dev でない端末の部屋も、dev のシステム管理者の一覧に出る", async () => {
    const room = newRoom("screen-sys-");
    await joinRoom(room, "device", "kiosk-token");
    await sleep(50);
    expect(await activeRooms("dev-token")).toContain(room);
  });

  it("★ dev でないシステム管理者も入れる (同じテナントだけ)", async () => {
    const room = newRoom("screen-sys-");
    await joinRoom(room, "device", "dev-kiosk-token");
    expect((await joinRoom(room, "admin", "other-tenant-token")).res.status).toBe(403);
    expect((await joinRoom(room, "admin", "prod-token")).res.status).toBe(101);
  });

  it("dev のシステム管理者も入れる", async () => {
    const room = newRoom("screen-sys-");
    await joinRoom(room, "device", "dev-kiosk-token");
    expect((await joinRoom(room, "admin", "dev-token")).res.status).toBe(101);
  });

  it("dev端末の screen- 以外の部屋は今までどおり dev でない admin を入れない", async () => {
    const room = newRoom("tenko-devonly-");
    await joinRoom(room, "device", "dev-kiosk-token");
    expect((await joinRoom(room, "admin", "prod-token")).res.status).toBe(403);
  });
});

describe("運行管理者席向けの screen- の部屋は今までどおり", () => {
  it("鍵なしで入れ、鍵なしの一覧にも出る", async () => {
    const room = newRoom("screen-");
    expect((await joinRoom(room, "device")).res.status).toBe(101);
    await sleep(50);
    expect(await activeRooms()).toContain(room);
    expect(await activeRooms("prod-token")).toContain(room);
    expect((await joinRoom(room, "admin")).res.status).toBe(101);
  });
});

describe("/watch-rooms", () => {
  it("★ screen-sys- の部屋 (rooms_updated・room_answered) は同じテナントのシステム管理者の購読者にだけ届く", async () => {
    const mine = await ws("/watch-rooms?device_id=", "prod-token");
    const other = await ws("/watch-rooms?device_id=", "other-tenant-token");
    const plain = await ws("/watch-rooms?device_id=");
    await sleep(50);

    const room = newRoom("screen-sys-");
    await joinRoom(room, "device", "seat-token");
    await sleep(150);

    expect(seenRoomIds(mine.q!)).toContain(room);
    expect(seenRoomIds(other.q!)).not.toContain(room);
    expect(seenRoomIds(plain.q!)).not.toContain(room);
  });

  it("購読を張った時点で在る部屋も、同じテナントのシステム管理者にだけ最初の一覧で届く", async () => {
    const room = newRoom("screen-sys-");
    await joinRoom(room, "device", "kiosk-token");
    await sleep(50);
    const mine = await ws("/watch-rooms?device_id=", "prod-token");
    const plain = await ws("/watch-rooms?device_id=");
    await sleep(50);
    expect(seenRoomIds(mine.q!)).toContain(room);
    expect(seenRoomIds(plain.q!)).not.toContain(room);
  });

  it("テスト着信の一覧にも screen-sys- の部屋を混ぜない", async () => {
    const room = newRoom("screen-sys-");
    await joinRoom(room, "device", "seat-token");
    const plain = await ws("/watch-rooms?device_id=");
    await sleep(50);
    await SELF.fetch(`${BASE}/test-call-all`, { method: "POST" });
    await sleep(50);
    expect(seenRoomIds(plain.q!)).not.toContain(room);
  });
});
