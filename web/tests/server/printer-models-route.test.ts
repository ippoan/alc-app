// `/api/printer-models` (管理画面「プリンター」の機種ごとの共有設定。Refs ippoan/alc-app#1191) が、誰を通し、auth-worker へ何を送るかを固定する。
// - admin だけ (書き込みは dev ログインの token も 403)
// - tenant_id は introspect の値だけ (query・body の tenant_id は使わない)。shared secret で `/internal/printer-models` を叩く
// - 値は形だけ見る (中身の判定は auth-worker)。200 は本文そのまま、400 は status と error、それ以外は 502
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import {
  createError, createEvent, defineEventHandler, getHeader, getRequestURL, getResponseHeader,
  getResponseStatus, setResponseHeader, type H3Event,
} from 'h3'
import { isPrinterModel } from '../../server/utils/firmware-relay'

const SECRET = 'test-internal-shared-secret-32!!'
const ADMIN_CLAIMS = { active: true, tenant_id: 't1', role: 'admin', sub: 'u1' }
function jwt(payload: Record<string, unknown>): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
  return `${b64({ alg: 'none' })}.${b64(payload)}.sig`
}
const ADMIN_JWT = jwt({ sub: 'u1', role: 'admin' })
const DEV_LOGIN_JWT = jwt({ sub: 'u1', role: 'admin', token_kind: 'dev' })

type Handler = (event: H3Event) => Promise<unknown>
let getRoute: Handler
let postRoute: Handler
let authWorkerFetch: ReturnType<typeof vi.fn>
let introspect: { claims: unknown }
let upstream: { body: string, status: number } | 'down'
let body: unknown

beforeAll(async () => {
  vi.stubGlobal('defineEventHandler', defineEventHandler)
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('getHeader', getHeader)
  vi.stubGlobal('getRequestURL', getRequestURL)
  vi.stubGlobal('setResponseHeader', setResponseHeader)
  vi.stubGlobal('readBody', async () => body)
  getRoute = (await import('../../server/api/printer-models.get')).default as unknown as Handler
  postRoute = (await import('../../server/api/printer-models.post')).default as unknown as Handler
})
afterAll(() => {
  vi.unstubAllGlobals()
})

const SETTING = { model: 'M 1', setting: { protocol: 'lpr', sides: 'one-sided', fit: false, updated_at: '2026-12-21T00:00:00Z' } }

beforeEach(() => {
  introspect = { claims: ADMIN_CLAIMS }
  body = { model: 'M 1', protocol: 'lpr', sides: 'one-sided', fit: false, tenant_id: 'other' }
  upstream = { status: 200, body: JSON.stringify(SETTING) }
  authWorkerFetch = vi.fn(async (url: string) => {
    if (new URL(url).pathname === '/auth/introspect') return new Response(JSON.stringify(introspect.claims), { status: 200 })
    if (upstream === 'down') throw new Error('unreachable')
    return new Response(upstream.body, { status: upstream.status })
  })
})

function event(method: string, query = '?model=M+1&tenant_id=other', bearer: string = ADMIN_JWT): H3Event {
  const req = new IncomingMessage(new Socket())
  req.method = method
  req.url = `/api/printer-models${method === 'GET' ? query : ''}`
  req.headers.host = 'alc.example.test'
  req.headers.authorization = `Bearer ${bearer}`
  const ev = createEvent(req, new ServerResponse(req))
  ev.context.cloudflare = {
    env: { INTERNAL_SHARED_SECRET: SECRET, AUTH_WORKER: { fetch: authWorkerFetch }, RECORDER: { fetch: vi.fn() } },
  }
  return ev
}
const upstreamCall = () => authWorkerFetch.mock.calls.find(([u]) => new URL(u as string).pathname !== '/auth/introspect') as [string, RequestInit] | undefined

describe('GET /api/printer-models', () => {
  it('★ admin → introspect の tenant と機種名で auth-worker を読み、本文をそのまま返す', async () => {
    const ev = event('GET')
    expect(await getRoute(ev)).toBe(JSON.stringify(SETTING))
    expect(getResponseHeader(ev, 'Cache-Control')).toBe('no-store')
    const [url, init] = upstreamCall()!
    expect(url).toBe('https://auth-worker.internal/internal/printer-models?tenant_id=t1&model=M+1')
    expect(init).toMatchObject({ method: 'GET', headers: { Authorization: SECRET } })
  })
  it('dev ログインの token でも読める。400 は status と error、それ以外の失敗は 502', async () => {
    expect(await getRoute(event('GET', undefined, DEV_LOGIN_JWT))).toBe(JSON.stringify(SETTING))
    upstream = { status: 400, body: '{"error":"invalid_model"}' }
    const ev = event('GET')
    expect(await getRoute(ev)).toEqual({ error: 'invalid_model' })
    expect(getResponseStatus(ev)).toBe(400)
    upstream = { status: 400, body: 'x' }
    expect(await getRoute(event('GET'))).toEqual({ error: 'bad_request' })
    upstream = { status: 500, body: 'boom' }
    await expect(getRoute(event('GET'))).rejects.toMatchObject({ statusCode: 502, statusMessage: 'プリンターの共有設定を読めませんでした' })
    upstream = 'down'
    await expect(getRoute(event('GET'))).rejects.toMatchObject({ statusCode: 502 })
  })
  it('admin でない・機種名が無い → 読まない', async () => {
    introspect = { claims: { active: false } }
    await expect(getRoute(event('GET'))).rejects.toMatchObject({ statusCode: 401 })
    introspect = { claims: { ...ADMIN_CLAIMS, role: 'viewer' } }
    await expect(getRoute(event('GET'))).rejects.toMatchObject({ statusCode: 403, statusMessage: '管理者のみ参照できます' })
    introspect = { claims: ADMIN_CLAIMS }
    for (const q of ['', '?model=', '?model=+', '?model=a&model=b', `?model=${'x'.repeat(201)}`]) {
      await expect(getRoute(event('GET', q))).rejects.toMatchObject({ statusCode: 400, statusMessage: 'model がありません' })
    }
    expect(upstreamCall()).toBeUndefined()
  })
})

describe('POST /api/printer-models', () => {
  it('★ admin → introspect の tenant で {tenant_id, model, protocol, sides, fit} を送る (body の tenant_id は使わない)', async () => {
    upstream = { status: 200, body: '{"ok":true}' }
    const ev = event('POST')
    expect(await postRoute(ev)).toBe('{"ok":true}')
    const [url, init] = upstreamCall()!
    expect(url).toBe('https://auth-worker.internal/internal/printer-models')
    expect(init).toMatchObject({ method: 'POST', headers: { 'Authorization': SECRET, 'Content-Type': 'application/json' } })
    expect(JSON.parse(init.body as string)).toEqual({ tenant_id: 't1', model: 'M 1', protocol: 'lpr', sides: 'one-sided', fit: false })
  })
  it('値の判定は auth-worker (400 はそのまま)', async () => {
    body = { model: 'M', protocol: 'smb', sides: 'x', fit: true }
    upstream = { status: 400, body: '{"error":"invalid_protocol"}' }
    const ev = event('POST')
    expect(await postRoute(ev)).toEqual({ error: 'invalid_protocol' })
    expect(getResponseStatus(ev)).toBe(400)
  })
  it('admin でない・dev ログイン・形が違う → 送らない', async () => {
    introspect = { claims: { ...ADMIN_CLAIMS, role: 'viewer' } }
    await expect(postRoute(event('POST'))).rejects.toMatchObject({ statusCode: 403, statusMessage: 'プリンターの設定は管理者のみ変更できます' })
    introspect = { claims: { active: false } }
    await expect(postRoute(event('POST'))).rejects.toMatchObject({ statusCode: 401 })
    introspect = { claims: ADMIN_CLAIMS }
    await expect(postRoute(event('POST', undefined, DEV_LOGIN_JWT))).rejects.toMatchObject({ statusCode: 403, statusMessage: 'dev_token_write_forbidden' })
    for (const b of [undefined, null, { protocol: 'ipp', sides: 'one-sided', fit: true }]) {
      body = b
      await expect(postRoute(event('POST'))).rejects.toMatchObject({ statusCode: 400, statusMessage: 'model がありません' })
    }
    for (const b of [{ model: 'M', protocol: 1, sides: 'one-sided', fit: true }, { model: 'M', protocol: 'ipp', sides: null, fit: true }, { model: 'M', protocol: 'ipp', sides: 'one-sided', fit: 'true' }]) {
      body = b
      await expect(postRoute(event('POST'))).rejects.toMatchObject({ statusCode: 400, statusMessage: 'protocol・sides は文字列、fit は真偽値です' })
    }
    expect(upstreamCall()).toBeUndefined()
  })
})

describe('isPrinterModel', () => {
  it('空でない 200 字までの文字列だけ', () => {
    expect(isPrinterModel('a')).toBe(true)
    expect(isPrinterModel('x'.repeat(200))).toBe(true)
    for (const v of ['', '  ', 'x'.repeat(201), 1, null, undefined, ['a']]) expect(isPrinterModel(v)).toBe(false)
  })
})
