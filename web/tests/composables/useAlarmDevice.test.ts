import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// --- Mock SerialPort ---

interface MockPortHandle {
  port: any
  reader: any
  writer: any
  writes: string[]
  /** デバイスからの受信行を流す (未読なら queue に積まれる) */
  emit: (text: string) => void
  push: (chunk: { value?: Uint8Array; done: boolean }) => void
  setWriteError: (v: boolean) => void
}

function createMockPort(options?: {
  readable?: boolean
  writable?: boolean
  vid?: number
  openError?: Error
  writeError?: boolean
  closeError?: boolean
}): MockPortHandle {
  const queue: Array<{ value?: Uint8Array; done: boolean }> = []
  let pending: ((chunk: { value?: Uint8Array; done: boolean }) => void) | null = null
  let cancelled = false
  let writeError = options?.writeError ?? false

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
    open: vi.fn(async () => {
      if (options?.openError) throw options.openError
    }),
    close: vi.fn(async () => {
      if (options?.closeError) throw new Error('close failed')
    }),
    readable: options?.readable === false ? null : { getReader: vi.fn(() => reader) },
    writable: options?.writable === false ? null : { getWriter: vi.fn(() => writer) },
    getInfo: vi.fn(() => ({ usbVendorId: options?.vid ?? 0x303A, usbProductId: 0x1001 })),
  }

  return {
    port,
    reader,
    writer,
    writes,
    emit: (text: string) => push({ value: new TextEncoder().encode(text), done: false }),
    push,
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

/**
 * ポートの探索・open・`DEVICE` プローブ・機種判定は useSerialArbiter に移った
 * (#182, #353)。ここで見るのは「警告デバイスの利用側として外から見える挙動」が
 * 不変であること — 公開 API の形、heartbeat の周期と中身、deviceState、再スキャンの間隔。
 */
describe('useAlarmDevice', () => {
  let mod: typeof import('~/composables/useAlarmDevice')
  let alarm: ReturnType<typeof mod.useAlarmDevice>

  /** heartbeat の中身の素 (useActiveRooms の state)。既定は「購読中・着信なし」 */
  function setRooms(opts: { watching?: boolean; rooms?: string[]; joined?: string | null } = {}) {
    useState<boolean>('active-rooms-watching').value = opts.watching ?? true
    useState<string[]>('active-rooms').value = opts.rooms ?? []
    useState<string | null>('active-rooms-joined').value = opts.joined ?? null
    useState<string[]>('active-rooms-handled').value = []
  }

  async function load() {
    vi.resetModules()
    mod = await import('~/composables/useAlarmDevice')
    // useState は Nuxt app に残るためテスト間で明示リセット
    setRooms()
    alarm = mod.useAlarmDevice()
  }

  let logSpy: ReturnType<typeof vi.spyOn>

  beforeEach(async () => {
    vi.clearAllMocks()
    // 診断ログ ([ALARM-DEV] / [SERIAL]) はテスト出力に流さない。中身を見るテストは logSpy を読む
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    // 再接続の印は reload をまたぐ想定 (sessionStorage) なのでテスト間で持ち越さない
    sessionStorage.clear()
    // 見送ったポートの再訪判定が Date.now() を見るので Date も止める
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Date'] })
    delete (navigator as any).serial
  })

  afterEach(async () => {
    await alarm?.disconnect()
    delete (navigator as any).serial
    vi.useRealTimers()
    logSpy.mockRestore()
  })

  /** `[ALARM-DEV] …` のログだけ (prefix と末尾の経過 ms を落とした本文) */
  function alarmLogs(): string[] {
    return logSpy.mock.calls
      .map(args => String(args[0]))
      .filter(line => line.startsWith('[ALARM-DEV] '))
      .map(line => line.replace('[ALARM-DEV] ', '').replace(/ \(\+\d+ms\)$/, ''))
  }

  // ---------- isSupported ----------

  describe('WebSerial 非対応', () => {
    it('isSupported=false / connect しても何もしない', async () => {
      await load()
      expect(alarm.isSupported).toBe(false)
      alarm.connect()
      await vi.advanceTimersByTimeAsync(20000)
      expect(alarm.isConnected.value).toBe(false)
    })
  })

  // ---------- 探索 ----------

  describe('探索', () => {
    it('引数なしなら 5 秒待ってから探索する (BLE GW に先に選ばせる)', async () => {
      const dev = createMockPort()
      installSerialMock({ getPorts: vi.fn(async () => [dev.port]) })
      await load()
      alarm.connect()

      await vi.advanceTimersByTimeAsync(4999)
      expect(dev.port.open).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(1)
      expect(dev.port.open).toHaveBeenCalledTimes(1)
    })

    it('connect(0) なら待たずに探索する (BLE GW と同居しない管理者 PC)', async () => {
      const dev = createMockPort()
      dev.emit('DEVICE alarm VER=0.1.0\n')
      installSerialMock({ getPorts: vi.fn(async () => [dev.port]) })
      await load()
      alarm.connect(0)

      await vi.advanceTimersByTimeAsync(0)
      expect(dev.port.open).toHaveBeenCalledTimes(1)
      expect(alarm.isConnected.value).toBe(true)
    })

    it('DEVICE alarm 行 → 採用して接続し、onOpen で STATUS を 1 回撃って初期状態を取る', async () => {
      const dev = createMockPort()
      dev.emit('DEVICE alarm VER=0.1.0\n')
      installSerialMock({ getPorts: vi.fn(async () => [dev.port]) })
      await load()
      alarm.connect()
      await vi.advanceTimersByTimeAsync(5000)

      expect(alarm.isConnected.value).toBe(true)
      // DEVICE は名乗り専用で状態を持たないため、onOpen が STATUS を 1 回撃つ
      expect(dev.writes).toContain('STATUS\n')

      dev.emit('STATUS alarm state=alarming cause=silence hb_age_ms=1200 VER=0.1.0\n')
      await vi.advanceTimersByTimeAsync(0)
      expect(alarm.deviceState.value).toEqual({ state: 'alarming', cause: 'silence' })
    })

    it('STATUS alarm 行 → state/cause 以外のトークンは無視する', async () => {
      const dev = createMockPort()
      dev.emit('DEVICE alarm VER=0.1.0\n')
      installSerialMock({ getPorts: vi.fn(async () => [dev.port]) })
      await load()
      alarm.connect()
      await vi.advanceTimersByTimeAsync(5000)

      dev.emit('STATUS alarm state=muted cause=ng:fc1200 hb_age_ms=1200 VER=0.1.0\n')
      await vi.advanceTimersByTimeAsync(0)
      expect(alarm.deviceState.value).toEqual({ state: 'muted', cause: 'ng:fc1200' })
    })

    it('EVT ALARM state=... 行 → deviceState を更新する', async () => {
      const dev = createMockPort()
      dev.emit('DEVICE alarm VER=0.1.0\n')
      installSerialMock({ getPorts: vi.fn(async () => [dev.port]) })
      await load()
      alarm.connect()
      await vi.advanceTimersByTimeAsync(5000)

      dev.emit('EVT ALARM state=alarming cause=silence\n')
      await vi.advanceTimersByTimeAsync(0)
      expect(alarm.deviceState.value).toEqual({ state: 'alarming', cause: 'silence' })
    })

    it('state= の無い行では deviceState を更新しない', async () => {
      const dev = createMockPort()
      dev.emit('DEVICE alarm VER=0.1.0\n')
      installSerialMock({ getPorts: vi.fn(async () => [dev.port]) })
      await load()
      alarm.connect()
      await vi.advanceTimersByTimeAsync(5000)
      expect(alarm.deviceState.value).toBeNull()

      dev.emit('EVT ALARM\n')
      await vi.advanceTimersByTimeAsync(0)
      expect(alarm.deviceState.value).toBeNull()
    })

    it('値の無いチャンクは読み飛ばす', async () => {
      const dev = createMockPort()
      dev.push({ value: undefined, done: false })
      dev.emit('DEVICE alarm VER=0.1.0\n')
      installSerialMock({ getPorts: vi.fn(async () => [dev.port]) })
      await load()
      alarm.connect()
      await vi.advanceTimersByTimeAsync(5000)

      expect(alarm.isConnected.value).toBe(true)
    })

    it('VID が 0x303A でないポートは触らない', async () => {
      const other = createMockPort({ vid: 0x1A86 })
      installSerialMock({ getPorts: vi.fn(async () => [other.port]) })
      await load()
      alarm.connect()
      await vi.advanceTimersByTimeAsync(5000)

      expect(other.port.open).not.toHaveBeenCalled()
      expect(alarm.isConnected.value).toBe(false)
    })

    it('InvalidStateError (他 composable が使用中) は除外せず次の候補へ', async () => {
      const busy = createMockPort({ openError: new DOMException('busy', 'InvalidStateError') })
      const dev = createMockPort()
      dev.emit('DEVICE alarm VER=0.1.0\n')
      installSerialMock({ getPorts: vi.fn(async () => [busy.port, dev.port]) })
      await load()
      alarm.connect()
      await vi.advanceTimersByTimeAsync(5000)

      expect(busy.port.open).toHaveBeenCalledTimes(1)
      expect(alarm.isConnected.value).toBe(true)
    })

    it('readable が無いポートは閉じて次へ', async () => {
      const broken = createMockPort({ readable: false })
      installSerialMock({ getPorts: vi.fn(async () => [broken.port]) })
      await load()
      alarm.connect()
      await vi.advanceTimersByTimeAsync(5000)

      expect(broken.port.close).toHaveBeenCalled()
      expect(alarm.isConnected.value).toBe(false)
    })

    it('writable が無いポートは閉じて次へ', async () => {
      const broken = createMockPort({ writable: false })
      installSerialMock({ getPorts: vi.fn(async () => [broken.port]) })
      await load()
      alarm.connect()
      await vi.advanceTimersByTimeAsync(5000)

      expect(broken.port.close).toHaveBeenCalled()
      expect(alarm.isConnected.value).toBe(false)
    })

    it('close が失敗しても落ちない', async () => {
      const broken = createMockPort({ readable: false, closeError: true })
      installSerialMock({ getPorts: vi.fn(async () => [broken.port]) })
      await load()
      alarm.connect()
      await vi.advanceTimersByTimeAsync(5000)

      expect(alarm.isConnected.value).toBe(false)
    })
  })

  // ---------- STATUS プローブ ----------

  describe('DEVICE プローブ', () => {
    it('1 秒ごとに最大 8 回送り、8 秒無応答なら閉じるが除外はしない', async () => {
      const silent = createMockPort()
      installSerialMock({ getPorts: vi.fn(async () => [silent.port]) })
      await load()
      alarm.connect(0)

      await vi.advanceTimersByTimeAsync(0)
      expect(silent.writes).toEqual(['DEVICE\n', 'STATUS\n'])

      // 1 秒ごとに 8 回目まで送って打ち止め
      await vi.advanceTimersByTimeAsync(7000)
      expect(silent.writes).toHaveLength(16)

      // 7999ms 時点ではまだ諦めない
      await vi.advanceTimersByTimeAsync(999)
      expect(silent.port.close).not.toHaveBeenCalled()

      // 8 秒経過 → 諦めて close。DEVICE/STATUS の送信は 8 回 (16 本) で止まったまま
      await vi.advanceTimersByTimeAsync(1)
      expect(silent.writes).toHaveLength(16)
      expect(silent.port.close).toHaveBeenCalledTimes(1)
      expect(alarm.isConnected.value).toBe(false)

      // 除外していない → 再スキャンで開き直す
      await vi.advanceTimersByTimeAsync(10000)
      expect(silent.port.open).toHaveBeenCalledTimes(2)
    })

    it('7999ms までは未確定 — 遅れて来た DEVICE 応答でも採用する', async () => {
      const late = createMockPort()
      installSerialMock({ getPorts: vi.fn(async () => [late.port]) })
      await load()
      alarm.connect(0)

      await vi.advanceTimersByTimeAsync(7999)
      expect(alarm.isConnected.value).toBe(false)
      expect(late.port.close).not.toHaveBeenCalled()

      late.emit('DEVICE alarm VER=0.1.0\n')
      await vi.advanceTimersByTimeAsync(0)
      expect(alarm.isConnected.value).toBe(true)
    })

    it('DEVICE の write に失敗したら閉じるが除外はしない', async () => {
      const dev = createMockPort({ writeError: true })
      installSerialMock({ getPorts: vi.fn(async () => [dev.port]) })
      await load()
      alarm.connect()
      await vi.advanceTimersByTimeAsync(5000)

      expect(dev.port.close).toHaveBeenCalledTimes(1)
      expect(alarm.isConnected.value).toBe(false)

      await vi.advanceTimersByTimeAsync(10000)
      expect(dev.port.open).toHaveBeenCalledTimes(2)
    })
  })

  // ---------- 別機種の見送り ----------

  describe('別機種の見送り', () => {
    it.each([
      ['STATUS LAN=up VER=1.2.3\n', 'CoreS3 の STATUS'],
      ['PONG\n', 'PONG'],
      ['{"type":"ready","version":"1.0"}\n', 'JSON 行'],
    ])('%s → DEVICE 行が来ないので 8 秒のプローブ窓が切れて手放し、10 秒後の再スキャンでは開き直さない', async (line) => {
      const other = createMockPort()
      other.emit(line)
      installSerialMock({ getPorts: vi.fn(async () => [other.port]) })
      await load()
      alarm.connect()
      // INITIAL_SCAN_DELAY (5 秒) + プローブ窓 (8 秒)
      await vi.advanceTimersByTimeAsync(13000)

      expect(other.port.close).toHaveBeenCalledTimes(1)
      expect(alarm.isConnected.value).toBe(false)

      await vi.advanceTimersByTimeAsync(10000)
      expect(other.port.open).toHaveBeenCalledTimes(1)
    })

    it('見送りは永久除外ではない — 60 秒経てば開き直す (CoreS3 の利用側を後で足せる)', async () => {
      const other = createMockPort()
      other.emit('STATUS LAN=up VER=1.2.3\n')
      installSerialMock({ getPorts: vi.fn(async () => [other.port]) })
      await load()
      alarm.connect(0)
      await vi.advanceTimersByTimeAsync(0)
      expect(other.port.open).toHaveBeenCalledTimes(1)

      // プローブ窓 (8 秒) が切れて見送ってから 60 秒の cooldown
      await vi.advanceTimersByTimeAsync(8000 + 60000)
      expect(other.port.open).toHaveBeenCalledTimes(2)
    })
  })

  // ---------- 公開 API の形 ----------

  describe('公開 API', () => {
    it('返すキーは #182 の時点 + buttonPressCount (本体のボタン) + cardRead (読んだカード、どちらも #387) + deviceInfo / ota (画面からの更新、#425) + heartbeatLine (Vein Base へ送る heartbeat) + phoneRead / sendHceValue (かざした携帯、#1250) だけ', async () => {
      installSerialMock({ getPorts: vi.fn(async () => []) })
      await load()
      expect(Object.keys(alarm).sort()).toEqual([
        'buttonPressCount',
        'cardRead',
        'connect',
        'deviceInfo',
        'deviceState',
        'disconnect',
        'heartbeatLine',
        'isConnected',
        'isSupported',
        'notifyIntentionalReload',
        'ota',
        'phoneRead',
        'request',
        'requestPort',
        'sendHceValue',
      ])
    })

    it('navigator.serial は直接触らない (列挙は arbiter 経由)', async () => {
      const dev = createMockPort()
      dev.emit('DEVICE alarm VER=0.1.0\n')
      const getPorts = vi.fn(async () => [dev.port])
      const requestPort = vi.fn(async () => dev.port)
      installSerialMock({ getPorts, requestPort })
      await load()

      await alarm.requestPort()
      await vi.advanceTimersByTimeAsync(0)
      expect(alarm.isConnected.value).toBe(true)
      // 許可 1 回 + 探索 1 回。プローブは arbiter が撃つ
      expect(requestPort).toHaveBeenCalledTimes(1)
      expect(getPorts).toHaveBeenCalledTimes(2)
    })
  })

  // ---------- 本体のボタン ----------

  /**
   * 本体のボタンは専用の行を持たない。着信で鳴っていた (alarming/call) → 黙った (muted/call) の
   * 遷移を押下として数える (Refs ippoan/alc-app#387)。読む側 (IT点呼 の受け画面) は watch する
   */
  describe('本体のボタンの押下 (buttonPressCount)', () => {
    async function connectDevice(dev = createMockPort()) {
      dev.emit('DEVICE alarm VER=0.1.0\n')
      installSerialMock({ getPorts: vi.fn(async () => [dev.port]) })
      await load()
      alarm.connect(0)
      await vi.advanceTimersByTimeAsync(0)
      expect(alarm.isConnected.value).toBe(true)
      return dev
    }

    async function feed(dev: MockPortHandle, ...lines: string[]) {
      for (const line of lines) {
        dev.emit(`${line}\n`)
        await vi.advanceTimersByTimeAsync(0)
      }
    }

    it('alarming/call → muted/call の遷移で 1 回だけ増える。押し直して鳴動に戻し、もう一度押せばまた増える', async () => {
      const dev = await connectDevice()
      expect(alarm.buttonPressCount.value).toBe(0)

      await feed(dev, 'EVT ALARM state=alarming cause=call')
      expect(alarm.buttonPressCount.value).toBe(0)
      await feed(dev, 'EVT ALARM state=muted cause=call')
      expect(alarm.buttonPressCount.value).toBe(1)
      expect(alarmLogs()).toContain('button pressed while calling')

      // muted でもう一度押すと鳴動に戻る (firmware のトグル)。これは押下に数えない
      await feed(dev, 'EVT ALARM state=alarming cause=call')
      expect(alarm.buttonPressCount.value).toBe(1)
      await feed(dev, 'EVT ALARM state=muted cause=call')
      expect(alarm.buttonPressCount.value).toBe(2)
    })

    it('★ 警告デバイスを兼ねる Vein Base の `EVT CALL_BUTTON` でも 1 回ずつ増える (ほかの行では増えない)', async () => {
      vi.resetModules()
      let veinHandler: ((name: string, args: string[]) => void) | null = null
      vi.doMock('~/composables/useVeinSerial', () => ({
        useVeinSerial: () => ({ onEvent: (cb: typeof veinHandler) => { veinHandler = cb; return () => {} } }),
      }))
      try {
        installSerialMock({ getPorts: vi.fn(async () => []) })
        mod = await import('~/composables/useAlarmDevice')
        setRooms()
        alarm = mod.useAlarmDevice()
        // 見張りを始めるまでは張らない
        expect(veinHandler).toBeNull()
        alarm.connect(0)
        const handler = veinHandler!
        // 2 回目の connect で受け口を重ねない (アプリ全体で 1 本)
        alarm.connect(0)
        expect(veinHandler).toBe(handler)
        handler('NFC_LICENSE', ['issue=20230609', 'expiry=20280513'])
        expect(alarm.buttonPressCount.value).toBe(0)
        handler('CALL_BUTTON', [])
        expect(alarm.buttonPressCount.value).toBe(1)
        expect(alarmLogs()).toContain('vein button pressed while calling')
        handler('CALL_BUTTON', [])
        expect(alarm.buttonPressCount.value).toBe(2)
      } finally {
        vi.doUnmock('~/composables/useVeinSerial')
      }
    })

    it('5 秒ごとの再送 (同じ state) では増えない', async () => {
      const dev = await connectDevice()
      await feed(dev,
        'EVT ALARM state=alarming cause=call',
        'EVT ALARM state=alarming cause=call',
        'EVT ALARM state=muted cause=call',
        'EVT ALARM state=muted cause=call',
        'EVT ALARM state=muted cause=call',
      )
      expect(alarm.buttonPressCount.value).toBe(1)
    })

    it('STATUS alarm の応答で状態が同じなら増えない', async () => {
      const dev = await connectDevice()
      await feed(dev,
        'EVT ALARM state=alarming cause=call',
        'STATUS alarm state=alarming cause=call hb_age_ms=1200 VER=0.1.0',
      )
      expect(alarm.buttonPressCount.value).toBe(0)
      await feed(dev,
        'EVT ALARM state=muted cause=call',
        'STATUS alarm state=muted cause=call hb_age_ms=1200 VER=0.1.0',
      )
      expect(alarm.buttonPressCount.value).toBe(1)
    })

    it('前の cause が call でなければ増えない (沈黙や NG で鳴っていたのを黙らせた)', async () => {
      const dev = await connectDevice()
      await feed(dev,
        'EVT ALARM state=alarming cause=silence',
        'EVT ALARM state=muted cause=call',
      )
      expect(alarm.deviceState.value).toEqual({ state: 'muted', cause: 'call' })
      expect(alarm.buttonPressCount.value).toBe(0)
    })

    it('新しい cause が call でなければ増えない', async () => {
      const dev = await connectDevice()
      await feed(dev,
        'EVT ALARM state=alarming cause=call',
        'EVT ALARM state=muted cause=silence',
      )
      expect(alarm.deviceState.value).toEqual({ state: 'muted', cause: 'silence' })
      expect(alarm.buttonPressCount.value).toBe(0)
    })

    it('alarming → idle・muted → idle・muted → alarming では増えない', async () => {
      const dev = await connectDevice()
      await feed(dev,
        'EVT ALARM state=alarming cause=call',
        'EVT ALARM state=idle cause=none',
      )
      expect(alarm.buttonPressCount.value).toBe(0)

      await feed(dev,
        'EVT ALARM state=alarming cause=call',
        'EVT ALARM state=muted cause=call',
      )
      expect(alarm.buttonPressCount.value).toBe(1)
      await feed(dev, 'EVT ALARM state=idle cause=none')
      expect(alarm.buttonPressCount.value).toBe(1)

      await feed(dev,
        'EVT ALARM state=alarming cause=call',
        'EVT ALARM state=muted cause=call',
        'EVT ALARM state=alarming cause=call',
      )
      expect(alarm.buttonPressCount.value).toBe(2)
    })

    it('接続直後 (前の状態なし) の muted では増えない', async () => {
      const dev = await connectDevice()
      expect(alarm.deviceState.value).toBeNull()
      await feed(dev, 'STATUS alarm state=muted cause=call hb_age_ms=1200 VER=0.1.0')
      expect(alarm.deviceState.value).toEqual({ state: 'muted', cause: 'call' })
      expect(alarm.buttonPressCount.value).toBe(0)
    })

    it('切断 → 再接続で前の状態を持ち越さない (切断前の alarming と再接続後の muted を繋げない)', async () => {
      const dev = await connectDevice()
      await feed(dev, 'EVT ALARM state=alarming cause=call')

      // 抜線 → 10 秒後の再スキャンで挿し直した機体を掴む
      const next = createMockPort()
      next.emit('DEVICE alarm VER=0.1.0\n')
      installSerialMock({ getPorts: vi.fn(async () => [next.port]) })
      dev.push({ value: undefined, done: true })
      await vi.advanceTimersByTimeAsync(0)
      expect(alarm.isConnected.value).toBe(false)
      expect(alarm.deviceState.value).toBeNull()
      await vi.advanceTimersByTimeAsync(10000)
      expect(alarm.isConnected.value).toBe(true)

      await feed(next, 'EVT ALARM state=muted cause=call')
      expect(alarm.deviceState.value).toEqual({ state: 'muted', cause: 'call' })
      expect(alarm.buttonPressCount.value).toBe(0)
    })

    it('★ 行の途中に連結された EVT ALARM / STATUS alarm も拾う (状態の更新と押下の両方)', async () => {
      const dev = await connectDevice()
      // 直前のログ行が途中で切れて、状態行が後ろに繋がって届く
      await feed(dev, 'I (1234) hb: age_ms=12EVT ALARM state=alarming cause=call')
      expect(alarm.deviceState.value).toEqual({ state: 'alarming', cause: 'call' })
      await feed(dev, 'I (5678) btn: preSTATUS alarm state=muted cause=call hb_age_ms=40 VER=0.1.0')
      expect(alarm.deviceState.value).toEqual({ state: 'muted', cause: 'call' })
      expect(alarm.buttonPressCount.value).toBe(1)
    })

    it('連結された行は、見つけた位置から後ろだけを読む (手前のトークンは状態にしない)', async () => {
      const dev = await connectDevice()
      await feed(dev, 'dbg state=muted cause=call tailEVT ALARM state=alarming')
      expect(alarm.deviceState.value).toEqual({ state: 'alarming', cause: 'none' })
      // 手前にだけ state= が在り、状態行の側に無ければ更新しない
      await feed(dev, 'dbg state=idle cause=none tailEVT ALARM')
      expect(alarm.deviceState.value).toEqual({ state: 'alarming', cause: 'none' })
      expect(alarm.buttonPressCount.value).toBe(0)
    })

    it('状態行を含まない行は読まない', async () => {
      const dev = await connectDevice()
      await feed(dev, 'I (1) boot: state=alarming cause=call')
      expect(alarm.deviceState.value).toBeNull()
    })
  })

  // ---------- カードの読み取り ----------

  /**
   * NFC を持つ機体は、社員証の IC カードで `EVT NFC_LOGIN`、運転免許証で `EVT NFC_LICENSE` を出す
   * (機体は打刻しない)。ここは行を検査して「読んだカード」の合図 (連番 + 照会に送る id) を出すだけ
   * (Refs ippoan/alc-app#387)。読む側 (IT点呼 の受け画面) は watch する
   */
  describe('かざした携帯 (phoneRead / sendHceValue、Refs ippoan/alc-app#1250)', () => {
    async function connectWith(caps: string) {
      const dev = createMockPort()
      dev.emit(`DEVICE alarm VER=0.1.0 ${caps}FLAVOR=alarm\n`)
      installSerialMock({ getPorts: vi.fn(async () => [dev.port]) })
      await load()
      alarm.connect(0)
      await vi.advanceTimersByTimeAsync(0)
      return dev
    }

    it('★ CAPS に HCE がある機体にだけ値を書く。ファームの書き込み中と未接続では書かない', async () => {
      const dev = await connectWith('CAPS=HCE ')
      expect(alarm.sendHceValue('0011223344556677', 65)).toBe(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes).toContain('HCE VALUE 0011223344556677 65\n')
      alarm.ota.begin()
      expect(alarm.sendHceValue('0011223344556677', 65)).toBe(false)
      alarm.ota.end()

      await connectWith('')
      expect(alarm.sendHceValue('0011223344556677', 65)).toBe(false)
      await load()
      expect(alarm.sendHceValue('0011223344556677', 65)).toBe(false)
    })

    it('★ EVT PHONE は携帯の答えとして渡す。カードの合図にはせず、中身をログに出さない', async () => {
      const dev = await connectWith('CAPS=HCE ')
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      const answer = 'ab'.repeat(25)
      dev.emit(`EVT PHONE ${answer}\n`)
      await vi.advanceTimersByTimeAsync(0)
      expect(alarm.phoneRead.value).toEqual({ args: [answer] })
      expect(alarm.cardRead.value).toBeNull()
      expect(JSON.stringify(log.mock.calls)).not.toContain(answer)
    })
  })

  describe('カードの読み取り (cardRead)', () => {
    const IDM = '0123456789abcdef'
    const UID = '04A1B2C3'
    const ISSUE = '20200401'
    const EXPIRY = '20250501'

    async function connectDevice(dev = createMockPort()) {
      dev.emit('DEVICE alarm VER=0.1.0\n')
      installSerialMock({ getPorts: vi.fn(async () => [dev.port]) })
      await load()
      alarm.connect(0)
      await vi.advanceTimersByTimeAsync(0)
      expect(alarm.isConnected.value).toBe(true)
      return dev
    }

    async function feed(dev: MockPortHandle, ...lines: string[]) {
      for (const line of lines) {
        dev.emit(`${line}\n`)
        await vi.advanceTimersByTimeAsync(0)
      }
    }

    it('まだ 1 枚も読んでいなければ null', async () => {
      await connectDevice()
      expect(alarm.cardRead.value).toBeNull()
    })

    it('EVT NFC_LOGIN で合図を出す (lookupId は card_id そのまま・連番は読むたびに増える)', async () => {
      const dev = await connectDevice()
      await feed(dev, `EVT NFC_LOGIN card_id=${IDM} card_kind=felica_idm`)
      expect(alarm.cardRead.value).toEqual({ seq: 1, lookupId: IDM })

      await feed(dev, `EVT NFC_LOGIN card_id=${UID} card_kind=nfca_uid`)
      expect(alarm.cardRead.value).toEqual({ seq: 2, lookupId: UID })
    })

    it('card_id は 16 進の 8〜20 桁を受ける (両端)', async () => {
      const dev = await connectDevice()
      await feed(dev, 'EVT NFC_LOGIN card_id=0a1b2c3d card_kind=nfca_uid')
      expect(alarm.cardRead.value).toEqual({ seq: 1, lookupId: '0a1b2c3d' })
      await feed(dev, 'EVT NFC_LOGIN card_id=0a1b2c3d4e5f60718293 card_kind=nfca_uid')
      expect(alarm.cardRead.value).toEqual({ seq: 2, lookupId: '0a1b2c3d4e5f60718293' })
    })

    it.each([
      ['card_kind が知らない語', `EVT NFC_LOGIN card_id=${IDM} card_kind=mifare_x`],
      ['card_kind が無い (途中で切れた行)', `EVT NFC_LOGIN card_id=${IDM}`],
      ['card_kind が途中で切れた', `EVT NFC_LOGIN card_id=${IDM} card_kind=felica`],
      ['card_id が無い', 'EVT NFC_LOGIN card_kind=felica_idm'],
      ['card_id が 16 進でない', 'EVT NFC_LOGIN card_id=0123456789abcdeg card_kind=felica_idm'],
      ['card_id が 7 桁', 'EVT NFC_LOGIN card_id=0123456 card_kind=nfca_uid'],
      ['card_id が 21 桁', 'EVT NFC_LOGIN card_id=0123456789abcdef01234 card_kind=nfca_uid'],
      ['次の行が card_kind の後ろに連結された', `EVT NFC_LOGIN card_id=${IDM} card_kind=felica_idmEVT ALARM state=idle cause=none`],
      ['引数が 1 つも無い', 'EVT NFC_LOGIN'],
      ['別の名前の行', `EVT NFC_LOGINX card_id=${IDM} card_kind=felica_idm`],
      ['EVT でない行', `NFC_LOGIN card_id=${IDM} card_kind=felica_idm`],
    ])('%s → 合図を出さない', async (_label, line) => {
      const dev = await connectDevice()
      await feed(dev, line)
      expect(alarm.cardRead.value).toBeNull()
    })

    it('EVT NFC_LICENSE で issue + expiry の 16 桁を出す (順不同)', async () => {
      const dev = await connectDevice()
      await feed(dev, `EVT NFC_LICENSE issue=${ISSUE} expiry=${EXPIRY}`)
      expect(alarm.cardRead.value).toEqual({ seq: 1, lookupId: ISSUE + EXPIRY })
      expect(alarm.cardRead.value!.lookupId).toHaveLength(16)

      await feed(dev, `EVT NFC_LICENSE expiry=${EXPIRY} issue=${ISSUE}`)
      expect(alarm.cardRead.value).toEqual({ seq: 2, lookupId: ISSUE + EXPIRY })
    })

    it.each([
      ['expiry が途中で切れた', `EVT NFC_LICENSE issue=${ISSUE} expiry=2025`],
      ['expiry が無い', `EVT NFC_LICENSE issue=${ISSUE}`],
      ['issue が無い', `EVT NFC_LICENSE expiry=${EXPIRY}`],
      ['issue が 9 桁', `EVT NFC_LICENSE issue=${ISSUE}0 expiry=${EXPIRY}`],
      ['次の行が expiry の後ろに連結された', `EVT NFC_LICENSE issue=${ISSUE} expiry=${EXPIRY}EVT ALARM state=idle cause=none`],
    ])('免許証: %s → 合図を出さない', async (_label, line) => {
      const dev = await connectDevice()
      await feed(dev, line)
      expect(alarm.cardRead.value).toBeNull()
    })

    it('★ 行の途中に連結されていても拾う (IC カード・免許証)', async () => {
      const dev = await connectDevice()
      await feed(dev, `I (1234) nfc: polEVT NFC_LOGIN card_id=${IDM} card_kind=felica_idm`)
      expect(alarm.cardRead.value).toEqual({ seq: 1, lookupId: IDM })
      await feed(dev, `I (5678) hb: age_ms=12EVT NFC_LICENSE issue=${ISSUE} expiry=${EXPIRY}`)
      expect(alarm.cardRead.value).toEqual({ seq: 2, lookupId: ISSUE + EXPIRY })
    })

    it('連結された行は、見つけた位置から後ろだけを読む (手前の card_id は採らない)', async () => {
      const dev = await connectDevice()
      await feed(dev, `dbg card_id=ffffffffffffffff card_kind=nfca_uid tailEVT NFC_LOGIN card_id=${IDM} card_kind=felica_idm`)
      expect(alarm.cardRead.value).toEqual({ seq: 1, lookupId: IDM })
    })

    it('状態行の後ろにカードの行が連結されたら、状態もカードも読む', async () => {
      const dev = await connectDevice()
      await feed(dev, `EVT ALARM state=idle cause=noEVT NFC_LOGIN card_id=${IDM} card_kind=felica_idm`)
      expect(alarm.deviceState.value).toEqual({ state: 'idle', cause: 'noEVT' })
      expect(alarm.cardRead.value).toEqual({ seq: 1, lookupId: IDM })
    })

    it('★ プローブ中に溜まっていた行 (繋ぐ前のタッチ) では合図を出さない。状態行は今までどおり畳む', async () => {
      const dev = createMockPort()
      // 名乗りより前に届いていた行 = arbiter がプローブ中の行として onOpen に渡す
      dev.emit(`EVT NFC_LOGIN card_id=${IDM} card_kind=felica_idm\n`)
      dev.emit(`EVT NFC_LICENSE issue=${ISSUE} expiry=${EXPIRY}\n`)
      dev.emit('EVT ALARM state=muted cause=silence\n')
      await connectDevice(dev)
      expect(alarm.deviceState.value).toEqual({ state: 'muted', cause: 'silence' })
      expect(alarm.cardRead.value).toBeNull()

      // 繋いだ後のタッチは合図になる
      await feed(dev, `EVT NFC_LOGIN card_id=${IDM} card_kind=felica_idm`)
      expect(alarm.cardRead.value).toEqual({ seq: 1, lookupId: IDM })
    })

    it('同じ行が 2 回来たら 2 回出る (重複を抑えるのは機体の役目)', async () => {
      const dev = await connectDevice()
      const line = `EVT NFC_LOGIN card_id=${IDM} card_kind=felica_idm`
      await feed(dev, line)
      const first = alarm.cardRead.value
      await feed(dev, line)
      expect(alarm.cardRead.value).toEqual({ seq: 2, lookupId: IDM })
      expect(alarm.cardRead.value).not.toBe(first)
    })

    it('カードの行では状態も押下も動かない。状態行では合図が動かない (回帰)', async () => {
      const dev = await connectDevice()
      await feed(dev, 'EVT ALARM state=alarming cause=call')
      await feed(dev, `EVT NFC_LOGIN card_id=${IDM} card_kind=felica_idm`)
      expect(alarm.deviceState.value).toEqual({ state: 'alarming', cause: 'call' })
      expect(alarm.buttonPressCount.value).toBe(0)

      await feed(dev, 'EVT ALARM state=muted cause=call')
      expect(alarm.buttonPressCount.value).toBe(1)
      expect(alarm.cardRead.value).toEqual({ seq: 1, lookupId: IDM })
    })

    it('heartbeat の送り方は変わらない (カードを読んでも機体へは何も送らない)', async () => {
      const dev = await connectDevice()
      const before = [...dev.writes]
      await feed(dev, `EVT NFC_LOGIN card_id=${IDM} card_kind=felica_idm`)
      expect(dev.writes).toEqual(before)
    })

    it('★ カードの id を console に出さない (採った行・捨てた行・プローブ中の行のどれでも)', async () => {
      const spies = (['warn', 'error', 'info', 'debug'] as const)
        .map(level => vi.spyOn(console, level).mockImplementation(() => {}))
      const dev = createMockPort()
      dev.emit(`EVT NFC_LOGIN card_id=${IDM} card_kind=felica_idm\n`)
      await connectDevice(dev)
      await feed(dev,
        `EVT NFC_LOGIN card_id=${IDM} card_kind=felica_idm`,
        `EVT NFC_LOGIN card_id=${UID} card_kind=mifare_x`,
        `EVT NFC_LICENSE issue=${ISSUE} expiry=${EXPIRY}`,
        `EVT NFC_LICENSE issue=${ISSUE} expiry=2025`,
      )
      expect(alarm.cardRead.value).toEqual({ seq: 2, lookupId: ISSUE + EXPIRY })
      expect(alarmLogs().filter(l => l === 'card read')).toHaveLength(2)

      const printed = [logSpy, ...spies].flatMap(spy => spy.mock.calls).map(args => JSON.stringify(args))
      for (const secret of [IDM, UID, ISSUE, EXPIRY]) {
        expect(printed.filter(text => text.includes(secret))).toEqual([])
      }
      spies.forEach(spy => spy.mockRestore())
    })
  })

  // ---------- 再スキャン ----------

  describe('再スキャン', () => {
    it('候補ゼロなら 10 秒ごとに探し直す', async () => {
      const getPorts = vi.fn(async () => [])
      installSerialMock({ getPorts })
      await load()
      alarm.connect()

      await vi.advanceTimersByTimeAsync(5000)
      expect(getPorts).toHaveBeenCalledTimes(1)

      await vi.advanceTimersByTimeAsync(10000)
      expect(getPorts).toHaveBeenCalledTimes(2)

      await vi.advanceTimersByTimeAsync(10000)
      expect(getPorts).toHaveBeenCalledTimes(3)
    })

    it('接続済みなら再度 connect しても探索しない', async () => {
      const dev = createMockPort()
      dev.emit('DEVICE alarm VER=0.1.0\n')
      const getPorts = vi.fn(async () => [dev.port])
      installSerialMock({ getPorts })
      await load()
      alarm.connect()
      await vi.advanceTimersByTimeAsync(5000)
      expect(alarm.isConnected.value).toBe(true)

      alarm.connect()
      await vi.advanceTimersByTimeAsync(5000)
      expect(getPorts).toHaveBeenCalledTimes(1)
    })

    it('探索中に再入しない', async () => {
      // 無応答ポート 3 本 = 1 回の探索に 24 秒かかる
      const a = createMockPort()
      const b = createMockPort()
      const c = createMockPort()
      const getPorts = vi.fn(async () => [a.port, b.port, c.port])
      installSerialMock({ getPorts })
      await load()
      alarm.connect()

      await vi.advanceTimersByTimeAsync(5000)
      expect(getPorts).toHaveBeenCalledTimes(1)

      // 探索中に connect() → 5 秒後に走るが、まだ探索が終わっていないので何もしない
      alarm.connect()
      await vi.advanceTimersByTimeAsync(5000)
      expect(getPorts).toHaveBeenCalledTimes(1)
    })

    it('connect を続けて呼んでも探索は 1 本だけ', async () => {
      const getPorts = vi.fn(async () => [])
      installSerialMock({ getPorts })
      await load()
      alarm.connect()
      alarm.connect()

      await vi.advanceTimersByTimeAsync(5000)
      expect(getPorts).toHaveBeenCalledTimes(1)
    })
  })

  // ---------- heartbeat ----------

  describe('heartbeat', () => {
    async function connectDevice() {
      const dev = createMockPort()
      dev.emit('DEVICE alarm VER=0.1.0\n')
      installSerialMock({ getPorts: vi.fn(async () => [dev.port]) })
      await load()
      alarm.connect()
      await vi.advanceTimersByTimeAsync(5000)
      return dev
    }

    it('接続直後と 3 秒ごとに HB OK を送る (購読中・着信なし)', async () => {
      const dev = await connectDevice()
      expect(dev.writes).toEqual(['DEVICE\n', 'STATUS\n', 'STATUS\n', 'HB OK\n'])

      await vi.advanceTimersByTimeAsync(3000)
      expect(dev.writes).toEqual(['DEVICE\n', 'STATUS\n', 'STATUS\n', 'HB OK\n', 'HB OK\n'])

      await vi.advanceTimersByTimeAsync(3000)
      expect(dev.writes).toHaveLength(6)
    })

    it('room 購読が切れても 15 秒までは HB OK、超えたら HB NG signaling、復旧で即 HB OK (#198)', async () => {
      const dev = await connectDevice()
      const before = dev.writes.length
      setRooms({ watching: false })

      // WS の 3 秒再接続の窓では鳴らさない — 14 秒までの heartbeat は全部 OK
      await vi.advanceTimersByTimeAsync(14000)
      expect(dev.writes.slice(before)).toEqual(['HB OK\n', 'HB OK\n', 'HB OK\n', 'HB OK\n'])

      // 15 秒を超えた最初の heartbeat から NG
      await vi.advanceTimersByTimeAsync(2000)
      expect(dev.writes.at(-1)).toBe('HB NG signaling\n')

      // 張り直せたら次の heartbeat で即 OK に戻る
      setRooms({ watching: true })
      await vi.advanceTimersByTimeAsync(3000)
      expect(dev.writes.at(-1)).toBe('HB OK\n')
    })

    it('購読が切れた瞬間から数える (heartbeat の周期に丸めない)', async () => {
      const dev = await connectDevice()
      // 直前の heartbeat (5000ms) の 1 秒後に切れる → 15 秒後 = 21000ms。heartbeat は 20000 / 23000
      await vi.advanceTimersByTimeAsync(1000)
      setRooms({ watching: false })

      await vi.advanceTimersByTimeAsync(14000) // 20000ms: 切れてから 14 秒
      expect(dev.writes.at(-1)).toBe('HB OK\n')
      await vi.advanceTimersByTimeAsync(3000) // 23000ms: 切れてから 17 秒
      expect(dev.writes.at(-1)).toBe('HB NG signaling\n')
    })

    it('購読が開く前に接続しても、connect() から 15 秒までは HB OK', async () => {
      const dev = createMockPort()
      dev.emit('DEVICE alarm VER=0.1.0\n')
      installSerialMock({ getPorts: vi.fn(async () => [dev.port]) })
      await load()
      setRooms({ watching: false })
      alarm.connect() // 0ms: ここから数え始める
      await vi.advanceTimersByTimeAsync(5000) // claim + 1 本目
      expect(dev.writes.at(-1)).toBe('HB OK\n')

      await vi.advanceTimersByTimeAsync(9000) // 14000ms
      expect(dev.writes.at(-1)).toBe('HB OK\n')
      await vi.advanceTimersByTimeAsync(3000) // 17000ms
      expect(dev.writes.at(-1)).toBe('HB NG signaling\n')
    })

    it('heartbeat の中身は変化したときだけログに出す', async () => {
      const dev = await connectDevice()
      await vi.advanceTimersByTimeAsync(6000)
      expect(dev.writes.filter(w => w === 'HB OK\n')).toHaveLength(3)
      expect(alarmLogs().filter(l => l.startsWith('heartbeat'))).toEqual(['heartbeat (start) -> HB OK'])

      setRooms({ rooms: ['room-a'] })
      await vi.advanceTimersByTimeAsync(3000)
      expect(alarmLogs().filter(l => l.startsWith('heartbeat'))).toEqual([
        'heartbeat (start) -> HB OK',
        'heartbeat HB OK -> HB OK call=1',
      ])
    })

    it('room が立っていて管理者が未参加なら call=1 を付ける', async () => {
      const dev = await connectDevice()
      setRooms({ rooms: ['room-a'] })

      await vi.advanceTimersByTimeAsync(3000)
      expect(dev.writes.at(-1)).toBe('HB OK call=1\n')
    })

    it('管理者がどれかの room に入ったら call は付けない', async () => {
      const dev = await connectDevice()
      setRooms({ rooms: ['room-a'], joined: 'room-a' })

      await vi.advanceTimersByTimeAsync(3000)
      expect(dev.writes.at(-1)).toBe('HB OK\n')
    })

    it('room が空になったら call は付けない', async () => {
      const dev = await connectDevice()
      setRooms({ rooms: ['room-a'] })
      await vi.advanceTimersByTimeAsync(3000)
      expect(dev.writes.at(-1)).toBe('HB OK call=1\n')

      setRooms({ rooms: [] })
      await vi.advanceTimersByTimeAsync(3000)
      expect(dev.writes.at(-1)).toBe('HB OK\n')
    })

    // --- 着信として数える部屋は useActiveRooms の callingRooms (Refs ippoan/alc-app#387) ---

    it('★ IT点呼 の部屋の着信でも call=1 を付ける', async () => {
      const dev = await connectDevice()
      setRooms({ rooms: ['it-s1'] })

      await vi.advanceTimersByTimeAsync(3000)
      expect(dev.writes.at(-1)).toBe('HB OK call=1\n')
    })

    it.each([['遠隔点呼', 'room-a'], ['IT点呼', 'it-s1']])('★ 判定を保存した %s の部屋が、通話を抜けて一覧に残っていても call は付けない', async (_label, roomId) => {
      const dev = await connectDevice()
      setRooms({ rooms: [roomId] })
      const rooms = useActiveRooms()
      rooms.setJoined(roomId)
      rooms.markHandled(roomId)
      rooms.setJoined(null)

      await vi.advanceTimersByTimeAsync(3000)
      expect(dev.writes.at(-1)).toBe('HB OK\n')

      // 別の部屋が待っていれば鳴らす
      useState<string[]>('active-rooms').value = [roomId, 'room-b']
      await vi.advanceTimersByTimeAsync(3000)
      expect(dev.writes.at(-1)).toBe('HB OK call=1\n')
    })

    it.each([['遠隔点呼', 'room-a'], ['IT点呼', 'it-s1']])('★ 判定を保存せずに通話を抜けた %s の部屋 (自分で閉じた・通信が切れて落ちた) は、また call=1 になる', async (_label, roomId) => {
      const dev = await connectDevice()
      setRooms({ rooms: [roomId] })
      const rooms = useActiveRooms()
      rooms.setJoined(roomId)
      await vi.advanceTimersByTimeAsync(3000)
      expect(dev.writes.at(-1)).toBe('HB OK\n')

      rooms.setJoined(null)
      await vi.advanceTimersByTimeAsync(3000)
      expect(dev.writes.at(-1)).toBe('HB OK call=1\n')
    })

    it('購読が切れていても着信中なら call=1 は付く (猶予中も、NG になっても)', async () => {
      const dev = await connectDevice()
      setRooms({ watching: false, rooms: ['room-a'] })

      await vi.advanceTimersByTimeAsync(3000)
      expect(dev.writes.at(-1)).toBe('HB OK call=1\n')

      await vi.advanceTimersByTimeAsync(15000)
      expect(dev.writes.at(-1)).toBe('HB NG signaling call=1\n')
    })

    it('write に失敗したら console.warn して後始末し、再スキャンへ', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const dev = await connectDevice()
      dev.setWriteError(true)

      await vi.advanceTimersByTimeAsync(3000)
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('[ALARM-DEV] heartbeat write failed'))
      warn.mockRestore()
      expect(alarm.isConnected.value).toBe(false)
      expect(alarm.deviceState.value).toBeNull()
      expect(dev.port.close).toHaveBeenCalledTimes(1)

      await vi.advanceTimersByTimeAsync(10000)
      expect(dev.port.open).toHaveBeenCalledTimes(2)
    })

    it('受信ループが終わったら (抜線) 後始末して再スキャンへ', async () => {
      const dev = await connectDevice()
      dev.push({ value: undefined, done: true })
      await vi.advanceTimersByTimeAsync(0)

      expect(alarm.isConnected.value).toBe(false)

      await vi.advanceTimersByTimeAsync(10000)
      expect(dev.port.open).toHaveBeenCalledTimes(2)
    })

    it('disconnect でタイマーが止まり、以後送らない', async () => {
      const dev = await connectDevice()
      await alarm.disconnect()

      expect(alarm.isConnected.value).toBe(false)
      const sent = dev.writes.length
      await vi.advanceTimersByTimeAsync(30000)
      expect(dev.writes).toHaveLength(sent)
      expect(dev.port.open).toHaveBeenCalledTimes(1)
    })

    it('未接続のまま disconnect しても落ちない', async () => {
      installSerialMock({ getPorts: vi.fn(async () => []) })
      await load()
      await alarm.disconnect()
      expect(alarm.isConnected.value).toBe(false)
    })
  })

  // ---------- 意図した reload (alc-app-s3#192) ----------

  describe('notifyIntentionalReload', () => {
    async function connectDevice() {
      const dev = createMockPort()
      dev.emit('DEVICE alarm VER=0.1.0\n')
      installSerialMock({ getPorts: vi.fn(async () => [dev.port]) })
      await load()
      alarm.connect(0)
      await vi.advanceTimersByTimeAsync(0)
      return dev
    }

    it('接続中なら今の heartbeat に grace=45 を足した 1 行を送る', async () => {
      const dev = await connectDevice()
      expect(dev.writes).toEqual(['DEVICE\n', 'STATUS\n', 'STATUS\n', 'HB OK\n'])

      alarm.notifyIntentionalReload()
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe('HB OK grace=45\n')
      expect(alarmLogs()).toContain('sent grace=45')

      // 周期の heartbeat はそのまま続く (grace は 1 回きり)
      await vi.advanceTimersByTimeAsync(3000)
      expect(dev.writes.at(-1)).toBe('HB OK\n')
    })

    it('着信中なら call=1 も残す (順不同で firmware が読む)', async () => {
      const dev = await connectDevice()
      setRooms({ rooms: ['room-a'] })

      alarm.notifyIntentionalReload()
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe('HB OK call=1 grace=45\n')
    })

    it('未接続なら何も送らない (落ちない)', async () => {
      installSerialMock({ getPorts: vi.fn(async () => []) })
      await load()
      alarm.connect(0)
      await vi.advanceTimersByTimeAsync(0)

      alarm.notifyIntentionalReload()
      await vi.advanceTimersByTimeAsync(0)
      expect(alarmLogs()).not.toContain('sent grace=45')
    })

    it('書き込みに失敗してもポートは返さない (reload の直前なので後始末は要らない)', async () => {
      const dev = await connectDevice()
      dev.setWriteError(true)

      alarm.notifyIntentionalReload()
      await vi.advanceTimersByTimeAsync(0)
      expect(alarm.isConnected.value).toBe(true)
      expect(dev.port.close).not.toHaveBeenCalled()
    })
  })

  describe('reload 後の即再接続', () => {
    it('握っていた印 (sessionStorage) があれば connect() は 5 秒待たずに探索し、印を消す', async () => {
      const dev = createMockPort()
      dev.emit('DEVICE alarm VER=0.1.0\n')
      installSerialMock({ getPorts: vi.fn(async () => [dev.port]) })
      await load()
      alarm.connect(0)
      await vi.advanceTimersByTimeAsync(0)
      expect(alarm.isConnected.value).toBe(true)
      expect(sessionStorage.getItem('alarm_dev_connected')).toBe('1')

      // reload: module の状態は消えるが sessionStorage は残る
      const reloaded = createMockPort()
      reloaded.emit('DEVICE alarm VER=0.1.0\n')
      installSerialMock({ getPorts: vi.fn(async () => [reloaded.port]) })
      vi.resetModules()
      mod = await import('~/composables/useAlarmDevice')
      alarm = mod.useAlarmDevice()

      alarm.connect()
      expect(sessionStorage.getItem('alarm_dev_connected')).toBeNull()
      await vi.advanceTimersByTimeAsync(0)
      expect(reloaded.port.open).toHaveBeenCalledTimes(1)
      expect(alarmLogs()).toContain('connect(delay=0, resumed after reload)')
    })

    it('disconnect() の明示切断で印を消す → 次の connect() は 5 秒待つ', async () => {
      const dev = createMockPort()
      dev.emit('DEVICE alarm VER=0.1.0\n')
      installSerialMock({ getPorts: vi.fn(async () => [dev.port]) })
      await load()
      alarm.connect(0)
      await vi.advanceTimersByTimeAsync(0)
      await alarm.disconnect()
      expect(sessionStorage.getItem('alarm_dev_connected')).toBeNull()

      alarm.connect()
      await vi.advanceTimersByTimeAsync(4999)
      expect(dev.port.open).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(dev.port.open).toHaveBeenCalledTimes(2)
    })

    it('抜線 (onClose) では印を消さない — 挿し直しの前に reload しても即スキャンする', async () => {
      const dev = createMockPort()
      dev.emit('DEVICE alarm VER=0.1.0\n')
      installSerialMock({ getPorts: vi.fn(async () => [dev.port]) })
      await load()
      alarm.connect(0)
      await vi.advanceTimersByTimeAsync(0)

      dev.push({ value: undefined, done: true })
      await vi.advanceTimersByTimeAsync(0)
      expect(alarm.isConnected.value).toBe(false)
      expect(sessionStorage.getItem('alarm_dev_connected')).toBe('1')
    })
  })

  // ---------- requestPort ----------

  describe('requestPort', () => {
    it('許可されたら待たずに探索を始める (ボタン直後の 5 秒待ちは未接続に見える)', async () => {
      const dev = createMockPort()
      dev.emit('DEVICE alarm VER=0.1.0\n')
      const getPorts = vi.fn(async () => [dev.port])
      installSerialMock({ requestPort: vi.fn(async () => dev.port), getPorts })
      await load()

      await alarm.requestPort()
      await vi.advanceTimersByTimeAsync(0)
      expect(alarm.isConnected.value).toBe(true)
    })

    it('キャンセルされたら探索しない', async () => {
      const getPorts = vi.fn(async () => [])
      installSerialMock({
        requestPort: vi.fn(async () => { throw new DOMException('cancelled', 'NotFoundError') }),
        getPorts,
      })
      await load()

      await alarm.requestPort()
      await vi.advanceTimersByTimeAsync(20000)
      expect(getPorts).not.toHaveBeenCalled()
    })
  })

  // ---------- request (#214 警告デバイス認証) ----------

  describe('request', () => {
    async function connectDevice() {
      const dev = createMockPort()
      dev.emit('DEVICE alarm VER=0.1.0\n')
      installSerialMock({ getPorts: vi.fn(async () => [dev.port]) })
      await load()
      alarm.connect()
      await vi.advanceTimersByTimeAsync(5000)
      return dev
    }

    it('行を書いて matchPrefix の応答で resolve する (arbiter.request を CLAIMANT_NAME で呼ぶ)', async () => {
      const dev = await connectDevice()

      const p = alarm.request('AUTH SIGN abc123', 'AUTH SIG ', 10_000)
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe('AUTH SIGN abc123\n')

      dev.emit('AUTH SIG pk-1 sig-1\n')
      await vi.advanceTimersByTimeAsync(0)
      await expect(p).resolves.toBe('AUTH SIG pk-1 sig-1')
    })

    it('未接続なら reject する (ポートを預かっていない、arbiter の reject がそのまま伝播する)', async () => {
      installSerialMock({ getPorts: vi.fn(async () => []) })
      await load()

      await expect(alarm.request('AUTH SIGN abc123', 'AUTH SIG ', 10_000)).rejects.toThrow()
    })

    it('タイムアウトで reject する', async () => {
      const dev = await connectDevice()
      void dev // 応答を送らない

      const p = alarm.request('AUTH SIGN abc123', 'AUTH SIG ', 10_000)
      // 先に catch ハンドラを付けてから進める (unhandledRejection を避ける)
      const assertion = expect(p).rejects.toThrow()
      await vi.advanceTimersByTimeAsync(10_000)
      await assertion
    })
  })

  // ---------- 機体の名乗り (Refs ippoan/alc-app#425) ----------

  describe('deviceInfo (機体の名乗り)', () => {
    async function connectWith(line: string) {
      const dev = createMockPort()
      dev.emit(line)
      installSerialMock({ getPorts: vi.fn(async () => [dev.port]) })
      await load()
      alarm.connect(0)
      await vi.advanceTimersByTimeAsync(0)
      return dev
    }

    it('未接続は null', async () => {
      installSerialMock({ getPorts: vi.fn(async () => []) })
      await load()
      expect(alarm.deviceInfo.value).toBeNull()
    })

    it('プローブ中の名乗りから VER / FLAVOR を拾う (BOARD は無い機種なので null)', async () => {
      await connectWith('DEVICE alarm VER=0.1.0+abc FLAVOR=alarm\n')
      expect(alarm.isConnected.value).toBe(true)
      expect(alarm.deviceInfo.value).toEqual({ ver: '0.1.0+abc', board: null, flavor: 'alarm' })
    })

    it('FLAVOR を名乗らない古い版は flavor が null', async () => {
      await connectWith('DEVICE alarm VER=0.1.0\n')
      expect(alarm.deviceInfo.value).toEqual({ ver: '0.1.0', board: null, flavor: null })
    })

    it('★ 名乗りが行の途中に連結されていても、見つけた位置から後ろを読む', async () => {
      await connectWith('I (123) boot: VER=9.9.9 xDEVICE alarm VER=0.2.0 FLAVOR=alarm\n')
      expect(alarm.deviceInfo.value).toEqual({ ver: '0.2.0', board: null, flavor: 'alarm' })
    })

    it('切断で null に戻り、掴み直すと新しい名乗りになる', async () => {
      const dev = await connectWith('DEVICE alarm VER=0.1.0 FLAVOR=alarm\n')
      const next = createMockPort()
      next.emit('DEVICE alarm VER=0.2.0 FLAVOR=alarm\n')
      installSerialMock({ getPorts: vi.fn(async () => [next.port]) })
      dev.push({ value: undefined, done: true })
      await vi.advanceTimersByTimeAsync(0)
      expect(alarm.deviceInfo.value).toBeNull()

      await vi.advanceTimersByTimeAsync(10000)
      expect(alarm.deviceInfo.value).toEqual({ ver: '0.2.0', board: null, flavor: 'alarm' })
    })
  })

  // ---------- ファームの書き込み中の錠 (Refs ippoan/alc-app#425) ----------

  /**
   * 機体は `OTA SERIAL` の後、受けたバイトを全部イメージとして読む。錠 (`ota.begin()` 〜 `ota.end()`)
   * の間、ここから機体へ届くのは `ota.request` と `ota.rest` だけ (CoreS3 の錠と同じ形)。
   */
  describe('ota (書き込み中の錠)', () => {
    async function connectDevice() {
      const dev = createMockPort()
      dev.emit('DEVICE alarm VER=0.1.0 FLAVOR=alarm\n')
      installSerialMock({ getPorts: vi.fn(async () => [dev.port]) })
      await load()
      alarm.connect(0)
      await vi.advanceTimersByTimeAsync(0)
      return dev
    }

    afterEach(() => {
      // 錠はモジュールの変数。次のテストは load() で読み直すが、後始末の disconnect の前に解いておく
      alarm.ota.end()
    })

    it('ota.onEvent は機体の EVT 行だけを名前と引数に割って渡し、返り値で抜ける (再起動の合図を待つ口)', async () => {
      const dev = await connectDevice()
      const got: Array<[string, string[]]> = []
      const off = alarm.ota.onEvent((name, args) => { got.push([name, args]) })

      for (const line of ['OTA CONFIRMED RX=8192', 'EVT OTA_SERIAL_PENDING slot=1 timeout_ms=600000', 'EVT ALARM state=idle cause=none']) {
        dev.emit(`${line}\n`)
        await vi.advanceTimersByTimeAsync(0)
      }
      expect(got).toEqual([
        ['OTA_SERIAL_PENDING', ['slot=1', 'timeout_ms=600000']],
        ['ALARM', ['state=idle', 'cause=none']],
      ])

      off()
      dev.emit('EVT OTA_SERIAL_PENDING slot=1 timeout_ms=600000\n')
      await vi.advanceTimersByTimeAsync(0)
      expect(got).toHaveLength(2)
    })

    it('錠の間、heartbeat が止まる (3 秒を過ぎても何も出ない)', async () => {
      const dev = await connectDevice()
      const before = dev.writes.length

      alarm.ota.begin()
      await vi.advanceTimersByTimeAsync(9000)
      expect(dev.writes).toHaveLength(before)
    })

    it('錠の間、通常の request (席の署名) は送らずに CoreS3 と同じ文言で reject する', async () => {
      const dev = await connectDevice()
      const before = dev.writes.length

      alarm.ota.begin()
      await expect(alarm.request('AUTH SIGN abc123', 'AUTH SIG ', 10_000))
        .rejects.toThrow('request(cores3): ファームの書き込み中です')
      expect(dev.writes).toHaveLength(before)

      // 応答待ちの枠を使っていない: ota.request はそのまま通る
      const p = alarm.ota.request('OTA SERIAL 10 alarm', 'OTA READY', 1000, 'OTA ERR')
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe('OTA SERIAL 10 alarm\n')
      dev.emit('OTA READY 4096\n')
      await vi.advanceTimersByTimeAsync(0)
      await expect(p).resolves.toBe('OTA READY 4096')
    })

    it('錠の間、意図した reload の grace を警告デバイスへ送らない', async () => {
      const dev = await connectDevice()
      const before = dev.writes.length

      alarm.ota.begin()
      alarm.notifyIntentionalReload()
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes).toHaveLength(before)
      expect(alarmLogs()).not.toContain('sent grace=45')
    })

    it('錠の間に掴み直しても STATUS も heartbeat も送らない (名乗り・接続・状態行は今までどおり)', async () => {
      const dev = await connectDevice()
      alarm.ota.begin()

      const next = createMockPort()
      next.emit('DEVICE alarm VER=0.2.0 FLAVOR=alarm\nEVT ALARM state=idle cause=none\n')
      installSerialMock({ getPorts: vi.fn(async () => [next.port]) })
      dev.push({ value: undefined, done: true })
      await vi.advanceTimersByTimeAsync(10000)

      expect(alarm.isConnected.value).toBe(true)
      expect(alarm.deviceInfo.value?.ver).toBe('0.2.0')
      expect(alarm.deviceState.value).toEqual({ state: 'idle', cause: 'none' })
      await vi.advanceTimersByTimeAsync(9000)
      // 掴み直したポートへ届いたのは arbiter のプローブ (DEVICE + 後方互換の STATUS) の 1 組だけ。
      // 錠が無ければ onOpen がもう 1 本の STATUS と HB OK を送る
      expect(next.writes).toEqual(['DEVICE\n', 'STATUS\n'])

      // 錠を解くと heartbeat が始まる
      alarm.ota.end()
      await vi.advanceTimersByTimeAsync(0)
      expect(next.writes.at(-1)).toBe('HB OK\n')
    })

    it('ota.request は錠が無くても通り、失敗側の合図 (errPrefix) の行で reject する', async () => {
      const dev = await connectDevice()

      const p = alarm.ota.request('OTA CONFIRM', 'OTA CONFIRMED', 1000, 'ERR UNSUPPORTED')
      const assertion = expect(p).rejects.toThrow('ERR UNSUPPORTED (alarm)')
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe('OTA CONFIRM\n')
      dev.emit('ERR UNSUPPORTED (alarm)\n')
      await vi.advanceTimersByTimeAsync(0)
      await assertion
    })

    it('ota.request はバイト列を改行を足さずに書き、応答を待つ', async () => {
      const dev = await connectDevice()
      alarm.ota.begin()

      const p = alarm.ota.request(new TextEncoder().encode('abc'), 'OTA ACK', 1000, 'OTA ERR')
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe('abc')
      dev.emit('OTA ACK 3\n')
      await vi.advanceTimersByTimeAsync(0)
      await expect(p).resolves.toBe('OTA ACK 3')
    })

    it('ota.rest(): 錠の間でも HB OK grace=120 を 1 行だけ書く (HB OFF は送らない)', async () => {
      const dev = await connectDevice()
      alarm.ota.begin()
      const before = dev.writes.length

      await alarm.ota.rest()
      expect(dev.writes.slice(before)).toEqual(['HB OK grace=120\n'])
      expect(mod.OTA_GRACE_SEC).toBe(120)
      expect(dev.writes).not.toContain('HB OFF\n')
    })

    it('ota.rest(): 未接続なら何もしない / 書けなくても例外を出さない', async () => {
      installSerialMock({ getPorts: vi.fn(async () => []) })
      await load()
      await expect(alarm.ota.rest()).resolves.toBeUndefined()

      const dev = await connectDevice()
      alarm.ota.begin()
      dev.setWriteError(true)
      await expect(alarm.ota.rest()).resolves.toBeUndefined()
      dev.setWriteError(false)
    })

    it('★ ota.rest(): 錠の外からは呼べない (錠が立っていないとき・解いた後は何も書かない)', async () => {
      const dev = await connectDevice()
      const before = dev.writes.length

      await alarm.ota.rest()
      expect(dev.writes).toHaveLength(before)

      alarm.ota.begin()
      alarm.ota.end()
      await vi.advanceTimersByTimeAsync(0)
      const afterEnd = dev.writes.length
      await alarm.ota.rest()
      expect(dev.writes).toHaveLength(afterEnd)
      expect(dev.writes.join('')).not.toContain('grace=120')
    })

    it('ota.end(): 繋がっていれば grace の無い HB OK を即 1 本送り、周期が再開し、request も戻る', async () => {
      const dev = await connectDevice()
      alarm.ota.begin()
      await alarm.ota.rest()
      const before = dev.writes.length

      alarm.ota.end()
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.slice(before)).toEqual(['HB OK\n'])
      await vi.advanceTimersByTimeAsync(3000)
      expect(dev.writes.slice(before)).toEqual(['HB OK\n', 'HB OK\n'])

      const p = alarm.request('AUTH SIGN abc123', 'AUTH SIG ', 10_000)
      await vi.advanceTimersByTimeAsync(0)
      dev.emit('AUTH SIG pk-1 sig-1\n')
      await vi.advanceTimersByTimeAsync(0)
      await expect(p).resolves.toBe('AUTH SIG pk-1 sig-1')
    })

    it('ota.end(): 未接続なら何も送らず、次の接続で heartbeat が始まる', async () => {
      const dev = await connectDevice()
      alarm.ota.begin()
      const next = createMockPort()
      next.emit('DEVICE alarm VER=0.2.0 FLAVOR=alarm\n')
      installSerialMock({ getPorts: vi.fn(async () => [next.port]) })
      dev.push({ value: undefined, done: true })
      await vi.advanceTimersByTimeAsync(0)
      expect(alarm.isConnected.value).toBe(false)
      const before = dev.writes.length

      expect(() => alarm.ota.end()).not.toThrow()
      expect(dev.writes).toHaveLength(before)
      await vi.advanceTimersByTimeAsync(10000)
      expect(alarm.isConnected.value).toBe(true)
      expect(next.writes.at(-1)).toBe('HB OK\n')
    })

    it('ota.end(): 錠が掛かっていないときに呼んでも二重のタイマーが出来ない (3 秒で HB OK が 1 本だけ)', async () => {
      const dev = await connectDevice()
      alarm.ota.end()
      alarm.ota.end()
      const before = dev.writes.length

      await vi.advanceTimersByTimeAsync(3000)
      expect(dev.writes.slice(before)).toEqual(['HB OK\n'])
    })
  })
})
