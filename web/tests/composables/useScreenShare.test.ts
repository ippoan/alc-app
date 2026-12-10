import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { nextTick, ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { withSetup } from '../helpers/with-setup'

// --- Mock useWebRtc ---
const mockConnect = vi.fn().mockResolvedValue(undefined)
const mockStartStreaming = vi.fn().mockResolvedValue(undefined)
const mockDisconnect = vi.fn()

const { useWebRtcMock } = vi.hoisted(() => ({
  useWebRtcMock: vi.fn(() => ({})),
}))

mockNuxtImport('useWebRtc', () => useWebRtcMock)

// Import AFTER mock setup
import { SCREEN_SHARE_ENDED_NOTICE_MS, useScreenShare } from '~/composables/useScreenShare'
import { readReloadContext, resetReloadContext } from '~/composables/useKioskScreen'

// --- Helpers ---
function createMockVideoTrack() {
  return {
    kind: 'video',
    stop: vi.fn(),
    onended: null as any,
    enabled: true,
  }
}

function createMockAudioTrack() {
  return {
    kind: 'audio',
    stop: vi.fn(),
    enabled: true,
  }
}

function createMockStream(videoTracks: any[] = [], audioTracks: any[] = []) {
  return {
    getTracks: () => [...videoTracks, ...audioTracks],
    getVideoTracks: () => videoTracks,
    getAudioTracks: () => audioTracks,
  } as any as MediaStream
}

// --- Mock crypto.randomUUID ---
vi.stubGlobal('crypto', { randomUUID: () => 'test-uuid-1234' })

describe('useScreenShare', () => {
  let mockGetDisplayMedia: ReturnType<typeof vi.fn>
  let mockGetUserMedia: ReturnType<typeof vi.fn>
  // useWebRtc が受けた「画面共有を終了」の合図の連番 / 相手 (見る側) が居るか
  let endShareCount: ReturnType<typeof ref<number>>
  // 文字の口が開いているか / その端末でできることを送った記録
  let isChatOpen: ReturnType<typeof ref<boolean>>
  const mockSendCaps = vi.fn()
  let isPeerConnected: ReturnType<typeof ref<boolean>>

  afterEach(() => {
    vi.useRealTimers()
  })

  beforeEach(() => {
    vi.clearAllMocks()

    // clearAllMocks で実装がリセットされるので再設定
    mockConnect.mockResolvedValue(undefined)
    mockStartStreaming.mockResolvedValue(undefined)

    const videoTrack = createMockVideoTrack()
    const audioTrack = createMockAudioTrack()

    mockGetDisplayMedia = vi.fn().mockResolvedValue(createMockStream([videoTrack]))
    mockGetUserMedia = vi.fn().mockResolvedValue(createMockStream([], [audioTrack]))

    vi.stubGlobal('navigator', {
      mediaDevices: {
        getDisplayMedia: mockGetDisplayMedia,
        getUserMedia: mockGetUserMedia,
      },
    })

    endShareCount = ref(0)
    isPeerConnected = ref(false)
    isChatOpen = ref(false)
    useWebRtcMock.mockReturnValue({
      isChatOpen,
      sendCaps: mockSendCaps,
      receivedTexts: ref([]),
      receivedImages: ref([]),
      isConnected: ref(false),
      isPeerConnected,
      remoteStream: ref(null),
      error: ref(null),
      endShareCount,
      connect: mockConnect,
      startStreaming: mockStartStreaming,
      disconnect: mockDisconnect,
    })
  })

  // --- 初期値 ---

  it('初期値が正しい', () => {
    const ss = useScreenShare()
    expect(ss.isSharing.value).toBe(false)
    expect(ss.roomId.value).toBeNull()
    expect(ss.error.value).toBeNull()
    expect(ss.isMuted.value).toBe(false)
  })

  // --- startSharing: 正常フロー ---

  it('startSharing: 画面共有+マイク取得+接続+ストリーミング開始', async () => {
    const ss = useScreenShare()
    await ss.startSharing('https://sig.example.com')

    expect(mockGetDisplayMedia).toHaveBeenCalledWith({ video: { displaySurface: 'monitor' }, audio: false })
    expect(mockGetUserMedia).toHaveBeenCalledWith({ audio: true, video: false })
    expect(mockConnect).toHaveBeenCalledWith('wss://sig.example.com', 'screen-test-uuid-1234', 'room', undefined)
    expect(mockStartStreaming).toHaveBeenCalled()
    expect(ss.isSharing.value).toBe(true)
    expect(ss.roomId.value).toBe('screen-test-uuid-1234')
  })

  it('★ startSharing(…, sysadmin): システム管理者向けの部屋 (screen-sys-) で共有し、見せる先を覚える', async () => {
    const ss = useScreenShare()
    expect(ss.target.value).toBe('manager')
    await ss.startSharing('https://sig.example.com', 'sysadmin', 'device-jwt')

    // screen-sys- の部屋は端末の鍵を付けて入る (signaling が鍵とテナントを求める)
    expect(mockConnect).toHaveBeenCalledWith('wss://sig.example.com', 'screen-sys-test-uuid-1234', 'room', 'device-jwt')
    expect(ss.roomId.value).toBe('screen-sys-test-uuid-1234')
    expect(ss.target.value).toBe('sysadmin')
  })

  it('★ startSharing: 共有中・始めている途中に呼んでも 2 本目を始めない', async () => {
    const ss = useScreenShare()
    const first = ss.startSharing('https://sig.example.com')
    expect(ss.isStarting.value).toBe(true)
    await ss.startSharing('https://sig.example.com', 'sysadmin')
    await first
    expect(ss.isStarting.value).toBe(false)
    await ss.startSharing('https://sig.example.com', 'sysadmin')

    expect(mockGetDisplayMedia).toHaveBeenCalledTimes(1)
    expect(ss.target.value).toBe('manager')
  })

  it('startSharing: http → ws に変換', async () => {
    const ss = useScreenShare()
    await ss.startSharing('http://localhost:8787')

    expect(mockConnect).toHaveBeenCalledWith('ws://localhost:8787', 'screen-test-uuid-1234', 'room', undefined)
  })

  // --- startSharing: 画面共有拒否 ---

  it('startSharing: getDisplayMedia 拒否 → error 設定、接続しない', async () => {
    mockGetDisplayMedia.mockRejectedValue(new Error('Permission denied'))

    const ss = useScreenShare()
    await ss.startSharing('https://sig.example.com')

    expect(ss.error.value).toBe('画面共有の許可が得られませんでした')
    expect(ss.isSharing.value).toBe(false)
    expect(mockConnect).not.toHaveBeenCalled()
  })

  // --- startSharing: マイク取得失敗 → 画面のみで続行 ---

  it('startSharing: getUserMedia 失敗 → 画面のみでストリーミング', async () => {
    mockGetUserMedia.mockRejectedValue(new Error('No mic'))
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const ss = useScreenShare()
    await ss.startSharing('https://sig.example.com')

    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('[ScreenShare] getUserMedia failed'),
      expect.any(Error),
    )
    expect(ss.isSharing.value).toBe(true)
    // startStreaming は screenStream のみで呼ばれる
    expect(mockStartStreaming).toHaveBeenCalled()

    warnSpy.mockRestore()
  })

  // --- startSharing: シグナリング接続失敗 ---

  it('startSharing: connect 失敗 → ストリーム停止 + error', async () => {
    const videoTrack = createMockVideoTrack()
    const audioTrack = createMockAudioTrack()
    mockGetDisplayMedia.mockResolvedValue(createMockStream([videoTrack]))
    mockGetUserMedia.mockResolvedValue(createMockStream([], [audioTrack]))
    mockConnect.mockRejectedValue(new Error('ws failed'))

    const ss = useScreenShare()
    await ss.startSharing('https://sig.example.com')

    expect(ss.error.value).toBe('シグナリングサーバーへの接続に失敗しました')
    expect(ss.isSharing.value).toBe(false)
    expect(ss.roomId.value).toBeNull()
    expect(videoTrack.stop).toHaveBeenCalled()
    expect(audioTrack.stop).toHaveBeenCalled()
  })

  it('startSharing: startStreaming 失敗 → ストリーム停止 + error', async () => {
    const videoTrack = createMockVideoTrack()
    mockGetDisplayMedia.mockResolvedValue(createMockStream([videoTrack]))
    mockGetUserMedia.mockRejectedValue(new Error('No mic'))
    mockStartStreaming.mockRejectedValue(new Error('streaming failed'))
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    const ss = useScreenShare()
    await ss.startSharing('https://sig.example.com')

    expect(ss.error.value).toBe('シグナリングサーバーへの接続に失敗しました')
    expect(videoTrack.stop).toHaveBeenCalled()
    expect(ss.isSharing.value).toBe(false)
  })

  // --- stopSharing ---

  it('stopSharing: ストリーム停止 + disconnect + 状態リセット', async () => {
    const videoTrack = createMockVideoTrack()
    const audioTrack = createMockAudioTrack()
    mockGetDisplayMedia.mockResolvedValue(createMockStream([videoTrack]))
    mockGetUserMedia.mockResolvedValue(createMockStream([], [audioTrack]))

    const ss = useScreenShare()
    await ss.startSharing('https://sig.example.com')
    expect(ss.isSharing.value).toBe(true)

    ss.stopSharing()

    expect(videoTrack.stop).toHaveBeenCalled()
    expect(audioTrack.stop).toHaveBeenCalled()
    expect(mockDisconnect).toHaveBeenCalled()
    expect(ss.isSharing.value).toBe(false)
    expect(ss.roomId.value).toBeNull()
    expect(ss.isMuted.value).toBe(false)
  })

  it('stopSharing: ストリームが null でも安全', () => {
    const ss = useScreenShare()
    // Should not throw
    ss.stopSharing()
    expect(mockDisconnect).toHaveBeenCalled()
    expect(ss.isSharing.value).toBe(false)
  })

  // --- videoTrack.onended ---

  it('videoTrack.onended → stopSharing が呼ばれる', async () => {
    const videoTrack = createMockVideoTrack()
    mockGetDisplayMedia.mockResolvedValue(createMockStream([videoTrack]))

    const ss = useScreenShare()
    await ss.startSharing('https://sig.example.com')
    expect(ss.isSharing.value).toBe(true)

    // ユーザーが共有停止ボタンを押した
    videoTrack.onended?.()

    expect(ss.isSharing.value).toBe(false)
    expect(mockDisconnect).toHaveBeenCalled()
  })

  // --- toggleMute ---

  it('toggleMute: isMuted を切り替え + mic track.enabled を変更', async () => {
    const audioTrack = createMockAudioTrack()
    mockGetUserMedia.mockResolvedValue(createMockStream([], [audioTrack]))

    const ss = useScreenShare()
    await ss.startSharing('https://sig.example.com')

    ss.toggleMute()
    expect(ss.isMuted.value).toBe(true)
    expect(audioTrack.enabled).toBe(false)

    ss.toggleMute()
    expect(ss.isMuted.value).toBe(false)
    expect(audioTrack.enabled).toBe(true)
  })

  it('toggleMute: Android bridge setMicMuted を呼ぶ', async () => {
    const setMicMuted = vi.fn()
    ;(window as any).Android = { setMicMuted }

    const ss = useScreenShare()
    await ss.startSharing('https://sig.example.com')

    ss.toggleMute()
    expect(setMicMuted).toHaveBeenCalledWith(true)

    ss.toggleMute()
    expect(setMicMuted).toHaveBeenCalledWith(false)

    delete (window as any).Android
  })

  it('toggleMute: Android bridge がない場合も安全', async () => {
    delete (window as any).Android

    const ss = useScreenShare()
    await ss.startSharing('https://sig.example.com')

    // Should not throw
    ss.toggleMute()
    expect(ss.isMuted.value).toBe(true)
  })

  it('toggleMute: micStream が null でも安全', () => {
    const ss = useScreenShare()
    // micStream は null (startSharing していない)
    ss.toggleMute()
    expect(ss.isMuted.value).toBe(true)
  })

  // --- onUnmounted ---

  it('onUnmounted → stopSharing が呼ばれる', async () => {
    const videoTrack = createMockVideoTrack()
    const audioTrack = createMockAudioTrack()
    mockGetDisplayMedia.mockResolvedValue(createMockStream([videoTrack]))
    mockGetUserMedia.mockResolvedValue(createMockStream([], [audioTrack]))

    const [ss, app] = withSetup(() => useScreenShare())
    await ss.startSharing('https://sig.example.com')
    expect(ss.isSharing.value).toBe(true)

    app.unmount()

    expect(videoTrack.stop).toHaveBeenCalled()
    expect(audioTrack.stop).toHaveBeenCalled()
    expect(mockDisconnect).toHaveBeenCalled()
  })

  // --- startSharing: error リセット ---

  it('startSharing: error がリセットされる', async () => {
    mockGetDisplayMedia.mockRejectedValueOnce(new Error('fail'))

    const ss = useScreenShare()
    await ss.startSharing('https://sig.example.com')
    expect(ss.error.value).not.toBeNull()

    // 2回目の startSharing で error リセット
    mockGetDisplayMedia.mockResolvedValue(createMockStream([createMockVideoTrack()]))
    await ss.startSharing('https://sig.example.com')
    expect(ss.error.value).toBeNull()
  })

  // --- webRtc props are passed through ---

  it('isPeerConnected, isConnected, remoteStream は webRtc から渡される', () => {
    const ss = useScreenShare()
    // These are the refs from the mock
    expect(ss.isPeerConnected.value).toBe(false)
    expect(ss.isConnected.value).toBe(false)
    expect(ss.remoteStream.value).toBeNull()
  })

  // --- screenStream without video tracks ---

  it('startSharing: videoTrack がない場合は onended を設定しない', async () => {
    mockGetDisplayMedia.mockResolvedValue(createMockStream([], []))

    const ss = useScreenShare()
    await ss.startSharing('https://sig.example.com')
    // No error, just no onended handler
    expect(ss.isSharing.value).toBe(true)
  })

  // --- connect failure with micStream cleanup ---

  it('startSharing: connect 失敗時、micStream が null でも安全', async () => {
    mockGetDisplayMedia.mockResolvedValue(createMockStream([createMockVideoTrack()]))
    mockGetUserMedia.mockRejectedValue(new Error('No mic'))
    mockConnect.mockRejectedValue(new Error('ws failed'))
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    const ss = useScreenShare()
    await ss.startSharing('https://sig.example.com')

    // micStream is null because getUserMedia failed
    expect(ss.error.value).toBe('シグナリングサーバーへの接続に失敗しました')
    expect(ss.isSharing.value).toBe(false)
  })

  // --- 運行管理者の「画面共有を終了」 ---

  describe('運行管理者からの終了の合図 (endShareCount)', () => {
    const TIMERS = { toFake: ['setTimeout', 'clearTimeout'] as ('setTimeout' | 'clearTimeout')[] }

    it('合図で共有を止め、endedByAdmin が数秒だけ立つ', async () => {
      vi.useFakeTimers(TIMERS)
      const videoTrack = createMockVideoTrack()
      mockGetDisplayMedia.mockResolvedValue(createMockStream([videoTrack]))
      const [ss, app] = withSetup(() => useScreenShare())
      await ss.startSharing('https://sig.example.com')
      expect(ss.isSharing.value).toBe(true)
      expect(ss.endedByAdmin.value).toBe(false)

      endShareCount.value = 1
      await nextTick()
      expect(ss.isSharing.value).toBe(false)
      expect(ss.roomId.value).toBeNull()
      expect(videoTrack.stop).toHaveBeenCalled()
      expect(mockDisconnect).toHaveBeenCalled()
      expect(ss.endedByAdmin.value).toBe(true)

      vi.advanceTimersByTime(SCREEN_SHARE_ENDED_NOTICE_MS - 1)
      expect(ss.endedByAdmin.value).toBe(true)
      vi.advanceTimersByTime(1)
      expect(ss.endedByAdmin.value).toBe(false)
      app.unmount()
    })

    it('★ 見る側が抜けただけ (peer_left = isPeerConnected が false) では止まらない', async () => {
      const [ss, app] = withSetup(() => useScreenShare())
      await ss.startSharing('https://sig.example.com')
      isPeerConnected.value = true
      await nextTick()
      isPeerConnected.value = false
      await nextTick()

      expect(ss.isSharing.value).toBe(true)
      expect(ss.endedByAdmin.value).toBe(false)
      expect(mockDisconnect).not.toHaveBeenCalled()
      app.unmount()
    })

    it('合図が続けて来たら、消えるまでの時間は後の合図から数え直す', async () => {
      vi.useFakeTimers(TIMERS)
      const [ss, app] = withSetup(() => useScreenShare())

      endShareCount.value = 1
      await nextTick()
      vi.advanceTimersByTime(SCREEN_SHARE_ENDED_NOTICE_MS - 1000)
      endShareCount.value = 2
      await nextTick()
      vi.advanceTimersByTime(SCREEN_SHARE_ENDED_NOTICE_MS - 1)
      expect(ss.endedByAdmin.value).toBe(true)
      vi.advanceTimersByTime(1)
      expect(ss.endedByAdmin.value).toBe(false)
      app.unmount()
    })

    it('もう一度共有を始めたら、その場で消える', async () => {
      vi.useFakeTimers(TIMERS)
      const [ss, app] = withSetup(() => useScreenShare())
      endShareCount.value = 1
      await nextTick()
      expect(ss.endedByAdmin.value).toBe(true)

      await ss.startSharing('https://sig.example.com')
      expect(ss.endedByAdmin.value).toBe(false)
      expect(ss.isSharing.value).toBe(true)
      // 前の合図の時間切れが、後から何かを消すことはない
      vi.advanceTimersByTime(SCREEN_SHARE_ENDED_NOTICE_MS)
      expect(ss.isSharing.value).toBe(true)
      app.unmount()
    })

    it('出ている間に画面が消えたら、時間切れを待たずに片付ける', async () => {
      vi.useFakeTimers(TIMERS)
      const [ss, app] = withSetup(() => useScreenShare())
      endShareCount.value = 1
      await nextTick()
      expect(ss.endedByAdmin.value).toBe(true)

      app.unmount()
      expect(ss.endedByAdmin.value).toBe(false)
      expect(vi.getTimerCount()).toBe(0)
    })
  })

  // 共有を始めている途中と共有中は、新版への載せ替えのリロードを止める (Refs ippoan/alc-app#387)。
  // 読むのは plugin と同じ口 (`readReloadContext`)
  describe('新版への載せ替えを止める申告', () => {
    const blocked = () => readReloadContext().blocked

    beforeEach(() => {
      resetReloadContext()
    })

    it('★ 何もしていなければ止めない', () => {
      const [, app] = withSetup(() => useScreenShare())
      expect(blocked()).toBe(0)
      app.unmount()
    })

    it('★ ボタンを押してから共有が始まるまで (許可・マイク・接続の応答待ち) も、共有中も止める', async () => {
      let allow!: (stream: MediaStream) => void
      mockGetDisplayMedia.mockImplementation(() => new Promise((resolve) => { allow = resolve }))
      let connected!: () => void
      mockConnect.mockImplementation(() => new Promise<void>((resolve) => { connected = resolve }))

      const [ss, app] = withSetup(() => useScreenShare())
      const started = ss.startSharing('https://sig.example.com')
      // 許可のダイアログが出ている
      expect(ss.isSharing.value).toBe(false)
      expect(blocked()).toBe(1)

      allow(createMockStream([createMockVideoTrack()]))
      await vi.waitFor(() => expect(mockConnect).toHaveBeenCalled())
      // 接続の応答待ち
      expect(ss.isSharing.value).toBe(false)
      expect(blocked()).toBe(1)

      connected()
      await started
      expect(ss.isSharing.value).toBe(true)
      expect(blocked()).toBe(1)

      ss.stopSharing()
      expect(blocked()).toBe(0)
      app.unmount()
    })

    it('★ 許可が得られずに抜けたら外れる', async () => {
      mockGetDisplayMedia.mockRejectedValue(new Error('Permission denied'))
      const [ss, app] = withSetup(() => useScreenShare())

      const started = ss.startSharing('https://sig.example.com')
      expect(blocked()).toBe(1)
      await started
      expect(ss.error.value).toBe('画面共有の許可が得られませんでした')
      expect(blocked()).toBe(0)
      app.unmount()
    })

    it('★ 接続の失敗で抜けたら外れる', async () => {
      mockConnect.mockRejectedValue(new Error('connect failed'))
      const [ss, app] = withSetup(() => useScreenShare())

      const started = ss.startSharing('https://sig.example.com')
      expect(blocked()).toBe(1)
      await started
      expect(ss.error.value).toBe('シグナリングサーバーへの接続に失敗しました')
      expect(ss.isSharing.value).toBe(false)
      expect(blocked()).toBe(0)
      app.unmount()
    })

    it('★ 運行管理者の「画面共有を終了」で止まったら外れる', async () => {
      const [ss, app] = withSetup(() => useScreenShare())
      await ss.startSharing('https://sig.example.com')
      expect(blocked()).toBe(1)

      endShareCount.value = 1
      await nextTick()
      expect(ss.isSharing.value).toBe(false)
      expect(blocked()).toBe(0)
      app.unmount()
    })

    it('★ 共有中に画面が消えたら申告を残さない', async () => {
      const [ss, app] = withSetup(() => useScreenShare())
      await ss.startSharing('https://sig.example.com')
      expect(blocked()).toBe(1)

      app.unmount()
      expect(blocked()).toBe(0)
    })
  })
})

describe('useScreenShare — その端末でできることを見る側へ知らせる', () => {
  it('★ 決まったら送り、文字の口が開くたび (つなぎ直しも) に送り直す。決まる前に開いても送らない', async () => {
    const isChatOpen = ref(false)
    const sendCaps = vi.fn()
    useWebRtcMock.mockReturnValue({
      isChatOpen, sendCaps, endShareCount: ref(0), isPeerConnected: ref(false), isConnected: ref(false),
      remoteStream: ref(null), receivedTexts: ref([]), receivedImages: ref([]),
      connect: vi.fn(), startStreaming: vi.fn(), disconnect: vi.fn(),
    })
    const [ss, app] = withSetup(() => useScreenShare())
    isChatOpen.value = true
    await nextTick()
    expect(sendCaps).not.toHaveBeenCalled()

    ss.setCaps({ canRestore: false })
    expect(sendCaps).toHaveBeenLastCalledWith({ canRestore: false })
    isChatOpen.value = false
    await nextTick()
    isChatOpen.value = true
    await nextTick()
    expect(sendCaps).toHaveBeenCalledTimes(2)
    app.unmount()
  })
})
