import { describe, it, expect, vi, afterEach } from 'vitest'
import { camIceServersUrl, fetchCamIceServers, CAM_ICE_SERVERS_TIMEOUT_MS } from '~/utils/cam-ice-servers'

describe('cam-ice-servers', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('camIceServersUrl: wss→https・ws→http にして部屋と鍵を付ける', () => {
    expect(camIceServersUrl('wss://sig.example.com/', 'cam 1', 'a b')).toBe('https://sig.example.com/cam-room/cam%201/ice-servers?token=a%20b')
    expect(camIceServersUrl('ws://localhost:8787', 'c', 't')).toBe('http://localhost:8787/cam-room/c/ice-servers?token=t')
    expect(camIceServersUrl('wss://sig', 'screen-sys-1', 't', 'room')).toBe('https://sig/room/screen-sys-1/ice-servers?token=t')
  })

  it('fetchCamIceServers: 受け取った iceServers を返す (待つ上限付き)', async () => {
    const servers = [{ urls: ['turn:t:3478'], username: 'u', credential: 'c' }]
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ iceServers: servers }) }))
    vi.stubGlobal('fetch', fetchMock)
    expect(await fetchCamIceServers('wss://sig', 'c', 't')).toEqual(servers)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://sig/cam-room/c/ice-servers?token=t')
    expect(init.signal).toBeDefined()
    expect(CAM_ICE_SERVERS_TIMEOUT_MS).toBe(3000)
  })

  it('fetchCamIceServers: 失敗・形違い・例外は []', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => ({}) })))
    expect(await fetchCamIceServers('wss://sig', 'c', 't')).toEqual([])
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ iceServers: 'x' }) })))
    expect(await fetchCamIceServers('wss://sig', 'c', 't')).toEqual([])
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    expect(await fetchCamIceServers('wss://sig', 'c', 't')).toEqual([])
  })
})
