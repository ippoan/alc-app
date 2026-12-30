import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import {
  createEvent, defineEventHandler, getHeader, getRequestURL, readBody, setHeader, setResponseStatus, type H3Event,
} from 'h3'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { buildAlcProxyForward, createDeviceProxyHandler } from '../../server/utils/device-proxy'
import { buildPairInternalForward, mintAndMergeCredential } from '../../server/utils/device-pairing'

const SECRET = 'test-internal-shared-secret-32!!'

describe('buildAlcProxyForward (rust-alc-api#434 caller #5, device/admin JWT 経路)', () => {
  it('path を /alc-proxy<rustPath> に組み立て、JWT を Bearer・consumer proof・origin を載せる', () => {
    const { url, init } = buildAlcProxyForward({
      sharedSecret: SECRET,
      origin: 'https://alc.ippoan.org',
      rustPath: '/api/devices/report-version',
      method: 'PUT',
      token: 'device-jwt-abc',
      contentType: 'application/json',
      body: JSON.stringify({ device_id: 'd1', version_code: 5 }),
    })
    expect(url).toBe('https://alc-proxy.internal/alc-proxy/api/devices/report-version')
    const h = init.headers as Record<string, string>
    expect(h['Authorization']).toBe('Bearer device-jwt-abc')
    expect(h['X-Alc-Proxy-Secret']).toBe(SECRET)
    expect(h['X-Alc-Proxy-Origin']).toBe('https://alc.ippoan.org')
    expect(h['Content-Type']).toBe('application/json')
    expect(init.method).toBe('PUT')
  })

  it('GET (settings) は body 無しで deviceId 埋め込み path を組む', () => {
    const { url, init } = buildAlcProxyForward({
      sharedSecret: SECRET,
      origin: 'https://alc.ippoan.org',
      rustPath: '/api/devices/settings/dev-123',
      method: 'GET',
      token: 'jwt',
    })
    expect(url).toBe('https://alc-proxy.internal/alc-proxy/api/devices/settings/dev-123')
    expect(init.body).toBeUndefined()
  })
})

describe('createDeviceProxyHandler の送り先 (Refs ippoan/alc-app#1340)', () => {
  /** 署名はダミー (振り分けは署名を見ない)。 */
  const jwt = (payload: Record<string, unknown>) =>
    ['{"alg":"HS256"}', JSON.stringify(payload), 'sig'].map((v) => Buffer.from(v).toString('base64url')).join('.')
  const DEVICE_JWT = jwt({ sub: 'd1', tenant_id: 't1', role: 'device-uploader', aud: 'device' })
  const BROWSER_JWT = jwt({ sub: 'u1', tenant_id: 't1', role: 'admin' })

  const authFetch = vi.fn(async (_url: string, _init: RequestInit) => new Response(null, { status: 204 }))
  const directFetch = vi.fn(async (_url: string, _init: RequestInit) => new Response('{"ok":true}', { status: 200 }))

  beforeEach(() => {
    authFetch.mockClear()
    directFetch.mockClear()
    for (const [name, fn] of Object.entries({ defineEventHandler, getHeader, getRequestURL, readBody, setHeader, setResponseStatus })) {
      vi.stubGlobal(name, fn)
    }
    vi.stubGlobal('fetch', directFetch)
  })
  afterEach(() => vi.unstubAllGlobals())

  function call(rustPath: string, method: string, token: string | null, body?: unknown) {
    const req = new IncomingMessage(new Socket())
    req.method = method
    req.url = rustPath
    req.headers = { host: 'alc.example', ...(token ? { authorization: `Bearer ${token}` } : {}) }
    if (body) (req as IncomingMessage & { body?: unknown }).body = body
    const event: H3Event = createEvent(req, new ServerResponse(req))
    event.context.cloudflare = { env: { INTERNAL_SHARED_SECRET: SECRET, AUTH_WORKER: { fetch: authFetch } } }
    return createDeviceProxyHandler(rustPath)(event)
  }

  it.each([
    ['PUT', '/api/devices/register-fcm-token'],
    ['PUT', '/api/devices/report-version'],
    ['PUT', '/api/devices/report-watchdog'],
    ['PUT', '/api/devices/seat-alarm-receipt'],
    ['GET', '/api/devices/settings/dev-1'],
  ])('端末の鍵の %s %s は /device-data-proxy へ送る', async (method, path) => {
    const body = method === 'PUT' ? { device_id: 'dev-1' } : undefined
    await call(path, method, DEVICE_JWT, body)
    expect(authFetch).toHaveBeenCalledOnce()
    const [url, init] = authFetch.mock.calls[0]!
    expect(url).toBe(`https://alc-proxy.internal/device-data-proxy${path}`)
    expect(init.method).toBe(method)
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${DEVICE_JWT}`)
    expect(init.body).toBe(body && JSON.stringify(body))
    expect(directFetch).not.toHaveBeenCalled()
  })

  it('警報が届いた知らせの route は seat-alarm-receipt へ中継する (Refs ippoan/alc-app#1340)', async () => {
    const made = vi.fn()
    vi.stubGlobal('createDeviceProxyHandler', made)
    await import('../../server/api/devices/seat-alarm-receipt.put')
    expect(made.mock.calls).toEqual([['/api/devices/seat-alarm-receipt']])
  })

  it('管理画面の鍵の trigger-update は /alc-proxy のまま', async () => {
    await call('/api/devices/trigger-update', 'POST', BROWSER_JWT, { version_code: 1 })
    expect(authFetch.mock.calls[0]![0]).toBe('https://alc-proxy.internal/alc-proxy/api/devices/trigger-update')
    expect(directFetch).not.toHaveBeenCalled()
  })

  it('Bearer が無ければ auth-worker を通さず apiBase を叩く', async () => {
    expect(await call('/api/devices/report-version', 'PUT', null, { device_id: 'dev-1' })).toEqual({ ok: true })
    expect(authFetch).not.toHaveBeenCalled()
    expect(directFetch).toHaveBeenCalledWith(`${useRuntimeConfig().public.apiBase}/api/devices/report-version`, {
      method: 'PUT', body: '{"device_id":"dev-1"}', headers: { 'Content-Type': 'application/json' },
    })
  })
})

describe('buildPairInternalForward (rust-alc-api#434 caller #5, claim provisioning)', () => {
  it('/device/pair-internal に X-Internal-Shared-Secret + device_id を載せ (tenant_id は送らない)、role 既定は device-uploader', () => {
    const { url, init } = buildPairInternalForward({
      sharedSecret: SECRET,
      deviceId: 'dev-1',
      label: 'alc-tablet',
    })
    expect(url).toBe('https://auth-internal.internal/device/pair-internal')
    const h = init.headers as Record<string, string>
    expect(h['X-Internal-Shared-Secret']).toBe(SECRET)
    expect(init.method).toBe('POST')
    const body = JSON.parse(init.body as string) as Record<string, unknown>
    expect(body).not.toHaveProperty('tenant_id')
    expect(body.device_id).toBe('dev-1')
    expect(body.label).toBe('alc-tablet')
    expect(body.role).toBe('device-uploader')
  })

  it('role を明示できる', () => {
    const { init } = buildPairInternalForward({
      sharedSecret: SECRET,
      deviceId: 'd',
      label: 'l',
      role: 'device-kiosk',
    })
    const body = JSON.parse(init.body as string) as Record<string, unknown>
    expect(body.role).toBe('device-kiosk')
  })
})

describe('mintAndMergeCredential (ippoan/auth-worker#544、device_id がある時だけ mint)', () => {
  it('device_id があれば mint し、device_id だけを body に載せて credential を merge する', async () => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as Record<string, unknown>
      expect(body).not.toHaveProperty('tenant_id')
      expect(body.device_id).toBe('dev-1')
      expect(body.label).toBe('dev-1')
      return new Response(JSON.stringify({ device_id: 'auth-dev-1', device_secret: 'sekrit' }), { status: 200 })
    })
    const res = await mintAndMergeCredential(SECRET, { fetch: fetchMock as unknown as typeof fetch }, {
      success: true,
      tenant_id: 'tenant-9',
      device_id: 'dev-1',
    })
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(res).toEqual({
      success: true,
      tenant_id: 'tenant-9',
      device_id: 'dev-1',
      auth_device_id: 'auth-dev-1',
      device_secret: 'sekrit',
    })
  })

  it('device_id が無い応答では mint しない (fetch を呼ばずそのまま返す)', async () => {
    const fetchMock = vi.fn()
    const res = await mintAndMergeCredential(SECRET, { fetch: fetchMock as unknown as typeof fetch }, {
      success: true,
      tenant_id: 'tenant-9',
      device_id: null,
    })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(res).toEqual({ success: true, tenant_id: 'tenant-9', device_id: null })
  })

  it('device_id が undefined の応答でも mint しない (tenant_id の有無に依らない)', async () => {
    const fetchMock = vi.fn()
    const res = await mintAndMergeCredential(SECRET, { fetch: fetchMock as unknown as typeof fetch }, {
      success: true,
      tenant_id: null,
    })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(res).toEqual({ success: true, tenant_id: null })
  })
})
