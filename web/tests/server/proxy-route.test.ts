// `/api/proxy/*` の route が auth-worker へ**実際に送る prefix とトークン**を固定する
// (Refs ippoan/alc-app#387)。
//
// 振り分けの純関数 (proxy-target.ts) だけでは足りない — 送るトークンを決めているのは
// `@ippoan/auth-client` の `createAuthWorkerProxyHandler` (cookie を Bearer より優先) なので、
// **handler は本物のまま** route を通し、AUTH_WORKER binding の fetch に届いた URL と
// Authorization を見る。パッケージ側の cookie / Bearer の扱いが変わればここが落ちる。
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { createError, createEvent, defineEventHandler, getCookie, getHeader, getRequestURL, getResponseStatus, getRouterParam, type H3Event } from 'h3'
import { AUTH_COOKIE_NAME, BEARER_ONLY_COOKIE_NAME } from '../../server/utils/proxy-target'

const SECRET = 'test-internal-shared-secret-32!!'

/** 署名はダミー (route も handler も署名を見ない。検証は auth-worker)。 */
function jwt(payload: Record<string, unknown>): string {
  const seg = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')
  return `${seg({ alg: 'HS256', typ: 'JWT' })}.${seg(payload)}.sig`
}

const BROWSER_JWT = jwt({ sub: 'u1', tenant_id: 't1', email: 'a@example.com', role: 'admin' })
const DEVICE_JWT = jwt({ sub: 'd1', tenant_id: 't1', role: 'device-kiosk', aud: 'device' })
const DEV_DEVICE_JWT = jwt({ sub: 'd2', tenant_id: 't1', role: 'device-kiosk', aud: 'device', dev_device: true })

type Handler = (event: H3Event) => Promise<unknown>
let handler: Handler
let authWorkerFetch: ReturnType<typeof vi.fn>

beforeAll(async () => {
  // server route は Nitro の auto-import (defineEventHandler 等) に乗っているので、
  // テストでは h3 の実物をそのまま global に置く
  vi.stubGlobal('defineEventHandler', defineEventHandler)
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('getCookie', getCookie)
  vi.stubGlobal('getHeader', getHeader)
  vi.stubGlobal('getRequestURL', getRequestURL)
  vi.stubGlobal('getResponseStatus', getResponseStatus)
  vi.stubGlobal('getRouterParam', getRouterParam)
  handler = (await import('../../server/api/proxy/[...path]')).default as unknown as Handler
})

afterAll(() => {
  vi.unstubAllGlobals()
})

beforeEach(() => {
  authWorkerFetch = vi.fn(async () => new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  }))
})

/** route に渡す event を組む (GET /api/proxy/<path>)。 */
function makeEvent(opts: { cookie?: string, bearer?: string, path?: string, env?: Record<string, unknown>, devAxis?: string, method?: string }): H3Event {
  const req = new IncomingMessage(new Socket())
  req.method = opts.method ?? 'GET'
  req.url = `/api/proxy/${opts.path ?? 'tenko/sessions'}`
  req.headers.host = 'alc.example.test'
  if (opts.cookie) req.headers.cookie = opts.cookie
  if (opts.bearer) req.headers.authorization = `Bearer ${opts.bearer}`
  if (opts.devAxis !== undefined) req.headers['x-dev-axis'] = opts.devAxis
  const event = createEvent(req, new ServerResponse(req))
  event.context.params = { path: opts.path ?? 'tenko/sessions' }
  event.context.cloudflare = {
    env: opts.env ?? { INTERNAL_SHARED_SECRET: SECRET, AUTH_WORKER: { fetch: authWorkerFetch } },
  }
  return event
}

/** AUTH_WORKER binding の fetch に届いた [pathname, Authorization]。 */
function forwarded(): { pathname: string, authorization: string | undefined, secret: string | undefined } {
  expect(authWorkerFetch).toHaveBeenCalledTimes(1)
  const [url, init] = authWorkerFetch.mock.calls[0] as [string, { headers: Record<string, string> }]
  return {
    pathname: new URL(url).pathname,
    authorization: init.headers.Authorization,
    secret: init.headers['X-Alc-Proxy-Secret'],
  }
}

describe('/api/proxy/* が auth-worker へ送る prefix とトークン (Refs #387)', () => {
  it('★ cookie + dev の Bearer → /device-data-proxy に **Bearer** (cookie の browser JWT は送らない)', async () => {
    await handler(makeEvent({ cookie: `${AUTH_COOKIE_NAME}=${BROWSER_JWT}`, bearer: DEV_DEVICE_JWT }))

    expect(forwarded()).toEqual({
      pathname: '/device-data-proxy/api/tenko/sessions',
      authorization: `Bearer ${DEV_DEVICE_JWT}`,
      secret: SECRET,
    })
  })

  it('dev の Bearer だけ → /device-data-proxy に Bearer', async () => {
    await handler(makeEvent({ bearer: DEV_DEVICE_JWT }))

    expect(forwarded()).toMatchObject({
      pathname: '/device-data-proxy/api/tenko/sessions',
      authorization: `Bearer ${DEV_DEVICE_JWT}`,
    })
  })

  it('cookie + dev でない device Bearer → 今までどおり /alc-proxy に cookie の token', async () => {
    await handler(makeEvent({ cookie: `${AUTH_COOKIE_NAME}=${BROWSER_JWT}`, bearer: DEVICE_JWT }))

    expect(forwarded()).toMatchObject({
      pathname: '/alc-proxy/api/tenko/sessions',
      authorization: `Bearer ${BROWSER_JWT}`,
    })
  })

  it('★ 携帯で点呼の口は、管理者の cookie が残っていても端末の鍵で送る (Refs ippoan/alc-app#1237)', async () => {
    await handler(makeEvent({ cookie: `${AUTH_COOKIE_NAME}=${BROWSER_JWT}`, bearer: DEVICE_JWT, path: 'phone-tenko/values' }))

    expect(forwarded()).toMatchObject({
      pathname: '/device-data-proxy/api/phone-tenko/values',
      authorization: `Bearer ${DEVICE_JWT}`,
    })
  })

  it('cookie だけ → 今までどおり /alc-proxy に cookie の token', async () => {
    await handler(makeEvent({ cookie: `${AUTH_COOKIE_NAME}=${BROWSER_JWT}` }))

    expect(forwarded()).toMatchObject({
      pathname: '/alc-proxy/api/tenko/sessions',
      authorization: `Bearer ${BROWSER_JWT}`,
    })
  })

  it('dev でない device Bearer だけ → 今までどおり /device-data-proxy に Bearer', async () => {
    await handler(makeEvent({ bearer: DEVICE_JWT }))

    expect(forwarded()).toMatchObject({
      pathname: '/device-data-proxy/api/tenko/sessions',
      authorization: `Bearer ${DEVICE_JWT}`,
    })
  })

  it('browser JWT の Bearer だけ → 今までどおり /alc-proxy に Bearer', async () => {
    await handler(makeEvent({ bearer: BROWSER_JWT }))

    expect(forwarded()).toMatchObject({
      pathname: '/alc-proxy/api/tenko/sessions',
      authorization: `Bearer ${BROWSER_JWT}`,
    })
  })

  it('`=` という名前の cookie は作れないので、dev の Bearer のとき cookie 側の値が送られることは無い', async () => {
    // 「名前が空・値が `=...`」や「`=` を含む値」をどう並べても、handler が読むのは Bearer
    const cookie = [
      `${AUTH_COOKIE_NAME}=${BROWSER_JWT}`,
      `==${BROWSER_JWT}`,
      `${BEARER_ONLY_COOKIE_NAME}=${BROWSER_JWT}`,
    ].join('; ')
    await handler(makeEvent({ cookie, bearer: DEV_DEVICE_JWT }))

    expect(forwarded().authorization).toBe(`Bearer ${DEV_DEVICE_JWT}`)
  })

  it('binding が無ければ 503 (従来どおり)', async () => {
    await expect(handler(makeEvent({ bearer: DEV_DEVICE_JWT, env: {} })))
      .rejects.toMatchObject({ statusCode: 503 })
    await expect(handler(makeEvent({ bearer: DEV_DEVICE_JWT, env: { INTERNAL_SHARED_SECRET: SECRET } })))
      .rejects.toMatchObject({ statusCode: 503 })
  })
})

describe('/api/proxy/* — X-Dev-Axis を auth-worker へ写す (Refs ippoan/alc-app#983)', () => {
  /** AUTH_WORKER binding の fetch に届いたヘッダ */
  function forwardedHeaders(): Record<string, string> {
    expect(authWorkerFetch).toHaveBeenCalledTimes(1)
    return (authWorkerFetch.mock.calls[0] as [string, { headers: Record<string, string> }])[1].headers
  }

  it('★ X-Dev-Axis: 1 → そのまま写す (他のヘッダは変えない)', async () => {
    await handler(makeEvent({ cookie: `${AUTH_COOKIE_NAME}=${BROWSER_JWT}`, devAxis: '1' }))
    const headers = forwardedHeaders()
    expect(headers['X-Dev-Axis']).toBe('1')
    expect(headers.Authorization).toBe(`Bearer ${BROWSER_JWT}`)
    expect(headers['X-Alc-Proxy-Secret']).toBe(SECRET)
    expect(new URL((authWorkerFetch.mock.calls[0] as [string])[0]).pathname).toBe('/alc-proxy/api/tenko/sessions')
  })

  it.each([['0'], ['true'], ['']])('X-Dev-Axis: %j → 写さない', async (value) => {
    await handler(makeEvent({ cookie: `${AUTH_COOKIE_NAME}=${BROWSER_JWT}`, devAxis: value }))
    expect(forwardedHeaders()['X-Dev-Axis']).toBeUndefined()
  })

  it('無し → 写さない', async () => {
    await handler(makeEvent({ cookie: `${AUTH_COOKIE_NAME}=${BROWSER_JWT}` }))
    expect(forwardedHeaders()['X-Dev-Axis']).toBeUndefined()
  })
})

describe('/api/proxy/* — 点呼・測定の書き込みのあと、打刻一覧の引き直しの合図を出す', () => {
  const PATH = 'tenko/sessions/s1/judgment'
  let recorderFetch: ReturnType<typeof vi.fn>
  let claims: Record<string, unknown>
  let writeStatus: number
  let waits: Promise<unknown>[]

  beforeEach(() => {
    claims = { active: true, tenant_id: 't1' }
    writeStatus = 200
    waits = []
    recorderFetch = vi.fn(async () => new Response(null, { status: 204 }))
    authWorkerFetch = vi.fn(async (url: string) => url.endsWith('/auth/introspect')
      ? Response.json(claims)
      : Response.json({ id: 's1' }, { status: writeStatus }))
  })

  async function run(opts: { method?: string, path?: string, cookie?: string, bearer?: string, recorder?: boolean } = {}) {
    const event = makeEvent({
      method: opts.method ?? 'DELETE',
      path: opts.path ?? PATH,
      cookie: opts.cookie,
      bearer: opts.bearer ?? DEVICE_JWT,
      env: {
        INTERNAL_SHARED_SECRET: SECRET,
        AUTH_WORKER: { fetch: authWorkerFetch },
        ...(opts.recorder === false ? {} : { RECORDER: { fetch: recorderFetch } }),
      },
    })
    event.waitUntil = (p: Promise<unknown>) => { waits.push(p) }
    const body = await handler(event)
    await Promise.all(waits)
    return body
  }

  it('★ 書き込みが成功したら、introspect したテナントへ合図を出す', async () => {
    expect(await run()).toEqual({ id: 's1' })
    expect(recorderFetch).toHaveBeenCalledTimes(1)
    const [url, init] = recorderFetch.mock.calls[0] as [string, { method: string, headers: Record<string, string> }]
    expect(new URL(url).pathname).toBe('/tenants/t1/timecard-notify')
    expect(init).toEqual({ method: 'POST', headers: { Authorization: SECRET } })
  })

  it('★ dev 端末の書き込みは dev 側の合図にする', async () => {
    claims = { active: true, tenant_id: 't1', dev_device: true }
    await run({ bearer: DEV_DEVICE_JWT })
    expect((recorderFetch.mock.calls[0] as [string, { headers: unknown }])[1].headers)
      .toEqual({ 'Authorization': SECRET, 'X-Device-Dev': '1' })
  })

  it.each([
    ['cookie がある → cookie', DEVICE_JWT, BROWSER_JWT],
    ['dev の Bearer → Bearer', DEV_DEVICE_JWT, DEV_DEVICE_JWT],
  ])('introspect するのは実際に送ったトークン: %s', async (_name, bearer, expected) => {
    await run({ cookie: `${AUTH_COOKIE_NAME}=${BROWSER_JWT}`, bearer })
    const [, init] = authWorkerFetch.mock.calls[1] as [string, { body: string }]
    expect(JSON.parse(init.body).token).toBe(expected)
  })

  it.each([
    ['読み取り', { method: 'GET' }],
    ['対象外の口', { path: 'tenko/schedules/x' }],
    ['recorder の binding が無い', { recorder: false }],
  ])('%s では出さない', async (_name, opts) => {
    await run(opts)
    expect(waits).toEqual([])
    expect(recorderFetch).not.toHaveBeenCalled()
  })

  it('書き込みが失敗したら出さない', async () => {
    writeStatus = 409
    await run()
    expect(waits).toEqual([])
  })

  it('トークンが無効なら出さない', async () => {
    claims = { active: false }
    await run()
    expect(recorderFetch).not.toHaveBeenCalled()
  })

  it('★ 合図に失敗しても書き込みの応答は変わらない', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    recorderFetch.mockResolvedValue(new Response(null, { status: 503 }))
    expect(await run()).toEqual({ id: 's1' })
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })
})
