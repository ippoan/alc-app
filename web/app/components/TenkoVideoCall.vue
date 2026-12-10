<script setup lang="ts">
import type { CallAudioLevels } from '~/composables/useCallRecording'

const props = defineProps<{
  localStream: MediaStream | null
  remoteStream: MediaStream | null
  isPeerConnected: boolean
  isConnected: boolean
  fullscreen?: boolean
  /** 通話中の自分のマイクと相手の音の音量 (`useCallRecording` の `levels`)。渡されたときだけ音量を出す */
  audioLevels?: CallAudioLevels | null
}>()

const emit = defineEmits<{
  (e: 'mute-change', muted: boolean): void
}>()

const isMuted = ref(false)
const isCameraOff = ref(false)

const localVideoRef = ref<HTMLVideoElement | null>(null)
const isLocalPortrait = ref(false)

function onLocalResize() {
  if (localVideoRef.value) {
    const { videoWidth, videoHeight } = localVideoRef.value
    if (videoWidth && videoHeight) {
      isLocalPortrait.value = videoHeight > videoWidth
    }
  }
}

watch(() => props.localStream, (stream) => {
  if (localVideoRef.value) {
    localVideoRef.value.srcObject = stream
  }
})

onMounted(() => {
  if (localVideoRef.value && props.localStream) {
    localVideoRef.value.srcObject = props.localStream
  }
})

function toggleMute() {
  if (!props.localStream) return
  isMuted.value = !isMuted.value
  for (const track of props.localStream.getAudioTracks()) {
    track.enabled = !isMuted.value
  }
  emit('mute-change', isMuted.value)
}

function toggleCamera() {
  if (!props.localStream) return
  isCameraOff.value = !isCameraOff.value
  for (const track of props.localStream.getVideoTracks()) {
    track.enabled = !isCameraOff.value
  }
}

// --- 音量 (Refs ippoan/alc-app#870) ---

/** 棒の長さ: -60dB〜0dB を 0〜100% に */
function levelWidth(db: number): string {
  return `${Math.min(100, Math.max(0, ((db + 60) / 60) * 100))}%`
}

/** 相手の音がこれ未満のままなら「届いていない」 */
const REMOTE_HEARD_DB = -50
/** 通話開始からこの時間ずっと届かなければ警告を出す */
const REMOTE_SILENT_WARN_MS = 10_000

const remoteHeard = ref(false)
const silentLongEnough = ref(false)
let silentTimer: ReturnType<typeof setTimeout> | undefined

watch(() => props.audioLevels, (lv) => {
  if (!lv) {
    clearTimeout(silentTimer)
    silentTimer = undefined
    remoteHeard.value = false
    silentLongEnough.value = false
    return
  }
  if (silentTimer === undefined && !silentLongEnough.value) {
    silentTimer = setTimeout(() => { silentLongEnough.value = true }, REMOTE_SILENT_WARN_MS)
  }
  if (lv.remote !== null && lv.remote >= REMOTE_HEARD_DB) remoteHeard.value = true
}, { immediate: true })

onUnmounted(() => clearTimeout(silentTimer))

const remoteSilentWarning = computed(() => silentLongEnough.value && !remoteHeard.value)

const levelRows = computed(() => {
  const lv = props.audioLevels
  if (!lv) return []
  return [
    { key: 'mic', label: '自分のマイク', db: lv.mic },
    { key: 'remote', label: '相手の音', db: lv.remote },
  ]
})

const statusLabel = computed(() => {
  if (!props.isConnected) return 'シグナリング接続中...'
  if (!props.isPeerConnected) return '相手を待機中'
  return '通話中'
})

const statusColor = computed(() => {
  if (!props.isPeerConnected) return 'bg-yellow-500'
  return 'bg-green-500'
})
</script>

<template>
  <!-- 遠隔点呼ビデオ通話パネル -->
  <div class="relative bg-gray-900 overflow-hidden" :class="fullscreen ? 'h-full' : 'rounded-xl'" :style="fullscreen ? '' : 'aspect-ratio: 16/9; max-height: 35vh;'">
    <!-- 相手映像 (大) -->
    <RemoteCamera :stream="remoteStream" :fullscreen="fullscreen" />

    <!--
      自分映像 (PiP) とマイク・カメラのボタン。`below-pip` の差し込みがあれば (遠隔点呼の全画面の「点呼の情報」)、
      画面の下の端に横一列で右に寄せて並べる: 左から ボタン (横)・差し込み・自分の映像。差し込みと映像は高さをそろえる
      (2026-12-10 ユーザー指摘「そろえて横並びにして 画面下に 左から 点呼情報 自分カメラ」「ミュートは点呼情報の左に横並びで」)。
      差し込みが無ければ今までどおり (映像は右下の小窓・ボタンは下中央。どちらも absolute なので並びの順は効かない)
    -->
    <div
      :class="$slots['below-pip']
        ? 'absolute bottom-3 left-3 right-3 flex items-end justify-end gap-2 pointer-events-none'
        : 'contents'"
      data-testid="video-call-pip-stack"
    >
    <!-- コントロールボタン (ふだんは下中央。下の列のときは左端に横に並べる) -->
    <div
      class="pointer-events-auto"
      :class="$slots['below-pip'] ? 'shrink-0 self-end flex items-center gap-2' : 'absolute bottom-3 left-1/2 -translate-x-1/2 flex items-center gap-3'"
      data-testid="video-call-controls"
    >
      <!-- マイクミュート -->
      <button
        class="flex items-center justify-center w-10 h-10 rounded-full transition-colors"
        :class="isMuted ? 'bg-red-600 hover:bg-red-700' : 'bg-black/60 hover:bg-black/80'"
        :title="isMuted ? 'ミュート解除' : 'ミュート'"
        @click="toggleMute"
      >
        <svg v-if="!isMuted" class="w-5 h-5 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z" />
        </svg>
        <svg v-else class="w-5 h-5 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z" clip-rule="evenodd" />
        </svg>
      </button>

      <!-- カメラON/OFF -->
      <button
        class="flex items-center justify-center w-10 h-10 rounded-full transition-colors"
        :class="isCameraOff ? 'bg-red-600 hover:bg-red-700' : 'bg-black/60 hover:bg-black/80'"
        :title="isCameraOff ? 'カメラON' : 'カメラOFF'"
        @click="toggleCamera"
      >
        <svg v-if="!isCameraOff" class="w-5 h-5 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z" />
        </svg>
        <svg v-else class="w-5 h-5 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M18.364 18.364A9 9 0 005.636 5.636m12.728 12.728A9 9 0 015.636 5.636m12.728 12.728L5.636 5.636" />
        </svg>
      </button>
    </div>
    <slot name="below-pip" />
    <div
      class="rounded-lg overflow-hidden shadow-lg border border-gray-600 bg-gray-800 pointer-events-auto"
      :class="$slots['below-pip'] ? 'relative shrink-0 h-32 sm:h-40' : 'absolute bottom-3 right-3 w-32'"
      style="aspect-ratio: 4/3;"
      data-testid="video-call-pip"
    >
      <video
        ref="localVideoRef"
        autoplay
        playsinline
        muted
        :class="['w-full h-full', isLocalPortrait ? 'object-contain' : 'object-cover', { 'opacity-0': isCameraOff }]"
        @resize="onLocalResize"
        @loadedmetadata="onLocalResize"
      />
      <div v-if="isCameraOff" class="absolute inset-0 flex items-center justify-center text-gray-400 text-xs">
        カメラOFF
      </div>
    </div>
    </div>

    <!-- 接続状態バッジ -->
    <div class="absolute top-3 left-3 flex items-center gap-1.5 bg-black/60 rounded-full px-3 py-1">
      <span class="inline-block w-2 h-2 rounded-full" :class="statusColor" />
      <span class="text-white text-xs font-medium">{{ statusLabel }}</span>
    </div>

    <!-- 音量 (自分のマイク・相手の音) -->
    <div v-if="audioLevels" data-testid="audio-levels" class="absolute top-3 right-3 w-44 bg-black/60 rounded-lg px-2 py-1.5 flex flex-col gap-1">
      <div v-for="row in levelRows" :key="row.key" :data-testid="`audio-level-${row.key}`" class="text-[11px] leading-tight text-white">
        <div class="flex items-center justify-between">
          <span>{{ row.label }}</span>
          <span v-if="row.db === null" class="text-gray-400">なし</span>
          <span v-else class="tabular-nums">{{ row.db }} dB</span>
        </div>
        <div class="h-1.5 rounded-full bg-gray-600 overflow-hidden">
          <div v-if="row.db !== null" data-testid="audio-level-bar" class="h-full bg-green-400" :style="{ width: levelWidth(row.db) }" />
        </div>
        <p v-if="row.key === 'remote' && remoteSilentWarning" data-testid="audio-remote-silent" class="mt-0.5 text-red-400 font-semibold">
          相手の音が届いていません
        </p>
      </div>
    </div>

  </div>
</template>
