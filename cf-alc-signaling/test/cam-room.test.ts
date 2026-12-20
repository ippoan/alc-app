import { describe, it, expect, afterEach, vi } from "vitest";
import { SELF, env, runInDurableObject } from "cloudflare:test";
import { decideCamAdminAuth, decideCamDeviceAuth, decideCamDeviceWithoutToken, CAM_DEVICE_TOKEN_REQUIRED } from "../src/auth";
import {
  CLOSE_PREEMPTED,
  CLOSE_STANDBY,
  DEVICE_STALE_MS,
  MAX_VIEWERS,
  decideDeviceEntry,
  formatCamLog,
  isStaleDevice,
  tail6,
  parseRank,
  type CameraSignalingRoom,
} from "../src/camera-signaling-room";

/**
 * 拠点カメラ中継 (cam-room) の複数 viewer 対応 (protocol v2) と、
 * 遠隔点呼 (/room) の device_id 受け渡し。
 */

const BASE = "https://alc-signaling.test";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Queue {
  ws: WebSocket;
  all: Array<Record<string, unknown>>;
}

const opened: WebSocket[] = [];
let seq = 0;
const newRoom = (label: string) => `${label}-${Date.now()}-${seq++}`;

async function connect(path: string): Promise<{ res: Response; q: Queue | null }> {
  const res = await SELF.fetch(`${BASE}${path}`, { headers: { Upgrade: "websocket" } });
  if (!res.webSocket) return { res, q: null };
  const ws = res.webSocket;
  opened.push(ws);
  const all: Array<Record<string, unknown>> = [];
  ws.addEventListener("message", (e) => all.push(JSON.parse((e as MessageEvent).data as string)));
  ws.accept();
  return { res, q: { ws, all } };
}

const camDevice = (room: string, query = "&proto=2") => connect(`/cam-room/${room}?role=device${query}`);
/** 偽の auth-worker のカメラの一覧に、そのテナントのカメラとして部屋を足す (見る側はテナントのカメラの部屋にしか入れない) */
async function addCamera(room: string, tenant = "tenant-1"): Promise<void> {
  await env.AUTH_WORKER.fetch("https://auth-worker.test/__test/cameras", {
    method: "POST",
    body: JSON.stringify({ tenant_id: tenant, id: room }),
  });
}
const camAdmin = async (room: string, token = "prod-token") => {
  await addCamera(room);
  return connect(`/cam-room/${room}?role=admin&token=${token}`);
};
/** 一覧に足さずに見る側として入る (テナントの照合のテスト用) */
const camAdminRaw = (room: string, token: string) => connect(`/cam-room/${room}?role=admin&token=${token}`);
const send = (q: Queue, msg: unknown) => q.ws.send(JSON.stringify(msg));

afterEach(() => {
  for (const s of opened.splice(0)) {
    try {
      s.close(1000, "test done");
    } catch {
      /* already closed */
    }
  }
});

describe("decideCamAdminAuth", () => {
  it("admin と運行管理者席の鍵は通し、viewer・他の device 鍵等は 403、非 active は 401", () => {
    expect(decideCamAdminAuth({ active: true, role: "admin" })).toBe(101);
    expect(decideCamAdminAuth({ active: true, role: "device-tenko-manager" })).toBe(101);
    expect(decideCamAdminAuth({ active: true, role: "device-kiosk" })).toBe(403);
    expect(decideCamAdminAuth({ active: true, role: "manager" })).toBe(403);
    expect(decideCamAdminAuth({ active: true, role: "viewer" })).toBe(403);
    expect(decideCamAdminAuth({ active: true })).toBe(403);
    expect(decideCamAdminAuth({ active: false })).toBe(401);
    expect(decideCamAdminAuth(null)).toBe(401);
  });

  it("WS ハンドシェイクでも席の鍵は入れ、viewer・他の device 鍵は 403", async () => {
    const room = newRoom("cam-auth");
    expect((await camAdmin(room, "seat-token")).res.status).toBe(101);
    expect((await camAdmin(room, "viewer-token")).res.status).toBe(403);
    expect((await camAdmin(room, "kiosk-token")).res.status).toBe(403);
  });
});

describe("見る側はその鍵のテナントのカメラの部屋にだけ入れる", () => {
  it("別のテナントの管理者・席の鍵は、カメラの id を知っていても 403", async () => {
    const room = newRoom("cam-tenant");
    await addCamera(room, "tenant-1");
    expect((await camAdminRaw(room, "other-tenant-token")).res.status).toBe(403);
    expect((await camAdminRaw(room, "other-seat-token")).res.status).toBe(403);
    expect((await camAdminRaw(room, "prod-token")).res.status).toBe(101);
    expect((await camAdminRaw(room, "seat-token")).res.status).toBe(101);
  });

  it("どのテナントの一覧にも無い部屋は、管理者でも 403", async () => {
    const room = newRoom("cam-unknown");
    expect((await camAdminRaw(room, "prod-token")).res.status).toBe(403);
    expect((await camAdminRaw(room, "seat-token")).res.status).toBe(403);
  });

  it("一覧が引けない (500) ときは入れない", async () => {
    const room = newRoom("cam-listboom");
    await addCamera(room, "tenant-1");
    expect((await camAdminRaw(room, "list-boom-token")).res.status).toBe(403);
  });

  it("管理者ログインの JWT は画面用の proxy へ証明と origin を付けて、席の鍵は端末用の proxy へ引く", async () => {
    const room = newRoom("cam-paths");
    await addCamera(room, "tenant-1");
    expect((await camAdminRaw(room, "prod-token")).res.status).toBe(101);
    expect((await camAdminRaw(room, "seat-token")).res.status).toBe(101);
    const calls = (await (await env.AUTH_WORKER.fetch("https://auth-worker.test/__test/camera-list-calls")).json()) as Array<{
      path: string;
      token: string;
      proxySecret: string | null;
      proxyOrigin: string | null;
    }>;
    const admin = calls.filter((c) => c.token === "prod-token").at(-1);
    const seat = calls.filter((c) => c.token === "seat-token").at(-1);
    expect(admin).toEqual({
      path: "/alc-proxy/api/cam-clips/cameras",
      token: "prod-token",
      proxySecret: "test-shared-secret",
      proxyOrigin: BASE,
    });
    expect(seat?.path).toBe("/device-data-proxy/api/cam-clips/cameras");
    expect(seat?.proxySecret).toBeNull();
  });
});

describe("cam-room device の鍵", () => {
  it("decideCamDeviceAuth: device-cam-host だけ通し、他の role は 403、非 active は 401", () => {
    expect(decideCamDeviceAuth({ active: true, role: "device-cam-host" })).toBe(101);
    expect(decideCamDeviceAuth({ active: true, role: "device-kiosk" })).toBe(403);
    expect(decideCamDeviceAuth({ active: true, role: "admin" })).toBe(403);
    expect(decideCamDeviceAuth({ active: true })).toBe(403);
    expect(decideCamDeviceAuth({ active: false, role: "device-cam-host" })).toBe(401);
    expect(decideCamDeviceAuth(null)).toBe(401);
  });

  it("token 無しは移行期間の間だけ通す (フラグを true にすると 401)", () => {
    expect(CAM_DEVICE_TOKEN_REQUIRED).toBe(false);
    expect(decideCamDeviceWithoutToken()).toBe(101);
    expect(decideCamDeviceWithoutToken(true)).toBe(401);
  });

  it("WS ハンドシェイク: cam-host の鍵と token 無しは入れ、他の鍵は 403・不正は 401", async () => {
    expect((await camDevice(newRoom("cam-dev-ok"), "&proto=2&token=cam-host-token")).res.status).toBe(101);
    expect((await camDevice(newRoom("cam-dev-none"))).res.status).toBe(101);
    expect((await camDevice(newRoom("cam-dev-kiosk"), "&token=kiosk-token")).res.status).toBe(403);
    expect((await camDevice(newRoom("cam-dev-admin"), "&token=prod-token")).res.status).toBe(403);
    expect((await camDevice(newRoom("cam-dev-bad"), "&token=nope")).res.status).toBe(401);
    expect((await camDevice(newRoom("cam-dev-empty"), "&token=")).res.status).toBe(401);
  });

  it("admin は token 無し・空で 401、cam-host の鍵で 403", async () => {
    const room = newRoom("cam-admin-tok");
    expect((await connect(`/cam-room/${room}?role=admin`)).res.status).toBe(401);
    expect((await camAdmin(room, "")).res.status).toBe(401);
    expect((await camAdmin(room, "cam-host-token")).res.status).toBe(403);
  });

  it("拠点 PC の鍵は、その拠点 PC の担当カメラの部屋にだけ見る側として入れる", async () => {
    const mine = await camAdmin("cam-mine-1", "cam-host-token");
    expect(mine.res.status).toBe(101);
    // 担当でない部屋・担当の無い鍵・担当が読めない鍵は 403
    expect((await camAdmin(newRoom("cam-not-mine"), "cam-host-token")).res.status).toBe(403);
    expect((await camAdmin("cam-mine-1", "cam-host-token-2")).res.status).toBe(403);
    expect((await camAdmin("cam-mine-1", "cam-host-badjson")).res.status).toBe(403);
    expect((await camAdmin("cam-mine-1", "cam-host-nocams")).res.status).toBe(403);
    // キオスクの鍵は担当を引きにも行かず 403
    expect((await camAdmin("cam-mine-1", "kiosk-token")).res.status).toBe(403);
  });
});

describe("cam-room proto=2 (複数 viewer)", () => {
  it("admin ごとに viewer_id が発行され、device へ peer_joined / peer_left に載る", async () => {
    const room = newRoom("cam-v2");
    const device = (await camDevice(room)).q!;
    const a1 = (await camAdmin(room)).q!;
    const a2 = (await camAdmin(room, "seat-token")).q!;
    await sleep(50);

    const joined = device.all.filter((m) => m.type === "peer_joined" && m.role === "admin");
    expect(joined).toHaveLength(2);
    const [v1, v2] = joined.map((m) => m.viewer_id as string);
    expect(v1).toBeTruthy();
    expect(v2).toBeTruthy();
    expect(v1).not.toBe(v2);
    // admin 側へは viewer_id を出さない (v1 のまま)
    await vi.waitFor(() => expect(a1.all).toContainEqual({ type: "peer_joined", role: "device" }));
    await vi.waitFor(() => expect(a2.all).toContainEqual({ type: "peer_joined", role: "device" }));

    a1.ws.close(1000, "bye");
    // close が DO の webSocketClose に届くまでの時間は CI の負荷で揺れる (50ms 固定で落ちた)。届くまで待つ
    await vi.waitFor(
      () => expect(device.all).toContainEqual({ type: "peer_left", role: "admin", viewer_id: v1 }),
      { timeout: 3000, interval: 50 },
    );
  });

  it("device → admin は viewer_id の相手だけに届き、viewer_id は外される。未知・無しは捨てる", async () => {
    const room = newRoom("cam-route");
    const device = (await camDevice(room)).q!;
    const a1 = (await camAdmin(room)).q!;
    const a2 = (await camAdmin(room)).q!;
    await sleep(50);
    const [v1, v2] = device.all.filter((m) => m.type === "peer_joined").map((m) => m.viewer_id as string);

    send(device, { type: "sdp_offer", viewer_id: v2, sdp: "offer-2" });
    send(device, { type: "ice_candidate", viewer_id: v1, candidate: { candidate: "c1" } });
    send(device, { type: "sdp_offer", viewer_id: "nobody", sdp: "lost" });
    send(device, { type: "sdp_offer", sdp: "lost-too" });
    await sleep(50);

    await vi.waitFor(() => expect(a2.all).toContainEqual({ type: "sdp_offer", sdp: "offer-2" }));
    await vi.waitFor(() => expect(a1.all).toContainEqual({ type: "ice_candidate", candidate: { candidate: "c1" } }));
    expect(a1.all.some((m) => m.type === "sdp_offer")).toBe(false);
    expect(a2.all.some((m) => m.type === "ice_candidate")).toBe(false);
    expect(JSON.stringify([...a1.all, ...a2.all])).not.toContain("lost");
  });

  it("admin → device は送り主の viewer_id が付く", async () => {
    const room = newRoom("cam-up");
    const device = (await camDevice(room)).q!;
    const a1 = (await camAdmin(room)).q!;
    const a2 = (await camAdmin(room)).q!;
    await sleep(50);
    const [v1, v2] = device.all.filter((m) => m.type === "peer_joined").map((m) => m.viewer_id as string);

    send(a2, { type: "sdp_answer", sdp: "ans-2" });
    send(a1, { type: "ice_candidate", candidate: { candidate: "c-up" } });
    await sleep(50);
    await vi.waitFor(() => expect(device.all).toContainEqual({ type: "sdp_answer", sdp: "ans-2", viewer_id: v2 }));
    await vi.waitFor(() => expect(device.all).toContainEqual({ type: "ice_candidate", candidate: { candidate: "c-up" }, viewer_id: v1 }));
  });

  it("device が後から入ると、既に居る admin ごとに peer_joined が届く (hibernation 後も同じ viewer_id)", async () => {
    const room = newRoom("cam-late");
    const a1 = (await camAdmin(room)).q!;

    const device = (await camDevice(room)).q!;
    await sleep(50);
    const joined = device.all.filter((m) => m.type === "peer_joined");
    expect(joined).toHaveLength(1);
    expect(joined[0].viewer_id).toBeTruthy();
    await vi.waitFor(() => expect(a1.all).toContainEqual({ type: "peer_joined", role: "device" }));

    // 先に居た admin の answer にも viewer_id が付く
    send(a1, { type: "sdp_answer", sdp: "late" });
    await sleep(50);
    await vi.waitFor(() => expect(device.all).toContainEqual({ type: "sdp_answer", sdp: "late", viewer_id: joined[0].viewer_id }));
  });

  it(`admin は ${MAX_VIEWERS} 本まで、超えると 409 "viewer limit"。抜ければ空く`, async () => {
    const room = newRoom("cam-limit");
    await camDevice(room);
    const admins: Queue[] = [];
    for (let i = 0; i < MAX_VIEWERS; i++) admins.push((await camAdmin(room)).q!);
    const over = await camAdmin(room);
    expect(over.res.status).toBe(409);
    expect(await over.res.text()).toBe("viewer limit");

    admins[0].ws.close(1000, "bye");
    await sleep(50);
    expect((await camAdmin(room)).res.status).toBe(101);
  });

  it("device が抜けると全 admin に peer_left (viewer_id 無し)", async () => {
    const room = newRoom("cam-dev-left");
    const device = (await camDevice(room)).q!;
    const a1 = (await camAdmin(room)).q!;
    await sleep(50);
    device.ws.close(1000, "bye");
    await sleep(50);
    await vi.waitFor(() => expect(a1.all).toContainEqual({ type: "peer_left", role: "device" }));
  });

  it("device は 2 本目を 409 で断る", async () => {
    const room = newRoom("cam-dev2");
    await camDevice(room);
    expect((await camDevice(room)).res.status).toBe(409);
  });
});

/** close の code (届かなければ 0) */
const closedCode = (q: Queue, ms = 1000) =>
  Promise.race([
    new Promise<number>((r) => q.ws.addEventListener("close", (e) => r((e as CloseEvent).code))),
    sleep(ms).then(() => 0),
  ]);
const rankedDevice = (room: string, rank: number, token = "cam-host-token") =>
  camDevice(room, `&proto=2&rank=${rank}&token=${token}`);

const camRoomStub = (room: string) =>
  env.CAMERA_SIGNALING_ROOM.get(env.CAMERA_SIGNALING_ROOM.idFromName(room)) as DurableObjectStub<CameraSignalingRoom>;

/** 部屋の device の attachment (tag device のもの。入れ替えで切った close 待ちの device は除く) */
async function deviceAttachments(room: string): Promise<Array<Record<string, unknown>>> {
  return runInDurableObject(camRoomStub(room), (_obj, state) =>
    state
      .getWebSockets("device")
      .map((ws) => ws.deserializeAttachment() as Record<string, unknown>)
      .filter((a) => !a.kicked),
  );
}

describe("cam-room 配信担当の順位 (?rank=)", () => {
  it("parseRank / decideDeviceEntry / isStaleDevice (純粋関数)", () => {
    expect(parseRank("1")).toBe(1);
    expect(parseRank("99")).toBe(99);
    for (const bad of ["0", "100", "-1", "1.5", "01", "", "a", " 1"]) expect(parseRank(bad)).toBeNull();

    expect(decideDeviceEntry(undefined, 1, false)).toBe("reject");
    expect(decideDeviceEntry(undefined, undefined, true)).toBe("reject");
    expect(decideDeviceEntry(1, 2, false)).toBe("preempt");
    expect(decideDeviceEntry(2, undefined, false)).toBe("preempt");
    expect(decideDeviceEntry(3, 1, true)).toBe("preempt");
    expect(decideDeviceEntry(1, 1, false)).toBe("standby");
    expect(decideDeviceEntry(2, 1, false)).toBe("standby");

    const now = 1_000_000;
    expect(isStaleDevice(now - DEVICE_STALE_MS - 1, undefined, now)).toBe(true);
    expect(isStaleDevice(now - DEVICE_STALE_MS, undefined, now)).toBe(false);
    expect(isStaleDevice(now - 10 * DEVICE_STALE_MS, now - 1000, now)).toBe(false);
    expect(isStaleDevice(undefined, undefined, now)).toBe(false);
  });

  it("rank が数でなければ 400", async () => {
    expect((await camDevice(newRoom("cam-rank-bad"), "&proto=2&rank=0")).res.status).toBe(400);
    expect((await camDevice(newRoom("cam-rank-bad"), "&proto=2&rank=x")).res.status).toBe(400);
  });

  it("rank と鍵の sub を attachment に持つ (client が付けた sub のヘッダは捨てる)", async () => {
    const room = newRoom("cam-rank-att");
    const res = await SELF.fetch(`${BASE}/cam-room/${room}?role=device&proto=2&rank=2&token=cam-host-token`, {
      headers: { Upgrade: "websocket", "X-Alc-Signaling-Device-Sub": "alarm:forged" },
    });
    expect(res.status).toBe(101);
    opened.push(res.webSocket!);
    res.webSocket!.accept();
    const [att] = await deviceAttachments(room);
    expect(att).toMatchObject({ proto: 2, rank: 2, sub: "alarm:fp-1" });
    expect(typeof att.joinedAt).toBe("number");

    // token 無し (移行期間) は sub を持たない。client のヘッダも信じない
    const room2 = newRoom("cam-rank-att-none");
    const res2 = await SELF.fetch(`${BASE}/cam-room/${room2}?role=device&proto=2&rank=1`, {
      headers: { Upgrade: "websocket", "X-Alc-Signaling-Device-Sub": "alarm:forged" },
    });
    opened.push(res2.webSocket!);
    res2.webSocket!.accept();
    const [att2] = await deviceAttachments(room2);
    expect(att2.sub).toBeUndefined();
    expect(att2.rank).toBe(1);
  });

  it("同位・下位は一度受け入れて 4011 で閉じ、配信中の device と見る人には何も起きない", async () => {
    const room = newRoom("cam-rank-standby");
    const primary = (await rankedDevice(room, 1)).q!;
    const viewer = (await camAdmin(room)).q!;
    await sleep(50);
    const viewerBefore = viewer.all.length;

    for (const rank of [2, 1]) {
      const sub = await rankedDevice(room, rank, "cam-host-token-2");
      expect(sub.res.status).toBe(101);
      expect(await closedCode(sub.q!)).toBe(CLOSE_STANDBY);
    }
    await sleep(50);
    expect(viewer.all.length).toBe(viewerBefore);
    expect(primary.all.filter((m) => m.type === "peer_joined")).toHaveLength(1);
    // 配信中の device はそのまま中継できる
    const viewerId = primary.all.find((m) => m.type === "peer_joined")!.viewer_id;
    send(primary, { type: "sdp_offer", viewer_id: viewerId, sdp: "still-primary" });
    await sleep(50);
    await vi.waitFor(() => expect(viewer.all).toContainEqual({ type: "sdp_offer", sdp: "still-primary" }));
    expect(await deviceAttachments(room)).toHaveLength(1);
  });

  it("見る人が居る最中に上位が来ると、下位を 4010 で切り、見る人に peer_left → peer_joined、新しい device から offer が届く", async () => {
    const room = newRoom("cam-rank-preempt");
    const backup = (await rankedDevice(room, 2, "cam-host-token-2")).q!;
    const backupClosed = closedCode(backup);
    const viewer = (await camAdmin(room)).q!;
    await sleep(50);
    expect(viewer.all).toEqual([{ type: "peer_joined", role: "device" }]);

    const primary = (await rankedDevice(room, 1)).q!;
    expect(await backupClosed).toBe(CLOSE_PREEMPTED);
    await sleep(50);
    // 見る人へ: 入れ替えの peer_left → 新しい device の peer_joined (切られた device の close で二重に出ない)
    expect(viewer.all).toEqual([
      { type: "peer_joined", role: "device" },
      { type: "peer_left", role: "device" },
      { type: "peer_joined", role: "device" },
    ]);
    const joined = primary.all.filter((m) => m.type === "peer_joined" && m.role === "admin");
    expect(joined).toHaveLength(1);
    send(primary, { type: "sdp_offer", viewer_id: joined[0].viewer_id, sdp: "from-primary" });
    send(viewer, { type: "sdp_answer", sdp: "answer-primary" });
    await sleep(50);
    await vi.waitFor(() => expect(viewer.all).toContainEqual({ type: "sdp_offer", sdp: "from-primary" }));
    await vi.waitFor(() => expect(primary.all).toContainEqual({ type: "sdp_answer", sdp: "answer-primary", viewer_id: joined[0].viewer_id }));
    // 切られた device の answer は届かない (送れても捨てる)
    expect(backup.all.some((m) => m.type === "sdp_answer")).toBe(false);
    expect((await deviceAttachments(room)).map((a) => a.rank)).toEqual([1]);

    // 下位は待機に回り、入り直しても 4011
    const again = (await rankedDevice(room, 2, "cam-host-token-2")).q!;
    expect(await closedCode(again)).toBe(CLOSE_STANDBY);
  });

  it("上位が抜けると、待機していた下位が入れる (入り直しで引き継ぐ)", async () => {
    const room = newRoom("cam-rank-takeover");
    const primary = (await rankedDevice(room, 1)).q!;
    const viewer = (await camAdmin(room)).q!;
    const waiting = (await rankedDevice(room, 2, "cam-host-token-2")).q!;
    expect(await closedCode(waiting)).toBe(CLOSE_STANDBY);

    primary.ws.close(1000, "down");
    await sleep(50);
    const backup = (await rankedDevice(room, 2, "cam-host-token-2")).q!;
    await sleep(50);
    expect(await closedCode(backup, 200)).toBe(0);
    expect(viewer.all).toEqual([
      { type: "peer_joined", role: "device" },
      { type: "peer_left", role: "device" },
      { type: "peer_joined", role: "device" },
    ]);
    expect(backup.all.filter((m) => m.type === "peer_joined" && m.role === "admin")).toHaveLength(1);
  });

  it("rank の無い古い拡張: 居る device がいれば 409 (今まで通り)、rank 付きの device には入れ替えられる", async () => {
    const room = newRoom("cam-rank-legacy");
    const legacy = (await camDevice(room)).q!;
    const legacyClosed = closedCode(legacy);
    expect((await camDevice(room)).res.status).toBe(409);
    await rankedDevice(room, 3);
    expect(await legacyClosed).toBe(CLOSE_PREEMPTED);
    // rank 付きが居る部屋に古い拡張は 409
    expect((await camDevice(room)).res.status).toBe(409);
  });

  it("応答の無い (keepalive が途絶えた) device は、下位の device にも入れ替えられる", async () => {
    const room = newRoom("cam-rank-stale");
    const primary = (await rankedDevice(room, 1)).q!;
    const primaryClosed = closedCode(primary);
    // 入った時刻を昔にする (ping の自動応答も無い = 電源断などで TCP だけ残った device)
    await runInDurableObject(camRoomStub(room), (_obj, state) => {
      for (const ws of state.getWebSockets("device")) {
        const att = ws.deserializeAttachment() as Record<string, unknown>;
        ws.serializeAttachment({ ...att, joinedAt: Date.now() - DEVICE_STALE_MS - 1000 });
      }
    });
    const backup = (await rankedDevice(room, 2, "cam-host-token-2")).q!;
    expect(await primaryClosed).toBe(CLOSE_PREEMPTED);
    expect(await closedCode(backup, 200)).toBe(0);
    expect((await deviceAttachments(room)).map((a) => a.rank)).toEqual([2]);
  });
});

describe("cam-room device 不在の部屋", () => {
  it(`admin は ${MAX_VIEWERS} 本まで入れ、超えると 409 "viewer limit"`, async () => {
    const room = newRoom("cam-absent");
    for (let i = 0; i < MAX_VIEWERS; i++) expect((await camAdmin(room)).res.status).toBe(101);
    const over = await camAdmin(room);
    expect(over.res.status).toBe(409);
    expect(await over.res.text()).toBe("viewer limit");
  });

  it("3 人居る部屋に v1 device が入ると、最初の 1 本だけ残り 2 本が 4009 で切られる", async () => {
    const room = newRoom("cam-absent-v1");
    const admins: Array<{ q: Queue; closed: Promise<number> }> = [];
    for (let i = 0; i < 3; i++) {
      const q = (await camAdmin(room)).q!;
      admins.push({ q, closed: new Promise((r) => q.ws.addEventListener("close", (e) => r((e as CloseEvent).code))) });
    }
    const device = (await camDevice(room, "")).q!;
    await sleep(100);

    expect(await Promise.race([admins[1].closed, sleep(1000).then(() => 0)])).toBe(4009);
    expect(await Promise.race([admins[2].closed, sleep(1000).then(() => 0)])).toBe(4009);
    expect(device.all.filter((m) => m.type === "peer_joined")).toEqual([{ type: "peer_joined", role: "admin" }]);
    await vi.waitFor(() => expect(admins[0].q.all).toContainEqual({ type: "peer_joined", role: "device" }));
    // 切られた分の peer_left は device に出ない
    expect(device.all.some((m) => m.type === "peer_left")).toBe(false);

    // 残った 1 本とは従来どおり中継できる
    send(device, { type: "sdp_offer", sdp: "o" });
    await sleep(50);
    await vi.waitFor(() => expect(admins[0].q.all).toContainEqual({ type: "sdp_offer", sdp: "o" }));
    expect(admins[1].q.all.some((m) => m.type === "sdp_offer")).toBe(false);
    // v1 device の部屋は 1 本制限に戻る
    expect((await camAdmin(room)).res.status).toBe(409);
  });

  it("3 人居る部屋に v2 device が入ると、3 人とも peer_joined が届く", async () => {
    const room = newRoom("cam-absent-v2");
    const admins: Queue[] = [];
    for (let i = 0; i < 3; i++) admins.push((await camAdmin(room)).q!);
    const device = (await camDevice(room)).q!;
    await sleep(100);

    const ids = device.all.filter((m) => m.type === "peer_joined").map((m) => m.viewer_id as string);
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
    for (const a of admins) expect(a.all).toContainEqual({ type: "peer_joined", role: "device" });
  });
});

describe("cam-room proto 無し (v1 の 1:1)", () => {
  it("admin 2 本目は 409、メッセージに viewer_id は付かない", async () => {
    const room = newRoom("cam-v1");
    const device = (await camDevice(room, "")).q!;
    const admin = (await camAdmin(room)).q!;
    await sleep(50);
    expect((await camAdmin(room)).res.status).toBe(409);
    await vi.waitFor(() => expect(device.all).toContainEqual({ type: "peer_joined", role: "admin" }));

    send(device, { type: "sdp_offer", sdp: "o" });
    send(admin, { type: "sdp_answer", sdp: "a" });
    send(admin, { type: "ice_candidate", candidate: { candidate: "x" } });
    send(device, { type: "ice_candidate", candidate: { candidate: "y" } });
    await sleep(50);
    await vi.waitFor(() => expect(admin.all).toContainEqual({ type: "sdp_offer", sdp: "o" }));
    await vi.waitFor(() => expect(admin.all).toContainEqual({ type: "ice_candidate", candidate: { candidate: "y" } }));
    await vi.waitFor(() => expect(device.all).toContainEqual({ type: "sdp_answer", sdp: "a" }));
    await vi.waitFor(() => expect(device.all).toContainEqual({ type: "ice_candidate", candidate: { candidate: "x" } }));

    admin.ws.close(1000, "bye");
    await sleep(50);
    await vi.waitFor(() => expect(device.all).toContainEqual({ type: "peer_left", role: "admin" }));
  });
});

describe("遠隔点呼 /room の device_id", () => {
  // 鍵は必須。書いていなければログインした人の鍵 (sub を端末の ID として渡さない) で繋ぐ
  const room = (id: string, role: string, extra = "") =>
    connect(`/room/${id}?role=${role}${extra.includes("token=") ? "" : "&token=prod-token"}${extra}`);

  it("device が先: 後から入った admin の peer_joined に device_id が載る", async () => {
    const id = newRoom("tenko-dev-first");
    await room(id, "device", "&device_id=kiosk-1");
    const admin = (await room(id, "admin")).q!;
    await sleep(50);
    await vi.waitFor(() => expect(admin.all).toContainEqual({ type: "peer_joined", role: "device", device_id: "kiosk-1" }));
  });

  it("admin が先: device が入ったとき admin への peer_joined に載る", async () => {
    const id = newRoom("tenko-admin-first");
    const admin = (await room(id, "admin")).q!;
    await room(id, "device", "&device_id=kiosk-2");
    await sleep(50);
    await vi.waitFor(() => expect(admin.all).toContainEqual({ type: "peer_joined", role: "device", device_id: "kiosk-2" }));
  });

  it("device の鍵の sub が自己申告の device_id より優先される", async () => {
    const id = newRoom("tenko-sub");
    const admin = (await room(id, "admin")).q!;
    await room(id, "device", "&token=kiosk-alarm-token&device_id=self-claimed");
    await sleep(50);
    await vi.waitFor(() => expect(admin.all).toContainEqual({ type: "peer_joined", role: "device", device_id: "alarm:fp-2" }));
    const late = newRoom("tenko-sub-late");
    await room(late, "device", "&token=kiosk-alarm-token");
    const admin2 = (await room(late, "admin")).q!;
    await sleep(50);
    await vi.waitFor(() => expect(admin2.all).toContainEqual({ type: "peer_joined", role: "device", device_id: "alarm:fp-2" }));
  });

  it("client が付けた sub のヘッダは捨てる / admin の鍵の sub は device_id にしない", async () => {
    const id = newRoom("tenko-forged");
    const res = await SELF.fetch(`${BASE}/room/${id}?role=device&device_id=kiosk-9&token=prod-token`, {
      headers: { Upgrade: "websocket", "X-Alc-Signaling-Device-Sub": "alarm:forged" },
    });
    opened.push(res.webSocket!);
    res.webSocket!.accept();
    const admin = (await room(id, "admin", "&token=prod-token")).q!;
    await sleep(50);
    await vi.waitFor(() => expect(admin.all).toContainEqual({ type: "peer_joined", role: "device", device_id: "kiosk-9" }));
    expect(admin.all.some((m) => m.device_id === "prod-1")).toBe(false);
  });

  it("鍵が不正なら 401 (自己申告に倒さない)", async () => {
    expect((await room(newRoom("tenko-bad"), "device", "&token=nope&device_id=k")).res.status).toBe(401);
  });

  it("device_id が無ければ従来どおり載らない / admin の device_id は無視", async () => {
    const id = newRoom("tenko-none");
    const device = (await room(id, "device")).q!;
    const admin = (await room(id, "admin", "&device_id=ignored")).q!;
    await sleep(50);
    await vi.waitFor(() => expect(admin.all).toContainEqual({ type: "peer_joined", role: "device" }));
    await vi.waitFor(() => expect(device.all).toContainEqual({ type: "peer_joined", role: "admin" }));
  });
});

describe("cam-room のログ (#830)", () => {
  /** console.log のうち `[cam-room] <event> room=<末尾 6 桁>` で始まる行 */
  const spyLogs = () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    return {
      lines: (room: string, event: string) =>
        spy.mock.calls
          .map((c) => String(c[0]))
          .filter((l) => l.startsWith(`[cam-room] ${event} room=${tail6(room)} `)),
      all: () => spy.mock.calls.map((c) => String(c[0])),
      restore: () => spy.mockRestore(),
    };
  };

  it("formatCamLog: 無い項目は出さず、sub は末尾 6 桁、reason は 60 文字まで", () => {
    expect(formatCamLog("join", { room: "abc123", role: "admin", admins: 1, devices: 0 })).toBe(
      "[cam-room] join room=abc123 role=admin admins=1 devices=0",
    );
    expect(
      formatCamLog("preempt", {
        room: "abc123",
        role: "device",
        rank: 1,
        prevRank: 2,
        proto: 2,
        code: CLOSE_PREEMPTED,
        admins: 1,
        devices: 1,
        sub: "alarm:0123456789abcdef",
        reason: "x".repeat(80),
      }),
    ).toBe(
      `[cam-room] preempt room=abc123 role=device rank=1 prev_rank=2 proto=2 code=4010 admins=1 devices=1 sub=abcdef reason=${"x".repeat(60)}`,
    );
  });

  it("入室・入れ替え・待機・退室をそれぞれ 1 行出す (token は出さない)", async () => {
    const log = spyLogs();
    try {
      const room = newRoom("cam-log-rank");
      const backup = (await rankedDevice(room, 2, "cam-host-token-2")).q!;
      const backupClosed = closedCode(backup);
      expect(log.lines(room, "join")).toEqual([
        expect.stringMatching(/ role=device rank=2 proto=2 admins=0 devices=1( sub=\S{1,6})?$/),
      ]);

      const primary = (await rankedDevice(room, 1)).q!;
      expect(await backupClosed).toBe(CLOSE_PREEMPTED);
      expect(log.lines(room, "preempt")).toEqual([
        expect.stringMatching(/ role=device rank=1 prev_rank=2 code=4010 admins=0 devices=0( sub=\S{1,6})? reason=higher_rank$/),
      ]);

      const standby = (await rankedDevice(room, 2, "cam-host-token-2")).q!;
      expect(await closedCode(standby)).toBe(CLOSE_STANDBY);
      expect(log.lines(room, "standby")).toEqual([
        expect.stringMatching(/ role=device rank=2 prev_rank=1 code=4011 admins=0 devices=1 reason=higher_or_same_rank_streaming$/),
      ]);

      // ブラウザと同じく、外された側は受けた close を返す
      backup.ws.close(CLOSE_PREEMPTED, "preempted by higher rank");
      primary.ws.close(1000, "bye");
      await sleep(100);
      // 入れ替えで外した device の close は kicked と分かる
      expect(log.lines(room, "close").filter((l) => l.includes(" rank=2 proto=2 code=4010 "))).toEqual([
        expect.stringMatching(/ reason=kicked clean=(true|false) preempted by higher rank$/),
      ]);
      expect(log.lines(room, "close").filter((l) => l.includes(" rank=1 "))).toEqual([
        expect.stringMatching(/ role=device rank=1 proto=2 code=1000 .* reason=clean=(true|false) bye$/),
      ]);
      expect(log.all().some((l) => l.includes("token"))).toBe(false);
    } finally {
      log.restore();
    }
  });

  it("admin の上限超え (409 viewer limit) と、rank の無い device の 409 を 1 行ずつ出す", async () => {
    const log = spyLogs();
    try {
      const room = newRoom("cam-log-409");
      await camDevice(room);
      for (let i = 0; i < MAX_VIEWERS; i++) await camAdmin(room);
      expect((await camAdmin(room)).res.status).toBe(409);
      expect(log.lines(room, "reject")).toEqual([
        `[cam-room] reject room=${tail6(room)} role=admin code=409 admins=${MAX_VIEWERS} devices=1 reason=viewer_limit`,
      ]);
      expect((await camDevice(room)).res.status).toBe(409);
      expect(log.lines(room, "reject")[1]).toBe(
        `[cam-room] reject room=${tail6(room)} role=device code=409 admins=${MAX_VIEWERS} devices=1 reason=device_no_rank`,
      );
      expect(log.lines(room, "join").filter((l) => l.includes(" role=admin "))).toHaveLength(MAX_VIEWERS);
    } finally {
      log.restore();
    }
  });

  it("v1 device が入って admin を 4009 で外すと 1 本ごとに 1 行", async () => {
    const log = spyLogs();
    try {
      const room = newRoom("cam-log-v1");
      const admins: Queue[] = [];
      for (let i = 0; i < 3; i++) admins.push((await camAdmin(room)).q!);
      await camDevice(room, "");
      // 外された admin がまだ送ってくるメッセージは捨て、ログは 1 本につき 1 回だけ
      for (let i = 0; i < 3; i++) send(admins[1], { type: "sdp_answer", sdp: "late" });
      await sleep(50);
      expect(log.lines(room, "drop_kicked")).toEqual([
        `[cam-room] drop_kicked room=${tail6(room)} role=admin admins=1 devices=1 reason=sdp_answer`,
      ]);
      expect(log.lines(room, "kick_viewer")).toEqual([
        `[cam-room] kick_viewer room=${tail6(room)} role=admin proto=1 code=4009 admins=2 devices=1 reason=v1_device_single_viewer`,
        `[cam-room] kick_viewer room=${tail6(room)} role=admin proto=1 code=4009 admins=1 devices=1 reason=v1_device_single_viewer`,
      ]);
      expect(log.lines(room, "join").at(-1)).toBe(
        `[cam-room] join room=${tail6(room)} role=device proto=1 admins=1 devices=1`,
      );
    } finally {
      log.restore();
    }
  });
});
