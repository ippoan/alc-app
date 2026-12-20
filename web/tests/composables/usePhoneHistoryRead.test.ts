import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { withSetup } from '../helpers/with-setup'

const h = vi.hoisted(() => ({ onMessage: null as any, off: vi.fn(), start: vi.fn(), stop: vi.fn(), send: vi.fn() }))
mockNuxtImport('useActiveRooms', () => () => ({
  start: h.start, stop: h.stop, sendPhoneHistory: h.send, onPhoneHistory: (fn: unknown) => { h.onMessage = fn; return h.off },
}))

import { PHONE_READ_ANSWER_MS, PHONE_READ_STALL_MS, usePhoneHistoryRead } from '~/composables/usePhoneHistoryRead'

describe('usePhoneHistoryRead', () => {
  let app: ReturnType<typeof withSetup>[1]
  let r: ReturnType<typeof usePhoneHistoryRead>
  const state = (s: string, left = 0, failed = 0) => h.onMessage({ action: 'state', state: s, left, failed })

  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks();
    [r, app] = withSetup(() => usePhoneHistoryRead())
  })
  afterEach(() => {
    app.unmount()
    vi.useRealTimers()
  })

  it('★ 依頼を送り、進み具合と終わりを出す。読めなかった台数も出す', () => {
    expect(h.start).toHaveBeenCalledTimes(1)
    state('reading') // 頼んでいないとき (5 分おきの読み取り) は出さない
    expect(r.message.value).toBeNull()
    r.read('02:00:00:00:00:0a')
    expect(h.send).toHaveBeenCalledWith({ action: 'read', mac: '02:00:00:00:00:0a' })
    h.onMessage({ action: 'read', mac: null })
    expect(r.isReading.value).toBe(true)
    state('reading')
    expect(r.message.value).toBe('携帯から読んでいます')
    state('reading', 2)
    expect(r.message.value).toContain('残り 2 台')
    state('done', 0, 1)
    expect([r.isReading.value, r.message.value]).toEqual([false, '取得しました (1 台は読めませんでした)'])
    r.read(null)
    state('done')
    expect(r.message.value).toBe('取得しました')
  })

  it('★ つないだ PC が居ない・途中で途切れた・着信中・読めなかったことを伝える', () => {
    r.read(null)
    vi.advanceTimersByTime(PHONE_READ_ANSWER_MS)
    expect([r.isReading.value, r.message.value]).toEqual([false, expect.stringContaining('見つかりません')])
    r.read(null)
    state('reading')
    vi.advanceTimersByTime(PHONE_READ_STALL_MS)
    expect(r.message.value).toContain('読み終わりませんでした')
    r.read(null)
    state('busy')
    expect(r.message.value).toContain('着信中')
    r.read(null)
    state('failed')
    expect(r.message.value).toContain('読めませんでした')
    app.unmount()
    expect([h.off, h.stop].map(f => f.mock.calls.length)).toEqual([1, 1])
  })
})
