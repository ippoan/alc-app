import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// --- Mock WebSocket ---

type WsHandler = ((ev: any) => void) | null

class MockWebSocket {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3

  static instances: MockWebSocket[] = []

  readyState = MockWebSocket.CONNECTING
  url: string
  onopen: WsHandler = null
  onmessage: WsHandler = null
  onclose: WsHandler = null
  onerror: WsHandler = null
  sent: string[] = []

  constructor(url: string) {
    this.url = url
    MockWebSocket.instances.push(this)
  }

  send(data: string) {
    this.sent.push(data)
  }

  close() {
    this.readyState = MockWebSocket.CLOSED
    if (this.onclose) this.onclose({})
  }

  // test helpers
  simulateOpen() {
    this.readyState = MockWebSocket.OPEN
    if (this.onopen) this.onopen({})
  }

  simulateMessage(data: any) {
    if (this.onmessage) this.onmessage({ data: JSON.stringify(data) })
  }

  simulateError() {
    if (this.onerror) this.onerror({})
  }

  simulateClose() {
    this.readyState = MockWebSocket.CLOSED
    if (this.onclose) this.onclose({})
  }
}

vi.stubGlobal('WebSocket', MockWebSocket)

// --- Mock SerialPort (useCoreS3Serial.test.ts と同型) ---

interface MockPortHandle {
  port: any
  writes: string[]
  /** デバイスからの受信行を流す (未読なら queue に積まれる) */
  emit: (text: string) => void
  /** 抜線・クラッシュ (read が done で終わる) */
  end: () => void
  setWriteError: (v: boolean) => void
}

function createMockPort(options?: { vid?: number }): MockPortHandle {
  const queue: Array<{ value?: Uint8Array; done: boolean }> = []
  let pending: ((chunk: { value?: Uint8Array; done: boolean }) => void) | null = null
  let cancelled = false
  let writeError = false

  const reader = {
    read: vi.fn(() => {
      const next = queue.shift()
      if (next) return Promise.resolve(next)
      if (cancelled) return Promise.resolve({ value: undefined, done: true })
      return new Promise<{ value?: Uint8Array; done: boolean }>((resolve) => {
        pending = resolve
      })
    }),
    cancel: vi.fn(async () => {
      cancelled = true
      if (pending) {
        pending({ value: undefined, done: true })
        pending = null
      }
    }),
    releaseLock: vi.fn(),
  }

  function push(chunk: { value?: Uint8Array; done: boolean }) {
    if (pending) {
      pending(chunk)
      pending = null
    }
    else {
      queue.push(chunk)
    }
  }

  const writes: string[] = []
  const writer = {
    write: vi.fn(async (data: Uint8Array) => {
      if (writeError) throw new Error('write failed')
      writes.push(new TextDecoder().decode(data))
    }),
    releaseLock: vi.fn(),
  }

  const port = {
    open: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    // 掴み直しでも同じ reader を使い回す (前回の cancel を持ち越さない)
    readable: { getReader: vi.fn(() => { cancelled = false; return reader }) },
    writable: { getWriter: vi.fn(() => writer) },
    getInfo: vi.fn(() => ({ usbVendorId: options?.vid ?? 0x303A, usbProductId: 0x1001 })),
  }

  return {
    port,
    writes,
    emit: (text: string) => push({ value: new TextEncoder().encode(text), done: false }),
    end: () => push({ value: undefined, done: true }),
    setWriteError: (v: boolean) => { writeError = v },
  }
}

function installSerialMock(serialMock: {
  requestPort?: ReturnType<typeof vi.fn>
  getPorts?: ReturnType<typeof vi.fn>
}) {
  Object.defineProperty(navigator, 'serial', {
    value: {
      requestPort: serialMock.requestPort ?? vi.fn(),
      getPorts: serialMock.getPorts ?? vi.fn(async () => []),
    },
    configurable: true,
    writable: true,
  })
}

// --- Tests ---

describe('useBleGateway', () => {
  let useBleGateway: typeof import('~/composables/useBleGateway').useBleGateway
  let gw: ReturnType<typeof useBleGateway>

  /**
   * composable を作り直す。serial の対応判定は setup 直下で 1 度だけ評価されるので、
   * serial のテストは installSerialMock のあとに呼ぶこと (SSR で navigator を
   * top-level で触らないための形。#182)
   */
  async function load() {
    vi.resetModules()
    const mod = await import('~/composables/useBleGateway')
    useBleGateway = mod.useBleGateway
    gw = useBleGateway()
  }

  /** DEVICE cores3 を先着させて arbiter に claim させる (機種識別は arbiter が行う) */
  async function connectSerial(dev: MockPortHandle, ready = true) {
    installSerialMock({ getPorts: vi.fn(async () => [dev.port]) })
    await load()
    dev.emit('DEVICE cores3 VER=1.2.3\n')
    if (ready) dev.emit('{"type":"ready","version":"1.0.0"}\n')
    else dev.emit('{"type":"reset"}\n')
    expect(await autoConnect()).toBe(true)
  }

  /** autoConnect は arbiter の setTimeout(0) 越しに走るのでタイマーを進めながら待つ */
  async function autoConnect(): Promise<boolean> {
    const p = gw.autoConnect()
    await vi.advanceTimersByTimeAsync(0)
    return await p
  }

  beforeEach(async () => {
    vi.clearAllMocks()
    // 見送ったポートの再訪判定が Date.now() を見るので Date も止める
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Date'] })
    MockWebSocket.instances = []
    delete (navigator as any).serial

    await load()
  })

  afterEach(async () => {
    await gw.disconnect()
    delete (navigator as any).serial
    vi.useRealTimers()
  })

  // ---------- 初期状態 ----------

  it('初期値が正しい', () => {
    expect(gw.isConnected.value).toBe(false)
    expect(gw.error.value).toBeNull()
    expect(gw.thermometerConnected.value).toBe(false)
    expect(gw.bloodPressureConnected.value).toBe(false)
    expect(gw.bpBonded.value).toBe(false)
    expect(gw.latestTemperature.value).toBeNull()
    expect(gw.latestBloodPressure.value).toBeNull()
    expect(gw.latestAlcohol.value).toBeNull()
    expect(gw.alcoholStage.value).toBeNull()
    expect(gw.gatewayVersion.value).toBeNull()
    expect(gw.transport.value).toBeNull()
    expect(gw.hasMedicalData.value).toBe(false)
    expect(gw.hasBpHardware.value).toBe(false)
  })

  // =============================================
  // bp_bond / hasBpHardware (Refs ippoan/alc-app#322、ippoan/alc-app-s3#249)
  // =============================================

  describe('bp_bond → hasBpHardware', () => {
    async function connectWs(): Promise<MockWebSocket> {
      await gw.connect()
      const ws = MockWebSocket.instances[MockWebSocket.instances.length - 1]!
      ws.simulateOpen()
      return ws
    }

    it('bp_bond bonded=true → bpBonded が立ち、接続していなくても hasBpHardware=true (スリープ中の血圧計)', async () => {
      const ws = await connectWs()
      ws.simulateMessage({ type: 'bp_bond', bonded: true })
      expect(gw.bpBonded.value).toBe(true)
      expect(gw.bloodPressureConnected.value).toBe(false)
      expect(gw.hasBpHardware.value).toBe(true)
    })

    it('bp_bond bonded=false → bpBonded は立たず hasBpHardware=false', async () => {
      const ws = await connectWs()
      ws.simulateMessage({ type: 'bp_bond', bonded: false })
      expect(gw.bpBonded.value).toBe(false)
      expect(gw.hasBpHardware.value).toBe(false)
    })

    it('旧ファーム (bp_bond を送らない) でも bloodPressureConnected=true なら hasBpHardware=true (後方互換フォールバック)', async () => {
      const ws = await connectWs()
      ws.simulateMessage({ type: 'connected', device: 'blood_pressure' })
      expect(gw.bpBonded.value).toBe(false)
      expect(gw.bloodPressureConnected.value).toBe(true)
      expect(gw.hasBpHardware.value).toBe(true)
    })

    it('bond も接続も無ければ hasBpHardware=false', async () => {
      await connectWs()
      expect(gw.hasBpHardware.value).toBe(false)
    })
  })

  // =============================================
  // WebSocket transport
  // =============================================

  describe('WebSocket transport', () => {
    describe('connect (WebSocket fallback)', () => {
      it('WebSerial 非対応 → WebSocket フォールバック', async () => {
        await gw.connect()
        expect(MockWebSocket.instances).toHaveLength(1)
        expect(MockWebSocket.instances[0]!.url).toBe('ws://127.0.0.1:9877')
      })

      it('WebSocket open → isConnected=true, transport=websocket', async () => {
        await gw.connect()
        MockWebSocket.instances[0]!.simulateOpen()
        expect(gw.isConnected.value).toBe(true)
        expect(gw.transport.value).toBe('websocket')
        expect(gw.error.value).toBeNull()
      })

      it('既に OPEN → 再接続しない', async () => {
        await gw.connect()
        MockWebSocket.instances[0]!.simulateOpen()
        await gw.connect()
        expect(MockWebSocket.instances).toHaveLength(1)
      })

      it('既に CONNECTING → 再接続しない', async () => {
        await gw.connect()
        // readyState is still CONNECTING
        await gw.connect()
        expect(MockWebSocket.instances).toHaveLength(1)
      })

      it('WebSocket error → error 設定', async () => {
        await gw.connect()
        MockWebSocket.instances[0]!.simulateError()
        expect(gw.error.value).toBe('BLE ブリッジとの接続でエラーが発生しました')
      })

      it('WebSocket close (非意図的) → 再接続スケジュール', async () => {
        await gw.connect()
        const ws = MockWebSocket.instances[0]!
        ws.simulateOpen()
        ws.simulateClose()
        expect(gw.isConnected.value).toBe(false)
        expect(gw.transport.value).toBeNull()
        vi.advanceTimersByTime(3000)
        expect(MockWebSocket.instances).toHaveLength(2)
      })

      it('再接続 MAX 超過 → エラー', async () => {
        await gw.connect()
        MockWebSocket.instances[0]!.simulateOpen()

        for (let i = 0; i < 10; i++) {
          MockWebSocket.instances[MockWebSocket.instances.length - 1]!.simulateClose()
          vi.advanceTimersByTime(3000)
        }

        MockWebSocket.instances[MockWebSocket.instances.length - 1]!.simulateClose()
        vi.advanceTimersByTime(3000)
        expect(gw.error.value).toBe('BLE ブリッジに接続できません')
      })

      it('WebSocket constructor throw → エラー + 再接続', async () => {
        let callCount = 0
        const OrigWs = MockWebSocket
        vi.stubGlobal('WebSocket', class extends OrigWs {
          constructor(url: string) {
            callCount++
            if (callCount === 1) throw new Error('ws fail')
            super(url)
          }
        })

        await gw.connect()
        expect(gw.error.value).toBe('BLE ブリッジへの WebSocket 接続に失敗しました')
        vi.advanceTimersByTime(3000)
        expect(callCount).toBe(2)

        vi.stubGlobal('WebSocket', OrigWs)
      })
    })

    describe('processMessage via WebSocket', () => {
      async function connectWs(): Promise<MockWebSocket> {
        await gw.connect()
        const ws = MockWebSocket.instances[MockWebSocket.instances.length - 1]!
        ws.simulateOpen()
        return ws
      }

      it('ready → gatewayVersion 設定 (websocket → heartbeat 不開始)', async () => {
        const ws = await connectWs()
        ws.simulateMessage({ type: 'ready', device: 'ble-gw', version: '1.2.3' })
        expect(gw.gatewayVersion.value).toBe('1.2.3')
      })

      it('heartbeat → thermometer/bp 状態更新', async () => {
        const ws = await connectWs()
        ws.simulateMessage({ type: 'heartbeat', uptime: 100, thermo: true, bp: false })
        expect(gw.thermometerConnected.value).toBe(true)
        expect(gw.bloodPressureConnected.value).toBe(false)
      })

      it('connected thermometer', async () => {
        const ws = await connectWs()
        ws.simulateMessage({ type: 'connected', device: 'thermometer' })
        expect(gw.thermometerConnected.value).toBe(true)
      })

      it('connected blood_pressure', async () => {
        const ws = await connectWs()
        ws.simulateMessage({ type: 'connected', device: 'blood_pressure' })
        expect(gw.bloodPressureConnected.value).toBe(true)
      })

      it('disconnected thermometer', async () => {
        const ws = await connectWs()
        ws.simulateMessage({ type: 'connected', device: 'thermometer' })
        ws.simulateMessage({ type: 'disconnected', device: 'thermometer' })
        expect(gw.thermometerConnected.value).toBe(false)
      })

      it('disconnected blood_pressure', async () => {
        const ws = await connectWs()
        ws.simulateMessage({ type: 'connected', device: 'blood_pressure' })
        ws.simulateMessage({ type: 'disconnected', device: 'blood_pressure' })
        expect(gw.bloodPressureConnected.value).toBe(false)
      })

      it('temperature → latestTemperature', async () => {
        const ws = await connectWs()
        ws.simulateMessage({ type: 'temperature', value: 36.7, unit: 'celsius' })
        expect(gw.latestTemperature.value!.value).toBe(36.7)
        expect(gw.latestTemperature.value!.unit).toBe('celsius')
        expect(gw.hasMedicalData.value).toBe(true)
      })

      it('blood_pressure with pulse', async () => {
        const ws = await connectWs()
        ws.simulateMessage({ type: 'blood_pressure', systolic: 120, diastolic: 80, pulse: 72, unit: 'mmHg' })
        expect(gw.latestBloodPressure.value!.systolic).toBe(120)
        expect(gw.latestBloodPressure.value!.pulse).toBe(72)
        expect(gw.hasMedicalData.value).toBe(true)
      })

      it('blood_pressure の measured_at から測った時刻を出す。無ければ takenAt も無い', async () => {
        const ws = await connectWs()
        ws.simulateMessage({ type: 'blood_pressure', systolic: 120, diastolic: 80, unit: 'mmHg', measured_at: 20260915222351 })
        const bp = gw.latestBloodPressure.value!
        // 覚えが無い最初の 1 件は、今測ったものとして扱う
        expect(bp.takenAt).toEqual(bp.measuredAt)
        ws.simulateMessage({ type: 'blood_pressure', systolic: 121, diastolic: 80, unit: 'mmHg' })
        expect(gw.latestBloodPressure.value!.takenAt).toBeUndefined()
      })

      it('blood_pressure pulse=0 → undefined', async () => {
        const ws = await connectWs()
        ws.simulateMessage({ type: 'blood_pressure', systolic: 120, diastolic: 80, pulse: 0, unit: 'mmHg' })
        expect(gw.latestBloodPressure.value!.pulse).toBeUndefined()
      })

      it('blood_pressure pulse undefined → undefined', async () => {
        const ws = await connectWs()
        ws.simulateMessage({ type: 'blood_pressure', systolic: 120, diastolic: 80, unit: 'mmHg' })
        expect(gw.latestBloodPressure.value!.pulse).toBeUndefined()
      })

      it('error → error 設定', async () => {
        const ws = await connectWs()
        ws.simulateMessage({ type: 'error', message: 'BLE scan failed' })
        expect(gw.error.value).toBe('BLE scan failed')
      })

      it('alcohol → latestAlcohol、alcoholStage は result_received (正常でも値 > 0 は over)', async () => {
        const ws = await connectWs()
        ws.simulateMessage({ type: 'alcohol', value: 0.15, unit: 'mg/L', result: 'normal', use_count: 42 })
        expect(gw.latestAlcohol.value!.value).toBe(0.15)
        expect(gw.latestAlcohol.value!.unit).toBe('mg/L')
        expect(gw.latestAlcohol.value!.result).toBe('over')
        expect(gw.latestAlcohol.value!.useCount).toBe(42)
        expect(gw.alcoholStage.value).toBe('result_received')
      })

      it('alcohol (吹込不良、value=0固定)', async () => {
        const ws = await connectWs()
        ws.simulateMessage({ type: 'alcohol', value: 0, unit: 'mg/L', result: 'error', use_count: 5 })
        expect(gw.latestAlcohol.value!.result).toBe('error')
        expect(gw.latestAlcohol.value!.value).toBe(0)
      })

      it('alcohol の形が壊れている (result 無し) → latestAlcohol・alcoholStage は変化しない', async () => {
        const ws = await connectWs()
        ws.simulateMessage({ type: 'alcohol' })
        expect(gw.latestAlcohol.value).toBeNull()
        expect(gw.alcoholStage.value).toBeNull()
      })

      it('alcohol で value が欠けている (result はある) → 0 扱い', async () => {
        const ws = await connectWs()
        ws.simulateMessage({ type: 'alcohol', result: 'error' })
        expect(gw.latestAlcohol.value!.value).toBe(0)
      })

      it('alcohol で use_count が欠けている (result はある) → 0 扱い', async () => {
        const ws = await connectWs()
        ws.simulateMessage({ type: 'alcohol', value: 0.2, unit: 'mg/L', result: 'normal' })
        expect(gw.latestAlcohol.value!.useCount).toBe(0)
      })

      it('reset → 状態変化なし', async () => {
        const ws = await connectWs()
        ws.simulateMessage({ type: 'reset', message: 'restarting' })
        // no crash, no state change
      })

      it('不正 JSON → console.warn', async () => {
        const ws = await connectWs()
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
        if (ws.onmessage) ws.onmessage({ data: 'invalid{json' })
        expect(warnSpy).toHaveBeenCalled()
        warnSpy.mockRestore()
      })
    })

    describe('sendCommand (websocket)', () => {
      it('ws.send 呼び出し', async () => {
        await gw.connect()
        MockWebSocket.instances[0]!.simulateOpen()
        await gw.sendCommand({ cmd: 'scan' })
        expect(MockWebSocket.instances[0]!.sent).toHaveLength(1)
        expect(JSON.parse(MockWebSocket.instances[0]!.sent[0]!)).toEqual({ cmd: 'scan' })
      })

      it('WS not OPEN → 送信しない', async () => {
        await gw.connect()
        MockWebSocket.instances[0]!.simulateOpen()
        // Set transport to websocket, then close the socket
        const ws = MockWebSocket.instances[0]!
        ws.readyState = MockWebSocket.CLOSED
        // sendWsCommand checks readyState
        await gw.sendCommand({ cmd: 'test' })
        expect(ws.sent).toHaveLength(0)
      })
    })

    describe('resetGateway (websocket)', () => {
      it('command: reset 送信', async () => {
        await gw.connect()
        MockWebSocket.instances[0]!.simulateOpen()
        await gw.resetGateway()
        expect(JSON.parse(MockWebSocket.instances[0]!.sent[0]!)).toEqual({ command: 'reset' })
      })

      it('頼むと前の失敗を消し、同じ失敗がもう一度届けばまた出す', async () => {
        await gw.connect()
        const ws = MockWebSocket.instances[0]!
        ws.simulateOpen()
        ws.simulateMessage({ type: 'error', message: 'x' })
        expect(gw.error.value).toBe('x')
        await gw.resetGateway()
        expect(gw.error.value).toBeNull()
        ws.simulateMessage({ type: 'error', message: 'x' })
        expect(gw.error.value).toBe('x')
      })
    })

    describe('disconnect (websocket)', () => {
      it('全状態リセット', async () => {
        await gw.connect()
        const ws = MockWebSocket.instances[0]!
        ws.simulateOpen()
        ws.simulateMessage({ type: 'connected', device: 'thermometer' })
        ws.simulateMessage({ type: 'connected', device: 'blood_pressure' })

        await gw.disconnect()
        expect(gw.isConnected.value).toBe(false)
        expect(gw.transport.value).toBeNull()
        expect(gw.thermometerConnected.value).toBe(false)
        expect(gw.bloodPressureConnected.value).toBe(false)
      })

      it('disconnect 後の close は再接続しない', async () => {
        await gw.connect()
        MockWebSocket.instances[0]!.simulateOpen()
        await gw.disconnect()
        vi.advanceTimersByTime(5000)
        expect(MockWebSocket.instances).toHaveLength(1)
      })

      it('再接続タイマー中に disconnect → タイマークリア', async () => {
        await gw.connect()
        const ws = MockWebSocket.instances[0]!
        ws.simulateOpen()
        ws.simulateClose() // triggers reconnect schedule
        await gw.disconnect()
        vi.advanceTimersByTime(5000)
        expect(MockWebSocket.instances).toHaveLength(1)
      })
    })
  })

  // =============================================
  // clearReadings
  // =============================================

  it('clearReadings → 測定値クリア', async () => {
    await gw.connect()
    const ws = MockWebSocket.instances[0]!
    ws.simulateOpen()
    ws.simulateMessage({ type: 'temperature', value: 36.7, unit: 'celsius' })
    ws.simulateMessage({ type: 'blood_pressure', systolic: 120, diastolic: 80, unit: 'mmHg' })
    ws.simulateMessage({ type: 'alcohol', value: 0.1, unit: 'mg/L', result: 'normal', use_count: 1 })

    gw.clearReadings()
    expect(gw.latestTemperature.value).toBeNull()
    expect(gw.latestBloodPressure.value).toBeNull()
    expect(gw.latestAlcohol.value).toBeNull()
    expect(gw.error.value).toBeNull()
    expect(gw.hasMedicalData.value).toBe(false)
  })

  it('clearAlcoholReading → latestAlcohol だけクリア (他の測定値は触らない)。alcoholStage も result_received を消す', async () => {
    await gw.connect()
    const ws = MockWebSocket.instances[0]!
    ws.simulateOpen()
    ws.simulateMessage({ type: 'temperature', value: 36.7, unit: 'celsius' })
    ws.simulateMessage({ type: 'alcohol', value: 0.1, unit: 'mg/L', result: 'normal', use_count: 1 })
    expect(gw.alcoholStage.value).toBe('result_received')

    gw.clearAlcoholReading()
    expect(gw.latestAlcohol.value).toBeNull()
    expect(gw.latestTemperature.value!.value).toBe(36.7)
    expect(gw.alcoholStage.value).toBeNull()
  })

  // =============================================
  // autoConnect (WebSocket)
  // =============================================

  describe('autoConnect (WebSocket fallback)', () => {
    it('既に接続済み → true', async () => {
      await gw.connect()
      MockWebSocket.instances[0]!.simulateOpen()
      const result = await gw.autoConnect()
      expect(result).toBe(true)
    })

    it('WebSerial 非対応 → WebSocket 接続試行', async () => {
      const result = gw.autoConnect()
      vi.advanceTimersByTime(500)
      expect(await result).toBe(false)
    })
  })

  // =============================================
  // startAutoConnect
  // =============================================

  describe('startAutoConnect', () => {
    it('全リトライ失敗 → false', async () => {
      // serial なし → autoConnect は WebSocket フォールバック → 未接続 = false
      const promise = gw.startAutoConnect(2, 10)
      // 1st autoConnect: connectWebSocket + 500ms wait
      await vi.advanceTimersByTimeAsync(500)
      // 1st interval
      await vi.advanceTimersByTimeAsync(10)
      // 2nd autoConnect: connectWebSocket + 500ms wait
      await vi.advanceTimersByTimeAsync(500)
      expect(await promise).toBe(false)
    })

    it('serial 接続成功 → 即 true (WS フォールバックなし)', async () => {
      const dev = createMockPort()
      installSerialMock({ getPorts: vi.fn(async () => [dev.port]) })
      await load()
      dev.emit('DEVICE cores3 VER=1.2.3\n{"type":"ready","version":"1.0.0"}\n')
      const promise = gw.startAutoConnect(2, 10)
      await vi.advanceTimersByTimeAsync(0)
      expect(await promise).toBe(true)
      expect(gw.transport.value).toBe('serial')
      expect(MockWebSocket.instances).toHaveLength(0)
    })

    it('serial ポート 0 件が続く → 2 回目以降 WS ブリッジへフォールバック (#123)', async () => {
      installSerialMock({ getPorts: vi.fn(async () => []) })
      await load()
      const promise = gw.startAutoConnect(3, 10)
      // 1 回目の失敗 (claim の待ち 3 秒) ではまだ WS を試さない
      await vi.advanceTimersByTimeAsync(3000)
      expect(MockWebSocket.instances).toHaveLength(0)
      // interval → 2 回目の serial 失敗 → WS フォールバック開始
      await vi.advanceTimersByTimeAsync(10 + 3000)
      expect(MockWebSocket.instances).toHaveLength(1)
      expect(MockWebSocket.instances[0]!.url).toBe('ws://127.0.0.1:9877')
      MockWebSocket.instances[0]!.simulateOpen()
      await vi.advanceTimersByTimeAsync(500)
      expect(await promise).toBe(true)
      expect(gw.transport.value).toBe('websocket')
    })

    it('serial 0 件 + WS ブリッジも不在 → WS を後始末して false (#123)', async () => {
      installSerialMock({ getPorts: vi.fn(async () => []) })
      await load()
      const promise = gw.startAutoConnect(2, 10)
      await vi.advanceTimersByTimeAsync(3000 + 10 + 3000) // 1 回目失敗 + interval → 2 回目失敗 → WS フォールバック
      await vi.advanceTimersByTimeAsync(500) // WS 未接続 → disconnect
      expect(await promise).toBe(false)
      expect(gw.isConnected.value).toBe(false)
      expect(MockWebSocket.instances).toHaveLength(1)
      expect(MockWebSocket.instances[0]!.readyState).toBe(MockWebSocket.CLOSED)
    })
  })


  // =============================================
  // Serial transport
  //
  // ポートの探索・open・機種判定は useSerialArbiter → useCoreS3Serial に移った (#182)。
  // ここで見るのは「BLE ゲートウェイとして外から見える挙動」が不変であること。
  // =============================================

  describe('Serial transport', () => {
    describe('connect (serial / 手動ポートピッカー)', () => {
      it('許可 → arbiter が open する (自前で open しないので二重 open にならない)', async () => {
        const dev = createMockPort()
        const requestPort = vi.fn(async () => dev.port)
        installSerialMock({ getPorts: vi.fn(async () => [dev.port]), requestPort })
        await load()
        dev.emit('DEVICE cores3 VER=1.2.3\n{"type":"ready","version":"1.0.0"}\n')

        const p = gw.connect()
        await vi.advanceTimersByTimeAsync(0)
        await p

        expect(requestPort).toHaveBeenCalledTimes(1)
        // 許可のあと開くのは arbiter の 1 回だけ
        expect(dev.port.open).toHaveBeenCalledTimes(1)
        expect(gw.isConnected.value).toBe(true)
        expect(gw.transport.value).toBe('serial')
        expect(gw.error.value).toBeNull()
      })

      it('ポートピッカーをキャンセル → 未接続 / エラーなし', async () => {
        const getPorts = vi.fn(async () => [])
        installSerialMock({
          getPorts,
          requestPort: vi.fn(async () => { throw new DOMException('cancel', 'NotFoundError') }),
        })
        await load()

        await gw.connect()
        expect(gw.isConnected.value).toBe(false)
        expect(gw.error.value).toBeNull()
        expect(getPorts).not.toHaveBeenCalled()
      })
    })

    describe('autoConnect (serial)', () => {
      it('JSON 行が先着 → 接続 (STATUS の応答を待たない)', async () => {
        const dev = createMockPort()
        await connectSerial(dev)

        expect(gw.transport.value).toBe('serial')
        expect(gw.gatewayVersion.value).toBe('1.0.0')
        // 自前の列挙をしないので open は arbiter の 1 回だけ
        expect(dev.port.open).toHaveBeenCalledTimes(1)
      })

      it('ポートが 1 つも無い → 3 秒待って false', async () => {
        installSerialMock({ getPorts: vi.fn(async () => []) })
        await load()

        const p = gw.autoConnect()
        await vi.advanceTimersByTimeAsync(3000)
        expect(await p).toBe(false)
        expect(gw.isConnected.value).toBe(false)
      })

      it('既に接続済み → 探索せず true', async () => {
        const dev = createMockPort()
        await connectSerial(dev)

        expect(await gw.autoConnect()).toBe(true)
      })

      it('CoreS3 が先に (起動時の探索で) 繋がっていても、あとから wire すれば isConnected が立つ (Refs #238)', async () => {
        const dev = createMockPort()
        dev.emit('DEVICE cores3 VER=1.2.3\n{"type":"ready","version":"1.0.0"}\n')
        installSerialMock({ getPorts: vi.fn(async () => [dev.port]) })
        await load()

        const { useCoreS3Serial } = await import('~/composables/useCoreS3Serial')
        const probe = useCoreS3Serial().startupProbe()
        await vi.advanceTimersByTimeAsync(0)
        expect(await probe).toBe(true)
        // まだ wire していない
        expect(gw.isConnected.value).toBe(false)

        expect(await autoConnect()).toBe(true)
        expect(gw.isConnected.value).toBe(true)
        expect(gw.transport.value).toBe('serial')
      })

      it('警告デバイス (VoiceS3R) のポートは掴まない (#135)', async () => {
        const alarm = createMockPort()
        alarm.emit('EVT ALARM state=alarming cause=silence\n')
        installSerialMock({ getPorts: vi.fn(async () => [alarm.port]) })
        await load()

        const p = gw.autoConnect()
        // coreS3 / atomS3 それぞれの CLAIM_TIMEOUT (3 秒) で false に解決する
        await vi.advanceTimersByTimeAsync(3000)
        expect(await p).toBe(false)
        expect(gw.isConnected.value).toBe(false)

        // DEVICE 行が来ないので、arbiter 自身のプローブ窓 (8 秒) が切れるまで手放さない
        await vi.advanceTimersByTimeAsync(5000)
        expect(alarm.port.close).toHaveBeenCalledTimes(1)
      })
    })

    // =============================================
    // Atom S3 (血圧計用 PC の測定台、Refs ippoan/alc-app#353)
    // =============================================
    describe('Atom S3 (測定台)', () => {
      /**
       * DEVICE bp-station (実機と同じ名乗り) を先着させる。
       * kind が一致しないので coreS3 側は claim されないが、coreS3.connect() 自身の
       * 待ち (CLAIM_TIMEOUT=3 秒) は arbiter の判定の速さと無関係に満了するまで
       * 解決しないので、それを待ってから atomS3 側の結果を見る。通常の autoConnect
       * ヘルパー (0ms 分の進行) では足りない
       */
      async function connectAtomS3(dev: MockPortHandle) {
        installSerialMock({ getPorts: vi.fn(async () => [dev.port]) })
        await load()
        dev.emit('DEVICE bp-station VER=0.1.0\n')
        const p = gw.autoConnect()
        await vi.advanceTimersByTimeAsync(3000)
        expect(await p).toBe(true)
      }

      it('CoreS3 が居ない PC では Atom S3 (測定台) が名乗り出て isConnected が立つ', async () => {
        const dev = createMockPort()
        await connectAtomS3(dev)

        expect(gw.isConnected.value).toBe(true)
        expect(gw.transport.value).toBe('serial')
      })

      it('Atom S3 からの血圧 JSON も processMessage を通る (CoreS3 と同じ語彙)', async () => {
        const dev = createMockPort()
        await connectAtomS3(dev)

        dev.emit('{"type":"blood_pressure","systolic":120,"diastolic":80,"pulse":72,"unit":"mmHg"}\n')
        await vi.advanceTimersByTimeAsync(0)

        expect(gw.latestBloodPressure.value).toEqual({ systolic: 120, diastolic: 80, pulse: 72, unit: 'mmHg', measuredAt: expect.any(Date) })
      })

      it('抜線でも state を畳む (CoreS3 と同じ cleanup 経路)', async () => {
        const dev = createMockPort()
        await connectAtomS3(dev)

        dev.end()
        await vi.advanceTimersByTimeAsync(0)

        expect(gw.isConnected.value).toBe(false)
        expect(gw.transport.value).toBeNull()
      })

      it('手動接続 (ポートピッカー) でも CoreS3 が claim できなければ Atom S3 側の結果を見る', async () => {
        const dev = createMockPort()
        const requestPort = vi.fn(async () => dev.port)
        installSerialMock({ getPorts: vi.fn(async () => [dev.port]), requestPort })
        await load()
        dev.emit('DEVICE bp-station VER=0.1.0\n')

        const p = gw.connect()
        await vi.advanceTimersByTimeAsync(3000)
        await p

        expect(gw.isConnected.value).toBe(true)
        expect(gw.transport.value).toBe('serial')
      })
    })

    describe('processMessage (serial)', () => {
      it('ready → gatewayVersion + heartbeat 監視開始 (serial のみ)', async () => {
        const dev = createMockPort()
        await connectSerial(dev)

        expect(gw.gatewayVersion.value).toBe('1.0.0')

        // 30 秒 heartbeat が来なければ掴み直しへ (点検は 10 秒ごとなので 40 秒目に気づく)
        await vi.advanceTimersByTimeAsync(40000)
        expect(gw.isConnected.value).toBe(false)
        expect(gw.transport.value).toBeNull()
        expect(dev.port.close).toHaveBeenCalledTimes(1)
      })

      it('heartbeat が来ている間は掴み直さない', async () => {
        const dev = createMockPort()
        await connectSerial(dev)

        for (let i = 0; i < 4; i++) {
          await vi.advanceTimersByTimeAsync(10000)
          dev.emit('{"type":"heartbeat","thermo":true,"bp":false}\n')
          await vi.advanceTimersByTimeAsync(0)
        }

        expect(gw.isConnected.value).toBe(true)
        expect(gw.thermometerConnected.value).toBe(true)
        expect(gw.bloodPressureConnected.value).toBe(false)
      })

      it('ready 以外で始まる serial 接続では heartbeat 監視を始めない', async () => {
        const dev = createMockPort()
        await connectSerial(dev, false)

        await vi.advanceTimersByTimeAsync(60000)
        expect(gw.isConnected.value).toBe(true)
      })

      it('serial でも WebSocket と同じ分岐を通る (温度・血圧・機器・エラー)', async () => {
        const dev = createMockPort()
        await connectSerial(dev)

        dev.emit('{"type":"connected","device":"thermometer"}\n')
        dev.emit('{"type":"connected","device":"blood_pressure"}\n')
        dev.emit('{"type":"temperature","value":36.7}\n')
        dev.emit('{"type":"blood_pressure","systolic":120,"diastolic":80,"pulse":66}\n')
        await vi.advanceTimersByTimeAsync(0)

        expect(gw.thermometerConnected.value).toBe(true)
        expect(gw.bloodPressureConnected.value).toBe(true)
        expect(gw.latestTemperature.value?.value).toBe(36.7)
        expect(gw.latestBloodPressure.value?.pulse).toBe(66)
        expect(gw.hasMedicalData.value).toBe(true)

        dev.emit('{"type":"disconnected","device":"thermometer"}\n')
        dev.emit('{"type":"disconnected","device":"blood_pressure"}\n')
        dev.emit('{"type":"error","message":"BLE スキャンに失敗しました"}\n')
        await vi.advanceTimersByTimeAsync(0)

        expect(gw.thermometerConnected.value).toBe(false)
        expect(gw.bloodPressureConnected.value).toBe(false)
        expect(gw.error.value).toBe('BLE スキャンに失敗しました')
      })
    })

    describe('EVT FC1200 → alcoholStage (#238)', () => {
      // ★ 待機画面 (点呼の測定に入る前) でも段階が立つこと (Refs ippoan/rust-alc-api#644)。
      // 購読を wire() の中に置いていたころは autoConnect() を通るまで立たなかった —
      // autoConnect() を呼ぶのは AlcMeasurement だけで、あれは measuring 段にしか出ない。
      it('★ autoConnect を通らなくても段階が立つ (起動時の探索だけで繋がっている待機画面)', async () => {
        const dev = createMockPort()
        dev.emit('DEVICE cores3 VER=1.2.3\n{"type":"ready","version":"1.0.0"}\n')
        installSerialMock({ getPorts: vi.fn(async () => [dev.port]) })
        await load()

        // 起動時の探索でポートは掴まれるが、BLE ゲートウェイは wire していない
        const { useCoreS3Serial } = await import('~/composables/useCoreS3Serial')
        const probe = useCoreS3Serial().startupProbe()
        await vi.advanceTimersByTimeAsync(0)
        expect(await probe).toBe(true)
        expect(gw.isConnected.value).toBe(false)

        dev.emit('EVT FC1200 WARMING 120 5\n')
        await vi.advanceTimersByTimeAsync(0)

        expect(gw.alcoholStage.value).toBe('warming_up')

        dev.emit('EVT FC1200 BLOW_WAITING\n')
        await vi.advanceTimersByTimeAsync(0)
        expect(gw.alcoholStage.value).toBe('blow_waiting')

        // **wire していないことは変わらない** — ポートの掴み直しも heartbeat も起きない
        expect(gw.isConnected.value).toBe(false)
      })

      it('useBleGateway を 2 回呼んでも購読は 1 本 (複数の component から呼ばれる)', async () => {
        const dev = createMockPort()
        await connectSerial(dev)

        // NormalMeasurement / BleStatus / TenkoKiosk … と複数から呼ばれる形
        const second = useBleGateway()

        dev.emit('EVT FC1200 WARMING 120 5\n')
        await vi.advanceTimersByTimeAsync(0)

        // 同じ ref を共有し、二重登録で壊れたりしない
        expect(second.alcoholStage.value).toBe('warming_up')
        expect(gw.alcoholStage.value).toBe('warming_up')
      })

      it('BLOW_WAITING → blow_waiting', async () => {
        const dev = createMockPort()
        await connectSerial(dev)

        dev.emit('EVT FC1200 BLOW_WAITING\n')
        await vi.advanceTimersByTimeAsync(0)

        expect(gw.alcoholStage.value).toBe('blow_waiting')
      })

      it('WARMING <sec> <days> → warming_up / MEASURING → measuring / CONNECTED <model> → connected', async () => {
        const dev = createMockPort()
        await connectSerial(dev)

        dev.emit('EVT FC1200 WARMING 120 5\n')
        await vi.advanceTimersByTimeAsync(0)
        expect(gw.alcoholStage.value).toBe('warming_up')

        dev.emit('EVT FC1200 MEASURING\n')
        await vi.advanceTimersByTimeAsync(0)
        expect(gw.alcoholStage.value).toBe('measuring')

        dev.emit('EVT FC1200 CONNECTED FC-1200\n')
        await vi.advanceTimersByTimeAsync(0)
        expect(gw.alcoholStage.value).toBe('connected')
      })

      it('BLOW_TIMEOUT → 段階なし (null) に戻る', async () => {
        const dev = createMockPort()
        await connectSerial(dev)

        dev.emit('EVT FC1200 BLOW_WAITING\n')
        await vi.advanceTimersByTimeAsync(0)
        expect(gw.alcoholStage.value).toBe('blow_waiting')

        dev.emit('EVT FC1200 BLOW_TIMEOUT\n')
        await vi.advanceTimersByTimeAsync(0)
        expect(gw.alcoholStage.value).toBeNull()
      })

      it('未知の args[0] → null (対応表に無い値は握りつぶす)', async () => {
        const dev = createMockPort()
        await connectSerial(dev)

        dev.emit('EVT FC1200 BLOW_WAITING\n')
        await vi.advanceTimersByTimeAsync(0)
        expect(gw.alcoholStage.value).toBe('blow_waiting')

        dev.emit('EVT FC1200 SOME_FUTURE_STATE\n')
        await vi.advanceTimersByTimeAsync(0)
        expect(gw.alcoholStage.value).toBeNull()
      })

      it('args が無い EVT FC1200 → null', async () => {
        const dev = createMockPort()
        await connectSerial(dev)

        dev.emit('EVT FC1200\n')
        await vi.advanceTimersByTimeAsync(0)
        expect(gw.alcoholStage.value).toBeNull()
      })

      it('FC1200 以外の EVT は無視する', async () => {
        const dev = createMockPort()
        await connectSerial(dev)

        dev.emit('EVT FC1200 BLOW_WAITING\n')
        await vi.advanceTimersByTimeAsync(0)
        expect(gw.alcoholStage.value).toBe('blow_waiting')

        dev.emit('EVT NFC_READY\n')
        await vi.advanceTimersByTimeAsync(0)
        // FC1200 以外の EVT では上書きされない
        expect(gw.alcoholStage.value).toBe('blow_waiting')
      })

      it('alcohol の JSON → result_received (transport 共通の processMessage)', async () => {
        const dev = createMockPort()
        await connectSerial(dev)

        dev.emit('{"type":"alcohol","value":0.1,"unit":"mg/L","result":"normal","use_count":1}\n')
        await vi.advanceTimersByTimeAsync(0)

        expect(gw.alcoholStage.value).toBe('result_received')
      })

      it('clearAlcoholReading は blow_waiting を消さない (次の運転者の mount 時に既に吹込中のことがある)', async () => {
        const dev = createMockPort()
        await connectSerial(dev)

        dev.emit('EVT FC1200 BLOW_WAITING\n')
        await vi.advanceTimersByTimeAsync(0)
        expect(gw.alcoholStage.value).toBe('blow_waiting')

        gw.clearAlcoholReading()
        expect(gw.alcoholStage.value).toBe('blow_waiting')
      })
    })

    describe('sendCommand / resetGateway (serial)', () => {
      it('JSON 1 行として書く', async () => {
        const dev = createMockPort()
        await connectSerial(dev)

        await gw.sendCommand({ cmd: 'scan' })
        expect(dev.writes).toContain('{"cmd":"scan"}\n')
      })

      it('resetGateway → { cmd: "reset" } を送る (ポートは手放さない)', async () => {
        const dev = createMockPort()
        await connectSerial(dev)

        await gw.resetGateway()
        expect(dev.writes).toContain('{"cmd":"reset"}\n')
        expect(gw.isConnected.value).toBe(true)
        expect(gw.transport.value).toBe('serial')
      })

      it('書けなくなったら warn してポートを返す', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const dev = createMockPort()
        await connectSerial(dev)
        dev.setWriteError(true)

        await gw.sendCommand({ cmd: 'scan' })
        expect(warn).toHaveBeenCalledWith('[BLE-GW] sendCommand failed:', { cmd: 'scan' })
        expect(gw.isConnected.value).toBe(false)
        warn.mockRestore()
      })

      it('未接続なら何も書かない', async () => {
        installSerialMock({ getPorts: vi.fn(async () => []) })
        await load()

        await gw.sendCommand({ cmd: 'scan' })
        expect(gw.isConnected.value).toBe(false)
      })
    })

    describe('ポートを失ったとき', () => {
      it('抜線 → serial の state を畳み、arbiter が掴み直す', async () => {
        const dev = createMockPort()
        await connectSerial(dev)
        dev.emit('{"type":"heartbeat","thermo":true,"bp":true}\n')
        await vi.advanceTimersByTimeAsync(0)
        expect(gw.thermometerConnected.value).toBe(true)

        dev.end()
        await vi.advanceTimersByTimeAsync(0)

        expect(gw.isConnected.value).toBe(false)
        expect(gw.transport.value).toBeNull()
        expect(gw.thermometerConnected.value).toBe(false)
        expect(gw.bloodPressureConnected.value).toBe(false)

        // 登録は残っている → 10 秒後の再スキャンで開き直す
        await vi.advanceTimersByTimeAsync(10000)
        expect(dev.port.open).toHaveBeenCalledTimes(2)
      })

      it('disconnect → 登録ごと降りるので探索しない', async () => {
        const dev = createMockPort()
        await connectSerial(dev)

        await gw.disconnect()
        expect(gw.isConnected.value).toBe(false)
        expect(gw.transport.value).toBeNull()

        await vi.advanceTimersByTimeAsync(30000)
        expect(dev.port.open).toHaveBeenCalledTimes(1)
      })
    })

    describe('scheduleReconnect (serial)', () => {
      it('heartbeat タイムアウトのあと掴み直せれば元に戻る', async () => {
        const dev = createMockPort()
        await connectSerial(dev)

        // heartbeat 断 → 掴み直しへ
        await vi.advanceTimersByTimeAsync(40000)
        expect(gw.isConnected.value).toBe(false)

        // arbiter の再スキャン + backoff 越しに復帰する
        dev.emit('DEVICE cores3 VER=1.2.3\n{"type":"ready","version":"1.0.0"}\n')
        await vi.advanceTimersByTimeAsync(20000)
        expect(gw.isConnected.value).toBe(true)
        expect(gw.transport.value).toBe('serial')
      })

      it('掴み直せないまま上限に達したらエラーを出して諦める', async () => {
        const dev = createMockPort()
        await connectSerial(dev)
        installSerialMock({ getPorts: vi.fn(async () => []) })

        await vi.advanceTimersByTimeAsync(40000)
        // 2s, 4s, 8s ... と 10 回分の backoff (各回 claim の待ち 3 秒つき)
        await vi.advanceTimersByTimeAsync(300000)

        expect(gw.error.value).toBe('BLE ゲートウェイへの再接続に失敗しました')
        expect(gw.isConnected.value).toBe(false)
      })
    })

    describe('公開 API', () => {
      it('返すキーは #182 の前後で変わらない (呼び出し元は触らない、#322 で bpBonded/hasBpHardware を追加)', () => {
        expect(Object.keys(gw).sort()).toEqual([
          'alcoholStage',
          'autoConnect',
          'bloodPressureConnected',
          'bpBonded',
          'clearAlcoholReading',
          'clearReadings',
          'connect',
          'disconnect',
          'error',
          'gatewayVersion',
          'hasBpHardware',
          'hasMedicalData',
          'isConnected',
          'latestAlcohol',
          'latestBloodPressure',
          'latestTemperature',
          'resetGateway',
          'sendCommand',
          'startAutoConnect',
          'thermometerConnected',
          'transport',
        ])
      })

      it('navigator.serial は直接列挙しない (探索は arbiter 経由の 1 回)', async () => {
        const dev = createMockPort()
        const getPorts = vi.fn(async () => [dev.port])
        installSerialMock({ getPorts })
        await load()
        dev.emit('DEVICE cores3 VER=1.2.3\n{"type":"ready","version":"1.0.0"}\n')
        await autoConnect()

        expect(getPorts).toHaveBeenCalledTimes(1)
      })
    })
  })

  // ---------- Vein Station の RS232 につないだ FC-1200 (Refs ippoan/alc-app#436) ----------
  // PC に挿すのは Vein Station (`DEVICE timecard`) だけ。CoreS3 と同じ `EVT FC1200` と
  // alcohol JSON を出すが、ポートは指静脈・端末 JWT と共用なので transports には入れない

  describe('Vein Station (DEVICE timecard)', () => {
    async function connectVein(dev: MockPortHandle) {
      installSerialMock({ getPorts: vi.fn(async () => [dev.port]) })
      await load()
      const { useVeinSerial } = await import('~/composables/useVeinSerial')
      const vein = useVeinSerial()
      dev.emit('DEVICE timecard VER=0.1.0\n')
      const p = vein.connect(0)
      await vi.advanceTimersByTimeAsync(0)
      expect(await p).toBe(true)
      return vein
    }

    it('EVT FC1200 → alcoholStage、alcohol JSON → latestAlcohol (autoConnect を通らなくても)', async () => {
      const dev = createMockPort()
      await connectVein(dev)
      expect(gw.isConnected.value).toBe(false)

      dev.emit('EVT FC1200 BLOW_WAITING\n')
      await vi.advanceTimersByTimeAsync(0)
      expect(gw.alcoholStage.value).toBe('blow_waiting')

      dev.emit('{"type":"alcohol","value":0.15,"unit":"mg/L","result":"over","use_count":7}\n')
      await vi.advanceTimersByTimeAsync(0)
      expect(gw.latestAlcohol.value).toMatchObject({ value: 0.15, result: 'over', useCount: 7 })
      expect(gw.alcoholStage.value).toBe('result_received')

      // BLE ゲートウェイとしては繋がない (transport は立たない)
      expect(gw.isConnected.value).toBe(false)
      expect(gw.transport.value).toBeNull()
    })

    it('alcohol 以外の JSON (ready / error) は見ない — heartbeat 監視もエラー表示も起きない', async () => {
      const dev = createMockPort()
      await connectVein(dev)

      dev.emit('{"type":"ready","version":"9.9.9"}\n')
      dev.emit('{"type":"error","message":"x"}\n')
      await vi.advanceTimersByTimeAsync(0)

      expect(gw.gatewayVersion.value).toBeNull()
      expect(gw.error.value).toBeNull()
    })

    it('体温計の temperature / connected / disconnected を CoreS3 と同じく受ける', async () => {
      const dev = createMockPort()
      await connectVein(dev)

      dev.emit('{"type":"connected","device":"thermometer","name":"NT-100B"}\n')
      await vi.advanceTimersByTimeAsync(0)
      expect(gw.thermometerConnected.value).toBe(true)

      dev.emit('{"type":"temperature","value":36.4,"unit":"celsius"}\n')
      await vi.advanceTimersByTimeAsync(0)
      expect(gw.latestTemperature.value).toMatchObject({ value: 36.4, unit: 'celsius' })

      dev.emit('{"type":"disconnected","device":"thermometer"}\n')
      await vi.advanceTimersByTimeAsync(0)
      expect(gw.thermometerConnected.value).toBe(false)

      // それでも BLE ゲートウェイとしては繋がない
      expect(gw.isConnected.value).toBe(false)
      expect(gw.transport.value).toBeNull()
    })

    it('★ 時計が 10 分遅れたニプロをオムロンと一緒に使っても、今測った値を前の値にしない', async () => {
      // 秒が 00 の血圧計の時刻は 1 分の余裕を見る (bp-clock.ts) ので、下のどの時刻も 00 秒に当たらない固定の時刻から始める
      // (実時計のままだと、40 秒に始まった回だけ、遅れて届いた値が 00 秒になって落ちる)
      vi.setSystemTime(new Date('2026-09-15T13:23:30Z'))
      const keys = ['bp-clock-gaps:omron', 'bp-clock-gaps:other']
      for (const k of keys) localStorage.removeItem(k)
      const dev = createMockPort()
      await connectVein(dev)
      /** 今から `lagMs` 遅れた血圧計の時計 (日本時間の YYYYMMDDHHMMSS) */
      const stamp = (lagMs: number) => new Date(Date.now() - lagMs + 9 * 3_600_000).toISOString().replace(/\D/g, '').slice(0, 14)
      const measure = async (evt: string, lagMs: number) => {
        dev.emit(`${evt}\n{"type":"blood_pressure","systolic":120,"diastolic":80,"unit":"mmHg","measured_at":${stamp(lagMs)}}\n`)
        await vi.advanceTimersByTimeAsync(0)
        return gw.latestBloodPressure.value!
      }

      for (const [evt, lagMs] of [['EVT OMRON_SUB n=5', 0], ['EVT BP_CONN try', 600_000], ['EVT OMRON_SUB n=5', 0]] as const) {
        const bp = await measure(evt, lagMs)
        expect(bp.takenAt).toEqual(bp.measuredAt)
        vi.setSystemTime(Date.now() + 300_000)
      }
      // 遅れて届いた値は、時計が合っているオムロンでも前に測ったものと分かる
      const late = await measure('EVT OMRON_SUB n=5', 400_000)
      expect(late.measuredAt.getTime() - late.takenAt!.getTime()).toBeGreaterThan(390_000)
      for (const k of keys) localStorage.removeItem(k)
    })

    it('血圧計の connected / blood_pressure / bp_bond / disconnected を受ける (omron_bp ON のとき Vein が中継する)', async () => {
      const dev = createMockPort()
      await connectVein(dev)

      dev.emit('{"type":"bp_bond","bonded":true}\n')
      await vi.advanceTimersByTimeAsync(0)
      expect(gw.hasBpHardware.value).toBe(true)

      dev.emit('{"type":"connected","device":"blood_pressure"}\n')
      await vi.advanceTimersByTimeAsync(0)
      expect(gw.bloodPressureConnected.value).toBe(true)

      dev.emit('{"type":"blood_pressure","systolic":120,"diastolic":80,"pulse":60}\n')
      await vi.advanceTimersByTimeAsync(0)
      expect(gw.latestBloodPressure.value).toMatchObject({ systolic: 120, diastolic: 80, pulse: 60, unit: 'mmHg' })

      dev.emit('{"type":"disconnected","device":"blood_pressure"}\n')
      await vi.advanceTimersByTimeAsync(0)
      expect(gw.bloodPressureConnected.value).toBe(false)

      // BLE ゲートウェイとしては繋がない
      expect(gw.isConnected.value).toBe(false)
      expect(gw.transport.value).toBeNull()
    })

    it('heartbeat は見ない (30 秒無音の監視を動かさない)', async () => {
      const dev = createMockPort()
      await connectVein(dev)

      dev.emit('{"type":"heartbeat","thermo":true,"bp":true}\n')
      await vi.advanceTimersByTimeAsync(0)

      expect(gw.bloodPressureConnected.value).toBe(false)
      expect(gw.thermometerConnected.value).toBe(false)
    })

    it('gateway の disconnect / cleanup は Vein Station のポートを返さない (指静脈・端末 JWT が止まらない)', async () => {
      const dev = createMockPort()
      const vein = await connectVein(dev)

      await gw.disconnect()
      await vi.advanceTimersByTimeAsync(0)

      expect(vein.isConnected.value).toBe(true)
      expect(dev.port.close).not.toHaveBeenCalled()

      // 以後も FC-1200 の段階は届く
      dev.emit('EVT FC1200 MEASURING\n')
      await vi.advanceTimersByTimeAsync(0)
      expect(gw.alcoholStage.value).toBe('measuring')

      await vein.disconnect()
    })
  })
})
