import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import TenkoReportAudio from '~/components/TenkoReportAudio.vue'

// 業務後点呼の運行報告の音声を押したら取得して <audio> で再生する (Refs yhonda-ohishi-alc/alc-app#676)

const fetchReportAudioMock = vi.fn(async (..._a: any[]) => null as string | null)

vi.mock('~/utils/api', () => ({
  fetchReportAudio: (...args: any[]) => fetchReportAudioMock(...args),
}))

const webmBlobToMp3Mock = vi.fn(async (_b: Blob) => new Blob(['mp3'], { type: 'audio/mpeg' }))

vi.mock('~/utils/audio-mp3', () => ({
  webmBlobToMp3: (b: Blob) => webmBlobToMp3Mock(b),
}))

const flush = () => new Promise(resolve => setTimeout(resolve, 0))
const revoke = vi.fn()

function mount(props: Record<string, unknown> = {}) {
  return mountSuspended(TenkoReportAudio, {
    props: { sessionId: 's-1', kind: 'vehicle_road', hasAudio: true, ...props },
  })
}

describe('TenkoReportAudio — 運行報告の音声', () => {
  beforeEach(() => {
    fetchReportAudioMock.mockReset()
    fetchReportAudioMock.mockResolvedValue(null)
    revoke.mockClear()
    vi.stubGlobal('URL', { createObjectURL: vi.fn(), revokeObjectURL: revoke })
  })

  it('hasAudio が false なら何も出さず、取得もしない', async () => {
    const w = await mount({ hasAudio: false })
    expect(w.find('[data-testid="report-audio"]').exists()).toBe(false)
    expect(fetchReportAudioMock).not.toHaveBeenCalled()
    w.unmount()
  })

  it('押すまで取得しない。押すと席の鍵で取得して <audio controls> で再生し、unmount で URL を解放する', async () => {
    let resolve!: (v: string | null) => void
    fetchReportAudioMock.mockReturnValueOnce(new Promise(r => { resolve = r }))
    const w = await mount({ kind: 'driver_alternation' })
    expect(fetchReportAudioMock).not.toHaveBeenCalled()
    expect(w.find('audio').exists()).toBe(false)
    await w.find('[data-testid="report-audio-play"]').trigger('click')
    expect(fetchReportAudioMock).toHaveBeenCalledWith('s-1', 'driver_alternation', 'tenko-monitor')
    const button = w.find('[data-testid="report-audio-play"]')
    expect(button.text()).toBe('読み込み中…')
    expect(button.attributes('disabled')).toBeDefined()
    resolve('blob:audio')
    await flush()
    const audio = w.find('audio')
    expect(audio.attributes('src')).toBe('blob:audio')
    expect(audio.attributes('controls')).toBeDefined()
    expect(w.find('[data-testid="report-audio-error"]').exists()).toBe(false)
    w.unmount()
    expect(revoke).toHaveBeenCalledWith('blob:audio')
  })

  it('取得に失敗したら 1 行の赤字を出し、もう一度押せる', async () => {
    const w = await mount({ scope: 'default' })
    await w.find('[data-testid="report-audio-play"]').trigger('click')
    await flush()
    expect(fetchReportAudioMock).toHaveBeenCalledWith('s-1', 'vehicle_road', 'default')
    expect(w.find('[data-testid="report-audio-error"]').text()).toBe('音声を読み込めませんでした')
    const button = w.find('[data-testid="report-audio-play"]')
    expect(button.text()).toBe('▶ 音声を再生')
    fetchReportAudioMock.mockResolvedValueOnce('blob:again')
    await button.trigger('click')
    await flush()
    expect(w.find('audio').attributes('src')).toBe('blob:again')
    expect(w.find('[data-testid="report-audio-error"]').exists()).toBe(false)
    w.unmount()
    expect(revoke).toHaveBeenCalledWith('blob:again')
  })

  it.each([['blob:late', 1], [null, 0]])('取得中に unmount したら、届いた URL (%s) は表示せず解放する', async (url, revoked) => {
    let resolve!: (v: string | null) => void
    fetchReportAudioMock.mockReturnValueOnce(new Promise(r => { resolve = r }))
    const w = await mount()
    await w.find('[data-testid="report-audio-play"]').trigger('click')
    w.unmount()
    resolve(url)
    await flush()
    expect(revoke).toHaveBeenCalledTimes(revoked)
  })
})

describe('TenkoReportAudio — MP3 で保存', () => {
  const WEBM = new Blob(['webm'], { type: 'audio/webm' })
  const fetchMock = vi.fn(async (_u: string) => ({ blob: async () => WEBM }))
  const create = vi.fn((_b: Blob) => 'blob:dl')
  const saved: Array<{ name: string, href: string }> = []

  beforeEach(() => {
    fetchReportAudioMock.mockReset()
    fetchReportAudioMock.mockResolvedValue('blob:audio')
    webmBlobToMp3Mock.mockClear()
    webmBlobToMp3Mock.mockResolvedValue(new Blob(['mp3'], { type: 'audio/mpeg' }))
    fetchMock.mockClear()
    create.mockClear()
    revoke.mockClear()
    saved.length = 0
    vi.stubGlobal('URL', { createObjectURL: create, revokeObjectURL: revoke })
    vi.stubGlobal('fetch', fetchMock)
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saved.push({ name: this.download, href: this.getAttribute('href')! })
    })
  })

  it('hasAudio のときだけ出る', async () => {
    const w = await mount({ hasAudio: false })
    expect(w.find('[data-testid="report-audio-mp3"]').exists()).toBe(false)
    w.unmount()
  })

  it('押すと音声を取り、MP3 に変換して 運行報告_<種類>_<点呼の日付>.mp3 で保存する。取った URL は解放する', async () => {
    let resolve!: (b: Blob) => void
    webmBlobToMp3Mock.mockReturnValueOnce(new Promise(r => { resolve = r }))
    const w = await mount({ kind: 'driver_alternation', tenkoDate: '2026-12-01T09:00:00+09:00' })
    const button = w.find('[data-testid="report-audio-mp3"]')
    expect(button.text()).toBe('MP3 で保存')
    await button.trigger('click')
    await flush()
    expect(button.text()).toBe('変換中…')
    expect(button.attributes('disabled')).toBeDefined()
    expect(fetchReportAudioMock).toHaveBeenCalledWith('s-1', 'driver_alternation', 'tenko-monitor')
    expect(fetchMock).toHaveBeenCalledWith('blob:audio')
    expect(webmBlobToMp3Mock).toHaveBeenCalledWith(WEBM)
    expect(revoke).toHaveBeenCalledWith('blob:audio')
    const mp3 = new Blob(['mp3'], { type: 'audio/mpeg' })
    resolve(mp3)
    await flush()
    expect(create).toHaveBeenCalledWith(mp3)
    expect(saved).toEqual([{ name: '運行報告_交替通告_2026-12-01.mp3', href: 'blob:dl' }])
    expect(revoke).toHaveBeenCalledWith('blob:dl')
    expect(button.text()).toBe('MP3 で保存')
    expect(w.find('[data-testid="report-audio-mp3-error"]').exists()).toBe(false)
    // 再生用の部品は出していない (保存のための取得は再生にしない)
    expect(w.find('audio').exists()).toBe(false)
    w.unmount()
  })

  it('再生で取得済みならその URL を使い、取り直さない・解放しない。日付が無ければ今日', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 0, 5, 12))
    const w = await mount()
    await w.find('[data-testid="report-audio-play"]').trigger('click')
    await flush()
    revoke.mockClear()
    await w.find('[data-testid="report-audio-mp3"]').trigger('click')
    await flush()
    expect(fetchReportAudioMock).toHaveBeenCalledTimes(1)
    expect(revoke).not.toHaveBeenCalledWith('blob:audio')
    expect(saved).toEqual([{ name: '運行報告_車両道路_2026-01-05.mp3', href: 'blob:dl' }])
    vi.useRealTimers()
    w.unmount()
  })

  it('変換できなければ 1 行出して元の webm を保存する', async () => {
    webmBlobToMp3Mock.mockRejectedValueOnce(new Error('EncodingError'))
    const w = await mount({ tenkoDate: '2026-12-02' })
    await w.find('[data-testid="report-audio-mp3"]').trigger('click')
    await flush()
    expect(w.find('[data-testid="report-audio-mp3-error"]').text()).toBe('MP3 に変換できませんでした')
    expect(create).toHaveBeenCalledWith(WEBM)
    expect(saved).toEqual([{ name: '運行報告_車両道路_2026-12-02.webm', href: 'blob:dl' }])
    w.unmount()
  })

  it('音声を取れなければ読み込めない旨を出し、何も保存しない', async () => {
    fetchReportAudioMock.mockResolvedValueOnce(null)
    const w = await mount()
    await w.find('[data-testid="report-audio-mp3"]').trigger('click')
    await flush()
    expect(w.find('[data-testid="report-audio-error"]').text()).toBe('音声を読み込めませんでした')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(saved).toEqual([])
    expect(w.find('[data-testid="report-audio-mp3"]').attributes('disabled')).toBeUndefined()
    w.unmount()
  })
})
