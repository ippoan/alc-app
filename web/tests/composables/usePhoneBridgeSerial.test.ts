import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { takeDiagOutbox } from '~/utils/serialDiagLog'
import { FRAME, PHONE_COMMAND, PhoneFrameParser, encodeFrame, u32le, type PhoneFrame } from '~/utils/phone-bridge-frame'
import {
  PHONE_HISTORY_INTERVAL_MS, PHONE_HISTORY_QUICK_MS, PHONE_HISTORY_RETRY_MS, PHONE_HISTORY_STALL_MS, PHONE_OTA_BOOT_MS, PHONE_OTA_RESEND_MS, PHONE_VERSION_WAIT_MS, type PhoneCallRecord,
} from '~/composables/usePhoneBridgeSerial'

const CP210X = { usbVendorId: 0x10C4, usbProductId: 0xEA60 }
const MAC = [2, 0, 0, 0, 0, 0x0A]
const MAC_TEXT = '02:00:00:00:00:0a'
const MAC2 = [2, 0, 0, 0, 0, 0x0B]
const ascii = (s: string) => [...new TextEncoder().encode(s)]

/**
 * ESP32 の代わり。`answers` = STATUS に答えるか (false は起動の途中・別の機器)、`boots` = 再起動 (RTS の上げ下げ) で
 * 起動のログを出すか、`status` = STATUS の値、`phones` = 登録済みの携帯、`versioned` = VERSION に答えるか (false は古い版)
 */
function fakeBridge({ info = CP210X as SerialPortInfo, answers = true, boots = true, noSignals = false, status = 0x03, mac = MAC, phones = [mac], versioned = true } = {}) {
  let ctl!: ReadableStreamDefaultController<Uint8Array>
  const parser = new PhoneFrameParser()
  const sent: PhoneFrame[] = []
  let seq = 0
  let gate: Promise<void> = Promise.resolve()
  const newReadable = () => new ReadableStream<Uint8Array>({ start(c) { ctl = c } })
  const dev = {
    status,
    sent,
    port: {
      readable: null as ReadableStream<Uint8Array> | null,
      writable: null as WritableStream<Uint8Array> | null,
      getInfo: () => info,
      open: vi.fn(async () => {
        dev.port.readable = newReadable()
        dev.port.writable = new WritableStream({
          async write(b) {
            await gate
            for (const f of parser.feed(b)) {
              sent.push(f)
              if (answers && f.type === FRAME.COMMAND && f.payload[0] === PHONE_COMMAND.STATUS) dev.event(9, dev.status, ...mac)
              if (answers && versioned && f.payload[0] === PHONE_COMMAND.VERSION) dev.event(15, 0, ...ascii('0.1'))
              if (answers && f.payload[0] === PHONE_COMMAND.PHONES) dev.event(12, ...phones.flat())
            }
          },
        })
      }),
      close: vi.fn(async () => {}),
      setSignals: vi.fn(async (s: SerialOutputSignals) => {
        if (noSignals) throw new Error('unsupported')
        if (boots && !s.requestToSend) {
          ctl.enqueue(new TextEncoder().encode('ets Jun'))
          dev.send(FRAME.LOG, Uint8Array.from(ascii('boot\r\n')))
        }
      }),
    },
    send: (type: number, payload: Uint8Array) => ctl.enqueue(encodeFrame(type, seq++, payload)),
    event: (...b: number[]) => dev.send(FRAME.EVENT, Uint8Array.of(...b)),
    skip: (n: number) => { seq += n },
    /** framing error: readable だけが壊れ、ポートは生きている */
    frameError: () => { const c = ctl; dev.port.readable = newReadable(); c.error(new Error('FramingError')) },
    failWrite: () => { gate = Promise.reject(new Error('NetworkError')) },
    unplug: () => { dev.port.readable = null; ctl.error(new Error('NetworkError')) },
    commands: () => sent.filter(f => f.type === FRAME.COMMAND).map(f => f.payload[0]),
    voice: () => sent.filter(f => f.type === FRAME.AUDIO_DOWN).map(f => f.payload),
  }
  return dev
}
type Dev = ReturnType<typeof fakeBridge>

const flush = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

describe('usePhoneBridgeSerial', () => {
  let ports: unknown[]
  let onConnect: ((port?: unknown) => void) | undefined
  const requestPort = vi.fn(async (_options: SerialPortRequestOptions) => ({}))

  async function load(enabled = true) {
    if (enabled) localStorage.setItem('alc-phone-bridge', 'on')
    vi.resetModules()
    return (await import('~/composables/usePhoneBridgeSerial')).usePhoneBridgeSerial()
  }
  /** つないで、着信の記録を集める。記録は id ごとに最後の形 */
  async function connected(...devs: Dev[]) {
    const all = devs.length ? devs : [fakeBridge()]
    ports = all.map(d => d.port)
    const bridge = await load()
    const log: PhoneCallRecord[] = []
    bridge.onCall(c => log.push(c))
    bridge.start()
    await flush(10)
    expect(bridge.bridges.value).toHaveLength(all.length)
    return { bridge, dev: all[0]!, log, calls: () => [...new Map(log.map(c => [c.id, c])).values()], state: () => bridge.bridges.value[0]! }
  }

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-12-20T07:00:00Z') })
    localStorage.clear()
    ports = []
    onConnect = undefined
    requestPort.mockClear()
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: {
        getPorts: vi.fn(async () => ports),
        requestPort,
        addEventListener: (_: string, fn: (ev: unknown) => void) => { onConnect = port => fn({ target: port ?? {} }) },
      },
    })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    delete (navigator as unknown as { serial?: unknown }).serial
  })

  describe('つなぐ', () => {
    it('★ 「この端末で使う」を入れていない PC ではポートに触らない', async () => {
      const dev = fakeBridge()
      ports = [dev.port]
      const bridge = await load(false)
      bridge.start()
      await bridge.requestPort()
      await flush(60_000)
      expect(dev.port.open).not.toHaveBeenCalled()
    })

    it('★ 1500000 bps・広い受信バッファで開き、状態を聞いて本物とみなす。答えるなら再起動させない', async () => {
      const { dev, state } = await connected()
      expect(dev.port.open).toHaveBeenCalledWith({ baudRate: 1_500_000, bufferSize: 16384 })
      expect(dev.port.setSignals).not.toHaveBeenCalled()
      expect(state()).toMatchObject({ phoneMac: MAC_TEXT, isPhoneConnected: true, isPairing: false, callState: 'idle' })
    })

    it('★ 答えないときだけ再起動させ、起動のログで本物とみなす', async () => {
      const dev = fakeBridge({ answers: false })
      ports = [dev.port]
      const bridge = await load()
      bridge.start()
      await flush(2200)
      expect(dev.port.setSignals.mock.calls.map(c => c[0])).toEqual([
        { dataTerminalReady: false, requestToSend: true },
        { dataTerminalReady: false, requestToSend: false },
      ])
      expect(bridge.bridges.value).toHaveLength(1)
      // 起動した後の状態も聞き直す
      expect(dev.commands()).toEqual([PHONE_COMMAND.STATUS, PHONE_COMMAND.STATUS, PHONE_COMMAND.VERSION, PHONE_COMMAND.PHONES])
    })

    it('★ ESP32 2 台を同時につなぎ、携帯の MAC で見分ける', async () => {
      const second = fakeBridge({ mac: MAC2 })
      const { bridge, log } = await connected(fakeBridge(), second)
      expect(bridge.bridges.value.map(b => b.phoneMac)).toEqual([MAC_TEXT, '02:00:00:00:00:0b'])
      second.event(3, ...MAC2)
      await flush()
      expect(bridge.bridges.value.map(b => b.callState)).toEqual(['idle', 'ringing'])
      expect(log[0]!.phone_mac).toBe('02:00:00:00:00:0b')
      await bridge.answer(bridge.bridges.value[1]!.key)
      expect(second.commands().at(-1)).toBe(PHONE_COMMAND.ANSWER)
    })

    it('★ 2 台目を後から挿してもつなぐ (つながっている方は開き直さない)', async () => {
      const { bridge, dev } = await connected()
      const second = fakeBridge({ mac: MAC2 })
      ports = [dev.port, second.port]
      onConnect!(second.port)
      await flush(1100)
      expect(bridge.bridges.value).toHaveLength(2)
      expect(dev.port.open).toHaveBeenCalledTimes(1)
    })

    it('★ 変換チップでない機器は開かない。橋渡しでない機器は閉じて、10 分は触らない (挿し直せば試す)', async () => {
      const core = fakeBridge({ info: { usbVendorId: 0x303A, usbProductId: 0x1001 } })
      const fc = fakeBridge({ info: { usbVendorId: 0x0403, usbProductId: 0x6015 } })
      const other = fakeBridge({ answers: false, boots: false })
      ports = [core.port, fc.port, other.port]
      const bridge = await load()
      bridge.start()
      await flush(8000)
      expect(core.port.open).not.toHaveBeenCalled()
      expect(fc.port.open).not.toHaveBeenCalled()
      expect(other.port.close).toHaveBeenCalledTimes(1)
      expect(bridge.bridges.value).toHaveLength(0)
      await flush(5 * 60_000)
      expect(other.port.open).toHaveBeenCalledTimes(1)
      onConnect!(other.port)
      await flush(10_000)
      expect(other.port.open).toHaveBeenCalledTimes(2)
      await flush(11 * 60_000)
      expect(other.port.open).toHaveBeenCalledTimes(3)
    })

    it('開けないポート (ほかのタブが使用中) は飛ばし、30 秒後に試し直す', async () => {
      const busy = fakeBridge()
      busy.port.open.mockRejectedValueOnce(new Error('NetworkError'))
      const { bridge } = await connected(...[fakeBridge()])
      ports = [...ports, busy.port]
      await flush(30_100)
      await flush(30_100)
      expect(bridge.bridges.value).toHaveLength(2)
    })

    it('信号線を動かせないドライバでも、フレームが届けば使う', async () => {
      const dev = fakeBridge({ answers: false, noSignals: true })
      ports = [dev.port]
      const bridge = await load()
      bridge.start()
      await flush(2100)
      dev.event(1, ...MAC)
      await flush()
      expect(bridge.bridges.value[0]).toMatchObject({ phoneMac: MAC_TEXT, isPhoneConnected: true })
    })

    it('★ framing error では切れず、読み取りを取り直して続ける', async () => {
      const { dev, state } = await connected()
      dev.frameError()
      await flush()
      dev.event(3, ...MAC)
      await flush()
      expect(state().callState).toBe('ringing')
    })

    it('★ 抜かれたら一覧から外し、挿し直すとつなぎ直す。書き込みに失敗しても投げない', async () => {
      const { bridge, dev, state } = await connected()
      const { key } = state()
      dev.failWrite()
      await expect(bridge.hangup(key)).resolves.toBeUndefined()
      dev.unplug()
      await flush()
      expect(bridge.bridges.value).toHaveLength(0)
      await bridge.hangup(key) // もう居なければ何もしない
      bridge.sendAudio(key, new Uint8Array(2))
      const again = fakeBridge()
      ports = [again.port]
      onConnect!(again.port)
      await flush(1100)
      expect(bridge.bridges.value).toHaveLength(1)
    })

    it('設定を切ると閉じて探すのをやめ、入れるとつなぐ', async () => {
      const { bridge, dev } = await connected()
      bridge.setEnabled(false)
      await flush()
      expect(dev.port.close).toHaveBeenCalledTimes(1)
      expect(bridge.bridges.value).toHaveLength(0)
      expect(localStorage.getItem('alc-phone-bridge')).toBe('off')
      onConnect!(dev.port)
      await flush(60_000)
      expect(dev.port.open).toHaveBeenCalledTimes(1)
      bridge.setEnabled(true)
      await flush(10)
      expect(bridge.bridges.value).toHaveLength(1)
    })

    it('確かめている途中で設定を切ったら、握らずに閉じる', async () => {
      const dev = fakeBridge({ answers: false, boots: false })
      ports = [dev.port]
      const bridge = await load()
      bridge.start()
      await flush(100)
      bridge.setEnabled(false)
      dev.event(1, ...MAC)
      await flush()
      expect(bridge.bridges.value).toHaveLength(0)
      expect(dev.port.close).toHaveBeenCalledTimes(1)
    })

    it('★ ポートの許可は変換チップだけに絞って聞く。探している途中でも取りこぼさない。選ばずに閉じても壊れない', async () => {
      const slow = fakeBridge({ answers: false, boots: false })
      ports = [slow.port]
      const bridge = await load()
      bridge.start()
      await flush(100)
      const dev = fakeBridge()
      requestPort.mockImplementationOnce(async () => { ports = [slow.port, dev.port]; return dev.port })
      await bridge.requestPort()
      await flush(8000)
      expect(bridge.bridges.value).toHaveLength(1)
      expect(requestPort.mock.calls[0]![0]).toEqual({
        filters: [{ usbVendorId: 0x1A86 }, { usbVendorId: 0x10C4 }, { usbVendorId: 0x0403, usbProductId: 0x6001 }],
      })
      requestPort.mockRejectedValueOnce(new Error('NotFoundError'))
      await expect(bridge.requestPort()).resolves.toBeUndefined()
    })

    it('Web Serial の無いブラウザ・localStorage が使えない環境でも壊れない', async () => {
      delete (navigator as unknown as { serial?: unknown }).serial
      const bridge = await load()
      expect(bridge.isSupported).toBe(false)
      bridge.start()
      await flush(60_000)
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied') })
      bridge.setEnabled(false)
      expect(bridge.enabled.value).toBe(false)
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied') })
      vi.resetModules()
      const mod = await import('~/composables/usePhoneBridgeSerial')
      expect(mod.usePhoneBridgeSerial().enabled.value).toBe(false)
      expect(mod.usePhoneBridgeSerial().enabled.value).toBe(false)
    })

    it('携帯の登録の受付と取りやめを送り、受付中かを状態で知る', async () => {
      const { bridge, dev, state } = await connected()
      await bridge.pair(state().key)
      dev.event(9, 0x20, 0, 0, 0, 0, 0, 0)
      await flush()
      expect(state()).toMatchObject({ isPairing: true, isPhoneConnected: false, phoneMac: MAC_TEXT })
      await bridge.cancelPair(state().key)
      expect(dev.commands().slice(-2)).toEqual([PHONE_COMMAND.PAIR, PHONE_COMMAND.PAIR_CANCEL])
      dev.event(13, ...MAC2, ...ascii('携帯'))
      dev.event(12, ...MAC, ...MAC2)
      dev.event(1, ...MAC2)
      await flush()
      expect(state()).toMatchObject({ isPairing: false, isPhoneConnected: true, phoneMac: '02:00:00:00:00:0b', phones: [MAC_TEXT, '02:00:00:00:00:0b'] })
      dev.event(1) // MAC の無い知らせでは、前の携帯のまま
      await flush()
      expect(state().phoneMac).toBe('02:00:00:00:00:0b')
    })
  })

  describe('着信の記録', () => {
    it('★ 鳴り始め → 番号 (何度も届く) → 出た → 終わり を 1 件にまとめる', async () => {
      const { dev, log, calls, state } = await connected()
      dev.event(3, ...MAC)
      dev.event(4, ...ascii('0300000000'))
      dev.event(4, ...ascii('0300000000'))
      dev.event(3, ...MAC)
      await flush(5000)
      dev.event(4, ...ascii('0300000000'))
      dev.event(5)
      await flush(60_000)
      dev.event(6)
      await flush()
      expect(log).toHaveLength(4)
      expect(calls()).toEqual([{
        id: expect.any(String), phone_mac: MAC_TEXT, caller_number: '0300000000',
        started_at: '2026-12-20T07:00:00.010Z', answered_at: '2026-12-20T07:00:05.010Z', ended_at: '2026-12-20T07:01:05.010Z',
      }])
      expect(state()).toMatchObject({ callState: 'idle', callerId: null })
    })

    it('★ 出ずに切れたら出た時刻なしで終わる。非通知でも、番号が先に届いても 1 件残す', async () => {
      const { dev, calls } = await connected()
      dev.event(3, ...MAC)
      dev.event(4, ...ascii('非通知'))
      dev.event(6)
      await flush()
      dev.event(4, ...ascii('0311111111'))
      dev.event(3, ...MAC)
      dev.event(6)
      await flush()
      expect(calls().map(c => [c.caller_number, c.answered_at, c.ended_at !== null])).toEqual([[null, null, true], ['0311111111', null, true]])
    })

    it('★ かけた通話は残さない。通話中の割り込みは、鳴り始めだけの別の 1 件にする', async () => {
      const { dev, calls } = await connected()
      dev.event(5)
      dev.event(6)
      await flush()
      expect(calls()).toEqual([])
      dev.event(3, ...MAC)
      dev.event(4, ...ascii('0300000000'))
      dev.event(5)
      dev.event(3, ...MAC)
      dev.event(3, ...MAC)
      dev.event(4, ...ascii('0399999999'))
      dev.event(6)
      await flush()
      expect(calls().map(c => [c.caller_number, c.ended_at !== null])).toEqual([['0300000000', true], [null, false]])
    })

    it('★ 途中で携帯が切れた・抜かれた着信は、終わりの時刻なし (結果は不明) で閉じる', async () => {
      const { bridge, dev, calls, state } = await connected()
      dev.event(3, ...MAC)
      dev.event(2)
      await flush()
      expect(state()).toMatchObject({ callState: 'idle', isPhoneConnected: false })
      dev.event(3, ...MAC)
      await flush()
      const held = state()
      dev.unplug()
      await flush()
      expect(held.callState).toBe('idle')
      expect(bridge.bridges.value).toHaveLength(0)
      expect(calls().map(c => c.ended_at)).toEqual([null, null])
    })

    it('★ 鳴っている途中でつないでも 1 件残し、次に届く番号で埋める。通話中につないだ分は残さない', async () => {
      const ringing = await connected(fakeBridge({ status: 0x07 }))
      ringing.dev.event(4, ...ascii('0300000000'))
      await flush()
      expect(ringing.calls().map(c => c.caller_number)).toEqual(['0300000000'])
      // 聞き直したら、もう鳴っていなかった
      ringing.dev.event(9, 0x03, ...MAC)
      await flush()
      expect(ringing.state().callState).toBe('idle')
      const talking = await connected(fakeBridge({ status: 0x1B }))
      expect(talking.state()).toMatchObject({ callState: 'active', isAudioOn: true })
      talking.dev.event(6)
      await flush()
      expect(talking.calls()).toEqual([])
    })

    it('携帯の MAC が分からないうちの着信は残せない (割り込みも)', async () => {
      const { dev, calls } = await connected(fakeBridge({ status: 0, mac: [0, 0, 0, 0, 0, 0] }))
      dev.event(3)
      dev.event(5)
      dev.event(3)
      dev.event(6)
      dev.event(9)
      dev.event(99)
      await flush()
      expect(calls()).toEqual([])
    })

    it('★ 電話番号をコンソールにも診断ログにも出さない', async () => {
      const logs = vi.spyOn(console, 'log')
      const { dev } = await connected()
      dev.event(3, ...MAC)
      dev.event(4, ...ascii('0300000000'))
      dev.event(10, 2, ...MAC, ...ascii('20261220T100000,0300000000'))
      dev.event(11, 0, 0, 1, ...MAC, 0)
      await flush()
      expect(JSON.stringify(logs.mock.calls) + JSON.stringify({ ...localStorage })).not.toContain('0300000000')
    })
  })

  describe('携帯の中の履歴', () => {
    const item = (number: string | null, answered: boolean) => ({ started_at: '2026-12-20T06:00:00.000Z', caller_number: number, answered })
    /** 履歴の命令 (付けた携帯の MAC) */
    const reads = (dev: Dev) => dev.sent.filter(f => f.type === FRAME.COMMAND && f.payload[0] === PHONE_COMMAND.HISTORY).map(f => [...f.payload.slice(1)])
    async function reading(...args: Parameters<typeof connected>) {
      const c = await connected(...args)
      const got: unknown[] = []
      const progress: unknown[] = []
      c.bridge.onHistory((mac, items) => got.push([mac, items]))
      c.bridge.onRead((_key, p) => progress.push(p))
      return { ...c, got, progress }
    }

    it('★ つないだら 1 度読み、携帯 1 台ごとにまとめて渡す。読めない携帯があっても次へ進む', async () => {
      const { dev, got, progress, state } = await reading(fakeBridge({ phones: [MAC, MAC2] }))
      expect(reads(dev)).toEqual([[]])
      expect(state().isReading).toBe(true)
      dev.event(10, 1, ...MAC, ...ascii('20261220T150000,0300000000'))
      dev.event(10, 2, ...MAC, ...ascii('20261220T150000,'))
      dev.event(10, 2, ...MAC, ...ascii('こわれた'))
      dev.event(11, 0, 1, 1, ...MAC, 1)
      await flush(PHONE_HISTORY_QUICK_MS) // 近くに無い携帯は時間がかかる
      dev.event(11, 5, 0, 0, ...MAC2, 0)
      await flush()
      expect(got).toEqual([[MAC_TEXT, [item('0300000000', true), item(null, false)]]])
      expect(progress).toEqual([{ state: 'reading', left: 1 }, { state: 'done', failed: 1 }])
      expect(state().results).toEqual({ [MAC_TEXT]: { code: 0, count: 2, at: expect.any(String), auto: true }, '02:00:00:00:00:0b': { code: 5, count: 0, at: expect.any(String), auto: true } })
      expect(state().isReading).toBe(false)
    })

    it('★ 5 分おきに読む。0 件なら渡さない。全部読めなければ failed', async () => {
      const { dev, got, progress } = await reading()
      dev.event(11, 0, 0, 0, ...MAC, 0)
      await flush(PHONE_HISTORY_INTERVAL_MS)
      expect(reads(dev)).toHaveLength(2)
      await flush(PHONE_HISTORY_QUICK_MS)
      dev.event(11, 5, 0, 0, ...MAC, 0)
      await flush()
      expect(got).toEqual([])
      expect(progress).toEqual([{ state: 'done', failed: 0 }, { state: 'failed', failed: 1 }])
      dev.event(11, 0, 0, 0, ...MAC, 0) // 頼んでいない終わりの知らせ
      await flush()
      expect(progress).toHaveLength(2)
      dev.unplug() // 読んでいないときに抜いても、失敗とは知らせない
      await flush()
      expect(progress).toHaveLength(2)
    })

    it('★ すぐ断られた携帯だけを、全部読んだ後に間を空けて 1 台ずつ読み直す。読み直しは 1 回だけ', async () => {
      const MAC3 = [2, 0, 0, 0, 0, 0x0C]
      const { dev, progress } = await reading(fakeBridge({ phones: [MAC, MAC2, MAC3] }))
      dev.event(11, 4, 0, 0, ...MAC, 2)
      dev.event(11, 0, 0, 0, ...MAC2, 1)
      dev.event(11, 4, 0, 0, ...MAC3, 0)
      await flush(PHONE_HISTORY_RETRY_MS - 1)
      expect(reads(dev)).toEqual([[]])
      await flush(1)
      expect(reads(dev)).toEqual([[], MAC])
      dev.event(11, 0, 0, 0, ...MAC, 0)
      await flush(PHONE_HISTORY_RETRY_MS)
      expect(reads(dev)).toEqual([[], MAC, MAC3])
      dev.event(11, 4, 0, 0, ...MAC3, 0)
      await flush(PHONE_HISTORY_RETRY_MS)
      expect(reads(dev)).toHaveLength(3)
      expect(progress).toEqual([
        { state: 'reading', left: 2 }, { state: 'reading', left: 1 }, { state: 'reading', left: 2 }, { state: 'reading', left: 1 },
        { state: 'done', failed: 1 },
      ])
    })

    it('★ 頼まれた携帯だけを読む。読んでいる間は重ねて送らず、着信中・登録の無い携帯は断る', async () => {
      const { bridge, dev, progress, state } = await reading()
      const { key } = state()
      expect(bridge.readHistory(key, MAC_TEXT)).toBe('reading')
      expect(reads(dev)).toHaveLength(1)
      dev.event(11, 0xFE)
      await flush()
      expect(progress).toEqual([{ state: 'busy', failed: 0 }])
      expect(bridge.readHistory(key, MAC_TEXT)).toBe('reading')
      await flush()
      expect(reads(dev).at(-1)).toEqual(MAC)
      dev.event(11, 0, 0, 0, ...MAC, 0)
      await flush()
      expect(state().results[MAC_TEXT]!.auto).toBe(false)
      dev.event(3, ...MAC)
      await flush()
      expect(bridge.readHistory(key, null)).toBe('busy')
      expect(bridge.readHistory(key, '02:00:00:00:00:0f')).toBe('none')
      expect(bridge.readHistory(99, null)).toBe('none')
    })

    it('★ 結果の番号と、ESP32 の履歴の行は、遠隔で読める診断ログへ送る', async () => {
      const { dev } = await connected()
      dev.send(FRAME.LOG, Uint8Array.from(ascii('I (100) history: connected 0, reason 0x04\r\n')))
      dev.send(FRAME.LOG, Uint8Array.from(ascii('I (101) hfp: other\r\n')))
      dev.event(11, 4, 0, 0, ...MAC, 0)
      await flush()
      const sent = takeDiagOutbox().join('\n')
      expect(sent).toContain('history: connected 0, reason 0x04')
      expect(sent).toContain('history result=4 items=0 left=0')
      expect(sent).not.toContain('hfp: other')
    })

    it('知らせが途切れた・抜かれたら、読み取りは失敗で終わる', async () => {
      const stalled = await reading()
      await flush(PHONE_HISTORY_STALL_MS)
      expect(stalled.progress).toEqual([{ state: 'failed', failed: 0 }])
      const pulled = await reading()
      pulled.dev.unplug()
      await flush()
      expect(pulled.progress).toEqual([{ state: 'failed', failed: 0 }])
    })

    it('★ 版に答えない古いファームには、履歴を頼まない', async () => {
      const { bridge, dev, state } = await connected(fakeBridge({ versioned: false, phones: [] }))
      await flush(PHONE_VERSION_WAIT_MS)
      expect(state().isOutdated).toBe(true)
      expect(bridge.readHistory(state().key, null)).toBe('none')
      expect(reads(dev)).toEqual([])
    })
  })

  describe('つなぎっぱなしにする携帯', () => {
    const connects = (dev: Dev) => dev.sent.filter(f => f.type === FRAME.COMMAND && f.payload[0] === PHONE_COMMAND.CONNECT).map(f => [...f.payload.slice(1)])

    it('★ 選んだ 1 台だけをつなぐ。この PC が覚え、ESP32 が起動し直したら送り直す。やめたら切る', async () => {
      const { bridge, dev, state } = await connected(fakeBridge({ status: 0x01, mac: [0, 0, 0, 0, 0, 0], phones: [MAC, MAC2] }))
      const { key } = state()
      expect(connects(dev)).toEqual([])
      bridge.setLive(key, MAC_TEXT)
      bridge.setLive(key, '02:00:00:00:00:0b')
      dev.event(1, ...MAC2)
      await flush()
      expect(connects(dev)).toEqual([MAC, MAC2])
      expect(state()).toMatchObject({ liveMac: '02:00:00:00:00:0b', isPhoneConnected: true })
      expect(localStorage.getItem('alc-phone-bridge-live')).toBe('02:00:00:00:00:0b')
      dev.event(12, ...MAC, ...MAC2) // つながっていれば送り直さない
      await flush()
      expect(connects(dev)).toHaveLength(2)
      dev.event(15, 0, ...ascii('0.1'))
      await flush()
      expect(connects(dev)).toHaveLength(3)
      expect(state()).toMatchObject({ isPhoneConnected: false, isReading: false })
      dev.event(15, 0, ...ascii('0.1')) // 読んでいないときに起動し直しても同じ
      await flush()
      expect(connects(dev)).toHaveLength(4)
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied') })
      bridge.setLive(key, null)
      await flush()
      expect(state().liveMac).toBeNull()
      expect(dev.commands().at(-1)).toBe(PHONE_COMMAND.DISCONNECT)
      bridge.setLive(99, MAC_TEXT)
    })

    it('覚えている携帯は、つないだときにすぐつなぐ。登録は消せる', async () => {
      localStorage.setItem('alc-phone-bridge-live', MAC_TEXT)
      const { bridge, dev, state } = await connected(fakeBridge({ status: 0x01 }))
      expect(connects(dev)).toEqual([MAC])
      await bridge.removePhone(state().key, MAC_TEXT)
      expect([...dev.sent.at(-1)!.payload]).toEqual([PHONE_COMMAND.REMOVE, ...MAC])
    })
  })

  describe('音声 (この PC から出た通話)', () => {
    const up = (dev: Dev, n = 320) => dev.send(FRAME.AUDIO_UP, new Uint8Array(n).fill(7))

    it('★ 相手の声を 1 つ受けるたびに、同じ長さで 1 つ返す。声がたまるまでは無音', async () => {
      const { bridge, dev, state } = await connected()
      const heard: [number, number][] = []
      const off = bridge.onAudio((key, pcm) => heard.push([key, pcm.length]))
      const { key } = state()
      bridge.sendAudio(key, new Uint8Array(320).fill(1)) // 通り道が開く前は捨てる
      dev.event(7)
      await flush()
      bridge.sendAudio(key, new Uint8Array(320).fill(1))
      await flush(100)
      expect(dev.voice()).toHaveLength(0) // 自分の時計では送らない
      up(dev)
      await flush()
      bridge.sendAudio(key, new Uint8Array(480).fill(2))
      up(dev)
      up(dev, 480)
      up(dev)
      await flush()
      const voice = dev.voice()
      expect(voice.map(v => v.length)).toEqual([320, 320, 480, 320])
      expect(voice[0]!.every(v => v === 0)).toBe(true)
      expect(voice[1]!.every(v => v === 1)).toBe(true)
      expect(voice[2]!.every(v => v === 2)).toBe(true)
      expect(voice[3]!.every(v => v === 0)).toBe(true) // 足りなくなったら無音
      expect(heard.map(([k]) => k)).toEqual([key, key, key, key])
      off()
      up(dev)
      await flush()
      expect(heard).toHaveLength(4)
    })

    it('★ 200 ms を超えてたまった声は、古い方から捨てる', async () => {
      const { bridge, dev, state } = await connected()
      dev.event(7)
      await flush()
      for (let i = 1; i <= 12; i++) bridge.sendAudio(state().key, new Uint8Array(320).fill(i))
      up(dev)
      await flush()
      expect(dev.voice()[0]!.every(v => v === 3)).toBe(true)
    })

    it('抜けたフレームを数えて、音声が閉じたときに残す', async () => {
      const logs = vi.spyOn(console, 'log')
      const { dev, state } = await connected()
      dev.skip(3)
      dev.event(8)
      await flush()
      expect(logs).toHaveBeenCalledWith(`[PHONE${state().key}] lost frames=3`)
      dev.send(0x7F, Uint8Array.of(3)) // 知らない種類は捨てる
      await flush()
      expect(state().callState).toBe('idle')
    })
  })

  describe('ファームの更新', () => {
    const NEW = '20261221-d71dbf0'
    const IMAGE = Uint8Array.from({ length: 1200 }, (_, i) => i & 0xFF)
    let manifest: () => Promise<Response>
    let bin: () => Promise<Response>
    const ok = (body: Partial<Response>) => async () => ({ ok: true, ...body }) as Response
    beforeEach(() => {
      manifest = ok({ json: async () => ({ version: NEW }) })
      bin = ok({ arrayBuffer: async () => IMAGE.slice().buffer })
      vi.stubGlobal('fetch', vi.fn((url: string) => url.endsWith('manifest.json') ? manifest() : bin()))
    })
    afterEach(() => { vi.unstubAllGlobals() })

    /** 送った OTA_DATA の位置 */
    const positions = (dev: Dev) => dev.sent.filter(f => f.type === FRAME.OTA_DATA).map(f => new DataView(f.payload.buffer, f.payload.byteOffset).getUint32(0, true))
    const ota = (dev: Dev, result: number, written = 0) => dev.event(14, result, ...u32le(written))
    /** 携帯の登録が無い ESP32 (つないだときの読み取りが走らない) */
    async function ready(opts: Parameters<typeof fakeBridge>[0] = { phones: [] }) {
      const c = await connected(fakeBridge(opts))
      await c.bridge.checkFirmware()
      return c
    }

    it('★ 版を読み、配布中の版と違うときだけ更新が必要。取れない・同じ・古い版では要らない', async () => {
      const { bridge, state } = await ready()
      expect(state()).toMatchObject({ version: '0.1', pendingConfirm: false, firmwareUpdate: null })
      expect(bridge.latestFirmware.value).toBe(NEW)
      expect(bridge.needsFirmwareUpdate(state())).toBe(true)
      expect(fetch).toHaveBeenCalledWith('https://ippoan.github.io/hfp-webrtc-bridge/manifest.json', { cache: 'no-store' })
      expect(bridge.needsFirmwareUpdate({ ...state(), version: NEW })).toBe(false)
      expect(bridge.needsFirmwareUpdate({ ...state(), version: null })).toBe(false)
      expect(bridge.needsFirmwareUpdate({ ...state(), isOutdated: true })).toBe(false)
      for (const m of [
        ok({ ok: false }), ok({ json: async () => ({ version: 1 }) }), ok({ json: async () => ({ version: '' }) }), async () => { throw new Error('offline') },
      ]) {
        manifest = m as () => Promise<Response>
        await bridge.checkFirmware()
        expect([bridge.latestFirmware.value, bridge.needsFirmwareUpdate(state())]).toEqual([null, false])
      }
    })

    it('★ READY → ACK ごとに次 → DONE → 再起動して確定待ちなら確定 → 確定で完了。更新中は履歴を読ませない', async () => {
      const { bridge, dev, state } = await ready({ phones: [MAC] })
      dev.event(11, 0, 0, 0, ...MAC, 0) // つないだときの読み取りを終える
      await flush()
      const { key } = state()
      const p = bridge.updateFirmware(key)
      expect(state().firmwareUpdate).toEqual({ state: 'sending', percent: 0, message: '' })
      void bridge.updateFirmware(key) // 2 度押しても 1 回
      await p
      await flush()
      const begins = dev.sent.filter(f => f.payload[0] === PHONE_COMMAND.OTA_BEGIN && f.type === FRAME.COMMAND)
      expect(begins.map(f => [...f.payload])).toEqual([[PHONE_COMMAND.OTA_BEGIN, 0xB0, 0x04, 0, 0]])
      expect(bridge.readHistory(key, null)).toBe('busy')
      ota(dev, 0)
      await flush()
      expect(positions(dev)).toEqual([0])
      ota(dev, 1, 508)
      await flush()
      expect(state().firmwareUpdate).toMatchObject({ state: 'sending', percent: 42 })
      ota(dev, 1, 1016)
      await flush()
      expect(positions(dev)).toEqual([0, 508, 1016])
      expect(dev.sent.filter(f => f.type === FRAME.OTA_DATA).at(-1)!.payload.subarray(4)).toEqual(IMAGE.subarray(1016))
      ota(dev, 2, 1200)
      await flush()
      expect(state().firmwareUpdate).toMatchObject({ state: 'confirming', percent: 100 })
      ota(dev, 1, 1200) // 再起動待ちの間の OTA は見ない
      // 再起動: ふつうの起動と同じく白紙に戻し、確定させる
      dev.event(15, 1, ...ascii(NEW))
      await flush()
      expect(state()).toMatchObject({ version: NEW, pendingConfirm: true, isPhoneConnected: false })
      expect(dev.commands().at(-1)).toBe(PHONE_COMMAND.OTA_CONFIRM)
      dev.event(1, ...MAC)
      dev.event(15, 1, ...ascii(NEW)) // 確定の返事がまだ確定待ち: 送り直す (つながりは消さない)
      await flush()
      expect(dev.commands().filter(c => c === PHONE_COMMAND.OTA_CONFIRM)).toHaveLength(2)
      expect(state().isPhoneConnected).toBe(true)
      dev.event(15, 0, ...ascii(NEW))
      await flush()
      expect(state()).toMatchObject({ version: NEW, pendingConfirm: false, isPhoneConnected: true, firmwareUpdate: { state: 'done', percent: 100, message: '更新しました' } })
      expect(bridge.needsFirmwareUpdate(state())).toBe(false)
      ota(dev, 1, 0) // 終わった後の OTA は見ない
      await flush(PHONE_OTA_RESEND_MS * 10)
      expect(dev.commands().filter(c => c === PHONE_COMMAND.OTA_CONFIRM)).toHaveLength(2)
      expect(bridge.readHistory(key, null)).toBe('reading')
      expect(takeDiagOutbox().join('\n')).toContain(`ota begin 0.1 -> ${NEW} size=1200`)
    })

    it('★ ACK の書けたバイト数が戻ったら、そこから送り直す', async () => {
      const { bridge, dev, state } = await ready()
      await bridge.updateFirmware(state().key)
      ota(dev, 0)
      await flush()
      ota(dev, 1, 508)
      await flush()
      ota(dev, 1, 0)
      await flush()
      expect(positions(dev)).toEqual([0, 508, 0])
      expect(state().firmwareUpdate).toMatchObject({ state: 'sending', percent: 0 })
    })

    it('★ 3 秒返事が無ければ同じものを送り直し、同じ位置で 5 回送って進まなければ止める', async () => {
      const { bridge, dev, state } = await ready()
      await bridge.updateFirmware(state().key)
      await flush(PHONE_OTA_RESEND_MS) // OTA_BEGIN も送り直す
      expect(dev.commands().filter(c => c === PHONE_COMMAND.OTA_BEGIN)).toHaveLength(2)
      ota(dev, 0)
      await flush()
      await flush(PHONE_OTA_RESEND_MS * 4)
      expect(positions(dev)).toEqual([0, 0, 0, 0, 0])
      ota(dev, 1, 508)
      await flush()
      ota(dev, 1, 508) // 進まない返事も 1 回に数える
      await flush(PHONE_OTA_RESEND_MS * 3)
      expect(state().firmwareUpdate?.state).toBe('sending')
      await flush(PHONE_OTA_RESEND_MS)
      expect(positions(dev).slice(5)).toEqual([508, 508, 508, 508, 508])
      expect(state().firmwareUpdate).toEqual({ state: 'failed', percent: 42, message: 'ESP32 から返事がありませんでした' })
      await flush(PHONE_OTA_RESEND_MS * 5)
      expect(positions(dev)).toHaveLength(10)
    })

    it('★ BUSY などの失敗で止め、もう一度押せる', async () => {
      const { bridge, dev, state } = await ready()
      await bridge.updateFirmware(state().key)
      ota(dev, 0x81)
      await flush()
      expect(state().firmwareUpdate).toMatchObject({ state: 'failed', message: expect.stringContaining('通話中') })
      expect(bridge.readHistory(state().key, null)).toBe('none')
      await flush(PHONE_OTA_RESEND_MS * 2)
      expect(dev.commands().filter(c => c === PHONE_COMMAND.OTA_BEGIN)).toHaveLength(1)
      await bridge.updateFirmware(state().key)
      expect(dev.commands().filter(c => c === PHONE_COMMAND.OTA_BEGIN)).toHaveLength(2)
      ota(dev, 0)
      await flush()
      ota(dev, 0x83, 508)
      await flush()
      expect(state().firmwareUpdate).toMatchObject({ state: 'failed', message: expect.stringContaining('別の機種') })
    })

    it('★ 再起動の後に元の版が返ったら失敗。版を名乗らないまま 30 秒たっても失敗', async () => {
      const { bridge, dev, state } = await ready()
      const done = async () => {
        await bridge.updateFirmware(state().key)
        ota(dev, 0)
        await flush()
        ota(dev, 2, 1200)
        await flush()
      }
      await done()
      dev.event(15, 0, ...ascii('0.1'))
      await flush()
      expect(state().firmwareUpdate).toMatchObject({ state: 'failed', message: expect.stringContaining('元の版に戻りました') })
      expect(dev.commands()).not.toContain(PHONE_COMMAND.OTA_CONFIRM)
      await done()
      await flush(PHONE_OTA_BOOT_MS)
      expect(state().firmwareUpdate).toMatchObject({ state: 'failed', message: expect.stringContaining('起動しませんでした') })
    })

    it('★ 着信中・通話中・読み取り中は始めない。取っている間に鳴っても始めない', async () => {
      const { bridge, dev, state } = await ready({ phones: [MAC] })
      const { key } = state()
      expect(state().isReading).toBe(true)
      await bridge.updateFirmware(key)
      expect(state().firmwareUpdate).toMatchObject({ state: 'failed', message: expect.stringContaining('着信中') })
      dev.event(11, 0, 0, 0, ...MAC, 0)
      await flush()
      let release!: () => void
      const held = manifest
      manifest = () => new Promise(resolve => { release = () => resolve(held()) })
      const p = bridge.updateFirmware(key)
      dev.event(3, ...MAC)
      await flush()
      release()
      await p
      expect(state().firmwareUpdate).toMatchObject({ state: 'failed', message: expect.stringContaining('着信中') })
      dev.event(6)
      await flush()
      expect(dev.commands()).not.toContain(PHONE_COMMAND.OTA_BEGIN)
      await bridge.updateFirmware(99) // 無い ESP32
    })

    it('ファームを取れなければ始めない。抜かれたら失敗で終わる', async () => {
      const { bridge, dev, state } = await ready()
      const { key } = state()
      for (const b of [ok({ ok: false }), ok({ arrayBuffer: async () => new ArrayBuffer(0) }), async () => { throw new Error('offline') }]) {
        bin = b as () => Promise<Response>
        await bridge.updateFirmware(key)
        expect(state().firmwareUpdate).toMatchObject({ state: 'failed', message: expect.stringContaining('取得できませんでした') })
      }
      manifest = ok({ ok: false })
      bin = ok({ arrayBuffer: async () => IMAGE.slice().buffer })
      await bridge.updateFirmware(key)
      expect(state().firmwareUpdate).toMatchObject({ state: 'failed', message: expect.stringContaining('取得できませんでした') })
      expect(dev.commands()).not.toContain(PHONE_COMMAND.OTA_BEGIN)
      manifest = ok({ json: async () => ({ version: NEW }) })
      await bridge.updateFirmware(key)
      const s = state()
      dev.unplug()
      await flush()
      expect(s.firmwareUpdate).toMatchObject({ state: 'failed', message: 'ESP32 が外れました' })
      expect(bridge.bridges.value).toHaveLength(0)
    })
  })
})
