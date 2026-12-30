<script setup lang="ts">
/**
 * 画面共有を見る部品。運行管理者タブ (`ManagerDashboard.vue`) と、IT点呼 の受け画面
 * (`TenkoItAdminView.vue`。警告デバイスが繋がっている席だけ) が置く。
 *
 * **視聴を始めた時点で、その部屋だけを着信から外す** (`useActiveRooms().markHandled`)。
 * `setJoined` は使わない — 立てると点呼の着信まで鳴らなくなる。
 *
 * 止め方は 2 つ: 「視聴をやめる」は自分が抜けるだけで共有は続く。「画面共有を終了」は
 * 共有している側に合図を送って共有そのものを止めさせる (部屋が一覧から消えたら終わり)。
 *
 * **相手のマウスを操作できる**: 映像の上でマウスを動かす・押すと、共有している PC の本物のカーソルが動き、左クリックされる
 * (押した所に波紋。`utils/remote-pointer.ts`。相手の PC に拡張 alc-cam 0.5.3〜が入っているときだけ。無ければ何も起きない)。
 */
import { formatShareTextTime, splitRooms, type ScreenShareTarget } from '~/utils/it-tenko'
import { shrinkImage } from '~/utils/share-image'
import { containPos, createPointerSender, PHONE_INPUT_MAX, POINTER_GAP_MS, type PhoneButtonGroup } from '~/utils/remote-pointer'
import { formatShotTime, PHONE_GUIDE, PHONE_LOCATION_TEXT } from '~/utils/phone-share'
import { formatFileSize, type ShareFile } from '~/utils/share-file'
import { bugReportAttachmentKind, bugReportImageType, bugReportPage, bugReportToken, sendBugReport } from '~/utils/bug-report'
import { formatJst } from '~/utils/cam-clips'
import { saveBytes } from '~/utils/tenko-forms'
import { SHARE_APP_ORIGIN } from '~/composables/useRoleManifest'

/** 「画面共有を終了」を押してから、部屋が消えるのを待つ時間。過ぎたら失敗の文を出す */
const END_SHARE_TIMEOUT_MS = 5000

const props = defineProps<{
  /** true の間は見始められない (IT点呼 の受け画面が、点呼を開いている間に渡す) */
  disabled?: boolean
  /**
   * どちら向けの画面共有を並べるか。既定は運行管理者席向け (`screen-`)。
   * システム管理者タブは `sysadmin` (`screen-sys-`。運行者のハンバーガーの「システム管理者に画面を見せる」)
   */
  target?: ScreenShareTarget
}>()
const isSysAdmin = computed(() => props.target === 'sysadmin')
/**
 * システム管理者に共有している端末の ID (screen-sys- の部屋に入った端末の鍵の sub = `alarm:<fp>`。signaling が peer_joined に載せる)。
 * 録画の設定でこの端末に結び付けたカメラを、映像の横に出す
 */
const sharerDeviceId = computed(() => isSysAdmin.value ? webRtc.peerDeviceId.value : null)
const emit = defineEmits<{
  /** 視聴を始めた / やめた */
  'update:viewing': [viewing: boolean]
}>()

const config = useRuntimeConfig()

// 共有している側へ文字を送る口も開く (`chat`)
const webRtc = useWebRtc('admin', { chat: true })

// --- 相手のマウスの操作: 映像の上のマウスで、共有している PC のカーソルを動かし押す (`utils/remote-pointer.ts`) ---
const pointer = createPointerSender(p => webRtc.sendPointer(p))
function pointerAt(event: MouseEvent) {
  // 映像の要素の上でだけ呼ばれる
  const video = event.currentTarget as HTMLVideoElement
  return containPos(video, video.getBoundingClientRect(), event.clientX, event.clientY)
}
/** 相手が共有しているのは USB でつないだ携帯か。携帯なら、マウスは指として送る (長押し・なぞる操作のため) */
const phone = computed(() => webRtc.phoneInfo.value)
function phoneButtons(group: PhoneButtonGroup) {
  return phone.value?.buttons.filter(b => (b.group ?? 'tool') === group) ?? []
}
// 携帯の Wi-Fi・メモ (キオスクの欄と同じ)。送ったら消す
const phoneSsid = ref('')
const phoneSecret = ref('')
const phoneMemo = ref('')
watch(() => phone.value?.ssid, (v) => { phoneSsid.value = v ?? '' })
watch(() => !!phone.value, (on) => {
  if (!on) for (const r of [phoneSecret, phoneMemo]) r.value = ''
})
function sendPhoneInput(id: 'wifi' | 'type' | 'memo') {
  const text = { wifi: phoneSsid, type: phoneSsid, memo: phoneMemo }[id]
  const secret = id === 'wifi' || id === 'type' ? phoneSecret.value : ''
  if (!webRtc.sendPointer({ t: 'input', id, text: id === 'type' ? '' : text.value.trim(), secret })) return
  if (id === 'memo') text.value = ''
  // 打ち込みは、欄を選び直してもう一度押せるよう残す
  if (id === 'wifi') phoneSecret.value = ''
}

/** 映像の上に置いている指の、最後の位置 */
let finger: { x: number, y: number } | null = null
let fingerAt = 0
function onFinger(a: 0 | 1 | 2, event: PointerEvent) {
  if (!phone.value || (a !== 0 && !finger)) return
  const pos = pointerAt(event)
  if (a === 0) {
    if (!pos) return
    ;(event.currentTarget as Element).setPointerCapture?.(event.pointerId)
  }
  if (a === 2 && (!pos || performance.now() - fingerAt < POINTER_GAP_MS)) return
  fingerAt = performance.now()
  // 映像の外で離したら、最後の位置で離す
  const at = pos ?? finger!
  webRtc.sendPointer({ t: 'touch', a, ...at })
  finger = a === 1 ? null : at
}

function onVideoMouseMove(event: MouseEvent) {
  if (phone.value) return
  pointer.move(pointerAt(event))
}
/** 携帯のスクロール */
function onVideoWheel(event: WheelEvent) {
  if (!phone.value) return
  pointer.wheel(pointerAt(event), event.deltaY)
}

/** いまの映像を 1 枚、この PC に PNG で保存する (手順書用) */
async function saveShot() {
  const video = videoRef.value
  if (!video?.videoWidth) return
  const canvas = document.createElement('canvas')
  Object.assign(canvas, { width: video.videoWidth, height: video.videoHeight })
  canvas.getContext('2d')?.drawImage(video, 0, 0)
  const a = document.createElement('a')
  a.href = canvas.toDataURL('image/png')
  a.download = `画面_${formatShotTime(new Date())}.png`
  a.click()
}

function onVideoClick(event: MouseEvent) {
  if (phone.value) return
  pointer.click(pointerAt(event))
}

// --- 共有している側へ送る文字・画像 ---
const SEND_FAILED = '送れませんでした。相手の画面がつながってからもう一度お試しください'
/** 1 度に送れる文字数。貼り付けた長い文を黙って切らないよう、欄では切らずに送信を止める */
const TEXT_MAX = 4000
const textDraft = ref('')
const isTextTooLong = computed(() => textDraft.value.length > TEXT_MAX)
/** 自分が送った文字・画像 (この視聴のあいだだけ。古い順) */
const sentTexts = ref<{ text: string | null, src: string | null, at: number }[]>([])
const textError = ref<string | null>(null)
function sendText() {
  // 改行と前後の空白はそのまま送る (コマンドを貼って渡すため)
  const text = textDraft.value
  if (!text.trim() || isTextTooLong.value) return
  if (!webRtc.sendText(text)) {
    textError.value = SEND_FAILED
    return
  }
  textError.value = null
  sentTexts.value = [...sentTexts.value, { text, src: null, at: Date.now() }]
  textDraft.value = ''
}

/** 画像を縮めている途中 */
const isSendingImage = ref(false)
/** 画像を縮めて (データチャネルの 1 通に収まる大きさ) 送る */
async function sendImageFile(file: Blob) {
  isSendingImage.value = true
  const src = await shrinkImage(file)
  isSendingImage.value = false
  if (!src) {
    textError.value = 'この画像は送れませんでした (読めない・大きすぎる)'
    return
  }
  if (!webRtc.sendImage(src)) {
    textError.value = SEND_FAILED
    return
  }
  textError.value = null
  sentTexts.value = [...sentTexts.value, { text: null, src, at: Date.now() }]
}
/** 「画像」ボタンで選んだファイル */
function onPickImage(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) void sendImageFile(file)
}
/** 文字の欄に画像を貼り付けた (スクリーンショットの Ctrl+V)。文字の貼り付けはそのまま */
function onPaste(event: ClipboardEvent) {
  const item = [...(event.clipboardData?.items ?? [])].find(i => i.type.startsWith('image/'))
  const file = item?.getAsFile()
  if (!file) return
  event.preventDefault()
  void sendImageFile(file)
}


const { activeRooms, start: startWatchingRooms, stop: stopWatchingRooms, reload: reloadActiveRooms, markHandled } = useActiveRooms()
// システム管理者向け (`screen-sys-`) は、signaling がシステム管理者の鍵にだけ返すので、鍵付きの一覧を見る
const sysRooms = useSysAdminScreenRooms()
const selectedRoomId = ref<string | null>(null)
const isViewActive = ref(false)
// 画面共有を見ている間は、席の警告デバイスの更新を始めさせない (Refs ippoan/alc-app#425)
useKioskScreen().declareDeviceBusy(() => isViewActive.value)
const isLoading = ref(false)
const loadError = ref<string | null>(null)
/** 「画面共有を終了」を押して、部屋が消えるのを待っている */
const isEnding = ref(false)
const endError = ref<string | null>(null)
let endTimer: ReturnType<typeof setTimeout> | null = null

const videoContainer = ref<HTMLElement | null>(null)
const videoRef = ref<HTMLVideoElement | null>(null)
const isFullscreen = ref(false)
/** こちらのマイクを相手に送らない。**既定は OFF** (必要なときだけ押して ON。マイクは繋いだまま track を止めるだけ) */
const isMuted = ref(true)
/** 視聴中のモーダルを一時的に閉じている (視聴はつながったまま。視聴をやめると戻る) */
const modalHidden = ref(false)
/** 相手 (共有している側) の声をこちらで鳴らさない。映像の要素の muted で止める (相手のマイクはそのまま)。**既定は OFF** */
const isPeerAudioMuted = ref(true)
function togglePeerAudio() {
  isPeerAudioMuted.value = !isPeerAudioMuted.value
}
const hasMic = ref(false)
let adminMicStream: MediaStream | null = null

function toggleFullscreen() {
  if (!videoContainer.value) return
  if (!document.fullscreenElement) {
    videoContainer.value.requestFullscreen()
  } else {
    document.exitFullscreen()
  }
}

// --- 届いたファイルを「報告 メール」で送る (システム管理者向けだけ。入力の窓は出さない) ---
/** 送った様子。`sending` / `done` のほかは、送れなかった理由の文 */
const mailStates = reactive(new Map<ShareFile, string>())

/** 画面に出す行。種類の判定と送った様子を付ける */
const fileRows = computed(() => webRtc.receivedFiles.value.map((file) => {
  const type = bugReportImageType(file.name)
  return { file, type, kind: bugReportAttachmentKind({ name: file.name, type }), mail: mailStates.get(file) }
}))

async function mailFile({ file, type, kind }: typeof fileRows.value[number]) {
  mailStates.set(file, 'sending')
  const attachment = new File([file.bytes as Uint8Array<ArrayBuffer>], file.name, { type })
  const result = await sendBugReport(String(config.public.recorderUrl), await bugReportToken('mail'), {
    channel: 'mail',
    text: [
      '画面共有で受け取ったファイルです',
      `相手: ${phone.value?.model || selectedRoomId.value}`,
      `ファイル名: ${file.name}`,
      `受け取った時刻: ${formatJst(new Date(file.at).toISOString())} (日本時間)`,
    ].join('\n'),
    reporter: useAuth().user.value?.name ?? '',
    images: kind === 'image' ? [attachment] : [],
    files: kind === 'file' ? [attachment] : [],
    ...bugReportPage(),
  })
  mailStates.set(file, result.ok ? 'done' : `送れませんでした (${result.reason})`)
}

function onFullscreenChange() {
  isFullscreen.value = !!document.fullscreenElement
}

const screenRooms = computed(() => isSysAdmin.value ? sysRooms.rooms.value : splitRooms(activeRooms.value).screen)

const signalingWsUrl = (config.public.signalingUrl as string).replace(/^https/, 'wss').replace(/^http:/, 'ws:')

function setViewing(viewing: boolean) {
  if (isViewActive.value === viewing) return
  isViewActive.value = viewing
  emit('update:viewing', viewing)
}

function clearEnding() {
  if (endTimer) { clearTimeout(endTimer); endTimer = null }
  isEnding.value = false
}

/** 自分の接続とマイクを手放す (共有している側は止めない) */
function releaseView() {
  clearEnding()
  modalHidden.value = false
  isPeerAudioMuted.value = true
  sentTexts.value = []
  mailStates.clear()
  textDraft.value = ''
  textError.value = null
  pointer.hide()
  webRtc.disconnect()
  adminMicStream?.getTracks().forEach(t => t.stop())
  adminMicStream = null
  hasMic.value = false
  isMuted.value = true
  setViewing(false)
}

async function loadActiveRooms() {
  isLoading.value = true
  loadError.value = null
  if (!await (isSysAdmin.value ? sysRooms.reload() : reloadActiveRooms())) {
    loadError.value = '画面共有一覧の取得に失敗しました'
  }
  isLoading.value = false
}

async function startViewing(roomId: string) {
  if (props.disabled) return
  releaseView()
  loadError.value = null
  endError.value = null

  selectedRoomId.value = roomId
  try {
    // マイク音声を取得
    try {
      adminMicStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false })
      // 既定は OFF。押すまで相手に声を送らない
      for (const track of adminMicStream.getAudioTracks()) track.enabled = false
      hasMic.value = true
    } catch {
      // マイク拒否時は視聴のみで続行
    }

    // システム管理者向けの部屋は、システム管理者の鍵を付けて入る (signaling がテナントの一致を見る)
    await webRtc.connect(signalingWsUrl, roomId, 'room', isSysAdmin.value ? sysRooms.token() ?? '' : undefined)

    // マイク音声をWebRTCで送信
    if (adminMicStream) {
      await webRtc.startStreaming(adminMicStream)
    }

    setViewing(true)
    // 見始めた = この画面共有にはもう応じた。この部屋だけを着信から外す
    markHandled(roomId)
  } catch {
    adminMicStream?.getTracks().forEach(t => t.stop())
    adminMicStream = null
    hasMic.value = false
    loadError.value = '接続に失敗しました'
  }
}

/** 「視聴をやめる」: 自分が抜けるだけ。共有は続き、一覧からもう一度見られる */
function stopViewing() {
  releaseView()
  selectedRoomId.value = null
}

/** 「画面共有を終了」: 共有している側に止めさせる。止まれば部屋が一覧から消え、下の watch が閉じる */
function endShare() {
  endError.value = null
  isEnding.value = true
  webRtc.sendEndShare()
  endTimer = setTimeout(() => {
    endTimer = null
    isEnding.value = false
    endError.value = '終了できませんでした。もう一度お試しください'
  }, END_SHARE_TIMEOUT_MS)
}

function toggleMute() {
  if (!adminMicStream) return
  isMuted.value = !isMuted.value
  for (const track of adminMicStream.getAudioTracks()) {
    track.enabled = !isMuted.value
  }
}

// 視聴中のルームが一覧から消えたら停止
watch(screenRooms, (rooms) => {
  if (isViewActive.value && selectedRoomId.value && !rooms.includes(selectedRoomId.value)) {
    stopViewing()
  }
})

watch(() => webRtc.remoteStream.value, (stream) => {
  if (videoRef.value) videoRef.value.srcObject = stream
})

onMounted(() => {
  loadActiveRooms()
  if (isSysAdmin.value) sysRooms.start()
  else startWatchingRooms()
  document.addEventListener('fullscreenchange', onFullscreenChange)
})

// 見ている最中に画面ごと消える場合に、置いている側へ「もう見ていない」を伝える
// (unmount の後では emit が届かないので before で)
onBeforeUnmount(() => releaseView())

onUnmounted(() => {
  document.removeEventListener('fullscreenchange', onFullscreenChange)
  if (isSysAdmin.value) sysRooms.stop()
  else stopWatchingRooms()
})
</script>

<template>
  <div class="space-y-4">
    <div class="flex items-center justify-between">
      <h2 class="text-lg font-bold text-gray-800">画面共有モニター</h2>
      <button
        class="text-sm px-3 py-1.5 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 transition-colors"
        :disabled="isLoading"
        @click="loadActiveRooms"
      >
        更新
      </button>
    </div>

    <!-- 運行者側の操作手順 -->
    <div class="rounded-lg bg-blue-50 border border-blue-200 px-4 py-3 text-sm text-blue-800">
      <div class="font-semibold mb-1">{{ isSysAdmin ? '画面を見せる側の操作手順' : '運行者側の操作手順' }}</div>
      <ol v-if="isSysAdmin" class="list-decimal list-inside space-y-0.5 text-blue-700" data-testid="screen-steps-sysadmin">
        <li>alc の画面の右下の「画面共有 システム管理者」を押す (画面共有のアプリ <a :href="SHARE_APP_ORIGIN" target="_blank" rel="noopener" class="underline">{{ SHARE_APP_ORIGIN.replace('https://', '') }}</a> の「システム管理者に画面を見せる」でもよい)</li>
        <li>ブラウザの画面選択ダイアログで「画面全体」を選択して共有</li>
        <li>このページの一覧に表示される (届くと音とバッジで知らせる)</li>
      </ol>
      <ol v-else class="list-decimal list-inside space-y-0.5 text-blue-700">
        <li>運行者タブを開く</li>
        <li>画面右下の「画面共有」ボタンを押す</li>
        <li>ブラウザの画面選択ダイアログで「画面全体」を選択して共有</li>
        <li>このページの一覧に接続中の運行者が表示される</li>
      </ol>
    </div>

    <div v-if="loadError" class="rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">
      {{ loadError }}
    </div>

    <!-- 見る画面はモーダルで出すので、ページは一覧だけを全幅で並べる (左右に分けない) -->
    <div class="space-y-4">
      <div v-if="selectedRoomId && isViewActive" class="space-y-3" data-testid="screen-viewing">
        <!-- モーダルを一時的に閉じている間 (視聴・声はつながったまま) -->
        <div
          v-if="modalHidden"
          class="flex items-center justify-between gap-3 rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800"
          data-testid="screen-modal-reopen-bar"
        >
          <span>視聴中です (画面は閉じています)</span>
          <button
            class="px-3 py-1.5 rounded-lg bg-green-600 text-white text-sm font-semibold hover:bg-green-700"
            data-testid="screen-modal-reopen"
            @click="modalHidden = false"
          >
            画面を開く
          </button>
        </div>
        <!-- 視聴中はモーダルで大きく出す。v-show で隠すので映像の要素は残る (閉じても声は聞こえる) -->
        <div
          v-show="!modalHidden"
          class="fixed inset-0 z-50 bg-black/60 p-2"
          data-testid="screen-modal"
        >
        <!-- 画面いっぱい。映像 (と拠点カメラ) の段が残りの高さを全部使い、その下の送信欄などは中身の高さだけ -->
        <div class="w-full h-full overflow-y-auto rounded-xl bg-white p-3 flex flex-col gap-2" data-testid="screen-modal-body">
          <div class="flex items-center justify-between">
            <h3 class="text-base font-bold text-gray-800">共有画面</h3>
            <button
              class="px-3 py-1.5 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 text-sm"
              data-testid="screen-modal-hide"
              @click="modalHidden = true"
            >
              一時的に閉じる ✕
            </button>
          </div>
          <!-- 接続ステータス + マイク -->
          <div class="flex items-center justify-between">
            <div class="flex items-center gap-2 text-sm">
              <span
                class="w-2 h-2 rounded-full"
                :class="webRtc.isMediaConnected.value ? 'bg-green-500 animate-pulse' : 'bg-yellow-400 animate-pulse'"
              />
              <span class="text-gray-600">
                {{ webRtc.isMediaConnected.value ? '画面受信中' : webRtc.isPeerConnected.value ? '相手はいます。映像をつないでいます...' : '接続待機中...' }}
              </span>
            </div>
            <div class="flex items-center gap-2">
            <!-- 相手 (共有している側) の声をこちらで止める -->
            <button
              class="flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg transition-colors"
              :class="isPeerAudioMuted ? 'bg-gray-100 hover:bg-gray-200 text-gray-700' : 'bg-green-100 hover:bg-green-200 text-green-700'"
              data-testid="screen-peer-audio"
              @click="togglePeerAudio"
            >
              {{ isPeerAudioMuted ? '相手の音声: OFF' : '相手の音声: ON' }}
            </button>
            <!-- 自分のマイク -->
            <button
              class="flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg transition-colors"
              :class="isMuted && hasMic
                ? 'bg-gray-100 hover:bg-gray-200 text-gray-700'
                : hasMic ? 'bg-green-100 hover:bg-green-200 text-green-700' : 'bg-gray-100 text-gray-400 cursor-not-allowed'"
              :disabled="!hasMic"
              @click="toggleMute"
            >
              <svg v-if="!isMuted && hasMic" class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                  d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z" />
              </svg>
              <svg v-else class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                  d="M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z M17 14l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2" />
              </svg>
              {{ !hasMic ? 'マイク未接続' : isMuted ? 'マイク: OFF' : 'マイク: ON' }}
            </button>
            </div>
          </div>

          <!-- 画面映像 (システム管理者は、共有している端末に紐づいた拠点カメラを横に並べる) -->
          <!-- 携帯のときは高さを決め、長い列はその中でスクロールさせる (下のメッセージ欄の裏に回り込ませない) -->
          <div class="flex flex-col lg:flex-row gap-3" :class="phone ? 'shrink-0 lg:h-[72vh]' : 'flex-1 min-h-[60vh]'" data-testid="screen-media">
          <div ref="videoContainer" class="relative group bg-black rounded-xl overflow-hidden flex items-center justify-center lg:flex-[3] min-w-0 min-h-0">
            <video
              v-show="webRtc.remoteStream.value"
              ref="videoRef"
              :muted="isPeerAudioMuted"
              autoplay
              playsinline
              class="w-full h-full object-contain cursor-crosshair"
              title="動かすと相手のカーソルが動き、押すと相手の画面でクリックされます"
              data-testid="screen-video"
              @mousemove="onVideoMouseMove"
              @click="onVideoClick"
              @wheel="onVideoWheel"
              @pointerdown="onFinger(0, $event)"
              @pointermove="onFinger(2, $event)"
              @pointerup="onFinger(1, $event)"
              @pointercancel="onFinger(1, $event)"
              @mouseleave="pointer.hide()"
            />
            <div
              v-if="!webRtc.remoteStream.value"
              class="flex items-center justify-center h-48 text-gray-400 text-sm"
            >
              接続待機中...
            </div>
            <button
              v-if="isSysAdmin && !phone && webRtc.remoteStream.value"
              type="button"
              class="absolute top-2 right-12 px-2 py-1 rounded-lg bg-black/60 hover:bg-black/80 text-white text-xs"
              title="いまの映像をこのパソコンに保存します"
              data-testid="screen-shot"
              @click="saveShot"
            >
              スクショ
            </button>
            <button
              class="absolute top-2 right-2 p-1.5 rounded-lg bg-black/40 hover:bg-black/60 text-white opacity-0 group-hover:opacity-100 transition-opacity"
              :title="isFullscreen ? '全画面解除' : '全画面表示'"
              @click="toggleFullscreen"
            >
              <svg v-if="!isFullscreen" class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                  d="M4 8V4m0 0h4M4 4l5 5m11-1V4m0 0h-4m4 0l-5 5M4 16v4m0 0h4m-4 0l5-5m11 5l-5-5m5 5v-4m0 4h-4" />
              </svg>
              <svg v-else class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
                  d="M9 9V4m0 5H4m16 0h-5m5 0V4M9 15v5m0-5H4m16 0h-5m5 0v5" />
              </svg>
            </button>
          </div>
          <!-- 相手が携帯のとき: 携帯の側が出しているボタン (することは携帯の側が決める)。
               並びはユーザーが見本で決めたもの (2026-12-23) -->
          <template v-if="phone">
            <div v-if="phone.buttons.length" class="lg:w-64 min-h-0 overflow-y-auto flex flex-col gap-2 text-sm" data-testid="screen-phone-setup">
              <!-- つながっていれば閉じておく (押すと開く)。社員アプリの携帯には、Wi-Fi・管理ツールの設定は無い -->
              <details v-if="phoneButtons('tool').length" :open="!phone.wifiConnected" data-testid="screen-phone-wifi">
                <summary class="cursor-pointer font-medium">Wi-Fi<span v-if="phone.wifiConnected" class="font-normal text-teal-700">: 接続済み</span></summary>
                <form class="mt-1 flex flex-col gap-1" autocomplete="off" @submit.prevent="sendPhoneInput('wifi')">
                  <input v-model="phoneSsid" :maxlength="PHONE_INPUT_MAX" class="border rounded px-2 py-1" placeholder="Wi-Fi の名前" autocomplete="off" data-testid="screen-phone-ssid">
                  <input v-model="phoneSecret" :maxlength="PHONE_INPUT_MAX" type="password" class="border rounded px-2 py-1" :placeholder="phone.ssid ? 'パスワード (空なら保存済みを使う)' : 'パスワード'" autocomplete="new-password" data-testid="screen-phone-secret">
                  <button type="submit" class="px-2 py-2 rounded-lg bg-teal-700 text-white disabled:opacity-40" :disabled="!phoneSsid.trim()">キオスクに QR を出す</button>
                  <button type="button" class="px-2 py-2 rounded-lg border disabled:opacity-40" :disabled="!phoneSecret" data-testid="screen-phone-type" @click="sendPhoneInput('type')">携帯の入力欄に打ち込む</button>
                </form>
              </details>
              <!-- 社員アプリの携帯 (操作できるとき)。選んでいる入力欄に文字を入れる -->
              <form v-if="!phoneButtons('tool').length && phoneButtons('nav').length" class="flex flex-col gap-1" autocomplete="off" @submit.prevent="sendPhoneInput('type')">
                <input v-model="phoneSecret" :maxlength="PHONE_INPUT_MAX" class="border rounded px-2 py-1" placeholder="携帯に入れる文字" autocomplete="off" data-testid="screen-phone-text">
                <button type="submit" class="px-2 py-2 rounded-lg border disabled:opacity-40" :disabled="!phoneSecret" data-testid="screen-phone-text-send">携帯の入力欄に打ち込む</button>
              </form>
              <p v-if="phoneButtons('camera').length" class="font-medium border-t pt-2">カメラ</p>
              <button
                v-for="b in phoneButtons('camera')"
                :key="b.id"
                type="button"
                class="px-2 py-2 rounded-lg bg-teal-50 border border-teal-200 text-teal-900"
                :data-testid="`screen-phone-${b.id}`"
                @click="webRtc.sendPointer({ t: 'button', id: b.id })"
              >
                {{ b.label }}
              </button>
              <p v-if="phoneButtons('tool').length" class="font-medium border-t pt-2">管理ツール</p>
              <button
                v-for="b in phoneButtons('tool')"
                :key="b.id"
                type="button"
                class="px-2 py-2 rounded-lg bg-teal-50 border border-teal-200 text-teal-900"
                :data-testid="`screen-phone-${b.id}`"
                @click="webRtc.sendPointer({ t: 'button', id: b.id })"
              >
                {{ b.label }}
              </button>
              <p class="font-medium border-t pt-2">終わる</p>
              <button
                v-for="b in phoneButtons('end')"
                :key="b.id"
                type="button"
                class="px-2 py-2 rounded-lg bg-teal-50 border border-teal-200 text-teal-900"
                :data-testid="`screen-phone-${b.id}`"
                @click="webRtc.sendPointer({ t: 'button', id: b.id })"
              >
                {{ b.label }}
              </button>
            </div>
            <div class="min-h-0 overflow-y-auto flex flex-col gap-2 text-sm" :class="phone.buttons.length ? 'lg:w-56' : 'lg:w-96'" data-testid="screen-phone">
              <p class="font-bold">スマホ {{ phone.model }}</p>
              <p v-if="phone.phoneNumber" data-testid="screen-phone-number">電話番号: {{ phone.phoneNumber }}</p>
              <p v-if="phone.location" data-testid="screen-phone-location">位置情報: <span :class="{ 'text-red-700 font-medium': phone.location !== 'always' }">{{ PHONE_LOCATION_TEXT[phone.location] }}</span></p>
              <p v-if="phone.hint" class="p-2 rounded bg-yellow-50 text-yellow-900" data-testid="screen-phone-hint">{{ phone.hint }}</p>
              <template v-if="phone.buttons.length">
              <button
                v-for="b in phoneButtons('nav')"
                :key="b.id"
                type="button"
                class="px-2 py-2 rounded-lg bg-teal-50 border border-teal-200 text-teal-900"
                :data-testid="`screen-phone-${b.id}`"
                @click="webRtc.sendPointer({ t: 'button', id: b.id })"
              >
                {{ b.label }}
              </button>
              <button type="button" class="px-2 py-2 rounded-lg border" title="いまの映像をこのパソコンに保存します" data-testid="screen-phone-shot" @click="saveShot">スクショ</button>
              <form v-if="phoneButtons('tool').length" class="flex flex-col gap-1" @submit.prevent="sendPhoneInput('memo')">
                <textarea v-model="phoneMemo" :maxlength="PHONE_INPUT_MAX" rows="2" class="border rounded px-2 py-1" placeholder="対処のメモ" data-testid="screen-phone-memo" />
                <button type="submit" class="px-2 py-1 rounded border disabled:opacity-40" :disabled="!phoneMemo.trim()">メモを残す</button>
              </form>
              </template>
              <!-- まだつながっていない: キオスクに出ているのと同じ手順。現場の人に案内できるように -->
              <div v-else data-testid="screen-phone-guide">
                <p class="text-gray-600">キオスクにも同じ手順が出ています</p>
                <ol class="mt-2 space-y-3">
                  <li v-for="(g, n) in PHONE_GUIDE" :key="g.title" class="flex gap-2">
                    <span class="shrink-0 w-6 h-6 rounded-full bg-teal-700 text-white font-bold flex items-center justify-center">{{ n + 1 }}</span>
                    <div>
                      <p class="font-bold">{{ g.title }}</p>
                      <p v-for="line in g.lines" :key="line" class="text-gray-700">{{ line }}</p>
                    </div>
                  </li>
                </ol>
              </div>
            </div>
          </template>
          <TenkoSiteCameras
            v-if="sharerDeviceId && !phone"
            :device-id="sharerDeviceId"
            stacked
            class="lg:flex-[2] min-w-0 min-h-0 overflow-y-auto"
            data-testid="screen-site-cameras"
          />
          </div>

          <div class="shrink-0 rounded-lg bg-blue-50 border border-blue-200 px-4 py-2 text-xs font-mono text-blue-600 truncate">
            {{ selectedRoomId }}
          </div>

          <!-- 共有している側へ文字を送る (相手の画面の共有パネルに出る) -->
          <div class="rounded-lg border border-gray-200 bg-white p-3 space-y-2" data-testid="screen-text">
            <div class="text-xs font-semibold text-gray-600">相手の画面にメッセージ・画像を送る</div>
            <div v-if="sentTexts.length > 0" class="max-h-48 overflow-y-auto space-y-1" data-testid="screen-sent-texts">
              <div v-for="(m, i) in sentTexts" :key="i" class="text-sm text-gray-800 whitespace-pre-wrap break-words">
                <span class="text-xs text-gray-400 mr-1">{{ formatShareTextTime(m.at) }}</span>
                <img v-if="m.src" :src="m.src" alt="送った画像" class="inline-block max-h-24 rounded border border-gray-200 align-top" data-testid="screen-sent-image">
                <template v-else>{{ m.text }}</template>
              </div>
            </div>
            <form class="flex items-end gap-2" @submit.prevent="sendText">
              <textarea
                v-model="textDraft"
                rows="3"
                placeholder="例: 右上の「デバイス設定」を押してください (Ctrl+Enter で送信。画像は貼り付けでも送れます)"
                class="flex-1 px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                data-testid="screen-text-input"
                @paste="onPaste"
                @keydown.ctrl.enter.prevent="sendText"
              />
              <label
                class="px-3 py-2 rounded-lg border border-gray-300 text-sm text-gray-700 hover:bg-gray-50"
                :class="!webRtc.isChatOpen.value || isSendingImage ? 'opacity-50 pointer-events-none' : 'cursor-pointer'"
                data-testid="screen-image-pick"
              >
                {{ isSendingImage ? '送信中...' : '画像' }}
                <input type="file" accept="image/*" class="hidden" data-testid="screen-image-input" @change="onPickImage">
              </label>
              <button
                type="submit"
                class="px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 disabled:opacity-50"
                :disabled="!textDraft.trim() || isTextTooLong || !webRtc.isChatOpen.value"
                data-testid="screen-text-send"
              >
                送る
              </button>
            </form>
            <div v-if="isTextTooLong" class="text-xs text-red-600" data-testid="screen-text-too-long">1 度に送れるのは 4,000 字までです (いま {{ textDraft.length.toLocaleString() }} 字)</div>
            <div v-if="textError" class="text-xs text-red-600" data-testid="screen-text-error">{{ textError }}</div>
          </div>

          <!-- 共有している側から届いたファイル (保存するか、報告メールで送る。中身はここに出さない) -->
          <div
            v-if="isSysAdmin && (webRtc.receivedFiles.value.length > 0 || webRtc.isFileStoreFull.value)"
            class="shrink-0 rounded-lg border border-gray-200 bg-white p-3 space-y-2"
            data-testid="screen-files"
          >
            <div class="text-xs font-semibold text-gray-600">相手から届いたファイル (視聴をやめると消えます)</div>
            <div v-for="(row, i) in fileRows" :key="i" class="flex flex-wrap items-center gap-2 text-sm text-gray-800" data-testid="screen-file">
              <span class="text-xs text-gray-400">{{ formatShareTextTime(row.file.at) }}</span>
              <span class="min-w-0 break-all">{{ row.file.name }}</span>
              <span class="shrink-0 text-xs text-gray-500">{{ formatFileSize(row.file.bytes.byteLength) }}</span>
              <button
                type="button"
                class="shrink-0 px-3 py-1 rounded-lg border border-gray-300 text-gray-700 hover:bg-gray-50"
                data-testid="screen-file-save"
                @click="saveBytes(row.file.bytes, row.file.name, 'bin')"
              >
                保存
              </button>
              <button
                type="button"
                class="shrink-0 px-3 py-1 rounded-lg border border-gray-300 text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                :disabled="!row.kind || row.mail === 'sending'"
                data-testid="screen-file-mail"
                @click="mailFile(row)"
              >
                {{ row.mail === 'sending' ? '送っています...' : '報告メールで送る' }}
              </button>
              <span v-if="!row.kind" class="text-xs text-gray-500" data-testid="screen-file-mail-note">この種類は報告メールに付けられません (保存はできます)</span>
              <span v-else-if="row.mail === 'done'" class="text-xs text-green-700" data-testid="screen-file-mail-note">送りました</span>
              <span v-else-if="row.mail && row.mail !== 'sending'" class="text-xs text-red-600" data-testid="screen-file-mail-note">{{ row.mail }}</span>
            </div>
            <div v-if="webRtc.isFileStoreFull.value" class="text-xs text-red-600" data-testid="screen-files-full">
              これ以上は受け取れません。必要なファイルを保存してから、視聴をやめてもう一度見始めてください
            </div>
          </div>

          <div v-if="endError" class="rounded-lg bg-red-50 border border-red-200 px-4 py-2 text-sm text-red-700" data-testid="screen-end-error">
            {{ endError }}
          </div>

          <!-- 「視聴をやめる」= 自分が抜けるだけ (共有は続く) / 「画面共有を終了」= 相手の共有を止める -->
          <div class="flex gap-2">
            <button
              class="flex-1 py-2 text-sm rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 font-medium transition-colors"
              data-testid="screen-stop-viewing"
              @click="stopViewing"
            >
              視聴をやめる
            </button>
            <button
              class="flex-1 py-2 text-sm rounded-lg bg-red-100 hover:bg-red-200 text-red-700 font-medium transition-colors disabled:opacity-50"
              data-testid="screen-end-share"
              :disabled="isEnding"
              @click="endShare"
            >
              {{ isEnding ? '終了しています...' : '画面共有を終了' }}
            </button>
          </div>
        </div>
        </div>
      </div>

      <!-- 共有中一覧 (押すとモーダルで見る) -->
      <div class="space-y-3">
        <h3 class="text-sm font-semibold text-gray-600">
          画面共有中
          <span class="ml-1 text-gray-400">({{ screenRooms.length }}件)</span>
        </h3>

        <div v-if="isLoading && screenRooms.length === 0" class="text-center py-8 text-gray-400 text-sm">
          読み込み中...
        </div>

        <div v-else-if="screenRooms.length === 0" class="text-center py-8 text-gray-400 text-sm">
          {{ isSysAdmin ? 'システム管理者への画面共有はありません' : '画面共有中の運行者はいません' }}
        </div>

        <div
          v-for="roomId in screenRooms"
          :key="roomId"
          class="rounded-xl border p-4 transition-colors"
          :class="[
            selectedRoomId === roomId && isViewActive
              ? 'border-blue-400 bg-blue-50'
              : 'border-gray-200 bg-white hover:border-gray-300 hover:bg-gray-50',
            disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer',
          ]"
          data-testid="screen-room"
          @click="startViewing(roomId)"
        >
          <div class="flex items-center justify-between">
            <div class="flex items-center gap-2">
              <span class="w-2 h-2 rounded-full bg-green-400 animate-pulse" />
              <span class="text-sm font-medium text-gray-800">画面共有中</span>
            </div>
            <span class="text-xs px-2 py-0.5 rounded-full bg-green-100 text-green-700 font-medium">
              共有中
            </span>
          </div>
          <div class="mt-1 text-xs text-gray-400 font-mono truncate">{{ roomId }}</div>
          <div v-if="disabled" class="mt-2 text-xs text-gray-500 font-medium">
            いまは視聴できません
          </div>
          <div v-else class="mt-2 text-xs text-blue-600 font-medium">
            クリックして視聴 →
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
