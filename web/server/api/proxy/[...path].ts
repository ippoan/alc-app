/**
 * REST API proxy: `/api/proxy/<path>` → auth-worker `/alc-proxy/*` → rust-alc-api `/api/<path>`
 *
 * #434 step 3 (方式 B): introspect / ACL / OIDC mint / identity 注入を
 * auth-worker `/alc-proxy/*` に集約し、consumer は createAuthWorkerProxyHandler で
 * service binding (AUTH_WORKER) に thin-forward するだけ。旧 createIdentityProxyHandler
 * (方式 A) を置換。consumer は X-Alc-Proxy-Secret (=INTERNAL_SHARED_SECRET、consumer
 * proof) + X-Alc-Proxy-Origin + browser JWT のみ。auth-worker (#308) が
 * X-Alc-Proxy-Secret を constant-time 検証してから JWT 検証 + ACL + OIDC mint +
 * X-Tenant-ID/X-User-* 注入を行う。
 *
 * - browser JWT は cookie (logi_auth_token) / Bearer のどちらでも受ける。
 * - キオスク端末は device JWT を Bearer で送る。`/alc-proxy` は device JWT を受けない
 *   ので、handler が送るのが device JWT のときだけ auth-worker `/device-data-proxy/*`
 *   へ流す (Refs #227、判定は server/utils/proxy-target.ts)。
 * - **dev端末の device JWT (claim `dev_device`) が Bearer で来たら、cookie があっても
 *   その Bearer を `/device-data-proxy/*` へ送る** (Refs #387)。管理者ログインの cookie が
 *   残ったブラウザでも、dev端末の記録を本番の行にしないため。handler に cookie を
 *   読ませない口は `cookieName` (同じく proxy-target.ts)。
 * - AUTH_WORKER service binding は方式 B では必須 (未設定は 503)。
 * - INTERNAL_SHARED_SECRET は Secrets Store binding (.get()) のため route 側で resolve。
 * - 画面が `X-Dev-Axis: 1` を付けてきたら、auth-worker へもそのまま写す (Refs ippoan/alc-app#983)。
 *   handler (`@ippoan/auth-client` の proxyCore) が付けるヘッダは固定なので、ここで
 *   `authWorkerFetch` を包む。値が `"1"` 以外・無しなら何も足さない。開発者かどうかの判定と
 *   書き込みの拒否は auth-worker がやる。
 * - 点呼・測定の書き込みが成功したら、打刻一覧の引き直しの合図を recorder に頼む
 *   (`notifyTenkoWrite`)。応答は待たせず、失敗しても書き込みの結果は変えない。
 */
import type { H3Event } from 'h3'
import { createAuthWorkerProxyHandler } from '@ippoan/auth-client/server'
import { AUTH_COOKIE_NAME, BEARER_ONLY_COOKIE_NAME, isDeviceOnlyPath, selectProxyCookieName, selectProxyPrefix } from '../../utils/proxy-target'
import { buildIntrospectForward, type IntrospectClaims } from '../../utils/print-relay'
import { buildRecorderTimecardNotifyForward, shouldNotifyTenkoWrite } from '../../utils/timecard-relay'

/** 画面のシステム管理者の「開発用の記録」の印 (Refs ippoan/alc-app#983) */
const DEV_AXIS_HEADER = 'X-Dev-Axis'

/**
 * auth-worker の binding の fetch を返す。受けた要求の `X-Dev-Axis` が `"1"` のときだけ、
 * 送るヘッダにそれを足す (他のヘッダは handler が組んだまま)。
 */
function authWorkerFetchFor(event: H3Event, authWorker: { fetch: typeof fetch }): typeof fetch {
  const fetchFn = authWorker.fetch.bind(authWorker)
  if (getHeader(event, DEV_AXIS_HEADER) !== '1') return fetchFn
  return (input, init) => fetchFn(input, {
    ...init,
    headers: { ...(init?.headers as Record<string, string> | undefined), [DEV_AXIS_HEADER]: '1' },
  })
}

function cfEnv(event: H3Event): Record<string, unknown> {
  return (event.context.cloudflare as { env?: Record<string, unknown> } | undefined)?.env ?? {}
}

/** Secrets Store binding (`.get()`) / 文字列 のいずれでも値を取り出す。 */
async function resolveSecret(binding: unknown): Promise<string | null> {
  if (typeof binding === 'string') return binding
  if (binding && typeof (binding as { get?: unknown }).get === 'function') {
    return (await (binding as { get(): Promise<string> }).get()) ?? null
  }
  return null
}

/**
 * 打刻一覧の引き直しの合図を recorder に出させる。テナントと dev の別は、送ったトークンの introspect の
 * 結果だけから決める。失敗は記録だけ (合図が無くても、次の合図か購読の張り直しで一覧は揃う)
 */
async function notifyTenkoWrite(input: {
  sharedSecret: string
  authWorker: { fetch: typeof fetch }
  recorder: { fetch: typeof fetch }
  token: string
  origin: string
}): Promise<void> {
  try {
    const introspect = buildIntrospectForward(input)
    const res = await input.authWorker.fetch(introspect.url, introspect.init)
    if (!res.ok) throw new Error(`introspect ${res.status}`)
    const claims = (await res.json()) as IntrospectClaims & { dev_device?: unknown }
    if (!claims.active || !claims.tenant_id) return
    const fwd = buildRecorderTimecardNotifyForward({
      sharedSecret: input.sharedSecret,
      tenantId: claims.tenant_id,
      dev: claims.dev_device === true,
    })
    const sent = await input.recorder.fetch(fwd.url, fwd.init)
    if (!sent.ok) throw new Error(`recorder ${sent.status}`)
  }
  catch (e) {
    console.warn('[proxy] 打刻一覧の合図を出せませんでした:', e)
  }
}

export default defineEventHandler(async (event) => {
  const env = cfEnv(event)
  const sharedSecret = await resolveSecret(env.INTERNAL_SHARED_SECRET)
  if (!sharedSecret) {
    throw createError({
      statusCode: 503,
      statusMessage: 'INTERNAL_SHARED_SECRET binding が未設定です',
    })
  }
  const authWorker = env.AUTH_WORKER as { fetch: typeof fetch } | undefined
  if (!authWorker) {
    throw createError({
      statusCode: 503,
      statusMessage: 'AUTH_WORKER service binding が未設定です',
    })
  }

  const path = getRouterParam(event, 'path') ?? ''
  const deviceOnly = isDeviceOnlyPath(path)
  const tokens = {
    cookieToken: deviceOnly ? undefined : getCookie(event, AUTH_COOKIE_NAME),
    bearerToken: /^Bearer\s+(.+)$/i.exec(getHeader(event, 'authorization') ?? '')?.[1],
  }
  const cookieName = deviceOnly ? BEARER_ONLY_COOKIE_NAME : selectProxyCookieName(tokens)
  const proxy = createAuthWorkerProxyHandler({
    sharedSecret,
    authWorkerFetch: () => authWorkerFetchFor(event, authWorker),
    proxyPrefix: selectProxyPrefix(tokens),
    // handler は cookie を Bearer より優先して送る。dev端末の Bearer と端末の鍵だけの口のときは
    // cookie を読ませず、prefix と送る token を揃える (Refs #387)
    cookieName,
  })
  const body = await proxy(event)

  const recorder = env.RECORDER as { fetch: typeof fetch } | undefined
  // handler が実際に送ったトークン (cookie が先。cookie を読ませない口では Bearer)
  const token = (cookieName === AUTH_COOKIE_NAME ? tokens.cookieToken : undefined) || tokens.bearerToken
  if (recorder && token && shouldNotifyTenkoWrite(event.method, path, getResponseStatus(event))) {
    event.waitUntil(notifyTenkoWrite({
      sharedSecret, authWorker, recorder, token, origin: getRequestURL(event).origin,
    }))
  }
  return body
})
