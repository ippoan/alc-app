// `/api/device-printers` (管理画面「プリンター」。Refs ippoan/alc-app#1191) が、誰を通し、auth-worker へ何を送るかを固定する。
// - admin だけ (書き込みは dev ログインの token も 403)
// - 一覧は同じ JWT を cookie に載せて `/device/setup/alarm-keys` を叩く。用途 kiosk の失効していない鍵だけ・printer 付き
// - 保存は shared secret + introspect の tenant_id で `/internal/alarm-keys/printer` を叩く (cookie 版は Origin 検査で 403)。
//   200 は本文そのまま、400 / 404 / 409 は status と error、それ以外は 502
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import {
  createError, createEvent, defineEventHandler, getHeader, getRequestURL, getResponseHeader,
  getResponseStatus, setResponseHeader, type H3Event,
} from 'h3'
import { fingerprintOfDeviceId, parsePrinterKeys } from '../../server/utils/cam-host-keys'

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
let upstream: { body: string, status: number }
let body: unknown

beforeAll(async () => {
  vi.stubGlobal('defineEventHandler', defineEventHandler)
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('getHeader', getHeader)
  vi.stubGlobal('getRequestURL', getRequestURL)
  vi.stubGlobal('setResponseHeader', setResponseHeader)
  vi.stubGlobal('readBody', async () => body)
  getRoute = (await import('../../server/api/device-printers.get')).default as unknown as Handler
  postRoute = (await import('../../server/api/device-printers.post')).default as unknown as Handler
})
afterAll(() => {
  vi.unstubAllGlobals()
})

beforeEach(() => {
  introspect = { claims: ADMIN_CLAIMS }
  body = { device_id: 'alarm:fp1', printer: '192.168.1.20', sides: 'two-sided-long-edge' }
  upstream = { status: 200, body: JSON.stringify({ keys: [
    { sub: 'alarm:fp1', label: '本社', usage: 'kiosk', printer: '192.168.1.20:631', printer_sides: 'two-sided-short-edge', printer_fit: false, printer_auto: true, printer_protocol: 'lpr' },
    { sub: 'alarm:fp2', label: null, usage: 'kiosk', printer_sides: 'bogus', printer_fit: 'x', printer_auto: 'true', printer_protocol: 'smb' },
    { sub: 'alarm:fp3', label: '外した', usage: 'kiosk', revoked_at: 1, printer: '10.0.0.1:631' },
    { sub: 'alarm:fp4', label: '席', usage: 'tenko-manager', printer: '10.0.0.2:631' },
  ] }) }
  authWorkerFetch = vi.fn(async (url: string) => {
    if (new URL(url).pathname === '/auth/introspect') return new Response(JSON.stringify(introspect.claims), { status: 200 })
    return new Response(upstream.body, { status: upstream.status })
  })
})

function event(method: string, bearer: string | null = ADMIN_JWT): H3Event {
  const req = new IncomingMessage(new Socket())
  req.method = method
  req.url = '/api/device-printers'
  req.headers.host = 'alc.example.test'
  if (bearer) req.headers.authorization = `Bearer ${bearer}`
  const ev = createEvent(req, new ServerResponse(req))
  ev.context.cloudflare = {
    env: { INTERNAL_SHARED_SECRET: SECRET, AUTH_WORKER: { fetch: authWorkerFetch }, RECORDER: { fetch: vi.fn() } },
  }
  return ev
}
const upstreamCall = () => authWorkerFetch.mock.calls.find(([u]) => new URL(u as string).pathname !== '/auth/introspect') as [string, RequestInit] | undefined

describe('GET /api/device-printers', () => {
  it('★ admin → cookie で鍵の一覧を引き、kiosk の失効していない鍵だけを printer 付きで返す', async () => {
    const ev = event('GET')
    expect(await getRoute(ev)).toEqual({ devices: [
      { device_id: 'alarm:fp1', label: '本社', printer: '192.168.1.20:631', sides: 'two-sided-short-edge', fit: false, auto: true, protocol: 'lpr' },
      { device_id: 'alarm:fp2', label: null, printer: null, sides: 'one-sided', fit: true, auto: false, protocol: 'ipp' },
    ] })
    const [url, init] = upstreamCall()!
    expect(new URL(url).pathname).toBe('/device/setup/alarm-keys')
    expect(init).toEqual({ method: 'GET', headers: { Cookie: `logi_auth_token=${ADMIN_JWT}` } })
    expect(getResponseHeader(ev, 'Cache-Control')).toBe('no-store')
  })
  it('token が無効は 401、admin でなければ 403 (一覧は引かない)', async () => {
    introspect = { claims: { active: false } }
    await expect(getRoute(event('GET'))).rejects.toMatchObject({ statusCode: 401 })
    introspect = { claims: { ...ADMIN_CLAIMS, role: 'viewer' } }
    await expect(getRoute(event('GET'))).rejects.toMatchObject({ statusCode: 403, statusMessage: '管理者のみ参照できます' })
    expect(upstreamCall()).toBeUndefined()
  })
  it('一覧の失敗は status と本文をそのまま返す', async () => {
    upstream = { status: 401, body: '{"error":"unauthorized"}' }
    const ev = event('GET')
    expect(await getRoute(ev)).toBe('{"error":"unauthorized"}')
    expect(getResponseStatus(ev)).toBe(401)
  })
})

describe('POST /api/device-printers', () => {
  it('★ admin → shared secret と introspect の tenant_id で internal の口へ送り、200 は本文をそのまま返す', async () => {
    upstream = { status: 200, body: '{"ok":true,"printer":"192.168.1.20:631"}' }
    body = { device_id: 'alarm:fp1', printer: '192.168.1.20', sides: 'two-sided-long-edge', fit: false, auto: true, protocol: 'lpr', tenant_id: 'other' }
    const ev = event('POST')
    expect(await postRoute(ev)).toBe('{"ok":true,"printer":"192.168.1.20:631"}')
    expect(getResponseStatus(ev)).toBe(200)
    expect(getResponseHeader(ev, 'Cache-Control')).toBe('no-store')
    const [url, init] = upstreamCall()!
    expect(url).toBe('https://auth-worker.internal/internal/alarm-keys/printer')
    expect(init.method).toBe('POST')
    expect(init.headers).toEqual({ 'Authorization': SECRET, 'Content-Type': 'application/json' })
    expect(JSON.parse(init.body as string)).toEqual({ tenant_id: 't1', fingerprint: 'fp1', printer: '192.168.1.20', sides: 'two-sided-long-edge', fit: false, auto: true, protocol: 'lpr' })
  })
  it('400 / 404 / 409 は status と error をそのまま返す (error が無ければ既定値)', async () => {
    const cases: Array<[number, string, string]> = [
      [400, '{"error":"invalid_printer"}', 'invalid_printer'],
      [400, '{"error":"invalid_sides"}', 'invalid_sides'],
      [400, '{"error":"invalid_fit"}', 'invalid_fit'],
      [400, '{"error":"invalid_auto"}', 'invalid_auto'],
      [400, '{"error":"invalid_protocol"}', 'invalid_protocol'],
      [404, '{"error":"not_found"}', 'not_found'],
      [409, '{"error":"revoked"}', 'revoked'],
      [400, 'not json', 'bad_request'],
      [404, '{}', 'not_found'],
      [409, '{"error":1}', 'conflict'],
    ]
    for (const [status, text, error] of cases) {
      upstream = { status, body: text }
      const ev = event('POST')
      expect(await postRoute(ev)).toEqual({ error })
      expect(getResponseStatus(ev)).toBe(status)
    }
  })
  it('それ以外の status・届かない → 502', async () => {
    upstream = { status: 403, body: '{"error":"bad_origin"}' }
    await expect(postRoute(event('POST'))).rejects.toMatchObject({ statusCode: 502, statusMessage: 'プリンターを保存できませんでした' })
    upstream = { status: 500, body: '' }
    await expect(postRoute(event('POST'))).rejects.toMatchObject({ statusCode: 502 })
    authWorkerFetch.mockImplementation(async (url: string) => {
      if (new URL(url).pathname === '/auth/introspect') return new Response(JSON.stringify(introspect.claims), { status: 200 })
      throw new Error('down')
    })
    await expect(postRoute(event('POST'))).rejects.toMatchObject({ statusCode: 502 })
  })
  it('printer の null と空文字は外す (null で送る)。sides・fit・auto・protocol を省けば送らない', async () => {
    for (const printer of [null, '']) {
      authWorkerFetch.mockClear()
      body = { device_id: 'alarm:fp1', printer }
      upstream = { status: 200, body: '{"ok":true}' }
      expect(await postRoute(event('POST'))).toBe('{"ok":true}')
      expect(JSON.parse(upstreamCall()![1].body as string)).toEqual({ tenant_id: 't1', fingerprint: 'fp1', printer: null })
    }
  })
  it('admin でない・dev ログイン・device_id / printer の形が違う → 送らない', async () => {
    introspect = { claims: { active: false } }
    await expect(postRoute(event('POST'))).rejects.toMatchObject({ statusCode: 401 })
    introspect = { claims: { ...ADMIN_CLAIMS, role: 'viewer' } }
    await expect(postRoute(event('POST'))).rejects.toMatchObject({ statusCode: 403, statusMessage: 'プリンターの設定は管理者のみ変更できます' })
    introspect = { claims: ADMIN_CLAIMS }
    await expect(postRoute(event('POST', DEV_LOGIN_JWT))).rejects.toMatchObject({ statusCode: 403, statusMessage: 'dev_token_write_forbidden' })
    body = { device_id: 'cores3-1', printer: null }
    await expect(postRoute(event('POST'))).rejects.toMatchObject({ statusCode: 400 })
    body = { device_id: 'alarm:fp1', printer: 5 }
    await expect(postRoute(event('POST'))).rejects.toMatchObject({ statusCode: 400 })
    body = { device_id: 'alarm:fp1', printer: null, sides: 2 }
    await expect(postRoute(event('POST'))).rejects.toMatchObject({ statusCode: 400 })
    body = { device_id: 'alarm:fp1', printer: null, fit: 'true' }
    await expect(postRoute(event('POST'))).rejects.toMatchObject({ statusCode: 400, statusMessage: 'fit は真偽値です' })
    body = { device_id: 'alarm:fp1', printer: null, auto: 1 }
    await expect(postRoute(event('POST'))).rejects.toMatchObject({ statusCode: 400, statusMessage: 'auto は真偽値です' })
    body = { device_id: 'alarm:fp1', printer: null, protocol: 1 }
    await expect(postRoute(event('POST'))).rejects.toMatchObject({ statusCode: 400, statusMessage: 'protocol は文字列です' })
    body = undefined
    await expect(postRoute(event('POST'))).rejects.toMatchObject({ statusCode: 400 })
    expect(upstreamCall()).toBeUndefined()
  })
})

describe('純関数', () => {
  it('fingerprintOfDeviceId', () => {
    expect(fingerprintOfDeviceId('alarm:abc_1-2')).toBe('abc_1-2')
    expect(fingerprintOfDeviceId('alarm:')).toBeNull()
    expect(fingerprintOfDeviceId('alarm:a/b')).toBeNull()
    expect(fingerprintOfDeviceId('alarm-abc')).toBeNull()
    expect(fingerprintOfDeviceId(1)).toBeNull()
  })
  it('parsePrinterKeys は形が違えば空・printer の空文字や null は未設定', () => {
    expect(parsePrinterKeys(null)).toEqual([])
    expect(parsePrinterKeys({ keys: [null, { sub: 'alarm:a', usage: 'kiosk', printer: '' }, { sub: 'alarm:b', usage: 'kiosk', printer: null }] }))
      .toEqual([{ device_id: 'alarm:a', label: null, printer: null, sides: 'one-sided', fit: true, auto: false, protocol: 'ipp' }, { device_id: 'alarm:b', label: null, printer: null, sides: 'one-sided', fit: true, auto: false, protocol: 'ipp' }])
  })
})
