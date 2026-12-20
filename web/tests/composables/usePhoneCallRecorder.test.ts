import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { withSetup } from '../helpers/with-setup'

const h = vi.hoisted(() => ({ onCall: null as any, onHistory: null as any, off: vi.fn(), put: vi.fn(), history: vi.fn() }))
mockNuxtImport('usePhoneBridgeSerial', () => () => ({
  onCall: (fn: unknown) => { h.onCall = fn; return h.off },
  onHistory: (fn: unknown) => { h.onHistory = fn; return h.off },
}))
vi.mock('~/utils/api', async importOriginal => ({ ...await importOriginal<object>(), putPhoneCall: h.put, sendPhoneHistory: h.history }))

import { PHONE_RECORD_RETRY_MS, usePhoneCallChanges, usePhoneCallRecorder } from '~/composables/usePhoneCallRecorder'

const CALL = { id: 'c1', phone_mac: '02:00:00:00:00:0a', caller_number: '0300000000', started_at: '2026-12-01T00:00:00Z', answered_at: null, ended_at: null }

describe('usePhoneCallRecorder', () => {
  let app: ReturnType<typeof withSetup>[1]
  const changes = usePhoneCallChanges()
  const flush = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

  beforeEach(() => {
    vi.useFakeTimers()
    vi.resetAllMocks();
    [, app] = withSetup(() => usePhoneCallRecorder())
  })
  afterEach(() => {
    app.unmount()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('★ 着信と携帯の履歴を送り、一覧に読み直しを合図する', async () => {
    const before = changes.value
    h.onCall(CALL)
    const { id, ...body } = CALL
    expect(h.put).toHaveBeenCalledWith(id, body)
    h.onHistory(CALL.phone_mac, [{ answered: true }])
    expect(h.history).toHaveBeenCalledWith(CALL.phone_mac, [{ answered: true }])
    await flush()
    expect(changes.value).toBe(before + 2)
  })

  it('★ 通信の失敗はやり直し、断られた (消した着信) ときはやり直さない。番号はログに出さない', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    h.put.mockRejectedValueOnce(new Error('offline 0300000000'))
    h.onCall(CALL)
    await flush(PHONE_RECORD_RETRY_MS)
    expect(h.put).toHaveBeenCalledTimes(2)
    h.put.mockRejectedValue(Object.assign(new Error('x'), { status: 404 }))
    h.onCall(CALL)
    await flush(PHONE_RECORD_RETRY_MS * 10)
    expect(h.put).toHaveBeenCalledTimes(3)
    expect(JSON.stringify(warn.mock.calls)).not.toContain('0300000000')
  })

  it('直らなければ 6 回で諦める (次に携帯とつながったときの履歴で埋まる)。画面が消えたら止める', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    h.put.mockRejectedValue(null)
    h.onCall(CALL)
    await flush(PHONE_RECORD_RETRY_MS * 20)
    expect(h.put).toHaveBeenCalledTimes(6)
    h.onCall(CALL)
    await flush()
    app.unmount()
    await flush(PHONE_RECORD_RETRY_MS * 20)
    expect(h.put).toHaveBeenCalledTimes(7)
    expect(h.off).toHaveBeenCalledTimes(2)
  })
})
