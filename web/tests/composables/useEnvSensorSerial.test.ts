// USB の環境センサー端末へ Wi-Fi を渡す流れ。arbiter と API は差し替え、「誰に・何を・いつ」だけを固定する
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SerialClaimant } from '~/composables/useSerialArbiter'

const arbiter = { register: vi.fn(), unregister: vi.fn(async () => {}), request: vi.fn(), requestPort: vi.fn(), start: vi.fn() }
const exchange = vi.fn()
const isClaimed = vi.fn()
const flashEnv = vi.fn()
const loadFw = vi.fn()
const reg = vi.fn()
vi.mock('~/composables/useSerialArbiter', async original => ({ ...await original<object>(), useSerialArbiter: () => arbiter, isClaimedPort: (p: unknown) => isClaimed(p) }))
vi.mock('~/utils/env-sensor-flash', () => ({ loadEnvFirmware: () => loadFw(), flashEnvSensor: (...a: unknown[]) => flashEnv(...a) }))
vi.mock('~/utils/api', async original => ({ ...await original<object>(), exchangeEnvSensorWifi: (...a: unknown[]) => exchange(...a), registerEnvSensor: (...a: unknown[]) => reg(...a) }))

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
  arbiter.request.mockImplementation(async (_: string, line: string) => line === 'STATUS' ? `STATUS WIFI=0 TOKEN=1 MAC=${MAC} VER=x` : 'OK ENV')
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

  it('Wi-Fi の一覧を取る。古いファームには更新を案内する', async () => {
    const s = await open()
    const list = [{ ssid: '店 の "AP"', rssi: -50, auth: true }]
    arbiter.request.mockResolvedValueOnce(`WIFI SCAN ${JSON.stringify(list)}`)
    expect(await s.scanWifi()).toEqual(list)
    expect(arbiter.request).toHaveBeenLastCalledWith('env', 'WIFI SCAN', 'WIFI SCAN ', 20_000)
    arbiter.request.mockRejectedValueOnce(new Error('ERR WIFI: TEST が必要です'))
    await expect(s.scanWifi()).rejects.toThrow('ファームが古い')
    arbiter.request.mockRejectedValueOnce(new Error('ERR WIFI SCAN: x'))
    await expect(s.scanWifi()).rejects.toThrow('取れませんでした: ERR WIFI SCAN: x')
  })

  it('登録: 鍵を作って、サーバーと端末の両方に同じものを入れる', async () => {
    arbiter.request.mockImplementation(async (_: string, line: string) => line === 'STATUS' ? `STATUS TOKEN=0 MAC=${MAC}` : 'OK ENV')
    const s = await open()
    expect(s.hasToken.value).toBe(false)
    await s.register('釧路')
    const token = reg.mock.calls[0]![2] as string
    expect(token).toMatch(/^[0-9a-f]{64}$/)
    expect(reg).toHaveBeenCalledWith(MAC, '釧路', token)
    expect(arbiter.request).toHaveBeenLastCalledWith('env', `ENV TOKEN ${token}`, 'OK ENV', expect.any(Number))
    expect(s.hasToken.value).toBe(true)
    claimant().onClose()
    await expect(s.register('x')).rejects.toThrow('つながっていません')
  })

  describe('flash', () => {
    const port = {} as SerialPort
    const requestPort = vi.fn()
    const confirm = () => true
    beforeEach(() => {
      vi.stubGlobal('navigator', { serial: { requestPort } })
      requestPort.mockResolvedValue(port)
      isClaimed.mockReturnValue(false)
      loadFw.mockResolvedValue('fw')
      flashEnv.mockReset().mockResolvedValue(MAC)
    })
    afterEach(() => vi.unstubAllGlobals())

    it('書いたら、そのままつなぐ。書いている間は重ねない', async () => {
      const s = mod.useEnvSensorSerial()
      let finish!: () => void
      flashEnv.mockImplementationOnce((_p, _f, _c, progress) => {
        progress(42)
        return new Promise<void>((r) => { finish = r })
      })
      const done = s.flash(confirm)
      await flush()
      expect(s.flashing.value).toBe(42)
      await s.flash(confirm)
      expect(requestPort).toHaveBeenCalledTimes(1)
      finish()
      await done
      expect(flashEnv).toHaveBeenCalledWith(port, 'fw', confirm, expect.any(Function))
      expect(s.flashing.value).toBeNull()
      expect(s.enabled.value).toBe(true)
      expect(arbiter.start).toHaveBeenCalledWith(0)
    })

    it('★ ほかの機能が使っている端末には書かない。自分がつないでいる端末は放してから書く', async () => {
      isClaimed.mockReturnValue(true)
      const s = mod.useEnvSensorSerial()
      await s.flash(confirm)
      expect(flashEnv).not.toHaveBeenCalled()
      expect(s.error.value).toContain('ほかの機能')
      await s.connect()
      arbiter.requestPort.mockResolvedValueOnce(true)
      await s.connect()
      claimant().onOpen(port, null as never, null as never, [])
      await flush()
      await s.flash(confirm)
      expect(arbiter.unregister).toHaveBeenCalledWith('env')
      expect(flashEnv).toHaveBeenCalledTimes(1)
    })

    it('選ばずに閉じたら何もしない。失敗したら理由を出し、つなぎに行かない', async () => {
      const s = mod.useEnvSensorSerial()
      requestPort.mockRejectedValueOnce(new Error('NotFoundError'))
      await s.flash(confirm)
      expect(s.error.value).toBeNull()
      loadFw.mockRejectedValueOnce(new Error('404'))
      await s.flash(confirm)
      expect(s.error.value).toBe('書き込めませんでした: 404')
      expect(s.enabled.value).toBe(false)
    })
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
