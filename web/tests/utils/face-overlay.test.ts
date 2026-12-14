import { describe, it, expect } from 'vitest'
import { overlayTransform } from '~/utils/face-overlay'

describe('overlayTransform', () => {
  it('横長の窓 (コマと同じ比): 正方形は高さいっぱい・左右の中央', () => {
    // 1280x720 のコマを 1280x720 の窓に。正方形は 720 角で x=280 から
    expect(overlayTransform(1280, 720, 1280, 720, 720)).toEqual({ k: 1, ox: 280, oy: 0 })
  })

  it('★ 縦長の窓 (画面の半分): 映像は左右が切れ、正方形は窓の幅より広い', () => {
    // 960x1080 の窓に 1280x720 → cover 1.5 で 1920x1080。正方形は 1080 角、左右に 60 ずつはみ出す
    expect(overlayTransform(960, 1080, 1280, 720, 720)).toEqual({ k: 1.5, ox: -60, oy: 0 })
  })

  it('縦長のコマ: 正方形は幅いっぱい・上下の中央', () => {
    expect(overlayTransform(720, 1280, 720, 1280, 720)).toEqual({ k: 1, ox: 0, oy: 280 })
  })

  it('コマの大きさがまだ無ければ null', () => {
    expect(overlayTransform(960, 1080, 0, 0, 720)).toBeNull()
    expect(overlayTransform(960, 1080, 1280, 720, 0)).toBeNull()
  })
})
