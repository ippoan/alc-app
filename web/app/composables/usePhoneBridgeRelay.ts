/**
 * 携帯の着信を WebRTC の通話に載せる (携帯をつないだ PC の側)。
 *
 * トップ画面 (`pages/index.vue`) で 1 回だけ呼ぶ。どの画面を開いていても着信を受けられるよう、接続と音声は
 * ここが持ち、受ける画面は `PhoneCallReception` を置くだけでよい (今は点呼受付)。
 *
 * ## 着信の流れ
 *
 * 1. 携帯が鳴る → signaling に `phone-<id>` の部屋を作って入る (点呼の端末と同じ `device` の側)。部屋の一覧に
 *    出るので、点呼の着信と同じ仕組みで席の警告デバイス (静脈端末のブザー) と FCM の `incoming_call` が鳴る
 * 2. 席が部屋に入り、音声の経路まで本当につながったら ESP32 に応答を送る (それまで携帯は鳴ったまま。
 *    経路がつながらない席が押しても、相手を無音で待たせない)
 * 3. 応答したら部屋を一覧から消す (ほかの席を鳴らし続けない)。部屋そのものは残るので通話は続く
 * 4. 相手が切った → 部屋を閉じる。席が切った → データチャネルの合図で ESP32 に切断を送る
 *
 * 通話中に席との接続だけが切れたら、電話は切らずに新しい部屋で鳴らし直し、
 * {@link PHONE_REPICK_MS} のあいだ誰も出なければ切る。
 *
 * 一度に載せるのは 1 件だけ。携帯が 2 台以上あって続けて鳴ったら、先に鳴った方が終わるまで後の着信は席に出さない
 * (着信履歴には残り、携帯の本体では出られる)。
 *
 * 携帯の本体で直接出た・本体からかけた通話には関わらない (部屋を閉じる)。
 *
 * 電話番号は signaling に渡さず、つながった後にデータチャネルで席へ送る。
 */
import type { PhoneBridge } from '~/composables/usePhoneBridgeSerial'
import { PHONE_ROOM_PREFIX } from '~/utils/it-tenko'
import { floatToPcm, pcmToFloat } from '~/utils/phone-bridge-frame'

/** 席 → 携帯をつないだ PC: 電話を切る */
export const PHONE_TEXT_HANGUP = 'phone:hangup'
/** 携帯をつないだ PC → 席: 相手の電話番号 (続けて番号) */
export const PHONE_TEXT_CALLER = 'phone:caller:'

/** 通話中に席との接続が切れてから、出直しを待つ時間 */
export const PHONE_REPICK_MS = 30_000
/** signaling に入れなかったときに入り直すまでの待ち */
export const PHONE_REOPEN_MS = 3_000

/** この PC の携帯の着信の部屋 (無ければ null)。席の画面が「この PC の携帯か」を見るのに使う */
const roomId = ref<string | null>(null)
/** 部屋に載せている着信の ESP32 */
const relayed = shallowRef<Readonly<PhoneBridge> | null>(null)
const audioBlocked = ref(false)
const error = ref<string | null>(null)

/** どの画面からでも読める状態 */
export function usePhoneBridgeStatus() {
  return { roomId: readonly(roomId), bridge: computed(() => relayed.value), audioBlocked: readonly(audioBlocked), error: readonly(error) }
}

export function usePhoneBridgeRelay(): void {
  const signalingUrl = useRuntimeConfig().public.signalingUrl as string
  const wsUrl = signalingUrl.replace(/^http/, 'ws')
  const httpUrl = signalingUrl.replace(/^ws/, 'http')

  const serial = usePhoneBridgeSerial()
  const audio = usePhoneBridgeAudio(samples => relayed.value && serial.sendAudio(relayed.value.key, floatToPcm(samples)))
  const webRtc = useWebRtc('device', { chat: true })
  const { getSignalingToken } = useSignalingToken()
  /** 部屋に入った鍵 (一覧から消すときにも使う) */
  let roomToken: string | null = null
  const callState = computed(() => relayed.value?.callState ?? 'idle')
  const hangup = () => relayed.value && void serial.hangup(relayed.value.key)
  /** こちらから応答を送った通話か */
  let answered = false
  let repickTimer: ReturnType<typeof setTimeout> | null = null
  let reopenTimer: ReturnType<typeof setTimeout> | null = null

  function clearTimers(): void {
    if (repickTimer) clearTimeout(repickTimer)
    if (reopenTimer) clearTimeout(reopenTimer)
    repickTimer = reopenTimer = null
  }

  async function openRoom(): Promise<void> {
    const id = PHONE_ROOM_PREFIX + crypto.randomUUID()
    roomId.value = id
    error.value = null
    try {
      const stream = await audio.start()
      // 携帯をつなぐのは運行管理者の PC なので、キオスクの鍵より席の鍵とログインを先に使う
      roomToken = await getSignalingToken('admin')
      if (roomId.value !== id) return
      await webRtc.connect(wsUrl, id, 'room', roomToken ?? undefined)
      if (roomId.value !== id) return
      await webRtc.startStreaming(stream)
    }
    catch (e) {
      console.warn('[PHONE] 着信を通話に載せられませんでした:', e)
      if (roomId.value !== id) return
      error.value = '携帯の着信を席に知らせられませんでした'
      scheduleReopen()
    }
  }

  function scheduleReopen(): void {
    if (reopenTimer) clearTimeout(reopenTimer)
    reopenTimer = setTimeout(() => {
      // 待つあいだに入れた・席とつながったなら触らない
      if (roomId.value && !webRtc.isConnected.value && !webRtc.isPeerConnected.value) void openRoom()
    }, PHONE_REOPEN_MS)
  }

  function closeRoom(): void {
    clearTimers()
    roomId.value = null
    error.value = null
    answered = false
    audio.setRemote(null)
    webRtc.disconnect()
  }

  // --- 携帯の側 ---

  watch(() => serial.bridges.value.length > 0, (connected) => {
    // 着信の前に用意しておく (自動再生の制限にかかっていれば、鳴る前に画面で分かる)
    if (connected) audio.start().catch(() => { error.value = '音声を用意できませんでした' })
  }, { immediate: true })

  watch([() => serial.bridges.value.find(b => b.callState === 'ringing'), callState], ([ringing, state]) => {
    if (relayed.value && (state === 'idle' || (state === 'active' && !answered))) {
      closeRoom()
      relayed.value = null
    }
    if (!relayed.value && ringing) {
      relayed.value = ringing
      void openRoom()
    }
  }, { immediate: true, flush: 'sync' })

  const stopAudio = serial.onAudio((key, pcm) => { if (answered && key === relayed.value?.key) audio.play(pcmToFloat(pcm)) })

  // --- 席の側 ---

  /** 席の声。データチャネルが開いた = 音声の経路が本当につながった後だけ */
  const seatVoice = computed(() => webRtc.isChatOpen.value ? webRtc.remoteStream.value as MediaStream | null : null)
  watch(seatVoice, (stream) => {
    audio.setRemote(stream)
    if (!stream || !roomId.value) return
    clearTimers()
    if (callState.value === 'ringing' && !answered) {
      answered = true
      void serial.answer(relayed.value!.key)
    }
    void fetch(`${httpUrl}/active-rooms/${roomId.value}?token=${encodeURIComponent(roomToken ?? '')}`, { method: 'DELETE' }).catch(() => {})
  })

  watch(webRtc.isPeerConnected, (connected, was) => {
    // 同じ部屋では次の席とつなぎ直せないので、席が抜けたら新しい部屋で鳴らす
    if (connected || !was || !roomId.value) return
    if (answered && !repickTimer) {
      repickTimer = setTimeout(hangup, PHONE_REPICK_MS)
    }
    void openRoom()
  })

  watch([webRtc.isConnected, webRtc.error], ([connected]) => {
    if (!connected && roomId.value) scheduleReopen()
  })

  watch(webRtc.receivedTexts, (texts) => {
    if (texts.at(-1)?.text === PHONE_TEXT_HANGUP) hangup()
  })
  watch([webRtc.isChatOpen, () => relayed.value?.callerId], ([open, number]) => {
    if (open && number) webRtc.sendText(PHONE_TEXT_CALLER + number)
  })

  watch(audio.isBlocked, (v) => { audioBlocked.value = v }, { immediate: true })
  useKioskScreen().declareReloadBlocked(() => callState.value !== 'idle')
  // 強制の開き直し・機体の更新 (終わると画面を開き直す) でも、通話を切らせない
  useKioskScreen().declareDeviceBusy(() => callState.value !== 'idle')

  onMounted(() => serial.start())
  onUnmounted(() => {
    // この先は音声を運べないので、こちらで受けた通話は切る
    if (answered) hangup()
    stopAudio()
    closeRoom()
    relayed.value = null
    audio.stop()
  })
}
