/**
 * auth-worker のテストダブル (auxiliary worker)。
 *
 * `POST /auth/introspect` … 固定 token 表で introspect 応答を返す。
 * 実物と同じく `Authorization: <shared secret>` (生の値) を要求する。
 * 表に無い token は `{ active: false }` (期限切れ / 署名不正と同じ応答)。
 * token "boom" は 500 (introspect そのものの失敗の再現用)。
 *
 * `GET /device-data-proxy/api/cam-clips/cameras/mine` … 拠点 PC の鍵 (Bearer) の担当カメラ。
 * 見る側に拠点 PC の鍵で来たときの「担当カメラの部屋か」の判定用 (表は MINE)。
 *
 * `GET /alc-proxy/api/cam-clips/cameras` (管理者ログインの JWT) と `GET /device-data-proxy/api/cam-clips/cameras`
 * (運行管理者席の鍵) … 鍵のテナントのカメラの一覧。見る側の「その鍵のテナントのカメラの部屋か」の判定用。
 * 実物と同じく `/alc-proxy` は `X-Alc-Proxy-Secret` (= shared secret) と `X-Alc-Proxy-Origin` を要求し、device の鍵を受けない。
 * 一覧の中身はテストが `POST /__test/cameras` (`{ tenant_id, id }`) で足す (テナントごと)。`cam-any` は最初から tenant-1 に在る。
 * 一覧を引いた要求は `GET /__test/camera-list-calls` で読める (どの口へ・どのヘッダで来たか)。
 */

const SHARED_SECRET = "test-shared-secret";

const TOKENS = {
  // dev端末の鍵 (dev_device claim あり)
  "dev-token": { active: true, tenant_id: "tenant-1", role: "admin", sub: "dev-1", dev_device: true },
  // 本番の鍵 (claim が無い = 応答に dev_device が載らない)
  "prod-token": { active: true, tenant_id: "tenant-1", role: "admin", sub: "prod-1" },
  // 運行管理者席の鍵 (device JWT) / 他の device 鍵 / 閲覧のみ (cam-room の role 判定用)
  "seat-token": { active: true, tenant_id: "tenant-1", role: "device-tenko-manager", sub: "seat-1" },
  "kiosk-token": { active: true, tenant_id: "tenant-1", role: "device-kiosk", sub: "kiosk-1" },
  // 開発用の端末の鍵 (device JWT に dev_device。システム管理者に見せる画面共有を dev の印付きで出す)
  "dev-kiosk-token": { active: true, tenant_id: "tenant-1", role: "device-kiosk", sub: "dev-kiosk-1", dev_device: true },
  // 拠点 PC の拡張の鍵 (CoreS3 署名の cam-host。sub は alarm:<fingerprint>)
  "cam-host-token": { active: true, tenant_id: "tenant-1", role: "device-cam-host", sub: "alarm:fp-1" },
  // 同じカメラの配信担当の 2 台目 (順位の入れ替えのテスト)
  "cam-host-token-2": { active: true, tenant_id: "tenant-1", role: "device-cam-host", sub: "alarm:fp-3" },
  // 担当カメラの取得が JSON で返らない / cameras の欄が無い拠点 PC の鍵
  "cam-host-badjson": { active: true, tenant_id: "tenant-1", role: "device-cam-host", sub: "alarm:fp-4" },
  "cam-host-nocams": { active: true, tenant_id: "tenant-1", role: "device-cam-host", sub: "alarm:fp-5" },
  // kiosk の鍵 (遠隔点呼 /room の device_id 用。sub は CoreS3 の鍵と同じ形)
  "kiosk-alarm-token": { active: true, tenant_id: "tenant-1", role: "device-kiosk", sub: "alarm:fp-2" },
  "viewer-token": { active: true, tenant_id: "tenant-1", role: "viewer", sub: "view-1" },
  // 別のテナントの管理者 / 運行管理者席の鍵 (テナントの違うカメラの部屋に入れないことの確認用)
  "other-tenant-token": { active: true, tenant_id: "tenant-2", role: "admin", sub: "other-1" },
  "other-seat-token": { active: true, tenant_id: "tenant-2", role: "device-tenko-manager", sub: "other-seat-1" },
  // introspect は通るが、カメラの一覧が 500 になる管理者 (一覧が引けないときは入れない)
  "list-boom-token": { active: true, tenant_id: "tenant-1", role: "admin", sub: "boom-1" },
  // dev_device が true 以外の値 (文字列) — dev として扱ってはいけない
  "truthy-token": { active: true, tenant_id: "tenant-1", role: "admin", sub: "t-1", dev_device: "true" },
};

/** 拠点 PC の鍵ごとの `/cameras/mine` の応答 (表に無い鍵は 403 = 端末用 proxy が通さない) */
const MINE = {
  "cam-host-token": () => Response.json({ cameras: [{ id: "cam-mine-1", name: "担当", rank: 1, rtsp: null }] }),
  "cam-host-badjson": () => new Response("not json", { status: 200 }),
  "cam-host-nocams": () => Response.json({}),
};

/** テナントごとのカメラの id (見る側の一覧)。テストが `/__test/cameras` で足す */
const CAMERAS = new Map([["tenant-1", new Set(["cam-any"])]]);
/** 一覧を引いた要求の記録 */
const LIST_CALLS = [];

function cameraList(request, url) {
  const token = (request.headers.get("Authorization") ?? "").replace(/^Bearer /, "");
  const claims = TOKENS[token];
  const browser = url.pathname.startsWith("/alc-proxy/");
  LIST_CALLS.push({
    path: url.pathname,
    token,
    proxySecret: request.headers.get("X-Alc-Proxy-Secret"),
    proxyOrigin: request.headers.get("X-Alc-Proxy-Origin"),
  });
  if (browser && request.headers.get("X-Alc-Proxy-Secret") !== SHARED_SECRET) return new Response("unauthorized", { status: 401 });
  if (browser && !request.headers.get("X-Alc-Proxy-Origin")) return new Response("unauthorized", { status: 401 });
  if (!claims) return new Response("unauthorized", { status: 401 });
  if (token === "list-boom-token") return new Response("boom", { status: 500 });
  if (browser === claims.role.startsWith("device-")) return new Response("unauthorized", { status: 401 });
  const ids = [...(CAMERAS.get(claims.tenant_id) ?? [])];
  return Response.json({ cameras: ids.map((id) => ({ id, name: id, device_ids: [] })) });
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === "POST" && url.pathname === "/auth/introspect") {
      if (request.headers.get("Authorization") !== SHARED_SECRET) {
        return new Response("unauthorized", { status: 401 });
      }
      const { token } = await request.json();
      if (token === "boom") return new Response("boom", { status: 500 });
      return Response.json(TOKENS[token] ?? { active: false });
    }
    if (request.method === "GET" && url.pathname === "/device-data-proxy/api/cam-clips/cameras/mine") {
      const token = (request.headers.get("Authorization") ?? "").replace(/^Bearer /, "");
      const reply = MINE[token];
      return reply ? reply() : new Response("forbidden", { status: 403 });
    }
    if (
      request.method === "GET" &&
      (url.pathname === "/alc-proxy/api/cam-clips/cameras" || url.pathname === "/device-data-proxy/api/cam-clips/cameras")
    ) {
      return cameraList(request, url);
    }
    if (request.method === "POST" && url.pathname === "/__test/cameras") {
      const { tenant_id, id } = await request.json();
      if (!CAMERAS.has(tenant_id)) CAMERAS.set(tenant_id, new Set());
      CAMERAS.get(tenant_id).add(id);
      return new Response(null, { status: 204 });
    }
    if (request.method === "GET" && url.pathname === "/__test/camera-list-calls") {
      return Response.json(LIST_CALLS);
    }
    return new Response("not found", { status: 404 });
  },
};
