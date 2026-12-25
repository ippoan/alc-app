import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const api = vi.hoisted(() => ({ requestPageUpdate: vi.fn(), requestPageReload: vi.fn(), getVeinStudyCheck: vi.fn() }))
vi.mock('~/utils/api', () => api)

import {
  pageUpdateText, runPageReload, runPageUpdate,
  PAGE_UPDATE_POLL_MAX, PAGE_UPDATE_POLL_MS, PAGE_UPDATE_CONFIRM_DELAY_MS, PAGE_UPDATE_CONFIRM_TRIES,
} from '~/utils/page-update'

const done = (payload: Record<string, unknown>) => ({ pending: false, payload: { done: true, ...payload } })
const STARTED = done({ ok: true, result: { from_version: 'v1' } })
const LATEST = done({ ok: false, error: 'no_update', app_version: 'v2' })
/** 1 回の問い合わせ (命令 → 2 秒後の返事) + その前の待ち */
const ONE_ASK = PAGE_UPDATE_POLL_MS
const CONFIRM = PAGE_UPDATE_CONFIRM_DELAY_MS + ONE_ASK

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
    // 版を添える端末は、すでに最新で立ち上がっている
    expect(pageUpdateText({ done: true, ok: false, error: 'no_update', app_version: 'v0.0.680' } as never)).toBe('すでに最新の版です (v0.0.680)')
    expect(pageUpdateText({ done: true, ok: false, error: 'not_accepted', app_version: 'v2' } as never)).toBe('この端末は受けませんでした (画面 v2)')
    expect(pageUpdateText({ done: true, ok: false, error: 'not_accepted' } as never)).toBe('この端末は受けませんでした (画面 不明)')
    expect(pageUpdateText({ done: true, ok: false, error: 'x' } as never)).toBe('画面を更新できませんでした (x)')
    expect(pageUpdateText({ done: true, ok: false } as never)).toBe('画面を更新できませんでした (理由不明)')
  })
})

describe('runPageUpdate', () => {
  it('★ 始めたら待って問い直し、新しい版 (no_update) で立ち上がっていれば「更新が終わりました (版)」。途中経過を知らせる', async () => {
    api.getVeinStudyCheck
      .mockResolvedValueOnce({ pending: true })
      .mockResolvedValueOnce(STARTED)
      .mockResolvedValueOnce(LATEST)
    const progress = vi.fn()
    const p = runPageUpdate('alarm-x', progress)
    await vi.advanceTimersByTimeAsync(ONE_ASK * 2 + CONFIRM)
    await expect(p).resolves.toBe('更新が終わりました (v2)')
    expect(progress).toHaveBeenCalledWith('更新を始めました (v1 から)。新しい版で立ち上がるのを待っています…')
    expect(api.requestPageUpdate).toHaveBeenCalledTimes(2)
    expect(api.requestPageUpdate).toHaveBeenCalledWith('alarm-x')
  })

  it('問い直しで返事が無い・まだ始めた返事なら問い直し続け、版の無い古い画面の no_update でも終わりにする', async () => {
    api.getVeinStudyCheck.mockResolvedValueOnce(STARTED)
    // 1 回目の問い直し: 返事が来ない (読み込み直しの最中)
    for (let i = 0; i < PAGE_UPDATE_POLL_MAX; i++) api.getVeinStudyCheck.mockResolvedValueOnce({ pending: true })
    // 2 回目: まだ始めた返事 / 3 回目: 古い画面は版を添えない
    api.getVeinStudyCheck.mockResolvedValueOnce(STARTED).mockResolvedValueOnce(done({ ok: false, error: 'no_update' }))
    const p = runPageUpdate('alarm-x')
    await vi.advanceTimersByTimeAsync(ONE_ASK + (PAGE_UPDATE_CONFIRM_DELAY_MS + ONE_ASK * PAGE_UPDATE_POLL_MAX) + CONFIRM * 2)
    await expect(p).resolves.toBe('更新が終わりました (新しい版)')
  })

  it('問い直しの回数が尽きたら「終わったかは確かめられませんでした」', async () => {
    api.getVeinStudyCheck.mockResolvedValueOnce(STARTED)
    api.getVeinStudyCheck.mockResolvedValue(done({ ok: false, error: 'device_busy' }))
    const p = runPageUpdate('alarm-x')
    await vi.advanceTimersByTimeAsync(ONE_ASK + CONFIRM * PAGE_UPDATE_CONFIRM_TRIES)
    await expect(p).resolves.toBe('更新を始めました (v1 から)。終わったかは確かめられませんでした')
  })

  it('始められなければその理由を返し、問い直さない', async () => {
    api.getVeinStudyCheck.mockResolvedValueOnce(done({ ok: false, error: 'device_busy' }))
    const p = runPageUpdate('alarm-x')
    await vi.advanceTimersByTimeAsync(ONE_ASK)
    await expect(p).resolves.toBe('使用中でした。空いてからもう一度')
    expect(api.requestPageUpdate).toHaveBeenCalledTimes(1)
  })

  it('最初の返事が無いまま回数が尽きたら「返事がありません」', async () => {
    api.getVeinStudyCheck.mockResolvedValue({ pending: false, payload: { done: false } })
    const p = runPageUpdate('alarm-x')
    await vi.advanceTimersByTimeAsync(ONE_ASK * PAGE_UPDATE_POLL_MAX)
    await expect(p).resolves.toContain('返事がありません')
  })

  it('命令が出せなければその理由 (Error でなければ決まった文言)', async () => {
    api.requestPageUpdate.mockRejectedValueOnce(new Error('ログインが必要です'))
    await expect(runPageUpdate('alarm-x')).resolves.toBe('ログインが必要です')
    api.requestPageUpdate.mockRejectedValueOnce('x')
    await expect(runPageUpdate('alarm-x')).resolves.toBe('画面を更新できませんでした')
  })
})

describe('runPageReload (強制で開き直す)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    api.requestPageReload.mockReset().mockResolvedValue({ id: 'cmd-2' })
  })
  afterEach(() => { vi.useRealTimers() })

  it.each([
    [{ done: true, ok: true }, '開き直しています'],
    [{ done: true, ok: false, error: 'device_busy' }, '点呼・測定・通話か'],
    [{ done: true, ok: false, error: 'not_accepted', app_version: 'v1' }, 'この端末は受けませんでした (画面 v1)'],
  ])('返事 %o', async (payload, text) => {
    api.getVeinStudyCheck.mockReset().mockResolvedValue({ pending: false, payload })
    const p = runPageReload('alarm-x')
    await vi.advanceTimersByTimeAsync(PAGE_UPDATE_POLL_MS)
    expect(await p).toContain(text)
    expect(api.requestPageReload).toHaveBeenCalledWith('alarm-x')
  })

  it('返事なし・送れないときも投げずに文言で返す', async () => {
    api.getVeinStudyCheck.mockReset().mockResolvedValue({ pending: true })
    const p = runPageReload('alarm-x')
    await vi.advanceTimersByTimeAsync(PAGE_UPDATE_POLL_MS * PAGE_UPDATE_POLL_MAX)
    expect(await p).toContain('返事がありません')
    api.requestPageReload.mockRejectedValueOnce(new Error('ログインが必要です'))
    expect(await runPageReload('a')).toBe('ログインが必要です')
    api.requestPageReload.mockRejectedValueOnce('x')
    expect(await runPageReload('a')).toBe('画面を開き直せませんでした')
  })
})
