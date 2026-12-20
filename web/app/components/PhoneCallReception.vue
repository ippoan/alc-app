<script setup lang="ts">
/**
 * 携帯にかかってきた電話を受ける部品 (席の側)。**どの画面にも置ける** (今は点呼受付と、着信の通知から開いた画面)。
 *
 * 携帯は ESP32 で別の PC につながっていてもよい。着信は signaling の部屋の一覧 (`phone-`) で来るので、
 * 携帯をつないだ PC でもほかの席でも同じ動きになる。携帯の側の仕組みは `usePhoneBridgeRelay`。
 * 映像は無いので、カメラは開かずマイクだけを使う。
 */
import { splitRooms } from '~/utils/it-tenko'
import { PHONE_TEXT_CALLER, PHONE_TEXT_HANGUP } from '~/composables/usePhoneBridgeRelay'

const props = defineProps<{
  /** 同じ画面の点呼が通話中・確認中 (マイクを取り合うので応答させない) */
  blocked?: boolean
}>()
const emit = defineEmits<{ busy: [busy: boolean] }>()

/** 切る合図を送ってから、携帯の側が閉じるのを待つ上限 */
const HANGUP_WAIT_MS = 3000

const wsUrl = (useRuntimeConfig().public.signalingUrl as string).replace(/^http/, 'ws')
const { activeRooms, callingRooms, start, stop, setJoined } = useActiveRooms()
const alarm = useAlarmDevice()
const { hangup: rejectCall } = usePhoneBridgeSerial()
const { roomId: localRoomId, bridge: localBridge } = usePhoneBridgeStatus()
const webRtc = useWebRtc('admin', { chat: true })

const rooms = computed(() => splitRooms(activeRooms.value).phone)
/** 応答した部屋 (つないでいる途中を含む) */
const joined = ref<string | null>(null)
const message = ref<string | null>(null)
const ending = ref(false)
let mic: MediaStream | null = null
let endTimer: ReturnType<typeof setTimeout> | null = null

const caller = computed(() =>
  webRtc.receivedTexts.value.findLast(t => t.text.startsWith(PHONE_TEXT_CALLER))?.text.slice(PHONE_TEXT_CALLER.length) ?? null)

const audioEl = ref<HTMLAudioElement | null>(null)
watch([audioEl, webRtc.remoteStream], ([el, stream]) => {
  if (el) el.srcObject = stream as MediaStream | null
}, { flush: 'post' })

function close(text: string | null = null): void {
  if (endTimer) clearTimeout(endTimer)
  endTimer = null
  webRtc.disconnect()
  mic?.getTracks().forEach(t => t.stop())
  mic = null
  ending.value = false
  message.value = text
  if (joined.value) setJoined(null)
  joined.value = null
}

async function answer(roomId: string): Promise<void> {
  if (joined.value || props.blocked) return
  joined.value = roomId
  message.value = null
  setJoined(roomId)
  let stream: MediaStream
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false })
  }
  catch {
    if (joined.value === roomId) close('マイクを使えないため、電話に出られません')
    return
  }
  // 待つあいだにやめた・画面が消えた
  if (joined.value !== roomId) {
    stream.getTracks().forEach(t => t.stop())
    return
  }
  mic = stream
  try {
    await webRtc.connect(wsUrl, roomId)
    if (joined.value === roomId) await webRtc.startStreaming(stream)
  }
  catch {
    if (joined.value === roomId) close('電話につなげませんでした')
  }
}

/** 「切る」。つながる前なら抜けるだけ (携帯は鳴ったまま)。つながった後は携帯の側に切らせ、閉じるのを待つ */
function hangup(): void {
  if (!webRtc.sendText(PHONE_TEXT_HANGUP)) return close()
  ending.value = true
  endTimer = setTimeout(() => close(), HANGUP_WAIT_MS)
}

watch(webRtc.isPeerConnected, (connected, was) => {
  if (was && !connected && joined.value) close('通話が終わりました')
})
// つながる前の失敗 (部屋には席が 1 つしか入れない)。つながった後は音声が続くので閉じない
watch(webRtc.error, (e) => {
  if (e && joined.value && !webRtc.isChatOpen.value) close('電話につなげませんでした (ほかの席が出た可能性があります)')
})

// 警告デバイスのボタンでも出られる。IT点呼 の着信が同時にあれば、ボタンは今までどおりそちらに効く
watch(alarm.buttonPressCount, () => {
  const { it, phone } = splitRooms(callingRooms.value)
  if (it.length === 0 && phone[0]) void answer(phone[0])
})

const busy = () => joined.value !== null
watch(busy, b => emit('busy', b), { immediate: true })
useKioskScreen().declareReloadBlocked(busy)
useKioskScreen().declareDeviceBusy(busy)

onMounted(start)
onUnmounted(() => {
  close()
  stop()
})
</script>

<template>
  <div v-if="joined || rooms.length > 0 || message" class="mb-4 rounded-xl border border-green-300 bg-green-50 p-4 space-y-3" data-testid="phone-call">
    <h3 class="text-sm font-semibold text-gray-700">携帯への電話</h3>
    <div v-if="joined" class="flex items-center justify-between gap-2">
      <p class="text-sm text-gray-800" data-testid="phone-call-state">
        {{ ending ? '切っています…' : webRtc.isChatOpen.value ? '通話中' : 'つないでいます…' }}
        <span v-if="caller" class="ml-2 font-mono" data-testid="phone-call-caller">{{ caller }}</span>
      </p>
      <button
        class="shrink-0 px-4 py-2 text-sm rounded-lg bg-red-600 hover:bg-red-700 text-white font-medium disabled:opacity-50"
        :disabled="ending"
        data-testid="phone-call-hangup"
        @click="hangup"
      >
        切る
      </button>
      <audio ref="audioEl" autoplay />
    </div>
    <template v-else>
      <div v-for="roomId in rooms" :key="roomId" class="flex items-center justify-between gap-2" data-testid="phone-call-row">
        <p class="text-sm text-gray-800">
          着信中
          <span v-if="roomId === localRoomId && localBridge?.callerId" class="ml-2 font-mono">{{ localBridge.callerId }}</span>
        </p>
        <div class="flex shrink-0 gap-2">
          <!-- 拒否は携帯をつないだ PC でだけ出す (ほかの席は、出ずに放っておけば別の席が出られる) -->
          <button
            v-if="roomId === localRoomId && localBridge?.callState === 'ringing'"
            class="px-4 py-2 text-sm rounded-lg bg-gray-200 hover:bg-gray-300 text-gray-800 font-medium"
            data-testid="phone-call-reject"
            @click="rejectCall(localBridge.key)"
          >
            拒否
          </button>
          <button
            class="px-4 py-2 text-sm rounded-lg bg-green-600 hover:bg-green-700 text-white font-medium disabled:opacity-50"
            :disabled="blocked"
            data-testid="phone-call-answer"
            @click="answer(roomId)"
          >
            電話に出る
          </button>
        </div>
      </div>
      <p v-if="message" class="text-sm text-gray-600" data-testid="phone-call-message">{{ message }}</p>
    </template>
  </div>
</template>
