import { describe, it, expect } from 'vitest'
import { onWebmLoadedMetadata, onWebmTimeUpdate } from '~/utils/webm-duration'

// MediaRecorder の webm は duration が Infinity になる。末尾へ飛ばして長さを確定させ、頭に戻す。
const ev = (video: Partial<HTMLVideoElement>) => ({ target: video }) as unknown as Event

describe('webm-duration', () => {
  it('長さが Infinity なら末尾へ飛ばす。長さがあれば触らない', () => {
    const inf = { duration: Infinity, currentTime: 0 }
    onWebmLoadedMetadata(ev(inf))
    expect(inf.currentTime).toBe(1e101)

    const known = { duration: 12, currentTime: 0 }
    onWebmLoadedMetadata(ev(known))
    expect(known.currentTime).toBe(0)
  })

  it('末尾へ飛ばした後だけ頭に戻す', () => {
    const jumped = { currentTime: 1e101 }
    onWebmTimeUpdate(ev(jumped))
    expect(jumped.currentTime).toBe(0)

    const playing = { currentTime: 5 }
    onWebmTimeUpdate(ev(playing))
    expect(playing.currentTime).toBe(5)
  })
})
