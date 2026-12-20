import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readLegacyAlc } from '~/utils/legacy-alc-read'

const h = vi.hoisted(() => ({ fetch: vi.fn(), own: vi.fn() }))
vi.mock('~/utils/legacy-alc-request', () => ({ fetchLegacyAlcReplies: h.fetch }))
vi.mock('~/utils/legacy-alc-source', async importOriginal => ({ ...await importOriginal<object>(), answerLegacyAlcRead: h.own }))

describe('readLegacyAlc', () => {
  const show = vi.fn()
  let cancelled = false
  const isCancelled = () => cancelled
  beforeEach(() => {
    vi.resetAllMocks()
    cancelled = false
    h.own.mockResolvedValue('自分')
    h.fetch.mockResolvedValue(['ほか'])
  })

  it('★ フォルダの無い PC では、旧検知機の PC に頼んで渡す。つながらなければ投げる', async () => {
    await readLegacyAlc(['', ''], isCancelled, show)
    expect(show.mock.calls).toEqual([[['ほか'], '旧検知機の PC の記録']])
    expect(h.own).not.toHaveBeenCalled()
    h.fetch.mockRejectedValue(new Error('つながりません'))
    await expect(readLegacyAlc(['', ''], isCancelled, show)).rejects.toThrow('つながりません')
  })

  it('★ フォルダを保存した PC では自分の記録を先に渡し、ほかの PC の分が届いたら合わせて渡す。つながらなくても投げない', async () => {
    await readLegacyAlc(['C:\\x', ''], isCancelled, show)
    expect(show.mock.calls).toEqual([[['自分'], 'この PC の記録'], [['自分', 'ほか'], 'この PC とほかの旧検知機の PC の記録']])
    show.mockClear()
    h.fetch.mockRejectedValue(new Error('つながりません'))
    await readLegacyAlc(['C:\\x', ''], isCancelled, show)
    expect(show).toHaveBeenCalledTimes(1)
  })

  it('★ 途中でやめたら渡さない', async () => {
    h.fetch.mockImplementation(async () => {
      cancelled = true
      return ['ほか']
    })
    await readLegacyAlc(['', ''], isCancelled, show)
    expect(show).not.toHaveBeenCalled()
    h.fetch.mockResolvedValue(null)
    await readLegacyAlc(['', ''], isCancelled, show)
    await readLegacyAlc(['C:\\x', ''], isCancelled, show)
    expect(show).not.toHaveBeenCalled()
    cancelled = false
    h.fetch.mockImplementation(async () => {
      cancelled = true
      return ['ほか']
    })
    await readLegacyAlc(['C:\\x', ''], isCancelled, show)
    expect(show).toHaveBeenCalledTimes(1)
  })
})
