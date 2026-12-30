/**
 * auth-worker のテストダブル (auxiliary worker)。
 *
 * - `POST /auth/introspect` … 固定 token 表で introspect 応答を返す。
 *   実物と同じく `Authorization: <shared secret>` (生の値) を要求する。
 * - `POST /alc-internal-proxy/api/hub/measurements` … ingest 転送のモック。
 *   `X-Alc-Proxy-Secret` を検証し、受けた body / X-Tenant-ID / X-Device-Dev を記録する。
 *   item の kind に "boom" が含まれると 500 を返す (上流失敗の再現用)。
 * - `GET /internal/hub-devices` … battery cron 用 hub device 一覧のモック。
 *   `Authorization: <shared secret>` を要求。`POST /__spy/hub-devices` で
 *   テストから内容を差し替えられる (既定は空配列)。
 * - `GET /__spy/ingest` / `POST /__spy/reset` … テストからの観測用。
 * - RPC `InternalEntrypoint.notifyDeviceUpload` … 「ログ送信」「画面送信」の知らせ。受けた notice を
 *   記録し `GET /__spy/notify` で返す。失敗の再現は notice.size で選ぶ (13 → throw、
 *   17 → delivered:false do_failed、19 → delivered:false no_subscriber)。
 */
import { WorkerEntrypoint } from "cloudflare:workers";

const SHARED_SECRET = "test-shared-secret";

const TOKENS = {
  "hub-token-1": {
    active: true,
    tenant_id: "tenant-1",
    role: "device-hub",
    sub: "device-1",
    email: "",
    exp: 9999999999,
  },
  "hub-token-2": {
    active: true,
    tenant_id: "tenant-1",
    role: "device-hub",
    sub: "device-2",
    email: "",
    exp: 9999999999,
  },
  "hub-token-tenant-cmd": {
    active: true,
    tenant_id: "tenant-cmd",
    role: "device-hub",
    sub: "device-cmd",
    email: "",
    exp: 9999999999,
  },
  // battery-snapshot.test.ts 専用。DO は前のファイルから生き残り、次のファイルの最初の接続を落とすので、
  // recorder.test.ts と同じテナントを使わない
  "hub-token-tenant-battery": {
    active: true,
    tenant_id: "tenant-battery",
    role: "device-hub",
    sub: "device-battery",
    email: "",
    exp: 9999999999,
  },
  "hub-token-tenant-sse": {
    active: true,
    tenant_id: "tenant-sse",
    role: "device-hub",
    sub: "device-sse",
    email: "",
    exp: 9999999999,
  },
  // 切断の後始末 (webSocketClose) 専用。**他の test とテナントを分ける** —
  // isolatedStorage: false なので DO の state が test 間で残り、SSE の
  // 「接続中デバイス一覧」が他の test の socket に汚染される
  "hub-token-tenant-close": {
    active: true,
    tenant_id: "tenant-close",
    role: "device-hub",
    sub: "device-close",
    email: "",
    exp: 9999999999,
  },
  "kiosk-token": {
    active: true,
    tenant_id: "tenant-1",
    role: "device-kiosk",
    sub: "device-kiosk-1",
    email: "",
    exp: 9999999999,
  },
  // シリアル OTA の合図 (POST /serial-ota、Refs ippoan/alc-app-s3#279) 専用。
  // **専用テナント** — isolatedStorage: false なので他 test の kiosk 購読が
  // KIOSK_TAG に混ざると「キオスクにだけ届く」を判定できない。
  "kiosk-token-ota": {
    active: true,
    tenant_id: "tenant-ota",
    role: "device-kiosk",
    sub: "device-kiosk-ota",
    email: "",
    exp: 9999999999,
  },
  "admin-token-ota": {
    active: true,
    tenant_id: "tenant-ota",
    role: "admin",
    sub: "",
    email: "",
    exp: 9999999999,
  },
  "hub-token-ota": {
    active: true,
    tenant_id: "tenant-ota",
    role: "device-hub",
    sub: "device-hub-ota",
    email: "",
    exp: 9999999999,
  },
  // 上と別テナント — hibernatable WS の close は非同期なので、同じテナントを
  // 跨いで socket 数を厳密に数える test を連続させると前 test の close が
  // 間に合わず数が汚染される (isolatedStorage: false の既知の罠)。
  "kiosk-token-ota-2": {
    active: true,
    tenant_id: "tenant-ota-2",
    role: "device-kiosk",
    sub: "device-kiosk-ota-2",
    email: "",
    exp: 9999999999,
  },
  "admin-token-ota-2": {
    active: true,
    tenant_id: "tenant-ota-2",
    role: "admin",
    sub: "",
    email: "",
    exp: 9999999999,
  },
  "hub-token-ota-2": {
    active: true,
    tenant_id: "tenant-ota-2",
    role: "device-hub",
    sub: "device-hub-ota-2",
    email: "",
    exp: 9999999999,
  },
  "admin-token-ota-3": {
    active: true,
    tenant_id: "tenant-ota-3",
    role: "admin",
    sub: "",
    email: "",
    exp: 9999999999,
  },
  // 指静脈の対応表 (Refs ippoan/alc-app#436) 専用。上と同じ理由で別テナント。
  "kiosk-token-vein": {
    active: true,
    tenant_id: "tenant-vein",
    role: "device-kiosk",
    sub: "device-kiosk-vein",
    email: "",
    exp: 9999999999,
  },
  "admin-token-vein": {
    active: true,
    tenant_id: "tenant-vein",
    role: "admin",
    sub: "",
    email: "",
    exp: 9999999999,
  },
  // 運行管理者席の鍵 (対応表の合図が席にも届く — Refs ippoan/alc-app#862)
  "manager-seat-token-vein": {
    active: true,
    tenant_id: "tenant-vein",
    role: "device-tenko-manager",
    sub: "alarm:seat-vein",
    email: "",
    exp: 9999999999,
  },
  // 端末の指定つきの合図 (Refs ippoan/alc-app#403) 専用。上と同じ理由で別テナント。
  "kiosk-token-ota-4": {
    active: true,
    tenant_id: "tenant-ota-4",
    role: "device-kiosk",
    sub: "device-kiosk-ota-4",
    email: "",
    exp: 9999999999,
  },
  // dev端末 (Refs ippoan/alc-app#387) 専用。**専用テナント** — 合図が dev / 本番の
  // どちらの購読者に届くかを数えるので、他 test の購読を混ぜない。
  "hub-token-dev": {
    active: true,
    tenant_id: "tenant-dev",
    role: "device-hub",
    sub: "device-dev",
    email: "",
    exp: 9999999999,
    dev_device: true,
  },
  // 同じテナントの本番の端末 (`dev_device: false` を明示して返す形)
  "hub-token-dev-prod": {
    active: true,
    tenant_id: "tenant-dev",
    role: "device-hub",
    sub: "device-dev-prod",
    email: "",
    exp: 9999999999,
    dev_device: false,
  },
  // `=== true` 以外は本番扱い、の確認用 (文字列の "true")
  "hub-token-dev-string": {
    active: true,
    tenant_id: "tenant-dev",
    role: "device-hub",
    sub: "device-dev-string",
    email: "",
    exp: 9999999999,
    dev_device: "true",
  },
  // 端末を指定した合図が運行管理者席にも届くか (Refs ippoan/alc-app-s3#352) 専用。
  // 席とキオスクの購読の数を数えるので、他 test の購読を混ぜない別テナント。
  "kiosk-token-ota-5": {
    active: true,
    tenant_id: "tenant-ota-5",
    role: "device-kiosk",
    sub: "device-kiosk-ota-5",
    email: "",
    exp: 9999999999,
  },
  "manager-seat-token-ota-5": {
    active: true,
    tenant_id: "tenant-ota-5",
    role: "device-tenko-manager",
    sub: "alarm:seat-ota-5",
    email: "",
    exp: 9999999999,
  },
  // 運行管理者席の鍵 (POST /device-log で席の Vein Base の行を上げる)
  "manager-seat-token": {
    active: true,
    tenant_id: "tenant-1",
    role: "device-tenko-manager",
    sub: "alarm:seat-1",
    email: "",
    exp: 9999999999,
  },
  // 運行管理者席の鍵 (dev / 本番)。打刻の合図が同じ dev の席にだけ届くことを見る
  "manager-seat-token-dev": {
    active: true,
    tenant_id: "tenant-dev",
    role: "device-tenko-manager",
    sub: "alarm:seat-dev",
    email: "",
    exp: 9999999999,
    dev_device: true,
  },
  "manager-seat-token-dev-prod": {
    active: true,
    tenant_id: "tenant-dev",
    role: "device-tenko-manager",
    sub: "alarm:seat-dev-prod",
    email: "",
    exp: 9999999999,
    dev_device: false,
  },
  "kiosk-token-dev": {
    active: true,
    tenant_id: "tenant-dev",
    role: "device-kiosk",
    sub: "device-kiosk-dev",
    email: "",
    exp: 9999999999,
    dev_device: true,
  },
  // 同じテナントの本番の購読者 (欄なし = 旧 auth-worker の応答と同じ形)
  "admin-token-dev-prod": {
    active: true,
    tenant_id: "tenant-dev",
    role: "admin",
    sub: "",
    email: "",
    exp: 9999999999,
  },
  // 機体の鍵の証明 (用途 hub-record、Refs ippoan/alc-cam#2)。WS の X-Machine-Token に添える。
  // 接続の主 (hub-token-1) と同じ tenant-1・本番
  "hub-record-token-1": {
    active: true,
    tenant_id: "tenant-1",
    role: "device-hub-record",
    sub: "alarm:0123456789abcdef",
    email: "",
    exp: 9999999999,
  },
  // 別テナントの鍵の証明 (tenant-1 の接続に添えると 401)
  "hub-record-token-other-tenant": {
    active: true,
    tenant_id: "tenant-cmd",
    role: "device-hub-record",
    sub: "alarm:fedcba9876543210",
    email: "",
    exp: 9999999999,
  },
  // dev の鍵の証明 (本番の接続に添えると 401、dev の接続 hub-token-dev には通る)
  "hub-record-token-dev": {
    active: true,
    tenant_id: "tenant-dev",
    role: "device-hub-record",
    sub: "alarm:00000000000000aa",
    email: "",
    exp: 9999999999,
    dev_device: true,
  },
  // sub が alarm: で始まらない (role は合っていても 401)
  "hub-record-token-bad-sub": {
    active: true,
    tenant_id: "tenant-1",
    role: "device-hub-record",
    sub: "device-9",
    email: "",
    exp: 9999999999,
  },
  // 不具合の報告 (POST /bug-report) 専用。ログインの鍵 (LINE WORKS / Google) の idp を返す
  "lineworks-user-token": {
    active: true,
    tenant_id: "tenant-bug",
    role: "viewer",
    sub: "user-lw-1",
    email: "",
    exp: 9999999999,
    idp: "lineworks",
  },
  "google-user-token": {
    active: true,
    tenant_id: "tenant-bug",
    role: "admin",
    sub: "user-g-1",
    email: "",
    exp: 9999999999,
    idp: "google",
  },
  // 期限切れ / 署名不正 / ACL 不許可テナントは実物では区別なく active:false になる。
  "expired-token": { active: false },
};

let ingestCalls = [];
let hubDevices = [];
let notifyCalls = [];

export class InternalEntrypoint extends WorkerEntrypoint {
  async notifyDeviceUpload(notice) {
    notifyCalls.push(notice);
    if (notice.size === 13) throw new Error("rpc boom");
    if (notice.size === 17) return { delivered: false, reason: "do_failed" };
    if (notice.size === 19) return { delivered: false, reason: "no_subscriber" };
    return { delivered: true, seq: notifyCalls.length };
  }
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export default {
  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === "/auth/introspect" && request.method === "POST") {
      if (request.headers.get("Authorization") !== SHARED_SECRET) {
        return json({ error: "unauthorized" }, 401);
      }
      let body = {};
      try {
        body = await request.json();
      } catch {
        return json({ active: false });
      }
      // 実物同様 origin 必須 (欠落は fail-closed)。
      if (typeof body.origin !== "string" || !body.origin) {
        return json({ active: false });
      }
      return json(TOKENS[body.token] ?? { active: false });
    }

    if (
      url.pathname === "/alc-internal-proxy/api/hub/measurements" &&
      request.method === "POST"
    ) {
      if (request.headers.get("X-Alc-Proxy-Secret") !== SHARED_SECRET) {
        return json({ error: "unauthorized" }, 401);
      }
      const items = await request.json();
      ingestCalls.push({
        tenantId: request.headers.get("X-Tenant-ID"),
        // dev端末の転送だけに付く (`null` = ヘッダー自体が無い、Refs ippoan/alc-app#387)
        dev: request.headers.get("X-Device-Dev"),
        items,
      });
      // 上流失敗の再現用。kind は端末経路 (WS / POST バッチ) で、card_id は
      // ブラウザ打刻経路 (kind がサーバ固定なので kind では作れない) で使う。
      const boom =
        Array.isArray(items) &&
        items.some((i) => i.kind === "boom" || i.payload?.card_id === "boom");
      if (boom) {
        return json({ error: "boom" }, 500);
      }
      return json({ inserted: Array.isArray(items) ? items.length : 0 });
    }

    if (url.pathname === "/internal/hub-devices" && request.method === "GET") {
      if (request.headers.get("Authorization") !== SHARED_SECRET) {
        return json({ error: "unauthorized" }, 401);
      }
      return json({ devices: hubDevices });
    }

    if (url.pathname === "/__spy/ingest" && request.method === "GET") {
      return json(ingestCalls);
    }
    if (url.pathname === "/__spy/notify" && request.method === "GET") {
      return json(notifyCalls);
    }
    if (url.pathname === "/__spy/reset" && request.method === "POST") {
      ingestCalls = [];
      notifyCalls = [];
      hubDevices = [];
      return json({ ok: true });
    }
    if (url.pathname === "/__spy/hub-devices" && request.method === "POST") {
      hubDevices = await request.json();
      return json({ ok: true });
    }

    return json({ error: "not_found" }, 404);
  },
};
