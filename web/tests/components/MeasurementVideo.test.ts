import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import MeasurementVideo from '~/components/MeasurementVideo.vue'
import type { ApiMeasurement } from '~/types'

// 吹きかけのときの録画 (Refs #238, #259, ippoan/alc-app-s3#135, #676)。
// 本人確認の録画 (TenkoIdentityClips) と同じ小さな表示: 見出し・測定日時と「録画を再生」・96×96 の顔写真。
// 動画は開いたときには取らず、「録画を再生」を押したときに取る。

const fetchMeasurementVideoMock = vi.fn(async (..._args: any[]) => null as string | null)
const fetchFacePhotoMock = vi.fn(async (..._args: any[]) => null as string | null)

vi.mock('~/utils/api', () => ({
  fetchMeasurementVideo: (...args: any[]) => fetchMeasurementVideoMock(...args),
  fetchFacePhoto: (...args: any[]) => fetchFacePhotoMock(...args),
}))

/** onMounted / クリックの await 群を流し切る */
const flush = () => new Promise(resolve => setTimeout(resolve, 0))

const VIDEO = 'blob:http://localhost/video'
const PHOTO = 'blob:http://localhost/photo'

function baseMeasurement(overrides: Partial<ApiMeasurement> = {}): ApiMeasurement {
  return {
    id: 'm-1',
    tenant_id: 't-1',
    employee_id: 'emp-1',
    alcohol_value: 0,
    result_type: 'normal',
    device_use_count: 1,
    measured_at: '2026-09-12T00:33:00Z',
    created_at: '2026-09-12T00:33:00Z',
    updated_at: '2026-09-12T00:33:00Z',
    status: 'completed',
    video_url: 'https://example.com/video.webm',
    ...overrides,
  }
}

async function mountVideo(overrides: Partial<ApiMeasurement> = {}, scope?: 'default' | 'tenko-monitor') {
  const wrapper = await mountSuspended(MeasurementVideo, {
    props: { measurement: baseMeasurement(overrides), ...(scope ? { scope } : {}) },
  })
  await flush()
  return wrapper
}

describe('MeasurementVideo — 吹きかけのときの録画', () => {
  beforeEach(() => {
    fetchMeasurementVideoMock.mockReset()
    fetchMeasurementVideoMock.mockResolvedValue(null)
    fetchFacePhotoMock.mockReset()
    fetchFacePhotoMock.mockResolvedValue(null)
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => VIDEO),
      revokeObjectURL: vi.fn(),
    })
  })

  it('見出し・測定日時・「録画を再生」を出し、開いた時点では動画を取らない', async () => {
    const wrapper = await mountVideo()
    expect(wrapper.find('h4').text()).toBe('吹きかけのときの録画')
    const expected = new Date('2026-09-12T00:33:00Z').toLocaleString('ja-JP', {
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    })
    expect(wrapper.text()).toContain(expected)
    expect(wrapper.find('[data-testid="measurement-video-play"]').text()).toBe('録画を再生')
    expect(fetchMeasurementVideoMock).not.toHaveBeenCalled()
    expect(wrapper.find('video').exists()).toBe(false)
    expect(wrapper.find('[data-testid="measurement-video-player"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('「録画を再生」を押すと取得して <video controls autoplay> を出し、「閉じる」で消して revoke する', async () => {
    fetchMeasurementVideoMock.mockResolvedValueOnce(VIDEO)
    const wrapper = await mountVideo()
    await wrapper.find('[data-testid="measurement-video-play"]').trigger('click')
    await flush()
    expect(fetchMeasurementVideoMock).toHaveBeenCalledWith('m-1', 'default')
    const video = wrapper.find('video')
    expect(video.attributes('src')).toBe(VIDEO)
    expect(video.attributes()).toHaveProperty('controls')
    expect(video.attributes()).toHaveProperty('autoplay')
    await wrapper.find('[data-testid="measurement-video-close"]').trigger('click')
    expect(wrapper.find('[data-testid="measurement-video-player"]').exists()).toBe(false)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(VIDEO)
    wrapper.unmount()
  })

  it("scope prop を渡すと動画・写真の取得にそのまま使う ('tenko-monitor')", async () => {
    const wrapper = await mountVideo({ face_photo_url: 'https://example.com/face.jpg' }, 'tenko-monitor')
    expect(fetchFacePhotoMock).toHaveBeenCalledWith('m-1', 'tenko-monitor')
    await wrapper.find('[data-testid="measurement-video-play"]').trigger('click')
    await flush()
    expect(fetchMeasurementVideoMock).toHaveBeenCalledWith('m-1', 'tenko-monitor')
    wrapper.unmount()
  })

  it('取得に失敗 (null) したら「録画を取得できませんでした」を赤字で出す', async () => {
    const wrapper = await mountVideo()
    await wrapper.find('[data-testid="measurement-video-play"]').trigger('click')
    await flush()
    const err = wrapper.find('[data-testid="measurement-video-error"]')
    expect(err.text()).toBe('録画を取得できませんでした')
    expect(err.classes()).toContain('text-red-600')
    expect(wrapper.find('video').exists()).toBe(false)
    wrapper.unmount()
  })

  it('取り終える前に閉じたら、後から届いた URL は revoke して出さない', async () => {
    let resolveFetch!: (v: string | null) => void
    fetchMeasurementVideoMock.mockImplementationOnce(() => new Promise(resolve => { resolveFetch = resolve }))
    const wrapper = await mountVideo()
    await wrapper.find('[data-testid="measurement-video-play"]').trigger('click')
    expect(wrapper.text()).toContain('録画を取得しています...')
    await wrapper.find('[data-testid="measurement-video-close"]').trigger('click')
    resolveFetch(VIDEO)
    await flush()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(VIDEO)
    expect(wrapper.find('video').exists()).toBe(false)
    wrapper.unmount()
  })

  it('取り終える前に閉じて、後から null が届いても何もしない', async () => {
    let resolveFetch!: (v: string | null) => void
    fetchMeasurementVideoMock.mockImplementationOnce(() => new Promise(resolve => { resolveFetch = resolve }))
    const wrapper = await mountVideo()
    await wrapper.find('[data-testid="measurement-video-play"]').trigger('click')
    await wrapper.find('[data-testid="measurement-video-close"]').trigger('click')
    resolveFetch(null)
    await flush()
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="measurement-video-player"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('webm の長さ (Infinity) の回避: 末尾へ飛ばして長さを確定させ、頭に戻す', async () => {
    fetchMeasurementVideoMock.mockResolvedValueOnce(VIDEO)
    const wrapper = await mountVideo()
    await wrapper.find('[data-testid="measurement-video-play"]').trigger('click')
    await flush()
    const el = wrapper.find('video').element as HTMLVideoElement
    Object.defineProperty(el, 'duration', { value: Infinity, configurable: true })
    await wrapper.find('video').trigger('loadedmetadata')
    expect(el.currentTime).toBe(1e101)
    await wrapper.find('video').trigger('timeupdate')
    expect(el.currentTime).toBe(0)
    wrapper.unmount()
  })

  it('顔写真があれば 96×96 で出し、unmount で写真と動画の URL を revoke する', async () => {
    fetchFacePhotoMock.mockResolvedValueOnce(PHOTO)
    fetchMeasurementVideoMock.mockResolvedValueOnce(VIDEO)
    const wrapper = await mountVideo({ face_photo_url: 'https://example.com/face.jpg' })
    const img = wrapper.find('[data-testid="measurement-video-face"]')
    expect(img.attributes('src')).toBe(PHOTO)
    expect(img.classes()).toEqual(expect.arrayContaining(['w-24', 'h-24', 'rounded-lg', 'object-cover']))
    await wrapper.find('[data-testid="measurement-video-play"]').trigger('click')
    await flush()
    wrapper.unmount()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(PHOTO)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(VIDEO)
  })

  it('face_photo_url が無ければ写真を取らず出さない', async () => {
    const wrapper = await mountVideo({ face_photo_url: null })
    expect(fetchFacePhotoMock).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="measurement-video-face"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('写真の取得が null なら写真を出さない', async () => {
    const wrapper = await mountVideo({ face_photo_url: 'https://example.com/face.jpg' })
    expect(fetchFacePhotoMock).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="measurement-video-face"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('unmount 後に写真が届いたら revoke して出さない', async () => {
    let resolvePhoto!: (v: string | null) => void
    fetchFacePhotoMock.mockImplementationOnce(() => new Promise(resolve => { resolvePhoto = resolve }))
    const wrapper = await mountSuspended(MeasurementVideo, {
      props: { measurement: baseMeasurement({ face_photo_url: 'https://example.com/face.jpg' }) },
    })
    wrapper.unmount()
    resolvePhoto(PHOTO)
    await flush()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(PHOTO)
  })

  it('video_url が無い測定では何も出さず、写真も動画も取らない', async () => {
    const wrapper = await mountVideo({ video_url: null, face_photo_url: 'https://example.com/face.jpg' })
    expect(wrapper.find('[data-testid="measurement-video"]').exists()).toBe(false)
    expect(fetchFacePhotoMock).not.toHaveBeenCalled()
    expect(fetchMeasurementVideoMock).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})
