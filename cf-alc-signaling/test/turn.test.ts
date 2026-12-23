import { describe, it, expect, vi } from "vitest";
import { SELF } from "cloudflare:test";
import { dropPort53, fetchTurnIceServers, TURN_CREDENTIAL_TTL_SECONDS, TURN_GENERATE_URL } from "../src/turn";

const BASE = "https://alc-signaling.test";

describe("fetchTurnIceServers", () => {
  it("キーで短期の認証情報を発行し、53 番の URL を外して返す", async () => {
    const fetcher = vi.fn(async () =>
      Response.json({
        iceServers: [
          { urls: ["stun:stun.cloudflare.com:3478", "stun:stun.cloudflare.com:53"] },
          { urls: ["turn:turn.cloudflare.com:3478?transport=udp", "turn:turn.cloudflare.com:53?transport=udp"], username: "u", credential: "c" },
        ],
      }),
    );
    // GCP に手で入れた値の末尾の改行は落とす
    const servers = await fetchTurnIceServers("key-1\n", { get: async () => " api-token\n" }, fetcher as unknown as typeof fetch);
    expect(servers).toEqual([
      { urls: ["stun:stun.cloudflare.com:3478"] },
      { urls: ["turn:turn.cloudflare.com:3478?transport=udp"], username: "u", credential: "c" },
    ]);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(TURN_GENERATE_URL("key-1"));
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer api-token");
    expect(JSON.parse(init.body as string)).toEqual({ ttl: TURN_CREDENTIAL_TTL_SECONDS });
  });

  it("キーが無い・発行に失敗・応答が読めない・iceServers が無いときは空 (値は出さず理由だけ warn)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const never = vi.fn();
    expect(await fetchTurnIceServers(undefined, "t", never as unknown as typeof fetch)).toEqual([]);
    expect(await fetchTurnIceServers("k", undefined, never as unknown as typeof fetch)).toEqual([]);
    expect(never).not.toHaveBeenCalled();
    const status = async () => new Response("no", { status: 401 });
    expect(await fetchTurnIceServers("k", "t", status as unknown as typeof fetch)).toEqual([]);
    const bad = async () => new Response("not json");
    expect(await fetchTurnIceServers("k", "t", bad as unknown as typeof fetch)).toEqual([]);
    const missing = async () => Response.json({});
    expect(await fetchTurnIceServers("k", "t", missing as unknown as typeof fetch)).toEqual([]);
    const throws = { get: async () => { throw new Error("no such secret"); } };
    expect(await fetchTurnIceServers(throws, "t", never as unknown as typeof fetch)).toEqual([]);
    expect(await fetchTurnIceServers("k", "  \n", never as unknown as typeof fetch)).toEqual([]);
    expect(warn.mock.calls.map((c) => c[0])).toEqual([
      "[turn] TURN key not configured",
      "[turn] TURN key not configured",
      "[turn] generate-ice-servers failed status=401",
      "[turn] generate-ice-servers error SyntaxError",
      "[turn] generate-ice-servers: no iceServers in response",
      "[turn] generate-ice-servers error Error",
      "[turn] TURN key not configured",
    ]);
    warn.mockRestore();
  });

  it("dropPort53: 文字列の urls も扱い、URL が残らない行は落とす", () => {
    expect(dropPort53([{ urls: "turn:x:53" }, { urls: "turn:x:3478" }])).toEqual([{ urls: ["turn:x:3478"] }]);
  });
});

describe("GET /cam-room/:id/ice-servers", () => {
  const get = (room: string, token?: string) =>
    SELF.fetch(`${BASE}/cam-room/${room}/ice-servers${token === undefined ? "" : `?token=${token}`}`);

  it("見る側に入れる鍵なら iceServers を返す (キー未設定のテストでは空)。CORS 付き・キャッシュしない", async () => {
    const res = await get("cam-any", "prod-token");
    expect(res.status).toBe(200);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({ iceServers: [] });
    expect((await get("cam-mine-1", "cam-host-token")).status).toBe(200);
  });

  it("token 無し・不正は 401、見る側に入れない鍵 (キオスク・担当外の拠点 PC) は 403", async () => {
    expect((await get("cam-any")).status).toBe(401);
    expect((await get("cam-any", "")).status).toBe(401);
    expect((await get("cam-any", "nope")).status).toBe(401);
    expect((await get("cam-any", "kiosk-token")).status).toBe(403);
    expect((await get("cam-other", "cam-host-token")).status).toBe(403);
  });
});

describe("GET /room/:id/ice-servers (システム管理者に見せる画面共有)", () => {
  const get = (room: string, token?: string) =>
    SELF.fetch(`${BASE}/room/${room}/ice-servers${token === undefined ? "" : `?token=${token}`}`);

  it("システム管理者の鍵にだけ iceServers を返す。CORS 付き・キャッシュしない", async () => {
    const res = await get("screen-sys-1", "prod-token");
    expect(res.status).toBe(200);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({ iceServers: [] });
    expect((await get("screen-sys-1")).status).toBe(401);
    expect((await get("screen-sys-1", "nope")).status).toBe(401);
    for (const token of ["kiosk-token", "viewer-token"]) {
      const refused = await get("screen-sys-1", token);
      expect(refused.status).toBe(403);
      expect(refused.headers.get("Access-Control-Allow-Origin")).toBe("*");
    }
  });

  it("ほかの部屋には無い", async () => {
    expect((await get("screen-1", "prod-token")).status).toBe(404);
    expect((await get("room-1", "prod-token")).status).toBe(404);
  });
});
