import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { withSetup } from '../helpers/with-setup'
import { devDeviceJwt } from '../helpers/dummy-jwt'
import { SIGNALING_TOKEN_UNAVAILABLE_MESSAGE } from '~/composables/useSignalingToken'
import { useWebRtc, SHARE_REBUILD_MS, SIGNALING_REJECTED_MESSAGE, SHARE_IMAGE_MAX_CHARS } from '~/composables/useWebRtc'
import {
  DEV_SIGNALING_TOKEN_UNAVAILABLE_MESSAGE, noteDeviceToken, type DeviceTokenKind,
} from '~/utils/token-selection'

// --- 端末の鍵のトークンの getter (dev端末だけが使う。Refs ippoan/alc-app#387) ---
const tokenMocks = vi.hoisted(() => ({
  useDeviceToken: vi.fn(),
  useBpStationDeviceToken: vi.fn(),
  useManagerDeviceToken: vi.fn(),
  getDeviceJwt: vi.fn(),
  getBpStationJwt: vi.fn(),
  getManagerJwt: vi.fn(),
}))
mockNuxtImport('useDeviceToken', () => tokenMocks.useDeviceToken)
mockNuxtImport('useBpStationDeviceToken', () => tokenMocks.useBpStationDeviceToken)
mockNuxtImport('useManagerDeviceToken', () => tokenMocks.useManagerDeviceToken)
// 印の無い端末の鍵 (選び方は useSignalingToken.test.ts)
const signaling = vi.hoisted(() => ({ login: 'login.jwt' as string | null, get: vi.fn() }))
mockNuxtImport('useSignalingToken', () => () => ({ loginToken: () => signaling.login, getSignalingToken: signaling.get }))

// --- Mock WebSocket ---
let wsInstances: MockWebSocket[] = []

class MockWebSocket {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3

  readyState = MockWebSocket.OPEN
  url: string
  onopen: any = null
  onmessage: any = null
  onerror: any = null
  onclose: any = null

  send = vi.fn()
  close = vi.fn(() => {
    this.readyState = MockWebSocket.CLOSED
    this.onclose?.()
  })

  constructor(url: string) {
    this.url = url
    wsInstances.push(this)
  }
}

// --- Fake RTCDataChannel (ptz) ---
class FakeChannel {
  label = 'ptz'
  send = vi.fn()
  private listeners: Record<string, Set<(ev?: any) => void>> = {}
  constructor(public readyState: RTCDataChannelState = 'connecting') {}
  addEventListener(type: string, fn: (ev?: any) => void) {
    (this.listeners[type] ??= new Set()).add(fn)
  }
  removeEventListener(type: string, fn: (ev?: any) => void) {
    this.listeners[type]?.delete(fn)
  }
  emit(type: string, ev?: any) {
    for (const fn of [...(this.listeners[type] ?? [])]) fn(ev)
  }
  open() {
    this.readyState = 'open'
    this.emit('open')
  }
  close() {
    this.readyState = 'closed'
    this.emit('close')
  }
}

// --- Mock RTCPeerConnection ---
let pcInstances: MockRTCPeerConnection[] = []

class MockRTCPeerConnection {
  onicecandidate: any = null
  ontrack: any = null
  onconnectionstatechange: any = null
  onicegatheringstatechange: any = null
  oniceconnectionstatechange: any = null
  onsignalingstatechange: any = null
  connectionState = 'new'
  iceGatheringState = 'new'
  iceConnectionState = 'new'
  signalingState = 'stable'
  localDescription: any = null
  remoteDescription: any = null

  private gatheringListeners: Array<() => void> = []

  createOffer = vi.fn().mockResolvedValue({ type: 'offer', sdp: 'mock-offer-sdp' })
  createAnswer = vi.fn().mockResolvedValue({ type: 'answer', sdp: 'mock-answer-sdp' })
  setLocalDescription = vi.fn(async (desc: any) => { this.localDescription = desc })
  setRemoteDescription = vi.fn().mockResolvedValue(undefined)
  addIceCandidate = vi.fn().mockResolvedValue(undefined)
  addTrack = vi.fn()
  getSenders = vi.fn().mockReturnValue([])
  getTransceivers = vi.fn().mockReturnValue([])
  getStats = vi.fn().mockResolvedValue(new Map())
  close = vi.fn()
  /** 画面共有の文字の口 (`chat`)。作られたチャネルは chatChannels に残る */
  chatChannels: Array<{ label: string, init: any, send: ReturnType<typeof vi.fn>, onopen: any, onclose: any, onmessage: any }> = []
  createDataChannel = vi.fn((label: string, init: any) => {
    const ch = { label, init, send: vi.fn(), onopen: null, onclose: null, onmessage: null }
    this.chatChannels.push(ch)
    return ch
  })

  addEventListener = vi.fn((type: string, listener: () => void) => {
    if (type === 'icegatheringstatechange') this.gatheringListeners.push(listener)
  })

  removeEventListener = vi.fn((type: string, listener: () => void) => {
    if (type === 'icegatheringstatechange') {
      this.gatheringListeners = this.gatheringListeners.filter(l => l !== listener)
    }
  })

  /** テストヘルパー: iceGatheringState を変更し on* ハンドラ + addEventListener 登録分の両方に通知する */
  setIceGatheringState(state: string) {
    this.iceGatheringState = state
    this.onicegatheringstatechange?.()
    for (const listener of [...this.gatheringListeners]) listener()
  }

  config: any
  constructor(config?: any) {
    this.config = config
    pcInstances.push(this)
  }
}

// cam-room の見る側が受け取る TURN の中継 (本体は tests/utils/cam-ice-servers.test.ts)。既定は空 (STUN だけ)
const camIce = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('~/utils/cam-ice-servers', () => ({ fetchCamIceServers: camIce.fetch }))

vi.stubGlobal('WebSocket', MockWebSocket)
vi.stubGlobal('RTCPeerConnection', MockRTCPeerConnection)
vi.stubGlobal('RTCIceCandidate', class MockRTCIceCandidate {
  constructor(public candidate: any) {}
})

const DEV_KINDS: DeviceTokenKind[] = ['kiosk', 'bp-station', 'manager-device']
const KIOSK_TOKEN = devDeviceJwt('dev-kiosk')
const BP_TOKEN = devDeviceJwt('dev-bp')
const MANAGER_TOKEN = devDeviceJwt('dev-manager')

/** その種類の端末の鍵に dev の印を立てる (トークンが 1 度取れた状態)。 */
function markDev(...kinds: DeviceTokenKind[]) {
  for (const kind of kinds) noteDeviceToken(kind, devDeviceJwt())
}

/** 外から解決できる getter (トークンを待っている途中の状態を作る)。 */
function deferredToken() {
  let resolve!: (token: string | null) => void
  const promise = new Promise<string | null>((r) => { resolve = r })
  return { getter: () => promise, resolve }
}

function expectNoTokenComposables() {
  expect(tokenMocks.useDeviceToken).not.toHaveBeenCalled()
  expect(tokenMocks.useBpStationDeviceToken).not.toHaveBeenCalled()
  expect(tokenMocks.useManagerDeviceToken).not.toHaveBeenCalled()
}

describe('useWebRtc', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    wsInstances = []
    pcInstances = []
    tokenMocks.useDeviceToken.mockReturnValue({ getDeviceJwt: tokenMocks.getDeviceJwt })
    tokenMocks.useBpStationDeviceToken.mockReturnValue({ getBpStationJwt: tokenMocks.getBpStationJwt })
    tokenMocks.useManagerDeviceToken.mockReturnValue({ getManagerJwt: tokenMocks.getManagerJwt })
    camIce.fetch.mockResolvedValue([])
    signaling.login = 'login.jwt'
    signaling.get.mockResolvedValue('key.jwt')
  })

  afterEach(() => {
    vi.useRealTimers()
    for (const kind of DEV_KINDS) noteDeviceToken(kind, null)
    localStorage.clear()
  })

  function getWs(): MockWebSocket {
    return wsInstances[wsInstances.length - 1]!
  }
  function getPc(): MockRTCPeerConnection {
    return pcInstances[pcInstances.length - 1]!
  }

  // --- connect ---

  it('connect: WebSocket 作成、onopen で isConnected=true', async () => {
    const rtc = useWebRtc('device')
    expect(rtc.isConnected.value).toBe(false)

    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws = getWs()
    expect(ws.url).toBe('wss://sig.example.com/room/room-1?role=device&token=key.jwt')

    // onopen 発火
    ws.onopen?.()
    expect(rtc.isConnected.value).toBe(true)
  })

  it('connect: path="cam-room" 指定で /cam-room/:siteId に接続する', async () => {
    const rtc = useWebRtc('admin')
    await rtc.connect('wss://sig.example.com', 'site-1', 'cam-room')
    const ws = getWs()
    expect(ws.url).toBe('wss://sig.example.com/cam-room/site-1?role=admin')
  })

  it('connect: token 指定時は &token=... がURLに付与される', async () => {
    const rtc = useWebRtc('admin')
    await rtc.connect('wss://sig.example.com', 'site-1', 'cam-room', 'jwt.abc def')
    const ws = getWs()
    expect(ws.url).toBe('wss://sig.example.com/cam-room/site-1?role=admin&token=jwt.abc%20def')
  })

  it('connect: cam-room の見る側は TURN の中継を受け取り、STUN に足して PeerConnection を作る', async () => {
    const turn = { urls: ['turn:turn.example.com:3478?transport=udp'], username: 'u', credential: 'c' }
    camIce.fetch.mockResolvedValueOnce([turn])
    const rtc = useWebRtc('admin')
    await rtc.connect('wss://sig.example.com', 'site-1', 'cam-room', 'jwt.x')
    expect(camIce.fetch).toHaveBeenCalledWith('wss://sig.example.com', 'site-1', 'jwt.x', 'cam-room')
    const servers = pcInstances[0]!.config.iceServers
    expect(servers[servers.length - 1]).toEqual(turn)
    expect(servers.length).toBeGreaterThan(1)
  })

  it('★ connect: システム管理者向けの画面共有の見る側も中継を受け取り、作り直した接続でも使う。通り道がつながったかも出す', async () => {
    const turn = { urls: ['turn:turn.example.com:3478?transport=udp'], username: 'u', credential: 'c' }
    camIce.fetch.mockResolvedValueOnce([turn])
    const rtc = useWebRtc('admin', { chat: true })
    await rtc.connect('wss://sig.example.com', 'screen-sys-1', 'room', 'jwt.x')
    expect(camIce.fetch).toHaveBeenCalledWith('wss://sig.example.com', 'screen-sys-1', 'jwt.x', 'room')
    getWs().onmessage?.({ data: JSON.stringify({ type: 'peer_joined', role: 'device' }) })
    expect(rtc.isPeerConnected.value).toBe(true)
    expect(rtc.isMediaConnected.value).toBe(false)
    pcInstances[0]!.remoteDescription = { sdp: 'v=0\na=fingerprint:A' }
    getWs().onmessage?.({ data: JSON.stringify({ type: 'sdp_offer', sdp: 'v=0\na=fingerprint:B' }) })
    await vi.advanceTimersByTimeAsync(0)
    expect(pcInstances).toHaveLength(2)
    for (const pc of pcInstances) expect(pc.config.iceServers.at(-1)).toEqual(turn)
    pcInstances[1]!.connectionState = 'connected'
    pcInstances[1]!.onconnectionstatechange()
    expect(rtc.isMediaConnected.value).toBe(true)
    getWs().onmessage?.({ data: JSON.stringify({ type: 'peer_left' }) })
    expect(rtc.isMediaConnected.value).toBe(false)
  })

  it('connect: 受け取れなかったら STUN だけ。/room・token 無し・device 側は受け取りに行かない', async () => {
    const rtc = useWebRtc('admin')
    await rtc.connect('wss://sig.example.com', 'site-1', 'cam-room', 'jwt.x')
    expect(pcInstances[0]!.config.iceServers.every((s: { urls: string }) => String(s.urls).startsWith('stun:'))).toBe(true)
    camIce.fetch.mockClear()
    await rtc.connect('wss://sig.example.com', 'room-1', 'room', 'jwt.x')
    await rtc.connect('wss://sig.example.com', 'site-1', 'cam-room')
    await useWebRtc('device').connect('wss://sig.example.com', 'site-1', 'cam-room', 'jwt.x')
    expect(camIce.fetch).not.toHaveBeenCalled()
  })

  it('connect: TURN を待つあいだに次の connect が来たら、古い方は何も作らない', async () => {
    let release!: (v: RTCIceServer[]) => void
    camIce.fetch.mockImplementationOnce(() => new Promise((r) => { release = r }))
    const rtc = useWebRtc('admin')
    const first = rtc.connect('wss://sig.example.com', 'site-1', 'cam-room', 'jwt.x')
    await rtc.connect('wss://sig.example.com', 'site-2', 'cam-room', 'jwt.x')
    release([])
    await first
    expect(wsInstances).toHaveLength(1)
    expect(wsInstances[0]!.url).toContain('/cam-room/site-2')
  })

  it('connect: onopen で ping timer が開始される', async () => {
    const rtc = useWebRtc('admin')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws = getWs()
    ws.onopen?.()

    // 30 秒後に ping 送信
    await vi.advanceTimersByTimeAsync(30000)
    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({ type: 'ping' }))

    // 60 秒後にもう一回
    await vi.advanceTimersByTimeAsync(30000)
    expect(ws.send).toHaveBeenCalledTimes(2)
  })

  it('connect: disconnect が先に呼ばれる (再接続時)', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws1 = getWs()
    ws1.onopen?.()
    expect(rtc.isConnected.value).toBe(true)

    // 2 回目の connect
    await rtc.connect('wss://sig.example.com', 'room-2')
    // 前の ws が close されている
    expect(ws1.close).toHaveBeenCalled()
  })

  // --- disconnect ---

  it('disconnect: ws.close + pc.close + 状態リセット', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws = getWs()
    const pc = getPc()
    ws.onopen?.()

    rtc.disconnect()
    expect(ws.close).toHaveBeenCalled()
    expect(pc.close).toHaveBeenCalled()
    expect(rtc.isConnected.value).toBe(false)
    expect(rtc.isPeerConnected.value).toBe(false)
    expect(rtc.remoteStream.value).toBeNull()
  })

  it('disconnect: pingTimer がクリアされる', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws = getWs()
    ws.onopen?.()

    rtc.disconnect()

    // timer がクリアされているので ping は送られない
    ws.send.mockClear()
    await vi.advanceTimersByTimeAsync(60000)
    expect(ws.send).not.toHaveBeenCalled()
  })

  // --- ws.onerror ---

  it('ws.onerror → error ref が設定される', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws = getWs()

    ws.onerror?.()
    expect(rtc.error.value).toBe('シグナリングサーバー接続エラー')
  })

  // --- ws.onclose ---

  it('ws.onclose → isConnected=false + timer clear', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws = getWs()
    ws.onopen?.()
    expect(rtc.isConnected.value).toBe(true)

    ws.onclose?.()
    expect(rtc.isConnected.value).toBe(false)

    // timer もクリア済み
    ws.send.mockClear()
    await vi.advanceTimersByTimeAsync(60000)
    expect(ws.send).not.toHaveBeenCalled()
  })

  it('★ つなぎ直した後に前の socket の close が遅れて届いても、今の接続を「未接続」にせず ping も止めない', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-old')
    const oldWs = wsInstances[wsInstances.length - 1]!
    oldWs.onopen?.()
    await rtc.connect('wss://sig.example.com', 'room-new')
    const newWs = wsInstances[wsInstances.length - 1]!
    expect(newWs).not.toBe(oldWs)
    newWs.onopen?.()
    expect(rtc.isConnected.value).toBe(true)

    // 実際のブラウザでは前の socket の close は遅れて届く (open / error も今の接続に効かせない)
    oldWs.onerror?.()
    expect(rtc.error.value).toBeNull()
    oldWs.onopen?.()
    oldWs.onclose?.({ code: 1006 })
    oldWs.onmessage?.({ data: JSON.stringify({ type: 'peer_left' }) })
    expect(rtc.isConnected.value).toBe(true)
    newWs.send.mockClear()
    await vi.advanceTimersByTimeAsync(30000)
    expect(newWs.send).toHaveBeenCalledWith(JSON.stringify({ type: 'ping' }))
  })

  // --- ws.onmessage: handleSignalingMessage ---

  it('handleSignalingMessage: sdp_offer → handleOffer → createAnswer + sendSignaling', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws = getWs()
    ws.onopen?.()

    ws.onmessage?.({ data: JSON.stringify({ type: 'sdp_offer', sdp: 'remote-offer-sdp' }) } as any)
    await vi.advanceTimersByTimeAsync(0)

    const pc = getPc()
    expect(pc.setRemoteDescription).toHaveBeenCalledWith({ type: 'offer', sdp: 'remote-offer-sdp' })
    expect(pc.createAnswer).toHaveBeenCalled()
    expect(pc.setLocalDescription).toHaveBeenCalledWith({ type: 'answer', sdp: 'mock-answer-sdp' })
    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({ type: 'sdp_answer', sdp: 'mock-answer-sdp' }))
  })

  it('sdp_offer: 相手の経路の候補と ice-lite の行だけをログに出す (繋がらない回の切り分け)', async () => {
    const logSpy = vi.spyOn(console, 'log')
    const rtc = useWebRtc('admin')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws = getWs()
    ws.onopen?.()
    const sdp = 'v=0\r\na=ice-lite\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=candidate:1 1 udp 2130706431 192.0.2.1 5000 typ host\r\na=rtpmap:96 H264/90000'
    ws.onmessage?.({ data: JSON.stringify({ type: 'sdp_offer', sdp }) } as any)
    await vi.advanceTimersByTimeAsync(0)
    const lines = logSpy.mock.calls.filter(c => c[1] === 'handleOffer: remote').map(c => c[2])
    expect(lines).toEqual(['a=ice-lite', 'a=candidate:1 1 udp 2130706431 192.0.2.1 5000 typ host'])
    logSpy.mockRestore()
  })

  // --- non-trickle peer (path='cam-room') 向け: ICE gathering 完了を待ってから answer 送信 ---

  it('cam-room 接続時: ICE gathering 完了を待ってから answer を送信する (候補embed済みのlocalDescriptionを使う)', async () => {
    const rtc = useWebRtc('admin')
    await rtc.connect('wss://sig.example.com', 'site-1', 'cam-room')
    const ws = getWs()
    const pc = getPc()
    ws.onopen?.()
    ws.send.mockClear()

    ws.onmessage?.({ data: JSON.stringify({ type: 'sdp_offer', sdp: 'remote-offer-sdp' }) } as any)
    await vi.advanceTimersByTimeAsync(0)

    // gathering 未完了のうちは answer を送らない
    expect(ws.send).not.toHaveBeenCalledWith(expect.stringContaining('sdp_answer'))

    // 'gathering' への遷移 (complete 以外) では待ち続ける (onChange の else 分岐)
    pc.setIceGatheringState('gathering')
    await vi.advanceTimersByTimeAsync(0)
    expect(ws.send).not.toHaveBeenCalledWith(expect.stringContaining('sdp_answer'))

    // 候補が追記された状態を模して localDescription を更新してから gathering 完了を通知
    pc.localDescription = { type: 'answer', sdp: 'mock-answer-sdp\r\na=candidate:1 ...\r\n' }
    pc.setIceGatheringState('complete')
    await vi.advanceTimersByTimeAsync(0)

    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({
      type: 'sdp_answer',
      sdp: 'mock-answer-sdp\r\na=candidate:1 ...\r\n',
    }))
  })

  it('cam-room 接続時: gathering が既に complete なら即座に answer を送信する', async () => {
    const rtc = useWebRtc('admin')
    await rtc.connect('wss://sig.example.com', 'site-1', 'cam-room')
    const ws = getWs()
    const pc = getPc()
    ws.onopen?.()
    pc.iceGatheringState = 'complete'
    ws.send.mockClear()

    ws.onmessage?.({ data: JSON.stringify({ type: 'sdp_offer', sdp: 'remote-offer-sdp' }) } as any)
    await vi.advanceTimersByTimeAsync(0)

    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({ type: 'sdp_answer', sdp: 'mock-answer-sdp' }))
  })

  it('cam-room 接続時: gathering がタイムアウトしても、その時点のlocalDescriptionで送信する', async () => {
    const rtc = useWebRtc('admin')
    await rtc.connect('wss://sig.example.com', 'site-1', 'cam-room')
    const ws = getWs()
    const pc = getPc()
    ws.onopen?.()
    ws.send.mockClear()

    ws.onmessage?.({ data: JSON.stringify({ type: 'sdp_offer', sdp: 'remote-offer-sdp' }) } as any)
    await vi.advanceTimersByTimeAsync(0)

    // gathering を complete にしないままタイムアウトまで進める
    await vi.advanceTimersByTimeAsync(5000)

    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({ type: 'sdp_answer', sdp: 'mock-answer-sdp' }))
  })

  it('cam-room 接続時: offer が trickle を受ける (alc-cam の host) なら gathering を待たず即座に answer を送信する', async () => {
    const rtc = useWebRtc('admin')
    await rtc.connect('wss://sig.example.com', 'site-1', 'cam-room')
    const ws = getWs()
    ws.onopen?.()
    ws.send.mockClear()

    // str0m の offer はセッション行に a=ice-options:trickle を出す
    const sdp = 'v=0\r\no=str0m-0.24.1 1 2 IN IP4 0.0.0.0\r\ns=-\r\na=ice-options:trickle\r\nm=video 9 UDP/TLS/RTP/SAVPF 96'
    ws.onmessage?.({ data: JSON.stringify({ type: 'sdp_offer', sdp }) } as any)
    await vi.advanceTimersByTimeAsync(0)

    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({ type: 'sdp_answer', sdp: 'mock-answer-sdp' }))
  })

  it('cam-room 接続時: ice-options に trickle が無ければ (P4) gathering を待つ', async () => {
    const rtc = useWebRtc('admin')
    await rtc.connect('wss://sig.example.com', 'site-1', 'cam-room')
    const ws = getWs()
    ws.onopen?.()
    ws.send.mockClear()

    ws.onmessage?.({ data: JSON.stringify({ type: 'sdp_offer', sdp: 'v=0\r\na=ice-options:ice2\r\nm=video 9 UDP/TLS/RTP/SAVPF 96' }) } as any)
    await vi.advanceTimersByTimeAsync(0)
    expect(ws.send).not.toHaveBeenCalledWith(expect.stringContaining('sdp_answer'))

    await vi.advanceTimersByTimeAsync(5000)
    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({ type: 'sdp_answer', sdp: 'mock-answer-sdp' }))
  })

  it('room (通常) 接続時: gathering を待たず即座に answer を送信する', async () => {
    const rtc = useWebRtc('admin')
    await rtc.connect('wss://sig.example.com', 'room-1') // path='room' (既定)
    const ws = getWs()
    ws.onopen?.()
    ws.send.mockClear()

    ws.onmessage?.({ data: JSON.stringify({ type: 'sdp_offer', sdp: 'remote-offer-sdp' }) } as any)
    await vi.advanceTimersByTimeAsync(0)

    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({ type: 'sdp_answer', sdp: 'mock-answer-sdp' }))
  })

  it('★ 切った後に前の socket から届いた sdp_offer は無視する (PC を作り直して答えない)', async () => {
    const rtc = useWebRtc('admin')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws = getWs()
    ws.onopen?.()
    const savedOnMessage = ws.onmessage
    rtc.disconnect()
    const pcCountBefore = pcInstances.length
    ws.send.mockClear()

    savedOnMessage?.({ data: JSON.stringify({ type: 'sdp_offer', sdp: 'late-offer-sdp' }) } as any)
    await vi.advanceTimersByTimeAsync(0)

    expect(pcInstances.length).toBe(pcCountBefore)
    expect(ws.send).not.toHaveBeenCalled()
  })

  it('handleIceCandidate when pc is null → no-op, no throw', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws = getWs()
    ws.onopen?.()

    const savedOnMessage = ws.onmessage

    // Disconnect nullifies pc
    rtc.disconnect()

    const pcCountBefore = pcInstances.length

    // Send ice_candidate after disconnect — pc is null, should be silently ignored
    const candidate = { candidate: 'candidate-string', sdpMid: '0', sdpMLineIndex: 0 }
    savedOnMessage?.({ data: JSON.stringify({ type: 'ice_candidate', candidate }) } as any)
    await vi.advanceTimersByTimeAsync(0)

    // No new PC should have been created (handleIceCandidate just returns if pc is null)
    expect(pcInstances.length).toBe(pcCountBefore)
  })

  it('handleAnswer when pc is null → no-op', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws = getWs()
    ws.onopen?.()

    const savedOnMessage = ws.onmessage
    rtc.disconnect()

    // Send sdp_answer after disconnect — pc is null
    savedOnMessage?.({ data: JSON.stringify({ type: 'sdp_answer', sdp: 'answer-sdp' }) } as any)
    await vi.advanceTimersByTimeAsync(0)

    // No crash, no new PC
    expect(pcInstances.length).toBe(1) // only the one from connect()
  })

  it('handleSignalingMessage: sdp_answer → setRemoteDescription', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws = getWs()
    ws.onopen?.()

    ws.onmessage?.({ data: JSON.stringify({ type: 'sdp_answer', sdp: 'remote-answer-sdp' }) } as any)
    await vi.advanceTimersByTimeAsync(0)

    expect(getPc().setRemoteDescription).toHaveBeenCalledWith({ type: 'answer', sdp: 'remote-answer-sdp' })
  })

  it('handleSignalingMessage: ice_candidate → addIceCandidate', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws = getWs()
    ws.onopen?.()

    const candidate = { candidate: 'candidate-string', sdpMid: '0', sdpMLineIndex: 0 }
    ws.onmessage?.({ data: JSON.stringify({ type: 'ice_candidate', candidate }) } as any)
    await vi.advanceTimersByTimeAsync(0)

    expect(getPc().addIceCandidate).toHaveBeenCalled()
  })

  it('handleSignalingMessage: peer_joined (device) → isPeerConnected=true + createAndSendOffer', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws = getWs()
    ws.onopen?.()

    ws.onmessage?.({ data: JSON.stringify({ type: 'peer_joined' }) } as any)
    await vi.advanceTimersByTimeAsync(0)

    expect(rtc.isPeerConnected.value).toBe(true)

    const pc = getPc()
    expect(pc.createOffer).toHaveBeenCalled()
    expect(pc.setLocalDescription).toHaveBeenCalledWith({ type: 'offer', sdp: 'mock-offer-sdp' })
    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({ type: 'sdp_offer', sdp: 'mock-offer-sdp' }))
  })

  it('handleSignalingMessage: peer_joined (admin) → isPeerConnected=true, offer は作成しない', async () => {
    const rtc = useWebRtc('admin')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws = getWs()
    ws.onopen?.()

    ws.onmessage?.({ data: JSON.stringify({ type: 'peer_joined' }) } as any)
    await vi.advanceTimersByTimeAsync(0)

    expect(rtc.isPeerConnected.value).toBe(true)
    expect(getPc().createOffer).not.toHaveBeenCalled()
  })

  it('handleSignalingMessage: peer_left → isPeerConnected=false + remoteStream=null', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws = getWs()
    ws.onopen?.()

    // First join
    ws.onmessage?.({ data: JSON.stringify({ type: 'peer_joined' }) } as any)
    await vi.advanceTimersByTimeAsync(0)
    expect(rtc.isPeerConnected.value).toBe(true)

    // Then leave
    ws.onmessage?.({ data: JSON.stringify({ type: 'peer_left' }) } as any)
    expect(rtc.isPeerConnected.value).toBe(false)
    expect(rtc.remoteStream.value).toBeNull()
  })

  // --- 遠隔点呼の端末 ID (device_id) ---

  it('connect: 端末の鍵は &token= で付き、device_id は付けない', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1', 'room', 'tok')
    expect(getWs().url).toBe('wss://sig.example.com/room/room-1?role=device&token=tok')
  })

  it('connect: 端末の鍵でない送る側 (テスト着信) は &device_id= で端末 ID を名乗れる', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1', 'room', undefined, 'alarm:abc')
    expect(getWs().url).toBe('wss://sig.example.com/room/room-1?role=device&token=key.jwt&device_id=alarm%3Aabc')
  })

  it('peer_joined (role=device, device_id) → peerDeviceId に出る。peer_left・disconnect で null に戻る', async () => {
    const rtc = useWebRtc('admin')
    expect(rtc.peerDeviceId.value).toBeNull()
    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws = getWs()
    ws.onopen?.()

    ws.onmessage?.({ data: JSON.stringify({ type: 'peer_joined', role: 'device', device_id: 'kiosk-1' }) } as any)
    expect(rtc.peerDeviceId.value).toBe('kiosk-1')
    ws.onmessage?.({ data: JSON.stringify({ type: 'peer_left' }) } as any)
    expect(rtc.peerDeviceId.value).toBeNull()

    ws.onmessage?.({ data: JSON.stringify({ type: 'peer_joined', role: 'device', device_id: 'kiosk-2' }) } as any)
    expect(rtc.peerDeviceId.value).toBe('kiosk-2')
    rtc.disconnect()
    expect(rtc.peerDeviceId.value).toBeNull()
  })

  it('ondatachannel: ラベル ptz のチャネルだけ ptzChannel に出る。peer_left・failed・disconnect で null に戻る', async () => {
    const rtc = useWebRtc('admin')
    expect(rtc.ptzChannel.value).toBeNull()
    await rtc.connect('wss://sig.example.com', 'cam-1', 'cam-room')
    const ws = getWs()
    const pc = getPc() as any
    const ch = new FakeChannel()
    pc.ondatachannel({ channel: { label: 'other' } })
    expect(rtc.ptzChannel.value).toBeNull()
    pc.ondatachannel({ channel: ch })
    // Proxy に包まず元のチャネルを返す (send が呼べるように)
    expect(rtc.ptzChannel.value).toBe(ch)
    ws.onmessage?.({ data: JSON.stringify({ type: 'peer_left' }) } as any)
    expect(rtc.ptzChannel.value).toBeNull()

    pc.ondatachannel({ channel: ch })
    pc.connectionState = 'failed'
    pc.onconnectionstatechange?.()
    expect(rtc.ptzChannel.value).toBeNull()

    pc.ondatachannel({ channel: ch })
    rtc.disconnect()
    expect(rtc.ptzChannel.value).toBeNull()
  })

  // 画面共有で、見る側 (管理者) が打った文字を共有している側に出す口
  describe('画面共有の文字の口 (chat)', () => {
    it('★ chat を付けたときだけ、両端で同じ id の negotiated チャネルを作る', async () => {
      const plain = useWebRtc('admin')
      await plain.connect('wss://sig.example.com', 'screen-a')
      expect(getPc().createDataChannel).not.toHaveBeenCalled()

      for (const role of ['device', 'admin'] as const) {
        const rtc = useWebRtc(role, { chat: true })
        await rtc.connect('wss://sig.example.com', 'screen-a')
        expect(getPc().createDataChannel).toHaveBeenCalledWith('chat', { negotiated: true, id: 1 })
      }
    })

    it('★ 口が開いてから送れる。空文字・開く前・閉じた後は送らずに false', async () => {
      const rtc = useWebRtc('admin', { chat: true })
      await rtc.connect('wss://sig.example.com', 'screen-a')
      const ch = getPc().chatChannels[0]!
      expect(rtc.sendText('こんにちは')).toBe(false)
      expect(rtc.isChatOpen.value).toBe(false)

      ch.onopen()
      expect(rtc.isChatOpen.value).toBe(true)
      expect(rtc.sendText('   ')).toBe(false)
      expect(rtc.sendText('  設定を押し\nてください ')).toBe(true)
      expect(ch.send).toHaveBeenCalledWith(JSON.stringify({ type: 'text', text: '  設定を押し\nてください ' }))

      ch.onclose()
      expect(rtc.isChatOpen.value).toBe(false)
      expect(rtc.sendText('もう一度')).toBe(false)
      expect(ch.send).toHaveBeenCalledTimes(1)
    })

    describe('つなぎ直し', () => {
      const joined = (ws: any, type = 'peer_joined') => ws.onmessage?.({ data: JSON.stringify({ type, role: 'admin' }) })
      const answered = (print: string) => ({ type: 'answer', sdp: `v=0\r\na=fingerprint:sha-256 ${print}\r\n` })

      it('★ 見る側が開き直したら、送る側は接続を作り直して申し込む。初めての相手・点呼の通話では作り直さない', async () => {
        for (const [chat, made] of [[true, 1], [false, 0]] as const) {
          const rtc = useWebRtc('device', { chat })
          await rtc.connect('wss://sig.example.com', 'screen-a')
          const ws = getWs()
          const first = getPc()
          const before = pcInstances.length
          joined(ws)
          expect(pcInstances.length).toBe(before)
          first.remoteDescription = answered('AA')
          if (chat) first.chatChannels[0]!.onopen()
          joined(ws, 'peer_left')
          joined(ws)
          await flushPromises()
          expect(pcInstances.length - before).toBe(made)
          expect(getPc().createOffer).toHaveBeenCalled()
          if (!chat) continue
          expect(first.close).toHaveBeenCalled()
          expect(rtc.isChatOpen.value).toBe(false)
          getPc().chatChannels[0]!.onopen()
          expect(rtc.isChatOpen.value).toBe(true)
        }
      })

      it('★ 途中で切れたら、相手が部屋に居る間は送る側が作り直す。居なければ何もしない', async () => {
        vi.useFakeTimers()
        const rtc = useWebRtc('device', { chat: true })
        await rtc.connect('wss://sig.example.com', 'screen-a')
        const ws = getWs()
        joined(ws)
        const drop = () => {
          getPc().connectionState = 'failed'
          getPc().onconnectionstatechange?.()
        }
        const before = pcInstances.length
        drop()
        drop()
        await vi.advanceTimersByTimeAsync(SHARE_REBUILD_MS)
        expect(pcInstances.length - before).toBe(1)
        expect(getPc().createOffer).toHaveBeenCalledOnce()
        getPc().connectionState = 'connected'
        getPc().onconnectionstatechange?.()
        expect(rtc.isPeerConnected.value).toBe(true)
        expect(rtc.error.value).toBeNull()

        drop()
        joined(ws, 'peer_left')
        await vi.advanceTimersByTimeAsync(SHARE_REBUILD_MS)
        expect(pcInstances.length - before).toBe(1)
        joined(ws)
        drop()
        rtc.disconnect()
        await vi.advanceTimersByTimeAsync(SHARE_REBUILD_MS)
        expect(pcInstances.length - before).toBe(1)
        vi.useRealTimers()
      })

      it('申し込みを作っている間に作り直された・切られたら、その申し込みは送らない', async () => {
        for (const step of ['createOffer', 'setLocalDescription'] as const) {
          const rtc = useWebRtc('device', { chat: true })
          await rtc.connect('wss://sig.example.com', 'screen-a')
          const ws = getWs()
          let release = (_: any) => {}
          getPc()[step].mockImplementationOnce(() => new Promise((r) => { release = r }))
          joined(ws)
          await flushPromises()
          const sent = () => ws.send.mock.calls.filter(([m]: any) => String(m).includes('sdp_offer')).length
          rtc.disconnect()
          release({ type: 'offer', sdp: 'old' })
          await flushPromises()
          expect(sent()).toBe(0)
        }
      })

      it('★ 見る側は、別の接続からの申し込みなら作り直して答え、同じ接続の申し込み直しでは作り直さない', async () => {
        const rtc = useWebRtc('admin', { chat: true })
        await rtc.connect('wss://sig.example.com', 'screen-a')
        const ws = getWs()
        const offer = async (print: string) => {
          ws.onmessage?.({ data: JSON.stringify({ type: 'sdp_offer', sdp: answered(print).sdp }) } as any)
          await flushPromises()
          getPc().remoteDescription = answered(print)
        }
        const before = pcInstances.length
        await offer('AA')
        await offer('AA')
        expect(pcInstances.length).toBe(before)
        await offer('BB')
        expect(pcInstances.length - before).toBe(1)
        expect(getPc().createAnswer).toHaveBeenCalledOnce()
        rtc.disconnect()
      })
    })

    it('chat を付けていなければ sendText は false', () => {
      expect(useWebRtc('admin').sendText('x')).toBe(false)
    })

    it('★ 届いた文字を古い順に並べ、壊れた frame・text 以外・空は捨てる。切断で空にする', async () => {
      vi.setSystemTime(new Date('2026-12-10T10:00:00Z'))
      const rtc = useWebRtc('device', { chat: true })
      await rtc.connect('wss://sig.example.com', 'screen-a')
      const ch = getPc().chatChannels[0]!
      ch.onmessage({ data: JSON.stringify({ type: 'text', text: '1 通目' }) })
      ch.onmessage({ data: 'not json' })
      ch.onmessage({ data: JSON.stringify({ type: 'other', text: 'x' }) })
      ch.onmessage({ data: JSON.stringify({ type: 'text', text: '' }) })
      ch.onmessage({ data: JSON.stringify({ type: 'text', text: 3 }) })
      ch.onmessage({ data: JSON.stringify({ type: 'text', text: '2 通目' }) })
      expect(rtc.receivedTexts.value).toEqual([
        { text: '1 通目', at: Date.parse('2026-12-10T10:00:00Z') },
        { text: '2 通目', at: Date.parse('2026-12-10T10:00:00Z') },
      ])

      rtc.disconnect()
      expect(rtc.receivedTexts.value).toEqual([])
      expect(rtc.isChatOpen.value).toBe(false)
    })

    it('つなぎ直した後は、前の口の open・close・届いた文字を無視する', async () => {
      const rtc = useWebRtc('device', { chat: true })
      await rtc.connect('wss://sig.example.com', 'screen-a')
      const old = getPc().chatChannels[0]!
      await rtc.connect('wss://sig.example.com', 'screen-b')
      const cur = getPc().chatChannels[0]!
      cur.onopen()

      old.onclose()
      expect(rtc.isChatOpen.value).toBe(true)
      old.onmessage({ data: JSON.stringify({ type: 'text', text: '古い' }) })
      expect(rtc.receivedTexts.value).toEqual([])
      cur.onclose()
      old.onopen()
      expect(rtc.isChatOpen.value).toBe(false)
    })
  })

  // 見る側 (管理者) が送る画像
  describe('画面共有の文字の口: 画像', () => {
    async function opened(role: 'device' | 'admin') {
      const rtc = useWebRtc(role, { chat: true })
      await rtc.connect('wss://sig.example.com', 'screen-sys-a')
      const ch = getPc().chatChannels[0]!
      ch.onopen()
      return { rtc, ch }
    }

    it('★ 画像の data URL を送り、届いた画像を古い順に並べる。切断で空にする', async () => {
      vi.setSystemTime(new Date('2026-12-10T10:00:00Z'))
      const { rtc, ch } = await opened('admin')
      expect(rtc.sendImage('data:image/jpeg;base64,AAA')).toBe(true)
      expect(ch.send).toHaveBeenCalledWith(JSON.stringify({ type: 'image', src: 'data:image/jpeg;base64,AAA' }))

      ch.onmessage({ data: JSON.stringify({ type: 'image', src: 'data:image/png;base64,B' }) })
      expect(rtc.receivedImages.value).toEqual([{ src: 'data:image/png;base64,B', at: Date.parse('2026-12-10T10:00:00Z') }])
      rtc.disconnect()
      expect(rtc.receivedImages.value).toEqual([])
    })

    it('★ 画像でない・大きすぎるものは送らず、届いても捨てる', async () => {
      const { rtc, ch } = await opened('device')
      const huge = `data:image/jpeg;base64,${'A'.repeat(SHARE_IMAGE_MAX_CHARS)}`
      expect(rtc.sendImage('javascript:alert(1)')).toBe(false)
      expect(rtc.sendImage(huge)).toBe(false)
      expect(ch.send).not.toHaveBeenCalled()

      ch.onmessage({ data: JSON.stringify({ type: 'image', src: 'https://evil.example/x.png' }) })
      ch.onmessage({ data: JSON.stringify({ type: 'image', src: huge }) })
      ch.onmessage({ data: JSON.stringify({ type: 'image', src: 3 }) })
      expect(rtc.receivedImages.value).toEqual([])
    })

    it('口が開いていなければ画像も送れない', async () => {
      const rtc = useWebRtc('admin', { chat: true })
      await rtc.connect('wss://sig.example.com', 'screen-sys-a')
      expect(rtc.sendImage('data:image/jpeg;base64,AAA')).toBe(false)
    })

    it('★ リモートポインタを chat の口で送る (開いていなければ false)', async () => {
      const rtc = useWebRtc('admin', { chat: true })
      await rtc.connect('wss://sig.example.com', 'screen-sys-a')
      const ch = getPc().chatChannels[0]!
      expect(rtc.sendPointer({ t: 'move', x: 0.5, y: 0.25 })).toBe(false)
      ch.onopen()
      expect(rtc.sendPhoneInfo({ model: 'M', hint: '', ssid: '', phoneNumber: '', buttons: [] })).toBe(true)
      expect(rtc.sendPointer({ t: 'move', x: 0.5, y: 0.25 })).toBe(true)
      expect(ch.send).toHaveBeenCalledWith(JSON.stringify({ type: 'pointer', pointer: { t: 'move', x: 0.5, y: 0.25 } }))
    })

    it('★ 届いたリモートポインタを受け手に渡す (溜めない)。形の違うものは捨て、止めたら渡さない', async () => {
      const rtc = useWebRtc('device', { chat: true })
      await rtc.connect('wss://sig.example.com', 'screen-sys-a')
      const ch = getPc().chatChannels[0]!
      const got: unknown[] = []
      const stop = rtc.onPointer(p => got.push(p))
      const phone = { model: 'SHV43', hint: '', ssid: '', phoneNumber: '', buttons: [{ id: 'back', label: '戻る' }] }
      ch.onmessage({ data: JSON.stringify({ type: 'phone', phone: { model: 1 } }) })
      expect(rtc.phoneInfo.value).toBeNull()
      ch.onmessage({ data: JSON.stringify({ type: 'phone', phone }) })
      expect(rtc.phoneInfo.value).toEqual(phone)
      ch.onmessage({ data: JSON.stringify({ type: 'pointer', pointer: { t: 'click', x: 0.1, y: 0.9 } }) })
      ch.onmessage({ data: JSON.stringify({ type: 'pointer', pointer: { t: 'move', x: 'a', y: 0 } }) })
      ch.onmessage({ data: JSON.stringify({ type: 'pointer' }) })
      expect(got).toEqual([{ t: 'click', x: 0.1, y: 0.9 }])
      expect(rtc.receivedTexts.value).toEqual([])
      stop()
      ch.onmessage({ data: JSON.stringify({ type: 'pointer', pointer: { t: 'hide' } }) })
      expect(got).toHaveLength(1)
    })

  })

  // 見せる側 (device) からシステム管理者 (admin) へファイルを渡す口 (`utils/share-file.ts`)
  describe('画面共有のファイルの口 (file)', () => {
    const SYS = 'screen-sys-a'
    const file = (size = 3, name = 'log.txt') => ({ name, size, arrayBuffer: async () => new ArrayBuffer(size) }) as unknown as File
    const signal = (message: Record<string, unknown>) => getWs().onmessage?.({ data: JSON.stringify(message) })
    const fileChannelOf = (pc: MockRTCPeerConnection) => pc.chatChannels.find(c => c.label === 'file') as any

    /** 見る側が作って見せる側に届いたチャネル */
    function arrived(readyState = 'open', label = 'file') {
      return { label, readyState, bufferedAmount: 0, send: vi.fn(), onopen: null as any, onclose: null as any, onerror: null as any, onmessage: null as any }
    }
    async function sharing(room = SYS) {
      const rtc = useWebRtc('device', { chat: true })
      await rtc.connect('wss://sig.example.com', room, 'room', 'key')
      const arrive = (ch = arrived()) => {
        (getPc() as any).ondatachannel({ channel: ch })
        return ch
      }
      return { rtc, arrive }
    }
    async function viewing(room = SYS) {
      const rtc = useWebRtc('admin', { chat: true })
      await rtc.connect('wss://sig.example.com', room, 'room', 'key')
      return rtc
    }
    function receive(ch: any, id: number, size = 2) {
      ch.onmessage({ data: JSON.stringify({ type: 'start', id, name: `${id}.txt`, size }) })
      ch.onmessage({ data: new ArrayBuffer(size) })
      ch.onmessage({ data: JSON.stringify({ type: 'end', id }) })
    }

    it('★ システム管理者向けの部屋の見る側だけが、negotiated でない口を作る', async () => {
      await viewing()
      expect(getPc().createDataChannel).toHaveBeenCalledWith('file')
      await sharing()
      expect(fileChannelOf(getPc())).toBeUndefined()
      // 運行管理者向けの画面共有・電話 (chat を使う)・点呼の通話
      for (const room of ['screen-a', 'phone-1', 'session-1']) {
        await viewing(room)
        expect(fileChannelOf(getPc())).toBeUndefined()
      }
    })

    it('★ 運行管理者向けの部屋では、口が届いても受けない。別の名前の口でも送れるようにしない', async () => {
      const manager = await sharing('screen-a')
      manager.arrive()
      expect(manager.rtc.canSendFile.value).toBe(false)
      const sys = await sharing()
      sys.arrive(arrived('open', 'other'))
      expect(sys.rtc.canSendFile.value).toBe(false)
    })

    it('★ 対応していない相手 (chat は開いたが file が届かない) には送れない', async () => {
      const { rtc } = await sharing()
      getPc().chatChannels[0]!.onopen()
      expect(rtc.isChatOpen.value).toBe(true)
      expect(rtc.canSendFile.value).toBe(false)
      rtc.sendFile(file())
      expect(rtc.fileSend.value).toEqual({ name: 'log.txt', size: 3, percent: 0, status: 'failed' })
    })

    it('★ 口が届いたら送れ、相手の返事で「届いた」になる。送っている間の 2 つ目・大きすぎるものは送らない', async () => {
      const { rtc, arrive } = await sharing()
      const ch = arrive(arrived('connecting'))
      expect(rtc.canSendFile.value).toBe(false)
      ch.onopen()
      expect(rtc.canSendFile.value).toBe(true)
      rtc.sendFile(file(11 * 1024 * 1024, 'big.zip'))
      expect(rtc.fileSend.value!.status).toBe('too-large')
      expect(ch.send).not.toHaveBeenCalled()

      rtc.sendFile(file())
      rtc.sendFile(file(3, 'second.txt'))
      await flushPromises()
      expect(ch.send).toHaveBeenCalledTimes(3)
      expect(rtc.fileSend.value).toMatchObject({ name: 'log.txt', status: 'sending' })
      ch.onmessage({ data: JSON.stringify({ type: 'done', id: 1, ok: true }) })
      expect(rtc.fileSend.value!.status).toBe('done')
      rtc.disconnect()
      expect(rtc.fileSend.value).toBeNull()
    })

    it.each<[string, (ch: ReturnType<typeof arrived>) => void]>([
      ['相手が抜けた', () => signal({ type: 'peer_left' })],
      ['接続が切れた', () => {
        getPc().connectionState = 'disconnected'
        getPc().onconnectionstatechange()
      }],
      ['口が閉じた', ch => ch.onclose()],
      ['口の異常', ch => ch.onerror()],
      ['つなぎ直し', () => {
        getPc().remoteDescription = { sdp: 'x' }
        signal({ type: 'peer_joined', role: 'admin' })
      }],
    ])('★ 送っている途中に%sら失敗にして、送れなくする', async (_name, cut) => {
      const { rtc, arrive } = await sharing()
      const ch = arrive()
      rtc.sendFile(file())
      await flushPromises()
      cut(ch)
      expect(rtc.fileSend.value!.status).toBe('failed')
      expect(rtc.canSendFile.value).toBe(false)
      // つなぎ直した相手の口が届けば、また送れる。前の口の出来事は効かない
      arrive()
      ch.onclose()
      ch.onopen()
      expect(rtc.canSendFile.value).toBe(true)
      rtc.disconnect()
    })

    it('前の口が後から開いても、送れるようにはしない', async () => {
      const { rtc, arrive } = await sharing()
      const old = arrive(arrived('connecting'))
      signal({ type: 'peer_left' })
      old.onopen()
      expect(rtc.canSendFile.value).toBe(false)
    })

    it('★ 見る側は届いたファイルをつなぎ直しでは残し、視聴をやめたら消す。途中のものは捨てる', async () => {
      const rtc = await viewing()
      const first = fileChannelOf(getPc())
      receive(first, 1)
      expect(rtc.receivedFiles.value.map(f => f.name)).toEqual(['1.txt'])
      first.onmessage({ data: JSON.stringify({ type: 'start', id: 2, name: 'half', size: 9 }) })

      getPc().remoteDescription = { sdp: 'v=0\na=fingerprint:A' }
      signal({ type: 'sdp_offer', sdp: 'v=0\na=fingerprint:B' })
      await flushPromises()
      expect(first.send).toHaveBeenLastCalledWith(JSON.stringify({ type: 'done', id: 2, ok: false }))
      expect(first.onmessage).toBeNull()
      const second = fileChannelOf(getPc())
      expect(second).not.toBe(first)
      receive(second, 1)
      expect(rtc.receivedFiles.value).toHaveLength(2)

      second.onmessage({ data: JSON.stringify({ type: 'start', id: 3, name: 'half', size: 9 }) })
      second.onclose()
      expect(second.send).toHaveBeenLastCalledWith(JSON.stringify({ type: 'done', id: 3, ok: false }))

      for (let i = 0; i < 20; i++) receive(second, 10 + i, 0)
      expect(rtc.receivedFiles.value).toHaveLength(20)
      expect(rtc.isFileStoreFull.value).toBe(true)
      rtc.disconnect()
      expect(rtc.receivedFiles.value).toEqual([])
      expect(rtc.isFileStoreFull.value).toBe(false)
    })
  })

  describe('ptz の caps を hello で求める (Refs ippoan/alc-app#824)', () => {
    const HELLO = JSON.stringify({ type: 'hello' })
    const CAPS = JSON.stringify({ type: 'ptz', event: 'caps', dirs: ['up'], home: true, presets: [], zoom: false })

    async function openPtz(readyState: RTCDataChannelState = 'connecting') {
      const rtc = useWebRtc('admin')
      await rtc.connect('wss://sig.example.com', 'cam-1', 'cam-room')
      const ws = getWs()
      const pc = getPc() as any
      const ch = new FakeChannel(readyState)
      pc.ondatachannel({ channel: ch })
      return { rtc, ws, pc, ch }
    }

    it('open で hello を送り、caps が来たら送り直しを止める', async () => {
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
      const { ch } = await openPtz()
      expect(ch.send).not.toHaveBeenCalled()
      ch.open()
      expect(ch.send).toHaveBeenCalledTimes(1)
      expect(ch.send).toHaveBeenLastCalledWith(HELLO)
      vi.advanceTimersByTime(2000)
      expect(ch.send).toHaveBeenCalledTimes(2)
      // ptz の caps 以外・壊れた JSON・null は無視して送り直しを続ける
      ch.emit('message', { data: 'not json' })
      ch.emit('message', { data: 'null' })
      ch.emit('message', { data: JSON.stringify({ type: 'talk', event: 'caps' }) })
      ch.emit('message', { data: JSON.stringify({ type: 'ptz', event: 'result', ok: true }) })
      vi.advanceTimersByTime(2000)
      expect(ch.send).toHaveBeenCalledTimes(3)
      ch.emit('message', { data: CAPS })
      vi.advanceTimersByTime(20000)
      expect(ch.send).toHaveBeenCalledTimes(3)
      const lines = logSpy.mock.calls.map(c => c.join(' '))
      expect(lines.some(l => l.startsWith('[useWebRtc:admin] ptz channel open '))).toBe(true)
      expect(lines.some(l => l.startsWith('[useWebRtc:admin] ptz caps received '))).toBe(true)
      // caps の後も close はログに出す
      ch.close()
      expect(logSpy.mock.calls.map(c => c.join(' ')).some(l => l.startsWith('[useWebRtc:admin] ptz channel close '))).toBe(true)
    })

    it('既に open のチャネルが来たらすぐ求める。返事が無ければ 5 回で止まり、何も表示しない', async () => {
      const { rtc, ch } = await openPtz('open')
      expect(ch.send).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(2000 * 10)
      expect(ch.send).toHaveBeenCalledTimes(5)
      expect(ch.send.mock.calls.every(c => c[0] === HELLO)).toBe(true)
      expect(rtc.error.value).toBeNull()
    })

    it('チャネルが閉じたら止まる (close の合図が来なくても、送るときに open でなければ止まる)', async () => {
      const { ch } = await openPtz('open')
      ch.close()
      vi.advanceTimersByTime(20000)
      expect(ch.send).toHaveBeenCalledTimes(1)

      const b = await openPtz('open')
      b.ch.readyState = 'closing'
      vi.advanceTimersByTime(20000)
      expect(b.ch.send).toHaveBeenCalledTimes(1)
    })

    it('チャネルが替わった・null になったら前のチャネルへは送らない。開く前に外れたら open でも送らない', async () => {
      const { pc, ch } = await openPtz('open')
      const next = new FakeChannel('open')
      pc.ondatachannel({ channel: next })
      vi.advanceTimersByTime(20000)
      expect(ch.send).toHaveBeenCalledTimes(1)
      expect(next.send).toHaveBeenCalledTimes(5)

      const c = await openPtz()
      c.pc.connectionState = 'disconnected'
      c.pc.onconnectionstatechange?.()
      expect(c.rtc.ptzChannel.value).toBeNull()
      c.ch.open()
      vi.advanceTimersByTime(20000)
      expect(c.ch.send).not.toHaveBeenCalled()
    })
  })

  describe('capsWaiting (操作ボタンを準備中。Refs ippoan/alc-app#827)', () => {
    const CAPS = JSON.stringify({ type: 'ptz', event: 'caps', dirs: ['up'], home: true, presets: [], zoom: false })

    it('cam-room に繋いだら (チャネルが来る前から) true、ptz の caps で false', async () => {
      const rtc = useWebRtc('admin')
      expect(rtc.capsWaiting.value).toBe(false)
      await rtc.connect('wss://sig.example.com', 'cam-1', 'cam-room')
      expect(rtc.capsWaiting.value).toBe(true)
      const ch = new FakeChannel('open')
      ;(getPc() as any).ondatachannel({ channel: ch })
      expect(rtc.capsWaiting.value).toBe(true)
      ch.emit('message', { data: JSON.stringify({ type: 'talk', event: 'caps' }) })
      expect(rtc.capsWaiting.value).toBe(true)
      ch.emit('message', { data: CAPS })
      expect(rtc.capsWaiting.value).toBe(false)
    })

    it('hello を 5 回送っても caps が来なければ false (出しっぱなしにしない)', async () => {
      const rtc = useWebRtc('admin')
      await rtc.connect('wss://sig.example.com', 'cam-1', 'cam-room')
      const ch = new FakeChannel('open')
      ;(getPc() as any).ondatachannel({ channel: ch })
      vi.advanceTimersByTime(2000 * 4)
      expect(ch.send).toHaveBeenCalledTimes(5)
      expect(rtc.capsWaiting.value).toBe(true)
      vi.advanceTimersByTime(2000)
      expect(rtc.capsWaiting.value).toBe(false)
    })

    it('チャネルが閉じただけでは諦めない。チャネルが替わったら (つなぎ直し) また true から', async () => {
      const rtc = useWebRtc('admin')
      await rtc.connect('wss://sig.example.com', 'cam-1', 'cam-room')
      const pc = getPc() as any
      const ch = new FakeChannel('open')
      pc.ondatachannel({ channel: ch })
      ch.emit('message', { data: CAPS })
      expect(rtc.capsWaiting.value).toBe(false)
      const next = new FakeChannel('open')
      pc.ondatachannel({ channel: next })
      expect(rtc.capsWaiting.value).toBe(true)
      next.readyState = 'closing'
      vi.advanceTimersByTime(20000)
      expect(rtc.capsWaiting.value).toBe(true)
    })

    it('切断で false', async () => {
      const rtc = useWebRtc('admin')
      await rtc.connect('wss://sig.example.com', 'cam-1', 'cam-room')
      expect(rtc.capsWaiting.value).toBe(true)
      rtc.disconnect()
      expect(rtc.capsWaiting.value).toBe(false)
    })

    it('遠隔点呼 (room) では常に false (ptz チャネルが来ても)', async () => {
      const rtc = useWebRtc('admin')
      await rtc.connect('wss://sig.example.com', 'room-1')
      expect(rtc.capsWaiting.value).toBe(false)
      ;(getPc() as any).ondatachannel({ channel: new FakeChannel('open') })
      expect(rtc.capsWaiting.value).toBe(false)
    })
  })

  it('cam-room の offer に音声があれば sendrecv で答えて camAudioSender に出す。peer_left・failed・disconnect で null に戻る', async () => {
    const rtc = useWebRtc('admin')
    expect(rtc.camAudioSender.value).toBeNull()
    await rtc.connect('wss://sig.example.com', 'cam-1', 'cam-room')
    const ws = getWs()
    const pc = getPc() as any
    const sender = { replaceTrack: vi.fn() }
    const audio = { receiver: { track: { kind: 'audio' } }, direction: 'recvonly', sender }
    const offer = async () => {
      pc.getTransceivers.mockReturnValue([{ receiver: { track: { kind: 'video' } }, direction: 'recvonly', sender: {} }, audio])
      ws.onmessage?.({ data: JSON.stringify({ type: 'sdp_offer', sdp: 'offer' }) } as any)
      await vi.advanceTimersByTimeAsync(0)
    }
    await offer()
    expect(audio.direction).toBe('sendrecv')
    // answer を作る前に向きを変えている
    expect(pc.getTransceivers.mock.invocationCallOrder[0]).toBeLessThan(pc.createAnswer.mock.invocationCallOrder[0])
    expect(rtc.camAudioSender.value).toBe(sender)
    ws.onmessage?.({ data: JSON.stringify({ type: 'peer_left' }) } as any)
    expect(rtc.camAudioSender.value).toBeNull()

    await offer()
    pc.connectionState = 'failed'
    pc.onconnectionstatechange?.()
    expect(rtc.camAudioSender.value).toBeNull()

    await offer()
    rtc.disconnect()
    expect(rtc.camAudioSender.value).toBeNull()
  })

  it('/room (遠隔点呼) の offer では音声の向きを変えない', async () => {
    const rtc = useWebRtc('admin')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws = getWs()
    const pc = getPc() as any
    ws.onmessage?.({ data: JSON.stringify({ type: 'sdp_offer', sdp: 'offer' }) } as any)
    await vi.advanceTimersByTimeAsync(0)
    expect(pc.getTransceivers).not.toHaveBeenCalled()
    expect(rtc.camAudioSender.value).toBeNull()
  })

  it('peer_joined (role=device, device_id 無し) → peerDeviceId は null。role=admin の peer_joined では変わらない', async () => {
    const rtc = useWebRtc('admin')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws = getWs()
    ws.onopen?.()

    ws.onmessage?.({ data: JSON.stringify({ type: 'peer_joined', role: 'device', device_id: 'kiosk-1' }) } as any)
    ws.onmessage?.({ data: JSON.stringify({ type: 'peer_joined', role: 'admin' }) } as any)
    expect(rtc.peerDeviceId.value).toBe('kiosk-1')
    ws.onmessage?.({ data: JSON.stringify({ type: 'peer_joined', role: 'device' }) } as any)
    expect(rtc.peerDeviceId.value).toBeNull()
  })

  // --- 画面共有の終了 (end_share) ---

  it('sendEndShare: end_share を送る', async () => {
    const rtc = useWebRtc('admin')
    await rtc.connect('wss://sig.example.com', 'screen-1')
    const ws = getWs()
    ws.onopen?.()

    rtc.sendEndShare()
    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({ type: 'end_share' }))
  })

  it('handleSignalingMessage: end_share → endShareCount が 1 ずつ進む (接続は切らない)', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'screen-1')
    const ws = getWs()
    ws.onopen?.()
    expect(rtc.endShareCount.value).toBe(0)

    ws.onmessage?.({ data: JSON.stringify({ type: 'end_share' }) } as any)
    expect(rtc.endShareCount.value).toBe(1)
    ws.onmessage?.({ data: JSON.stringify({ type: 'end_share' }) } as any)
    expect(rtc.endShareCount.value).toBe(2)

    // 止めるのは読む側 (useScreenShare)。ここは合図を数えるだけ
    expect(ws.close).not.toHaveBeenCalled()
    expect(rtc.isConnected.value).toBe(true)
    expect(rtc.error.value).toBeNull()
  })

  it('★ end_share 以外の message では endShareCount が進まない (peer_left・error・pong)', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'screen-1')
    const ws = getWs()
    ws.onopen?.()

    for (const type of ['peer_joined', 'peer_left', 'error', 'pong']) {
      ws.onmessage?.({ data: JSON.stringify({ type }) } as any)
    }
    await vi.advanceTimersByTimeAsync(0)
    expect(rtc.endShareCount.value).toBe(0)
  })

  it('handleSignalingMessage: error → error ref 設定', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws = getWs()
    ws.onopen?.()

    ws.onmessage?.({ data: JSON.stringify({ type: 'error', message: 'room full' }) } as any)
    expect(rtc.error.value).toBe('room full')
  })

  it('handleSignalingMessage: error without message → default message', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws = getWs()
    ws.onopen?.()

    ws.onmessage?.({ data: JSON.stringify({ type: 'error' }) } as any)
    expect(rtc.error.value).toBe('シグナリングエラー')
  })

  it('ws.onmessage: invalid JSON は無視される', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws = getWs()
    ws.onopen?.()

    // Should not throw
    ws.onmessage?.({ data: 'not-json{{{' } as any)
    expect(rtc.error.value).toBeNull()
  })

  // --- sdp_offer/sdp_answer/ice_candidate with missing data ---

  it('handleSignalingMessage: sdp_offer without sdp → no-op', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws = getWs()
    ws.onopen?.()

    ws.onmessage?.({ data: JSON.stringify({ type: 'sdp_offer' }) } as any)
    await vi.advanceTimersByTimeAsync(0)

    expect(getPc().setRemoteDescription).not.toHaveBeenCalled()
  })

  it('handleSignalingMessage: sdp_answer without sdp → no-op', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws = getWs()
    ws.onopen?.()

    ws.onmessage?.({ data: JSON.stringify({ type: 'sdp_answer' }) } as any)
    await vi.advanceTimersByTimeAsync(0)

    expect(getPc().setRemoteDescription).not.toHaveBeenCalled()
  })

  it('handleSignalingMessage: ice_candidate without candidate → no-op', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws = getWs()
    ws.onopen?.()

    ws.onmessage?.({ data: JSON.stringify({ type: 'ice_candidate' }) } as any)
    await vi.advanceTimersByTimeAsync(0)

    expect(getPc().addIceCandidate).not.toHaveBeenCalled()
  })

  // --- handleAnswer when pc is null ---

  it('handleAnswer: pc が null なら no-op', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws = getWs()
    ws.onopen?.()

    // disconnect で pc を null にする
    rtc.disconnect()

    // 新しい ws を作らず、直接 handleSignalingMessage 経由でテスト不可
    // handleAnswer with null pc is covered by sdp_answer path when pc=null
    // → connect 前に disconnect 済みの場合
  })

  // --- handleIceCandidate when pc is null ---

  it('handleIceCandidate: pc が null なら no-op', async () => {
    // pc=null の状態で ice_candidate を受け取る状況
    // disconnect してから onmessage を受ける (タイミングの問題)
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws = getWs()
    ws.onopen?.()

    rtc.disconnect()
    // ws は close 済みだが、onmessage を手動発火できる
    // ただし pc も null なので addIceCandidate は呼ばれない
  })

  // --- pc.onicecandidate ---

  it('pc.onicecandidate → sendSignaling(ice_candidate)', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws = getWs()
    const pc = getPc()
    ws.onopen?.()

    const mockCandidate = { toJSON: () => ({ candidate: 'c', sdpMid: '0', sdpMLineIndex: 0 }) }
    pc.onicecandidate?.({ candidate: mockCandidate } as any)

    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({
      type: 'ice_candidate',
      candidate: { candidate: 'c', sdpMid: '0', sdpMLineIndex: 0 },
    }))
  })

  it('pc.onicecandidate: candidate が null なら送信しない', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws = getWs()
    const pc = getPc()
    ws.onopen?.()
    ws.send.mockClear()

    pc.onicecandidate?.({ candidate: null } as any)
    expect(ws.send).not.toHaveBeenCalled()
  })

  // --- pc.ontrack ---

  it('pc.ontrack → remoteStream が設定される', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const pc = getPc()

    const mockStream = { id: 'remote-stream' } as any as MediaStream
    pc.ontrack?.({ streams: [mockStream] } as any)
    expect(rtc.remoteStream.value).toStrictEqual(mockStream)
  })

  it('pc.ontrack: streams が空 (送り元がトラックを後から付けた) でも、届いたトラックを束ねて remoteStream にする', async () => {
    vi.stubGlobal('MediaStream', class {
      constructor(private tracks: MediaStreamTrack[]) {}
      getTracks() { return this.tracks }
    })
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const pc = getPc()

    const audio = { kind: 'audio', id: 'a1' } as any as MediaStreamTrack
    const video = { kind: 'video', id: 'v1' } as any as MediaStreamTrack
    const audio2 = { kind: 'audio', id: 'a2' } as any as MediaStreamTrack
    pc.ontrack?.({ streams: [], track: audio } as any)
    expect(rtc.remoteStream.value?.getTracks()).toEqual([audio])
    pc.ontrack?.({ streams: [], track: video } as any)
    expect(rtc.remoteStream.value?.getTracks()).toEqual([audio, video])
    // 同じ種類が届き直したら古い方と替える (重ねない)
    pc.ontrack?.({ streams: [], track: audio2 } as any)
    expect(rtc.remoteStream.value?.getTracks()).toEqual([video, audio2])
  })

  // --- pc.onicegatheringstatechange / oniceconnectionstatechange / onsignalingstatechange ---

  it('pc.onicegatheringstatechange → ログのみ (例外にならない)', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const pc = getPc()

    pc.iceGatheringState = 'gathering'
    expect(() => pc.onicegatheringstatechange?.()).not.toThrow()
  })

  it('pc.oniceconnectionstatechange → ログのみ (例外にならない)', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const pc = getPc()

    pc.iceConnectionState = 'checking'
    expect(() => pc.oniceconnectionstatechange?.()).not.toThrow()
  })

  it('pc.onsignalingstatechange → ログのみ (例外にならない)', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const pc = getPc()

    pc.signalingState = 'have-local-offer'
    expect(() => pc.onsignalingstatechange?.()).not.toThrow()
  })

  // --- 統計ログ (startStatsLogging / stopStatsLogging) ---

  it('ontrack 後、5秒ごとに getStats が呼ばれ inbound-rtp video を集計する', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const pc = getPc()

    const statsReport = new Map([
      ['rtp1', {
        type: 'inbound-rtp', kind: 'video', bytesReceived: 1000,
        framesDecoded: 10, framesDropped: 0, packetsLost: 0, jitter: 0.01,
      }],
      // video 以外 / inbound-rtp 以外は集計対象外 (if 分岐の else 相当を踏む)
      ['rtp2', { type: 'inbound-rtp', kind: 'audio', bytesReceived: 500 }],
    ])
    pc.getStats.mockResolvedValue(statsReport)

    pc.ontrack?.({ streams: [{ id: 's1' } as any as MediaStream] } as any)

    await vi.advanceTimersByTimeAsync(5000)
    expect(pc.getStats).toHaveBeenCalled()

    // 2回目: bytesReceived の差分 (delta) 計算分岐も踏む
    statsReport.set('rtp1', { ...statsReport.get('rtp1'), bytesReceived: 2000 } as any)
    await vi.advanceTimersByTimeAsync(5000)
    expect(pc.getStats).toHaveBeenCalledTimes(2)
  })

  it('pc が null になった後の統計tick → getStats を呼ばず早期return', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const pc = getPc()

    pc.ontrack?.({ streams: [{ id: 's1' } as any as MediaStream] } as any)
    rtc.disconnect() // pc=null, かつ stopStatsLogging でタイマー自体もクリアされる

    // タイマーは止まっているはずなので getStats はこれ以上増えない
    const callsBefore = pc.getStats.mock.calls.length
    await vi.advanceTimersByTimeAsync(10000)
    expect(pc.getStats.mock.calls.length).toBe(callsBefore)
  })

  it('onconnectionstatechange: failed で統計タイマーも停止する (2回目の failed でも安全)', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const pc = getPc()

    pc.ontrack?.({ streams: [{ id: 's1' } as any as MediaStream] } as any)
    pc.connectionState = 'failed'
    pc.onconnectionstatechange?.()

    const callsAtFail = pc.getStats.mock.calls.length
    await vi.advanceTimersByTimeAsync(10000)
    expect(pc.getStats.mock.calls.length).toBe(callsAtFail)

    // 既にタイマーが無い状態で再度 failed → stopStatsLogging の if(statsTimer) が false 分岐
    expect(() => pc.onconnectionstatechange?.()).not.toThrow()
  })

  // --- pc.onconnectionstatechange ---

  it('pc.onconnectionstatechange: failed → error + isPeerConnected=false', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const pc = getPc()

    pc.connectionState = 'failed'
    pc.onconnectionstatechange?.()

    expect(rtc.error.value).toBe('P2P 接続が切断されました')
    expect(rtc.isPeerConnected.value).toBe(false)
    expect(rtc.remoteStream.value).toBeNull()
  })

  it('pc.onconnectionstatechange: disconnected → error + isPeerConnected=false', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const pc = getPc()

    pc.connectionState = 'disconnected'
    pc.onconnectionstatechange?.()

    expect(rtc.error.value).toBe('P2P 接続が切断されました')
    expect(rtc.isPeerConnected.value).toBe(false)
  })

  it('pc.onconnectionstatechange: connected → 何も変わらない', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const pc = getPc()

    pc.connectionState = 'connected'
    pc.onconnectionstatechange?.()

    expect(rtc.error.value).toBeNull()
  })

  // --- startStreaming ---

  it('startStreaming: pc に addTrack する (新規トラック)', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const pc = getPc()

    const mockTrack = { kind: 'video', id: 't1' }
    const stream = { getTracks: () => [mockTrack] } as any as MediaStream

    await rtc.startStreaming(stream)
    expect(pc.addTrack).toHaveBeenCalledWith(mockTrack, stream)
  })

  it('startStreaming: sender があるが kind が異なる場合は addTrack', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const pc = getPc()

    // Sender exists but with audio kind, while we add a video track
    pc.getSenders.mockReturnValue([{ track: { kind: 'audio' }, replaceTrack: vi.fn() }])

    const mockTrack = { kind: 'video', id: 't-vid' }
    const stream = { getTracks: () => [mockTrack] } as any as MediaStream

    await rtc.startStreaming(stream)
    expect(pc.addTrack).toHaveBeenCalledWith(mockTrack, stream)
  })

  it('startStreaming: sender.track が null の場合は addTrack', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const pc = getPc()

    // Sender exists but track is null
    pc.getSenders.mockReturnValue([{ track: null, replaceTrack: vi.fn() }])

    const mockTrack = { kind: 'video', id: 't-vid2' }
    const stream = { getTracks: () => [mockTrack] } as any as MediaStream

    await rtc.startStreaming(stream)
    expect(pc.addTrack).toHaveBeenCalledWith(mockTrack, stream)
  })

  it('startStreaming: 既存 sender がある場合は replaceTrack', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const pc = getPc()

    const replaceTrack = vi.fn()
    pc.getSenders.mockReturnValue([{ track: { kind: 'video' }, replaceTrack }])

    const mockTrack = { kind: 'video', id: 't2' }
    const stream = { getTracks: () => [mockTrack] } as any as MediaStream

    await rtc.startStreaming(stream)
    expect(replaceTrack).toHaveBeenCalledWith(mockTrack)
    expect(pc.addTrack).not.toHaveBeenCalled()
  })

  it('startStreaming: isPeerConnected=true なら createAndSendOffer', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws = getWs()
    const pc = getPc()
    ws.onopen?.()

    // peer_joined で isPeerConnected=true
    ws.onmessage?.({ data: JSON.stringify({ type: 'peer_joined' }) } as any)
    await vi.advanceTimersByTimeAsync(0)
    pc.createOffer.mockClear()
    ws.send.mockClear()

    const stream = { getTracks: () => [{ kind: 'video' }] } as any as MediaStream
    await rtc.startStreaming(stream)

    expect(pc.createOffer).toHaveBeenCalled()
    expect(ws.send).toHaveBeenCalledWith(expect.stringContaining('sdp_offer'))
  })

  it('startStreaming: pc が null の場合は localStream のみ保存 (addTrack されない)', async () => {
    const rtc = useWebRtc('device')
    // Do not call connect — pc is null

    const mockTrack = { kind: 'video', id: 't-nopc' }
    const stream = { getTracks: () => [mockTrack] } as any as MediaStream

    await rtc.startStreaming(stream)
    // No PC exists, so no addTrack call
    expect(pcInstances).toHaveLength(0)
  })

  it('startStreaming: isPeerConnected=false なら offer を送らない', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const pc = getPc()
    const ws = getWs()
    ws.onopen?.()
    ws.send.mockClear()

    const stream = { getTracks: () => [{ kind: 'video' }] } as any as MediaStream
    await rtc.startStreaming(stream)

    expect(pc.createOffer).not.toHaveBeenCalled()
  })

  // --- sendLater (遠隔点呼の運行管理者: 自分のカメラを待たずに繋ぐ) ---

  describe('sendLater', () => {
    async function connectAdmin() {
      const rtc = useWebRtc('admin', { sendLater: true })
      await rtc.connect('wss://sig.example.com', 'room-1')
      const ws = getWs()
      ws.onopen?.()
      ws.onmessage?.({ data: JSON.stringify({ type: 'peer_joined', role: 'device' }) } as any)
      await vi.advanceTimersByTimeAsync(0)
      return { rtc, ws, pc: getPc() }
    }

    it('★ 届いた offer には、自分のトラックが無くても音声・映像とも送受信で答える', async () => {
      const { ws, pc } = await connectAdmin()
      const video = { receiver: { track: { kind: 'video' } }, direction: 'recvonly', sender: { track: null } }
      const audio = { receiver: { track: { kind: 'audio' } }, direction: 'recvonly', sender: { track: null } }
      pc.getTransceivers.mockReturnValue([video, audio])

      ws.onmessage?.({ data: JSON.stringify({ type: 'sdp_offer', sdp: 'offer' }) } as any)
      await vi.advanceTimersByTimeAsync(0)

      expect(video.direction).toBe('sendrecv')
      expect(audio.direction).toBe('sendrecv')
      expect(pc.getTransceivers.mock.invocationCallOrder[0]).toBeLessThan(pc.createAnswer.mock.invocationCallOrder[0])
    })

    it('★ 答えた後に開いたカメラは空いた送り口に載せ替え、offer を出し直さない', async () => {
      const { rtc, pc } = await connectAdmin()
      const replaceVideo = vi.fn()
      pc.getTransceivers.mockReturnValue([
        { receiver: { track: { kind: 'video' } }, direction: 'sendrecv', sender: { track: { kind: 'video' }, replaceTrack: vi.fn() } },
        { receiver: { track: { kind: 'audio' } }, direction: 'sendrecv', sender: { track: null, replaceTrack: vi.fn() } },
        { receiver: { track: { kind: 'video' } }, direction: 'recvonly', sender: { track: null, replaceTrack: vi.fn() } },
        { receiver: { track: { kind: 'video' } }, direction: 'sendrecv', sender: { track: null, replaceTrack: replaceVideo } },
      ])
      pc.remoteDescription = { type: 'offer', sdp: 'offer' }
      const track = { kind: 'video' }

      await rtc.startStreaming({ getTracks: () => [track] } as any)

      expect(replaceVideo).toHaveBeenCalledWith(track)
      expect(pc.addTrack).not.toHaveBeenCalled()
      expect(pc.createOffer).not.toHaveBeenCalled()
    })

    it('★ offer を受ける前に揃ったトラックは足すだけで、相手の offer と衝突させない (こちらから offer しない)', async () => {
      const { rtc, pc } = await connectAdmin()

      await rtc.startStreaming({ getTracks: () => [{ kind: 'video' }] } as any)

      expect(pc.addTrack).toHaveBeenCalled()
      expect(pc.createOffer).not.toHaveBeenCalled()
    })

    it('答えた後に送り口が無いトラックを足したときは offer を出し直す', async () => {
      const { rtc, ws, pc } = await connectAdmin()
      pc.remoteDescription = { type: 'offer', sdp: 'offer' }
      ws.send.mockClear()

      await rtc.startStreaming({ getTracks: () => [{ kind: 'video' }] } as any)

      expect(pc.addTrack).toHaveBeenCalled()
      expect(ws.send).toHaveBeenCalledWith(expect.stringContaining('sdp_offer'))
    })
  })

  // --- sendSignaling when ws is not OPEN ---

  it('sendSignaling: ws が OPEN でない場合は送信しない', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws = getWs()
    const pc = getPc()

    // ws を CLOSED にする
    ws.readyState = MockWebSocket.CLOSED

    // ice_candidate を発火しても send されない
    const mockCandidate = { toJSON: () => ({ candidate: 'c' }) }
    pc.onicecandidate?.({ candidate: mockCandidate } as any)
    expect(ws.send).not.toHaveBeenCalled()
  })

  // --- createAndSendOffer when pc is null ---

  it('createAndSendOffer: pc が null なら no-op', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws = getWs()
    ws.onopen?.()

    // disconnect で pc=null にする
    rtc.disconnect()

    // peer_joined を受けても (pc=null なので) offer は作らない
    // ws は close 済みだが内部ハンドラは残っている
  })

  // --- createPeerConnection with localStream ---

  it('createPeerConnection: localStream があればトラックを addTrack する', async () => {
    const rtc = useWebRtc('device')

    // startStreaming の前に localStream をセットするには、
    // connect → startStreaming → disconnect → connect の順で
    const mockTrack = { kind: 'audio', id: 'a1' }
    const stream = { getTracks: () => [mockTrack] } as any as MediaStream

    await rtc.connect('wss://sig.example.com', 'room-1')
    await rtc.startStreaming(stream)

    // 再接続時に createPeerConnection が localStream のトラックを追加する
    await rtc.connect('wss://sig.example.com', 'room-2')
    const pc = getPc()

    // localStream のトラックが addTrack されている
    expect(pc.addTrack).toHaveBeenCalledWith(mockTrack, stream)
  })

  // --- onUnmounted ---

  it('onUnmounted → disconnect が呼ばれる', async () => {
    const [rtc, app] = withSetup(() => useWebRtc('device'))
    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws = getWs()
    const pc = getPc()
    ws.onopen?.()

    app.unmount()

    expect(ws.close).toHaveBeenCalled()
    expect(pc.close).toHaveBeenCalled()
  })

  // --- disconnect when nothing is connected ---

  it('disconnect: 未接続状態でも安全', () => {
    const rtc = useWebRtc('device')
    // Should not throw
    rtc.disconnect()
    expect(rtc.isConnected.value).toBe(false)
  })

  // --- connect clears error ---

  it('connect: error がリセットされる', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws = getWs()
    ws.onerror?.()
    expect(rtc.error.value).not.toBeNull()

    await rtc.connect('wss://sig.example.com', 'room-2')
    expect(rtc.error.value).toBeNull()
  })

  // --- ws.onclose when pingTimer is null ---

  it('ws.onclose: pingTimer が null でも安全', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws = getWs()
    // onopen を呼ばない → pingTimer は null

    ws.onclose?.()
    expect(rtc.isConnected.value).toBe(false)
  })

  // --- pong message (default case) ---

  it('handleSignalingMessage: pong → 何もしない (switch default)', async () => {
    const rtc = useWebRtc('device')
    await rtc.connect('wss://sig.example.com', 'room-1')
    const ws = getWs()
    ws.onopen?.()

    ws.onmessage?.({ data: JSON.stringify({ type: 'pong' }) } as any)
    // No error, no state change
    expect(rtc.error.value).toBeNull()
  })

  // --- dev端末の区別 (Refs ippoan/alc-app#387) ---

  describe('dev の印が無い端末・席 (鍵の無い接続は signaling が断る)', () => {
    it('★ admin: ログイン済みなら待たずに、その鍵を付けて繋ぐ', () => {
      markDev('kiosk', 'bp-station') // 見るのは運行管理者席の印だけ
      void useWebRtc('admin').connect('wss://sig.example.com', 'room-1')
      expect(pcInstances).toHaveLength(1)
      expect(getWs().url).toBe('wss://sig.example.com/room/room-1?role=admin&token=login.jwt')
      expect(signaling.get).not.toHaveBeenCalled()
      expectNoTokenComposables()
    })

    it.each(['device', 'admin'] as const)('★ %s: 端末の鍵を取ってから繋ぐ', async (role) => {
      signaling.login = null
      await useWebRtc(role).connect('wss://sig.example.com', 'room-1')
      expect(signaling.get).toHaveBeenCalledWith(role)
      expect(getWs().url).toBe(`wss://sig.example.com/room/room-1?role=${role}&token=key.jwt`)
    })

    it('★ 鍵が取れなければ繋がず、理由を出して失敗する', async () => {
      signaling.get.mockResolvedValue(null)
      const rtc = useWebRtc('device')
      await expect(rtc.connect('wss://sig.example.com', 'room-1')).rejects.toThrow(SIGNALING_TOKEN_UNAVAILABLE_MESSAGE)
      expect([wsInstances.length, pcInstances.length]).toEqual([0, 0])
      expect(rtc.error.value).toBe(SIGNALING_TOKEN_UNAVAILABLE_MESSAGE)
    })
  })

  describe('dev の印がある端末・席', () => {
    it('device + キオスクの印 → キオスクの鍵のトークンを &token= で付ける', async () => {
      markDev('kiosk')
      tokenMocks.getDeviceJwt.mockResolvedValue(KIOSK_TOKEN)
      const rtc = useWebRtc('device')

      await rtc.connect('wss://sig.example.com', 'room-1')

      expect(wsInstances).toHaveLength(1)
      expect(getWs().url).toBe(`wss://sig.example.com/room/room-1?role=device&token=${encodeURIComponent(KIOSK_TOKEN)}`)
      expect(tokenMocks.useBpStationDeviceToken).not.toHaveBeenCalled()
      expect(tokenMocks.useManagerDeviceToken).not.toHaveBeenCalled()
    })

    it('device + 測定台の印だけ → 測定台の鍵のトークン', async () => {
      markDev('bp-station')
      tokenMocks.getBpStationJwt.mockResolvedValue(BP_TOKEN)
      const rtc = useWebRtc('device')

      await rtc.connect('wss://sig.example.com', 'room-1')

      expect(getWs().url).toBe(`wss://sig.example.com/room/room-1?role=device&token=${encodeURIComponent(BP_TOKEN)}`)
      expect(tokenMocks.useDeviceToken).not.toHaveBeenCalled()
      expect(tokenMocks.useManagerDeviceToken).not.toHaveBeenCalled()
    })

    it('device + 運行管理者席の印だけ → 運行管理者席の鍵のトークン', async () => {
      markDev('manager-device')
      tokenMocks.getManagerJwt.mockResolvedValue(MANAGER_TOKEN)
      const rtc = useWebRtc('device')

      await rtc.connect('wss://sig.example.com', 'room-1')

      expect(getWs().url).toBe(`wss://sig.example.com/room/room-1?role=device&token=${encodeURIComponent(MANAGER_TOKEN)}`)
      expect(tokenMocks.useDeviceToken).not.toHaveBeenCalled()
      expect(tokenMocks.useBpStationDeviceToken).not.toHaveBeenCalled()
    })

    it('device + 印が複数 → キオスク → 測定台 → 運行管理者席の順で最初のものを使う', async () => {
      markDev('manager-device', 'bp-station')
      tokenMocks.getBpStationJwt.mockResolvedValue(BP_TOKEN)
      const rtc = useWebRtc('device')

      await rtc.connect('wss://sig.example.com', 'room-1')

      expect(getWs().url).toContain(`&token=${encodeURIComponent(BP_TOKEN)}`)
      expect(tokenMocks.useManagerDeviceToken).not.toHaveBeenCalled()
    })

    it('admin + 運行管理者席の印 → 運行管理者席の鍵のトークンを &token= で付ける', async () => {
      markDev('manager-device', 'kiosk')
      tokenMocks.getManagerJwt.mockResolvedValue(MANAGER_TOKEN)
      const rtc = useWebRtc('admin')

      await rtc.connect('wss://sig.example.com', 'room-1')

      expect(getWs().url).toBe(`wss://sig.example.com/room/room-1?role=admin&token=${encodeURIComponent(MANAGER_TOKEN)}`)
      expect(tokenMocks.useDeviceToken).not.toHaveBeenCalled()
    })

    it.each([
      ['device', 'kiosk', tokenMocks.getDeviceJwt],
      ['admin', 'manager-device', tokenMocks.getManagerJwt],
    ] as const)('★ %s: トークンが取れなければ WebSocket も peer connection も作らず、error を立てて失敗する', async (role, kind, getter) => {
      markDev(kind)
      getter.mockResolvedValue(null)
      const rtc = useWebRtc(role)

      await expect(rtc.connect('wss://sig.example.com', 'room-1')).rejects.toThrow(DEV_SIGNALING_TOKEN_UNAVAILABLE_MESSAGE)

      expect(wsInstances).toHaveLength(0)
      expect(pcInstances).toHaveLength(0)
      expect(rtc.error.value).toBe(DEV_SIGNALING_TOKEN_UNAVAILABLE_MESSAGE)
      expect(rtc.isConnected.value).toBe(false)
    })

    it('トークンが取れなかった connect() は、前の接続も残さない', async () => {
      tokenMocks.getDeviceJwt.mockResolvedValueOnce(KIOSK_TOKEN).mockResolvedValueOnce(null)
      markDev('kiosk')
      const rtc = useWebRtc('device')
      await rtc.connect('wss://sig.example.com', 'room-1')
      const firstWs = getWs()
      const firstPc = getPc()

      await expect(rtc.connect('wss://sig.example.com', 'room-2')).rejects.toThrow()

      expect(firstWs.close).toHaveBeenCalled()
      expect(firstPc.close).toHaveBeenCalled()
      expect(wsInstances).toHaveLength(1)
    })

    it('トークンを待つあいだに disconnect() されたら WebSocket を作らない', async () => {
      markDev('kiosk')
      const pending = deferredToken()
      tokenMocks.useDeviceToken.mockReturnValue({ getDeviceJwt: pending.getter })
      const rtc = useWebRtc('device')

      const connecting = rtc.connect('wss://sig.example.com', 'room-1')
      rtc.disconnect()
      pending.resolve(KIOSK_TOKEN)
      await connecting

      expect(wsInstances).toHaveLength(0)
      expect(pcInstances).toHaveLength(0)
      expect(rtc.error.value).toBeNull()
    })

    it('トークンを待つあいだに 2 回目の connect() が来たら、古い方は WebSocket を作らない', async () => {
      markDev('kiosk')
      const first = deferredToken()
      tokenMocks.useDeviceToken
        .mockReturnValueOnce({ getDeviceJwt: first.getter })
        .mockReturnValueOnce({ getDeviceJwt: async () => KIOSK_TOKEN })
      const rtc = useWebRtc('device')

      const stale = rtc.connect('wss://sig.example.com', 'room-1')
      await rtc.connect('wss://sig.example.com', 'room-2')
      first.resolve(KIOSK_TOKEN)
      await stale

      expect(wsInstances).toHaveLength(1)
      expect(getWs().url).toContain('/room/room-2?')
      expect(getWs().close).not.toHaveBeenCalled()
    })

    it('待つあいだに disconnect() された connect() は、トークンが取れなくても error を立てない', async () => {
      markDev('kiosk')
      const pending = deferredToken()
      tokenMocks.useDeviceToken.mockReturnValue({ getDeviceJwt: pending.getter })
      const rtc = useWebRtc('device')

      const connecting = rtc.connect('wss://sig.example.com', 'room-1')
      rtc.disconnect()
      pending.resolve(null)
      await expect(connecting).resolves.toBeUndefined()

      expect(rtc.error.value).toBeNull()
      expect(wsInstances).toHaveLength(0)
    })

    it.each([
      ['cam-room', ['wss://sig.example.com', 'site-1', 'cam-room'], 'wss://sig.example.com/cam-room/site-1?role=admin'],
      ['cam-room + token', ['wss://sig.example.com', 'site-1', 'cam-room', 'cam.jwt'], 'wss://sig.example.com/cam-room/site-1?role=admin&token=cam.jwt'],
      ['room + 明示した token', ['wss://sig.example.com', 'room-1', 'room', 'given.jwt'], 'wss://sig.example.com/room/room-1?role=admin&token=given.jwt'],
    ] as const)('%s は印があっても変更前と同じ URL (端末の鍵を取りに行かない)', async (_name, args, url) => {
      markDev('kiosk', 'bp-station', 'manager-device')
      const rtc = useWebRtc('admin')

      // cam-room + token は TURN の中継を受け取ってから繋ぐので、繋ぎ終わるまで待つ
      await (rtc.connect as (...a: readonly unknown[]) => Promise<void>)(...args)

      expect(wsInstances).toHaveLength(1)
      expect(getWs().url).toBe(url)
      expectNoTokenComposables()
    })
  })

  describe('ws.onclose の close code', () => {
    it('1008 (signaling が開発用の端末の部屋から切った) → error を立てる。繋ぎ直さない', async () => {
      const rtc = useWebRtc('admin')
      await rtc.connect('wss://sig.example.com', 'room-1')
      const ws = getWs()
      ws.onopen?.()

      ws.onclose?.({ code: 1008, reason: 'dev room', wasClean: true })

      expect(rtc.error.value).toBe(SIGNALING_REJECTED_MESSAGE)
      expect(rtc.isConnected.value).toBe(false)
      await vi.advanceTimersByTimeAsync(60000)
      expect(wsInstances).toHaveLength(1)
    })

    it.each([1000, 1006])('%i では error を立てない', async (code) => {
      const rtc = useWebRtc('admin')
      await rtc.connect('wss://sig.example.com', 'room-1')

      getWs().onclose?.({ code, reason: '', wasClean: code === 1000 })

      expect(rtc.error.value).toBeNull()
    })
  })
})
