// USB の環境センサー端末へ Wi-Fi を渡す流れ。arbiter と API は差し替え、「誰に・何を・いつ」だけを固定する
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SerialClaimant } from '~/composables/useSerialArbiter'

const arbiter = { register: vi.fn(), unregister: vi.fn(async () => {}), request: vi.fn(), requestPort: vi.fn(), start: vi.fn() }
const exchange = vi.fn()
vi.mock('~/composables/useSerialArbiter', async original => ({ ...await original<object>(), useSerialArbiter: () => arbiter }))
vi.mock('~/utils/api', async original => ({ ...await original<object>(), exchangeEnvSensorWifi: (...a: unknown[]) => exchange(...a) }))

const MAC = '0123456789ab'
const OFFER = { rev: 3, wifi: { ssid: '店 の AP', password: 'p w' } }
let mod: typeof import('~/composables/useEnvSensorSerial')
const claimant = () => arbiter.register.mock.calls[0]![1] as SerialClaimant
const flush = () => vi.advanceTimersByTimeAsync(0)

beforeEach(async () => {
  vi.useFakeTimers()
  vi.resetModules()
  vi.clearAllMocks()
  localStorage.clear()
  arbiter.request.mockImplementation(async (_: string, line: string) => line === 'STATUS' ? `STATUS WIFI=0 MAC=${MAC} VER=x` : 'OK ENV')
  exchange.mockResolvedValue(null)
  mod = await import('~/composables/useEnvSensorSerial')
})
afterEach(() => vi.useRealTimers())

async function open() {
  localStorage.setItem('alc-env-sensor', 'on')
  const s = mod.useEnvSensorSerial()
  claimant().onOpen(null as never, null as never, null as never, [])
  await flush()
  return s
}

describe('useEnvSensorSerial', () => {
  it('★ つないでいない PC では登録しない (arbiter が探し続けるのを防ぐ)。選んだらすぐ探す', async () => {
    const s = mod.useEnvSensorSerial()
    arbiter.requestPort.mockResolvedValueOnce(false)
    await s.connect()
    expect(arbiter.register).not.toHaveBeenCalled()
    expect(s.enabled.value).toBe(false)
    arbiter.requestPort.mockResolvedValueOnce(true)
    await s.connect()
    expect(arbiter.register).toHaveBeenCalledWith('env', expect.anything())
    expect(arbiter.start).toHaveBeenCalledWith(0)
    expect(localStorage.getItem('alc-env-sensor')).toBe('on')
    // 別の画面から呼んでも状態は 1 つ
    expect(mod.useEnvSensorSerial().enabled.value).toBe(true)
    expect(arbiter.register).toHaveBeenCalledTimes(1)
    await s.disconnect()
    expect(arbiter.unregister).toHaveBeenCalledWith('env')
    expect(localStorage.getItem('alc-env-sensor')).toBe('off')
  })

  it('入れたその場で渡せる。ほかの応答待ちと重なったら空くまで待つ', async () => {
    const s = await open()
    arbiter.request.mockRejectedValueOnce(new Error('request(env): 既に応答待ちです'))
    const sent = s.sendWifi(OFFER)
    await vi.advanceTimersByTimeAsync(500)
    await sent
    expect(arbiter.request).toHaveBeenLastCalledWith('env', `ENV WIFI ${JSON.stringify(OFFER)}`, 'OK ENV', expect.any(Number))
  })

  it('Wi-Fi があれば渡し、端末の結果を次の問い合わせで返す', async () => {
    exchange.mockResolvedValueOnce(OFFER)
    const s = await open()
    expect(s.mac.value).toBe(MAC)
    expect(exchange).toHaveBeenLastCalledWith(MAC, null)
    expect(arbiter.request).toHaveBeenLastCalledWith('env', `ENV WIFI ${JSON.stringify(OFFER)}`, 'OK ENV', expect.any(Number))
    claimant().onLine('EVT HEAP free_int=1')
    expect(exchange).toHaveBeenCalledTimes(1)
    claimant().onLine('EVT ENV_WIFI rev=3 ok=1')
    await flush()
    expect(exchange).toHaveBeenLastCalledWith(MAC, { rev: 3, ok: true })
    expect(s.reported.value).toBe(1)
    await vi.advanceTimersByTimeAsync(mod.ENV_POLL_MS)
    expect(exchange).toHaveBeenLastCalledWith(MAC, null)
    // MAC は 1 回だけ聞く
    expect(arbiter.request.mock.calls.filter(c => c[1] === 'STATUS')).toHaveLength(1)
  })

  it('★ 伝えられなかった結果は捨てず、次に伝える。問い合わせの間に来た結果も残す', async () => {
    const s = await open()
    exchange.mockRejectedValueOnce(new Error('offline'))
    claimant().onLine('EVT ENV_WIFI rev=3 ok=0')
    await flush()
    expect(s.error.value).toBe('offline')
    let answer!: (v: null) => void
    exchange.mockReturnValueOnce(new Promise((r) => { answer = r }))
    await vi.advanceTimersByTimeAsync(mod.ENV_POLL_MS)
    expect(exchange).toHaveBeenLastCalledWith(MAC, { rev: 3, ok: false })
    expect(s.error.value).toBe('offline')
    claimant().onLine('EVT ENV_WIFI rev=4 ok=1')
    answer(null)
    await flush()
    expect(s.error.value).toBeNull()
    await vi.advanceTimersByTimeAsync(mod.ENV_POLL_MS)
    expect(exchange).toHaveBeenLastCalledWith(MAC, { rev: 4, ok: true })
  })

  it('MAC が分からない間は聞かない。外れたら止まる', async () => {
    arbiter.request.mockResolvedValue('STATUS WIFI=0')
    const s = await open()
    expect(s.mac.value).toBeNull()
    expect(exchange).not.toHaveBeenCalled()
    claimant().onClose()
    arbiter.request.mockClear()
    claimant().onLine('EVT ENV_WIFI rev=1 ok=1')
    await vi.advanceTimersByTimeAsync(mod.ENV_POLL_MS * 2)
    expect(arbiter.request).not.toHaveBeenCalled()
  })
})
