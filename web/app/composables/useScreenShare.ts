import { screenShareRoomId, type ScreenShareTarget } from '~/utils/it-tenko'

/** 「管理者が画面共有を終了しました」を出しておく時間 */
export const SCREEN_SHARE_ENDED_NOTICE_MS = 5000

export function useScreenShare() {
  // 見る側 (管理者) が打った文字を受ける口も開く (`chat`)
  const webRtc = useWebRtc('device', { chat: true })

  const isSharing = ref(false)
  /** 「画面共有」を押してから、共有が始まる (`isSharing`) か失敗して抜けるまで */
  const isStarting = ref(false)
  const roomId = ref<string | null>(null)
  /** いまの共有の見せる先 (共有していない間は最後に選んだ先のまま) */
  const target = ref<ScreenShareTarget>('manager')
  const error = ref<string | null>(null)

  const isMuted = ref(false)
  /** 運行管理者の「画面共有を終了」で止まった直後か (数秒で false に戻る) */
  const endedByAdmin = ref(false)

  let screenStream: MediaStream | null = null
  let micStream: MediaStream | null = null
  let endedTimer: ReturnType<typeof setTimeout> | null = null

  function clearEndedNotice() {
    if (endedTimer) { clearTimeout(endedTimer); endedTimer = null }
    endedByAdmin.value = false
  }

  /**
   * 共有を始める。`token` はシステム管理者に見せる共有 (`sysadmin`) で送る端末の鍵
   * (signaling は screen-sys- の部屋に鍵を求める)。運行管理者席向けは付けない (今までどおり)。
   * `source` を渡すと、共有する画面を選ぶ窓を出さずにその映像を送る (USB でつないだ携帯の画面。`PhoneShare`)
   */
  async function startSharing(signalingUrl: string, to: ScreenShareTarget = 'manager', token?: string, source?: MediaStream) {
    if (isStarting.value || isSharing.value) return
    target.value = to
    isStarting.value = true
    try {
      await beginSharing(signalingUrl, token, source)
    } finally {
      isStarting.value = false
    }
  }

  async function beginSharing(signalingUrl: string, token: string | undefined, source: MediaStream | undefined) {
    error.value = null
    clearEndedNotice()
    try {
      screenStream = source ?? await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: 'monitor' }, audio: false })
    } catch {
      error.value = '画面共有の許可が得られませんでした'
      return
    }

    // ユーザーが共有停止ボタンを押した場合
    const videoTrack = screenStream.getVideoTracks()[0]
    if (videoTrack) {
      videoTrack.onended = () => stopSharing()
    }

    // マイク音声を取得して合成
    let streamToSend: MediaStream = screenStream
    try {
      micStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false })
      streamToSend = new MediaStream([
        ...screenStream.getVideoTracks(),
        ...micStream.getAudioTracks(),
      ])
    } catch (e) {
      console.warn('[ScreenShare] getUserMedia failed, continuing without mic:', e)
    }

    const id = screenShareRoomId(crypto.randomUUID(), target.value)
    roomId.value = id

    const wsUrl = signalingUrl.replace(/^https/, 'wss').replace(/^http:/, 'ws:')
    try {
      await webRtc.connect(wsUrl, id, 'room', token)
      await webRtc.startStreaming(streamToSend)
      isSharing.value = true
    } catch {
      screenStream.getTracks().forEach(t => t.stop())
      screenStream = null
      micStream?.getTracks().forEach(t => t.stop())
      micStream = null
      roomId.value = null
      error.value = 'シグナリングサーバーへの接続に失敗しました'
    }
  }

  function toggleMute() {
    isMuted.value = !isMuted.value

    // Android bridge: OS レベルでマイクミュート
    const android = (window as any).Android
    if (android?.setMicMuted) {
      android.setMicMuted(isMuted.value)
    }

    // Web 標準: track.enabled でミュート
    if (micStream) {
      for (const track of micStream.getAudioTracks()) {
        track.enabled = !isMuted.value
      }
    }
  }

  function stopSharing() {
    screenStream?.getTracks().forEach(t => t.stop())
    screenStream = null
    micStream?.getTracks().forEach(t => t.stop())
    micStream = null
    webRtc.disconnect()
    isSharing.value = false
    roomId.value = null
    isMuted.value = false
  }

  // 運行管理者が「画面共有を終了」を押した: 共有を止め、その旨を数秒出す。
  // 見る側が抜けただけ (`peer_left`)・回線の瞬断では止めない
  watch(webRtc.endShareCount, () => {
    stopSharing()
    clearEndedNotice()
    endedByAdmin.value = true
    endedTimer = setTimeout(clearEndedNotice, SCREEN_SHARE_ENDED_NOTICE_MS)
  })

  // 共有を始めている途中と共有中は、新版への載せ替えのリロードを止める (Refs ippoan/alc-app#387)。
  // 送る側はどのタブでも載っているので、待機中の画面が「安全」と申告していてもこれが優先する
  useKioskScreen().declareReloadBlocked(() => isStarting.value || isSharing.value)

  onUnmounted(() => {
    clearEndedNotice()
    stopSharing()
  })

  return {
    isSharing: readonly(isSharing),
    roomId: readonly(roomId),
    target: readonly(target),
    isStarting: readonly(isStarting),
    error: readonly(error),
    isPeerConnected: webRtc.isPeerConnected,
    isConnected: webRtc.isConnected,
    isMuted: readonly(isMuted),
    endedByAdmin: readonly(endedByAdmin),
    remoteStream: webRtc.remoteStream,
    /** 管理者から届いた文字 (古い順。共有をやめると空になる) */
    receivedTexts: webRtc.receivedTexts,
    /** 管理者から届いた画像 (古い順。共有をやめると空になる) */
    receivedImages: webRtc.receivedImages,
    /** 管理者のリモートポインタを受ける (`utils/remote-pointer.ts`)。止める関数を返す */
    onPointer: webRtc.onPointer,
    /** 文字の口が開いているか (開いたら携帯のボタンを知らせる。`PhoneShare`) */
    isChatOpen: webRtc.isChatOpen,
    sendPhoneInfo: webRtc.sendPhoneInfo,
    /** システム管理者へファイルを送れるか・送っている様子・送る (`utils/share-file.ts`。運行管理者向けでは送れない) */
    canSendFile: webRtc.canSendFile,
    fileSend: webRtc.fileSend,
    sendFile: webRtc.sendFile,
    startSharing,
    stopSharing,
    toggleMute,
  }
}
