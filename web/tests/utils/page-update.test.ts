import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const api = vi.hoisted(() => ({ requestPageUpdate: vi.fn(), getVeinStudyCheck: vi.fn() }))
vi.mock('~/utils/api', () => api)

import { pageUpdateText, runPageUpdate, PAGE_UPDATE_POLL_MAX, PAGE_UPDATE_POLL_MS } from '~/utils/page-update'

beforeEach(() => {
  vi.useFakeTimers()
  api.requestPageUpdate.mockReset().mockResolvedValue({ id: 'cmd-1' })
  api.getVeinStudyCheck.mockReset()
})
afterEach(() => vi.useRealTimers())

describe('pageUpdateText', () => {
  it('成功と各理由を文言にする', () => {
    expect(pageUpdateText({ done: true, ok: true, result: { from_version: 'v1' } } as never)).toBe('更新を始めました (v1 から)')
    expect(pageUpdateText({ done: true, ok: true } as never)).toBe('更新を始めました (不明 から)')
    expect(pageUpdateText({ done: true, ok: false, error: 'device_busy' } as never)).toBe('使用中でした。空いてからもう一度')
    expect(pageUpdateText({ done: true, ok: false, error: 'wrong_screen' } as never)).toContain('この画面では更新できません')
    expect(pageUpdateText({ done: true, ok: false, error: 'no_update' } as never)).toContain('新しい版が見つかりませんでした')
    expect(pageUpdateText({ done: true, ok: false, error: 'not_accepted', app_version: 'v2' } as never)).toBe('この端末は受けませんでした (画面 v2)')
    expect(pageUpdateText({ done: true, ok: false, error: 'not_accepted' } as never)).toBe('この端末は受けませんでした (画面 不明)')
    expect(pageUpdateText({ done: true, ok: false, error: 'x' } as never)).toBe('画面を更新できませんでした (x)')
    expect(pageUpdateText({ done: true, ok: false } as never)).toBe('画面を更新できませんでした (理由不明)')
  })
})

describe('runPageUpdate', () => {
  it('★ 宛先へ命令を出し、返事が来るまで待って文言で返す', async () => {
    api.getVeinStudyCheck
      .mockResolvedValueOnce({ pending: true })
      .mockResolvedValueOnce({ pending: false, payload: { done: true, ok: true, result: { from_version: 'v1' } } })
    const p = runPageUpdate('alarm-x')
    await vi.advanceTimersByTimeAsync(PAGE_UPDATE_POLL_MS * 2)
    await expect(p).resolves.toBe('更新を始めました (v1 から)')
    expect(api.requestPageUpdate).toHaveBeenCalledWith('alarm-x')
    expect(api.getVeinStudyCheck).toHaveBeenCalledWith('cmd-1')
  })

  it('返事が無いまま回数が尽きたら「返事がありません」', async () => {
    api.getVeinStudyCheck.mockResolvedValue({ pending: false, payload: { done: false } })
    const p = runPageUpdate('alarm-x')
    await vi.advanceTimersByTimeAsync(PAGE_UPDATE_POLL_MS * PAGE_UPDATE_POLL_MAX)
    await expect(p).resolves.toContain('返事がありません')
  })

  it('命令が出せなければその理由 (Error でなければ決まった文言)', async () => {
    api.requestPageUpdate.mockRejectedValueOnce(new Error('ログインが必要です'))
    await expect(runPageUpdate('alarm-x')).resolves.toBe('ログインが必要です')
    api.requestPageUpdate.mockRejectedValueOnce('x')
    await expect(runPageUpdate('alarm-x')).resolves.toBe('画面を更新できませんでした')
  })
})
