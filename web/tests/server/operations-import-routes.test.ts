// 点呼簿の「運行を取り込む」の口 (`server/api/dtako/operations-import*`) が、誰を通し、relay へ何を送るか (Refs ippoan/alc-app#1214)
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import {
  createError, createEvent, defineEventHandler, getHeader, getRequestURL, getResponseHeader, getResponseStatus, setResponseHeader, type H3Event,
} from 'h3'
import {
  OPERATIONS_IMPORT_PATH, OPERATIONS_IMPORT_ROLES, OPERATIONS_IMPORT_STATUS_PATH, buildRelayPostForward, buildRelayStatusForward, decideOperationsImportAccess, parseReadDate,
} from '../../server/utils/operations-import'

const SECRET = 'test-internal-shared-secret-32!!'
const SEAT = { active: true, tenant_id: 't1', role: 'device-tenko-manager', sub: 'alarm:0123456789abcdef' }
const ADMIN = { active: true, tenant_id: 't1', role: 'admin', sub: 'u1' }

type Handler = (event: H3Event) => Promise<unknown>
let start: Handler
let status: Handler
let claims: unknown
const relayFetch = vi.fn()
/** 結び付いた社員を引く口 (`/alc-proxy/api/bp-notify/me`) の応答 */
const linkedFetch = vi.fn()
const readBody = vi.fn()

beforeAll(async () => {
  for (const [name, fn] of Object.entries({ defineEventHandler, createError, getHeader, getRequestURL, setResponseHeader, readBody })) vi.stubGlobal(name, fn)
  start = (await import('../../server/api/dtako/operations-import.post')).default as unknown as Handler
  status = (await import('../../server/api/dtako/operations-import-status.get')).default as unknown as Handler
})
afterAll(() => vi.unstubAllGlobals())

beforeEach(() => {
  // 2026-12-21 12:00 JST
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-21T03:00:00Z'))
  claims = SEAT
  readBody.mockReset().mockResolvedValue({ read_date: '2026-12-21' })
  relayFetch.mockReset().mockImplementation(async () => Response.json({ queued: ['27324455'] }, { status: 202 }))
  linkedFetch.mockReset().mockImplementation(async () => Response.json({ employee: null }))
})
afterEach(() => vi.useRealTimers())

function event(env: Record<string, unknown> = {}): H3Event {
  const req = new IncomingMessage(new Socket())
  req.method = 'POST'
  req.url = '/api/dtako/operations-import'
  req.headers = { host: 'alc.example.test', authorization: 'Bearer t' }
  const e = createEvent(req, new ServerResponse(req))
  e.context.cloudflare = { env: {
    INTERNAL_SHARED_SECRET: SECRET,
    AUTH_WORKER: { fetch: async (url: string, init: RequestInit) =>
      new URL(url).pathname === '/auth/introspect' ? new Response(JSON.stringify(claims)) : linkedFetch(url, init) },
    RECORDER: { fetch: vi.fn() },
    SCRAPER_RELAY: { fetch: relayFetch },
    ...env,
  } }
  return e
}

describe('decideOperationsImportAccess', () => {
  it('role だけで通すのは管理者と運行管理者席の鍵', () => {
    expect([...OPERATIONS_IMPORT_ROLES]).toEqual(['admin', 'device-tenko-manager'])
    expect(decideOperationsImportAccess(SEAT)).toEqual({ ok: true, tenantId: 't1' })
    expect(decideOperationsImportAccess({ ...ADMIN, tenant_id: 't9' })).toEqual({ ok: true, tenantId: 't9' })
  })

  it.each([
    [{ active: false, tenant_id: 't1', role: 'admin' }, 401],
    [{ active: true, role: 'admin' }, 401],
    [{ ...SEAT, role: 'device-kiosk' }, 403],
    [{ ...SEAT, role: 'viewer' }, 403],
    [{ active: true, tenant_id: 't1' }, 403],
  ])('%o → %i', (c, s) => {
    expect(decideOperationsImportAccess(c)).toMatchObject({ ok: false, status: s })
  })
})

describe('parseReadDate (JST の今日まで)', () => {
  it.each([
    ['2026-12-21', '2026-12-21'],
    ['2026-12-01', '2026-12-01'],
    ['2024-02-29', '2024-02-29'],
    ['2026-12-22', null], // 明日
    ['2026-02-30', null], // 無い日
    ['2026-13-01', null],
    ['2026-1-1', null],
    ['2026-12-21T00:00', null],
    [20261221, null],
    [undefined, null],
  ])('%o → %o', (v, want) => {
    expect(parseReadDate(v, new Date('2026-12-21T03:00:00Z'))).toBe(want)
  })

  it('★ UTC 15:00 で JST の日付が変わる (その前は 12-21 が上限、その後は 12-22 も通る)', () => {
    expect(parseReadDate('2026-12-22', new Date('2026-12-21T14:59:59Z'))).toBeNull()
    expect(parseReadDate('2026-12-22', new Date('2026-12-21T15:00:00Z'))).toBe('2026-12-22')
  })

  it('既定は今の時刻', () => {
    expect(parseReadDate('2026-12-21')).toBe('2026-12-21')
    expect(parseReadDate('2026-12-22')).toBeNull()
  })
})

describe('forward', () => {
  it('取り込み: POST /kintai-relay/dtako-alc-upload-recent に secret と {tenant_id, read_date} だけ', () => {
    const { url, init } = buildRelayPostForward(OPERATIONS_IMPORT_PATH, { sharedSecret: SECRET, tenantId: 't1' }, { read_date: '2026-12-20' })
    expect(url).toBe('https://scraper-relay.internal/kintai-relay/dtako-alc-upload-recent')
    expect(init).toEqual({
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Alc-Proxy-Secret': SECRET },
      body: JSON.stringify({ tenant_id: 't1', read_date: '2026-12-20' }),
    })
  })

  it('進み具合: GET /kintai-relay/dtako-alc-upload-recent-status?tenant_id=…', () => {
    const { url, init } = buildRelayStatusForward(OPERATIONS_IMPORT_STATUS_PATH, { sharedSecret: SECRET, tenantId: 't 1' })
    expect(url).toBe('https://scraper-relay.internal/kintai-relay/dtako-alc-upload-recent-status?tenant_id=t+1')
    expect(init).toEqual({ method: 'GET', headers: { 'X-Alc-Proxy-Secret': SECRET } })
  })
})

describe('誰を通すか', () => {
  it.each([
    ['無効な token', { active: false }, 401],
    ['tenant が無い', { active: true, role: 'admin' }, 401],
    ['キオスクの鍵', { ...SEAT, role: 'device-kiosk' }, 403],
    ['測定台の鍵', { ...SEAT, role: 'device-bp-station' }, 403],
    ['role が無い', { active: true, tenant_id: 't1' }, 403],
  ])('★ %s → %i (relay へ送らない・社員を引かない)', async (_n, c, statusCode) => {
    claims = c
    await expect(start(event())).rejects.toMatchObject({ statusCode })
    await expect(status(event())).rejects.toMatchObject({ statusCode })
    expect(relayFetch).not.toHaveBeenCalled()
    expect(linkedFetch).not.toHaveBeenCalled()
  })

  it('★ token が無い → 401', async () => {
    const e = event()
    e.node.req.headers.authorization = undefined
    await expect(start(e)).rejects.toMatchObject({ statusCode: 401 })
    expect(relayFetch).not.toHaveBeenCalled()
  })

  it('SCRAPER_RELAY が無い → 503 (introspect もしない)', async () => {
    await expect(start(event({ SCRAPER_RELAY: undefined }))).rejects.toMatchObject({ statusCode: 503, statusMessage: 'binding が未設定です' })
  })

  it.each([['運行管理者席の鍵', SEAT], ['管理者', ADMIN]])('★ %s は通す。tenant は introspect の値', async (_n, c) => {
    claims = { ...c, tenant_id: 'tenant-9' }
    await start(event())
    expect(JSON.parse(relayFetch.mock.calls[0]![1].body)).toEqual({ tenant_id: 'tenant-9', read_date: '2026-12-21' })
    expect(linkedFetch).not.toHaveBeenCalled()
  })

  it('★ LINE WORKS でログインした運行管理者 (viewer + 結び付いた社員が manager) は通す', async () => {
    claims = { ...ADMIN, role: 'viewer' }
    linkedFetch.mockImplementation(async () => Response.json({ employee: { id: 'e1', role: ['driver', 'manager'] } }))
    await start(event())
    expect(new URL(linkedFetch.mock.calls[0]![0]).pathname).toBe('/alc-proxy/api/bp-notify/me')
    expect(JSON.parse(relayFetch.mock.calls[0]![1].body)).toEqual({ tenant_id: 't1', read_date: '2026-12-21' })
  })

  it('★ viewer で結び付いた社員が乗務員だけ → 403。ログインし直しを伝える', async () => {
    claims = { ...ADMIN, role: 'viewer' }
    linkedFetch.mockImplementation(async () => Response.json({ employee: { id: 'e1', role: ['driver'] } }))
    await expect(status(event())).rejects.toMatchObject({ statusCode: 403, message: expect.stringContaining('LINE WORKS でログインし直してください') })
    expect(relayFetch).not.toHaveBeenCalled()
  })
})

describe('取り込み (POST)', () => {
  it('★ relay の 202 と本文をそのまま返す。secret と読取日を送る', async () => {
    const e = event()
    expect(await start(e)).toBe('{"queued":["27324455"]}')
    expect(getResponseStatus(e)).toBe(202)
    expect(getResponseHeader(e, 'Content-Type')).toBe('application/json')
    expect(getResponseHeader(e, 'Cache-Control')).toBe('no-store')
    const [url, init] = relayFetch.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://scraper-relay.internal/kintai-relay/dtako-alc-upload-recent')
    expect((init.headers as Record<string, string>)['X-Alc-Proxy-Secret']).toBe(SECRET)
  })

  it.each([
    [404, '{"error":"no accounts"}'],
    [502, '{"error":"upstream"}'],
  ])('★ relay の %i を素通しする', async (code, text) => {
    relayFetch.mockImplementation(async () => new Response(text, { status: code }))
    const e = event()
    expect(await start(e)).toBe(text)
    expect(getResponseStatus(e)).toBe(code)
  })

  it.each([
    ['明日', { read_date: '2026-12-22' }],
    ['形が違う', { read_date: '12/21' }],
    ['無い', {}],
    ['body が無い', undefined],
  ])('★ 読取日が %s → 400 (relay へ送らない)', async (_n, body) => {
    readBody.mockResolvedValue(body)
    await expect(start(event())).rejects.toMatchObject({ statusCode: 400 })
    expect(relayFetch).not.toHaveBeenCalled()
  })

  it('body を読めない → 400', async () => {
    readBody.mockRejectedValue(new Error('bad json'))
    await expect(start(event())).rejects.toMatchObject({ statusCode: 400 })
  })

  it('★ body の tenant_id は読まない', async () => {
    readBody.mockResolvedValue({ read_date: '2026-12-20', tenant_id: 'other' })
    await start(event())
    expect(JSON.parse(relayFetch.mock.calls[0]![1].body)).toEqual({ tenant_id: 't1', read_date: '2026-12-20' })
  })
})

describe('進み具合 (GET)', () => {
  it('★ relay の応答をそのまま返す。tenant は introspect の値', async () => {
    const body = { results: [{ comp_id: '27324455', read_date: '2026-12-21', finished_at: null }] }
    relayFetch.mockImplementation(async () => Response.json(body))
    const e = event()
    expect(JSON.parse(await status(e) as string)).toEqual(body)
    expect(getResponseStatus(e)).toBe(200)
    expect(getResponseHeader(e, 'Cache-Control')).toBe('no-store')
    const [url, init] = relayFetch.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://scraper-relay.internal/kintai-relay/dtako-alc-upload-recent-status?tenant_id=t1')
    expect(init).toEqual({ method: 'GET', headers: { 'X-Alc-Proxy-Secret': SECRET } })
    expect(readBody).not.toHaveBeenCalled()
  })

  it('★ relay の 500 を素通しする', async () => {
    relayFetch.mockImplementation(async () => new Response('x', { status: 500 }))
    const e = event()
    expect(await status(e)).toBe('x')
    expect(getResponseStatus(e)).toBe(500)
  })
})
