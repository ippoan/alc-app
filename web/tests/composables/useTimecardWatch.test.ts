import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { withSetup } from '../helpers/with-setup'

/**
 * 打刻更新の購読 (Refs ippoan/alc-app-s3#134)。
 *
 * ここで固定したい不変条件は 3 つ:
 *   - `onopen` で無条件に 1 回引き直す (切断中の打刻は合図が来ない)
 *   - WS が繋がっていない間だけポーリングする (繋がったら止める = 二重取得しない)
 *   - トークンが無くても壊れない (未ペアリングのキオスク)
 */

let wsInstances: MockWebSocket[] = []

class MockWebSocket {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSED = 3

  readyState = MockWebSocket.CONNECTING
  url: string
  protocols: string | string[] | undefined
  sent: string[] = []
  onopen: ((event: Event) => void) | null = null
  onclose: ((event: CloseEvent) => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null

  constructor(url: string, protocols?: string | string[]) {
    this.url = url
    this.protocols = protocols
    wsInstances.push(this)
  }

  open() {
    this.readyState = MockWebSocket.OPEN
    this.onopen?.(new Event('open'))
  }

  send(data: string) {
    this.sent.push(data)
  }

  close() {
    this.readyState = MockWebSocket.CLOSED
    this.onclose?.(new CloseEvent('close'))
  }

  message(data: string) {
    this.onmessage?.(new MessageEvent('message', { data }))
  }
}

function lastWs(): MockWebSocket {
  return wsInstances[wsInstances.length - 1]!
}

const envMock = vi.hoisted(() => ({ isClient: true }))
vi.mock('~/utils/env', () => envMock)

type Mod = typeof import('~/composables/useTimecardWatch')

/** 既定の runtime config (nuxt.config.ts) から組まれる購読 URL。 */
const WATCH_URL = 'wss://alc-recorder.ippoan.org/watch-timecard'

describe('useTimecardWatch', () => {
  let mod: Mod
  let originalWebSocket: typeof WebSocket

  beforeEach(async () => {
    wsInstances = []
    envMock.isClient = true
    originalWebSocket = globalThis.WebSocket
    vi.stubGlobal('WebSocket', MockWebSocket)
    vi.useFakeTimers()
    vi.resetModules()
    mod = await import('~/composables/useTimecardWatch')
  })

  afterEach(() => {
    vi.stubGlobal('WebSocket', originalWebSocket)
    vi.useRealTimers()
  })

  function make(overrides: Partial<Parameters<Mod['useTimecardWatch']>[0]> = {}) {
    const onChange = vi.fn()
    const watch = mod.useTimecardWatch({
      getToken: () => 'jwt-1',
      onChange,
      ...overrides,
    })
    return { watch, onChange }
  }

  describe('toTimecardWatchUrl', () => {
    it('https → wss、末尾スラッシュは落とす', () => {
      expect(mod.toTimecardWatchUrl('https://rec.example.com')).toBe('wss://rec.example.com/watch-timecard')
      expect(mod.toTimecardWatchUrl('https://rec.example.com/')).toBe('wss://rec.example.com/watch-timecard')
      expect(mod.toTimecardWatchUrl('https://rec.example.com', '/watch-firmware')).toBe('wss://rec.example.com/watch-firmware')
      expect(mod.toTimecardWatchUrl('http://localhost:8788')).toBe('ws://localhost:8788/watch-timecard')
    })

    it('未設定 (空文字 / スラッシュだけ) なら空文字', () => {
      expect(mod.toTimecardWatchUrl('')).toBe('')
      expect(mod.toTimecardWatchUrl('/')).toBe('')
    })
  })

  it('トークンを Sec-WebSocket-Protocol の 2 つ目に載せて繋ぐ', async () => {
    const { watch } = make()
    await watch.connect()
    expect(lastWs().url).toBe(WATCH_URL)
    expect(lastWs().protocols).toEqual(['alc.timecard.v1', 'jwt-1'])
    expect(watch.isConnected.value).toBe(false)
    lastWs().open()
    expect(watch.isConnected.value).toBe(true)
  })

  it('★ onopen で無条件に 1 回引き直す (切断中の打刻を取りこぼさない)', async () => {
    const { watch, onChange } = make()
    await watch.connect()
    expect(onChange).not.toHaveBeenCalled()
    lastWs().open()
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  it('timecard_punch を受けたら引き直す。他の type / 非 JSON は無視する', async () => {
    const { watch, onChange } = make()
    await watch.connect()
    lastWs().open()
    onChange.mockClear()

    lastWs().message(JSON.stringify({ type: 'timecard_punch' }))
    expect(onChange).toHaveBeenCalledTimes(1)

    lastWs().message(JSON.stringify({ type: 'pong' }))
    lastWs().message('not-json')
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  it('★ 繋がっている間はポーリングしない / 切れたら再開する', async () => {
    const { watch, onChange } = make()
    await watch.connect()
    // 接続前はポーリングが回る
    await vi.advanceTimersByTimeAsync(30_000)
    expect(onChange).toHaveBeenCalledTimes(1)

    lastWs().open()
    onChange.mockClear()
    // 接続中は WS だけ (ポーリングは止まっている)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(onChange).not.toHaveBeenCalled()

    lastWs().close()
    onChange.mockClear()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  it('接続中は keepalive の ping を送る (DO の auto-response と完全一致する文字列)', async () => {
    // ずれると購読 WS が「上りを送った」と見なされて 1011 で切られる
    const { watch } = make()
    await watch.connect()
    const sock = lastWs()
    sock.open()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(sock.sent).toEqual(['{"type":"ping"}'])
  })

  it('切断されたら再接続する (待ち時間は 2 倍ずつ伸びる)', async () => {
    const { watch } = make()
    await watch.connect()
    lastWs().open()
    lastWs().close()
    expect(wsInstances.length).toBe(1)

    await vi.advanceTimersByTimeAsync(3_000)
    expect(wsInstances.length).toBe(2)

    // 2 本目も繋がる前に落ちると、次は 6 秒後
    lastWs().close()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(wsInstances.length).toBe(2)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(wsInstances.length).toBe(3)

    // 繋がったら待ち時間は初期値に戻る
    lastWs().open()
    lastWs().close()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(wsInstances.length).toBe(4)
  })

  it('★ トークンが無ければ WS を張らず、ポーリングだけで動く (未ペアリングのキオスク)', async () => {
    const { watch, onChange } = make({ getToken: () => null })
    await watch.connect()
    expect(wsInstances.length).toBe(0)
    expect(watch.isConnected.value).toBe(false)

    await vi.advanceTimersByTimeAsync(30_000)
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  it('トークン取得が失敗 (reject) しても落ちない', async () => {
    const { watch } = make({ getToken: () => Promise.reject(new Error('mint failed')) })
    await expect(watch.connect()).resolves.toBeUndefined()
    expect(wsInstances.length).toBe(0)
  })

  it('後からトークンが取れれば再接続で繋がる (ペアリングは後からされることがある)', async () => {
    let token: string | null = null
    const { watch } = make({ getToken: () => token })
    await watch.connect()
    expect(wsInstances.length).toBe(0)

    token = 'jwt-late'
    await vi.advanceTimersByTimeAsync(3_000)
    expect(wsInstances.length).toBe(1)
    expect(lastWs().protocols).toEqual(['alc.timecard.v1', 'jwt-late'])
  })

  it('WebSocket の生成が例外を投げても落ちず、再接続に回る', async () => {
    vi.stubGlobal('WebSocket', class { constructor() { throw new Error('blocked') } })
    const { watch } = make()
    await watch.connect()
    expect(watch.isConnected.value).toBe(false)

    vi.stubGlobal('WebSocket', MockWebSocket)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(wsInstances.length).toBe(1)
  })

  it('二重に connect しても WS は 1 本 (ポーリングも 1 本)', async () => {
    let resolveToken: (v: string) => void = () => {}
    const { watch, onChange } = make({
      getToken: () => new Promise<string>((r) => { resolveToken = r }),
    })
    // token 待ちの最中にもう 1 回呼ぶ
    const first = watch.connect()
    const second = watch.connect()
    resolveToken('jwt-1')
    await first
    await second
    expect(wsInstances.length).toBe(1)

    // 接続済みで呼んでも増えない
    lastWs().open()
    await watch.connect()
    expect(wsInstances.length).toBe(1)

    onChange.mockClear()
    lastWs().close()
    await vi.advanceTimersByTimeAsync(30_000)
    // ポーリングが二重に回っていれば 2 回以上呼ばれる
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  it('トークンが無いまま connect を繰り返しても再接続タイマーは 1 本', async () => {
    const { watch } = make({ getToken: () => null })
    await watch.connect()
    await watch.connect()
    await vi.advanceTimersByTimeAsync(3_000)
    // 予約が二重なら 2 本張られる
    expect(wsInstances.length).toBe(0)
  })

  it('stop() で WS もポーリングも再接続も止まる', async () => {
    const { watch, onChange } = make()
    await watch.connect()
    lastWs().open()
    onChange.mockClear()

    watch.stop()
    expect(watch.isConnected.value).toBe(false)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(onChange).not.toHaveBeenCalled()
    expect(wsInstances.length).toBe(1)
  })

  it('stop() 後の connect は何もしない (WS を張らない)', async () => {
    const { watch } = make()
    watch.stop()
    await watch.connect()
    expect(wsInstances.length).toBe(0)
  })

  it('再接続待ちの最中に stop() しても再接続しない', async () => {
    const { watch } = make({ getToken: () => null })
    await watch.connect()
    watch.stop()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(wsInstances.length).toBe(0)
  })

  it('token 待ちの最中に stop() されたら WS を張らない', async () => {
    let resolveToken: (v: string) => void = () => {}
    const { watch } = make({
      getToken: () => new Promise<string>((r) => { resolveToken = r }),
    })
    const pending = watch.connect()
    watch.stop()
    resolveToken('jwt-1')
    await pending
    expect(wsInstances.length).toBe(0)
  })

  it('SSR (client でない) では何もしない', async () => {
    envMock.isClient = false
    const { watch, onChange } = make()
    await watch.connect()
    expect(wsInstances.length).toBe(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('unmount で購読を止める', async () => {
    const onChange = vi.fn()
    const [watch, app] = withSetup(() =>
      mod.useTimecardWatch({ getToken: () => 'jwt-1', onChange }),
    )
    await watch.connect()
    lastWs().open()
    onChange.mockClear()

    app.unmount()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(onChange).not.toHaveBeenCalled()
  })

  // ---------- シリアル OTA の合図 (Refs ippoan/alc-app-s3#279) ----------

  describe('serial_ota', () => {
    it('serial_ota を受けたら target の語だけを onSerialOta に渡す (打刻の引き直しはしない)', async () => {
      const onSerialOta = vi.fn()
      const { watch, onChange } = make({ onSerialOta })
      await watch.connect()
      lastWs().open()
      onChange.mockClear()

      lastWs().message(JSON.stringify({ type: 'serial_ota', target: 'timecard-station', url: 'https://evil.example/x.bin' }))
      expect(onSerialOta).toHaveBeenCalledTimes(1)
      expect(onSerialOta).toHaveBeenCalledWith('timecard-station', undefined)
      expect(onChange).not.toHaveBeenCalled()
    })

    it('target が文字列でない serial_ota は無視する', async () => {
      const onSerialOta = vi.fn()
      const { watch } = make({ onSerialOta })
      await watch.connect()
      lastWs().open()

      lastWs().message(JSON.stringify({ type: 'serial_ota' }))
      lastWs().message(JSON.stringify({ type: 'serial_ota', target: 1 }))
      expect(onSerialOta).not.toHaveBeenCalled()
    })

    it('device_id が在る合図は、2 つ目の引数で渡す (Refs ippoan/alc-app#403)', async () => {
      const onSerialOta = vi.fn()
      const { watch } = make({ onSerialOta })
      await watch.connect()
      lastWs().open()

      lastWs().message(JSON.stringify({ type: 'serial_ota', target: 'cores3', device_id: 'test-device-1' }))
      expect(onSerialOta).toHaveBeenCalledTimes(1)
      expect(onSerialOta).toHaveBeenCalledWith('cores3', 'test-device-1')
    })

    it.each([
      ['数値', 1],
      ['null', null],
    ])('device_id が文字列でない (%s) なら undefined を渡す', async (_label, deviceId) => {
      const onSerialOta = vi.fn()
      const { watch } = make({ onSerialOta })
      await watch.connect()
      lastWs().open()

      lastWs().message(JSON.stringify({ type: 'serial_ota', target: 'cores3', device_id: deviceId }))
      expect(onSerialOta).toHaveBeenCalledTimes(1)
      expect(onSerialOta).toHaveBeenCalledWith('cores3', undefined)
    })

    it('onSerialOta を渡していなければ serial_ota は従来どおり無視する', async () => {
      const { watch, onChange } = make()
      await watch.connect()
      lastWs().open()
      onChange.mockClear()

      expect(() => lastWs().message(JSON.stringify({ type: 'serial_ota', target: 'timecard-station' }))).not.toThrow()
      expect(onChange).not.toHaveBeenCalled()
    })
  })

  // ---------- 指静脈の対応表の合図 (Refs ippoan/alc-app#436) ----------

  describe('vein_list', () => {
    it('vein_list_request / vein_list_updated をそれぞれの口に渡す (打刻の引き直しはしない)', async () => {
      const onVeinListRequest = vi.fn()
      const onVeinListUpdated = vi.fn()
      const { watch, onChange } = make({ onVeinListRequest, onVeinListUpdated })
      await watch.connect()
      lastWs().open()
      onChange.mockClear()

      lastWs().message(JSON.stringify({ type: 'vein_list_request' }))
      expect(onVeinListRequest).toHaveBeenCalledTimes(1)
      expect(onVeinListUpdated).not.toHaveBeenCalled()
      lastWs().message(JSON.stringify({ type: 'vein_list_updated' }))
      expect(onVeinListUpdated).toHaveBeenCalledTimes(1)
      expect(onChange).not.toHaveBeenCalled()
    })

    it('口を渡していなければ無視する', async () => {
      const { watch } = make()
      await watch.connect()
      lastWs().open()
      expect(() => lastWs().message(JSON.stringify({ type: 'vein_list_request' }))).not.toThrow()
      expect(() => lastWs().message(JSON.stringify({ type: 'vein_list_updated' }))).not.toThrow()
      expect(() => lastWs().message(JSON.stringify({ type: 'kiosk_command', id: 'c1' }))).not.toThrow()
    })

    it('firmware_published (ファームの配信) は target を受け手に渡す。target が無ければ無視', async () => {
      const onFirmwarePublished = vi.fn()
      const { watch } = make({ onFirmwarePublished })
      await watch.connect()
      lastWs().open()
      lastWs().message(JSON.stringify({ type: 'firmware_published', target: 'timecard-station' }))
      lastWs().message(JSON.stringify({ type: 'firmware_published' }))
      expect(onFirmwarePublished.mock.calls).toEqual([['timecard-station']])
    })

    it('kiosk_command (開発用の遠隔操作) はフレームごと受け手に渡す', async () => {
      const onKioskCommand = vi.fn()
      const { watch, onChange } = make({ onKioskCommand })
      await watch.connect()
      lastWs().open()
      onChange.mockClear()
      const frame = { type: 'kiosk_command', id: 'c1', device_id: 'k', op: 'hello', args: {} }
      lastWs().message(JSON.stringify(frame))
      expect(onKioskCommand).toHaveBeenCalledWith(frame)
      expect(onChange).not.toHaveBeenCalled()
    })
  })

  describe('send (席の警報の合図。Refs ippoan/alc-app#1340)', () => {
    it('★ つながっているときだけ送る。閉じている間の分は捨て、つながっても送り直さない', async () => {
      const { watch } = make()
      const frame = { type: 'seat_alarm', active: true }
      watch.send(frame)
      await watch.connect()
      const first = lastWs()
      watch.send(frame)
      expect(first.sent).toEqual([])
      first.open()
      expect(first.sent).toEqual([])
      watch.send(frame)
      expect(first.sent).toEqual([JSON.stringify(frame)])
      first.close()
      watch.send(frame)
      await vi.advanceTimersByTimeAsync(3_000)
      expect(lastWs()).not.toBe(first)
      lastWs().open()
      expect(first.sent).toHaveLength(1)
      expect(lastWs().sent).toEqual([])
      watch.stop()
      watch.send(frame)
      expect(lastWs().sent).toEqual([])
    })
  })

  // ---------- onChange 無し (打刻一覧を持たない TenkoKiosk) ----------

  describe('onChange を渡さない', () => {
    it('切断中もポーリングしない / onopen と timecard_punch でも落ちない', async () => {
      const onSerialOta = vi.fn()
      const watch = mod.useTimecardWatch({ getToken: () => 'jwt-1', onSerialOta })
      await watch.connect()
      // 繋がる前 (未接続のあいだ) もポーリングのタイマーを立てない
      expect(vi.getTimerCount()).toBe(0)

      lastWs().open()
      expect(watch.isConnected.value).toBe(true)
      expect(() => lastWs().message(JSON.stringify({ type: 'timecard_punch' }))).not.toThrow()

      // 切れても再接続の予約だけ (ポーリングは回さない)
      lastWs().close()
      expect(vi.getTimerCount()).toBe(1)
      await vi.advanceTimersByTimeAsync(3_000)
      expect(wsInstances).toHaveLength(2)

      lastWs().open()
      lastWs().message(JSON.stringify({ type: 'serial_ota', target: 'timecard-station' }))
      expect(onSerialOta).toHaveBeenCalledWith('timecard-station', undefined)
      watch.stop()
    })
  })
})
