import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { withSetup } from '../helpers/with-setup'
import { deskSeatId } from '~/utils/desk-session'
import { DESK_LOGIN_RETRY_MS, useDeskLogin, useDeskLoginControls } from '~/composables/useDeskLogin'

const auth = vi.hoisted(() => ({
  enterDeskLogin: vi.fn((_token: string, _refresh: () => Promise<void>) => {}),
  leaveDeskLogin: vi.fn(),
  loginWithGoogleRedirect: vi.fn(),
}))
mockNuxtImport('useAuth', () => () => auth)
const api = vi.hoisted(() => ({ flag: false, fetchDeskToken: vi.fn(), endDeskSession: vi.fn() }))
vi.mock('~/utils/desk-session', async () => ({
  deskSeatId: (await import('vue')).ref(null),
  hasDeskLoginFlag: () => api.flag,
  setDeskLoginFlag: (on: boolean) => { api.flag = on },
  fetchDeskToken: api.fetchDeskToken,
  endDeskSession: api.endDeskSession,
}))

const MIN = 60_000

describe('useDeskLogin', () => {
  const active = ref(true)
  let unmount: (() => void) | null = null
  function mount() {
    const [res, app] = withSetup(() => useDeskLogin(() => active.value))
    unmount = () => app.unmount()
    return res
  }
  const token = (n: number, sessionMin = 600) => ({ token: `t${n}`, seatId: 'desk-1', ttlMs: 60 * MIN, sessionExpiresAtMs: Date.now() + sessionMin * MIN })

  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    api.fetchDeskToken.mockReset()
    api.flag = true
    active.value = true
  })
  afterEach(() => {
    unmount?.()
    unmount = null
    vi.useRealTimers()
  })

  it('★ 保っていない PC では問い合わせず、すぐ画面を出す', () => {
    api.flag = false
    expect(mount().ready.value).toBe(true)
    expect(api.fetchDeskToken).not.toHaveBeenCalled()
  })

  it('★ 復元を試し終えてから画面を出し、切れる 10 分前に取り直す', async () => {
    api.fetchDeskToken.mockImplementation(async () => token(api.fetchDeskToken.mock.calls.length))
    const { ready } = mount()
    expect(ready.value).toBe(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(ready.value).toBe(true)
    expect(auth.enterDeskLogin).toHaveBeenLastCalledWith('t1', expect.any(Function))
    expect(useDeskLoginControls().keptUntil.value).not.toBeNull()
    expect(deskSeatId.value).toBe('desk-1')
    await vi.advanceTimersByTimeAsync(50 * MIN)
    expect(auth.enterDeskLogin).toHaveBeenLastCalledWith('t2', expect.any(Function))
  })

  it('★ 朝の期限が来たら確かめて、切れていればログインの案内に戻す', async () => {
    api.fetchDeskToken.mockResolvedValueOnce(token(1, 20)).mockResolvedValueOnce(null)
    mount()
    await vi.advanceTimersByTimeAsync(20 * MIN + 1000)
    expect(api.fetchDeskToken).toHaveBeenCalledTimes(2)
    expect(api.flag).toBe(false)
    expect(auth.leaveDeskLogin).toHaveBeenCalledTimes(1)
    expect(useDeskLoginControls().keptUntil.value).toBeNull()
    expect(deskSeatId.value).toBeNull()
  })

  it('★ 通信の失敗では捨てず、1 分後にやり直す', async () => {
    api.fetchDeskToken.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(token(1))
    const { ready } = mount()
    await vi.advanceTimersByTimeAsync(0)
    expect(ready.value).toBe(true)
    expect(api.flag).toBe(true)
    await vi.advanceTimersByTimeAsync(DESK_LOGIN_RETRY_MS)
    expect(auth.enterDeskLogin).toHaveBeenCalledTimes(1)
  })

  it('★ 401 の取り直しは 1 本にまとめ、取れなければ投げる', async () => {
    api.fetchDeskToken.mockResolvedValueOnce(token(1))
    mount()
    await vi.advanceTimersByTimeAsync(0)
    const refresh = auth.enterDeskLogin.mock.calls[0]![1]
    api.fetchDeskToken.mockResolvedValueOnce(token(2))
    await Promise.all([refresh(), refresh()])
    expect(api.fetchDeskToken).toHaveBeenCalledTimes(2)
    api.fetchDeskToken.mockResolvedValueOnce(null)
    await expect(refresh()).rejects.toThrow('再ログイン')
  })

  it('★ ほかの役割へ移ったら手放し、戻ったら復元する。離れる前の返事 (成功・失敗) は使わない', async () => {
    let done!: (v: unknown) => void
    api.fetchDeskToken.mockReturnValueOnce(new Promise((r) => { done = r }))
    const { ready } = mount()
    active.value = false
    await vi.advanceTimersByTimeAsync(0)
    expect(auth.leaveDeskLogin).toHaveBeenCalledTimes(1)
    api.fetchDeskToken.mockResolvedValueOnce(token(2))
    active.value = true
    await vi.advanceTimersByTimeAsync(0)
    expect(ready.value).toBe(true)
    done(token(1))
    await vi.advanceTimersByTimeAsync(0)
    expect(auth.enterDeskLogin.mock.calls.map(c => c[0])).toEqual(['t2'])

    let fail!: (e: Error) => void
    api.fetchDeskToken.mockReturnValueOnce(new Promise((_, r) => { fail = r }))
    void auth.enterDeskLogin.mock.calls[0]![1]().catch(() => {})
    unmount!()
    unmount = null
    fail(new Error('late'))
    await vi.advanceTimersByTimeAsync(DESK_LOGIN_RETRY_MS)
    expect(api.fetchDeskToken).toHaveBeenCalledTimes(3)
  })

  it('★ 操作: LINE WORKS で保つログインを始める (会社を次回のために残す)', () => {
    api.flag = false
    const href = vi.fn()
    const original = window.location
    Object.defineProperty(window, 'location', { configurable: true, value: { origin: 'https://alc.example.com', set href(v: string) { href(v) } } })
    try {
      useDeskLoginControls().loginWithLineworks('example')
    }
    finally {
      Object.defineProperty(window, 'location', { configurable: true, value: original })
    }
    expect(api.flag).toBe(true)
    expect(localStorage.getItem('alc:lineworks-address')).toBe('example')
    const url = new URL(href.mock.calls[0]![0])
    expect(url.pathname).toBe('/oauth/lineworks/redirect')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      address: 'example', redirect_uri: 'https://alc.example.com/?role=tenko_desk', keep: 'tenko_desk',
    })
    localStorage.clear()
  })

  it('★ 操作: 保つログインを始める・やめる', () => {
    api.flag = false
    const c = useDeskLoginControls()
    c.login()
    expect(api.flag).toBe(true)
    expect(auth.loginWithGoogleRedirect).toHaveBeenCalledWith('/?role=tenko_desk', { keepDesk: true })
    c.end()
    expect(api.endDeskSession).toHaveBeenCalledTimes(1)
    expect(auth.leaveDeskLogin).toHaveBeenCalledTimes(1)
  })
})
