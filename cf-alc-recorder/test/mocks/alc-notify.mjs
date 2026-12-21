/**
 * alc-notify のテストダブル (auxiliary worker。Service Binding `ALC_NOTIFY` の差し替え)。
 *
 * - `POST /api/internal/notify/bug-report` … 不具合の報告を LINE WORKS のグループへ届ける内部口のモック。
 *   受けた X-Tenant-ID と body を記録する。text が "notify-500" なら 500 を返す (失敗の再現用)
 * - `GET /__spy/bug-report` / `POST /__spy/reset` … テストからの観測用
 */
let calls = [];

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/api/internal/notify/bug-report" && request.method === "POST") {
      const body = await request.json();
      calls.push({ tenantId: request.headers.get("X-Tenant-ID"), body });
      if (body.text === "notify-500") return json({ error: "boom" }, 500);
      return json({ sent: true });
    }
    if (url.pathname === "/__spy/bug-report" && request.method === "GET") return json(calls);
    if (url.pathname === "/__spy/reset" && request.method === "POST") {
      calls = [];
      return json({ ok: true });
    }
    return json({ error: "not_found" }, 404);
  },
};
