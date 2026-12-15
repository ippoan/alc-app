import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { captureCameraPhoto, resetCameraPhotoWarning, snapshotVideo } from '~/utils/camera-snapshot'

/** カメラの映像から写真を 1 枚撮る (Refs yhonda-ohishi-alc/alc-app#676) */

const fakeBlob = new Blob(['jpeg'], { type: 'image/jpeg' })
const drawImage = vi.fn()
let ctx: { drawImage: typeof drawImage } | null
const play = vi.fn(async () => {})
let createdVideo: HTMLVideoElement | null

beforeEach(() => {
  vi.useFakeTimers()
  resetCameraPhotoWarning()
  drawImage.mockReset()
  play.mockReset().mockResolvedValue(undefined)
  ctx = { drawImage }
  createdVideo = null
  const orig = document.createElement.bind(document)
  vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
    const el = orig(tag)
    if (tag === 'canvas') {
      vi.spyOn(el as HTMLCanvasElement, 'getContext').mockImplementation(() => ctx as unknown as CanvasRenderingContext2D)
      vi.spyOn(el as HTMLCanvasElement, 'toBlob').mockImplementation(cb => cb(fakeBlob))
    }
    if (tag === 'video') {
      Object.defineProperty(el, 'play', { value: play })
      Object.defineProperty(el, 'videoWidth', { value: 640 })
      Object.defineProperty(el, 'videoHeight', { value: 480 })
      // 試験の環境は本物の MediaStream しか受け取らないので、置いた値をそのまま持つ
      Object.defineProperty(el, 'srcObject', { value: null, writable: true })
      createdVideo = el as HTMLVideoElement
    }
    return el
  })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true, writable: true })
})

function stubGetUserMedia(impl: () => Promise<MediaStream>) {
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: vi.fn(impl) }, configurable: true, writable: true })
}

describe('snapshotVideo', () => {
  it('★ 今の 1 コマを映像の大きさの JPEG にする', async () => {
    const video = { videoWidth: 320, videoHeight: 240 } as HTMLVideoElement
    expect(await snapshotVideo(video)).toBe(fakeBlob)
    expect(drawImage).toHaveBeenCalledWith(video, 0, 0)
  })

  it('描けなければ null', async () => {
    ctx = null
    expect(await snapshotVideo({ videoWidth: 1, videoHeight: 1 } as HTMLVideoElement)).toBeNull()
  })
})

describe('captureCameraPhoto', () => {
  it('★ 前面のカメラを開き、落ち着くまで待って 1 枚撮って閉じる', async () => {
    const stop = vi.fn()
    stubGetUserMedia(async () => ({ getTracks: () => [{ stop }] }) as unknown as MediaStream)
    const got = captureCameraPhoto(300)
    await vi.advanceTimersByTimeAsync(299)
    expect(drawImage).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(await got).toBe(fakeBlob)
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledWith({ video: { facingMode: 'user' }, audio: false })
    expect(createdVideo!.muted).toBe(true)
    expect(createdVideo!.srcObject).toBeTruthy()
    expect(play).toHaveBeenCalled()
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('★ 使用中・無い・拒否は null。warn は 1 回だけ。開いたカメラは失敗しても閉じる', async () => {
    stubGetUserMedia(async () => { throw new DOMException('busy', 'NotReadableError') })
    expect(await captureCameraPhoto()).toBeNull()
    const stop = vi.fn()
    stubGetUserMedia(async () => ({ getTracks: () => [{ stop }] }) as unknown as MediaStream)
    play.mockRejectedValueOnce(new Error('play'))
    expect(await captureCameraPhoto()).toBeNull()
    expect(stop).toHaveBeenCalledTimes(1)
    expect(console.warn).toHaveBeenCalledTimes(1)
  })

  it('既定は 500ms 待つ', async () => {
    stubGetUserMedia(async () => ({ getTracks: () => [] }) as unknown as MediaStream)
    const got = captureCameraPhoto()
    await vi.advanceTimersByTimeAsync(500)
    expect(await got).toBe(fakeBlob)
  })
})
