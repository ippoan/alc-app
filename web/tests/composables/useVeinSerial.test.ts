import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const timing = vi.hoisted(() => ({ devTiming: vi.fn() }))
vi.mock('~/utils/dev-timing', () => timing)

// --- Mock SerialPort (useAtomS3Serial.test.ts と同型) ---

interface MockPortHandle {
  port: any
  writes: string[]
  /** デバイスからの受信行を流す (未読なら queue に積まれる) */
  emit: (text: string) => void
}

function createMockPort(options?: { vid?: number }): MockPortHandle {
  const queue: Array<{ value?: Uint8Array; done: boolean }> = []
  let pending: ((chunk: { value?: Uint8Array; done: boolean }) => void) | null = null
  let cancelled = false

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
      writes.push(new TextDecoder().decode(data))
    }),
    releaseLock: vi.fn(),
  }

  const port = {
    open: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    readable: { getReader: vi.fn(() => { cancelled = false; return reader }) },
    writable: { getWriter: vi.fn(() => writer) },
    getInfo: vi.fn(() => ({ usbVendorId: options?.vid ?? 0x303A, usbProductId: 0x1001 })),
  }

  return {
    port,
    writes,
    emit: (text: string) => push({ value: new TextEncoder().encode(text), done: false }),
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
 * Vein Station (指静脈読み取り端末、`timecard` の vein build) の利用側。ポートの探索・
 * open・`DEVICE` プローブ・機種判定は useSerialArbiter が行う (#182, #353)。ここで見るのは
 * `VEIN CAPTURE` / `VEIN SAY <x>` の応答の読み方 (Refs ippoan/vein-match#20)。
 */
describe('useVeinSerial', () => {
  let mod: typeof import('~/composables/useVeinSerial')
  let vein: ReturnType<typeof mod.useVeinSerial>

  async function load() {
    vi.resetModules()
    mod = await import('~/composables/useVeinSerial')
    vein = mod.useVeinSerial()
  }

  /** connect() は arbiter の setTimeout(0) 越しに走るのでタイマーを進めながら待つ */
  async function connect(delay = 0): Promise<boolean> {
    const p = vein.connect(delay)
    await vi.advanceTimersByTimeAsync(delay)
    return await p
  }

  /** DEVICE timecard を先着させて claim させる (実機と同じ形) */
  async function connectDevice(dev: MockPortHandle, omronReply: string | null = 'OMRON BP=0\n') {
    installSerialMock({ getPorts: vi.fn(async () => [dev.port]) })
    await load()
    dev.emit('DEVICE timecard VER=0.1.0\n')
    expect(await connect()).toBe(true)
    // つながると機体の血圧計の設定を聞く (`OMRON STATUS`)。応答を返して枠を空ける
    if (omronReply !== null) {
      await vi.advanceTimersByTimeAsync(0)
      dev.emit(omronReply)
      await vi.advanceTimersByTimeAsync(0)
    }
  }

  beforeEach(async () => {
    vi.clearAllMocks()
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Date'] })
    delete (navigator as any).serial
  })

  afterEach(async () => {
    await vein?.disconnect()
    delete (navigator as any).serial
    vi.useRealTimers()
  })

  // ---------- isSupported ----------

  describe('WebSerial 非対応', () => {
    it('isSupported=false / connect は false を返し探索しない', async () => {
      await load()
      expect(vein.isSupported).toBe(false)
      await expect(vein.connect(0)).resolves.toBe(false)
    })
  })

  // ---------- 血圧計の設定・ペアリング・再起動 (血圧の画面から、Refs ippoan/alc-app#436) ----------

  describe('setOmronBp / startPairing / restart', () => {
    it('setOmronBp は OMRON BP ON を送り、応答の値で omronBp を合わせる', async () => {
      const dev = createMockPort()
      await connectDevice(dev, 'OMRON BP=0\n')
      const p = vein.setOmronBp(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe('OMRON BP ON\n')
      dev.emit('OK OMRON BP=1\n')
      await p
      expect(vein.omronBp.value).toBe(true)
    })

    it('setOmronBp は応答の値が頼んだ値と違えば Error で、omronBp を変えない', async () => {
      const dev = createMockPort()
      await connectDevice(dev, 'OMRON BP=1\n')
      const p = vein.setOmronBp(false)
      const caught = p.catch(e => e as Error)
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe('OMRON BP OFF\n')
      dev.emit('OK OMRON BP=1\n')
      expect((await caught as Error).message).toBe('血圧計の設定を書けませんでした')
      expect(vein.omronBp.value).toBe(true)
    })

    it('startPairing は PC の時刻を添えて PAIR を送り OK PAIR を待つ', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      const p = vein.startPairing()
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe(`PAIR ${Math.floor(Date.now() / 1000)}\n`)
      dev.emit('OK PAIR\n')
      await expect(p).resolves.toBeUndefined()
    })

    it('★ restart は RTS を上げてから DTR を落とす (ESP32-S3 の chip reset の条件)', async () => {
      const dev = createMockPort()
      const signals: unknown[] = []
      dev.port.setSignals = vi.fn(async (s: unknown) => { signals.push(s) })
      await connectDevice(dev)
      await vein.restart()
      expect(signals).toEqual([{ requestToSend: true }, { dataTerminalReady: false }])
    })

    it('restart は未接続なら Error', async () => {
      await load()
      await expect(vein.restart()).rejects.toThrow('Vein Station がつながっていません')
    })
  })

  // ---------- omronBp (機体の設定で血圧計を使うか、Refs ippoan/alc-app#436) ----------

  describe('omronBp', () => {
    it('つながると OMRON STATUS を聞き、OMRON BP=1 なら true', async () => {
      const dev = createMockPort()
      await connectDevice(dev, 'OMRON BP=1\n')

      expect(dev.writes).toContain('OMRON STATUS\n')
      expect(vein.omronBp.value).toBe(true)
    })

    it('OMRON BP=0 なら false', async () => {
      const dev = createMockPort()
      await connectDevice(dev, 'OMRON BP=0\n')

      expect(vein.omronBp.value).toBe(false)
    })

    it('値が 0/1 でない応答は分からないまま (null)', async () => {
      const dev = createMockPort()
      await connectDevice(dev, 'OMRON BP=x\n')

      expect(vein.omronBp.value).toBeNull()
    })

    it('旧ファームで応答が無ければ null のまま', async () => {
      const dev = createMockPort()
      await connectDevice(dev, 'ERR OMRON: unsupported\n')
      await vi.advanceTimersByTimeAsync(5000)

      expect(vein.omronBp.value).toBeNull()
    })

    it('鍵の署名 (AUTH SIGN) が先に枠を取っていたら、空いてから聞き直す', async () => {
      const dev = createMockPort()
      installSerialMock({ getPorts: vi.fn(async () => [dev.port]) })
      await load()
      // useDeviceToken と同じ: つながった瞬間 (同期) に署名を頼む
      const stop = watch(vein.isConnected, (connected) => {
        if (connected) void vein.request('AUTH SIGN n', 'AUTH SIG', 10000).catch(() => {})
      }, { flush: 'sync' })
      dev.emit('DEVICE timecard VER=0.1.0\n')
      expect(await connect()).toBe(true)
      await vi.advanceTimersByTimeAsync(0)
      // 署名の応答待ちが塞いでいるあいだ、問い合わせは送られない
      expect(dev.writes.at(-1)).toBe('AUTH SIGN n\n')
      expect(dev.writes).not.toContain('OMRON STATUS\n')

      dev.emit('AUTH SIG pk sg\n')
      await vi.advanceTimersByTimeAsync(300)
      expect(dev.writes.at(-1)).toBe('OMRON STATUS\n')
      dev.emit('OMRON BP=1\n')
      await vi.advanceTimersByTimeAsync(0)
      expect(vein.omronBp.value).toBe(true)
      stop()
    })

    it('切断で null に戻り、切断をまたいだ古い応答では書かない', async () => {
      const dev = createMockPort()
      await connectDevice(dev, 'OMRON BP=1\n')
      expect(vein.omronBp.value).toBe(true)

      await vein.disconnect()
      expect(vein.omronBp.value).toBeNull()
    })

    it('切断で応答待ちが落ちても null のまま (エラーを外へ出さない)', async () => {
      const dev = createMockPort()
      await connectDevice(dev, null)
      await vein.disconnect()
      await vi.advanceTimersByTimeAsync(5000)

      expect(vein.omronBp.value).toBeNull()
    })

    it('noteOmronBp: 端末設定で ON/OFF が通ったら値を合わせる', async () => {
      const dev = createMockPort()
      await connectDevice(dev, 'OMRON BP=0\n')

      vein.noteOmronBp(true)
      expect(vein.omronBp.value).toBe(true)
      vein.noteOmronBp(false)
      expect(vein.omronBp.value).toBe(false)
    })
  })

  // ---------- connect ----------

  describe('connect', () => {
    it('DEVICE timecard で claim されたら接続する', async () => {
      const dev = createMockPort()
      dev.emit('DEVICE timecard VER=0.1.0\n')
      installSerialMock({ getPorts: vi.fn(async () => [dev.port]) })
      await load()

      expect(await connect()).toBe(true)
      expect(vein.isConnected.value).toBe(true)
    })

    it('接続済みなら待たずに true', async () => {
      const dev = createMockPort()
      await connectDevice(dev)

      await expect(connect()).resolves.toBe(true)
    })

    it('claim されるまで待ち、3 秒で諦めても登録は残る', async () => {
      const dev = createMockPort()
      installSerialMock({ getPorts: vi.fn(async () => [dev.port]) })
      await load()

      const first = vein.connect(0)
      await vi.advanceTimersByTimeAsync(3000)
      await expect(first).resolves.toBe(false)
      expect(vein.isConnected.value).toBe(false)

      // 諦めたあとでも、遅れて来た DEVICE timecard で採用される
      dev.emit('DEVICE timecard VER=0.1.0\n')
      await vi.advanceTimersByTimeAsync(0)
      expect(vein.isConnected.value).toBe(true)
    })

    it('disconnect は登録ごと降りるので探索しない', async () => {
      const dev = createMockPort()
      await connectDevice(dev)

      await vein.disconnect()
      expect(vein.isConnected.value).toBe(false)

      await vi.advanceTimersByTimeAsync(30000)
      expect(dev.port.open).toHaveBeenCalledTimes(1)
    })

    // 抜線で JWT キャッシュを捨てるための口 (Refs ippoan/alc-app#436)
    it('onClose に登録した cb はポートを失ったときに呼ばれる', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      const cb = vi.fn()
      vein.onClose(cb)
      expect(cb).not.toHaveBeenCalled()

      await vein.disconnect()
      expect(cb).toHaveBeenCalledTimes(1)
    })

    // 機体が自分で打刻を送るかを FLAVOR で決める (Refs ippoan/alc-app#436)
    it('名乗りの FLAVOR を deviceInfo に持ち、ポートを失ったら null に戻す', async () => {
      const dev = createMockPort()
      installSerialMock({ getPorts: vi.fn(async () => [dev.port]) })
      await load()
      expect(vein.deviceInfo.value).toBeNull()
      dev.emit('DEVICE timecard VER=0.1.0 FLAVOR=timecard-vein\n')
      expect(await connect()).toBe(true)
      expect(vein.deviceInfo.value).toEqual({ ver: '0.1.0', board: null, flavor: 'timecard-vein' })

      await vein.disconnect()
      expect(vein.deviceInfo.value).toBeNull()
    })
  })

  // ---------- EVT / JSON の配布 (Refs ippoan/alc-app#436) ----------
  // Port A の NFC ユニットと RS232 の FC-1200 の行を、CoreS3 と同じ形で配る

  describe('onEvent / onJson', () => {
    it('EVT は名前と引数に割って、JSON は読んで配る', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      const events: Array<[string, string[]]> = []
      const jsons: unknown[] = []
      vein.onEvent((name, args) => events.push([name, args]))
      vein.onJson(msg => jsons.push(msg))

      dev.emit('EVT NFC_LICENSE issue=20230401 expiry=20280401\n')
      dev.emit('EVT FC1200 BLOW_WAITING\n')
      dev.emit('{"type":"alcohol","value":0.1,"result":"normal"}\n')
      await vi.advanceTimersByTimeAsync(0)

      expect(events).toEqual([
        ['NFC_LICENSE', ['issue=20230401', 'expiry=20280401']],
        ['FC1200', ['BLOW_WAITING']],
      ])
      expect(jsons).toEqual([{ type: 'alcohol', value: 0.1, result: 'normal' }])
    })

    it('EVT NFC_ALIVE を受けた時刻を nfcAliveAt に残し、切断で消す (Refs ippoan/alc-app-s3#352)', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      expect(vein.nfcAliveAt.value).toBeNull()
      dev.emit('EVT NFC_ALIVE tick=42\nEVT NFC_INIT_NG rc=-1\n')
      await vi.advanceTimersByTimeAsync(0)
      expect(vein.nfcAliveAt.value).toBe(Date.now())
      expect(vein.nfcInitNgAt.value).toBe(Date.now())
      await vein.disconnect()
      expect(vein.nfcAliveAt.value).toBeNull()
      expect(vein.nfcInitNgAt.value).toBeNull()
    })

    // つながったまま行だけが来なくなる故障 (Refs ippoan/alc-app#1324)
    it('isSilent: 定期の行を出すファームで 35 秒なにも来なければ true。別の種類の行でも来れば false', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      // 定期の行を 1 度も受けていない (古いファーム) あいだは判定しない
      await vi.advanceTimersByTimeAsync(600_000)
      expect(vein.isSilent()).toBe(false)

      dev.emit('EVT NFC_ALIVE tick=1\n')
      await vi.advanceTimersByTimeAsync(34_999)
      expect(vein.isSilent()).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(vein.isSilent()).toBe(true)

      // NFC の行が止まっていても、ほかの行が来ていれば無音ではない
      dev.emit('EVT HEAP free_int=1 min_int=1 free_psram=1\n')
      await vi.advanceTimersByTimeAsync(0)
      expect(vein.isSilent()).toBe(false)
    })

    it('isSilent: NFC が見つからない機体 (EVT NFC_INIT_NG だけ) も判定し、ファームの書き込み中は判定しない', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      dev.emit('EVT NFC_INIT_NG rc=-1\n')
      await vi.advanceTimersByTimeAsync(35_000)
      expect(vein.isSilent()).toBe(true)
      vein.ota.begin()
      expect(vein.isSilent()).toBe(false)
      vein.ota.end()
    })

    it('dropSilent: ポートを手放して未接続になり、行がまた来れば掴み直してつながる', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      await vein.dropSilent()
      expect(vein.isConnected.value).toBe(false)

      dev.emit('DEVICE timecard VER=0.1.0\n')
      await vi.advanceTimersByTimeAsync(10_000)
      expect(vein.isConnected.value).toBe(true)
      expect(vein.isSilent()).toBe(false)
    })

    it('時間計測: EVT OMRON / EVT BP / EVT THERMO の行と、血圧・体温の JSON の type だけを devTiming へ渡す', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      timing.devTiming.mockClear()

      dev.emit('EVT OMRON CONNECTING\nEVT BP READ\nEVT THERMO_RX none\nEVT NFC_READY\n')
      dev.emit('{"type":"blood_pressure","systolic":120}\n{"type":"found"}\n{"type":"alcohol","value":0.1}\n{"type":"temperature","value":36.5}\n')
      await vi.advanceTimersByTimeAsync(0)

      expect(timing.devTiming.mock.calls).toEqual([
        ['vein.evt', { line: 'EVT OMRON CONNECTING' }],
        ['vein.evt', { line: 'EVT BP READ' }],
        ['vein.evt', { line: 'EVT THERMO_RX none' }],
        ['vein.json', { type: 'blood_pressure' }],
        ['vein.json', { type: 'found' }],
        ['vein.json', { type: 'temperature' }],
      ])
    })

    it('体温計・血圧計の EVT と状態の JSON を診断ログの置き場に `dev ` で残す (値は落として type だけ・他の行は残さない)', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      const { readDiag } = await import('~/utils/serialDiagLog')
      localStorage.removeItem('alc_serial_diag')

      dev.emit('EVT THERMO_CONN try\nEVT NFC_READY\nEVT THERMO_RX err\n')
      dev.emit('{"type":"connected","device":"thermometer"}\n{"type":"temperature","value":36.5,"unit":"celsius"}\n')
      dev.emit('{"type":"found","device":"blood_pressure"}\nEVT OMRON_ENC ok retry=0\nEVT OMRON_SUB n=1\n')
      dev.emit('{"type":"blood_pressure","systolic":125,"diastolic":77,"pulse":69,"unit":"mmHg"}\nEVT OMRON_END by=peer n=1\n')
      await vi.advanceTimersByTimeAsync(0)

      expect(readDiag().map(l => l.replace(/^\S+ /, ''))).toEqual([
        'dev EVT THERMO_CONN try',
        'dev EVT THERMO_RX err',
        'dev {"type":"connected","device":"thermometer"}',
        'dev {"type":"temperature"}',
        'dev {"type":"found","device":"blood_pressure"}',
        'dev EVT OMRON_ENC ok retry=0',
        'dev EVT OMRON_SUB n=1',
        'dev {"type":"blood_pressure"}',
        'dev EVT OMRON_END by=peer n=1',
      ])
    })

    it('EVT GPS の行は useGpsFix へ渡し、他の EVT と同じく onEvent にも配る (Refs ippoan/alc-app#514)', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      // load() が vi.resetModules() するので、useVeinSerial と同じ世代の useGpsFix を取る
      const { currentLocation } = await import('~/composables/useGpsFix')
      const names: string[] = []
      vein.onEvent(name => names.push(name))

      dev.emit('EVT GPS NOFIX sats=3 utc=2026-10-24T06:30:00Z\nEVT NFC_READY\n')
      await vi.advanceTimersByTimeAsync(0)

      expect(currentLocation()).toBe('NOFIX sats=3 utc=2026-10-24T06:30:00Z')
      expect(names).toEqual(['GPS', 'NFC_READY'])
    })

    it('プローブ中に来ていた EVT も接続時に配る', async () => {
      const dev = createMockPort()
      installSerialMock({ getPorts: vi.fn(async () => [dev.port]) })
      await load()
      const events: string[] = []
      vein.onEvent(name => events.push(name))

      dev.emit('EVT FC1200 WARMING 120 5\nDEVICE timecard VER=0.1.0\n')
      expect(await connect()).toBe(true)

      expect(events).toEqual(['FC1200'])
    })

    it('capture / say の応答は配らない (EVT でも JSON でもない)', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      const seen: unknown[] = []
      vein.onEvent((name, args) => seen.push([name, args]))
      vein.onJson(msg => seen.push(msg))

      const p = vein.capture()
      await vi.advanceTimersByTimeAsync(0)
      dev.emit('VEIN CHARA 0a1b\nOK VEIN SAY PLACE\nERR VEIN TIMEOUT\n')
      await vi.advanceTimersByTimeAsync(0)
      await expect(p).resolves.toBe('0a1b')

      expect(seen).toEqual([])
    })

    it('onEvent の返り値で購読を解除できる / 壊れた JSON は捨てる', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const events: string[] = []
      const jsons: unknown[] = []
      const off = vein.onEvent(name => events.push(name))
      vein.onJson(msg => jsons.push(msg))

      off()
      dev.emit('EVT NFC_READY\n{"type":\n')
      await vi.advanceTimersByTimeAsync(0)

      expect(events).toEqual([])
      expect(jsons).toEqual([])
      expect(warn).toHaveBeenCalledWith('[VEIN] Invalid JSON:', '{"type":')
      warn.mockRestore()
    })
  })

  describe('onFingerPlaced (EVT VEIN FINGER)', () => {
    it('★ EVT VEIN FINGER UNSUPPORTED だけを見張りの無いファームと覚え、つなぎ直すと外す (Refs ippoan/alc-app-s3#390)', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      expect(vein.fingerWatchUnsupported()).toBe(false)
      dev.emit('EVT VEIN FINGER\nEVT VEIN FINGER UNSUPPORTED X\nEVT VEIN AGAIN UNSUPPORTED\nEVT FC1200 FINGER UNSUPPORTED\n')
      await vi.advanceTimersByTimeAsync(0)
      expect(vein.fingerWatchUnsupported()).toBe(false)
      dev.emit('EVT VEIN FINGER UNSUPPORTED\n')
      await vi.advanceTimersByTimeAsync(0)
      expect(vein.fingerWatchUnsupported()).toBe(true)
      await vein.disconnect()
      await connectDevice(createMockPort())
      expect(vein.fingerWatchUnsupported()).toBe(false)
    })

    it('EVT VEIN FINGER で cb を呼ぶ。UNSUPPORTED・他の EVT では呼ばない', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      const cb = vi.fn()
      vein.onFingerPlaced(cb)

      dev.emit('EVT VEIN FINGER UNSUPPORTED\nEVT VEIN OTHER\nEVT FC1200 FINGER\nEVT VEIN\n')
      await vi.advanceTimersByTimeAsync(0)
      expect(cb).not.toHaveBeenCalled()
      // 見張りの無いファームと覚える (登録の置き直しを短く待つ。Refs ippoan/alc-app-s3#390)。つなぎ直すと外す
      expect(vein.fingerWatchUnsupported()).toBe(true)

      dev.emit('EVT VEIN FINGER\n')
      await vi.advanceTimersByTimeAsync(0)
      expect(cb).toHaveBeenCalledTimes(1)
    })

    it('返り値で解除すると、以後は呼ばれない', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      const cb = vi.fn()
      const off = vein.onFingerPlaced(cb)

      off()
      dev.emit('EVT VEIN FINGER\n')
      await vi.advanceTimersByTimeAsync(0)
      expect(cb).not.toHaveBeenCalled()
    })
  })

  // ---------- capture ----------

  describe('capture', () => {
    it('VEIN CHARA <hex> で成功、hex 部分を返す', async () => {
      const dev = createMockPort()
      await connectDevice(dev)

      const p = vein.capture()
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe('VEIN CAPTURE\n')

      dev.emit('VEIN CHARA ABCDEF0123\n')
      await vi.advanceTimersByTimeAsync(0)
      await expect(p).resolves.toBe('ABCDEF0123')
    })

    it('ERR VEIN NO_FINGER で reason 付きの Error を投げる', async () => {
      const dev = createMockPort()
      await connectDevice(dev)

      const p = vein.capture()
      // reject より前に handler を付けておく (付ける前に settle すると vitest が
      // "Unhandled Rejection" として拾ってしまうため。useSerialArbiter.test.ts と同じ形)
      const assertion = expect(p).rejects.toThrow('NO_FINGER')
      await vi.advanceTimersByTimeAsync(0)
      dev.emit('ERR VEIN NO_FINGER\n')
      await vi.advanceTimersByTimeAsync(0)
      await assertion
    })

    it('ERR VEIN NO_MODULE で reason 付きの Error を投げる', async () => {
      const dev = createMockPort()
      await connectDevice(dev)

      const p = vein.capture()
      const assertion = expect(p).rejects.toThrow('NO_MODULE')
      await vi.advanceTimersByTimeAsync(0)
      dev.emit('ERR VEIN NO_MODULE\n')
      await vi.advanceTimersByTimeAsync(0)
      await assertion
    })

    it('ERR VEIN READ_FAIL で reason 付きの Error を投げる', async () => {
      const dev = createMockPort()
      await connectDevice(dev)

      const p = vein.capture()
      const assertion = expect(p).rejects.toThrow('READ_FAIL')
      await vi.advanceTimersByTimeAsync(0)
      dev.emit('ERR VEIN READ_FAIL\n')
      await vi.advanceTimersByTimeAsync(0)
      await assertion
    })

    it('ERR VEIN RC=xx で reason 付きの Error を投げる', async () => {
      const dev = createMockPort()
      await connectDevice(dev)

      const p = vein.capture()
      const assertion = expect(p).rejects.toThrow('RC=1a')
      await vi.advanceTimersByTimeAsync(0)
      dev.emit('ERR VEIN RC=1a\n')
      await vi.advanceTimersByTimeAsync(0)
      await assertion
    })

    it('vein 非対応機は ERR VEIN: unsupported → reason は unsupported', async () => {
      const dev = createMockPort()
      await connectDevice(dev)

      const p = vein.capture()
      const assertion = expect(p).rejects.toThrow('unsupported')
      await vi.advanceTimersByTimeAsync(0)
      dev.emit('ERR VEIN: unsupported\n')
      await vi.advanceTimersByTimeAsync(0)
      await assertion
    })

    it('応答が無ければ 20 秒でタイムアウトする', async () => {
      const dev = createMockPort()
      await connectDevice(dev)

      const p = vein.capture()
      const assertion = expect(p).rejects.toThrow(/timeout/)
      await vi.advanceTimersByTimeAsync(20000)
      await assertion
    })
  })

  // ---------- say ----------

  describe('say', () => {
    it('OK VEIN SAY <x> で成功する', async () => {
      const dev = createMockPort()
      await connectDevice(dev)

      const p = vein.say('PLACE')
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe('VEIN SAY PLACE\n')

      dev.emit('OK VEIN SAY PLACE\n')
      await vi.advanceTimersByTimeAsync(0)
      await expect(p).resolves.toBeUndefined()
    })

    it('ERR VEIN NO_SPEAKER は失敗にしない (登録の手順を止めない)', async () => {
      const dev = createMockPort()
      await connectDevice(dev)

      const p = vein.say('AGAIN')
      await vi.advanceTimersByTimeAsync(0)
      dev.emit('ERR VEIN NO_SPEAKER\n')
      await vi.advanceTimersByTimeAsync(0)
      await expect(p).resolves.toBeUndefined()
    })

    it('NO_SPEAKER 以外の失敗はそのまま投げる', async () => {
      const dev = createMockPort()
      await connectDevice(dev)

      const p = vein.say('ENROLLED')
      const assertion = expect(p).rejects.toThrow('unsupported')
      await vi.advanceTimersByTimeAsync(0)
      dev.emit('ERR VEIN: unsupported\n')
      await vi.advanceTimersByTimeAsync(0)
      await assertion
    })
  })

  // ---------- request (鍵の署名の口、Refs ippoan/alc-app#436) ----------

  describe('request', () => {
    it('行を預かったポートへ撃ち、ERR <先頭トークン> で失敗を拾う', async () => {
      const dev = createMockPort()
      await connectDevice(dev)

      const ok = vein.request('AUTH SIGN abc', 'AUTH SIG', 5_000)
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe('AUTH SIGN abc\n')
      dev.emit('AUTH SIG pub sig\n')
      await vi.advanceTimersByTimeAsync(0)
      await expect(ok).resolves.toBe('AUTH SIG pub sig')

      const ng = vein.request('DEVICE', 'DEVICE ', 5_000)
      const assertion = expect(ng).rejects.toThrow('ERR DEVICE busy')
      await vi.advanceTimersByTimeAsync(0)
      dev.emit('ERR DEVICE busy\n')
      await vi.advanceTimersByTimeAsync(0)
      await assertion
    })
  })

  describe('シリアルの空き (hasPendingRequest / msSinceActivity、照合の後の手入れを回すため。Refs ippoan/alc-app#813)', () => {
    it('★ 要求の応答待ちの間は使用中。要求の始まり・終わりと指の合図から時間を数え、他の行では数え直さない', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      expect(vein.hasPendingRequest()).toBe(false)

      const ok = vein.request('AUTH SIGN abc', 'AUTH SIG', 5_000)
      expect(vein.hasPendingRequest()).toBe(true)
      expect(vein.msSinceActivity()).toBe(0)
      await vi.advanceTimersByTimeAsync(3_000)
      dev.emit('AUTH SIG pub sig\n')
      await vi.advanceTimersByTimeAsync(0)
      await ok
      expect(vein.hasPendingRequest()).toBe(false)
      expect(vein.msSinceActivity()).toBe(0)

      await vi.advanceTimersByTimeAsync(4_000)
      dev.emit('EVT NFC_ALIVE\n')
      await vi.advanceTimersByTimeAsync(0)
      expect(vein.msSinceActivity()).toBe(4_000)
      dev.emit('EVT VEIN FINGER\n')
      await vi.advanceTimersByTimeAsync(0)
      expect(vein.msSinceActivity()).toBe(0)

      // 失敗した要求も終わりに数える
      const ng = vein.request('DEVICE', 'DEVICE ', 5_000)
      const assertion = expect(ng).rejects.toThrow('ERR DEVICE busy')
      expect(vein.hasPendingRequest()).toBe(true)
      dev.emit('ERR DEVICE busy\n')
      await vi.advanceTimersByTimeAsync(0)
      await assertion
      expect(vein.hasPendingRequest()).toBe(false)
    })
  })

  // ---------- ota (書き込み中の錠、Refs ippoan/alc-app-s3#279, ippoan/alc-app#436) ----------

  describe('ota', () => {
    it('ota.request は行を預かったポートへ撃ち、errPrefix 付きで応答を待つ', async () => {
      const dev = createMockPort()
      await connectDevice(dev)

      const p = vein.ota.request('OTA CONFIRM', 'OTA CONFIRMED', 5_000, 'OTA ERR')
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe('OTA CONFIRM\n')

      dev.emit('OTA CONFIRMED\n')
      await vi.advanceTimersByTimeAsync(0)
      await expect(p).resolves.toBe('OTA CONFIRMED')
    })

    it('ota.request のバイト列は改行を足さずに書き、OTA ERR で reject する', async () => {
      const dev = createMockPort()
      await connectDevice(dev)

      const p = vein.ota.request(new Uint8Array([0x41, 0x42, 0x43]), 'OTA ACK', 5_000, 'OTA ERR')
      const assertion = expect(p).rejects.toThrow('OTA ERR write')
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe('ABC')

      dev.emit('OTA ERR write\n')
      await vi.advanceTimersByTimeAsync(0)
      await assertion
    })

    it('錠の間は request・capture・say を送らずに断り、ota.request だけが通る。外したらまた通る', async () => {
      const { OTA_LOCKED_MESSAGE } = await import('~/composables/useCoreS3Serial')
      const dev = createMockPort()
      await connectDevice(dev)
      const before = dev.writes.length

      vein.ota.begin()
      await expect(vein.request('AUTH SIGN abc', 'AUTH SIG', 5_000)).rejects.toThrow(OTA_LOCKED_MESSAGE)
      await expect(vein.capture()).rejects.toThrow(OTA_LOCKED_MESSAGE)
      await expect(vein.say('PLACE')).rejects.toThrow(OTA_LOCKED_MESSAGE)
      expect(dev.writes.length).toBe(before)

      const ota = vein.ota.request('DEVICE', 'DEVICE ', 5_000)
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe('DEVICE\n')
      dev.emit('DEVICE timecard VER=0.1.0 FLAVOR=timecard-vein\n')
      await vi.advanceTimersByTimeAsync(0)
      await expect(ota).resolves.toBe('DEVICE timecard VER=0.1.0 FLAVOR=timecard-vein')

      vein.ota.end()
      const p = vein.say('PLACE')
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe('VEIN SAY PLACE\n')
      dev.emit('OK VEIN SAY PLACE\n')
      await vi.advanceTimersByTimeAsync(0)
      await expect(p).resolves.toBeUndefined()
      // 掛かっていないときに外しても害は無い
      vein.ota.end()
    })
  })

  // ---------- 警告デバイスを兼ねる (運行管理者席の Vein Base) ----------

  describe('alarm (警告の heartbeat)', () => {
    /** HB で始まる書き込みだけ */
    function hbWrites(dev: MockPortHandle): string[] {
      return dev.writes.filter(w => w.startsWith('HB '))
    }

    it('書けなくなったポートは手放す (Refs ippoan/alc-app#1324)', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      vein.alarm.start(() => 'HB OK')
      await vi.advanceTimersByTimeAsync(0)
      expect(vein.isConnected.value).toBe(true)

      dev.port.writable.getWriter.mock.results[0]!.value.write.mockRejectedValueOnce(new Error('lost'))
      await vi.advanceTimersByTimeAsync(3000)
      expect(vein.isConnected.value).toBe(false)
      vein.alarm.stop(false)
    })

    it('始めた時点で繋がっていれば即 1 本書き、以後 3 秒ごとに書く (行は渡された関数で作る)', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      let line = 'HB OK'
      vein.alarm.start(() => line)
      expect(hbWrites(dev)).toEqual(['HB OK\n'])

      line = 'HB OK call=1'
      await vi.advanceTimersByTimeAsync(3000)
      expect(hbWrites(dev)).toEqual(['HB OK\n', 'HB OK call=1\n'])
    })

    it('繋がる前に始めたら、握ったときに始まる。ポートを失えば止まり、握り直せば始め直す', async () => {
      const dev = createMockPort()
      installSerialMock({ getPorts: vi.fn(async () => [dev.port]) })
      await load()
      vein.alarm.start(() => 'HB OK')
      await vi.advanceTimersByTimeAsync(6000)
      expect(hbWrites(dev)).toEqual([])

      dev.emit('DEVICE timecard VER=0.1.0\n')
      expect(await connect()).toBe(true)
      expect(hbWrites(dev)).toEqual(['HB OK\n'])

      await vein.disconnect()
      await vi.advanceTimersByTimeAsync(6000)
      expect(hbWrites(dev)).toEqual(['HB OK\n'])

      const again = createMockPort()
      installSerialMock({ getPorts: vi.fn(async () => [again.port]) })
      again.emit('DEVICE timecard VER=0.1.0\n')
      expect(await connect()).toBe(true)
      expect(hbWrites(again)).toEqual(['HB OK\n'])
    })

    it('stop(true) は HB OFF を 1 行書いて見張りを解き、stop(false) は書かずにやめる', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      vein.alarm.start(() => 'HB OK')
      vein.alarm.stop(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(hbWrites(dev)).toEqual(['HB OK\n', 'HB OFF\n'])
      // 送っていないときの stop(true) は何も書かない (見張っていない機体へ HB OFF を撃たない)
      vein.alarm.stop(true)
      await vi.advanceTimersByTimeAsync(3000)
      expect(hbWrites(dev)).toEqual(['HB OK\n', 'HB OFF\n'])

      vein.alarm.start(() => 'HB OK')
      vein.alarm.stop(false)
      await vi.advanceTimersByTimeAsync(3000)
      expect(hbWrites(dev)).toEqual(['HB OK\n', 'HB OFF\n', 'HB OK\n'])
    })

    it('ファームの書き込みの前に HB OK grace=120 で見張りを休ませ、錠の間は送らず、外したら始め直す', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      vein.alarm.start(() => 'HB OK')
      vein.ota.begin()
      await vi.advanceTimersByTimeAsync(6000)
      expect(hbWrites(dev)).toEqual(['HB OK\n', 'HB OK grace=120\n'])
      // 錠の間は HB OFF も書かない (イメージに混ざる)
      vein.alarm.stop(true)
      vein.alarm.start(() => 'HB OK')
      await vi.advanceTimersByTimeAsync(3000)
      expect(hbWrites(dev)).toEqual(['HB OK\n', 'HB OK grace=120\n'])

      vein.ota.end()
      expect(hbWrites(dev)).toEqual(['HB OK\n', 'HB OK grace=120\n', 'HB OK\n'])
    })

    it('heartbeat を送っていない席のファームの書き込みでは grace を書かない', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      vein.ota.begin()
      vein.ota.end()
      await vi.advanceTimersByTimeAsync(3000)
      expect(hbWrites(dev)).toEqual([])
    })

    it('sendGrace は送っているときだけ今の行に grace=45 を足して書く', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      vein.alarm.sendGrace()
      expect(hbWrites(dev)).toEqual([])

      vein.alarm.start(() => 'HB OK call=1')
      vein.alarm.sendGrace()
      expect(hbWrites(dev)).toEqual(['HB OK call=1\n', 'HB OK call=1 grace=45\n'])
    })
  })

  // ---------- 照合をモジュールに任せる口 (M-b、Refs ippoan/alc-app#436) ----------

  /** 応答を 1 行流して処理させる */
  async function reply(dev: MockPortHandle, text: string) {
    await vi.advanceTimersByTimeAsync(0)
    dev.emit(text)
    await vi.advanceTimersByTimeAsync(0)
  }

  describe('enroll', () => {
    it('VEIN RECORD の行を END まで集め、offset 順に 1 つの記録にする。置き直しの案内を onPlace へ', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      const places: Array<[number, number | undefined]> = []
      const p = vein.enroll(10, (n, total) => places.push([n, total]))
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe('VEIN ENROLL 10 6\n')

      // 置き直しの案内。合計を名乗る新しい形と、回目だけの古い形の両方を読む (形の違う EVT は数えない)
      await reply(dev, 'EVT VEIN PLACE 2\nEVT VEIN PLACE\nEVT VEIN FOO 3\nEVT NFC PLACE 9\nEVT VEIN PLACE 3 6\n')
      await reply(dev, 'EVT VEIN PLACE x\nEVT VEIN PLACE 4 y\nEVT VEIN PLACE 4 6 1\n')
      // 後ろの塊が先に来ても・前のログ行に連結されても拾う。ほかの ID の行は混ぜない
      await reply(dev, 'VEIN RECORD 11 0 FFFF\nVEIN RECORD 10 2 dead\nEVT NFC_READY VEIN RECORD 10 0 DEED\nVEIN RECORD 10 END 4\n')
      await expect(p).resolves.toEqual(new Uint8Array([0xDE, 0xED, 0xDE, 0xAD]))
      expect(places).toEqual([[2, undefined], [3, 6]])
    })

    it('★ 登録の撮影中の撮り直し (EVT VEIN AGAIN) のたびに onAgain を呼び、「登録で」と診断ログに残す。終わった後は呼ばない', async () => {
      const { readDiag } = await import('~/utils/serialDiagLog')
      vi.spyOn(console, 'info').mockImplementation(() => {})
      const dev = createMockPort()
      await connectDevice(dev)
      let again = 0
      const p = vein.enroll(10, undefined, 1, undefined, () => { again += 1 })
      await vi.advanceTimersByTimeAsync(0)
      await reply(dev, 'EVT VEIN AGAIN 11\n')
      expect(again).toBe(1)
      expect(readDiag().join('\n')).toContain('[vein] 登録でモジュールが撮り直しを求めた (理由 11)')
      await reply(dev, 'VEIN RECORD 10 0 DEAD\nVEIN RECORD 10 END 2\n')
      await expect(p).resolves.toEqual(new Uint8Array([0xDE, 0xAD]))
      dev.emit('EVT VEIN AGAIN 11\n')
      await vi.advanceTimersByTimeAsync(0)
      expect(again).toBe(1)
    })

    it('★ 本数を受け付けない古いファームには、既定の本数で登録し直す (ほかの失敗はそのまま)', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      const p = vein.enroll(12)
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe('VEIN ENROLL 12 6\n')
      await reply(dev, 'ERR VEIN: ENROLL の ID は 10〜100 の数字だけです\n')
      expect(dev.writes.at(-1)).toBe('VEIN ENROLL 12\n')
      await reply(dev, 'VEIN RECORD 12 0 0A0B\nVEIN RECORD 12 END 2\n')
      await expect(p).resolves.toEqual(new Uint8Array([0x0A, 0x0B]))
      const timeout = vein.enroll(13)
      const caught = timeout.catch(e => e)
      await vi.advanceTimersByTimeAsync(0)
      await reply(dev, 'ERR VEIN TIMEOUT\n')
      expect(((await caught) as Error).message).toBe('TIMEOUT')
      expect(dev.writes.at(-1)).toBe('VEIN ENROLL 13 6\n')
    })

    it('onPlace を渡さなくてもよい。END の後の行は集めない', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      const p = vein.enroll(100)
      await reply(dev, 'EVT VEIN PLACE 2\nVEIN RECORD 100 0 0102\nVEIN RECORD 100 END 2\n')
      await expect(p).resolves.toEqual(new Uint8Array([1, 2]))
      // 終わった後の行は onLine へ流れるだけ
      dev.emit('VEIN RECORD 100 0 0304\n')
      await vi.advanceTimersByTimeAsync(0)
    })

    it('★ 撮影の明るさ (VEIN CAPLOG) を onCap へ渡す。撮れなかった回も。登録の外の CAPLOG は渡さない', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      const caps: Array<number | null> = []
      const onCap = (cap: { gray: number | null }) => caps.push(cap.gray)
      const p = vein.enroll(10, undefined, 1, onCap)
      await reply(dev, 'VEIN CAPLOG 1-CHECK FINGER, gray = 26, 1 | [0]-Ir:18,10 Gray:21 | [1]-Ir:56,40 Gray:78 | XG_Create:0,1126,124\nVEIN RECORD 10 0 0102\nVEIN RECORD 10 END 2\n')
      await expect(p).resolves.toEqual(new Uint8Array([1, 2]))
      const miss = vein.enroll(11, undefined, 1, onCap)
      const caught = miss.catch(e => e)
      await reply(dev, 'VEIN CAPLOG 0-Gray:249 | [0]-Ir:5,10 Gray:27\nERR VEIN NO_FINGER\n')
      expect(((await caught) as Error).message).toBe('NO_FINGER')
      // 終わった後に届いた CAPLOG (照合など) は渡さない。onCap なしの登録も渡さない
      dev.emit('VEIN CAPLOG [0]-Ir:9,9 Gray:99\n')
      await vi.advanceTimersByTimeAsync(0)
      const plain = vein.enroll(12, undefined, 1)
      await reply(dev, 'VEIN CAPLOG [0]-Ir:9,9 Gray:98\nVEIN RECORD 12 0 01\nVEIN RECORD 12 END 1\n')
      await plain
      expect(caps).toEqual([78, 27])
    })

    it('ERR VEIN RETAKE は reason RETAKE の Error', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      const p = vein.enroll(10)
      const assertion = expect(p).rejects.toThrow('RETAKE')
      await reply(dev, 'EVT VEIN PLACE 2\nERR VEIN RETAKE\n')
      await assertion
    })

    it.each([
      ['offset が数字でない', 'VEIN RECORD 10 X DEED\nVEIN RECORD 10 END 2\n'],
      ['hex が無い', 'VEIN RECORD 10 0\nVEIN RECORD 10 END 2\n'],
      ['hex が 16 進でない', 'VEIN RECORD 10 0 ZZZZ\nVEIN RECORD 10 END 2\n'],
      ['hex が奇数桁', 'VEIN RECORD 10 0 ABC\nVEIN RECORD 10 END 2\n'],
      ['offset に隙間がある', 'VEIN RECORD 10 0 DE\nVEIN RECORD 10 2 DE\nVEIN RECORD 10 END 3\n'],
      ['総バイト数を超える', 'VEIN RECORD 10 0 DEEDDEED\nVEIN RECORD 10 END 2\n'],
      ['総バイト数に足りない', 'VEIN RECORD 10 0 DE\nVEIN RECORD 10 END 2\n'],
      ['総バイト数が 0', 'VEIN RECORD 10 END 0\n'],
      ['総バイト数が数字でない', 'VEIN RECORD 10 0 DE\nVEIN RECORD 10 END x\n'],
    ])('%s → RECORD_BROKEN', async (_name, lines) => {
      const dev = createMockPort()
      await connectDevice(dev)
      const p = vein.enroll(10)
      const assertion = expect(p).rejects.toThrow(mod.VEIN_RECORD_BROKEN)
      await reply(dev, lines)
      await assertion
    })
  })

  describe('verify', () => {
    it('VEIN VERIFY <id> を送り、VEIN VERIFIED <id> は true、VEIN NOMATCH は false。撮り直しで onAgain', async () => {
      vi.spyOn(console, 'info').mockImplementation(() => {})
      const dev = createMockPort()
      await connectDevice(dev)
      let again = 0
      const hit = vein.verify(12, () => { again += 1 })
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe('VEIN VERIFY 12\n')
      await reply(dev, 'EVT VEIN AGAIN 11\nVEIN VERIFIED 12\n')
      await expect(hit).resolves.toBe(true)
      expect(again).toBe(1)

      const miss = vein.verify(12)
      await reply(dev, 'VEIN NOMATCH\n')
      await expect(miss).resolves.toBe(false)
    })
  })

  describe('照合のスコア (SCORE / TH / VIA / THS) と [vein] の記録', () => {
    let info: ReturnType<typeof vi.spyOn>
    beforeEach(() => { info = vi.spyOn(console, 'info').mockImplementation(() => {}) })
    afterEach(() => { info.mockRestore() })

    async function identifyWith(dev: MockPortHandle, text: string) {
      const p = vein.identify()
      await reply(dev, text)
      return p
    }

    it('identify: 新しい応答は ID を返し、スコアを lastMatch と [vein] の行に残す (THS つきも)', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      await expect(identifyWith(dev, 'VEIN IDENTIFIED 10 SCORE=72 TH=60 VIA=FV\n')).resolves.toBe(10)
      expect(vein.lastMatch.value).toEqual({ kind: 'IDENTIFIED', id: 10, score: 72, threshold: 60, via: 'FV', thresholds: null, rule: null, fvSlot: null, fpSlot: null, fvScore: null, fpHit: null, studyIndex: null, learnedSlot: null, gray: null, ir: null, frames: null, xg: null, bh: null, bl: null, identMs: null })
      expect(info).toHaveBeenLastCalledWith('[vein] 照合 IDENTIFIED id=10 score=72 th=60 via=FV')
      await expect(identifyWith(dev, 'VEIN IDENTIFIED 11 SCORE=5 TH=60 VIA=FP THS=60,70,80\n')).resolves.toBe(11)
      expect(info).toHaveBeenLastCalledWith('[vein] 照合 IDENTIFIED id=11 score=5 th=60 via=FP ths=60,70,80')
    })

    it('identify: 規則と各層が当てた枠 (RULE / FV / FP / FVSCORE) を読む (2026-11-10 の取り違えの行)', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      await expect(identifyWith(dev, 'VEIN IDENTIFIED 12 SCORE=0 TH=62 VIA=FP THS=60,62,80 FV=10 FP=12 FVSCORE=77\n')).resolves.toBe(12)
      expect(vein.lastMatch.value).toMatchObject({ via: 'FP', rule: null, fvSlot: 10, fpSlot: 12, fvScore: 77 })
      expect(info).toHaveBeenLastCalledWith('[vein] 照合 IDENTIFIED id=12 score=0 th=62 via=FP ths=60,62,80 fv=10 fp=12 fvscore=77')
      await expect(identifyWith(dev, 'VEIN IDENTIFIED 10 SCORE=0 TH=56 VIA=FV THS=64,56,80 RULE=E\n')).resolves.toBe(10)
      expect(vein.lastMatch.value).toMatchObject({ rule: 'E', fvSlot: null, fpSlot: null, fvScore: null })
      expect(info).toHaveBeenLastCalledWith('[vein] 照合 IDENTIFIED id=10 score=0 th=56 via=FV ths=64,56,80 rule=E')
      // 壊れた規則は null
      await expect(identifyWith(dev, 'VEIN IDENTIFIED 11 RULE=ab FV=x FP=3\n')).resolves.toBe(11)
      expect(vein.lastMatch.value).toMatchObject({ rule: null, fvSlot: null, fpSlot: 3 })
      expect(info).toHaveBeenLastCalledWith('[vein] 照合 IDENTIFIED id=11 fv=- fp=3')
      await expect(identifyWith(dev, 'VEIN IDENTIFIED 11 FV=7\n')).resolves.toBe(11)
      expect(info).toHaveBeenLastCalledWith('[vein] 照合 IDENTIFIED id=11 fv=7 fp=-')
    })

    it('identify: 古い応答 (項目なし) も同じ ID。壊れた項目は null で、成否には響かない', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      await expect(identifyWith(dev, 'VEIN IDENTIFIED 12\n')).resolves.toBe(12)
      expect(vein.lastMatch.value).toEqual({ kind: 'IDENTIFIED', id: 12, score: null, threshold: null, via: null, thresholds: null, rule: null, fvSlot: null, fpSlot: null, fvScore: null, fpHit: null, studyIndex: null, learnedSlot: null, gray: null, ir: null, frames: null, xg: null, bh: null, bl: null, identMs: null })
      expect(info).toHaveBeenLastCalledWith('[vein] 照合 IDENTIFIED id=12')
      await expect(identifyWith(dev, 'VEIN IDENTIFIED 13 SCORE=x TH= VIA=ZZ THS=1,a FOO=1 BAR\n')).resolves.toBe(13)
      expect(vein.lastMatch.value).toEqual({ kind: 'IDENTIFIED', id: 13, score: null, threshold: null, via: null, thresholds: null, rule: null, fvSlot: null, fpSlot: null, fvScore: null, fpHit: null, studyIndex: null, learnedSlot: null, gray: null, ir: null, frames: null, xg: null, bh: null, bl: null, identMs: null })
    })

    it('identify: NOMATCH は null で記録。ID が読めない・ERR は失敗の行を残して投げる', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      await expect(identifyWith(dev, 'VEIN NOMATCH\n')).resolves.toBeNull()
      expect(vein.lastMatch.value).toMatchObject({ kind: 'NOMATCH', id: null })
      expect(info).toHaveBeenLastCalledWith('[vein] 照合 NOMATCH')

      const bad = vein.identify()
      const a1 = expect(bad).rejects.toThrow('IDENTIFY の応答が読めません')
      await reply(dev, 'VEIN IDENTIFIED 12abc SCORE=1\n')
      await a1
      expect(info).toHaveBeenLastCalledWith('[vein] 照合 失敗 IDENTIFY の応答が読めません')

      const err = vein.identify()
      const a2 = expect(err).rejects.toThrow(/^NO_MODULE$/)
      await reply(dev, 'ERR VEIN NO_MODULE\n')
      await a2
      expect(info).toHaveBeenLastCalledWith('[vein] 照合 失敗 NO_MODULE')
    })

    it('verify: 戻り値は今まで通り (true / false)。スコアは lastMatch と [vein] の行へ。失敗は行を残して投げる', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      const hit = vein.verify(10)
      await reply(dev, 'VEIN VERIFIED 10 SCORE=80 TH=60 VIA=FP\n')
      await expect(hit).resolves.toBe(true)
      expect(vein.lastMatch.value).toEqual({ kind: 'VERIFIED', id: 10, score: 80, threshold: 60, via: 'FP', thresholds: null, rule: null, fvSlot: null, fpSlot: null, fvScore: null, fpHit: null })
      expect(info).toHaveBeenLastCalledWith('[vein] 照合 VERIFIED id=10 score=80 th=60 via=FP')

      const old = vein.verify(10)
      await reply(dev, 'VEIN VERIFIED 10\n')
      await expect(old).resolves.toBe(true)
      expect(info).toHaveBeenLastCalledWith('[vein] 照合 VERIFIED id=10')

      const miss = vein.verify(10)
      await reply(dev, 'VEIN NOMATCH\n')
      await expect(miss).resolves.toBe(false)
      expect(info).toHaveBeenLastCalledWith('[vein] 照合 NOMATCH')

      const err = vein.verify(10)
      const a = expect(err).rejects.toThrow(/^TIMEOUT$/)
      await reply(dev, 'ERR VEIN TIMEOUT\n')
      await a
      expect(info).toHaveBeenLastCalledWith('[vein] 照合 失敗 TIMEOUT')
    })
  })

  describe('syncInfo', () => {
    it('VEIN SYNC INFO の登録人数と上限を返す。読めない行は Error', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      const p = vein.syncInfo()
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe('VEIN SYNC INFO\n')
      await reply(dev, 'VEIN SYNC INFO USERS=3 MAX=100\n')
      await expect(p).resolves.toEqual({ users: 3, max: 100 })
      const bad = vein.syncInfo()
      const caught = bad.catch(e => e)
      await reply(dev, 'VEIN SYNC INFO USERS=x\n')
      expect(((await caught) as Error).message).toBe('SYNC INFO の応答が読めません')
    })
  })

  describe('security', () => {
    it('VEIN SECURITY で今の値を読み、VEIN SECURITY <n> で書いた値を返す。読めない行は Error', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      const read = vein.security()
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe('VEIN SECURITY\n')
      await reply(dev, 'VEIN SECURITY 1\n')
      await expect(read).resolves.toBe(1)
      const write = vein.security(0)
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe('VEIN SECURITY 0\n')
      await reply(dev, 'VEIN SECURITY 0\n')
      await expect(write).resolves.toBe(0)
      const bad = vein.security()
      const caught = bad.catch(e => e)
      await reply(dev, 'VEIN SECURITY x\n')
      expect(((await caught) as Error).message).toBe('SECURITY の応答が読めません')
    })
  })

  describe('identifyKeep (VEIN IDENTIFY KEEP)', () => {
    it('ファームが版 (VER=) を名乗らなければ firmware は null', async () => {
      const dev = createMockPort()
      installSerialMock({ getPorts: vi.fn(async () => [dev.port]) })
      await load()
      dev.emit('DEVICE timecard\n')
      expect(await connect()).toBe(true)
      await vi.advanceTimersByTimeAsync(0)
      dev.emit('OMRON BP=0\n')
      await vi.advanceTimersByTimeAsync(0)
      const miss = vein.identifyKeep()
      await reply(dev, 'VEIN NOMATCH\n')
      await expect(miss).resolves.toEqual({ id: null, record: null, score: null, thresholds: null, via: null, rule: null, fvSlot: null, fpSlot: null, fvScore: null, firmware: null })
    })

    it('★ 撮った記録 (VEIN RECORD 1 …) を集め、当たれば ID と記録、不一致は記録なし', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      let again = 0
      const hit = vein.identifyKeep(() => { again += 1 })
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe('VEIN IDENTIFY KEEP ALL\n')
      // 後ろの塊が先に来ても・前の行に連結されても拾う。ほかの ID の行は混ぜない
      await reply(dev, 'EVT VEIN AGAIN 11\nVEIN RECORD 2 0 FFFF\nVEIN RECORD 1 2 dead\nEVT NFC_READY VEIN RECORD 1 0 DEED\nVEIN RECORD 1 END 4\n')
      await reply(dev, 'VEIN IDENTIFIED 12 SCORE=71 TH=60 VIA=FV THS=65,60,78\n')
      await expect(hit).resolves.toEqual({ id: 12, record: new Uint8Array([0xDE, 0xED, 0xDE, 0xAD]), score: 71, thresholds: [65, 60, 78], via: 'FV', rule: null, fvSlot: null, fpSlot: null, fvScore: null, firmware: '0.1.0' })
      expect(again).toBe(1)
      expect(vein.lastMatch.value).toMatchObject({ kind: 'IDENTIFIED', id: 12, via: 'FV' })

      const miss = vein.identifyKeep()
      await reply(dev, 'VEIN NOMATCH SCORE=0\n')
      await expect(miss).resolves.toEqual({ id: null, record: null, score: null, thresholds: null, via: null, rule: null, fvSlot: null, fpSlot: null, fvScore: null, firmware: '0.1.0' })
    })

    it('★ KEEP ALL は外れても記録を出す: 不一致でも撮った記録を返す (認証ログ用)', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      const miss = vein.identifyKeep()
      await vi.advanceTimersByTimeAsync(0)
      await reply(dev, 'VEIN RECORD 1 0 DEED\nVEIN RECORD 1 END 2\n')
      await reply(dev, 'VEIN NOMATCH SCORE=0\n')
      await expect(miss).resolves.toEqual({ id: null, record: new Uint8Array([0xDE, 0xED]), score: null, thresholds: null, via: null, rule: null, fvSlot: null, fpSlot: null, fvScore: null, firmware: '0.1.0' })
    })

    it('★ KEEP ALL を知らないファーム (KEEP は知っている) は KEEP に戻し、以後は KEEP だけを送る', async () => {
      vi.spyOn(console, 'info').mockImplementation(() => {})
      const dev = createMockPort()
      await connectDevice(dev)
      const first = vein.identifyKeep()
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe('VEIN IDENTIFY KEEP ALL\n')
      await reply(dev, 'ERR VEIN: IDENTIFY は引数なしか KEEP です\n')
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe('VEIN IDENTIFY KEEP\n')
      await reply(dev, 'VEIN IDENTIFIED 12\n')
      await expect(first).resolves.toEqual({ id: 12, record: null, score: null, thresholds: null, via: null, rule: null, fvSlot: null, fpSlot: null, fvScore: null, firmware: '0.1.0' })
      const second = vein.identifyKeep()
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe('VEIN IDENTIFY KEEP\n')
      // 2 回目の同じ失敗は戻さず、そのまま失敗にする
      const caught = second.catch(e => e)
      await reply(dev, 'ERR VEIN: IDENTIFY は引数なしか KEEP です\n')
      expect(((await caught) as Error).message).toContain('引数なしか KEEP')
    })

    it('記録が欠けた・壊れた・END が無いときは、照合の結果だけ返す (記録は null)', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      for (const lines of [
        'VEIN RECORD 1 0 DE\nVEIN RECORD 1 END 4\n',
        'VEIN RECORD 1 X DEED\nVEIN RECORD 1 END 2\n',
        'VEIN RECORD 1 0\nVEIN RECORD 1 END 2\n',
        'VEIN RECORD 1 0 DEED\n',
        'VEIN RECORD 1 0 DEED\nVEIN RECORD 1 END x\n',
      ]) {
        const p = vein.identifyKeep()
        await vi.advanceTimersByTimeAsync(0)
        await reply(dev, `${lines}VEIN IDENTIFIED 12\n`)
        await expect(p).resolves.toEqual({ id: 12, record: null, score: null, thresholds: null, via: null, rule: null, fvSlot: null, fpSlot: null, fvScore: null, firmware: '0.1.0' })
      }
    })

    it('★ KEEP を知らない古いファームは VEIN_IDENTIFY_KEEP_UNSUPPORTED。ほかの失敗は reason のまま', async () => {
      const { VEIN_IDENTIFY_KEEP_UNSUPPORTED } = await import('~/utils/vein-module')
      vi.spyOn(console, 'info').mockImplementation(() => {})
      const dev = createMockPort()
      await connectDevice(dev)
      const old = vein.identifyKeep().catch(e => e)
      await vi.advanceTimersByTimeAsync(0)
      await reply(dev, 'ERR VEIN: IDENTIFY に引数は要りません\n')
      expect(((await old) as Error).message).toBe(VEIN_IDENTIFY_KEEP_UNSUPPORTED)
      const fail = vein.identifyKeep().catch(e => e)
      await vi.advanceTimersByTimeAsync(0)
      await reply(dev, 'ERR VEIN NO_FINGER\n')
      expect(((await fail) as Error).message).toBe('NO_FINGER')
    })
  })

  describe('identify', () => {
    // 2026-12-08 の実機の行 (Refs ippoan/alc-app#813)
    const MATCHLOG = 'VEIN MATCHLOG posEnd:9 | 1:N->C:10, 1,70,57,78, 69 | Ident3:219 | time: 3,6,6 | 1-NO:3 | WriteUpdate: 3, 6 6 | PS_Search FAIL | USER:10, 1,70,57,78'

    it('★ 当たった回は、結果の直前の VEIN MATCHLOG の <n>-NO:<k> の k を覚えの位置として lastMatch に載せる', async () => {
      vi.spyOn(console, 'info').mockImplementation(() => {})
      const dev = createMockPort()
      await connectDevice(dev)
      const hit = vein.identify()
      await vi.advanceTimersByTimeAsync(0)
      await reply(dev, `${MATCHLOG}\nVEIN IDENTIFIED 10 SCORE=70\n`)
      await expect(hit).resolves.toBe(10)
      expect(vein.lastMatch.value).toMatchObject({ kind: 'IDENTIFIED', id: 10, studyIndex: 3 })
    })

    it('★ 結果の行が MATCHLOG の行に連結されて届いても k を拾う。行が途中に挟まっても行の中を探す', async () => {
      vi.spyOn(console, 'info').mockImplementation(() => {})
      const dev = createMockPort()
      await connectDevice(dev)
      const hit = vein.identify()
      await vi.advanceTimersByTimeAsync(0)
      await reply(dev, `${MATCHLOG.replace('1-NO:3', '2-NO:5')}VEIN IDENTIFIED 11\n`)
      await expect(hit).resolves.toBe(11)
      expect(vein.lastMatch.value).toMatchObject({ id: 11, studyIndex: 5 })

      const again = vein.identify()
      await vi.advanceTimersByTimeAsync(0)
      await reply(dev, `EVT NFC_ALIVE${MATCHLOG}\nVEIN IDENTIFIED 12\n`)
      await expect(again).resolves.toBe(12)
      expect(vein.lastMatch.value).toMatchObject({ id: 12, studyIndex: 3 })
    })

    it('★ MATCHLOG が無い・NO: が読めない回は null。前の照合の k を持ち越さない。不一致・KEEP ALL の結果も null', async () => {
      vi.spyOn(console, 'info').mockImplementation(() => {})
      const dev = createMockPort()
      await connectDevice(dev)
      let p = vein.identify()
      await vi.advanceTimersByTimeAsync(0)
      await reply(dev, `${MATCHLOG}\nVEIN IDENTIFIED 10\n`)
      await p
      p = vein.identify()
      await vi.advanceTimersByTimeAsync(0)
      await reply(dev, 'VEIN IDENTIFIED 10\n')
      await p
      expect(vein.lastMatch.value).toMatchObject({ id: 10, studyIndex: null })
      p = vein.identify()
      await vi.advanceTimersByTimeAsync(0)
      await reply(dev, 'VEIN MATCHLOG posEnd:9 | WriteUpdate: 3\nVEIN IDENTIFIED 10\n')
      await p
      expect(vein.lastMatch.value).toMatchObject({ id: 10, studyIndex: null })
      p = vein.identify()
      await vi.advanceTimersByTimeAsync(0)
      await reply(dev, `${MATCHLOG}\nVEIN NOMATCH\n`)
      await p
      expect(vein.lastMatch.value).toMatchObject({ kind: 'NOMATCH', studyIndex: null, learnedSlot: 10 })
      // 前の照合の MATCHLOG の枠は持ち越さない
      p = vein.identify()
      await vi.advanceTimersByTimeAsync(0)
      await reply(dev, 'VEIN NOMATCH\n')
      await p
      expect(vein.lastMatch.value).toMatchObject({ kind: 'NOMATCH', learnedSlot: null })
      const keep = vein.identifyKeep()
      await vi.advanceTimersByTimeAsync(0)
      await reply(dev, `${MATCHLOG}\nVEIN IDENTIFIED 10\n`)
      await keep
      expect(vein.lastMatch.value).toMatchObject({ id: 10, studyIndex: null })
    })

    it('parseCapLog: 最後の撮影の Gray と Ir・撮影の枚数・XG を読む。撮影の組が無ければ先頭の Gray だけ', async () => {
      await load()
      expect(mod.parseCapLog('VEIN CAPLOG 0-Gray:62 | 2-IrBright:62, 40 | [0]-Ir:62,40 Gray:10 | [1]-Ir:99,40 Gray:49 | [2]-Ir:99,40 Gray:51 | [3]-Ir:99,40 Gray:91 | XG_Create:0,1018,127'))
        .toEqual({ gray: 91, ir: 99, frames: 4, xg: 1018, bh: null, bl: null })
      expect(mod.parseCapLog('x EVT VEIN CAPLOG 0-Gray:96 | XG_Create:0,1050,127')).toEqual({ gray: 96, ir: null, frames: null, xg: 1050, bh: null, bl: null })
      expect(mod.parseCapLog('VEIN CAPLOG garbage')).toEqual({ gray: null, ir: null, frames: null, xg: null, bh: null, bl: null })
      expect(mod.parseCapLog('VEIN CAPLOG 0-Gray:127 | [0]-Ir:29,40 Gray:105 | bH=1760 | XG_Create:0,842,125'))
        .toEqual({ gray: 105, ir: 29, frames: 1, xg: 842, bh: 1760, bl: null })
      expect(mod.parseCapLog('VEIN CAPLOG [0]-Ir:72,10 Gray:61 | bL=323 | bH=5 | bL=400 | XG_Create:0,888,127'))
        .toMatchObject({ gray: 61, bh: 5, bl: 400 })
      expect(mod.parseCapLog('VEIN MATCHLOG posEnd:9')).toBeNull()
    })

    it('parseMatchLogIdentMs / addDiag: Ident3 の時間を読み、読めた値だけ重ねる', async () => {
      await load()
      expect(mod.parseMatchLogIdentMs('VEIN MATCHLOG posEnd:9 | Ident3:1773 | PS_Search')).toBe(1773)
      expect(mod.parseMatchLogIdentMs('VEIN MATCHLOG posEnd:9')).toBeNull()
      expect(mod.parseMatchLogIdentMs('Ident3:5 VEIN CAPLOG')).toBeNull()
      let d = mod.addDiag(mod.NO_DIAG, 'VEIN CAPLOG 0-Gray:61 | [0]-Ir:62,40 Gray:64 | XG_Create:0,876,126')
      d = mod.addDiag(d, 'VEIN MATCHLOG posEnd:9 | Ident3:960 | USER:18')
      d = mod.addDiag(d, 'EVT HEAP free_int=1')
      expect(d).toEqual({ gray: 64, ir: 62, frames: 1, xg: 876, bh: null, bl: null, identMs: 960 })
    })

    it('★ identify: 撮影の明るさと照合の時間を lastMatch に残し、不一致の行の項目 (FV=0 など) も読む。次の照合へ持ち越さない', async () => {
      vi.spyOn(console, 'info').mockImplementation(() => {})
      const dev = createMockPort()
      await connectDevice(dev)
      let p = vein.identify()
      await vi.advanceTimersByTimeAsync(0)
      await reply(dev, 'VEIN CAPLOG 0-Gray:63 | 2-IrBright:62, 40 | [0]-Ir:62,40 Gray:64 | XG_Create:0,876,126\nVEIN MATCHLOG posEnd:9 | IDENTT1->:0, 1, 0, 0 | Ident3:960 | PS_Search OK:FV=0(0),FP=18 | USER:18\nVEIN NOMATCH FPHIT=18 SCORE=0 TH=0 VIA=FP THS=0,0,0 FV=0 FP=18\n')
      await expect(p).resolves.toBeNull()
      expect(vein.lastMatch.value).toMatchObject({ kind: 'NOMATCH', via: 'FP', fvSlot: 0, fpSlot: 18, fpHit: 18, score: 0, gray: 64, ir: 62, frames: 1, xg: 876, identMs: 960 })
      p = vein.identify()
      await vi.advanceTimersByTimeAsync(0)
      await reply(dev, 'VEIN IDENTIFIED 10\n')
      await p
      expect(vein.lastMatch.value).toMatchObject({ id: 10, gray: null, xg: null, bh: null, bl: null, identMs: null })
    })

    it('parseMatchLogLearnedSlot: 覚えに書いた印 (<n>-NO:<k>) があるときだけ 1:N-><規則>:<id> の枠を読む', async () => {
      await load()
      expect(mod.parseMatchLogLearnedSlot(MATCHLOG)).toBe(10)
      // 不一致の回 (指紋互換の層だけの当たり) でも、モジュールが自分で当てた枠の覚えに書いていれば読む
      expect(mod.parseMatchLogLearnedSlot('VEIN MATCHLOG posEnd:9 | 1:N->A:15, 3,64,63,81,81,3 | Ident3:319 | time: 4,6,6 | 1-NO:4 | WriteUpdate: 4, 6 6 | PS_Search OK:FV=15(15),FP=10 | USER:10')).toBe(15)
      expect(mod.parseMatchLogLearnedSlot('VEIN MATCHLOG posEnd:9 | 1:N->C:10, 1,70 | 2-NO:3 | USER:10')).toBe(10)
      // AUTO の行はそのままでは読まない (AUTO は先頭を VEIN に替えてから読む。素の照合の枠と混ぜない)
      expect(mod.parseMatchLogLearnedSlot('EVT VEIN AUTO MATCHLOG posEnd:9 | 1:N->C:10, 1,70 | 2-NO:3 | USER:10')).toBeNull()
      // 静脈の層が候補を出さなかった回・推測だけの回は覚えに書いていない
      expect(mod.parseMatchLogLearnedSlot('VEIN MATCHLOG posEnd:9 | IDENTT1->:0, 1, 0, 0 | Ident3:1773 | PS_Search OK:FV=0(0),FP=18 | USER:18')).toBeNull()
      expect(mod.parseMatchLogLearnedSlot('VEIN MATCHLOG posEnd:9 | 1:N->E:26, [65.59.77], 122, 20 | Ident3:688 | PS_Search OK')).toBeNull()
      expect(mod.parseMatchLogLearnedSlot('VEIN MATCHLOG posEnd:9 | 1-NO:3 | USER:10')).toBeNull()
      expect(mod.parseMatchLogLearnedSlot('x 1:N->A:10 1-NO:3 VEIN IDENTIFIED 10')).toBeNull()
    })

    it('parseMatchLogStudyIndex: MATCHLOG の後ろの <n>-NO:<k> だけを読む', async () => {
      await load()
      expect(mod.parseMatchLogStudyIndex(MATCHLOG)).toBe(3)
      expect(mod.parseMatchLogStudyIndex('x 1-NO:3 VEIN MATCHLOG posEnd:9')).toBeNull()
      expect(mod.parseMatchLogStudyIndex('VEIN IDENTIFIED 10')).toBeNull()
    })

    it('VEIN IDENTIFIED <id> は ID、VEIN NOMATCH は null', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      const hit = vein.identify()
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe('VEIN IDENTIFY\n')
      await reply(dev, 'EVT VEIN FINGER\nVEIN IDENTIFIED 12\n')
      await expect(hit).resolves.toBe(12)

      const miss = vein.identify()
      await reply(dev, 'VEIN NOMATCH\n')
      await expect(miss).resolves.toBeNull()
    })

    it('★ 撮り直し (EVT VEIN AGAIN [理由]) のたびに onAgain を呼び、理由を診断ログに残す。形の違う EVT は数えず、終わった後は呼ばない', async () => {
      const { readDiag } = await import('~/utils/serialDiagLog')
      vi.spyOn(console, 'info').mockImplementation(() => {})
      const dev = createMockPort()
      await connectDevice(dev)
      let again = 0
      const p = vein.identify(() => { again += 1 })
      await vi.advanceTimersByTimeAsync(0)
      await reply(dev, 'EVT VEIN AGAIN\nEVT VEIN AGAIN 11 x\nEVT NFC AGAIN\nEVT VEIN AGAIN 09\n')
      expect(again).toBe(2)
      const diag = readDiag().join('\n')
      expect(diag).toContain('撮り直しを求めた (理由 -)')
      expect(diag).toContain('撮り直しを求めた (理由 09)')
      await reply(dev, 'VEIN IDENTIFIED 12\n')
      await expect(p).resolves.toBe(12)
      dev.emit('EVT VEIN AGAIN\n')
      await vi.advanceTimersByTimeAsync(0)
      expect(again).toBe(2)
    })

    it('★ 撮り直しで指待ちが 3 回ぶんかかっても打ち切らない (20 秒では切らず、55 秒で TIMEOUT)', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      const p = vein.identify()
      let settled = false
      void p.then(() => { settled = true }, () => { settled = true })
      await vi.advanceTimersByTimeAsync(45_000)
      expect(settled).toBe(false)
      await reply(dev, 'VEIN NOMATCH\n')
      await expect(p).resolves.toBeNull()

      const late = vein.identify()
      const assertion = expect(late).rejects.toThrow()
      await vi.advanceTimersByTimeAsync(55_000)
      await assertion
    })

    it('ERR VEIN <reason> は reason の Error、読めない ID も Error', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      const err = vein.identify()
      const a1 = expect(err).rejects.toThrow(/^NO_MODULE$/)
      await reply(dev, 'ERR VEIN NO_MODULE\n')
      await a1

      const bad = vein.identify()
      const a2 = expect(bad).rejects.toThrow('IDENTIFY の応答が読めません')
      await reply(dev, 'VEIN IDENTIFIED x\n')
      await a2
    })

    it('ほかの要求の応答待ちで弾かれたら、空くまで呼び直す', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      const sign = vein.request('AUTH SIGN abc', 'AUTH SIG', 5_000)
      await vi.advanceTimersByTimeAsync(0)
      const p = vein.identify()
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes).not.toContain('VEIN IDENTIFY\n')
      dev.emit('AUTH SIG pk sg\n')
      await vi.advanceTimersByTimeAsync(0)
      await expect(sign).resolves.toBe('AUTH SIG pk sg')
      await vi.advanceTimersByTimeAsync(200)
      expect(dev.writes.at(-1)).toBe('VEIN IDENTIFY\n')
      await reply(dev, 'VEIN NOMATCH\n')
      await expect(p).resolves.toBeNull()
    })

    it('呼び直しを待つ間に錠が掛かったら送らずに断る', async () => {
      const { OTA_LOCKED_MESSAGE } = await import('~/composables/useCoreS3Serial')
      const dev = createMockPort()
      await connectDevice(dev)
      const sign = vein.request('AUTH SIGN abc', 'AUTH SIG', 5_000)
      await vi.advanceTimersByTimeAsync(0)
      const p = vein.identify()
      const assertion = expect(p).rejects.toThrow(OTA_LOCKED_MESSAGE)
      await vi.advanceTimersByTimeAsync(0)
      vein.ota.begin()
      dev.emit('AUTH SIG pk sg\n')
      await vi.advanceTimersByTimeAsync(200)
      await assertion
      await sign
      expect(dev.writes).not.toContain('VEIN IDENTIFY\n')
      vein.ota.end()
    })
  })

  describe('待機中の照合をファームに任せる (VEIN AUTO、Refs ippoan/alc-app#813)', () => {
    const MATCHLOG = 'EVT VEIN AUTO MATCHLOG posEnd:9 | 1:N->C:10, 1,70,57,78, 69 | 1-NO:4 | USER:10'

    async function arm(dev: MockPortHandle): Promise<void> {
      const on = vein.auto.on(120)
      await reply(dev, 'OK VEIN AUTO ON 120\n')
      await expect(on).resolves.toBe(true)
    }

    it('★ AUTO ON は期限を覚え、送り直しは手入れの起動条件の数え (要求の応答待ち・最後の活動) に入れない', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      await vi.advanceTimersByTimeAsync(5_000)
      expect(vein.auto.remainingMs()).toBeLessThanOrEqual(0)
      const on = vein.auto.on(120)
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe('VEIN AUTO ON 120\n')
      expect(vein.hasPendingRequest()).toBe(false)
      await reply(dev, 'OK VEIN AUTO ON 120\n')
      await expect(on).resolves.toBe(true)
      expect(vein.msSinceActivity()).toBe(5_000)
      expect(vein.auto.remainingMs()).toBe(120_000)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(vein.auto.remainingMs()).toBe(119_000)
      expect(vein.auto.supported()).toBe(true)
    })

    it('★ stop は同期で切る: 有効なら VEIN AUTO OFF を 1 行書くだけで枠を取らない (直後の SAY を弾かない)。無効なら書かない', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      await arm(dev)
      vein.auto.stop()
      expect(vein.auto.remainingMs()).toBeLessThanOrEqual(0)
      expect(vein.hasPendingRequest()).toBe(false)
      const say = vein.say('PLACE')
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.slice(-2)).toEqual(['VEIN AUTO OFF\n', 'VEIN SAY PLACE\n'])
      await reply(dev, 'OK VEIN AUTO OFF\nOK VEIN SAY PLACE\n')
      await expect(say).resolves.toBeUndefined()
      const writes = dev.writes.length
      vein.auto.stop()
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.length).toBe(writes)
    })

    it('★ 照合のスレッドを通る VEIN の命令を送ると切れたものとする (VEIN SAY・VEIN 以外の命令では切れない)。切断でも切れる', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      await arm(dev)
      const say = vein.say('PLACE')
      await reply(dev, 'OK VEIN SAY PLACE\n')
      await say
      const sign = vein.request('AUTH SIGN abc', 'AUTH SIG', 5_000)
      await reply(dev, 'AUTH SIG pub sig\n')
      await sign
      expect(vein.auto.remainingMs()).toBeGreaterThan(0)

      const id = vein.identify()
      expect(vein.auto.remainingMs()).toBeLessThanOrEqual(0)
      await reply(dev, 'VEIN NOMATCH\n')
      await id

      await arm(dev)
      const cap = vein.capture()
      expect(vein.auto.remainingMs()).toBeLessThanOrEqual(0)
      await reply(dev, 'VEIN CHARA ab\n')
      await cap

      await arm(dev)
      const raw = vein.request('VEIN SYNC INFO', 'VEIN SYNC INFO ', 5_000)
      expect(vein.auto.remainingMs()).toBeLessThanOrEqual(0)
      await reply(dev, 'VEIN SYNC INFO USERS=1 MAX=100\n')
      await raw

      await arm(dev)
      await vein.disconnect()
      expect(vein.auto.remainingMs()).toBeLessThanOrEqual(0)
    })

    it('★ ON の応答を待つ間にほかの命令が挟まったら、ファームは切っているので有効と思い込まない', async () => {
      vi.spyOn(console, 'info').mockImplementation(() => {})
      const dev = createMockPort()
      await connectDevice(dev)
      const on = vein.auto.on(120)
      await vi.advanceTimersByTimeAsync(0)
      // 応答待ちの間に照合を頼む (枠が空くまで呼び直される)
      const id = vein.identify()
      await reply(dev, 'OK VEIN AUTO ON 120\n')
      await expect(on).resolves.toBe(false)
      expect(vein.auto.remainingMs()).toBeLessThanOrEqual(0)
      expect(vein.auto.supported()).toBe(true)
      await vi.advanceTimersByTimeAsync(200)
      await reply(dev, 'VEIN NOMATCH\n')
      await expect(id).resolves.toBeNull()
    })

    it('★ 古いファーム (ERR VEIN) は false を返し、このページの間は送らない', async () => {
      vi.spyOn(console, 'info').mockImplementation(() => {})
      const dev = createMockPort()
      await connectDevice(dev)
      const on = vein.auto.on(120)
      await reply(dev, 'ERR VEIN: unsupported\n')
      await expect(on).resolves.toBe(false)
      expect(vein.auto.supported()).toBe(false)
      const writes = dev.writes.length
      await expect(vein.auto.on(120)).resolves.toBe(false)
      vein.auto.stop()
      expect(dev.writes.length).toBe(writes)
    })

    it('ERR VEIN でない失敗 (時間切れ・書き込みの錠) は投げ、古いファームとはみなさない。錠の間は OFF も書かない', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      const on = vein.auto.on(120)
      const assertion = expect(on).rejects.toThrow()
      await vi.advanceTimersByTimeAsync(3_000)
      await assertion
      expect(vein.auto.supported()).toBe(true)
      expect(vein.auto.remainingMs()).toBeLessThanOrEqual(0)

      await arm(dev)
      vein.ota.begin()
      await expect(vein.auto.on(120)).rejects.toThrow()
      const writes = dev.writes.length
      vein.auto.stop()
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.length).toBe(writes)
      vein.ota.end()
    })

    it('★ 指の合図から待つ照合は AUTO の結果を受ける。覚えの位置は AUTO の MATCHLOG から取り、撮り直しの合図を渡す', async () => {
      vi.spyOn(console, 'info').mockImplementation(() => {})
      const dev = createMockPort()
      await connectDevice(dev)
      await arm(dev)
      const listener = vi.fn()
      vein.auto.onResult(listener)
      const onAgain = vi.fn()
      const hit = vein.auto.waitResult(onAgain)
      await reply(dev, `EVT VEIN FINGER\nEVT VEIN AGAIN 11\n${MATCHLOG}\nEVT VEIN AUTO IDENTIFIED 13 SCORE=70 TH=55 VIA=FV THS=62,55,79 RULE=A\n`)
      await expect(hit).resolves.toBe(13)
      expect(onAgain).toHaveBeenCalledTimes(1)
      expect(listener).not.toHaveBeenCalled()
      expect(vein.lastMatch.value).toMatchObject({ kind: 'IDENTIFIED', id: 13, score: 70, via: 'FV', rule: 'A', studyIndex: 4, learnedSlot: 10 })

      // 待っている呼び手が居なければ、受ける側へ。前の k は持ち越さない
      await reply(dev, 'EVT VEIN AUTO IDENTIFIED 14\n')
      expect(listener).toHaveBeenLastCalledWith({ kind: 'result', id: 14 })
      expect(vein.lastMatch.value).toMatchObject({ id: 14, studyIndex: null, learnedSlot: null })
      // AUTO の撮影の明るさと照合の時間も結果に載せ、次へ持ち越さない
      await reply(dev, 'EVT VEIN AUTO CAPLOG 0-Gray:59 | [0]-Ir:63,40 Gray:52 | [1]-Ir:99,40 Gray:70 | XG_Create:0,790,127\nEVT VEIN AUTO MATCHLOG posEnd:9 | Ident3:1901 | USER:18\nEVT VEIN AUTO NOMATCH FV=0 FP=18\n')
      expect(vein.lastMatch.value).toMatchObject({ kind: 'NOMATCH', fvSlot: 0, fpSlot: 18, gray: 70, ir: 99, frames: 2, xg: 790, identMs: 1901 })
      await reply(dev, 'EVT VEIN AUTO IDENTIFIED 16\n')
      expect(vein.lastMatch.value).toMatchObject({ id: 16, gray: null, identMs: null })
      // 前の AUTO の MATCHLOG の k は、不一致の結果で捨てる。覚えを書いた枠は不一致の結果にも残す
      await reply(dev, `${MATCHLOG}\nEVT VEIN AUTO NOMATCH\n`)
      expect(listener).toHaveBeenCalledWith({ kind: 'result', id: null })
      expect(vein.lastMatch.value).toMatchObject({ kind: 'NOMATCH', studyIndex: null, learnedSlot: 10 })
      await reply(dev, 'EVT VEIN AUTO IDENTIFIED 15\n')
      expect(vein.lastMatch.value).toMatchObject({ id: 15, studyIndex: null, learnedSlot: null })
    })

    it('★ AUTO を切った後 (1:1 に入った) と、使う呼び手の居ない AUTO の結果は捨て、lastMatch を上書きしない', async () => {
      vi.spyOn(console, 'info').mockImplementation(() => {})
      const dev = createMockPort()
      await connectDevice(dev)
      await arm(dev)
      // 呼び手が居ない
      await reply(dev, `${MATCHLOG}\nEVT VEIN AUTO IDENTIFIED 13\n`)
      expect(vein.lastMatch.value).toBeNull()

      const listener = vi.fn()
      vein.auto.onResult(listener)
      // 本人が決まって切った後に、走りかけの AUTO の結果が 1:1 の照合と混ざって届く
      vein.auto.stop()
      const verify = vein.verify(10)
      await reply(dev, `${MATCHLOG}\nEVT VEIN AUTO IDENTIFIED 13\nEVT VEIN AUTO ERR NO_FINGER\n`)
      expect(vein.lastMatch.value).toBeNull()
      expect(listener).not.toHaveBeenCalled()
      await reply(dev, 'VEIN VERIFIED 10 SCORE=80\n')
      await expect(verify).resolves.toBe(true)
      await reply(dev, 'EVT VEIN AUTO IDENTIFIED 13\n')
      expect(vein.lastMatch.value).toMatchObject({ kind: 'VERIFIED', id: 10, score: 80 })
      expect(listener).not.toHaveBeenCalled()
    })

    it('AUTO の失敗 (ERR・読めない結果) は reason の Error。知らない AUTO の行は捨てる', async () => {
      vi.spyOn(console, 'info').mockImplementation(() => {})
      const dev = createMockPort()
      await connectDevice(dev)
      await arm(dev)
      const listener = vi.fn()
      const off = vein.auto.onResult(listener)
      const err = vein.auto.waitResult()
      const assertErr = expect(err).rejects.toThrow('NO_MODULE')
      await reply(dev, 'EVT VEIN AUTO BUSY\nEVT VEIN AUTO ERR NO_MODULE\n')
      await assertErr
      await reply(dev, 'EVT VEIN AUTO IDENTIFIED x\n')
      expect(listener).toHaveBeenCalledWith({ kind: 'error', reason: 'IDENTIFY の応答が読めません' })
      off()
      await reply(dev, 'EVT VEIN AUTO NOMATCH\n')
      expect(listener).toHaveBeenCalledTimes(1)
    })

    it('★ 結果が短い上限 (5 秒) の間に来なければ AUTO_NO_RESULT。撮り直しの合図のたびに数え直す', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      await arm(dev)
      const p = vein.auto.waitResult()
      const assertion = expect(p).rejects.toThrow(mod.VEIN_AUTO_NO_RESULT)
      await vi.advanceTimersByTimeAsync(4_000)
      await reply(dev, 'EVT VEIN AGAIN 11\n')
      await vi.advanceTimersByTimeAsync(4_000)
      let settled = false
      void p.catch(() => { settled = true })
      await vi.advanceTimersByTimeAsync(0)
      expect(settled).toBe(false)
      await vi.advanceTimersByTimeAsync(1_000)
      await assertion
    })

    it('★ AUTO の行はほかの要求の応答に取られない。ログ行に連結されて届いても拾い、普通の照合の k にもならない', async () => {
      vi.spyOn(console, 'info').mockImplementation(() => {})
      const dev = createMockPort()
      await connectDevice(dev)
      await arm(dev)
      const listener = vi.fn()
      vein.auto.onResult(listener)
      const say = vein.say('FAILED')
      let settled = false
      void say.then(() => { settled = true })
      await reply(dev, `${MATCHLOG}\nEVT NFC_ALIVEEVT VEIN AUTO IDENTIFIED 10\n`)
      expect(settled).toBe(false)
      expect(listener).toHaveBeenCalledWith({ kind: 'result', id: 10 })
      await reply(dev, 'OK VEIN SAY FAILED\n')
      await say
      const id = vein.identify()
      await reply(dev, `${MATCHLOG}\nVEIN IDENTIFIED 12\n`)
      await expect(id).resolves.toBe(12)
      expect(vein.lastMatch.value).toMatchObject({ id: 12, studyIndex: null })
    })

    it('★ AUTO ON の応答待ちの間に say しても弾かれず、ON の応答の後に鳴らす。待つ間に書き込みの錠が掛かれば送らない', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      const on = vein.auto.on(120)
      await vi.advanceTimersByTimeAsync(0)
      const say = vein.say('PLACE')
      await vi.advanceTimersByTimeAsync(100)
      expect(dev.writes.at(-1)).toBe('VEIN AUTO ON 120\n')
      await reply(dev, 'OK VEIN AUTO ON 120\n')
      await expect(on).resolves.toBe(true)
      await vi.advanceTimersByTimeAsync(100)
      expect(dev.writes.at(-1)).toBe('VEIN SAY PLACE\n')
      await reply(dev, 'OK VEIN SAY PLACE\n')
      await expect(say).resolves.toBeUndefined()

      const on2 = vein.auto.on(120)
      await vi.advanceTimersByTimeAsync(0)
      const locked = vein.say('AGAIN')
      const assertion = expect(locked).rejects.toThrow()
      vein.ota.begin()
      await vi.advanceTimersByTimeAsync(100)
      await assertion
      expect(dev.writes.at(-1)).toBe('VEIN AUTO ON 120\n')
      vein.ota.end()
      await reply(dev, 'OK VEIN AUTO ON 120\n')
      await on2
    })

    it('holdVeinAuto の間は held (投げても戻す)', async () => {
      await load()
      expect(vein.auto.held()).toBe(false)
      await mod.holdVeinAuto(async () => { expect(vein.auto.held()).toBe(true) })
      await expect(mod.holdVeinAuto(async () => { throw new Error('x') })).rejects.toThrow('x')
      expect(vein.auto.held()).toBe(false)
    })
  })

  describe('携帯をかざして点呼の値 (sendHceValue、Refs ippoan/alc-app#1250)', () => {
    async function connectWith(dev: MockPortHandle, caps: string): Promise<void> {
      installSerialMock({ getPorts: vi.fn(async () => [dev.port]) })
      await load()
      dev.emit(`DEVICE timecard VER=0.2.0 ${caps}FLAVOR=timecard-vein-gps\n`)
      expect(await connect()).toBe(true)
      await vi.advanceTimersByTimeAsync(0)
      dev.emit('OMRON BP=0\n')
      await vi.advanceTimersByTimeAsync(0)
    }

    it('★ CAPS に HCE がある機体へ 1 行書くだけ (枠を取らないので、指静脈の照合とぶつからない)', async () => {
      vi.spyOn(console, 'info').mockImplementation(() => {})
      const dev = createMockPort()
      await connectWith(dev, 'CAPS=CANCEL,HCE ')
      const id = vein.identify()
      await vi.advanceTimersByTimeAsync(0)
      expect(vein.sendHceValue('0011223344556677', 65)).toBe(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe('HCE VALUE 0011223344556677 65\n')
      await reply(dev, 'VEIN NOMATCH\n')
      expect(await id).toBeNull()
      // ファームの書き込み中は送らない
      vein.ota.begin()
      expect(vein.sendHceValue('0011223344556677', 65)).toBe(false)
      vein.ota.end()
    })

    it('★ CAPS に HCE が無い機体・つながっていないときは送らない', async () => {
      const dev = createMockPort()
      await connectWith(dev, '')
      const before = dev.writes.length
      expect(vein.sendHceValue('0011223344556677', 65)).toBe(false)
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes).toHaveLength(before)
      await load()
      expect(vein.sendHceValue('0011223344556677', 65)).toBe(false)
    })
  })

  describe('照合を止める (cancelIdentify / VEIN CANCEL、ファームは ippoan/alc-app-s3#396)', () => {
    /** 名乗りに CAPS=CANCEL を持つ機体でつなぐ */
    async function connectCancelable(dev: MockPortHandle): Promise<void> {
      installSerialMock({ getPorts: vi.fn(async () => [dev.port]) })
      await load()
      dev.emit('DEVICE timecard VER=0.2.0 CAPS=CANCEL FLAVOR=timecard-vein\n')
      expect(await connect()).toBe(true)
      await vi.advanceTimersByTimeAsync(0)
      dev.emit('OMRON BP=0\n')
      await vi.advanceTimersByTimeAsync(0)
    }

    it('★ CAPS に CANCEL がある機体には VEIN CANCEL を 1 行書くだけ (枠を取らない)。照合の応答 ERR VEIN CANCELED は reason CANCELED', async () => {
      vi.spyOn(console, 'info').mockImplementation(() => {})
      const dev = createMockPort()
      await connectCancelable(dev)
      expect(vein.deviceInfo.value?.caps).toEqual(['CANCEL'])
      const id = vein.identify()
      const caught = id.catch(e => e)
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe('VEIN IDENTIFY\n')
      expect(vein.cancelIdentify()).toBe(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe('VEIN CANCEL\n')
      await reply(dev, 'ERR VEIN CANCELED\n')
      expect(((await caught) as Error).message).toBe('CANCELED')
      // 何も走っていない機体の応答は誰の待ちにも当たらない
      await reply(dev, 'VEIN CANCELED IDLE\n')
      expect(vein.hasPendingRequest()).toBe(false)
    })

    it('★ AUTO の世代を進めない (VEIN AUTO ON の応答を待つ間に送っても AUTO は有効のまま)。AUTO の照合の ERR CANCELED は reason CANCELED', async () => {
      vi.spyOn(console, 'info').mockImplementation(() => {})
      const dev = createMockPort()
      await connectCancelable(dev)
      const on = vein.auto.on(120)
      await vi.advanceTimersByTimeAsync(0)
      expect(vein.cancelIdentify()).toBe(true)
      await reply(dev, 'OK VEIN AUTO ON 120\n')
      await expect(on).resolves.toBe(true)
      expect(vein.auto.remainingMs()).toBe(120_000)
      const listener = vi.fn()
      vein.auto.onResult(listener)
      await reply(dev, 'EVT VEIN AUTO ERR CANCELED\n')
      expect(listener).toHaveBeenCalledWith({ kind: 'error', reason: 'CANCELED' })
    })

    it('★ CAPS の無い古いファーム・未接続・書き込みの錠の間は送らない', async () => {
      await load()
      expect(vein.cancelIdentify()).toBe(false)
      const dev = createMockPort()
      await connectDevice(dev)
      expect(vein.deviceInfo.value?.caps).toBeUndefined()
      const before = dev.writes.length
      expect(vein.cancelIdentify()).toBe(false)
      const dev2 = createMockPort()
      vein.disconnect()
      await connectCancelable(dev2)
      vein.ota.begin()
      expect(vein.cancelIdentify()).toBe(false)
      vein.ota.end()
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.length).toBe(before)
      expect(dev2.writes).not.toContain('VEIN CANCEL\n')
    })
  })

  describe('syncReadStudy (VEIN SYNC READ <id> STUDY)', () => {
    it('★ VEIN SYNC READ <id> STUDY を送り、VEIN RECORD の行を END まで集めて 1 つの記録にする', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      const p = vein.syncReadStudy(12)
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe('VEIN SYNC READ 12 STUDY\n')
      await reply(dev, 'VEIN RECORD 13 0 FFFF\nVEIN RECORD 12 2 dead\nEVT NFC_READY VEIN RECORD 12 0 DEED\nVEIN RECORD 12 END 4\n')
      await expect(p).resolves.toEqual(new Uint8Array([0xDE, 0xED, 0xDE, 0xAD]))
    })

    it('★ 口を持たない古いファーム (ERR VEIN: SYNC …) は null。このページの間は以後送らない', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      const p = vein.syncReadStudy(12)
      await vi.advanceTimersByTimeAsync(0)
      await reply(dev, 'ERR VEIN: SYNC は WRITE / CLEAR / INFO です\n')
      await expect(p).resolves.toBeNull()
      const before = dev.writes.length
      await expect(vein.syncReadStudy(12)).resolves.toBeNull()
      expect(dev.writes.length).toBe(before)
    })

    it('★ 機体をつなぎ直したら (ファームを書き換えたかもしれない) もう一度送る (Refs ippoan/alc-app#813)', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      const p = vein.syncReadStudy(12)
      await vi.advanceTimersByTimeAsync(0)
      await reply(dev, 'ERR VEIN: SYNC は WRITE / CLEAR / INFO です\n')
      await expect(p).resolves.toBeNull()
      await vein.disconnect()
      dev.emit('DEVICE timecard VER=0.2.0\n')
      expect(await connect()).toBe(true)
      await vi.advanceTimersByTimeAsync(0)
      dev.emit('OMRON BP=0\n')
      await vi.advanceTimersByTimeAsync(0)
      const again = vein.syncReadStudy(12)
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe('VEIN SYNC READ 12 STUDY\n')
      await reply(dev, 'VEIN RECORD 12 0 01\nVEIN RECORD 12 END 1\n')
      await expect(again).resolves.toEqual(new Uint8Array([1]))
    })

    it('ほかの失敗は reason のまま投げ、壊れた行は RECORD_BROKEN', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      const ng = vein.syncReadStudy(12)
      const a1 = expect(ng).rejects.toThrow(/^RC=01$/)
      await reply(dev, 'ERR VEIN RC=01\n')
      await a1
      const broken = vein.syncReadStudy(12)
      const a2 = expect(broken).rejects.toThrow(mod.VEIN_RECORD_BROKEN)
      await reply(dev, 'VEIN RECORD 12 0 ZZ\nVEIN RECORD 12 END 1\n')
      await a2
      // 失敗の後も口は持っているとみなし、次も送る
      const again = vein.syncReadStudy(12)
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe('VEIN SYNC READ 12 STUDY\n')
      await reply(dev, 'VEIN RECORD 12 0 01\nVEIN RECORD 12 END 1\n')
      await expect(again).resolves.toEqual(new Uint8Array([1]))
    })
  })

  describe('syncWriteStudy (VEIN SYNC WRITE <id> STUDY、ippoan/alc-app-s3#382)', () => {
    it('★ ID の直後に STUDY を挟んで syncWrite と同じ送り方で書き、STUDY END で書かせて true', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      const study = new Uint8Array(200).map((_, i) => i)
      const p = vein.syncWriteStudy(10, study)
      await vi.advanceTimersByTimeAsync(0)
      const first = dev.writes.at(-1)!
      expect(first.startsWith('VEIN SYNC WRITE 10 STUDY 0 000102')).toBe(true)
      expect(first.length).toBe('VEIN SYNC WRITE 10 STUDY 0 '.length + 192 * 2 + 1)
      await reply(dev, 'VEIN SYNC WRITE 10 192\n')
      expect(dev.writes.at(-1)).toBe('VEIN SYNC WRITE 10 STUDY 192 C0C1C2C3C4C5C6C7\n')
      await reply(dev, 'VEIN SYNC WRITE 10 200\n')
      expect(dev.writes.at(-1)).toBe('VEIN SYNC WRITE 10 STUDY END\n')
      await reply(dev, 'VEIN SYNC WRITTEN 10 200\n')
      await expect(p).resolves.toBe(true)
    })

    it('★ 口を持たない古いファーム (ERR VEIN: SYNC …) は false。つなぎ直すまで以後送らず、つなぎ直したら送る', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      const p = vein.syncWriteStudy(12, new Uint8Array([1]))
      await vi.advanceTimersByTimeAsync(0)
      await reply(dev, 'ERR VEIN: SYNC は WRITE / CLEAR / INFO です\n')
      await expect(p).resolves.toBe(false)
      const before = dev.writes.length
      await expect(vein.syncWriteStudy(12, new Uint8Array([1]))).resolves.toBe(false)
      expect(dev.writes.length).toBe(before)
      await vein.disconnect()
      dev.emit('DEVICE timecard VER=0.2.0\n')
      expect(await connect()).toBe(true)
      await vi.advanceTimersByTimeAsync(0)
      dev.emit('OMRON BP=0\n')
      await vi.advanceTimersByTimeAsync(0)
      const again = vein.syncWriteStudy(12, new Uint8Array([1]))
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe('VEIN SYNC WRITE 12 STUDY 0 01\n')
      await reply(dev, 'VEIN SYNC WRITE 12 1\n')
      await reply(dev, 'VEIN SYNC WRITTEN 12 1\n')
      await expect(again).resolves.toBe(true)
    })

    it('ほかの失敗 (WRITE_TOO_BIG・offset の食い違い) は reason のまま投げ、口は持っているとみなす', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      const p1 = vein.syncWriteStudy(10, new Uint8Array([1, 2]))
      const a1 = expect(p1).rejects.toThrow(/^WRITE_TOO_BIG$/)
      await reply(dev, 'ERR VEIN WRITE_TOO_BIG\n')
      await a1
      const p2 = vein.syncWriteStudy(10, new Uint8Array([1, 2]))
      const a2 = expect(p2).rejects.toThrow('WRITE_SEQ')
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe('VEIN SYNC WRITE 10 STUDY 0 0102\n')
      await reply(dev, 'VEIN SYNC WRITE 10 1\n')
      await a2
    })
  })

  describe('syncWrite / syncClear', () => {
    it('192 バイトずつ送って応答を待ち、END で書かせる', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      const record = new Uint8Array(200).map((_, i) => i)
      const p = vein.syncWrite(10, record)
      await vi.advanceTimersByTimeAsync(0)
      const first = dev.writes.at(-1)!
      expect(first.startsWith('VEIN SYNC WRITE 10 0 000102')).toBe(true)
      expect(first.length).toBe('VEIN SYNC WRITE 10 0 '.length + 192 * 2 + 1)
      await reply(dev, 'VEIN SYNC WRITE 10 192\n')
      expect(dev.writes.at(-1)).toBe('VEIN SYNC WRITE 10 192 C0C1C2C3C4C5C6C7\n')
      await reply(dev, 'VEIN SYNC WRITE 10 200\n')
      expect(dev.writes.at(-1)).toBe('VEIN SYNC WRITE 10 END\n')
      await reply(dev, 'VEIN SYNC WRITTEN 10 200\n')
      await expect(p).resolves.toBeUndefined()
    })

    it('次の offset が合わなければ WRITE_SEQ、機体の失敗は reason のまま', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      const p1 = vein.syncWrite(10, new Uint8Array([1, 2]))
      const a1 = expect(p1).rejects.toThrow('WRITE_SEQ')
      await reply(dev, 'VEIN SYNC WRITE 10 1\n')
      await a1

      const p2 = vein.syncWrite(10, new Uint8Array([1, 2]))
      const a2 = expect(p2).rejects.toThrow(/^WRITE_HEADER$/)
      await reply(dev, 'VEIN SYNC WRITE 10 2\n')
      await reply(dev, 'ERR VEIN WRITE_HEADER\n')
      await a2
    })

    it('syncClear は VEIN SYNC CLEARED <id> で成功、失敗は reason', async () => {
      const dev = createMockPort()
      await connectDevice(dev)
      const ok = vein.syncClear(42)
      await vi.advanceTimersByTimeAsync(0)
      expect(dev.writes.at(-1)).toBe('VEIN SYNC CLEAR 42\n')
      await reply(dev, 'VEIN SYNC CLEARED 42\n')
      await expect(ok).resolves.toBeUndefined()

      const ng = vein.syncClear(42)
      const assertion = expect(ng).rejects.toThrow(/^RC=01$/)
      await reply(dev, 'ERR VEIN RC=01\n')
      await assertion
    })
  })
})
