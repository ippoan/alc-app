// AlcoholChecker の開発用のビルドの知らせ (Refs ippoan/alc-app#1340): OIDC の token の照合・body の形・alc-devices の呼び方
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SELF } from "cloudflare:test";
import { APP_PUBLISHED_AUDIENCE, type AppPublishedEnv, handleAppPublished } from "../src/app-published";
import { _clearGithubJwksCache, GITHUB_OIDC_ISSUER, GITHUB_OIDC_JWKS_URL } from "../src/github-oidc";

const KID = "k1";
const WORKFLOW = "ippoan/AlcoholChecker/.github/workflows/release.yml";
const DOWNLOAD = "https://github.com/ippoan/AlcoholChecker/releases/download/";
const BODY = { version_code: 120, version_name: "dev-pr45-120", download_url: `${DOWNLOAD}dev-pr45-120/app-release.apk` };

let keys: CryptoKeyPair;
let otherKeys: CryptoKeyPair;
let jwk: JsonWebKey;

const generate = () =>
  crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  ) as Promise<CryptoKeyPair>;

beforeAll(async () => {
  [keys, otherKeys] = await Promise.all([generate(), generate()]);
  jwk = (await crypto.subtle.exportKey("jwk", keys.publicKey)) as JsonWebKey;
});

let jwks: () => Response;
beforeEach(() => {
  _clearGithubJwksCache();
  jwks = () => Response.json({ keys: [{ ...jwk, kid: KID }] });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    expect(String(input)).toBe(GITHUB_OIDC_JWKS_URL);
    return jwks();
  });
});
afterEach(() => vi.restoreAllMocks());

const b64url = (data: string | Uint8Array) =>
  btoa(typeof data === "string" ? data : String.fromCharCode(...data))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function token(claims: Record<string, unknown> = {}, signer = keys, alg = "RS256"): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iss: GITHUB_OIDC_ISSUER,
    aud: APP_PUBLISHED_AUDIENCE,
    repository: "ippoan/AlcoholChecker",
    repository_owner: "ippoan",
    workflow_ref: `${WORKFLOW}@refs/pull/45/merge`,
    iat: now,
    exp: now + 300,
    ...claims,
  };
  const unsigned = `${b64url(JSON.stringify({ alg, kid: KID }))}.${b64url(JSON.stringify(payload))}`;
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", signer.privateKey, new TextEncoder().encode(unsigned));
  return `${unsigned}.${b64url(new Uint8Array(sig))}`;
}

/** alc-devices の代わり */
function setup(reply: () => Response | Promise<Response> = () =>
  Response.json({ sent: 1, skipped: 0, already_updated: 2, errors: 0, results: [{ device_id: "d", device_name: "n" }] })) {
  const calls: { url: string; secret: string | null; body: unknown }[] = [];
  const env = {
    INTERNAL_SHARED_SECRET: "s3",
    ALC_DEVICES: {
      fetch: async (url: string, init: RequestInit) => {
        calls.push({
          url,
          secret: new Headers(init.headers).get("X-Internal-Secret"),
          body: JSON.parse(init.body as string),
        });
        return reply();
      },
    },
  } as unknown as AppPublishedEnv;
  const post = (body: unknown, auth: string | null, over: Partial<AppPublishedEnv> = {}) =>
    handleAppPublished(
      new Request("https://alc-recorder.test/app-published", {
        method: "POST",
        headers: auth === null ? {} : { Authorization: `Bearer ${auth}` },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
      { ...env, ...over },
    );
  return { calls, post };
}

describe("POST /app-published", () => {
  it("★ 開発用の端末への更新を頼み、件数だけ返す (端末の ID・名前は返さない)", async () => {
    const { calls, post } = setup();
    const res = await post({ ...BODY, device_ids: ["x"] }, await token());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sent: 1, skipped: 0, already_updated: 2, errors: 0 });
    expect(calls).toEqual([
      { url: "https://alc-devices/api/devices/trigger-update-dev", secret: "s3", body: BODY },
    ]);
  });

  it("worker の入口から届き、token が無ければ 401", async () => {
    const res = await SELF.fetch("https://alc-recorder.test/app-published", { method: "POST", body: "{}" });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
  });

  it.each([
    ["別の repo", { repository: "ippoan/alc-app" }],
    ["別の owner", { repository_owner: "evil" }],
    ["別の workflow", { workflow_ref: "ippoan/AlcoholChecker/.github/workflows/other.yml@refs/heads/master" }],
    ["名前が続く workflow", { workflow_ref: `${WORKFLOW}.yml@refs/heads/master` }],
    ["workflow が無い", { workflow_ref: undefined }],
    ["別の宛先 (aud)", { aud: "auth-worker-staging-ci" }],
    ["別の発行元 (iss)", { iss: "https://evil.example" }],
    ["期限切れ", { exp: Math.floor(Date.now() / 1000) - 120 }],
  ])("★ %s の token は 401 で、何も送らない", async (_name, claims) => {
    const { calls, post } = setup();
    expect((await post(BODY, await token(claims))).status).toBe(401);
    expect(calls).toEqual([]);
  });

  it("★ 鍵が無い・形が違う・別の鍵の署名・別の alg は 401", async () => {
    const { calls, post } = setup();
    for (const auth of [null, "wrong", "a.b.c", await token({}, otherKeys), await token({}, keys, "none")]) {
      expect((await post(BODY, auth)).status).toBe(401);
    }
    expect(calls).toEqual([]);
  });

  it("GitHub の鍵を取れないときは 503 (token のせいにしない)", async () => {
    jwks = () => new Response("x", { status: 500 });
    const res = await setup().post(BODY, await token());
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "jwks_unavailable" });
  });

  it("★ 配布の置き場でない download_url は弾く", async () => {
    const { calls, post } = setup();
    const auth = await token();
    for (const download_url of [
      undefined,
      "https://evil.example/app.apk",
      "https://github.com/ippoan/alc-app/releases/download/v1/app.apk",
      "https://github.com.evil.example/ippoan/AlcoholChecker/releases/download/v1/app.apk",
      `${DOWNLOAD}../../../../evil/x/releases/download/v1/app.apk`,
      `${DOWNLOAD}%2e%2e/%2e%2e/%2e%2e/%2e%2e/evil/x/app.apk`,
    ]) {
      const res = await post({ ...BODY, download_url }, auth);
      expect(res.status, String(download_url)).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_download_url" });
    }
    expect(calls).toEqual([]);
  });

  it("version_code・version_name・JSON の形が外れたら 400", async () => {
    const { calls, post } = setup();
    const auth = await token();
    for (const version_code of [0, -1, 1.5, "120", undefined, 2 ** 31]) {
      expect(await (await post({ ...BODY, version_code }, auth)).json()).toEqual({ error: "invalid_version_code" });
    }
    for (const version_name of ["", "a b", "x".repeat(65), 1]) {
      expect(await (await post({ ...BODY, version_name }, auth)).json()).toEqual({ error: "invalid_version_name" });
    }
    expect((await post("{", auth)).status).toBe(400);
    expect((await post("null", auth)).status).toBe(400);
    expect(calls).toEqual([]);
  });

  it("alc-devices の binding・合言葉が無ければ 503", async () => {
    const { calls, post } = setup();
    expect((await post(BODY, await token(), { ALC_DEVICES: undefined })).status).toBe(503);
    expect((await post(BODY, await token(), { INTERNAL_SHARED_SECRET: undefined })).status).toBe(503);
    expect(calls).toEqual([]);
  });

  it("alc-devices の失敗・つながらない・読めない答えは 502", async () => {
    const auth = await token();
    const replies = [
      () => new Response("secret detail", { status: 503 }),
      () => Promise.reject(new Error("down")),
      () => new Response("not json"),
    ];
    for (const reply of replies) {
      const res = await setup(reply).post(BODY, auth);
      expect(res.status).toBe(502);
      expect(await res.json()).toEqual({ error: "trigger_failed" });
    }
  });
});
