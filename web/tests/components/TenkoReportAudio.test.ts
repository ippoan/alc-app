import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import TenkoReportAudio from '~/components/TenkoReportAudio.vue'

// 業務後点呼の運行報告の音声を押したら取得して <audio> で再生する (Refs yhonda-ohishi-alc/alc-app#676)

const fetchReportAudioMock = vi.fn(async (..._a: any[]) => null as string | null)

vi.mock('~/utils/api', () => ({
  fetchReportAudio: (...args: any[]) => fetchReportAudioMock(...args),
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
