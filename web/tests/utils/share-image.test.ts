import { describe, it, expect, vi } from 'vitest'
import { shrinkImage, SHRINK_STEPS, type ShrinkDeps } from '~/utils/share-image'
import { SHARE_IMAGE_MAX_CHARS } from '~/composables/useWebRtc'

// 画面共有で送る画像を、データチャネルの 1 通に収まる JPEG の data URL に縮める

/** toDataURL の長さを、描いた大きさと画質から決めるテストダブル (大きいほど長い) */
function deps(width: number, height: number, lengthFor: (w: number, h: number, q: number) => number, opts: { noCtx?: boolean, decodeFails?: boolean } = {}) {
  const drawn: Array<[number, number]> = []
  const close = vi.fn()
  const d: ShrinkDeps = {
    decode: vi.fn(async () => {
      if (opts.decodeFails) throw new Error('bad image')
      return { width, height, close } as unknown as Awaited<ReturnType<ShrinkDeps['decode']>>
    }),
    createCanvas: () => {
      const canvas = {
        width: 0,
        height: 0,
        getContext: () => opts.noCtx ? null : { drawImage: (_i: unknown, _x: number, _y: number, w: number, h: number) => { drawn.push([w, h]) } },
        toDataURL: (_type: string, q: number) => `data:image/jpeg;base64,${'A'.repeat(lengthFor(canvas.width, canvas.height, q))}`,
      }
      return canvas
    },
  }
  return { d, drawn, close }
}

const blob = new Blob(['x'], { type: 'image/png' })

describe('shrinkImage', () => {
  it('★ 小さい画像はそのままの大きさで 1 回目に収まる', async () => {
    const { d, drawn, close } = deps(800, 600, () => 1000)
    const url = await shrinkImage(blob, d)
    expect(url).toMatch(/^data:image\/jpeg;base64,/)
    expect(drawn).toEqual([[800, 600]])
    expect(close).toHaveBeenCalled()
  })

  it('★ 大きい画像は、大きい辺を上限に合わせて縮め、収まるまで段階的に下げる', async () => {
    // 1280 以下の幅になったら収まる
    const { d, drawn } = deps(3200, 1800, w => (w > 1280 ? SHARE_IMAGE_MAX_CHARS : 1000))
    const url = await shrinkImage(blob, d)
    expect(url).not.toBeNull()
    expect(drawn).toEqual([[1600, 900], [1280, 720]])
  })

  it('最後まで収まらなければ null', async () => {
    const { d, drawn } = deps(4000, 3000, () => SHARE_IMAGE_MAX_CHARS)
    await expect(shrinkImage(blob, d)).resolves.toBeNull()
    expect(drawn).toHaveLength(SHRINK_STEPS.length)
  })

  it('読めない画像・描けないときは null', async () => {
    await expect(shrinkImage(blob, deps(10, 10, () => 1, { decodeFails: true }).d)).resolves.toBeNull()
    const noCtx = deps(10, 10, () => 1, { noCtx: true })
    await expect(shrinkImage(blob, noCtx.d)).resolves.toBeNull()
    expect(noCtx.close).toHaveBeenCalled()
  })

  it('既定の道具 (createImageBitmap) で読めない画像は null', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => { throw new Error('unsupported') }))
    await expect(shrinkImage(blob)).resolves.toBeNull()
    vi.unstubAllGlobals()
  })

  it('既定の道具は canvas 要素で描く', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 10, height: 10 })))
    const proto = HTMLCanvasElement.prototype as unknown as Record<string, unknown>
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as never)
    const toDataURL = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,AA')
    await expect(shrinkImage(blob)).resolves.toBe('data:image/jpeg;base64,AA')
    expect(proto).toBeDefined()
    getContext.mockRestore()
    toDataURL.mockRestore()
    vi.unstubAllGlobals()
  })
})
