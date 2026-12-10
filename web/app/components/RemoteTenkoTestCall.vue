<script setup lang="ts">
/**
 * 遠隔点呼のテスト着信 (システム管理者のタブ)。乗務員の端末の代わりに signaling の部屋へ入り、
 * 選んだ運行管理者席の受け画面 (`TenkoRemoteAdminView`) にだけ着信を出す。点呼の記録は作らない。
 *
 * - 部屋は `seat-test-<席の端末 ID>_<乱数>`。signaling は宛先の席を名乗った一覧にだけ出すので、ほかの席は鳴らない
 * - 送る映像は「テスト着信」と時刻を描いた見本。「このパソコンのカメラ・マイクを使う」を入れると本物を送る
 * - 受け画面が応答すると、運行管理者の映像がここに出る
 */
import { listCamHostKeys } from '~/utils/api'
import { kioskDeviceIdFromSub } from '~/utils/kiosk-remote'
import { createTestCallStream, seatTestRoomId, type TestCallSeat } from '~/utils/test-call-stream'

const config = useRuntimeConfig()
const webRtc = useWebRtc('device')

/** 宛先の候補 = 運行管理者席の鍵 (受け画面は同じ鍵の ID `alarm-<指紋>` を名乗る) */
const seats = ref<TestCallSeat[]>([])
const seatId = ref('')
const useCamera = ref(false)
const roomId = ref<string | null>(null)
const starting = ref(false)
const error = ref<string | null>(null)
/** 発信した席の名前 (状態の文言に使う) */
const seatName = ref('')
let stopStream: (() => void) | null = null

/** 受け画面が名乗る席の ID (`alarm:<指紋>` → `alarm-<指紋>`) */
function seatIdOf(s: TestCallSeat): string {
  return kioskDeviceIdFromSub(s.device_id)!
}

/**
 * 宛先の選択肢の文言。名前が同じ・似た席を見分けられるよう、開発用の印と鍵の ID を添える
 * (2026-12-10 ユーザー指摘「端末の ID も開発用かも出して わからん」)
 */
function seatLabel(s: TestCallSeat): string {
  return [s.label ?? '名前なし', ...(s.dev ? ['[開発用]'] : []), `ID ${seatIdOf(s)}`].join(' / ')
}

onMounted(async () => {
  try {
    seats.value = (await listCamHostKeys()).seats ?? []
  }
  catch {
    error.value = '運行管理者席の一覧を読めませんでした'
  }
})

async function openStream(): Promise<{ stream: MediaStream, stop: () => void }> {
  if (useCamera.value) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true })
      return { stream, stop: () => stream.getTracks().forEach(t => t.stop()) }
    }
    catch {
      error.value = 'カメラ・マイクを開けなかったので、見本の映像で発信します'
    }
  }
  return createTestCallStream()
}

async function start() {
  starting.value = true
  error.value = null
  const opened = await openStream()
  const id = seatTestRoomId(seatId.value)
  const wsUrl = (config.public.signalingUrl as string).replace(/^https/, 'wss').replace(/^http:/, 'ws:')
  try {
    await webRtc.connect(wsUrl, id, 'room')
    await webRtc.startStreaming(opened.stream)
    stopStream = opened.stop
    seatName.value = seats.value.find(s => seatIdOf(s) === seatId.value)!.label ?? '名前なし'
    roomId.value = id
  }
  catch {
    opened.stop()
    webRtc.disconnect()
    error.value = 'シグナリングサーバーへの接続に失敗しました'
  }
  starting.value = false
}

function stop() {
  webRtc.disconnect()
  stopStream?.()
  stopStream = null
  roomId.value = null
}

const statusText = computed(() => {
  if (!webRtc.isConnected.value) return '接続中...'
  if (!webRtc.isPeerConnected.value) return `${seatName.value} に着信中 (応答待ち)`
  return `${seatName.value} と通話中`
})

onUnmounted(stop)
</script>

<template>
  <div class="space-y-4" data-testid="test-call">
    <div>
      <h2 class="text-lg font-bold text-gray-800">遠隔点呼のテスト着信</h2>
      <p class="text-sm text-gray-500 mt-1">
        乗務員の端末の代わりに、選んだ運行管理者席の「遠隔点呼」へ着信を出します。ほかの席には出ません。点呼の記録は作りません。
      </p>
    </div>

    <div v-if="!roomId" class="space-y-3">
      <label class="block text-sm text-gray-700">
        着信を出す席
        <select v-model="seatId" class="mt-1 block w-full max-w-md rounded-lg border border-gray-300 px-3 py-2" data-testid="test-call-seat">
          <option value="" disabled>選んでください</option>
          <option v-for="s in seats" :key="s.device_id" :value="seatIdOf(s)">{{ seatLabel(s) }}</option>
        </select>
      </label>
      <label class="flex items-center gap-2 text-sm text-gray-700">
        <input v-model="useCamera" type="checkbox" data-testid="test-call-use-camera">
        このパソコンのカメラ・マイクを使う (外すと見本の映像を送ります)
      </label>
      <button
        class="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-medium disabled:opacity-50"
        :disabled="starting || !seatId"
        data-testid="test-call-start"
        @click="start"
      >
        {{ starting ? '発信中...' : 'テスト着信を出す' }}
      </button>
    </div>

    <div v-else class="space-y-3">
      <div class="rounded-lg bg-blue-50 border border-blue-200 px-4 py-3 text-sm">
        <div class="font-semibold text-blue-800" data-testid="test-call-status">{{ statusText }}</div>
        <div class="text-blue-500 text-xs mt-0.5 font-mono">{{ roomId }}</div>
      </div>
      <RemoteCamera :stream="webRtc.remoteStream.value" />
      <button
        class="w-full py-2 text-sm rounded-lg bg-red-100 hover:bg-red-200 text-red-700 font-medium"
        data-testid="test-call-stop"
        @click="stop"
      >
        テスト着信を切る
      </button>
    </div>

    <div v-if="error" class="rounded-lg bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-800" data-testid="test-call-error">
      {{ error }}
    </div>
  </div>
</template>
