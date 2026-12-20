<script setup lang="ts">
/**
 * 運行者の端末からのテスト発信。この端末の鍵・カメラ・マイクで、本物の点呼と同じ道 (signaling・通話) を通して席へかける。
 * 点呼の記録は作らない。席では「テスト着信 (見本)」として開き、判定は保存されない。
 *
 * 宛先は選ばない: 本物の点呼と同じく、同じ会社の受付中の席すべてに着信が出る (2026-12-20 ユーザー指示)。
 * 誰も出なければ {@link RING_LIMIT_MS} で自動で切る (切り忘れで席を鳴らし続けない)。
 *
 * システム管理者のタブ「テスト着信」(`RemoteTenkoTestCall`) は管理者の PC から 1 席だけにかけるもので、端末の鍵は通らない。
 */
import { createTestCallStream, deviceTestRoomId, type TestCallKind } from '~/utils/test-call-stream'

defineProps<{ closeLabel: string }>()
const emit = defineEmits<{ close: [] }>()

const RING_LIMIT_MS = 60_000

const wsUrl = (useRuntimeConfig().public.signalingUrl as string).replace(/^http/, 'ws')
const webRtc = useWebRtc('device')

const kind = ref<TestCallKind>('it')
const state = ref<'idle' | 'starting' | 'calling'>('idle')
/** 席が 1 度でも出たか */
const answered = ref(false)
const message = ref<string | null>(null)
const usesSample = ref(false)
let stopStream: (() => void) | null = null
let ringTimer: ReturnType<typeof setTimeout> | null = null
/** 発信の世代。待つあいだにやめたら、古い発信は開いたものを閉じて終わる */
let generation = 0

async function openStream(): Promise<{ stream: MediaStream, stop: () => void }> {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true })
    usesSample.value = false
    return { stream, stop: () => stream.getTracks().forEach(t => t.stop()) }
  }
  catch {
    usesSample.value = true
    return createTestCallStream()
  }
}

function hangup(text: string | null = null) {
  generation += 1
  if (ringTimer) clearTimeout(ringTimer)
  ringTimer = null
  webRtc.disconnect()
  stopStream?.()
  stopStream = null
  state.value = 'idle'
  message.value = text
}

async function start() {
  const gen = ++generation
  state.value = 'starting'
  answered.value = false
  message.value = null
  const opened = await openStream()
  if (gen !== generation) return opened.stop()
  stopStream = opened.stop
  try {
    // 鍵は渡さない: 本物の点呼と同じく useWebRtc がこの端末の鍵を選ぶ (取れなければ理由を付けて失敗する)
    await webRtc.connect(wsUrl, deviceTestRoomId(kind.value))
    if (gen !== generation) return
    await webRtc.startStreaming(opened.stream)
  }
  catch (e) {
    if (gen === generation) hangup(`発信できませんでした: ${(e as Error).message}`)
    return
  }
  if (gen !== generation) return
  state.value = 'calling'
  ringTimer = setTimeout(() => hangup('60 秒のあいだ、どの席も出ませんでした'), RING_LIMIT_MS)
}

watch(webRtc.isPeerConnected, (connected) => {
  if (state.value === 'idle') return
  if (connected) {
    answered.value = true
    if (ringTimer) clearTimeout(ringTimer)
  }
  else if (answered.value) hangup('席が通話を終えました')
})
watch(webRtc.error, (e) => {
  if (e && state.value === 'calling') hangup(`切れました: ${e}`)
})

const statusText = computed(() => {
  if (!webRtc.isConnected.value) return 'つないでいます…'
  if (!webRtc.isPeerConnected.value) return '席を呼び出しています…'
  return webRtc.remoteStream.value ? '席と通話中' : '席が出ました。映像と音声を待っています…'
})

useKioskScreen().declareReloadBlocked(() => state.value !== 'idle')
useKioskScreen().declareDeviceBusy(() => state.value !== 'idle')
onUnmounted(() => hangup())
</script>

<template>
  <div class="space-y-4" data-testid="kiosk-test-call">
    <div>
      <h2 class="text-lg font-bold text-gray-800">テスト発信</h2>
      <p class="mt-1 text-sm text-gray-500">
        この端末から、同じ会社の点呼受付の席すべてに着信を出します。点呼の記録は作りません。
      </p>
    </div>

    <template v-if="state === 'idle'">
      <div class="flex gap-4 text-sm text-gray-700">
        <label class="flex items-center gap-1">
          <input v-model="kind" type="radio" name="kiosk-test-call-kind" value="it">
          IT点呼
        </label>
        <label class="flex items-center gap-1">
          <input v-model="kind" type="radio" name="kiosk-test-call-kind" value="remote">
          遠隔点呼
        </label>
      </div>
      <button class="w-full py-3 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-medium" data-testid="kiosk-test-call-start" @click="start">
        発信する
      </button>
    </template>
    <template v-else>
      <p class="rounded-lg bg-blue-50 border border-blue-200 px-4 py-3 text-sm font-semibold text-blue-800" data-testid="kiosk-test-call-status">{{ statusText }}</p>
      <p v-if="usesSample" class="text-sm text-amber-700" data-testid="kiosk-test-call-sample">カメラかマイクを開けないので、見本の映像 (音なし) を送っています</p>
      <RemoteCamera :stream="webRtc.remoteStream.value as MediaStream | null" />
      <button class="w-full py-3 rounded-lg bg-red-100 hover:bg-red-200 text-red-700 font-medium" data-testid="kiosk-test-call-stop" @click="hangup()">
        切る
      </button>
    </template>

    <p v-if="message" class="rounded-lg bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-800" data-testid="kiosk-test-call-message">{{ message }}</p>

    <button class="w-full text-sm text-gray-500 hover:text-gray-700 underline" data-testid="kiosk-test-call-close" @click="emit('close')">{{ closeLabel }}</button>
  </div>
</template>
