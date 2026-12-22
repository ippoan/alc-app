// 携帯で点呼の、本人の携帯が叩く 2 本 (Refs ippoan/alc-app#1237): public-ingest を通し、上流の status をそのまま返す
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { createError, createEvent, defineEventHandler, getHeader, setHeader, type H3Event } from 'h3'

// Nuxt のテスト環境が画面側の同名の関数に解決するので、h3 の働きに差し替える
mockNuxtImport('setResponseStatus', () => (event: H3Event, status: number) => { event.node.res.statusCode = status })

type Handler = (event: H3Event) => Promise<unknown>
const handlers: Record<string, Handler> = {}
let upstream: ReturnType<typeof vi.fn>
let body: Record<string, unknown>

beforeAll(async () => {
  vi.stubGlobal('defineEventHandler', defineEventHandler)
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('getHeader', getHeader)
  vi.stubGlobal('setHeader', setHeader)
  vi.stubGlobal('readBody', async () => body)
  const { createInternalIngestHandler } = await import('../../server/utils/internal-proxy')
  vi.stubGlobal('createInternalIngestHandler', createInternalIngestHandler)
  handlers.claim = (await import('../../server/api/employee-phones/claim.post')).default as unknown as Handler
  handlers.unregister = (await import('../../server/api/employee-phones/unregister.post')).default as unknown as Handler
})
afterAll(() => { vi.unstubAllGlobals() })
beforeEach(() => {
  upstream = vi.fn()
  body = { code: 'CODE', label: 'Model X' }
})

function call(name: string) {
  const req = new IncomingMessage(new Socket())
  req.method = 'POST'
  req.url = `/api/employee-phones/${name}`
  // 残っているログインや端末の鍵は渡さない
  req.headers.authorization = 'Bearer left-over'
  const event = createEvent(req, new ServerResponse(req))
  event.context.cloudflare = { env: { INTERNAL_SHARED_SECRET: 'test-secret', AUTH_WORKER: { fetch: upstream } } } as never
  return { event, result: handlers[name]!(event) }
}

describe('server/api/employee-phones', () => {
  it.each(['claim', 'unregister'])('★ %s は会社なしの入口へ本文だけを送る', async (name) => {
    upstream.mockResolvedValue(new Response('{"x":1}', { status: 200, headers: { 'content-type': 'application/json' } }))
    const { result } = call(name)
    expect(await result).toEqual({ x: 1 })
    const [url, init] = upstream.mock.calls[0]!
    expect(new URL(url).pathname).toBe(`/alc-internal-proxy/api/employee-phones/${name}`)
    expect(init.method).toBe('POST')
    expect(init.body).toBe(JSON.stringify(body))
    expect(Object.keys(init.headers).sort()).toEqual(['Content-Type', 'X-Alc-Proxy-Secret'])
  })

  it.each([
    ['  Model\u0000X\n', 'Model X'],
    ['あ'.repeat(70), 'あ'.repeat(64)],
    ['', 'Android'],
    [undefined, 'Android'],
  ])('★ claim は機種名をサーバーが受ける形にして送る (%j)', async (label, sent) => {
    body = { code: 'CODE', label, extra: 1 }
    upstream.mockResolvedValue(new Response('{}', { status: 200 }))
    await call('claim').result
    expect(JSON.parse(upstream.mock.calls[0]![1].body)).toEqual({ code: 'CODE', label: sent })
  })

  it('★ unregister は上流の 204 をそのまま返す (アプリは 204 だけを成功とみなす)。失敗も成功に見せない', async () => {
    upstream.mockResolvedValueOnce(new Response(null, { status: 204 }))
    const ok = call('unregister')
    expect(await ok.result).toBe('')
    expect(ok.event.node.res.statusCode).toBe(204)
    upstream.mockResolvedValueOnce(new Response('no', { status: 403 }))
    const ng = call('unregister')
    await ng.result
    expect(ng.event.node.res.statusCode).toBe(403)
  })
})
