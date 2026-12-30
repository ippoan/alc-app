/**
 * POST /app-published — AlcoholChecker (Android) の開発用のビルドを出したことを、開発用の端末へ知らせる
 * (Refs ippoan/alc-app#1340)。
 *
 * 呼び手は ippoan/AlcoholChecker の release.yml だけ。`Authorization: Bearer` は GitHub Actions の OIDC の token で、
 * repo と workflow を照合する (専用の鍵は持たない)。body `{ version_code, version_name, download_url }` を確かめ、
 * alc-devices の `/api/devices/trigger-update-dev` を呼ぶ。応答は件数だけ (端末の ID・名前は返さない)。
 */
import { bearerToken, resolveSecret } from "./auth";
import { GithubOidcError, verifyGithubOidcToken } from "./github-oidc";
import type { Env } from "./index";

/** CI が OIDC の token を取るときの audience */
export const APP_PUBLISHED_AUDIENCE = "alc-recorder-app-published";
const REPO = "ippoan/AlcoholChecker";
const WORKFLOW = `${REPO}/.github/workflows/release.yml`;
const DOWNLOAD_PREFIX = `https://github.com/${REPO}/releases/download/`;
/** alc-devices の version_code (i32) の上限 */
const VERSION_CODE_MAX = 2_147_483_647;
/** 端末の台数ぶん順に送るのを待つ上限 */
const TRIGGER_TIMEOUT_MS = 30_000;

export type AppPublishedEnv = Pick<Env, "ALC_DEVICES" | "INTERNAL_SHARED_SECRET">;

interface AppPublished {
  version_code: number;
  version_name: string;
  download_url: string;
}

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

/** 配布の置き場の URL か。`..` などで別の場所を指すものは、解決すると元の文字列と変わるので弾ける */
function isDownloadUrl(v: unknown): v is string {
  // DOWNLOAD_PREFIX で始まる文字列は必ず URL として読める
  return typeof v === "string" && v.startsWith(DOWNLOAD_PREFIX) && new URL(v).href === v;
}

/** 形が外れていれば、外れた欄の名前を返す */
function parseBody(body: unknown): AppPublished | string {
  const { version_code, version_name, download_url } = (body ?? {}) as Record<string, unknown>;
  if (!Number.isInteger(version_code) || (version_code as number) < 1 || (version_code as number) > VERSION_CODE_MAX) {
    return "version_code";
  }
  if (typeof version_name !== "string" || !/^[\w.+-]{1,64}$/.test(version_name)) return "version_name";
  if (!isDownloadUrl(download_url)) return "download_url";
  return { version_code: version_code as number, version_name, download_url };
}

export async function handleAppPublished(request: Request, env: AppPublishedEnv): Promise<Response> {
  const token = bearerToken(request.headers.get("Authorization"));
  if (!token) return json({ error: "unauthorized" }, 401);
  try {
    await verifyGithubOidcToken(token, {
      audience: APP_PUBLISHED_AUDIENCE,
      allowedRepositories: [REPO],
      repositoryOwner: "ippoan",
      workflow: WORKFLOW,
    });
  } catch (e) {
    const reason = e instanceof GithubOidcError ? e.reason : "verify_error";
    console.warn(`[app_published] rejected reason=${reason}`);
    // GitHub の鍵を取れないのは、呼び手の token のせいではない
    return reason === "jwks_fetch" ? json({ error: "jwks_unavailable" }, 503) : json({ error: "unauthorized" }, 401);
  }

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  const body = parseBody(raw);
  if (typeof body === "string") return json({ error: `invalid_${body}` }, 400);

  const secret = await resolveSecret(env.INTERNAL_SHARED_SECRET);
  if (!env.ALC_DEVICES || !secret) return json({ error: "server_error" }, 503);
  try {
    const res = await env.ALC_DEVICES.fetch("https://alc-devices/api/devices/trigger-update-dev", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Internal-Secret": secret },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TRIGGER_TIMEOUT_MS),
    });
    if (!res.ok) {
      await res.body?.cancel();
      console.warn(`[app_published] trigger status=${res.status}`);
      return json({ error: "trigger_failed" }, 502);
    }
    const { sent, skipped, already_updated, errors } = (await res.json()) as Record<string, number>;
    console.log(`[app_published] version_code=${body.version_code} sent=${sent} errors=${errors}`);
    return json({ sent, skipped, already_updated, errors });
  } catch (e) {
    console.warn("[app_published] trigger failed", e);
    return json({ error: "trigger_failed" }, 502);
  }
}
