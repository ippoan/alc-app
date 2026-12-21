// 点呼簿の「動態を取り直す」の口 (`server/api/dtako/vehicle-log-backfill*`) が、誰を通し、relay へ何を送るか (Refs ippoan/alc-app#1214)
// 通す人の決め方は「運行を取り込む」と同じ関数 (`operations-import-routes.test.ts` で細かく見ている)
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import {
  createError, createEvent, defineEventHandler, getHeader, getRequestURL, getResponseHeader, getResponseStatus, setResponseHeader, type H3Event,
} from 'h3'
import { VEHICLE_LOG_BACKFILL_PATH, VEHICLE_LOG_BACKFILL_STATUS_PATH, buildRelayPostForward, parseVehicleNo } from '../../server/utils/operations-import'

const SECRET = 'test-internal-shared-secret-32!!'
const SEAT = { active: true, tenant_id: 't1', role: 'device-tenko-manager', sub: 'alarm:0123456789abcdef' }
const ADMIN = { active: true, tenant_id: 't1', role: 'admin', sub: 'u1' }

type Handler = (event: H3Event) => Promise<unknown>
let start: Handler
let status: Handler
let claims: unknown
const relayFetch = vi.fn()
const linkedFetch = vi.fn()
const readBody = vi.fn()

beforeAll(async () => {
  for (const [name, fn] of Object.entries({ defineEventHandler, createError, getHeader, getRequestURL, setResponseHeader, readBody })) vi.stubGlobal(name, fn)
  start = (await import('../../server/api/dtako/vehicle-log-backfill.post')).default as unknown as Handler
  status = (await import('../../server/api/dtako/vehicle-log-backfill-status.get')).default as unknown as Handler
})
afterAll(() => vi.unstubAllGlobals())

beforeEach(() => {
  // 2026-12-21 12:00 JST
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-21T03:00:00Z'))
  claims = SEAT
  readBody.mockReset().mockResolvedValue({ read_date: '2026-12-21', vehicle_no: '13181' })
  relayFetch.mockReset().mockImplementation(async () => Response.json({ queued: ['27324455'] }, { status: 202 }))
  linkedFetch.mockReset().mockImplementation(async () => Response.json({ employee: null }))
})
afterEach(() => vi.useRealTimers())

function event(env: Record<string, unknown> = {}): H3Event {
  const req = new IncomingMessage(new Socket())
  req.method = 'POST'
  req.url = '/api/dtako/vehicle-log-backfill'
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

describe('parseVehicleNo (数字 1〜6 桁)', () => {
  it.each([
    ['1', '1'],
    ['372', '372'],
    ['13181', '13181'],
    ['999999', '999999'],
    ['1234567', null],
    ['', null],
    ['37 2', null],
    ['長崎100か372', null],
    ['-1', null],
    [372, null],
    [undefined, null],
  ])('%o → %o', (v, want) => {
    expect(parseVehicleNo(v)).toBe(want)
  })
})

it('forward: POST /kintai-relay/vehicle-log-backfill に secret と {tenant_id, read_date, vehicle_no} だけ', () => {
  const { url, init } = buildRelayPostForward(VEHICLE_LOG_BACKFILL_PATH, { sharedSecret: SECRET, tenantId: 't1' }, { read_date: '2026-12-20', vehicle_no: '372' })
  expect(url).toBe('https://scraper-relay.internal/kintai-relay/vehicle-log-backfill')
  expect(init).toEqual({
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Alc-Proxy-Secret': SECRET },
    body: JSON.stringify({ tenant_id: 't1', read_date: '2026-12-20', vehicle_no: '372' }),
  })
})

describe('誰を通すか', () => {
  it.each([
    ['無効な token', { active: false }, 401],
    ['キオスクの鍵', { ...SEAT, role: 'device-kiosk' }, 403],
    ['role が無い', { active: true, tenant_id: 't1' }, 403],
  ])('★ %s → %i (relay へ送らない)', async (_n, c, statusCode) => {
    claims = c
    await expect(start(event())).rejects.toMatchObject({ statusCode })
    await expect(status(event())).rejects.toMatchObject({ statusCode })
    expect(relayFetch).not.toHaveBeenCalled()
  })

  it('SCRAPER_RELAY が無い → 503', async () => {
    await expect(start(event({ SCRAPER_RELAY: undefined }))).rejects.toMatchObject({ statusCode: 503 })
    await expect(status(event({ SCRAPER_RELAY: undefined }))).rejects.toMatchObject({ statusCode: 503 })
  })

  it.each([['運行管理者席の鍵', SEAT], ['管理者', ADMIN]])('★ %s は通す。tenant は introspect の値', async (_n, c) => {
    claims = { ...c, tenant_id: 'tenant-9' }
    await start(event())
    expect(JSON.parse(relayFetch.mock.calls[0]![1].body)).toEqual({ tenant_id: 'tenant-9', read_date: '2026-12-21', vehicle_no: '13181' })
  })

  it('★ LINE WORKS でログインした運行管理者は通す', async () => {
    claims = { ...ADMIN, role: 'viewer' }
    linkedFetch.mockImplementation(async () => Response.json({ employee: { id: 'e1', role: ['manager'] } }))
    await start(event())
    expect(relayFetch).toHaveBeenCalledTimes(1)
  })
})

describe('取り直し (POST)', () => {
  it('★ relay の 202 と本文をそのまま返す', async () => {
    const e = event()
    expect(await start(e)).toBe('{"queued":["27324455"]}')
    expect(getResponseStatus(e)).toBe(202)
    expect(getResponseHeader(e, 'Content-Type')).toBe('application/json')
    expect(getResponseHeader(e, 'Cache-Control')).toBe('no-store')
    const [url, init] = relayFetch.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://scraper-relay.internal/kintai-relay/vehicle-log-backfill')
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
    ['日付が明日', { read_date: '2026-12-22', vehicle_no: '372' }, '日付は今日までの日付を YYYY-MM-DD で指定してください'],
    ['日付が無い', { vehicle_no: '372' }, '日付は今日までの日付を YYYY-MM-DD で指定してください'],
    ['車番が 7 桁', { read_date: '2026-12-21', vehicle_no: '1234567' }, '車番は数字 6 桁までで指定してください'],
    ['車番に字が入る', { read_date: '2026-12-21', vehicle_no: 'か372' }, '車番は数字 6 桁までで指定してください'],
    ['車番が数値', { read_date: '2026-12-21', vehicle_no: 372 }, '車番は数字 6 桁までで指定してください'],
    ['車番が無い', { read_date: '2026-12-21' }, '車番は数字 6 桁までで指定してください'],
    ['body が無い', undefined, '日付は今日までの日付を YYYY-MM-DD で指定してください'],
  ])('★ %s → 400 (relay へ送らない)', async (_n, body, statusMessage) => {
    readBody.mockResolvedValue(body)
    await expect(start(event())).rejects.toMatchObject({ statusCode: 400, statusMessage })
    expect(relayFetch).not.toHaveBeenCalled()
  })

  it('body を読めない → 400', async () => {
    readBody.mockRejectedValue(new Error('bad json'))
    await expect(start(event())).rejects.toMatchObject({ statusCode: 400 })
  })

  it('★ body の tenant_id は読まない', async () => {
    readBody.mockResolvedValue({ read_date: '2026-12-20', vehicle_no: '372', tenant_id: 'other' })
    await start(event())
    expect(JSON.parse(relayFetch.mock.calls[0]![1].body)).toEqual({ tenant_id: 't1', read_date: '2026-12-20', vehicle_no: '372' })
  })
})

describe('進み具合 (GET)', () => {
  it('★ relay の応答をそのまま返す。tenant は introspect の値', async () => {
    const body = { results: [{ comp_id: '27324455', read_date: '2026-12-21', vehicle_no: '372', points: 3 }] }
    relayFetch.mockImplementation(async () => Response.json(body))
    const e = event()
    expect(JSON.parse(await status(e) as string)).toEqual(body)
    expect(getResponseStatus(e)).toBe(200)
    const [url, init] = relayFetch.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`https://scraper-relay.internal${VEHICLE_LOG_BACKFILL_STATUS_PATH}?tenant_id=t1`)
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
