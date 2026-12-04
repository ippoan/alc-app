import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import BadgeScreenshot from '~/components/BadgeScreenshot.vue'
import { DEV_DEVICE_MARK_EVENT } from '~/utils/token-selection'

// 右下の「画面送信」: 開発用の端末だけ、いまの画面を画像にして recorder へ上げる
const shot = vi.hoisted(() => ({
  can: vi.fn(), token: vi.fn(), capture: vi.fn(), upload: vi.fn(),
}))
vi.mock('~/utils/device-screenshot', () => ({
  canSendScreenshot: shot.can,
  screenshotUploadToken: shot.token,
  captureViewport: shot.capture,
  uploadScreenshot: shot.upload,
}))

const IMG = new Blob(['png'], { type: 'image/png' })
beforeEach(() => {
  vi.clearAllMocks()
  shot.can.mockReturnValue(true)
  shot.token.mockResolvedValue('jwt')
  shot.capture.mockResolvedValue(IMG)
  shot.upload.mockResolvedValue({ ok: true, key: 'k' })
})

async function press() {
  const w = await mountSuspended(BadgeScreenshot)
  await w.find('[data-testid="badge-screenshot-button"]').trigger('click')
  await flushPromises()
  return w
}
const resultOf = (w: Awaited<ReturnType<typeof press>>) => w.find('[data-testid="badge-screenshot-result"]').text()

describe('BadgeScreenshot', () => {
  it('★ 開発用の端末でなければ出さず、印が付いたら出す', async () => {
    shot.can.mockReturnValue(false)
    const w = await mountSuspended(BadgeScreenshot)
    expect(w.find('[data-testid="badge-screenshot"]').exists()).toBe(false)
    shot.can.mockReturnValue(true)
    window.dispatchEvent(new Event(DEV_DEVICE_MARK_EVENT))
    await flushPromises()
    expect(w.find('[data-testid="badge-screenshot"]').exists()).toBe(true)
    w.unmount()
  })

  it('★ 押すと画面を画像にして、鍵と画面の path を付けて送る', async () => {
    const w = await press()
    expect(shot.upload).toHaveBeenCalledWith(
      String(useRuntimeConfig().public.recorderUrl), 'jwt', IMG, `${location.pathname}${location.search}`,
    )
    expect(resultOf(w)).toMatch(/画面を送信$/)
    expect(w.find('[data-testid="badge-screenshot-button"]').text()).toBe('画面送信')
  })

  it('端末の鍵が取れなければ写さずにそう出す', async () => {
    shot.token.mockResolvedValue(null)
    const w = await press()
    expect(shot.capture).not.toHaveBeenCalled()
    expect(resultOf(w)).toMatch(/端末の鍵が取れません$/)
  })

  it('断られたら理由を出す', async () => {
    shot.upload.mockResolvedValue({ ok: false, reason: 'dev_device_only' })
    expect(resultOf(await press())).toMatch(/送れませんでした \(dev_device_only\)$/)
  })

  it('写せなかったら理由を出す (Error 以外も)', async () => {
    shot.capture.mockRejectedValueOnce(new Error('画像にできませんでした'))
    expect(resultOf(await press())).toMatch(/送れませんでした \(画像にできませんでした\)$/)
    shot.capture.mockRejectedValueOnce('boom')
    expect(resultOf(await press())).toMatch(/送れませんでした \(boom\)$/)
  })

  it('送っている間は押せない', async () => {
    let done!: (v: unknown) => void
    shot.upload.mockReturnValue(new Promise(r => { done = r }))
    const w = await mountSuspended(BadgeScreenshot)
    await w.find('[data-testid="badge-screenshot-button"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="badge-screenshot-button"]').text()).toBe('送信中...')
    expect(w.find('[data-testid="badge-screenshot-button"]').attributes('disabled')).toBeDefined()
    done({ ok: true, key: 'k' })
    await flushPromises()
  })
})
