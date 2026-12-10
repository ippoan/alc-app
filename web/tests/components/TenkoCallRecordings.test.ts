import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import TenkoCallRecordings from '~/components/TenkoCallRecordings.vue'
import type { CallRecording } from '~/utils/api'

// 点呼の詳細の「通話の録画」(Refs ippoan/alc-app#870)。一覧を側ごとに seq 順で並べ、押した 1 本を取り切って再生する。

const listMock = vi.fn()
const fetchMock = vi.fn()
vi.mock('~/utils/api', () => ({
  listCallRecordings: (...args: unknown[]) => listMock(...args),
  fetchCallRecording: (...args: unknown[]) => fetchMock(...args),
}))

const rec = (side: 'driver' | 'manager', seq: number): CallRecording => ({
  name: `${side}-${seq}.webm`, side, seq, size: 100, uploaded: '2026-12-10T00:00:00Z',
})
const t = (id: string) => `[data-testid="${id}"]`

let revoked: string[] = []
beforeEach(() => {
  listMock.mockReset().mockResolvedValue([rec('manager', 0), rec('driver', 1), rec('driver', 0)])
  fetchMock.mockReset().mockResolvedValue('blob:rec')
  revoked = []
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((u: string) => { revoked.push(u) })
})
afterEach(() => {
  vi.restoreAllMocks()
})

async function mountIt(props: Record<string, unknown> = { sessionId: 's1' }) {
  const w = await mountSuspended(TenkoCallRecordings, { props })
  await flushPromises()
  return w
}

describe('TenkoCallRecordings', () => {
  it('★ 側ごとに分けて seq 順に並べる。既定の scope は tenko-monitor', async () => {
    const w = await mountIt()

    expect(listMock).toHaveBeenCalledWith('s1', 'tenko-monitor')
    expect(w.find('h4').text()).toBe('通話の録画 (7 日で消えます)')
    const driver = w.find(t('call-recordings-driver'))
    expect(driver.text()).toContain('運転者の端末で録った')
    expect(driver.findAll(t('call-recording-play')).map(b => b.text())).toEqual(['1 本目', '2 本目'])
    expect(w.find(t('call-recordings-manager')).text()).toContain('運行管理者側で録った')
  })

  it('一覧が空なら節ごと出さない', async () => {
    listMock.mockResolvedValue([])
    const w = await mountIt()
    expect(w.find(t('call-recordings')).exists()).toBe(false)
  })

  it('一覧を取れなければ節ごと出さない', async () => {
    listMock.mockRejectedValue(new Error('x'))
    const w = await mountIt()
    expect(w.find(t('call-recordings')).exists()).toBe(false)
  })

  it('片側だけなら、その側だけ出す', async () => {
    listMock.mockResolvedValue([rec('manager', 0)])
    const w = await mountIt({ sessionId: 's1', scope: 'manager-device' })
    expect(listMock).toHaveBeenCalledWith('s1', 'manager-device')
    expect(w.find(t('call-recordings-driver')).exists()).toBe(false)
    expect(w.find(t('call-recordings-manager')).exists()).toBe(true)
  })

  it('★ 押したら取り切ってから <video controls> で再生し、閉じたら URL を捨てる', async () => {
    let resolve!: (u: string) => void
    fetchMock.mockImplementationOnce(() => new Promise<string>((r) => { resolve = r }))
    const w = await mountIt()

    await w.findAll(t('call-recording-play'))[0]!.trigger('click')
    expect(fetchMock).toHaveBeenCalledWith('s1', 'driver-0.webm', 'tenko-monitor')
    expect(w.find(t('call-recording-loading')).exists()).toBe(true)
    resolve('blob:first')
    await flushPromises()
    const video = w.find(t('call-recording-video'))
    expect(video.attributes('src')).toBe('blob:first')
    expect(video.attributes()).toHaveProperty('controls')

    await w.find(t('call-recording-close')).trigger('click')
    expect(revoked).toEqual(['blob:first'])
    expect(w.find(t('call-recording-player')).exists()).toBe(false)
  })

  it('★ 取り終える前に別の区切りを押したら、遅れて届いた URL は使わずに捨てる', async () => {
    const pending: Array<(u: string | null) => void> = []
    fetchMock.mockImplementation(() => new Promise<string | null>((r) => { pending.push(r) }))
    const w = await mountIt()
    const plays = w.findAll(t('call-recording-play'))

    await plays[0]!.trigger('click')
    await plays[1]!.trigger('click')
    pending[0]!('blob:late')
    pending[1]!('blob:second')
    await flushPromises()

    expect(revoked).toEqual(['blob:late'])
    expect(w.find(t('call-recording-video')).attributes('src')).toBe('blob:second')

    // 遅れて届いたのが null でも捨てるだけ
    await plays[2]!.trigger('click')
    await w.find(t('call-recording-close')).trigger('click')
    pending[2]!(null)
    await flushPromises()
    expect(w.find(t('call-recording-player')).exists()).toBe(false)
  })

  it('取れなければ「録画を取得できませんでした」', async () => {
    fetchMock.mockResolvedValue(null)
    const w = await mountIt()
    await w.findAll(t('call-recording-play'))[0]!.trigger('click')
    await flushPromises()
    expect(w.find(t('call-recording-error')).text()).toBe('録画を取得できませんでした')
  })

  it('webm の長さ (Infinity) の回避を video に付けている', async () => {
    const w = await mountIt()
    await w.findAll(t('call-recording-play'))[0]!.trigger('click')
    await flushPromises()
    const el = w.find(t('call-recording-video')).element as HTMLVideoElement
    Object.defineProperty(el, 'duration', { value: Infinity, configurable: true })
    await w.find(t('call-recording-video')).trigger('loadedmetadata')
    expect(el.currentTime).toBe(1e101)
    await w.find(t('call-recording-video')).trigger('timeupdate')
    expect(el.currentTime).toBe(0)
  })

  it('点呼が変わったら取り直し、再生中の URL を捨てる。unmount でも捨てる', async () => {
    const w = await mountIt()
    await w.findAll(t('call-recording-play'))[0]!.trigger('click')
    await flushPromises()

    await w.setProps({ sessionId: 's2' })
    await flushPromises()
    expect(listMock).toHaveBeenLastCalledWith('s2', 'tenko-monitor')
    expect(revoked).toEqual(['blob:rec'])

    await w.findAll(t('call-recording-play'))[0]!.trigger('click')
    await flushPromises()
    w.unmount()
    expect(revoked).toEqual(['blob:rec', 'blob:rec'])
  })
})
