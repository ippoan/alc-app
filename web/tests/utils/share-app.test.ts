import { describe, it, expect, vi } from 'vitest'
import {
  alcOriginFor,
  requestShareKey,
  sendSharePointer,
  shareAppOriginFor,
  SHARE_POINTER,
  SHARE_KEY_REQUEST,
  SHARE_KEY_RESPONSE,
  SHARE_KEY_TIMEOUT_MS,
} from '~/utils/share-app'

// 画面共有のアプリ (alc-share.…) と alc (alc.…) の間の、端末の鍵の受け渡しの取り決め

describe('shareAppOriginFor / alcOriginFor', () => {
  it.each([
    ['https://alc.ippoan.org', 'https://alc-share.ippoan.org'],
    ['https://alc-staging.ippoan.org', 'https://alc-share-staging.ippoan.org'],
    ['http://localhost:3001', 'http://alc-share.localhost:3001'],
  ])('★ %s ↔ %s', (alc, share) => {
    expect(shareAppOriginFor(alc)).toBe(share)
    expect(alcOriginFor(share)).toBe(alc)
  })
})

/** message の受け口を持つ host のテストダブル */
function fakeHost() {
  const listeners = new Set<(e: MessageEvent) => void>()
  const host = {
    addEventListener: vi.fn((_t: string, l: (e: MessageEvent) => void) => listeners.add(l)),
    removeEventListener: vi.fn((_t: string, l: (e: MessageEvent) => void) => listeners.delete(l)),
    setTimeout: vi.fn((fn: () => void, ms: number) => setTimeout(fn, ms)),
    clearTimeout: vi.fn((id: number) => clearTimeout(id)),
  }
  const deliver = (origin: string, data: unknown) => {
    for (const l of [...listeners]) l({ origin, data } as MessageEvent)
  }
  return { host: host as unknown as Window, listeners, deliver }
}

const ALC = 'https://alc.ippoan.org'

describe('requestShareKey', () => {
  it('★ alc のオリジンに id 付きで頼み、同じ id の返事の鍵を返す。終わったら受け口を外す', async () => {
    const frame = { postMessage: vi.fn() }
    const { host, listeners, deliver } = fakeHost()
    const p = requestShareKey(frame as unknown as Window, ALC, host)
    expect(frame.postMessage).toHaveBeenCalledWith({ type: SHARE_KEY_REQUEST, id: expect.any(String) }, ALC)
    const id = frame.postMessage.mock.calls[0]![0].id as string

    // 他のオリジン・違う id・違う type・壊れた中身は無視する
    deliver('https://evil.example', { type: SHARE_KEY_RESPONSE, id, token: 'x' })
    deliver(ALC, { type: SHARE_KEY_RESPONSE, id: 'other', token: 'x' })
    deliver(ALC, { type: 'other', id, token: 'x' })
    deliver(ALC, null)
    deliver(ALC, { type: SHARE_KEY_RESPONSE, id, token: 'device-jwt' })

    await expect(p).resolves.toBe('device-jwt')
    expect(listeners.size).toBe(0)
  })

  it.each([[null], [''], [3]])('返事の鍵が %o なら null', async (token) => {
    const frame = { postMessage: vi.fn() }
    const { host, deliver } = fakeHost()
    const p = requestShareKey(frame as unknown as Window, ALC, host)
    deliver(ALC, { type: SHARE_KEY_RESPONSE, id: frame.postMessage.mock.calls[0]![0].id, token })
    await expect(p).resolves.toBeNull()
  })

  it('★ 返事が来なければ待ち切って null', async () => {
    vi.useFakeTimers()
    const frame = { postMessage: vi.fn() }
    const { host, listeners } = fakeHost()
    const p = requestShareKey(frame as unknown as Window, ALC, host)
    vi.advanceTimersByTime(SHARE_KEY_TIMEOUT_MS)
    await expect(p).resolves.toBeNull()
    expect(listeners.size).toBe(0)
    vi.useRealTimers()
  })

  it('host を省けば window で受ける', async () => {
    const frame = { postMessage: vi.fn() }
    const p = requestShareKey(frame as unknown as Window, ALC)
    const id = frame.postMessage.mock.calls[0]![0].id as string
    window.dispatchEvent(new MessageEvent('message', { origin: ALC, data: { type: SHARE_KEY_RESPONSE, id, token: 'k' } }))
    await expect(p).resolves.toBe('k')
  })
})

describe('sendSharePointer', () => {
  it('★ リモートポインタを alc のオリジンの iframe にだけ渡す', () => {
    const frame = { postMessage: vi.fn() }
    sendSharePointer(frame as unknown as Window, 'https://alc.ippoan.org', { t: 'click', x: 0.5, y: 0.5 })
    expect(frame.postMessage).toHaveBeenCalledWith({ type: SHARE_POINTER, pointer: { t: 'click', x: 0.5, y: 0.5 } }, 'https://alc.ippoan.org')
  })
})
