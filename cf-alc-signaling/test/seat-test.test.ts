import { describe, it, expect, afterEach, vi } from "vitest";
import { SELF, env } from "cloudflare:test";
import { isSeatTestRoom, seatOfTestRoom, SEAT_HEADER } from "../src/auth";

/**
 * 運行管理者席へのテスト着信の部屋 (`seat-test-<席の端末 ID>_<乱数>`)。
 *
 * - 部屋の一覧 (`/active-rooms` `/watch-rooms`) には、宛先の席を `?seat=` で名乗った見る側にだけ出す
 * - ほかの席 (名乗りなし・別の席) と FCM には出さない — 本番の席を鳴らさない
 * - 名乗りは query からだけ写す (client の SEAT_HEADER は消す)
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

async function ws(path: string, token = "prod-token", headers: Record<string, string> = {}) {
  const sep = path.includes("?") ? "&" : "?";
  const res = await SELF.fetch(`${BASE}${path}${sep}token=${token}`, {
    headers: { Upgrade: "websocket", ...headers },
  });
  if (!res.webSocket) return { res, q: null };
  opened.push(res.webSocket);
  return { res, q: collect(res.webSocket) };
}

const joinRoom = (roomId: string, role: "device" | "admin", token?: string, headers: Record<string, string> = {}) =>
  ws(`/room/${roomId}?role=${role}`, token, headers);

function seenRoomIds(q: Queue): string[] {
  const ids: string[] = [];
  for (const m of q.all as Array<{ type?: string; rooms?: string[]; roomId?: string }>) {
    if (m.type === "rooms_updated") ids.push(...(m.rooms ?? []));
    if (m.type === "room_answered" && m.roomId) ids.push(m.roomId);
  }
  return ids;
}

const outbound = (path: string, init?: RequestInit) => env.ALC_DEVICES!.fetch(`https://alc-devices${path}`, init);
const fcmCalls = async () => (await outbound("/__spy/fcm")).json<Array<{ rooms: Array<{ room_id: string }> }>>();

afterEach(async () => {
  for (const s of opened.splice(0)) {
    try {
      s.close(1000, "test done");
    } catch {
      /* already closed */
    }
  }
  for (const id of rooms.splice(0)) {
    await SELF.fetch(`${BASE}/active-rooms/${id}?token=prod-token`, { method: "DELETE" });
  }
  await sleep(50);
});

const SEAT = "11111111-2222-3333-4444-555555555555";
const OTHER_SEAT = "99999999-2222-3333-4444-555555555555";
const watchRooms = (query: string, headers: Record<string, string> = {}) => ws(`/watch-rooms${query}`, undefined, headers);
const listFor = async (query: string, headers: Record<string, string> = {}) => {
  const res = await SELF.fetch(`${BASE}/active-rooms${query}${query ? "&" : "?"}token=seat-token`, { headers });
  expect(res.status).toBe(200);
  return (await res.json<{ rooms: string[] }>()).rooms;
};

describe("seatOfTestRoom (純粋関数)", () => {
  it("宛先の席は prefix の後ろから最後の _ の前まで", () => {
    expect(seatOfTestRoom(`seat-test-${SEAT}_abc`)).toBe(SEAT);
    expect(isSeatTestRoom(`seat-test-${SEAT}_abc`)).toBe(true);
  });

  it("形が崩れていれば null (テスト着信の部屋ではある)", () => {
    expect(seatOfTestRoom("seat-test-noseparator")).toBeNull();
    expect(seatOfTestRoom("seat-test-_abc")).toBeNull();
    expect(isSeatTestRoom("seat-test-_abc")).toBe(true);
  });

  it("ほかの部屋は null", () => {
    expect(seatOfTestRoom("screen-sys-a")).toBeNull();
    expect(isSeatTestRoom("abc")).toBe(false);
  });
});

describe("seat-test- の部屋の見え方", () => {
  it("★ 宛先の席を名乗った一覧にだけ出て、名乗りなし・別の席・FCM には出ない", async () => {
    const room = newRoom(`seat-test-${SEAT}_`);
    const target = await watchRooms(`?seat=${SEAT}`);
    const other = await watchRooms(`?seat=${OTHER_SEAT}`);
    const plain = await watchRooms("");
    const before = (await fcmCalls()).length;
    await sleep(50);

    expect((await joinRoom(room, "device")).res.status).toBe(101);
    await sleep(100);

    expect(await listFor(`?seat=${SEAT}`)).toContain(room);
    expect(await listFor(`?seat=${OTHER_SEAT}`)).not.toContain(room);
    expect(await listFor("")).not.toContain(room);
    await vi.waitFor(() => expect(seenRoomIds(target.q!)).toContain(room));
    expect(seenRoomIds(other.q!)).not.toContain(room);
    expect(seenRoomIds(plain.q!)).not.toContain(room);
    for (const call of (await fcmCalls()).slice(before)) expect(call.rooms.map((r) => r.room_id)).not.toContain(room);
  });

  it("★ room_answered (席が入った知らせ) も宛先の席にだけ届く", async () => {
    const room = newRoom(`seat-test-${SEAT}_`);
    const target = await watchRooms(`?seat=${SEAT}`);
    const plain = await watchRooms("");
    await sleep(50);
    await joinRoom(room, "device");
    await joinRoom(room, "admin");
    await sleep(100);
    const answered = (q: Queue) => (q.all as Array<{ type?: string; roomId?: string }>).some(m => m.type === "room_answered" && m.roomId === room);
    expect(answered(target.q!)).toBe(true);
    expect(answered(plain.q!)).toBe(false);
  });

  it("形の崩れた seat-test- の部屋は誰にも出ない", async () => {
    const room = newRoom("seat-test-broken");
    await joinRoom(room, "device");
    await sleep(50);
    expect(await listFor("?seat=broken")).not.toContain(room);
    expect(await listFor("")).not.toContain(room);
  });

  it("client の SEAT_HEADER は信じない (query で名乗ったときだけ)", async () => {
    const room = newRoom(`seat-test-${SEAT}_`);
    await joinRoom(room, "device");
    await sleep(50);
    expect(await listFor("", { [SEAT_HEADER]: SEAT })).not.toContain(room);
    const w = await watchRooms("", { [SEAT_HEADER]: SEAT });
    await sleep(50);
    expect(seenRoomIds(w.q!)).not.toContain(room);
  });

  it("★ dev の席 (dev の鍵で購読) にも、dev でない発信のテスト着信が届く", async () => {
    const room = newRoom(`seat-test-${SEAT}_`);
    const dev = await ws(`/watch-rooms?seat=${SEAT}`, "dev-token");
    await sleep(50);
    await joinRoom(room, "device");
    await sleep(100);
    await vi.waitFor(() => expect(seenRoomIds(dev.q!)).toContain(room));
    const res = await SELF.fetch(`${BASE}/active-rooms?seat=${SEAT}&token=dev-token`);
    expect((await res.json<{ rooms: string[] }>()).rooms).toContain(room);
  });

  it("★ 別のテナントの鍵では、宛先の席を名乗っても出ない", async () => {
    const room = newRoom(`seat-test-${SEAT}_`);
    await joinRoom(room, "device");
    await sleep(50);
    const res = await SELF.fetch(`${BASE}/active-rooms?seat=${SEAT}&token=other-seat-token`);
    expect((await res.json<{ rooms: string[] }>()).rooms).not.toContain(room);
  });

  it("名乗った席にも、ふつうの点呼の部屋は今までどおり出る", async () => {
    const room = newRoom("tenko-");
    await joinRoom(room, "device");
    await sleep(50);
    expect(await listFor(`?seat=${SEAT}`)).toContain(room);
  });
});
