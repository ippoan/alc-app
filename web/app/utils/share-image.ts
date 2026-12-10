import { SHARE_IMAGE_MAX_CHARS } from '~/composables/useWebRtc'

/**
 * 画面共有で相手へ送る画像を、データチャネルの 1 通に収まる大きさ (`SHARE_IMAGE_MAX_CHARS`) の JPEG の
 * data URL に縮める。大きい辺と画質を段階的に下げ、最初に収まったものを返す。最後まで収まらなければ null。
 */

/** 試す順 (大きい辺の上限 px, JPEG の画質) */
export const SHRINK_STEPS: ReadonlyArray<readonly [number, number]> = [
  [1600, 0.85],
  [1280, 0.75],
  [1024, 0.65],
  [800, 0.6],
  [640, 0.5],
]

interface CanvasLike {
  width: number
  height: number
  getContext: (kind: '2d') => { drawImage: (img: CanvasImageSource, x: number, y: number, w: number, h: number) => void } | null
  toDataURL: (type: string, quality: number) => string
}

export interface ShrinkDeps {
  decode: (blob: Blob) => Promise<{ width: number, height: number, close?: () => void } & CanvasImageSource>
  createCanvas: () => CanvasLike
}

const defaultDeps: ShrinkDeps = {
  decode: blob => createImageBitmap(blob),
  createCanvas: () => document.createElement('canvas'),
}

export async function shrinkImage(blob: Blob, deps: ShrinkDeps = defaultDeps): Promise<string | null> {
  let image: Awaited<ReturnType<ShrinkDeps['decode']>>
  try {
    image = await deps.decode(blob)
  }
  catch {
    return null
  }
  try {
    for (const [maxSide, quality] of SHRINK_STEPS) {
      const scale = Math.min(1, maxSide / Math.max(image.width, image.height))
      const canvas = deps.createCanvas()
      canvas.width = Math.max(1, Math.round(image.width * scale))
      canvas.height = Math.max(1, Math.round(image.height * scale))
      const ctx = canvas.getContext('2d')
      if (!ctx) return null
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
      const url = canvas.toDataURL('image/jpeg', quality)
      if (url.length <= SHARE_IMAGE_MAX_CHARS) return url
    }
    return null
  }
  finally {
    image.close?.()
  }
}
