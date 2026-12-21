// `POST /api/printers/remote-print` (管理画面「プリンター」の「拠点 PC で刷る」。Refs ippoan/alc-app#1191) が、
// 誰を通し、recorder へ何を送るかを固定する。
// - admin だけ (dev ログインの token は 403)
// - recorder `POST /tenants/<introspect の tenant>/kiosk-command` に `{device_id: "alarm-<指紋>", op: "print_doc", args}`
//   (op は固定、宛先は 1 台だけ)。recorder の status と本文をそのまま返す (購読 0 本は 404)
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import {
  createError, createEvent, defineEventHandler, getHeader, getRequestURL, getResponseHeader,
  getResponseStatus, setResponseHeader, type H3Event,
} from 'h3'
import { parseRemotePrintBody, REMOTE_PRINT_OP } from '../../server/utils/firmware-relay'

const SECRET = 'test-internal-shared-secret-32!!'
const ADMIN_CLAIMS = { active: true, tenant_id: 't1', role: 'admin', sub: 'u1' }
function jwt(payload: Record<string, unknown>): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
  return `${b64({ alg: 'none' })}.${b64(payload)}.sig`
}
const ADMIN_JWT = jwt({ sub: 'u1', role: 'admin' })
const DEV_LOGIN_JWT = jwt({ sub: 'u1', role: 'admin', token_kind: 'dev' })

type Handler = (event: H3Event) => Promise<unknown>
let route: Handler
let infoRoute: Handler
let authWorkerFetch: ReturnType<typeof vi.fn>
let recorderFetch: ReturnType<typeof vi.fn>
let introspect: { claims: unknown }
let body: unknown

beforeAll(async () => {
  vi.stubGlobal('defineEventHandler', defineEventHandler)
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('getHeader', getHeader)
  vi.stubGlobal('getRequestURL', getRequestURL)
  vi.stubGlobal('setResponseHeader', setResponseHeader)
  vi.stubGlobal('readBody', async () => body)
  route = (await import('../../server/api/printers/remote-print.post')).default as unknown as Handler
  infoRoute = (await import('../../server/api/printers/printer-info.post')).default as unknown as Handler
})
afterAll(() => {
  vi.unstubAllGlobals()
})

beforeEach(() => {
  introspect = { claims: ADMIN_CLAIMS }
  body = { device_id: 'alarm:abcdef0123456789', unko_no: '123', kind: 'etc', label: '佐賀100あ1', tenant_id: 'other' }
  authWorkerFetch = vi.fn(async () => new Response(JSON.stringify(introspect.claims), { status: 200 }))
  recorderFetch = vi.fn(async () => new Response('{"id":"cmd1"}', { status: 200 }))
})

function event(bearer: string | null = ADMIN_JWT): H3Event {
  const req = new IncomingMessage(new Socket())
  req.method = 'POST'
  req.url = '/api/printers/remote-print'
  req.headers.host = 'alc.example.test'
  if (bearer) req.headers.authorization = `Bearer ${bearer}`
  const ev = createEvent(req, new ServerResponse(req))
  ev.context.cloudflare = {
    env: { INTERNAL_SHARED_SECRET: SECRET, AUTH_WORKER: { fetch: authWorkerFetch }, RECORDER: { fetch: recorderFetch } },
  }
  return ev
}

describe('POST /api/printers/remote-print', () => {
  it('★ admin → introspect の tenant で recorder へ print_doc を 1 台宛てに送り、本文をそのまま返す', async () => {
    const ev = event()
    expect(await route(ev)).toBe('{"id":"cmd1"}')
    expect(getResponseStatus(ev)).toBe(200)
    expect(getResponseHeader(ev, 'Cache-Control')).toBe('no-store')
    const [url, init] = recorderFetch.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://alc-recorder.internal/tenants/t1/kiosk-command')
    expect(init.headers).toEqual({ 'Authorization': SECRET, 'Content-Type': 'application/json' })
    expect(JSON.parse(init.body as string)).toEqual({
      device_id: 'alarm-abcdef0123456789', op: 'print_doc', args: { unko_no: '123', kind: 'etc', label: '佐賀100あ1' },
    })
  })
  it('購読 0 本の 404 は status ごと返す', async () => {
    recorderFetch.mockResolvedValueOnce(new Response('{"error":"no_subscribers"}', { status: 404 }))
    const ev = event()
    expect(await route(ev)).toBe('{"error":"no_subscribers"}')
    expect(getResponseStatus(ev)).toBe(404)
  })
  it('admin でない・dev ログイン・body の形が違う → 送らない', async () => {
    introspect = { claims: { active: false } }
    await expect(route(event())).rejects.toMatchObject({ statusCode: 401 })
    introspect = { claims: { ...ADMIN_CLAIMS, role: 'viewer' } }
    await expect(route(event())).rejects.toMatchObject({ statusCode: 403, statusMessage: '遠隔印刷は管理者のみ実行できます' })
    introspect = { claims: ADMIN_CLAIMS }
    await expect(route(event(DEV_LOGIN_JWT))).rejects.toMatchObject({ statusCode: 403, statusMessage: 'dev_token_write_forbidden' })
    body = { device_id: '*', unko_no: '1', kind: 'etc' }
    await expect(route(event())).rejects.toMatchObject({ statusCode: 400, statusMessage: '端末を 1 台選んでください' })
    expect(recorderFetch).not.toHaveBeenCalled()
  })
})

describe('POST /api/printers/printer-info (機種を調べる)', () => {
  it('★ admin → introspect の tenant で recorder へ printer_info を 1 台宛てに送る (args は空・宛先は運ばない)', async () => {
    body = { device_id: 'alarm:abcdef0123456789', printer: '192.0.2.1', op: 'print_doc', tenant_id: 'other' }
    const ev = event()
    expect(await infoRoute(ev)).toBe('{"id":"cmd1"}')
    expect(getResponseStatus(ev)).toBe(200)
    expect(getResponseHeader(ev, 'Cache-Control')).toBe('no-store')
    const [url, init] = recorderFetch.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://alc-recorder.internal/tenants/t1/kiosk-command')
    expect(init.headers).toEqual({ 'Authorization': SECRET, 'Content-Type': 'application/json' })
    expect(JSON.parse(init.body as string)).toEqual({ device_id: 'alarm-abcdef0123456789', op: 'printer_info', args: {} })
  })
  it('購読 0 本の 404 は status ごと返す', async () => {
    recorderFetch.mockResolvedValueOnce(new Response('{"error":"no_subscribers"}', { status: 404 }))
    const ev = event()
    expect(await infoRoute(ev)).toBe('{"error":"no_subscribers"}')
    expect(getResponseStatus(ev)).toBe(404)
  })
  it('admin でない・dev ログイン・端末が 1 台でない → 送らない', async () => {
    introspect = { claims: { active: false } }
    await expect(infoRoute(event())).rejects.toMatchObject({ statusCode: 401 })
    introspect = { claims: { ...ADMIN_CLAIMS, role: 'viewer' } }
    await expect(infoRoute(event())).rejects.toMatchObject({ statusCode: 403, statusMessage: 'プリンターの機種は管理者のみ調べられます' })
    introspect = { claims: ADMIN_CLAIMS }
    await expect(infoRoute(event(DEV_LOGIN_JWT))).rejects.toMatchObject({ statusCode: 403, statusMessage: 'dev_token_write_forbidden' })
    body = { device_id: '*' }
    await expect(infoRoute(event())).rejects.toMatchObject({ statusCode: 400, statusMessage: '端末を 1 台選んでください' })
    body = undefined
    await expect(infoRoute(event())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'body がありません' })
    expect(recorderFetch).not.toHaveBeenCalled()
  })
})

describe('parseRemotePrintBody', () => {
  it('★ 端末 1 台 (alarm:<16 hex>)・数字の unko_no・daily/etc・40 字までの label。label は省略できる', () => {
    expect(REMOTE_PRINT_OP).toBe('print_doc')
    expect(parseRemotePrintBody({ device_id: 'alarm:abcdef0123456789', unko_no: '9', kind: 'daily' }))
      .toEqual({ ok: true, deviceId: 'alarm-abcdef0123456789', args: { unko_no: '9', kind: 'daily' } })
    // theearth の運行NO は 22 桁。上限は 32 桁 (alc-dtako-worker・auth-worker と同じ)
    for (const unko_no of ['2612131033340000000264', '9'.repeat(32)]) {
      expect(parseRemotePrintBody({ device_id: 'alarm:abcdef0123456789', unko_no, kind: 'etc' })).toMatchObject({ ok: true, args: { unko_no } })
    }
    for (const [b, message] of [
      [null, 'body がありません'],
      [[], 'body がありません'],
      [{ device_id: 'alarm:abc', unko_no: '1', kind: 'etc' }, '端末を 1 台選んでください'],
      [{ device_id: 3, unko_no: '1', kind: 'etc' }, '端末を 1 台選んでください'],
      [{ device_id: 'alarm:abcdef0123456789', unko_no: '1a', kind: 'etc' }, 'unko_no は数字です'],
      [{ device_id: 'alarm:abcdef0123456789', unko_no: 1, kind: 'etc' }, 'unko_no は数字です'],
      [{ device_id: 'alarm:abcdef0123456789', unko_no: '9'.repeat(33), kind: 'etc' }, 'unko_no は数字です'],
      [{ device_id: 'alarm:abcdef0123456789', unko_no: '1', kind: 'x' }, 'kind は daily か etc です'],
      [{ device_id: 'alarm:abcdef0123456789', unko_no: '1', kind: 'etc', label: 1 }, 'label は 40 字までの文字列です'],
      [{ device_id: 'alarm:abcdef0123456789', unko_no: '1', kind: 'etc', label: 'x'.repeat(41) }, 'label は 40 字までの文字列です'],
    ] as const) {
      expect(parseRemotePrintBody(b)).toEqual({ ok: false, message })
    }
  })
})
