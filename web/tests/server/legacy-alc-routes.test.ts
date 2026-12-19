// `/api/legacy-alc/read{,/:commandId}` の route が、誰を通し、recorder へ何を送るか (Refs ippoan/alc-app#1114)
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import {
  createError, createEvent, defineEventHandler, getHeader, getRequestURL, getResponseHeader, getResponseStatus, setResponseHeader, type H3Event,
} from 'h3'
import { LEGACY_ALC_READ_OP as APP_OP } from '~/utils/legacy-alc'
import { LEGACY_ALC_READ_OP as SERVER_OP } from '../../server/utils/legacy-alc-relay'

const SECRET = 'test-internal-shared-secret-32!!'
const SEAT = { active: true, tenant_id: 't1', role: 'device-tenko-manager', sub: 'alarm:0123456789abcdef' }
const ADMIN = { active: true, tenant_id: 't1', role: 'admin', sub: 'u1' }
const OP = 'legacy_alc_read'
const DONE = { done: true, ok: true, op: OP, result: { rows: [['x']] } }
const FAILED = { done: true, ok: false, op: OP, reason: '読めません' }
const STARTED = { done: false, op: OP }

type Handler = (event: H3Event) => Promise<unknown>
let read: Handler
let result: Handler
let reportSource: Handler
let readSource: Handler
let claims: unknown
let recorderFetch: ReturnType<typeof vi.fn>
/** 結び付いた社員を引く口 (`/alc-proxy/api/bp-notify/me`) の応答 */
const linkedFetch = vi.fn()
const readBody = vi.fn()

beforeAll(async () => {
  for (const [name, fn] of Object.entries({ defineEventHandler, createError, getHeader, getRequestURL, setResponseHeader, readBody })) vi.stubGlobal(name, fn)
  read = (await import('../../server/api/legacy-alc/read.post')).default as unknown as Handler
  result = (await import('../../server/api/legacy-alc/read/[commandId].get')).default as unknown as Handler
  reportSource = (await import('../../server/api/legacy-alc/source.post')).default as unknown as Handler
  readSource = (await import('../../server/api/legacy-alc/source.get')).default as unknown as Handler
})
afterAll(() => vi.unstubAllGlobals())

beforeEach(() => {
  claims = SEAT
  readBody.mockReset()
  recorderFetch = vi.fn()
  linkedFetch.mockReset().mockImplementation(async () => Response.json({ employee: null }))
})

function event(method: string, commandId?: string): H3Event {
  const req = new IncomingMessage(new Socket())
  req.method = method
  req.url = '/api/legacy-alc/read'
  req.headers = { host: 'alc.example.test', authorization: 'Bearer t' }
  const e = createEvent(req, new ServerResponse(req))
  e.context.params = commandId === undefined ? {} : { commandId }
  e.context.cloudflare = { env: {
    INTERNAL_SHARED_SECRET: SECRET,
    AUTH_WORKER: { fetch: async (url: string, init: RequestInit) =>
      new URL(url).pathname === '/auth/introspect' ? new Response(JSON.stringify(claims)) : linkedFetch(url, init) },
    RECORDER: { fetch: recorderFetch },
  } }
  return e
}
const stored = (devices: unknown) => new Response(JSON.stringify({ device_id: '*', payload: { devices } }))

it('画面と server の op は同じ値', () => {
  expect(SERVER_OP).toBe(APP_OP)
})

describe('誰を通すか', () => {
  it.each([
    [{ active: false }, 401],
    [{ active: true, role: 'admin' }, 401],
    [{ active: true, tenant_id: 't1' }, 403],
    [{ ...SEAT, role: 'device-kiosk' }, 403],
    [{ ...SEAT, role: 'device-bp-station' }, 403],
    [{ ...ADMIN, role: 'member' }, 403],
  ])('★ %o → %i (recorder へ送らない)', async (c, statusCode) => {
    claims = c
    await expect(read(event('POST'))).rejects.toMatchObject({ statusCode })
    await expect(result(event('GET', 'c1'))).rejects.toMatchObject({ statusCode })
    await expect(readSource(event('GET'))).rejects.toMatchObject({ statusCode })
    await expect(reportSource(event('POST'))).rejects.toMatchObject({ statusCode })
    expect(recorderFetch).not.toHaveBeenCalled()
    // 結び付いた社員を引くのは viewer だけ
    expect(linkedFetch).not.toHaveBeenCalled()
  })
})

describe('viewer (LINE WORKS ログイン) は、結び付いた社員の権限で決める', () => {
  const linked = (role: unknown) => async () => Response.json({ employee: { id: 'e1', name: '運行 管理', role } })
  const views: [string, () => Promise<unknown>][] = [
    ['read', () => read(event('POST'))],
    ['read/:commandId', () => result(event('GET', 'c1'))],
    ['source', () => readSource(event('GET'))],
  ]
  beforeEach(() => {
    claims = { ...ADMIN, role: 'viewer' }
    recorderFetch.mockImplementation(async () => stored({ a: DONE }))
  })

  it.each(views)('★ 運行管理者・管理者なら通す (%s)。呼び手の token で引き、tenant は introspect の値', async (_name, call) => {
    for (const role of [['driver', 'manager'], ['admin']]) {
      linkedFetch.mockClear().mockImplementation(linked(role))
      recorderFetch.mockClear()
      await call()
      expect(linkedFetch).toHaveBeenCalledTimes(1)
      const [url, init] = linkedFetch.mock.calls[0] as [string, RequestInit]
      expect(new URL(url).pathname).toBe('/alc-proxy/api/bp-notify/me')
      expect(init.method).toBe('GET')
      expect(init.headers).toEqual({ 'Authorization': 'Bearer t', 'X-Alc-Proxy-Secret': SECRET, 'X-Alc-Proxy-Origin': 'http://alc.example.test' })
      expect(new URL(recorderFetch.mock.calls[0]![0] as string).pathname).toMatch(/^\/tenants\/t1\//)
    }
  })

  it.each([
    ['乗務員だけ', linked(['driver'])],
    ['role の形が違う', linked('manager')],
    ['結び付きが無い', async () => Response.json({ employee: null })],
    ['応答の形が違う', async () => Response.json(null)],
    ['JSON でない', async () => new Response('x')],
    ['引けない (4xx)', async () => Response.json({ employee: { role: ['manager'] } }, { status: 403 })],
  ])('★ %s → 403。次にどうするかを伝え、recorder へ送らない', async (_name, impl) => {
    linkedFetch.mockImplementation(impl)
    for (const [, call] of views) {
      await expect(call()).rejects.toMatchObject({ statusCode: 403, message: expect.stringContaining('LINE WORKS でログインし直してください') })
    }
    expect(recorderFetch).not.toHaveBeenCalled()
  })

  it.each([
    ['5xx', async () => new Response('{}', { status: 502 })],
    ['通信の失敗', async () => { throw new Error('net') }],
  ])('★ 上流の障害 (%s) → 403 でなく 503', async (_name, impl) => {
    linkedFetch.mockImplementation(impl)
    for (const [, call] of views) await expect(call()).rejects.toMatchObject({ statusCode: 503 })
    expect(recorderFetch).not.toHaveBeenCalled()
  })

  it('★ 運行管理者でも「在る」は書けない (照会もしない)', async () => {
    linkedFetch.mockImplementation(linked(['manager']))
    readBody.mockResolvedValueOnce({ present: true })
    await expect(reportSource(event('POST'))).rejects.toMatchObject({ statusCode: 403 })
    expect(linkedFetch).not.toHaveBeenCalled()
    expect(recorderFetch).not.toHaveBeenCalled()
  })
})

describe('POST read', () => {
  it.each([SEAT, ADMIN])('★ op・宛先・args は固定で body を読まない。tenant は introspect から: %o', async (c) => {
    claims = c
    recorderFetch.mockResolvedValue(new Response('{"id":"c1","sent":2}', { status: 202 }))
    const e = event('POST')
    expect(await read(e)).toBe('{"id":"c1","sent":2}')
    const [url, init] = recorderFetch.mock.calls[0] as [string, RequestInit]
    expect(new URL(url).pathname).toBe('/tenants/t1/kiosk-command')
    expect((init.headers as Record<string, string>).Authorization).toBe(SECRET)
    expect(JSON.parse(init.body as string)).toEqual({ device_id: '*', op: OP, args: {} })
    expect(readBody).not.toHaveBeenCalled()
    expect(getResponseStatus(e)).toBe(202)
    expect(linkedFetch).not.toHaveBeenCalled()
    expect(getResponseHeader(e, 'Cache-Control')).toBe('no-store')
  })

  it('購読 0 本の 404 はそのまま返す', async () => {
    recorderFetch.mockResolvedValue(new Response('{"error":"kiosk_not_connected"}', { status: 404 }))
    const e = event('POST')
    await read(e)
    expect(getResponseStatus(e)).toBe(404)
  })
})

describe('GET read/:commandId', () => {
  const urls = () => recorderFetch.mock.calls.map(c => String(c[0]).replace(/^https?:\/\/[^/]+/, ''))

  it('★ 揃ったら返事だけを返し (端末の id は渡さない)、確かめた後に take=1 で消す', async () => {
    recorderFetch.mockImplementation(async () => stored({ 'alarm-a': DONE, 'alarm-b': FAILED }))
    const e = event('GET', 'c1')
    expect(JSON.parse(await result(e) as string)).toEqual({ replies: [DONE, FAILED] })
    expect(urls()).toEqual(['/tenants/t1/commands/c1/result', '/tenants/t1/commands/c1/result?take=1'])
    expect(getResponseHeader(e, 'Cache-Control')).toBe('no-store')
  })

  it('消すのに失敗しても表は返す', async () => {
    recorderFetch.mockResolvedValueOnce(stored({ a: DONE })).mockRejectedValueOnce(new Error('net'))
    expect(JSON.parse(await result(event('GET', 'c1')) as string)).toEqual({ replies: [DONE] })
  })

  it.each([
    ['まだ返事が無い', () => new Response('{}', { status: 404 })],
    ['読んでいる PC がある', () => stored({ a: DONE, b: STARTED })],
    ['命令を知らない古い画面の断りだけ', () => stored({ a: { done: true, ok: false, op: OP, error: '知らない op です' } })],
  ])('★ %s → pending (消さない)', async (_name, res) => {
    recorderFetch.mockResolvedValue(res())
    expect(JSON.parse(await result(event('GET', 'c1')) as string)).toEqual({ pending: true })
    expect(recorderFetch).toHaveBeenCalledTimes(1)
  })

  it('古い画面の断りが混ざっても、読めた PC の返事だけを返す', async () => {
    recorderFetch.mockImplementation(async () => stored({ a: { done: true, ok: false, op: OP, error: '知らない op です' }, b: DONE }))
    expect(JSON.parse(await result(event('GET', 'c1')) as string)).toEqual({ replies: [DONE] })
  })

  it.each([
    ['ほかの命令 (全端末宛て)', { device_id: '*', payload: { devices: { a: { done: true, op: 'vein_entries', result: [] }, b: null } } }],
    ['ほかの命令 (1 台宛て)', { device_id: 'a', payload: { done: true, op: 'vein_study_check', result: {} } }],
    ['devices の形が違う', { payload: { devices: 'x' } }],
    ['中身が無い', null],
  ])('★ %s の結果は 404 で、消しもしない', async (_name, body) => {
    recorderFetch.mockResolvedValue(new Response(JSON.stringify(body)))
    await expect(result(event('GET', 'c1'))).rejects.toMatchObject({ statusCode: 404 })
    expect(recorderFetch).toHaveBeenCalledTimes(1)
  })

  it('id の形が外れていれば 400、recorder の失敗はそのまま返す', async () => {
    await expect(result(event('GET', '../x'))).rejects.toMatchObject({ statusCode: 400 })
    recorderFetch.mockResolvedValue(new Response('{"error":"x"}', { status: 500 }))
    const e = event('GET', 'c1')
    expect(await result(e)).toBe('{"error":"x"}')
    expect(getResponseStatus(e)).toBe(500)
  })
})

describe('旧検知機の PC が在るか (source)', () => {
  const sentTo = () => {
    const [url, init] = recorderFetch.mock.calls[0] as [string, RequestInit]
    return { path: new URL(url).pathname, method: init.method, auth: (init.headers as Record<string, string>).Authorization, body: init.body && JSON.parse(init.body as string) }
  }
  beforeEach(() => recorderFetch.mockImplementation(async () => new Response('{"ok":true}')))

  it.each([true, false])('★ 席の鍵で知らせる (present: %s)。端末とテナントは鍵から決め、body の値は使わない', async (present) => {
    readBody.mockResolvedValueOnce({ present, device_id: 'evil', tenant_id: 'evil', dir: 'X:\\sample' })
    const e = event('POST')
    expect(await reportSource(e)).toBe('{"ok":true}')
    expect(sentTo()).toEqual({
      path: '/tenants/t1/legacy-alc-source', method: 'POST', auth: SECRET, body: { device_id: 'alarm-0123456789abcdef', present },
    })
    expect(getResponseHeader(e, 'Cache-Control')).toBe('no-store')
  })

  it('★ 管理者の token では書けない (403)', async () => {
    claims = ADMIN
    readBody.mockResolvedValueOnce({ present: true })
    await expect(reportSource(event('POST'))).rejects.toMatchObject({ statusCode: 403 })
    expect(recorderFetch).not.toHaveBeenCalled()
  })

  it('端末の id が無い・body の形が違うなら 400', async () => {
    for (const bad of [{ present: 'yes' }, {}, null]) {
      readBody.mockResolvedValueOnce(bad)
      await expect(reportSource(event('POST'))).rejects.toMatchObject({ statusCode: 400 })
    }
    readBody.mockRejectedValueOnce(new Error('json'))
    await expect(reportSource(event('POST'))).rejects.toMatchObject({ statusCode: 400 })
    claims = { ...SEAT, sub: undefined }
    await expect(reportSource(event('POST'))).rejects.toMatchObject({ statusCode: 400 })
    expect(recorderFetch).not.toHaveBeenCalled()
  })

  it.each([SEAT, ADMIN])('★ 在るかを読むのは席の鍵と管理者: %o', async (c) => {
    claims = c
    recorderFetch.mockResolvedValue(new Response('{"present":true}'))
    expect(await readSource(event('GET'))).toBe('{"present":true}')
    expect(sentTo()).toEqual({ path: '/tenants/t1/legacy-alc-source', method: 'GET', auth: SECRET, body: undefined })
  })
})
