<script setup lang="ts">
/**
 * 画面共有のアプリ (`alc-share.ippoan.org` のトップ。manifest は `manifest-share.webmanifest`)。
 * `app.vue` がこのドメインのときだけ、ページの代わりにこれを出す。
 *
 * パソコンの画面全体をシステム管理者に見せる。見る側はシステム管理者タブの「画面共有」
 * (`AdminDashboard` → `ScreenShareAdminView target="sysadmin"`)。共有が届くとそこにバッジと音が出る。
 * 管理者が打った文字はこの画面に大きく出す。
 *
 * 点呼の画面とは別のウィンドウに置けるので、alc-app のどの画面 (どの役割) を操作していても共有は切れない。
 * **鍵**: 共有には、この PC の alc の端末の鍵 (運行管理者席・キオスク・測定台) が要る (signaling が
 * screen-sys- の部屋に鍵とテナントを求める)。別ドメインなので、見えない iframe (alc の `/share-key.html`) 経由で、
 * この PC で開いている alc のウィンドウに出してもらう (`utils/share-app.ts`)。alc の画面が開いていなければ共有できない
 *
 * **管理者のマウス**: 管理者が共有の映像の上で動かした・押したマウスが届くので、同じ iframe に渡す。alc のウィンドウが
 * 拡張 alc-cam に渡し、この PC のカーソルが動き・クリックされる (`utils/remote-pointer.ts`。拡張が無い PC では何も起きない)
 */
import { playChime } from '~/utils/chime'
import { formatShareTextTime } from '~/utils/it-tenko'
import { formatFileSize, shareFileStatusText } from '~/utils/share-file'
import { alcOriginFor, requestShareKey, sendSharePointer } from '~/utils/share-app'

useHead({ title: '画面共有' })

const config = useRuntimeConfig()
const signalingUrl = config.public.signalingUrl as string

/** この PC の alc のオリジン (表示後に決める。SSR では iframe を出さない) */
const alcOrigin = ref('')
/** 中継の iframe (alc の `/share-key.html`) */
const keyFrame = ref<HTMLIFrameElement | null>(null)
/** 鍵を頼んでいる途中 */
const isFetchingKey = ref(false)
/** 鍵が取れなかった (alc の画面が開いていない・端末登録が無い) */
const keyMissing = ref(false)

async function start() {
  const frame = keyFrame.value?.contentWindow
  if (!frame || isFetchingKey.value) return
  keyMissing.value = false
  isFetchingKey.value = true
  const token = await requestShareKey(frame, alcOrigin.value)
  isFetchingKey.value = false
  if (!token) {
    keyMissing.value = true
    return
  }
  await startSharing(signalingUrl, 'sysadmin', token)
}

/** つなぎ方の手順 (図は public/share-guide/。共有を始めたら出さない) */
const GUIDE_STEPS = [
  { text: 'このパソコンで alc の画面 (点呼受付・運行管理者・キオスクなど) を開いたままにします。', image: '/share-guide/step1-alc.svg' },
  { text: '「システム管理者に画面を見せる」を押します。', image: '/share-guide/step2-button.svg' },
  { text: '出てきた画面で「画面全体」を選び、画面の絵を押します。', image: '/share-guide/step3-entire-screen.svg' },
  { text: '「共有」を押します。マイクの使用を聞かれたら「許可」を押します。', image: '/share-guide/step4-share.svg' },
] as const


const { isSharing, isStarting, error, isPeerConnected, isConnected, isMuted, endedByAdmin, receivedTexts, receivedImages, remoteStream, onPointer, canSendFile, fileSend, sendFile, startSharing, stopSharing, toggleMute } = useScreenShare()

// 管理者のリモートポインタ → iframe (alc のオリジン) → alc のウィンドウ → 拡張
const stopPointer = onPointer((pointer) => {
  // iframe は alc のオリジンが決まってから出す (v-if) ので、窓があればオリジンもある
  const frame = keyFrame.value?.contentWindow
  if (frame) sendSharePointer(frame, alcOrigin.value, pointer)
})
onBeforeUnmount(stopPointer)

/** 「ファイルを送る」で選んだファイル。同じファイルをもう一度選べるよう、欄は毎回空に戻す */
const fileInput = ref<HTMLInputElement | null>(null)
function onPickFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) sendFile(file)
}

/** この端末のブラウザが画面共有を出せるか (スマホ・タブレットの多くは出せない) */
const canShare = ref(true)
onMounted(() => {
  alcOrigin.value = alcOriginFor(window.location.origin)
  canShare.value = typeof navigator.mediaDevices?.getDisplayMedia === 'function'
})

const statusLabel = computed(() => {
  if (isPeerConnected.value) return 'システム管理者が見ています'
  if (isConnected.value) return 'システム管理者を待っています'
  return '接続中...'
})

// 管理者の声 (視聴している側のマイク) を流す
const audioRef = ref<HTMLAudioElement | null>(null)
watch(remoteStream, (stream) => {
  if (audioRef.value) audioRef.value.srcObject = stream
})

// 管理者から文字・画像が届いたら音で知らせる
watch(() => receivedTexts.value.length + receivedImages.value.length, (now, before) => {
  if (now > before) playChime()
})

/** 届いた文字と画像を 1 つの並びに。新しいものを先頭に (いちばん目に入る所に最新を出す) */
const messagesNewestFirst = computed(() => [
  ...receivedTexts.value.map((m, i) => ({ key: `t${i}`, at: m.at, text: m.text, src: null as string | null })),
  ...receivedImages.value.map((m, i) => ({ key: `i${i}`, at: m.at, text: null as string | null, src: m.src })),
].sort((a, b) => b.at - a.at || b.key.localeCompare(a.key)))
</script>

<template>
  <div class="flex-1 flex flex-col items-center px-4 py-8">
    <div class="w-full max-w-xl space-y-6">
      <h1 class="text-2xl font-bold text-gray-800 text-center">画面共有</h1>

      <div v-if="!canShare" class="rounded-xl bg-amber-50 border border-amber-200 px-5 py-4 text-amber-800" data-testid="share-unsupported">
        この端末では画面共有できません。パソコンの Chrome か Edge で開いてください。
      </div>

      <!-- 共有していない -->
      <template v-else-if="!isSharing">
        <p class="text-gray-600 text-center">
          困ったときは、このボタンでシステム管理者にパソコンの画面を見せられます。
        </p>
        <div v-if="endedByAdmin" class="rounded-xl bg-amber-50 border border-amber-200 px-5 py-3 text-amber-800 text-center" data-testid="share-ended-by-admin">
          システム管理者が画面共有を終了しました
        </div>
        <div v-if="error" class="rounded-xl bg-red-50 border border-red-200 px-5 py-3 text-red-700 text-center" data-testid="share-error">
          {{ error }}
        </div>
        <div v-if="keyMissing" class="rounded-xl bg-amber-50 border border-amber-200 px-5 py-3 text-amber-800 text-center" data-testid="share-key-missing">
          このパソコンで alc の画面 (点呼受付・運行管理者・キオスクなど) を開いてから、もう一度押してください。
        </div>
        <button
          class="w-full py-5 rounded-2xl bg-sky-700 hover:bg-sky-800 text-white text-xl font-bold shadow transition-colors disabled:opacity-50"
          :disabled="isStarting || isFetchingKey"
          data-testid="share-start"
          @click="start"
        >
          {{ isStarting || isFetchingKey ? '準備しています...' : 'システム管理者に画面を見せる' }}
        </button>
        <!-- つなぎ方 (共有を始めたら出さない) -->
        <section class="rounded-2xl bg-white border border-gray-200 p-5 space-y-4" data-testid="share-guide">
          <h2 class="text-base font-bold text-gray-800">つなぎ方</h2>
          <ol class="space-y-5">
            <li v-for="(step, i) in GUIDE_STEPS" :key="step.image" class="space-y-2" data-testid="share-guide-step">
              <p class="text-gray-800">
                <span class="inline-flex items-center justify-center w-6 h-6 mr-1 rounded-full bg-sky-700 text-white text-sm font-bold">{{ i + 1 }}</span>
                {{ step.text }}
              </p>
              <img :src="step.image" :alt="step.text" class="w-full rounded-xl border border-gray-200">
            </li>
          </ol>
        </section>
      </template>

      <!-- 共有中 -->
      <template v-else>
        <div
          class="flex items-center gap-3 rounded-2xl px-5 py-4 text-white"
          :class="isPeerConnected ? 'bg-green-600' : 'bg-amber-500'"
          data-testid="share-status"
        >
          <span class="w-3 h-3 rounded-full bg-white animate-pulse" />
          <span class="text-lg font-bold flex-1">{{ statusLabel }}</span>
        </div>

        <!-- 管理者からのメッセージと画像 (最新が上) -->
        <div class="rounded-2xl bg-white border border-gray-200 p-5 space-y-3" data-testid="share-texts">
          <h2 class="text-sm font-semibold text-gray-600">システム管理者からのメッセージ</h2>
          <p v-if="messagesNewestFirst.length === 0" class="text-gray-400">まだありません</p>
          <div
            v-for="(m, i) in messagesNewestFirst"
            :key="m.key"
            class="rounded-xl px-4 py-3"
            :class="i === 0 ? 'bg-blue-50 border border-blue-200 text-xl text-gray-900' : 'text-base text-gray-600'"
            :data-testid="m.src ? 'share-image' : 'share-text'"
          >
            <div class="text-xs text-gray-400 mb-1">{{ formatShareTextTime(m.at) }}</div>
            <img v-if="m.src" :src="m.src" alt="システム管理者から届いた画像" class="max-w-full rounded-lg border border-gray-200" :class="i === 0 ? 'max-h-[60vh]' : 'max-h-40'">
            <ShareTextMessage v-else :text="m.text!" />
          </div>
        </div>

        <!-- システム管理者へファイルを送る -->
        <div class="rounded-2xl bg-white border border-gray-200 p-5 space-y-2" data-testid="share-file">
          <button
            class="w-full py-3 rounded-xl bg-sky-100 hover:bg-sky-200 text-sky-800 font-semibold transition-colors disabled:opacity-50"
            :disabled="!canSendFile || fileSend?.status === 'sending'"
            data-testid="share-file-button"
            @click="fileInput?.click()"
          >
            ファイルを送る
          </button>
          <input ref="fileInput" type="file" class="hidden" data-testid="share-file-input" @change="onPickFile">
          <p v-if="!canSendFile" class="text-sm text-gray-500" data-testid="share-file-wait">相手が画面を見始めると送れます。押せないままなら、相手の画面を更新してもらってください</p>
          <div v-if="fileSend" class="text-gray-700" data-testid="share-file-status">
            <div class="break-all">{{ fileSend.name }} ({{ formatFileSize(fileSend.size) }})</div>
            <div class="font-semibold">{{ shareFileStatusText(fileSend) }}</div>
          </div>
        </div>

        <div class="flex gap-3">
          <button
            class="flex-1 py-3 rounded-xl font-semibold transition-colors"
            :class="isMuted ? 'bg-red-100 hover:bg-red-200 text-red-700' : 'bg-gray-100 hover:bg-gray-200 text-gray-700'"
            data-testid="share-mute"
            @click="toggleMute"
          >
            {{ isMuted ? 'マイク: ミュート中' : 'マイク: ON' }}
          </button>
          <button
            class="flex-1 py-3 rounded-xl bg-red-600 hover:bg-red-700 text-white font-semibold transition-colors"
            data-testid="share-stop"
            @click="stopSharing"
          >
            共有をやめる
          </button>
        </div>
      </template>

      <audio ref="audioRef" autoplay playsinline class="hidden" />
      <!-- 端末の鍵の中継 (alc の静的ページ。Nuxt のアプリは読み込まない) -->
      <iframe
        v-if="alcOrigin"
        ref="keyFrame"
        :src="`${alcOrigin}/share-key.html`"
        class="hidden"
        title="share-key"
        data-testid="share-key-frame"
      />
    </div>
  </div>
</template>
