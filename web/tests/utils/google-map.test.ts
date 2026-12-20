import { describe, it, expect, vi, beforeEach } from 'vitest'
import { googleMapDenied, loadGoogleMaps } from '~/utils/google-map'

const h = vi.hoisted(() => ({ key: vi.fn(), loader: vi.fn(), library: vi.fn() }))
vi.mock('~/utils/api', async importOriginal => ({ ...await importOriginal<object>(), getMapKey: h.key }))
vi.mock('@googlemaps/js-api-loader', () => ({
  Loader: class {
    constructor(options: unknown) { h.loader(options) }
    importLibrary = h.library
  },
}))

describe('loadGoogleMaps', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    h.key.mockResolvedValue('dummy-map-key')
  })

  it('★ サーバーから受け取った鍵で、使う部品を読み込む。鍵が断られたら印を付ける', async () => {
    await loadGoogleMaps()
    expect(h.loader).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'dummy-map-key' }))
    expect(h.library.mock.calls.flat()).toEqual(['core', 'maps', 'marker'])
    expect(googleMapDenied.value).toBe(false)
    ;(window as unknown as { gm_authFailure: () => void }).gm_authFailure()
    expect(googleMapDenied.value).toBe(true)
  })

  it('鍵が無い・読み込めないときは投げる', async () => {
    h.key.mockResolvedValueOnce(null)
    await expect(loadGoogleMaps()).rejects.toThrow('鍵が設定されていません')
    expect(h.loader).not.toHaveBeenCalled()
    h.library.mockRejectedValueOnce(new Error('offline'))
    await expect(loadGoogleMaps()).rejects.toThrow('offline')
  })
})
