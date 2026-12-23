import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// 「スマホの画面を共有」の一時鍵: 機体の鍵と引き換え、タブに置く
const share = vi.hoisted(() => ({ key: vi.fn() }))
vi.mock('~/composables/useShareKeyResponder', () => ({ getShareKey: share.key }))

const STORAGE = 'alc-phone-share-key'
const fetchSpy = vi.fn()
async function fresh() {
  vi.resetModules()
  return (await import('~/composables/usePhoneShareKey')).usePhoneShareKey()
}
beforeEach(() => {
  sessionStorage.clear()
  share.key.mockReset().mockResolvedValue('DEVICE')
  fetchSpy.mockReset().mockImplementation(async () => new Response(JSON.stringify({ access_token: 'TEMP', expires_in: 3600 })))
  vi.stubGlobal('fetch', fetchSpy)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('usePhoneShareKey', () => {
  it('★ 機体の鍵で引き換え、読み込み直しても残り、期限の 1 分前から使わない', async () => {
    vi.useFakeTimers({ now: 0 })
    const k = await fresh()
    expect(k.current()).toBeNull()
    expect(await k.obtain()).toBe('TEMP')
    const [url, init] = fetchSpy.mock.calls[0]!
    expect(String(url)).toMatch(/\/device\/phone-share-token$/)
    expect(init.headers.Authorization).toBe('Bearer DEVICE')
    const again = await fresh()
    expect(again.until.value).toBe(3600_000)
    vi.setSystemTime(3540_000 - 1)
    expect(again.current()).toBe('TEMP')
    vi.setSystemTime(3540_000)
    expect(again.current()).toBeNull()
  })

  it('★ 機体を抜いた後・断られた・通信できないときは、持っている鍵のまま', async () => {
    const k = await fresh()
    await k.obtain()
    share.key.mockResolvedValueOnce(null)
    expect(await k.obtain()).toBe('TEMP')
    fetchSpy.mockResolvedValueOnce(new Response('{}', { status: 403 }))
    expect(await k.obtain()).toBe('TEMP')
    fetchSpy.mockRejectedValueOnce(new Error('offline'))
    expect(await k.obtain()).toBe('TEMP')
  })

  it('壊れた値は無いのと同じ', async () => {
    sessionStorage.setItem(STORAGE, '{')
    expect((await fresh()).current()).toBeNull()
    sessionStorage.setItem(STORAGE, '{"token":1}')
    expect((await fresh()).current()).toBeNull()
  })
})
