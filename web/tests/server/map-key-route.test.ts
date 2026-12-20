// `/api/map-key` が、誰に地図の鍵を返すか。通さない相手のときは鍵を読みもしない
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import {
  createError, createEvent, defineEventHandler, getHeader, getRequestURL, getResponseHeader, setResponseHeader, type H3Event,
} from 'h3'

// 架空の値
const KEY = 'dummy-map-key'
const SEAT = { active: true, tenant_id: 't1', role: 'device-tenko-manager', sub: 'alarm:0123456789abcdef' }
const ADMIN = { active: true, tenant_id: 't1', role: 'admin', sub: 'u1' }

let route: (event: H3Event) => Promise<unknown>
let claims: unknown
const linkedFetch = vi.fn()
const getKey = vi.fn()

beforeAll(async () => {
  for (const [name, fn] of Object.entries({ defineEventHandler, createError, getHeader, getRequestURL, setResponseHeader })) vi.stubGlobal(name, fn)
  route = (await import('../../server/api/map-key.get')).default as unknown as typeof route
})
afterAll(() => vi.unstubAllGlobals())

beforeEach(() => {
  claims = SEAT
  getKey.mockReset().mockResolvedValue(KEY)
  linkedFetch.mockReset().mockImplementation(async () => Response.json({ employee: null }))
})

function event(binding: unknown = { get: getKey }, bearer: string | null = 't'): H3Event {
  const req = new IncomingMessage(new Socket())
  req.method = 'GET'
  req.url = '/api/map-key'
  req.headers = { host: 'alc.example.test', ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) }
  const e = createEvent(req, new ServerResponse(req))
  e.context.cloudflare = { env: {
    INTERNAL_SHARED_SECRET: 'test-internal-shared-secret-32!!',
    GOOGLEMAP_KEY_SECRET: binding,
    AUTH_WORKER: { fetch: async (url: string) =>
      new URL(url).pathname === '/auth/introspect' ? Response.json(claims) : linkedFetch(url) },
    RECORDER: { fetch: vi.fn() },
  } }
  return e
}

describe('GET /api/map-key', () => {
  it.each([['席の鍵', SEAT], ['管理者', ADMIN]])('%s には鍵を返す (no-store)', async (_name, c) => {
    claims = c
    const e = event()
    expect(await route(e)).toEqual({ key: KEY })
    expect(getResponseHeader(e, 'Cache-Control')).toBe('no-store')
  })

  it('LINE WORKS でログインした運行管理者には鍵を返す', async () => {
    claims = { ...ADMIN, role: 'viewer' }
    linkedFetch.mockImplementation(async () => Response.json({ employee: { role: ['manager'] } }))
    expect(await route(event())).toEqual({ key: KEY })
  })

  it('★ 認証が無ければ 401 (鍵を読まない)', async () => {
    await expect(route(event(undefined, null))).rejects.toMatchObject({ statusCode: 401 })
    expect(getKey).not.toHaveBeenCalled()
  })

  it.each([
    ['無効な token', { active: false }, 401],
    ['テナントが無い', { active: true, role: 'admin' }, 401],
    ['role が無い', { active: true, tenant_id: 't1' }, 403],
    ['キオスクの鍵', { ...SEAT, role: 'device-kiosk' }, 403],
    ['運行管理者でない viewer', { ...ADMIN, role: 'viewer' }, 403],
    ['member', { ...ADMIN, role: 'member' }, 403],
  ])('★ %s には返さない (鍵を読まない)', async (_name, c, statusCode) => {
    claims = c
    const error = await route(event()).catch((e: unknown) => e) as { statusCode: number, message: string }
    expect(error.statusCode).toBe(statusCode)
    // 共用している判定の、旧検知機向けの文を出さない
    expect(error.message).not.toContain('旧検知機')
    expect(getKey).not.toHaveBeenCalled()
  })

  it.each([
    ['binding が無い', null],
    ['読めない', { get: async () => { throw new Error('not found') } }],
    ['空', { get: async () => '' }],
  ])('鍵が%s → null', async (_name, binding) => {
    expect(await route(event(binding))).toEqual({ key: null })
  })
})
