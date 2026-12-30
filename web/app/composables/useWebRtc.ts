import type { SignalingInMessage, SignalingOutMessage } from '~/types'
import type { DeviceTokenKind } from '~/utils/token-selection'
import { SIGNALING_TOKEN_UNAVAILABLE_MESSAGE } from '~/composables/useSignalingToken'
import { fetchCamIceServers } from '~/utils/cam-ice-servers'
import { SYSADMIN_SCREEN_SHARE_ROOM_PREFIX } from '~/utils/it-tenko'
import { isPhoneShareInfo, isRemotePointer, type PhoneShareInfo, type RemotePointer } from '~/utils/remote-pointer'
import {
  createShareFileReceiver, createShareFileSender, SHARE_FILE_MAX_BYTES, type ShareFile, type ShareFileSend,
} from '~/utils/share-file'
import {
  DEV_SIGNALING_TOKEN_UNAVAILABLE_MESSAGE,
  devSignalingToken,
  isDevDevice,
} from '~/utils/token-selection'

/**
 * signaling が close code 1008 で切ってきたときの文言 (Refs ippoan/alc-app#387)。
 * 開発用の端末の部屋に、開発用でない運行管理者が入っていた場合に signaling が切る。
 */
export const SIGNALING_REJECTED_MESSAGE = 'この通話には参加できません (開発用の端末の通話です)'
const CLOSE_POLICY_VIOLATION = 1008

/**
 * `/room` に繋ぐとき、**どの端末の鍵の dev の印を見るか** (role ごと。先頭から見て最初に
 * 印が立っているものを使う)。運行管理者は運行管理者席の鍵だけ。端末側はキオスクのほか、
 * 画面共有 (`useScreenShare`) が測定台・運行管理者席でも出るので 3 種を順に見る。
 */
const DEV_KINDS: Record<'device' | 'admin', DeviceTokenKind[]> = {
  admin: ['manager-device'],
  device: ['kiosk', 'bp-station', 'manager-device'],
}

/** 印が立っている鍵の getter。**印があるときにしか呼ばない** (composable の生成もそのときだけ)。 */
const DEV_TOKEN_GETTERS: Record<DeviceTokenKind, () => () => Promise<string | null>> = {
  'kiosk': () => useDeviceToken().getDeviceJwt,
  'bp-station': () => useBpStationDeviceToken().getBpStationJwt,
  'manager-device': () => useManagerDeviceToken().getManagerJwt,
}

export interface UseWebRtcOptions {
  /**
   * 自分のカメラ・マイクを繋いだ後から付ける (遠隔点呼の運行管理者)。相手の映像を先に受けるため、
   * 自分の映像を待たずに繋ぐ。届いた offer には音声・映像とも送受信で答えておき、後から来たトラックは
   * `replaceTrack` で載せる (載せ替えに再ネゴシエーションは要らない)。offer を受ける前に揃ったトラックは
   * 届く offer に答えるときに載るので、こちらから offer を出し直さない (相手の offer と衝突させない)
   */
  sendLater?: boolean
  /**
   * 画面共有の文字の口 (データチャネル `chat`) を作る。見る側 (admin) が打った文字を、共有している側 (device) に出す。
   * **両端で `negotiated` (id 固定) で作る** — ondatachannel を待たないので、どちらが先に作っても同じ口になり、
   * signaling は何も中継しない。**片方しか作っていなくても口は開く** (相手とつながれば open になる) ので、
   * open は相手が受け取れる印にはならない。作っていない相手に送った分は黙って捨てられる
   */
  chat?: boolean
}

/** 画面共有の文字の口のチャネル id (両端で同じ値) */
const CHAT_CHANNEL_ID = 1

/** 画面共有の文字の口に流す 1 通 */
export interface ShareText {
  text: string
  /** 受けた (送った) 時刻 (ms) */
  at: number
}

/** 画面共有の文字の口で送る画像 1 枚 (data URL。送る側で縮めてから送る) */
export interface ShareImage {
  src: string
  /** 受けた (送った) 時刻 (ms) */
  at: number
}

/**
 * 画像の data URL の上限 (文字数)。データチャネルの 1 通の上限 (Chrome は 256KiB) に収まるよう、
 * 送る側はこれより小さく縮めてから送る (`utils/share-image.ts`)。受ける側もこれを超えるものは捨てる
 */
export const SHARE_IMAGE_MAX_CHARS = 200_000


/** 画像の data URL か (大きさの上限も見る) */
function isImageDataUrl(src: unknown): src is string {
  return typeof src === 'string' && src.startsWith('data:image/') && src.length <= SHARE_IMAGE_MAX_CHARS
}

/** 画面共有の P2P が切れてから、接続を作り直すまで */
export const SHARE_REBUILD_MS = 3000

export function useWebRtc(role: 'device' | 'admin', options: UseWebRtcOptions = {}) {
  const isConnected = ref(false)
  const isPeerConnected = ref(false)
  /** 映像・操作の通り道 (P2P か中継) がつながっているか。`isPeerConnected` は相手が部屋に入っただけでも true */
  const isMediaConnected = ref(false)
  const remoteStream = ref<MediaStream | null>(null)
  const error = ref<string | null>(null)
  /**
   * 相手 (運行管理者) から「画面共有を終了」の合図を受けた回数。専用の callback は持たず、
   * 読む側 (`useScreenShare`) がこの連番を watch する (`useAlarmDevice` の `buttonPressCount` と同じ作法)
   */
  const endShareCount = ref(0)
  /**
   * 相手の device (遠隔点呼の kiosk) が入室時に自己申告した端末 ID。admin の側だけで埋まる。
   * 申告が無い・相手が居ない・切断したら null
   */
  const peerDeviceId = ref<string | null>(null)
  /**
   * 拠点カメラ (alc-cam の host) が offer に入れてくる首振り用のデータチャネル `ptz`。admin の側だけで埋まる。
   * 古い host・他の device は出さないので null のまま。読む側は `useCamPtz`
   */
  const ptzChannel = shallowRef<RTCDataChannel | null>(null)
  /**
   * 拠点カメラ (alc-cam の host 0.4.4〜) が offer に入れてくる音声 (カメラのマイクとスピーカー) の送り口。
   * cam-room のときだけ answer を sendrecv にして埋める (送るトラックは押して話す間だけ `replaceTrack` で付ける)。
   * 音声を出さない古い host では null のまま。読む側は `useCamTalk`
   */
  const camAudioSender = shallowRef<RTCRtpSender | null>(null)
  /**
   * 拠点カメラ (cam-room) に繋いでいて、ptz の `caps` をまだ受けていて、hello を送り尽くしていない間 true。
   * チャネル `ptz` がまだ来ていない間も true (遅れる・来ないことがあるため)。見る側はこの間「準備中」を出す
   * (Refs ippoan/alc-app#827)。caps を受けた・送り尽くした・切断したら false。遠隔点呼 (room) では常に false
   */
  const capsWaiting = ref(false)
  /** 画面共有の文字の口 (`options.chat` のときだけ。開いていなければ送れない) */
  const chatChannel = shallowRef<RTCDataChannel | null>(null)
  const isChatOpen = ref(false)
  /** 相手から届いた文字 (古い順)。切断で空にする */
  const receivedTexts = ref<ShareText[]>([])
  /** 相手から届いた画像 (古い順)。切断で空にする */
  const receivedImages = ref<ShareImage[]>([])
  /** 相手が USB でつないだ携帯を共有しているなら、その機種と押せるボタン。切断で null */
  const phoneInfo = shallowRef<PhoneShareInfo | null>(null)
  /** 相手から届いたリモートポインタを受ける関数 (最大 30Hz で来るので ref に溜めない) */
  const pointerListeners = new Set<(p: RemotePointer) => void>()

  /**
   * 画面共有のファイルの口 (`utils/share-file.ts`)。システム管理者向けの部屋だけ。**見る側 (admin) だけが
   * negotiated でないチャネル `file` を作り、見せる側 (device) は `ondatachannel` で受け取る** —
   * 届いたこと自体が、相手がファイルを受け取れる版である証拠になる (`chat` の open では分からない)
   */
  let shareFileRoom = false
  let fileSender: ReturnType<typeof createShareFileSender> | null = null
  let fileReceiver: ReturnType<typeof createShareFileReceiver> | null = null
  /** 見せる側: いまファイルを送れるか (見る側の口が届いて、切れていない) */
  const canSendFile = ref(false)
  /** 見せる側: 送っている (最後に送った) ファイルの様子。切断で null */
  const fileSend = shallowRef<ShareFileSend | null>(null)
  /** 見る側: 受け終わったファイル (古い順)。つなぎ直しでは残し、切断で空にする */
  const receivedFiles = shallowRef<ShareFile[]>([])
  /** 見る側: ためる上限に当たって、ファイルを断った */
  const isFileStoreFull = ref(false)

  /** 相手が signaling の部屋に居るか (P2P が切れても、部屋に居る間は true) */
  let peerPresent = false
  let rebuildTimer: ReturnType<typeof setTimeout> | null = null
  let ws: WebSocket | null = null
  let pc: RTCPeerConnection | null = null
  let localStream: MediaStream | null = null
  let pingTimer: ReturnType<typeof setInterval> | null = null
  // connect() / disconnect() の世代。dev端末がトークンを待つあいだに次の connect() や
  // disconnect() が来たら、待っていた古い connect() は WebSocket を作らずに終わる
  let connectGeneration = 0
  // cam-room の device peer (P4/alc-gw-p4) は non-trickle 実装で、admin からの
  // ice_candidate メッセージを受信しても無視する (alc-gw-p4/main/signaling_client.c)。
  // そのため admin 側は answer を即送信せず、ICE gathering 完了を待って全候補を
  // answer SDP 本体に埋め込んでから送る必要がある (path='cam-room' の時のみ)。
  // ただし offer に `a=ice-options:trickle` がある相手 (alc-cam の host = str0m) は候補を後から受けるので
  // 待たずに答える (待つと TURN の割り当てまで最大 ICE_GATHERING_TIMEOUT_MS、映り始めがそのぶん遅れる)
  let waitForGatheringBeforeAnswer = false
  // cam-room (拠点カメラ) に繋いでいる。音声を送受信で答えるのはこのときだけ
  let camRoom = false
  const ICE_GATHERING_TIMEOUT_MS = 5000
  // ptz の caps を求める hello の間隔と回数 (初回を含む)
  const CAPS_HELLO_INTERVAL_MS = 2000
  const CAPS_HELLO_MAX = 5

  const rtcConfig: RTCConfiguration = {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
    ],
  }

  const signalingToken = useSignalingToken()

  const log = (...args: unknown[]) => console.log(`[useWebRtc:${role}]`, ...args)

  function sendSignaling(msg: SignalingOutMessage) {
    log('sendSignaling ->', msg.type, msg)
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg))
    } else {
      log('sendSignaling skipped: ws not OPEN (readyState=', ws?.readyState, ')')
    }
  }

  // 接続中の統計 (bytesReceived等) を定期ログするタイマー。「peer_joined したのに
  // 映像が固まる」系の切り分け用 (受信データが本当に増えているか vs 増えているのに
  // 描画されていないかを区別する)。
  let statsTimer: ReturnType<typeof setInterval> | null = null
  let lastStatsBytes = -1

  function startStatsLogging() {
    stopStatsLogging()
    statsTimer = setInterval(async () => {
      // disconnect() は stopStatsLogging() (このタイマーの clearInterval) を
      // pc=null にする前に必ず呼ぶので、このコールバックが動く時点で pc は非null。
      const stats = await pc!.getStats()
      stats.forEach((report) => {
        if (report.type === 'inbound-rtp' && report.kind === 'video') {
          const delta = lastStatsBytes >= 0 ? report.bytesReceived - lastStatsBytes : 0
          log(
            `inbound-rtp video: bytesReceived=${report.bytesReceived} (+${delta}/5s) `
            + `framesDecoded=${report.framesDecoded} framesDropped=${report.framesDropped} `
            + `packetsLost=${report.packetsLost} jitter=${report.jitter}`,
          )
          lastStatsBytes = report.bytesReceived
        }
      })
    }, 5000)
  }

  function stopStatsLogging() {
    if (statsTimer) {
      clearInterval(statsTimer)
      statsTimer = null
    }
    lastStatsBytes = -1
  }

  // 拠点カメラの host は `ptz` が開いた直後に 1 回だけ `caps` (ptz / talk / update の 3 通) を送る。
  // 取りこぼすと方向キー・版の行・押して話すが出ないまま戻らないので、こちらから `hello` で求め、
  // ptz の `caps` が届くまで送り直す (Refs ippoan/alc-app#824)。`hello` を知らない古い host は黙って捨てる
  // ので、返事が無くても何も表示しない。読む側 (useCamPtz 等) は caps の受け方を変えない
  let stopCapsHello: (() => void) | null = null

  function startCapsHello(ch: RTCDataChannel) {
    let sent = 0
    let timer: ReturnType<typeof setInterval> | null = null
    const now = () => new Date().toISOString()
    function stop() {
      if (timer) clearInterval(timer)
      timer = null
      ch.removeEventListener('open', onOpen)
      ch.removeEventListener('message', onMessage)
    }
    function hello() {
      if (ch.readyState !== 'open') return stop()
      if (sent >= CAPS_HELLO_MAX) {
        // 古い host・首振りの無いカメラ。「準備中」を出しっぱなしにしない
        capsWaiting.value = false
        return stop()
      }
      sent += 1
      ch.send(JSON.stringify({ type: 'hello' }))
    }
    function onOpen() {
      log('ptz channel open', now())
      hello()
      timer = setInterval(hello, CAPS_HELLO_INTERVAL_MS)
    }
    function onMessage(ev: MessageEvent) {
      let msg: { type?: unknown, event?: unknown }
      try {
        msg = JSON.parse(String(ev.data))
      }
      catch {
        return
      }
      if (msg?.type !== 'ptz' || msg.event !== 'caps') return
      log('ptz caps received', now())
      capsWaiting.value = false
      stop()
    }
    // close はログのために caps の後も・チャネルが替わった後も聞く (一時的な disconnected で
    // ptzChannel が null になった後に本当に閉じたかを切り分けるため)
    function onClose() {
      log('ptz channel close', now())
      stop()
      ch.removeEventListener('close', onClose)
    }
    ch.addEventListener('message', onMessage)
    ch.addEventListener('close', onClose)
    if (ch.readyState === 'open') onOpen()
    else ch.addEventListener('open', onOpen)
    return stop
  }

  // チャネルが替わった・null になったら前のチャネルへの求めを止める
  // チャネルが替わったら (つなぎ直し) また待つところから
  watch(ptzChannel, (ch) => {
    stopCapsHello?.()
    if (ch && camRoom) capsWaiting.value = true
    stopCapsHello = ch ? startCapsHello(ch) : null
  }, { flush: 'sync' })

  function openChatChannel(conn: RTCPeerConnection) {
    const ch = conn.createDataChannel('chat', { negotiated: true, id: CHAT_CHANNEL_ID })
    chatChannel.value = ch
    ch.onopen = () => { if (chatChannel.value === ch) isChatOpen.value = true }
    ch.onclose = () => { if (chatChannel.value === ch) isChatOpen.value = false }
    ch.onmessage = (event) => {
      if (chatChannel.value !== ch) return
      try {
        const data = JSON.parse(String(event.data)) as { type?: unknown, text?: unknown, src?: unknown, phone?: unknown }
        if (data.type === 'text' && typeof data.text === 'string' && data.text) {
          receivedTexts.value = [...receivedTexts.value, { text: data.text, at: Date.now() }]
        }
        else if (data.type === 'pointer' && isRemotePointer((data as { pointer?: unknown }).pointer)) {
          for (const fn of pointerListeners) fn((data as { pointer: RemotePointer }).pointer)
        }
        else if (data.type === 'phone' && isPhoneShareInfo(data.phone)) {
          phoneInfo.value = data.phone
        }
        else if (data.type === 'image' && isImageDataUrl(data.src)) {
          receivedImages.value = [...receivedImages.value, { src: data.src, at: Date.now() }]
        }
      }
      catch { /* 壊れた frame は捨てる */ }
    }
  }

  /** 文字の口へ 1 通送る。口が開いていなければ送らずに false */
  function sendChat(message: Record<string, unknown>): boolean {
    const ch = chatChannel.value
    if (!ch || !isChatOpen.value) return false
    ch.send(JSON.stringify(message))
    return true
  }

  /** 画面共有の文字を、改行と前後の空白もそのまま相手へ送る。口が開いていない・空白だけなら送らずに false */
  function sendText(text: string): boolean {
    return !!text.trim() && sendChat({ type: 'text', text })
  }

  /** 画像 (data URL。縮めたもの) を相手へ送る。画像でない・大きすぎる・口が開いていなければ false */
  function sendImage(src: string): boolean {
    return isImageDataUrl(src) && sendChat({ type: 'image', src })
  }

  /** 画面共有の見る側 → 共有している側へリモートポインタを 1 通 (`utils/remote-pointer.ts`)。口が開いていなければ false */
  function sendPointer(pointer: RemotePointer): boolean {
    return sendChat({ type: 'pointer', pointer })
  }

  /** 携帯を共有している側 → 見る側へ、機種と押せるボタン。口が開いていなければ false */
  function sendPhoneInfo(phone: PhoneShareInfo): boolean {
    return sendChat({ type: 'phone', phone })
  }

  /** 相手から届くリモートポインタを受ける。止める関数を返す */
  function onPointer(fn: (p: RemotePointer) => void): () => void {
    pointerListeners.add(fn)
    return () => pointerListeners.delete(fn)
  }


  /** ファイルの転送を失敗にする。切れた・つなぎ直す・相手が居なくなった、のどこからでも呼ぶ */
  function failFileTransfer() {
    canSendFile.value = false
    fileSender?.stop()
    fileSender = null
    fileReceiver?.abort()
  }

  /** 見る側: ファイルを受ける口を作る */
  function openFileChannel(conn: RTCPeerConnection) {
    const ch = conn.createDataChannel('file')
    const receiver = createShareFileReceiver(ch, {
      stored: () => receivedFiles.value,
      onFile: (file) => { receivedFiles.value = [...receivedFiles.value, file] },
      onFull: () => { isFileStoreFull.value = true },
    })
    fileReceiver = receiver
    ch.onclose = ch.onerror = () => receiver.abort()
  }

  /** 見せる側: 見る側が作った口が届いた */
  function acceptFileChannel(ch: RTCDataChannel) {
    failFileTransfer()
    const sender = createShareFileSender(ch, (send) => { fileSend.value = send })
    fileSender = sender
    const ready = () => { if (fileSender === sender) canSendFile.value = true }
    ch.onopen = ready
    ch.onclose = ch.onerror = () => { if (fileSender === sender) failFileTransfer() }
    if (ch.readyState === 'open') ready()
  }

  /** 見せる側: ファイルを 1 つ送る。様子は `fileSend` に出る */
  function sendFile(file: File) {
    if (fileSend.value?.status === 'sending') return
    const refuse = (status: ShareFileSend['status']) => { fileSend.value = { name: file.name, size: file.size, percent: 0, status } }
    if (file.size > SHARE_FILE_MAX_BYTES) return refuse('too-large')
    if (!fileSender || !canSendFile.value) return refuse('failed')
    void fileSender.send(file)
  }

  /** 見る側 (cam-room・システム管理者向けの画面共有) が signaling から受け取った TURN の中継。作り直しでも使う */
  let extraIceServers: RTCIceServer[] = []

  function createPeerConnection() {
    isMediaConnected.value = false
    pc = new RTCPeerConnection(extraIceServers.length
      ? { ...rtcConfig, iceServers: [...rtcConfig.iceServers!, ...extraIceServers] }
      : rtcConfig)

    if (options.chat) openChatChannel(pc)
    if (shareFileRoom && role === 'admin') openFileChannel(pc)

    pc.onicecandidate = (event) => {
      log('onicecandidate:', event.candidate ? event.candidate.candidate : '(gathering complete)')
      if (event.candidate) {
        sendSignaling({ type: 'ice_candidate', candidate: event.candidate.toJSON() })
      }
    }

    pc.onicegatheringstatechange = () => {
      log('iceGatheringState:', pc?.iceGatheringState)
    }

    pc.oniceconnectionstatechange = () => {
      log('iceConnectionState:', pc?.iceConnectionState)
    }

    pc.onsignalingstatechange = () => {
      log('signalingState:', pc?.signalingState)
    }

    pc.ontrack = (event) => {
      log('ontrack:', event.track?.kind, event.track?.readyState, 'streams=', event.streams.length)
      // 遠隔点呼の運行管理者 (sendLater) はトラックを付ける前に答えるので、届くトラックに送り元のストリームが無い
      // (streams が空)。捨てると相手の声も映像も出ない (2026-12-10 北九州との遠隔点呼で声が届かなかった)。
      // そのときはトラックを手元の束に入れて渡す (同じ種類のトラックは新しい方に替える)
      remoteStream.value = event.streams[0] ?? new MediaStream([
        ...(remoteStream.value?.getTracks() ?? []).filter(t => t.kind !== event.track.kind),
        event.track,
      ])
      startStatsLogging()
    }

    pc.ondatachannel = (event) => {
      log('ondatachannel:', event.channel.label)
      if (event.channel.label === 'ptz') ptzChannel.value = event.channel
      if (event.channel.label === 'file' && shareFileRoom && role === 'device') acceptFileChannel(event.channel)
    }

    pc.onconnectionstatechange = () => {
      log('connectionState:', pc?.connectionState)
      isMediaConnected.value = pc?.connectionState === 'connected'
      if (options.chat && pc?.connectionState === 'connected') {
        // 作り直した接続がつながった
        isPeerConnected.value = true
        error.value = null
      }
      if (pc?.connectionState === 'failed' || pc?.connectionState === 'disconnected') {
        error.value = 'P2P 接続が切断されました'
        isPeerConnected.value = false
        remoteStream.value = null
        ptzChannel.value = null
        camAudioSender.value = null
        failFileTransfer()
        stopStatsLogging()
        scheduleRebuild()
      }
    }

    // ローカルストリームのトラックを追加
    if (localStream) {
      for (const track of localStream.getTracks()) {
        log('createPeerConnection: adding local track', track.kind)
        pc.addTrack(track, localStream)
      }
    }

    return pc
  }

  /**
   * 接続を新しく作り直す (画面共有 = `options.chat` だけ。点呼の通話には使わない)。
   *
   * 見る側が開き直すと、相手は新しい接続になる。前の接続のまま申し込み直すと映像は届くが、データチャネル
   * (文字・マウス・携帯のボタン) は前の相手につながったままで開かない (2026-12-23 本番)
   */
  function rebuildPeer() {
    log('rebuildPeer')
    failFileTransfer()
    fileReceiver?.close()
    pc?.close()
    chatChannel.value = null
    isChatOpen.value = false
    createPeerConnection()
  }

  /** 途中で切れたら、見る側が部屋に居る間は、送る側が接続を作り直して申し込む (見る側は届いた申し込みで作り直す) */
  function scheduleRebuild() {
    if (!options.chat || role !== 'device' || rebuildTimer) return
    rebuildTimer = setTimeout(() => {
      rebuildTimer = null
      if (!peerPresent || !pc) return
      rebuildPeer()
      void createAndSendOffer()
    }, SHARE_REBUILD_MS)
  }

  /** 申し込みが前と別の接続からか (接続ごとに証明書の指紋が変わる) */
  function isFromNewPeer(sdp: string): boolean {
    const print = (s?: string) => s?.match(/^a=fingerprint:(.+)$/m)?.[1]?.trim()
    const before = print(pc?.remoteDescription?.sdp)
    return !!before && before !== print(sdp)
  }

  /** pc.iceGatheringState が 'complete' になるまで待つ (タイムアウト付き)。 */
  function waitForIceGatheringComplete(): Promise<void> {
    if (pc!.iceGatheringState === 'complete') return Promise.resolve()
    return new Promise((resolve) => {
      const timeoutId = setTimeout(() => {
        pc!.removeEventListener('icegatheringstatechange', onChange)
        log('waitForIceGatheringComplete: timeout, send with whatever gathered so far')
        resolve()
      }, ICE_GATHERING_TIMEOUT_MS)
      const onChange = () => {
        if (pc!.iceGatheringState === 'complete') {
          clearTimeout(timeoutId)
          pc!.removeEventListener('icegatheringstatechange', onChange)
          resolve()
        }
      }
      pc!.addEventListener('icegatheringstatechange', onChange)
    })
  }

  /** 相手が trickle ICE を受ける (RFC 8840 の `a=ice-options:trickle`。セッション行でもメディア行でもよい) */
  function offersTrickle(sdp: string) {
    return sdp.split(/\r?\n/).some(line => line.startsWith('a=ice-options:') && line.slice(14).split(' ').includes('trickle'))
  }

  async function handleOffer(sdp: string) {
    log('handleOffer: sdp received, length=', sdp.length)
    // 相手 (拠点 PC 等) が出した経路の候補と ICE の方式。繋がらない回の切り分けに使う (SDP 全体は長いので候補の行だけ)
    for (const line of sdp.split(/\r?\n/)) {
      if (line.startsWith('a=candidate:') || line === 'a=ice-lite') log('handleOffer: remote', line)
    }
    if (options.chat && isFromNewPeer(sdp)) rebuildPeer()
    // 今の socket から届く間は pc が在る (connect() が socket より先に作り、切ると socket ごと替わる)
    await pc!.setRemoteDescription({ type: 'offer', sdp })
    if (camRoom) {
      // カメラの音を受け、押して話す間だけ声を送る (sendrecv で答えておけば付け外しに再ネゴシエーションは要らない)
      const audio = pc!.getTransceivers().find(t => t.receiver.track.kind === 'audio')
      if (audio) {
        audio.direction = 'sendrecv'
        camAudioSender.value = audio.sender
      }
    }
    else if (options.sendLater) {
      for (const t of pc!.getTransceivers()) t.direction = 'sendrecv'
    }
    const answer = await pc!.createAnswer()
    await pc!.setLocalDescription(answer)
    log('handleOffer: answer created, length=', answer.sdp?.length)

    const trickle = offersTrickle(sdp)
    if (waitForGatheringBeforeAnswer && !trickle) {
      // non-trickle peer (P4) は ice_candidate メッセージを無視するため、
      // 全候補が embed された localDescription を待ってから送る。
      log('handleOffer: non-trickle peer, waiting for ICE gathering to complete before sending answer')
      await waitForIceGatheringComplete()
    }

    // gathering を待った場合は候補が追記された最新の localDescription を使う
    // (createAnswer() が返した answer オブジェクトは候補を含まない静的スナップショット)。
    const sdpToSend = pc!.localDescription!.sdp
    log('handleOffer: sending answer, length=', sdpToSend.length, waitForGatheringBeforeAnswer && !trickle ? '(候補embed済み)' : '(trickle)')
    sendSignaling({ type: 'sdp_answer', sdp: sdpToSend })
  }

  async function handleAnswer(sdp: string) {
    log('handleAnswer: sdp received, length=', sdp.length)
    // 今の socket から届く間は pc が在る (切ると socket ごと替わり、前の socket の受け口は働かない)
    await pc?.setRemoteDescription({ type: 'answer', sdp })
  }

  async function handleIceCandidate(candidate: RTCIceCandidateInit) {
    log('handleIceCandidate:', candidate.candidate)
    await pc?.addIceCandidate(new RTCIceCandidate(candidate))
  }

  function handleSignalingMessage(data: SignalingInMessage) {
    log('handleSignalingMessage <-', data.type, data)
    switch (data.type) {
      case 'sdp_offer':
        if (data.sdp) handleOffer(data.sdp)
        break
      case 'sdp_answer':
        if (data.sdp) handleAnswer(data.sdp)
        break
      case 'ice_candidate':
        if (data.candidate) handleIceCandidate(data.candidate)
        break
      case 'peer_joined':
        log('peer_joined')
        isPeerConnected.value = true
        peerPresent = true
        if (data.role === 'device') peerDeviceId.value = data.device_id ?? null
        // Device 側: peer(admin)が来たら offer を作成
        if (role === 'device' && pc) {
          // 一度つないだ接続なら、見る側が開き直した = 相手は別の接続
          if (options.chat && pc.remoteDescription) rebuildPeer()
          createAndSendOffer()
        }
        break
      case 'peer_left':
        log('peer_left')
        isPeerConnected.value = false
        isMediaConnected.value = false
        peerPresent = false
        remoteStream.value = null
        peerDeviceId.value = null
        ptzChannel.value = null
        camAudioSender.value = null
        failFileTransfer()
        break
      case 'error':
        log('server error:', data.message)
        error.value = data.message || 'シグナリングエラー'
        break
      case 'end_share':
        log('end_share')
        endShareCount.value += 1
        break
      default:
        log('unhandled message type:', data.type)
    }
  }

  async function createAndSendOffer() {
    // 待つ間に接続が作り直された・切られたら、その申し込みは捨てる
    const conn = pc
    const offer = await conn!.createOffer()
    if (!conn || conn !== pc) return
    await conn.setLocalDescription(offer)
    if (conn !== pc) return
    log('createAndSendOffer: offer created, length=', offer.sdp?.length)
    sendSignaling({ type: 'sdp_offer', sdp: offer.sdp! })
  }

  /**
   * シグナリングサーバーに接続。token は cam-room 等サーバー側で認証を要求する path 向け (省略可)。
   *
   * **dev端末 (端末の鍵に dev の印がある) が `/room` に繋ぐときだけ**、端末の鍵のトークンを
   * 取って `token` として付ける (Refs ippoan/alc-app#387)。取れなければ接続しない
   * (fail-closed) — token なしで繋ぐと部屋が本番の側に登録されるため。
   * 印が無い端末は `useSignalingToken` が選んだ鍵を付ける。signaling は鍵の無い接続を断るので、こちらも取れなければ
   * 接続しない。`cam-room` と token を明示した呼び出しは、この分岐に入らない。
   *
   * 遠隔点呼の kiosk は端末の鍵を `token` に渡す。signaling は鍵の sub (`alarm:<fingerprint>`) を
   * admin への `peer_joined` の `device_id` に載せ、管理者画面がその端末の拠点カメラを引く。
   */
  async function connect(
    signalingUrl: string,
    roomId: string,
    path: 'room' | 'cam-room' = 'room',
    token?: string,
    /**
     * 鍵を持たない送る側が名乗る端末 ID (`&device_id=`)。signaling は admin への peer_joined に載せ、
     * 受け画面はその端末の拠点カメラを引く。システム管理者のテスト着信だけが渡す (鍵の sub があればそちらが勝つ)
     */
    deviceId?: string,
  ) {
    error.value = null
    const generation = ++connectGeneration

    const devKind = path === 'room' && !token ? DEV_KINDS[role].find(isDevDevice) : undefined
    if (path === 'room' && !token && !devKind && role === 'admin') token = signalingToken.loginToken() ?? undefined
    if (path === 'room' && !token) {
      // peer connection を作る前に取る — 取れなかったときに何も残さないため
      try {
        if (devKind) token = await devSignalingToken(DEV_TOKEN_GETTERS[devKind]())
        else token = await signalingToken.getSignalingToken(role) ?? undefined
        if (!token) throw new Error(SIGNALING_TOKEN_UNAVAILABLE_MESSAGE)
      }
      catch (e) {
        if (generation !== connectGeneration) return
        disconnect()
        error.value = devKind ? DEV_SIGNALING_TOKEN_UNAVAILABLE_MESSAGE : SIGNALING_TOKEN_UNAVAILABLE_MESSAGE
        throw e
      }
      // 待つあいだに disconnect() か次の connect() が来ていたら、こちらは何もしない
      if (generation !== connectGeneration) return
    }

    // 拠点カメラ・システム管理者向けの画面共有を見る側は、直接つながらない回線でも届くよう TURN の中継を受け取ってから
    // PeerConnection を作る (受け取れなければ STUN だけ。cf-alc-signaling の turn.ts)
    let relays: RTCIceServer[] = []
    const isSysadminShare = path === 'room' && roomId.startsWith(SYSADMIN_SCREEN_SHARE_ROOM_PREFIX)
    if ((path === 'cam-room' || isSysadminShare) && role === 'admin' && token) {
      relays = await fetchCamIceServers(signalingUrl, roomId, token, path)
      log(`${path} ice servers: TURN`, relays.length ? 'あり' : 'なし')
      if (generation !== connectGeneration) return
    }

    disconnect()
    extraIceServers = relays

    camRoom = path === 'cam-room'
    shareFileRoom = isSysadminShare
    waitForGatheringBeforeAnswer = camRoom
    capsWaiting.value = camRoom
    createPeerConnection()

    const tokenParam = token ? `&token=${encodeURIComponent(token)}` : ''
    const deviceParam = deviceId ? `&device_id=${encodeURIComponent(deviceId)}` : ''
    const url = `${signalingUrl}/${path}/${roomId}?role=${role}${tokenParam}${deviceParam}`
    log('connect:', `${signalingUrl}/${path}/${roomId}?role=${role}`, token ? '(token付き)' : '(token無し)')
    const socket = new WebSocket(url)
    ws = socket

    // 以下の受け口は、この socket がまだ今の接続のときだけ働く。つなぎ直し (disconnect → 新しい
    // socket) の後に古い socket の close が遅れて届くと、新しい接続を「未接続」にし、ping のタイマーまで
    // 止めていた (2026-11-01 実機: ws.onopen の後も「シグナリング接続中…」のまま、やがて 1006 で切れる)
    socket.onopen = () => {
      if (ws !== socket) return
      log('ws.onopen')
      isConnected.value = true
      // Keep-alive ping
      pingTimer = setInterval(() => sendSignaling({ type: 'ping' }), 30000)
    }

    socket.onmessage = (event) => {
      if (ws !== socket) return
      try {
        const data: SignalingInMessage = JSON.parse(event.data)
        handleSignalingMessage(data)
      } catch (e) {
        log('ws.onmessage: invalid JSON, ignored', event.data, e)
      }
    }

    socket.onerror = (event) => {
      if (ws !== socket) return
      log('ws.onerror', event)
      error.value = 'シグナリングサーバー接続エラー'
    }

    socket.onclose = (event) => {
      if (ws !== socket) {
        log('ws.onclose (前の接続、無視) code=', event?.code)
        return
      }
      log('ws.onclose code=', event?.code, 'reason=', event?.reason, 'wasClean=', event?.wasClean)
      isConnected.value = false
      if (pingTimer) {
        clearInterval(pingTimer)
        pingTimer = null
      }
      // 開発用の端末の部屋から signaling に切られた。自動では繋ぎ直さない
      if (event?.code === CLOSE_POLICY_VIOLATION) error.value = SIGNALING_REJECTED_MESSAGE
    }
  }

  /** カメラ映像の P2P 送信を開始 */
  async function startStreaming(stream: MediaStream) {
    log('startStreaming: tracks=', stream.getTracks().map(t => t.kind))
    localStream = stream

    if (pc) {
      // 既存トラックを置換 or 追加
      let added = false
      for (const track of stream.getTracks()) {
        const sender = pc.getSenders().find(s => s.track?.kind === track.kind)
          // sendLater: 送受信で答えたまま空いている送り口
          ?? (options.sendLater
            ? pc.getTransceivers().find(t => !t.sender.track && t.receiver.track.kind === track.kind && t.direction === 'sendrecv')?.sender
            : undefined)
        if (sender) {
          sender.replaceTrack(track)
        } else {
          pc.addTrack(track, stream)
          added = true
        }
      }

      // Peer が既に接続中なら offer を再送 (device/admin 両方)。
      // sendLater は置き換えだけなら要らず、相手の offer をまだ受けていなければそちらに答えるときに載る
      if (isPeerConnected.value && (!options.sendLater || (added && pc.remoteDescription))) {
        await createAndSendOffer()
      }
    }
  }

  /**
   * 見ている画面共有を、共有している側に終了させる (運行管理者の側だけが使う)。
   * signaling が中継するのは admin から・画面共有の部屋だけで、それ以外は `error` が返る
   */
  function sendEndShare() {
    sendSignaling({ type: 'end_share' })
  }

  /** 切断 */
  function disconnect() {
    log('disconnect')
    connectGeneration += 1
    peerPresent = false
    if (rebuildTimer) {
      clearTimeout(rebuildTimer)
      rebuildTimer = null
    }
    failFileTransfer()
    fileReceiver?.close()
    fileReceiver = null
    fileSend.value = null
    receivedFiles.value = []
    isFileStoreFull.value = false
    stopStatsLogging()
    if (pingTimer) {
      clearInterval(pingTimer)
      pingTimer = null
    }
    if (ws) {
      ws.close()
      ws = null
    }
    if (pc) {
      pc.close()
      pc = null
    }
    isConnected.value = false
    isPeerConnected.value = false
    isMediaConnected.value = false
    remoteStream.value = null
    peerDeviceId.value = null
    ptzChannel.value = null
    camAudioSender.value = null
    capsWaiting.value = false
    chatChannel.value = null
    isChatOpen.value = false
    receivedTexts.value = []
    receivedImages.value = []
    phoneInfo.value = null
  }

  onUnmounted(() => disconnect())

  return {
    isConnected: readonly(isConnected),
    isPeerConnected: readonly(isPeerConnected),
    isMediaConnected: readonly(isMediaConnected),
    remoteStream: readonly(remoteStream),
    error: readonly(error),
    endShareCount: readonly(endShareCount),
    peerDeviceId: readonly(peerDeviceId),
    // readonly() は中身まで Proxy にして RTCDataChannel の send が呼べなくなるので computed で読み取り専用にする
    ptzChannel: computed(() => ptzChannel.value),
    camAudioSender: computed(() => camAudioSender.value),
    capsWaiting: readonly(capsWaiting),
    isChatOpen: readonly(isChatOpen),
    receivedTexts: readonly(receivedTexts),
    receivedImages: readonly(receivedImages),
    sendText,
    sendImage,
    canSendFile: readonly(canSendFile),
    fileSend: computed(() => fileSend.value),
    sendFile,
    // readonly() は中身 (Uint8Array) まで Proxy にして保存できなくなるので computed にする
    receivedFiles: computed(() => receivedFiles.value),
    isFileStoreFull: readonly(isFileStoreFull),
    phoneInfo: computed(() => phoneInfo.value),
    sendPhoneInfo,
    sendPointer,
    onPointer,
    connect,
    startStreaming,
    sendEndShare,
    disconnect,
  }
}
