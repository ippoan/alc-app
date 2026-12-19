// 旧アルコール検知機の記録を頼んで待つ (Refs ippoan/alc-app#1114)
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { fetchLegacyAlcReplies, isOwnLegacyAlcRequest, LEGACY_ALC_NOT_CONNECTED } from '~/utils/legacy-alc-request'

const { requestLegacyAlcRead, getLegacyAlcReplies } = vi.hoisted(() => ({ requestLegacyAlcRead: vi.fn(), getLegacyAlcReplies: vi.fn() }))
vi.mock('~/utils/api', () => ({ requestLegacyAlcRead, getLegacyAlcReplies }))

const httpError = (status: number) => Object.assign(new Error('x'), { status })

beforeEach(() => {
  vi.useFakeTimers()
  requestLegacyAlcRead.mockReset().mockResolvedValue({ id: 'c1' })
  getLegacyAlcReplies.mockReset().mockResolvedValue({ pending: true })
})
afterEach(() => vi.useRealTimers())

describe('fetchLegacyAlcReplies', () => {
  it('★ 頼んでから 1 秒ごとに聞き、揃ったら返す', async () => {
    const replies = [{ done: true, ok: false, reason: 'x' }]
    getLegacyAlcReplies.mockResolvedValueOnce({ pending: true }).mockResolvedValueOnce({ replies })
    const p = fetchLegacyAlcReplies(() => false)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(getLegacyAlcReplies.mock.calls).toEqual([['c1']])
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await p).toBe(replies)
  })

  it('★ 40 秒待って返事が無ければ「つながりません」', async () => {
    const p = expect(fetchLegacyAlcReplies(() => false)).rejects.toThrow(LEGACY_ALC_NOT_CONNECTED)
    await vi.advanceTimersByTimeAsync(40_000)
    await p
    expect(getLegacyAlcReplies).toHaveBeenCalledTimes(40)
  })

  it('★ 購読している画面が無い (404) も「つながりません」。ほかの失敗はそのまま', async () => {
    requestLegacyAlcRead.mockRejectedValueOnce(httpError(404))
    await expect(fetchLegacyAlcReplies(() => false)).rejects.toThrow(LEGACY_ALC_NOT_CONNECTED)
    const e = httpError(403)
    requestLegacyAlcRead.mockRejectedValueOnce(e)
    await expect(fetchLegacyAlcReplies(() => false)).rejects.toBe(e)
  })

  it('★ タブを離れたら聞くのをやめる', async () => {
    let left = false
    const p = fetchLegacyAlcReplies(() => left)
    await vi.advanceTimersByTimeAsync(1_000)
    left = true
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await p).toBeNull()
    expect(getLegacyAlcReplies).toHaveBeenCalledTimes(1)
  })
})

describe('isOwnLegacyAlcRequest', () => {
  it('★ 合図が依頼の番号より先に届いても、番号が返るのを待って自分の依頼だと分かる', async () => {
    let answer!: (v: { id: string }) => void
    requestLegacyAlcRead.mockReturnValue(new Promise((r) => { answer = r }))
    void fetchLegacyAlcReplies(() => true)
    const own = isOwnLegacyAlcRequest('own-1')
    const other = isOwnLegacyAlcRequest('other-1')
    answer({ id: 'own-1' })
    expect(await own).toBe(true)
    expect(await other).toBe(false)
  })

  it('依頼が失敗しても、ほかの依頼への答えを止めない', async () => {
    requestLegacyAlcRead.mockRejectedValueOnce(httpError(404))
    const failed = fetchLegacyAlcReplies(() => false).catch(() => {})
    expect(await isOwnLegacyAlcRequest('other-2')).toBe(false)
    await failed
  })
})
