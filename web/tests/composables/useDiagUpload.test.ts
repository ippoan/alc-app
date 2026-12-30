import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'

// 診断ログの送り待ちを signaling の /device-log へ送る (Cloudflare のログに 7 日残す)
const deviceToken = vi.hoisted(() => ({ getDeviceJwt: vi.fn() }))
mockNuxtImport('useDeviceToken', () => () => deviceToken)
// キオスクの鍵が無い PC (Vein Base を運行管理者席にした PC) は席の鍵で名乗る
const managerToken = vi.hoisted(() => ({ getManagerJwt: vi.fn() }))
mockNuxtImport('useManagerDeviceToken', () => () => managerToken)

const OUTBOX = 'alc_serial_diag_outbox'
const HISTORY = 'alc_serial_diag'
const LAST_SEAT = 'alc_device_id_manager-device'

/** 署名はダミー (sub を読むだけ) */
function jwtWithSub(sub: unknown): string {
  const seg = (v: unknown) => btoa(JSON.stringify(v)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')
  return `${seg({ alg: 'none' })}.${seg({ sub })}.sig`
}

async function load() {
  vi.resetModules()
  return await import('~/composables/useDiagUpload')
}

describe('useDiagUpload', () => {
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    localStorage.removeItem(OUTBOX)
    localStorage.removeItem(HISTORY)
    localStorage.removeItem(LAST_SEAT)
    fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 204 })
    vi.stubGlobal('fetch', fetchMock)
    deviceToken.getDeviceJwt.mockReset().mockResolvedValue(jwtWithSub('alarm:0123456789abcdef'))
    managerToken.getManagerJwt.mockReset().mockResolvedValue(null)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
    localStorage.removeItem(OUTBOX)
    localStorage.removeItem(HISTORY)
    localStorage.removeItem(LAST_SEAT)
  })

  it('送り待ちが空なら何も送らない', async () => {
    const { flushDiagOutbox } = await load()
    expect(await flushDiagOutbox('https://signal.example')).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('端末の sub で名乗って /device-log へ送り、送り待ちを空にする (ws の URL は https に直す)', async () => {
    localStorage.setItem(OUTBOX, JSON.stringify(['09:00:00.000 dev EVT THERMO_CONN try']))
    const { flushDiagOutbox } = await load()
    expect(await flushDiagOutbox('wss://signal.example/')).toEqual({ deviceId: 'alarm:0123456789abcdef', sent: 1, failed: false })

    expect(fetchMock).toHaveBeenCalledWith('https://signal.example/device-log', expect.objectContaining({ method: 'POST' }))
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({
      device_id: 'alarm:0123456789abcdef',
      tag: 'pwa-diag',
      lines: ['09:00:00.000 dev EVT THERMO_CONN try'],
    })
    expect(localStorage.getItem(OUTBOX)).toBeNull()

    await flushDiagOutbox('ws://localhost:8787')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('199 行ずつに分けて送る', async () => {
    localStorage.setItem(OUTBOX, JSON.stringify(Array.from({ length: 250 }, (_, i) => `dev ${i}`)))
    const { flushDiagOutbox } = await load()
    await flushDiagOutbox('http://localhost:8787')
    expect(fetchMock.mock.calls[0]![0]).toBe('http://localhost:8787/device-log')
    expect(fetchMock.mock.calls.map(c => JSON.parse(c[1].body).lines.length)).toEqual([199, 51])
  })

  it('送れなかった塊から後ろを送り待ちへ戻す (HTTP エラー / 例外)', async () => {
    localStorage.setItem(OUTBOX, JSON.stringify(Array.from({ length: 250 }, (_, i) => `dev ${i}`)))
    fetchMock.mockResolvedValueOnce({ ok: true, status: 204 }).mockResolvedValueOnce({ ok: false, status: 500 })
    const { flushDiagOutbox } = await load()
    expect(await flushDiagOutbox('https://signal.example')).toEqual({ deviceId: 'alarm:0123456789abcdef', sent: 199, failed: true })
    expect(JSON.parse(localStorage.getItem(OUTBOX)!)).toHaveLength(51)

    fetchMock.mockRejectedValueOnce(new TypeError('offline'))
    await flushDiagOutbox('https://signal.example')
    expect(JSON.parse(localStorage.getItem(OUTBOX)!)).toEqual(Array.from({ length: 51 }, (_, i) => `dev ${i + 199}`))
  })

  it('端末の鍵が無い・sub が文字列でない・取得が投げるときは (none) で名乗る', async () => {
    const { flushDiagOutbox } = await load()
    for (const setup of [
      () => deviceToken.getDeviceJwt.mockResolvedValueOnce(null),
      () => deviceToken.getDeviceJwt.mockResolvedValueOnce(jwtWithSub(1)),
      () => deviceToken.getDeviceJwt.mockRejectedValueOnce(new Error('no device')),
    ]) {
      setup()
      localStorage.setItem(OUTBOX, JSON.stringify(['dev x']))
      await flushDiagOutbox('https://signal.example')
    }
    expect(fetchMock.mock.calls.map(c => JSON.parse(c[1].body))).toEqual(
      Array.from({ length: 3 }, () => ({ device_id: '(none)', tag: 'pwa-diag', lines: ['dev x'] })),
    )
  })

  it('★ 名乗れない回だけ、塊ごとの先頭に最後の席の鍵の ID を足す。戻す行・送れた数には入れない', async () => {
    localStorage.setItem(LAST_SEAT, 'alarm:fedcba9876543210')
    const { flushDiagOutbox } = await load()
    // 送る行が無ければ、足す行だけを送ることはしない
    expect(await flushDiagOutbox('https://signal.example')).toBeNull()
    // 名乗れた回には足さない
    localStorage.setItem(OUTBOX, JSON.stringify(['dev x']))
    await flushDiagOutbox('https://signal.example')
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body).lines).toEqual(['dev x'])

    fetchMock.mockClear()
    deviceToken.getDeviceJwt.mockResolvedValue(null)
    const lines = Array.from({ length: 250 }, (_, i) => `dev ${i}`)
    localStorage.setItem(OUTBOX, JSON.stringify(lines))
    fetchMock.mockResolvedValueOnce({ ok: true, status: 204 }).mockResolvedValueOnce({ ok: false, status: 500 })
    expect(await flushDiagOutbox('https://signal.example')).toEqual({ deviceId: '(none)', sent: 199, failed: true })
    const head = '[diag] key=lapsed last=alarm:fedcba9876543210'
    const bodies = fetchMock.mock.calls.map(c => JSON.parse(c[1].body))
    expect(bodies.map(b => b.device_id)).toEqual(['(none)', '(none)'])
    expect(bodies.map(b => b.lines)).toEqual([[head, ...lines.slice(0, 199)], [head, ...lines.slice(199)]])
    expect(JSON.parse(localStorage.getItem(OUTBOX)!)).toEqual(lines.slice(199))
  })

  it('キオスクの鍵が無ければ運行管理者席の鍵で名乗る (キオスクの鍵があればそちら)', async () => {
    const { flushDiagOutbox } = await load()
    managerToken.getManagerJwt.mockResolvedValue(jwtWithSub('alarm:fedcba9876543210'))
    deviceToken.getDeviceJwt.mockResolvedValueOnce(null)
    localStorage.setItem(OUTBOX, JSON.stringify(['app x']))
    await flushDiagOutbox('https://signal.example')
    localStorage.setItem(OUTBOX, JSON.stringify(['app y']))
    await flushDiagOutbox('https://signal.example')
    expect(fetchMock.mock.calls.map(c => JSON.parse(c[1].body).device_id)).toEqual(['alarm:fedcba9876543210', 'alarm:0123456789abcdef'])
  })

  it('★ withHistory なら履歴を送り待ちの前に足して同じ tag で送り、履歴は消さない (無しなら履歴は送らない)', async () => {
    const history = ['09:00:00.000 [ota] 開発端末の自動更新を始めます', '09:00:05.000 [ota] → 結果 ok']
    localStorage.setItem(HISTORY, JSON.stringify(history))
    const { flushDiagOutbox } = await load()
    expect(await flushDiagOutbox('https://signal.example')).toBeNull()
    localStorage.setItem(OUTBOX, JSON.stringify(['dev a']))
    expect(await flushDiagOutbox('https://signal.example', { withHistory: true })).toEqual({ deviceId: 'alarm:0123456789abcdef', sent: 3, failed: false })
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({ device_id: 'alarm:0123456789abcdef', tag: 'pwa-diag', lines: [...history, 'dev a'] })
    expect(JSON.parse(localStorage.getItem(HISTORY)!)).toEqual(history)
    expect(localStorage.getItem(OUTBOX)).toBeNull()
  })

  it('withHistory で送れなかったら送り待ちの行だけ戻す (履歴の塊で失敗 / 送り待ちの途中で失敗)', async () => {
    // 置き場は 200 行で切るので、古い形 (文字列) を直に置いて 201 行の履歴を作る
    localStorage.setItem(HISTORY, JSON.stringify(Array.from({ length: 201 }, (_, i) => `h ${i}`)))
    localStorage.setItem(OUTBOX, JSON.stringify(['dev a', 'dev b']))
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500 })
    const { flushDiagOutbox } = await load()
    expect(await flushDiagOutbox('https://signal.example', { withHistory: true })).toEqual({ deviceId: 'alarm:0123456789abcdef', sent: 0, failed: true })
    expect(JSON.parse(localStorage.getItem(OUTBOX)!)).toEqual(['dev a', 'dev b'])

    localStorage.setItem(OUTBOX, JSON.stringify(Array.from({ length: 198 }, (_, i) => `dev ${i}`)))
    // 履歴 201 + 送り待ち 198 = 199 / 199 / 1 の 3 回。3 回目 (送り待ちの最後の 1 行) で失敗
    fetchMock.mockResolvedValueOnce({ ok: true, status: 204 }).mockResolvedValueOnce({ ok: true, status: 204 }).mockResolvedValueOnce({ ok: false, status: 500 })
    expect(await flushDiagOutbox('https://signal.example', { withHistory: true })).toEqual({ deviceId: 'alarm:0123456789abcdef', sent: 398, failed: true })
    expect(JSON.parse(localStorage.getItem(OUTBOX)!)).toEqual(['dev 197'])
    expect(JSON.parse(localStorage.getItem(HISTORY)!)).toHaveLength(201)
  })

  it('useDiagUpload は 1 分ごとに送り、2 回呼んでも周期は 1 つ', async () => {
    vi.useFakeTimers()
    const { useDiagUpload, DIAG_UPLOAD_INTERVAL_MS } = await load()
    useDiagUpload()
    useDiagUpload()
    localStorage.setItem(OUTBOX, JSON.stringify(['dev x']))
    await vi.advanceTimersByTimeAsync(DIAG_UPLOAD_INTERVAL_MS)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    // テストの環境の signalingUrl (nuxt.config の既定)
    expect(fetchMock.mock.calls[0]![0]).toBe(`${String(useRuntimeConfig().public.signalingUrl).replace(/\/$/, '')}/device-log`)
  })
})
