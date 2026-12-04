import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { canSendScreenshot, captureViewport, screenshotUploadToken, uploadScreenshot } from '~/utils/device-screenshot'

// 開発用の端末の画面の写しを recorder の /device-screenshot へ上げる
const marks = vi.hoisted(() => ({ dev: { kiosk: false, 'manager-device': false } as Record<string, boolean> }))
vi.mock('~/utils/token-selection', async importOriginal => ({
  ...(await importOriginal<typeof import('~/utils/token-selection')>()),
  isDevDevice: (k: string) => marks.dev[k] === true,
}))
const tokens = vi.hoisted(() => ({ kiosk: vi.fn(), manager: vi.fn() }))
mockNuxtImport('useDeviceToken', () => () => ({ getDeviceJwt: tokens.kiosk }))
mockNuxtImport('useManagerDeviceToken', () => () => ({ getManagerJwt: tokens.manager }))
const h2c = vi.hoisted(() => ({ fn: vi.fn() }))
vi.mock('html2canvas', () => ({ default: h2c.fn }))

const fetchMock = vi.fn()
beforeEach(() => {
  vi.clearAllMocks()
  marks.dev = { kiosk: false, 'manager-device': false }
  tokens.kiosk.mockResolvedValue('kiosk-jwt')
  tokens.manager.mockResolvedValue('seat-jwt')
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => vi.unstubAllGlobals())

describe('screenshotUploadToken / canSendScreenshot', () => {
  it('★ 開発用の印が無ければ出さず、鍵も頼まない', async () => {
    expect(canSendScreenshot()).toBe(false)
    expect(await screenshotUploadToken()).toBeNull()
    expect(tokens.kiosk).not.toHaveBeenCalled()
    expect(tokens.manager).not.toHaveBeenCalled()
  })
  it('開発用のキオスクならキオスクの鍵', async () => {
    marks.dev.kiosk = true
    expect(canSendScreenshot()).toBe(true)
    expect(await screenshotUploadToken()).toBe('kiosk-jwt')
  })
  it('開発用の運行管理者席なら席の鍵', async () => {
    marks.dev['manager-device'] = true
    expect(canSendScreenshot()).toBe(true)
    expect(await screenshotUploadToken()).toBe('seat-jwt')
    expect(tokens.kiosk).not.toHaveBeenCalled()
  })
})

describe('captureViewport', () => {
  it('★ いま見えている範囲 (スクロール位置・ウィンドウの大きさ) を PNG にする', async () => {
    const blob = new Blob(['x'], { type: 'image/png' })
    const toBlob = vi.fn((cb: (b: Blob | null) => void, type: string) => { expect(type).toBe('image/png'); cb(blob) })
    h2c.fn.mockResolvedValue({ toBlob })
    expect(await captureViewport()).toBe(blob)
    expect(h2c.fn).toHaveBeenCalledWith(document.body, expect.objectContaining({
      x: window.scrollX, y: window.scrollY, width: window.innerWidth, height: window.innerHeight,
    }))
  })
  it('画像にできなければ失敗にする', async () => {
    h2c.fn.mockResolvedValue({ toBlob: (cb: (b: Blob | null) => void) => cb(null) })
    await expect(captureViewport()).rejects.toThrow('画像にできませんでした')
  })
})

describe('uploadScreenshot', () => {
  const img = new Blob(['png'], { type: 'image/png' })
  it('★ 鍵と画像と画面の path を送り、保存された key を返す', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ stored: 'device-screenshot/t/d/1.png' }), { status: 200 }))
    expect(await uploadScreenshot('https://rec.example/', 'jwt', img, '/?role=driver&tab=remote'))
      .toEqual({ ok: true, key: 'device-screenshot/t/d/1.png' })
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('https://rec.example/device-screenshot?path=%2F%3Frole%3Ddriver%26tab%3Dremote')
    expect(init.method).toBe('POST')
    expect(init.headers).toEqual({ 'Content-Type': 'image/png', 'Authorization': 'Bearer jwt' })
    expect(init.body).toBe(img)
  })
  it('形式の無い画像は PNG として送る', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ stored: 'k' }), { status: 200 }))
    await uploadScreenshot('https://rec.example', 'jwt', new Blob(['x']), '/')
    expect(fetchMock.mock.calls[0]![1].headers['Content-Type']).toBe('image/png')
  })
  it('断られたら理由の語を返す (無ければ HTTP の番号)', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'dev_device_only' }), { status: 403 }))
    expect(await uploadScreenshot('https://rec.example', 'jwt', img, '/')).toEqual({ ok: false, reason: 'dev_device_only' })
    fetchMock.mockResolvedValueOnce(new Response('oops', { status: 502 }))
    expect(await uploadScreenshot('https://rec.example', 'jwt', img, '/')).toEqual({ ok: false, reason: 'HTTP 502' })
  })
  it('通信が失敗したらその文言を返す', async () => {
    fetchMock.mockRejectedValueOnce(new Error('network down'))
    expect(await uploadScreenshot('https://rec.example', 'jwt', img, '/')).toEqual({ ok: false, reason: 'network down' })
    fetchMock.mockRejectedValueOnce('boom')
    expect(await uploadScreenshot('https://rec.example', 'jwt', img, '/')).toEqual({ ok: false, reason: 'boom' })
  })
})
