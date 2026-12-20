import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { nextTick, ref } from 'vue'
import { withSetup } from '../helpers/with-setup'

const h = vi.hoisted(() => ({
  onCall: null as any, onHistory: null as any, onRead: null as any, onMessage: null as any, bridges: null as any,
  off: vi.fn(), put: vi.fn(), history: vi.fn(), read: vi.fn(), start: vi.fn(), stop: vi.fn(), send: vi.fn(),
}))
mockNuxtImport('usePhoneBridgeSerial', () => () => ({
  bridges: h.bridges,
  readHistory: h.read,
  onCall: (fn: unknown) => { h.onCall = fn; return h.off },
  onHistory: (fn: unknown) => { h.onHistory = fn; return h.off },
  onRead: (fn: unknown) => { h.onRead = fn; return h.off },
}))
mockNuxtImport('useActiveRooms', () => () => ({
  start: h.start, stop: h.stop, sendPhoneHistory: h.send, onPhoneHistory: (fn: unknown) => { h.onMessage = fn; return h.off },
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
    vi.resetAllMocks()
    h.bridges = ref([{ key: 1, isReading: false, phones: [CALL.phone_mac], results: {} }]);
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

  it('直らなければ 6 回で諦める (次に履歴を読んだときに埋まる)。画面が消えたら止める', async () => {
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
    expect(h.off).toHaveBeenCalledTimes(4)
    expect(h.stop).toHaveBeenCalledTimes(1)
  })

  const state = (s: string, left = 0, failed = 0) => ({ action: 'state', state: s, left, failed })
  const states = () => h.send.mock.calls.map(c => c[0]).filter(m => m.action === 'state')

  it('★ 登録済みの携帯と最後の結果を、聞かれたとき・増減したとき・読み終えたときに知らせる。橋渡しの無い PC は黙る', async () => {
    const phones = (...p: object[]) => ({ action: 'phones', phones: p })
    const A = CALL.phone_mac
    h.onMessage({ action: 'list' })
    expect(h.send).toHaveBeenLastCalledWith(phones({ mac: A, code: null, count: 0 }))
    h.bridges.value = [{ key: 1, isReading: false, phones: [A, 'b'], results: { b: { code: 0, count: 3 } } }]
    await nextTick()
    const both = phones({ mac: A, code: null, count: 0 }, { mac: 'b', code: 0, count: 3 })
    expect(h.send).toHaveBeenLastCalledWith(both)
    h.onRead(1, { state: 'done', failed: 0 })
    await flush()
    expect(h.send.mock.calls.slice(-2).map(c => c[0])).toEqual([both, state('done')])
    h.bridges.value = []
    await nextTick()
    h.send.mockClear()
    h.onMessage({ action: 'list' })
    expect(h.send).not.toHaveBeenCalled()
  })

  it('★ ほかの PC の席の「今すぐ取得」を受けて読ませる。読めないときは busy、登録の無い携帯・橋渡しの無い PC は黙る', () => {
    h.read.mockReturnValueOnce('reading').mockReturnValueOnce('busy').mockReturnValueOnce('none')
    h.onMessage({ action: 'read', mac: CALL.phone_mac })
    expect(h.read).toHaveBeenCalledWith(1, CALL.phone_mac)
    h.onMessage({ action: 'read', mac: null })
    h.onMessage({ action: 'read', mac: null })
    expect(h.send.mock.calls.map(c => c[0])).toEqual([state('reading'), state('busy')])
  })

  it('★ サーバーへ送り終えてから「終わった」を返す。ESP32 が 2 台なら両方読み終えてから', async () => {
    h.bridges.value = [{ key: 1, isReading: false, phones: [], results: {} }, { key: 2, isReading: true, phones: [], results: {} }]
    let sent!: () => void
    h.history.mockReturnValue(new Promise<void>((r) => { sent = r }))
    h.onRead(1, { state: 'reading', left: 2 })
    h.onHistory(CALL.phone_mac, [])
    h.onRead(1, { state: 'done', failed: 1 })
    await flush()
    expect(states()).toEqual([state('reading', 2)])
    h.bridges.value[1].isReading = false
    h.onRead(2, { state: 'done', failed: 1 })
    await flush()
    expect(states()).toHaveLength(1)
    sent()
    await flush()
    expect(h.send).toHaveBeenLastCalledWith(state('done', 0, 2))
    // 画面が消えた後は知らせない
    h.onRead(1, { state: 'failed', failed: 1 })
    app.unmount()
    await flush()
    expect(states()).toHaveLength(2)
  })

  it('ほかの PC が読み終えたら、一覧に読み直しを合図する', () => {
    const before = changes.value
    h.onMessage(state('reading'))
    h.onMessage(state('done'))
    expect(changes.value).toBe(before + 1)
  })

  it('橋渡しをつないでいる間だけ、依頼を見張る', async () => {
    expect(h.start).toHaveBeenCalledTimes(1)
    h.bridges.value = [{ key: 1, phones: [] }, { key: 2, phones: [] }]
    await nextTick()
    expect(h.start).toHaveBeenCalledTimes(1)
    h.bridges.value = []
    await nextTick()
    expect(h.stop).toHaveBeenCalledTimes(1)
    app.unmount()
    expect(h.stop).toHaveBeenCalledTimes(1)
  })
})
