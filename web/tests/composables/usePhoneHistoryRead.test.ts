import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { nextTick, ref } from 'vue'
import { withSetup } from '../helpers/with-setup'

const h = vi.hoisted(() => ({ onMessage: null as any, watching: null as any, off: vi.fn(), start: vi.fn(), stop: vi.fn(), send: vi.fn() }))
mockNuxtImport('useActiveRooms', () => () => ({
  isWatching: h.watching, start: h.start, stop: h.stop, sendPhoneHistory: h.send, onPhoneHistory: (fn: unknown) => { h.onMessage = fn; return h.off },
}))

import { PHONE_READ_ANSWER_MS, PHONE_READ_STALL_MS, usePhoneHistoryRead } from '~/composables/usePhoneHistoryRead'

describe('usePhoneHistoryRead', () => {
  let app: ReturnType<typeof withSetup>[1]
  let r: ReturnType<typeof usePhoneHistoryRead>
  const state = (s: string, left = 0, failed = 0) => h.onMessage({ action: 'state', state: s, left, failed })

  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    h.watching = ref(false);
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

  it('★ つながったら登録済みの携帯を聞き、届いた分を足し合わせて最新にする', async () => {
    const [A, B] = [{ mac: 'a', code: null, count: 0, at: null }, { mac: 'b', code: 4, count: 0, at: 't1' }]
    const [L1, L2] = [{ ...B, added: 0, auto: true }, { ...B, at: 't2', added: 1, auto: false }]
    expect(h.send).not.toHaveBeenCalled()
    h.watching.value = true
    await nextTick()
    expect(h.send).toHaveBeenCalledWith({ action: 'list' })
    h.onMessage({ action: 'phones', phones: [A], log: [] })
    h.onMessage({ action: 'phones', phones: [B], log: [L1] })
    h.onMessage({ action: 'phones', phones: [{ ...A, code: 0, count: 3 }], log: [L2, L1] })
    expect(r.phones.value).toEqual([B, { ...A, code: 0, count: 3 }])
    expect(r.log.value).toEqual([L2, L1])
    // つなぎ直したら聞き直す
    h.watching.value = false
    await nextTick()
    h.watching.value = true
    await nextTick()
    expect(r.phones.value).toEqual([])
    expect(h.send).toHaveBeenCalledTimes(2)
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
