import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { FRAME, PhoneFrameParser, encodeFrame, type PhoneFrame } from '~/utils/phone-bridge-frame'

const CP210X = { usbVendorId: 0x10C4, usbProductId: 0xEA60 }

/** ESP32 の代わり。`boot` = 再起動 (RTS の上げ下げ) で起動のログを出すか */
function fakeBridge({ info = CP210X as SerialPortInfo, boot = true, noSignals = false } = {}) {
  let ctl!: ReadableStreamDefaultController<Uint8Array>
  const parser = new PhoneFrameParser()
  const sent: PhoneFrame[] = []
  let seq = 0
  let gate: Promise<void> = Promise.resolve()
  const newReadable = () => new ReadableStream<Uint8Array>({ start(c) { ctl = c } })
  const port = {
    readable: null as ReadableStream<Uint8Array> | null,
    writable: null as WritableStream<Uint8Array> | null,
    getInfo: () => info,
    open: vi.fn(async () => {
      port.readable = newReadable()
      port.writable = new WritableStream({ async write(b) { await gate; sent.push(...parser.feed(b)) } })
    }),
    close: vi.fn(async () => {}),
    setSignals: vi.fn(async (s: SerialOutputSignals) => {
      if (noSignals) throw new Error('unsupported')
      if (boot && !s.requestToSend) {
        ctl.enqueue(new TextEncoder().encode('ets Jun'))
        dev.send(FRAME.LOG, new TextEncoder().encode('boot\r\n'))
      }
    }),
  }
  const dev = {
    port,
    sent,
    send: (type: number, payload: Uint8Array) => ctl.enqueue(encodeFrame(type, seq++, payload)),
    event: (...b: number[]) => dev.send(FRAME.EVENT, Uint8Array.of(...b)),
    skip: (n: number) => { seq += n },
    /** framing error: readable だけが壊れ、ポートは生きている */
    frameError: () => { const c = ctl; port.readable = newReadable(); c.error(new Error('FramingError')) },
    failWrite: () => { gate = Promise.reject(new Error('NetworkError')) },
    unplug: () => { port.readable = null; ctl.error(new Error('NetworkError')) },
    block: () => { let open!: () => void; gate = new Promise((r) => { open = r }); return open },
  }
  return dev
}

const flush = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

describe('usePhoneBridgeSerial', () => {
  let ports: unknown[]
  let onConnect: (() => void) | undefined
  const requestPort = vi.fn(async (_options: SerialPortRequestOptions) => ({}))

  async function load(enabled = true) {
    if (enabled) localStorage.setItem('alc-phone-bridge', 'on')
    vi.resetModules()
    return await import('~/composables/usePhoneBridgeSerial')
  }
  async function connected(dev = fakeBridge()) {
    ports = [dev.port]
    const bridge = (await load()).usePhoneBridgeSerial()
    bridge.start()
    await flush(200)
    expect(bridge.isConnected.value).toBe(true)
    return { bridge, dev }
  }

  beforeEach(() => {
    vi.useFakeTimers()
    localStorage.clear()
    ports = []
    onConnect = undefined
    requestPort.mockClear()
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: {
        getPorts: vi.fn(async () => ports),
        requestPort,
        addEventListener: (_: string, fn: (ev: unknown) => void) => { onConnect = () => fn({ target: {} }) },
      },
    })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    delete (navigator as unknown as { serial?: unknown }).serial
  })

  it('★ 「この端末で使う」を入れていない PC ではポートに触らない', async () => {
    const dev = fakeBridge()
    ports = [dev.port]
    const bridge = (await load(false)).usePhoneBridgeSerial()
    bridge.start()
    await flush(60_000)
    expect(dev.port.open).not.toHaveBeenCalled()
  })

  it('★ 921600 bps・広い受信バッファで開き、再起動させて、起動のログで本物とみなす', async () => {
    const { dev } = await connected()
    expect(dev.port.open).toHaveBeenCalledWith({ baudRate: 921600, bufferSize: 16384 })
    expect(dev.port.setSignals.mock.calls.map(c => c[0])).toEqual([
      { dataTerminalReady: false, requestToSend: true },
      { dataTerminalReady: false, requestToSend: false },
    ])
  })

  it('★ 変換チップでない機器 (CoreS3・FC-1200 等) は開かない。フレームの来ない機器は閉じて試し直す', async () => {
    const core = fakeBridge({ info: { usbVendorId: 0x303A, usbProductId: 0x1001 } })
    const fc = fakeBridge({ info: { usbVendorId: 0x0403, usbProductId: 0x6015 } })
    const other = fakeBridge({ boot: false })
    ports = [core.port, fc.port, other.port]
    const bridge = (await load()).usePhoneBridgeSerial()
    bridge.start()
    await flush(6000)
    expect(core.port.open).not.toHaveBeenCalled()
    expect(fc.port.open).not.toHaveBeenCalled()
    expect(other.port.close).toHaveBeenCalledTimes(1)
    expect(bridge.isConnected.value).toBe(false)
    await flush(30_000)
    expect(other.port.open).toHaveBeenCalledTimes(2)
    await flush(6000)
    bridge.setEnabled(false) // 試し直しを待っている間に切ったら、もう開かない
    await flush(60_000)
    expect(other.port.open).toHaveBeenCalledTimes(2)
  })

  it('開けないポート (ほかのタブが使用中) は飛ばす', async () => {
    const busy = fakeBridge()
    busy.port.open.mockRejectedValue(new Error('NetworkError'))
    const dev = fakeBridge()
    ports = [busy.port, dev.port]
    const bridge = (await load()).usePhoneBridgeSerial()
    bridge.start()
    await flush(200)
    expect(bridge.isConnected.value).toBe(true)
  })

  it('信号線を動かせないドライバでも、フレームが届けば使う', async () => {
    const dev = fakeBridge({ noSignals: true })
    ports = [dev.port]
    const bridge = (await load()).usePhoneBridgeSerial()
    bridge.start()
    await flush()
    dev.event(1)
    await flush()
    expect(bridge.isConnected.value).toBe(true)
    expect(bridge.isPhoneConnected.value).toBe(true)
  })

  it('★ 着信 → 番号 → 通話 → 終了 の状態', async () => {
    const { bridge, dev } = await connected()
    dev.event(1)
    dev.event(3)
    dev.event(3)
    dev.send(FRAME.EVENT, Uint8Array.of(4, ...new TextEncoder().encode('0312345678')))
    await flush()
    expect([bridge.callState.value, bridge.callerId.value]).toEqual(['ringing', '0312345678'])
    dev.event(5)
    dev.event(3) // 通話中の割り込みの着信では鳴らし直さない
    await flush()
    expect(bridge.callState.value).toBe('active')
    dev.event(6)
    await flush()
    expect([bridge.callState.value, bridge.callerId.value]).toEqual(['idle', null])
    dev.event(4) // 番号の無い CALLER_ID (非通知)
    dev.event(99) // 知らないイベント
    await flush()
    expect(bridge.callerId.value).toBeNull()
  })

  it('★ 電話番号をログに出さない', async () => {
    const logs = vi.spyOn(console, 'log')
    const { dev } = await connected()
    dev.event(3)
    dev.send(FRAME.EVENT, Uint8Array.of(4, ...new TextEncoder().encode('0312345678')))
    await flush()
    expect(JSON.stringify(logs.mock.calls) + JSON.stringify({ ...localStorage })).not.toContain('0312345678')
  })

  it('通話中に携帯が切れたら終わったことにする', async () => {
    const { bridge, dev } = await connected()
    dev.event(1)
    dev.event(5)
    dev.event(7)
    dev.event(2)
    await flush()
    expect([bridge.callState.value, bridge.isPhoneConnected.value]).toEqual(['idle', false])
  })

  it('★ 命令 (応答・切断) を送る', async () => {
    const { bridge, dev } = await connected()
    await bridge.answer()
    await bridge.hangup()
    expect(dev.sent.map(f => [f.type, f.seq, ...f.payload])).toEqual([[FRAME.COMMAND, 0, 1], [FRAME.COMMAND, 1, 2]])
  })

  it('★ 音声: 通り道が開いている間だけ送り、届いた音は購読した側に渡す', async () => {
    const { bridge, dev } = await connected()
    const heard: Uint8Array[] = []
    const off = bridge.onAudio(p => heard.push(p))
    const pcm = new Uint8Array(320).fill(7)
    bridge.sendAudio(pcm)
    dev.event(7)
    dev.send(FRAME.AUDIO_UP, pcm)
    await flush()
    bridge.sendAudio(pcm)
    await flush()
    expect(heard).toEqual([pcm])
    expect(dev.sent.map(f => f.type)).toEqual([FRAME.AUDIO_DOWN])
    off()
    dev.send(FRAME.AUDIO_UP, pcm)
    dev.event(8)
    await flush()
    bridge.sendAudio(pcm)
    await flush()
    expect(heard).toHaveLength(1)
    expect(dev.sent).toHaveLength(1)
  })

  it('★ 書き込みが詰まったら音声だけ捨てる (遅れをためない)。切断の命令は捨てない', async () => {
    const { bridge, dev } = await connected()
    dev.event(7)
    await flush()
    const open = dev.block()
    for (let i = 0; i < 50; i++) bridge.sendAudio(new Uint8Array(320))
    void bridge.hangup()
    open()
    await flush()
    expect(dev.sent.filter(f => f.type === FRAME.AUDIO_DOWN)).toHaveLength(10)
    expect(dev.sent.at(-1)!.type).toBe(FRAME.COMMAND)
    bridge.sendAudio(new Uint8Array(320))
    await flush()
    expect(dev.sent.at(-1)!.type).toBe(FRAME.AUDIO_DOWN)
  })

  it('抜けたフレームを数えて、音声が閉じたときに残す', async () => {
    const logs = vi.spyOn(console, 'log')
    const { dev } = await connected()
    dev.skip(3)
    dev.event(8)
    await flush()
    expect(logs).toHaveBeenCalledWith('[PHONE] lost frames=3')
  })

  it('★ framing error では切れず、読み取りを取り直して続ける', async () => {
    const { bridge, dev } = await connected()
    dev.frameError()
    await flush()
    dev.event(3)
    await flush()
    expect([bridge.isConnected.value, bridge.callState.value]).toEqual([true, 'ringing'])
  })

  it('★ 抜かれたら状態を畳み、挿し直すとつなぎ直す', async () => {
    const { bridge, dev } = await connected()
    dev.event(3)
    await flush()
    dev.unplug()
    await flush()
    expect([bridge.isConnected.value, bridge.callState.value]).toEqual([false, 'idle'])
    await bridge.hangup() // つながっていなければ何もしない
    onConnect!()
    await flush(1200)
    expect(bridge.isConnected.value).toBe(true)
  })

  it('設定を切ると閉じて探すのをやめ、入れるとつなぐ', async () => {
    const { bridge, dev } = await connected()
    bridge.setEnabled(false)
    await flush()
    expect(dev.port.close).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem('alc-phone-bridge')).toBe('off')
    onConnect!()
    await flush(60_000)
    expect(dev.port.open).toHaveBeenCalledTimes(1)
    bridge.setEnabled(true)
    await flush(200)
    expect(bridge.isConnected.value).toBe(true)
  })

  it('確かめている途中で設定を切ったら、握らずに閉じる', async () => {
    const dev = fakeBridge({ boot: false })
    ports = [dev.port]
    const bridge = (await load()).usePhoneBridgeSerial()
    bridge.start()
    await flush(200)
    bridge.setEnabled(false)
    dev.event(1)
    await flush()
    expect(bridge.isConnected.value).toBe(false)
    expect(dev.port.close).toHaveBeenCalledTimes(1)
    await flush(60_000)
    expect(dev.port.open).toHaveBeenCalledTimes(1)
  })

  it('書き込みに失敗しても投げない', async () => {
    const { bridge, dev } = await connected()
    dev.failWrite()
    await expect(bridge.answer()).resolves.toBeUndefined()
  })

  it('★ ポートの許可は変換チップだけに絞って聞く。選ばずに閉じても壊れない', async () => {
    const bridge = (await load()).usePhoneBridgeSerial()
    bridge.start()
    await flush()
    const dev = fakeBridge()
    requestPort.mockImplementationOnce(async () => { ports = [dev.port]; return {} })
    await bridge.requestPort()
    await flush(200)
    expect(bridge.isConnected.value).toBe(true)
    expect(requestPort.mock.calls[0]![0]).toEqual({
      filters: [{ usbVendorId: 0x1A86 }, { usbVendorId: 0x10C4 }, { usbVendorId: 0x0403, usbProductId: 0x6001 }],
    })
    requestPort.mockRejectedValueOnce(new Error('NotFoundError'))
    await expect(bridge.requestPort()).resolves.toBeUndefined()
  })

  it('FT232R の基板 (ATOM Lite) も開く。探している途中の合図・二重の開始では 2 本目を開かない。知らない種類は捨てる', async () => {
    const dev = fakeBridge({ info: { usbVendorId: 0x0403, usbProductId: 0x6001 } })
    ports = [dev.port]
    const bridge = (await load()).usePhoneBridgeSerial()
    bridge.start()
    bridge.start()
    await bridge.requestPort()
    await flush(200)
    expect(dev.port.open).toHaveBeenCalledTimes(1)
    dev.send(0x7F, Uint8Array.of(3))
    await flush()
    expect([bridge.isConnected.value, bridge.callState.value]).toEqual([true, 'idle'])
  })

  it('Web Serial の無いブラウザでは何もしない。つなぐ前に切っても壊れない', async () => {
    delete (navigator as unknown as { serial?: unknown }).serial
    const mod = await load()
    mod.usePhoneBridgeSerial()
    const bridge = mod.usePhoneBridgeSerial() // 画面ごとに呼んでも同じもの
    expect(bridge.isSupported).toBe(false)
    bridge.start()
    bridge.setEnabled(false)
    await flush(60_000)
    expect(bridge.isConnected.value).toBe(false)
  })

  it('localStorage が使えない環境では使わない扱い。切り替えはそのセッションだけ効く', async () => {
    const mod = await load(false)
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied') })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied') })
    const bridge = mod.usePhoneBridgeSerial()
    expect(bridge.enabled.value).toBe(false)
    bridge.setEnabled(true)
    expect(bridge.enabled.value).toBe(true)
  })
})
