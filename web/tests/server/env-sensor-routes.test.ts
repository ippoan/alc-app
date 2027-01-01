// `/api/env-sensor/*` が誰を通し、worker の RPC へ何を渡すかを固定する。
// ★ `usb` でパスワードが返るのは端末の token だけ、`devices` / `wifi` は管理者だけ。tenant は introspect の値だけ
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { createError, createEvent, defineEventHandler, getHeader, getRequestURL, getResponseHeader, setResponseHeader, type H3Event } from 'h3'

const jwt = (p: object) => ['{}', JSON.stringify(p), 's'].map(v => Buffer.from(v).toString('base64url')).join('.')
const ADMIN = { active: true, tenant_id: 't1', role: 'admin' }
const KIOSK = { active: true, tenant_id: 't1', role: 'device-kiosk', sub: 'k1' }
const MAC = '0123456789ab'
type Handler = (event: H3Event) => Promise<unknown>
const routes = {} as Record<'devices' | 'wifi' | 'usb' | 'register' | 'update' | 'history' | 'rename', Handler>
const rpc = { devices: vi.fn(), setWifi: vi.fn(), usb: vi.fn(), register: vi.fn(), update: vi.fn(), history: vi.fn(), rename: vi.fn() }
let body: unknown
let claims: unknown

beforeAll(async () => {
  for (const [k, v] of Object.entries({ defineEventHandler, createError, getHeader, getRequestURL, setResponseHeader })) vi.stubGlobal(k, v)
  vi.stubGlobal('readBody', async () => {
    if (body === undefined) throw new Error('invalid json')
    return body
  })
  routes.devices = (await import('../../server/api/env-sensor/devices.get')).default as unknown as Handler
  routes.wifi = (await import('../../server/api/env-sensor/wifi.post')).default as unknown as Handler
  routes.update = (await import('../../server/api/env-sensor/update.post')).default as unknown as Handler
  routes.register = (await import('../../server/api/env-sensor/register.post')).default as unknown as Handler
  routes.history = (await import('../../server/api/env-sensor/history.get')).default as unknown as Handler
  routes.rename = (await import('../../server/api/env-sensor/rename.post')).default as unknown as Handler
  routes.usb = (await import('../../server/api/env-sensor/usb.post')).default as unknown as Handler
})
afterAll(() => vi.unstubAllGlobals())
beforeEach(() => {
  rpc.devices.mockReset().mockResolvedValue([{ id: MAC }])
  rpc.setWifi.mockReset().mockResolvedValue(4)
  rpc.usb.mockReset().mockResolvedValue(null)
})

function call(route: keyof typeof routes, opts: { token?: string, binding?: boolean, query?: string } = {}) {
  const req = new IncomingMessage(new Socket())
  Object.assign(req, { method: 'POST', url: `/api/env-sensor${opts.query ?? ''}` })
  Object.assign(req.headers, { host: 'alc.example.test', authorization: `Bearer ${opts.token ?? jwt({})}` })
  const event = createEvent(req, new ServerResponse(req))
  event.context.cloudflare = { env: {
    INTERNAL_SHARED_SECRET: 's',
    AUTH_WORKER: { fetch: async () => new Response(JSON.stringify(claims)) },
    RECORDER: { fetch: vi.fn() },
    ...(opts.binding === false ? {} : { ENV_SENSOR: rpc }),
  } }
  return { event, done: routes[route](event) }
}
const status = (route: keyof typeof routes, opts = {}) => call(route, opts).done.then(() => 200, e => e.statusCode)

describe('env-sensor routes', () => {
  it('★ 役割ごとに通す口が違う', async () => {
    body = { id: MAC, mac: MAC, ssid: 'AP', password: '' }
    claims = ADMIN
    expect([await status('devices'), await status('wifi'), await status('usb')]).toEqual([200, 200, 200])
    for (const role of ['device-kiosk', 'device-tenko-manager']) {
      claims = { ...KIOSK, role }
      expect([await status('devices'), await status('wifi'), await status('usb')]).toEqual([403, 403, 200])
    }
    claims = { ...ADMIN, role: 'member' }
    expect([await status('devices'), await status('usb')]).toEqual([403, 403])
    claims = { active: false }
    expect([await status('devices'), await status('usb')]).toEqual([401, 401])
    claims = ADMIN
    const dev = { token: jwt({ token_kind: 'dev' }) }
    expect([await status('wifi', dev), await status('usb', dev)]).toEqual([403, 403])
    expect(await status('devices', { binding: false })).toBe(503)
  })

  it('一覧は自分のテナントだけ。キャッシュさせない', async () => {
    claims = ADMIN
    const { event, done } = call('devices')
    expect(await done).toEqual({ devices: [{ id: MAC }] })
    expect(rpc.devices).toHaveBeenCalledWith('t1')
    expect(getResponseHeader(event, 'Cache-Control')).toBe('no-store')
  })

  it('Wi-Fi は形を確かめて渡す。body の tenant は見ない', async () => {
    claims = ADMIN
    body = { id: MAC, ssid: '店 の AP', password: 'p w 12345', tenant_id: 't2' }
    expect(await call('wifi').done).toEqual({ rev: 4 })
    expect(rpc.setWifi).toHaveBeenCalledWith('t1', MAC, '店 の AP', 'p w 12345')
    rpc.setWifi.mockResolvedValue(null)
    expect(await status('wifi')).toBe(404)
    for (const bad of [
      undefined, [], {}, { id: 'x', ssid: 'a', password: '' }, { id: MAC, ssid: '', password: '' },
      { id: MAC, ssid: 'あ'.repeat(11), password: '' }, { id: MAC, ssid: 'a', password: 'short' },
      { id: MAC, ssid: 'a', password: 'ぱすわーどぱす' }, { id: MAC, ssid: 'a' },
    ]) {
      body = bad
      expect(await status('wifi'), JSON.stringify(bad)).toBe(400)
    }
  })

  it('履歴は管理者だけ。期間は 31 日まで、端末が無ければ 404', async () => {
    claims = ADMIN
    const query = (over = {}) => ({ query: `?${new URLSearchParams({ id: MAC, from: '1000', to: '2000', step: '0', ...over })}` })
    rpc.history.mockResolvedValue([[1000, 20, 50, null]])
    expect(await call('history', query()).done).toEqual({ rows: [[1000, 20, 50, null]] })
    expect(rpc.history).toHaveBeenCalledWith('t1', MAC, 1000, 2000, 0)
    for (const bad of [{ id: 'x' }, { from: '2000' }, { from: '-1' }, { to: '' }, { step: '1.5' }, { to: String(1001 + 31 * 86_400_000) }]) {
      expect(await status('history', query(bad)), JSON.stringify(bad)).toBe(400)
    }
    expect(await status('history')).toBe(400)
    rpc.history.mockResolvedValue(null)
    expect(await status('history', query())).toBe(404)
    claims = KIOSK
    expect(await status('history', query())).toBe(403)
  })

  it('更新は管理者だけ。取り込めなければ 502、端末が無ければ 404', async () => {
    claims = ADMIN
    body = { id: MAC }
    rpc.update.mockResolvedValueOnce('0.2.0')
    expect(await call('update').done).toEqual({ version: '0.2.0' })
    expect(rpc.update).toHaveBeenCalledWith('t1', MAC)
    rpc.update.mockResolvedValueOnce(null)
    expect(await status('update')).toBe(404)
    rpc.update.mockRejectedValueOnce(new Error('release_broken'))
    expect(await status('update')).toBe(502)
    body = { id: 'x' }
    expect(await status('update')).toBe(400)
    claims = KIOSK
    expect(await status('update')).toBe(403)
  })

  it('登録は管理者だけ。名前と鍵の形を確かめ、ほかのテナントの端末は 409', async () => {
    const token = 'ab'.repeat(32)
    claims = ADMIN
    rpc.register.mockResolvedValue(true)
    body = { mac: MAC, name: ' 釧路 ', token }
    expect(await call('register').done).toEqual({ ok: true })
    expect(rpc.register).toHaveBeenCalledWith('t1', MAC, '釧路', token)
    rpc.register.mockResolvedValue(false)
    expect(await status('register')).toBe(409)
    for (const bad of [{ mac: 'x', name: 'a', token }, { mac: MAC, name: ' ', token }, { mac: MAC, name: 'a'.repeat(41), token }, { mac: MAC, name: 'a', token: 'AB' }, { mac: MAC, token }]) {
      body = bad
      expect(await status('register'), JSON.stringify(bad)).toBe(400)
    }
    claims = KIOSK
    expect(await status('register')).toBe(403)
  })

  it('名前の変更は管理者だけ。前後の空白を落として渡し、端末が無ければ 404', async () => {
    claims = ADMIN
    rpc.rename.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    body = { id: MAC, name: ' 釧路 事務所 ', tenant_id: 't2' }
    expect(await call('rename').done).toEqual({ ok: true })
    expect(rpc.rename).toHaveBeenCalledWith('t1', MAC, '釧路 事務所')
    expect(await status('rename')).toBe(404)
    for (const bad of [{ id: 'x', name: 'a' }, { id: MAC }, { id: MAC, name: ' ' }, { id: MAC, name: 'a'.repeat(41) }]) {
      body = bad
      expect(await status('rename'), JSON.stringify(bad)).toBe(400)
    }
    claims = KIOSK
    expect(await status('rename')).toBe(403)
  })

  it('USB の PC は結果を渡し、次の Wi-Fi を受け取る', async () => {
    claims = KIOSK
    const offer = { rev: 2, wifi: { ssid: 'a', password: '' } }
    rpc.usb.mockResolvedValue(offer)
    body = { mac: MAC, result: { rev: 1, ok: true } }
    expect(await call('usb').done).toEqual({ offer })
    expect(rpc.usb).toHaveBeenLastCalledWith('t1', MAC, { rev: 1, ok: true })
    body = { mac: MAC }
    await call('usb').done
    expect(rpc.usb).toHaveBeenLastCalledWith('t1', MAC, null)
    // ★ 管理者は結果を伝えられるだけで、パスワードは受け取れない
    claims = ADMIN
    expect(await call('usb').done).toEqual({ offer: null })
    expect(rpc.usb).toHaveBeenLastCalledWith('t1', MAC, null)
    body = { mac: 'AA' }
    expect(await status('usb')).toBe(400)
  })
})
