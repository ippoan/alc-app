<script setup lang="ts">
/**
 * 画面共有を始める浮きボタンと、共有中の小さなパネル。
 *
 * - `to="manager"` (既定): 運行者の画面 (`pages/index.vue`) から運行管理者に見せる。ボタンは「画面共有」
 * - `to="sysadmin"`: alc の全画面の右下 (`app.vue`) からシステム管理者に見せる。ボタンは「画面共有 システム管理者」。
 *   この PC の端末の鍵 (`getShareKey`) を付けて入る (signaling が screen-sys- の部屋に鍵を求める)。鍵が無ければ始めない。
 *   管理者が映像の上で動かした・押したマウスは、画面共有のアプリから届いたときと同じ道で拡張へ渡す
 *   (`forwardSharePointer`)。見る側はシステム管理者タブの「画面共有」(`ScreenShareAdminView target="sysadmin"`)
 */
import { playChime } from '~/utils/chime'
import { formatShareTextTime } from '~/utils/it-tenko'
import { formatFileSize, shareFileStatusText } from '~/utils/share-file'
import { forwardSharePointer, getShareKey } from '~/composables/useShareKeyResponder'
import type { ScreenShareTarget } from '~/utils/it-tenko'

const props = withDefaults(defineProps<{ to?: ScreenShareTarget }>(), { to: 'manager' })
const toSysadmin = props.to === 'sysadmin'

const config = useRuntimeConfig()
const signalingUrl = config.public.signalingUrl as string

const { isSharing, roomId, error, isPeerConnected, isConnected, isMuted, endedByAdmin, remoteStream, receivedTexts, receivedImages, onPointer, canSendFile, fileSend, sendFile, startSharing, stopSharing, toggleMute } = useScreenShare()

/** システム管理者向けで、端末の鍵を取っている途中 */
const isFetchingKey = ref(false)
/** システム管理者向けで、端末の鍵が取れなかった (ボタンを押したときだけ出て、数秒で消える) */
const keyMissing = ref(false)
const KEY_MISSING_MS = 6000
let keyMissingTimer: ReturnType<typeof setTimeout> | undefined
onBeforeUnmount(() => clearTimeout(keyMissingTimer))
/** システム管理者向けのボタンの名前。携帯の幅では絵だけなので `aria-label` にも入れる */
const startLabel = computed(() => isFetchingKey.value ? '準備しています...' : '画面共有 システム管理者')
// 端末として登録していない携帯のアプリでは、押しても鍵が無くて始められないので、システム管理者向けは出さない。
// アプリには USB の機体が付かず (Web Serial が無い)、鍵の出どころは端末登録の鍵だけなので、押す前に分かる
const { isAndroidApp } = useFingerprint()
const { hasKioskCredential, hasDeviceJwt } = useDeviceToken()
const hidden = computed(() => toSysadmin && isAndroidApp.value && !hasKioskCredential.value && !hasDeviceJwt.value)

async function start() {
  if (!toSysadmin) return startSharing(signalingUrl)
  if (isFetchingKey.value) return
  keyMissing.value = false
  clearTimeout(keyMissingTimer)
  isFetchingKey.value = true
  const token = await getShareKey()
  isFetchingKey.value = false
  if (!token) {
    keyMissing.value = true
    keyMissingTimer = setTimeout(() => { keyMissing.value = false }, KEY_MISSING_MS)
    return
  }
  await startSharing(signalingUrl, 'sysadmin', token)
}

// システム管理者のマウス → 拡張 (この PC のカーソル)
if (toSysadmin) onBeforeUnmount(onPointer(forwardSharePointer))

// 管理者から文字・画像が届いたら音で知らせる (中身はパネルに出す)
watch(() => receivedTexts.value.length + receivedImages.value.length, (now, before) => {
  if (now > before) playChime()
})

/** 「ファイルを送る」で選んだファイル。同じファイルをもう一度選べるよう、欄は毎回空に戻す */
const fileInput = ref<HTMLInputElement | null>(null)
function onPickFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) sendFile(file)
}

// 画面共有の最中は、端末 (CoreS3) の更新を始めさせない (Refs ippoan/alc-app#425)。
// `useScreenShare()` は呼ぶごとに別の状態を持つので、持ち主のここで申告する
useKioskScreen().declareDeviceBusy(() => isSharing.value)

const { isAndroidLandscape } = useAndroidLandscape()
const shortRoomId = computed(() => roomId.value ? roomId.value.slice(-8).toUpperCase() : null)

const audioRef = ref<HTMLAudioElement | null>(null)
watch(() => remoteStream.value, (stream) => {
  if (audioRef.value) {
    audioRef.value.srcObject = stream
  }
})

const statusLabel = computed(() => {
  if (isPeerConnected.value) return toSysadmin ? 'システム管理者が視聴中' : '管理者が視聴中'
  if (isConnected.value) return '待機中...'
  return '接続中...'
})
</script>

<template>
  <!-- 固定フローティング UI: タブ切り替えに関係なく常時表示 -->
  <!-- システム管理者向けは app.vue の右下の縦の並び (版の表示の上) に入るので、ここでは位置を決めない。運行管理者向けはその上
       (携帯の幅では、右下に 3 つ並んでも重ならない高さ) -->
  <div v-if="!hidden" :class="toSysadmin ? 'flex flex-col items-end' : ['corner-item corner-buttons fixed z-50', isAndroidLandscape ? 'top-1 right-14' : 'right-2']" :style="toSysadmin || isAndroidLandscape ? undefined : { bottom: 'calc(1.75rem + var(--corner-height, 8.5rem))' }">
    <!-- 共有中: コンパクトパネル -->
    <div
      v-if="isSharing"
      class="corner-keep rounded-2xl shadow-lg border bg-white overflow-hidden w-52"
    >
      <!-- ステータスヘッダー -->
      <div
        class="flex items-center gap-2 px-3 py-2"
        :class="isPeerConnected ? 'bg-green-500' : 'bg-yellow-400'"
      >
        <span class="w-2 h-2 rounded-full bg-white opacity-90 animate-pulse" />
        <span class="text-xs font-semibold text-white flex-1">{{ statusLabel }}</span>
      </div>

      <!-- 共有 ID -->
      <div class="px-3 py-2 text-center">
        <div class="text-xs text-gray-400 mb-0.5">共有 ID</div>
        <div class="font-mono text-lg font-bold tracking-widest text-gray-800">{{ shortRoomId }}</div>
      </div>

      <!-- 管理者から届いた文字 (新しいものが下) -->
      <div v-if="receivedTexts.length + receivedImages.length > 0" class="mx-3 mb-2 max-h-40 overflow-y-auto rounded-lg bg-blue-50 border border-blue-200 px-2 py-1.5 space-y-1" data-testid="screen-share-received-texts">
        <div class="text-[10px] font-semibold text-blue-700">管理者からのメッセージ</div>
        <div v-for="(m, i) in receivedTexts" :key="i" class="text-sm text-gray-800">
          <div class="text-[10px] text-gray-400">{{ formatShareTextTime(m.at) }}</div>
          <ShareTextMessage :text="m.text" />
        </div>
        <img
          v-for="(m, i) in receivedImages"
          :key="`img-${i}`"
          :src="m.src"
          alt="管理者から届いた画像"
          class="w-full rounded border border-blue-200"
          data-testid="screen-share-received-image"
        >
      </div>

      <!-- エラー -->
      <div v-if="error" class="px-3 pb-2 text-xs text-red-600 text-center">{{ error }}</div>

      <!-- システム管理者へファイルを送る -->
      <div v-if="toSysadmin" class="px-3 pb-1 space-y-1 text-xs" data-testid="screen-share-file">
        <button
          class="w-full py-1.5 font-semibold rounded-lg bg-sky-100 hover:bg-sky-200 text-sky-800 transition-colors disabled:opacity-50"
          :disabled="!canSendFile || fileSend?.status === 'sending'"
          data-testid="screen-share-file-button"
          @click="fileInput?.click()"
        >
          ファイルを送る
        </button>
        <input ref="fileInput" type="file" class="hidden" data-testid="screen-share-file-input" @change="onPickFile">
        <p v-if="!canSendFile" class="text-gray-500" data-testid="screen-share-file-wait">相手が画面を見始めると送れます。押せないままなら、相手の画面を更新してもらってください</p>
        <div v-if="fileSend" class="text-gray-700" data-testid="screen-share-file-status">
          <div class="break-all">{{ fileSend.name }} ({{ formatFileSize(fileSend.size) }})</div>
          <div class="font-semibold">{{ shareFileStatusText(fileSend) }}</div>
        </div>
      </div>

      <!-- マイクミュート -->
      <div class="px-3 pb-1">
        <button
          class="w-full py-1.5 text-xs font-semibold rounded-lg transition-colors flex items-center justify-center gap-1"
          :class="isMuted ? 'bg-red-100 hover:bg-red-200 text-red-700' : 'bg-gray-100 hover:bg-gray-200 text-gray-600'"
          @click="toggleMute"
        >
          <svg v-if="!isMuted" class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
              d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z" />
          </svg>
          <svg v-else class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
              d="M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z M17 14l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2" />
          </svg>
          {{ isMuted ? 'ミュート中' : 'マイクON' }}
        </button>
      </div>

      <!-- 停止ボタン -->
      <div class="px-3 pb-3">
        <button
          class="w-full py-1.5 text-xs font-semibold rounded-lg bg-red-100 hover:bg-red-200 text-red-700 transition-colors"
          @click="stopSharing"
        >
          共有を停止
        </button>
      </div>

      <!-- 管理者の音声再生 -->
      <audio ref="audioRef" autoplay playsinline class="hidden" />
    </div>

    <!-- 未共有: 小さいボタン -->
    <template v-else>
      <!-- 運行管理者の「画面共有を終了」で止まった直後だけ出る (数秒で消える) -->
      <div
        v-if="endedByAdmin"
        class="mb-2 rounded-lg shadow bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-800 max-w-52"
        data-testid="screen-share-ended-by-admin"
      >
        {{ toSysadmin ? 'システム管理者' : '管理者' }}が画面共有を終了しました
      </div>
      <div v-if="error" class="mb-2 rounded-lg shadow bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700 max-w-52">
        {{ error }}
      </div>
      <div v-if="keyMissing" class="mb-2 rounded-lg shadow bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-800 max-w-52" data-testid="screen-share-key-missing">
        この端末は登録されていないので、システム管理者に共有できません
      </div>
      <button
        v-if="toSysadmin"
        class="flex items-center gap-1.5 p-2 sm:px-3 sm:py-0 sm:w-48 sm:h-8 rounded-full shadow bg-white/90 border border-gray-200 hover:bg-gray-50 text-gray-600 text-xs font-medium transition-colors disabled:opacity-50"
        :disabled="isFetchingKey"
        :aria-label="startLabel"
        :title="startLabel"
        data-testid="screen-share-sysadmin-start"
        @click="start"
      >
        <svg class="w-5 h-5 sm:w-3.5 sm:h-3.5 text-sky-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
            d="M9.75 17L9 20l-1 1h8l-1-1-.75-3M3 13h18M5 17h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
        </svg>
        <span class="hidden sm:inline">{{ startLabel }}</span>
      </button>
      <button
        v-else
        class="flex items-center gap-1.5 p-2 sm:px-3 sm:py-0 sm:w-48 sm:h-8 rounded-full shadow bg-white/90 border border-gray-200 hover:bg-gray-50 text-gray-600 text-xs font-medium transition-colors"
        aria-label="画面共有"
        title="画面共有"
        @click="start"
      >
        <svg class="w-5 h-5 sm:w-3.5 sm:h-3.5 text-blue-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
            d="M9.75 17L9 20l-1 1h8l-1-1-.75-3M3 13h18M5 17h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
        </svg>
        <span class="hidden sm:inline">画面共有</span>
      </button>
    </template>
  </div>
</template>
