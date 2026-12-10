<script setup lang="ts">
/**
 * マイク・スピーカー・カメラのテスト (運転者の画面と、運行管理者・点呼受付の席の画面のハンバーガーから開く)。
 *
 * 通話 (遠隔点呼・IT点呼) と同じく**既定の機器**を開く (`audio: true` / 前面カメラ)。ここで声を拾い・音が鳴り・
 * 映れば、通話でも同じ機器が使われる。違う機器が使われているときは端末の設定で既定の機器を変える。
 * 2026-12-10 の遠隔点呼で「こちらの声が相手に届かない」ことがあり、現地で機器を確かめる画面が要った。
 */
const props = defineProps<{ closeLabel: string }>()
const emit = defineEmits<{ close: [] }>()

/** 声を拾ったとみなすメーターの値 (0〜100) */
const HEARD_LEVEL = 15
/** 録音して聞き直す長さ */
const RECORD_MS = 3000
/** 試験音の長さ */
const TONE_MS = 1000

const micError = ref<string | null>(null)
const micLabel = ref<string | null>(null)
/** マイクの音の大きさ (0〜100) */
const level = ref(0)
/** 開いてから 1 度でも声を拾ったか */
const heard = ref(false)
const recState = ref<'idle' | 'recording'>('idle')
const recordedUrl = ref<string | null>(null)
const recordError = ref<string | null>(null)
const playing = ref(false)
const toneError = ref<string | null>(null)
const camError = ref<string | null>(null)
const camLabel = ref<string | null>(null)
const devices = ref<{ kind: string, label: string }[]>([])

const videoRef = ref<HTMLVideoElement | null>(null)
const audioRef = ref<HTMLAudioElement | null>(null)

let micStream: MediaStream | null = null
let camStream: MediaStream | null = null
let audioCtx: AudioContext | null = null
let rafId: number | null = null
let disposed = false

function mediaErrorMessage(e: unknown, what: 'マイク' | 'カメラ'): string {
  const name = (e as { name?: string } | null)?.name
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return `${what}の使用が許可されていません。アドレス欄の左のマークから${what}を「許可」にして、この画面を開き直してください`
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return `${what}が見つかりません。つながっているか確かめてください`
  if (name === 'NotReadableError' || name === 'AbortError') {
    return `${what}をほかのアプリが使っています。ほかのアプリを閉じてから、この画面を開き直してください`
  }
  return `${what}を開けませんでした`
}

function context(): AudioContext {
  audioCtx ??= new AudioContext()
  return audioCtx
}

async function startMic() {
  try {
    micStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false })
  }
  catch (e) {
    micError.value = mediaErrorMessage(e, 'マイク')
    return
  }
  if (disposed) {
    micStream.getTracks().forEach(t => t.stop())
    return
  }
  micLabel.value = micStream.getAudioTracks()[0]?.label || '名前のわからないマイク'
  const ctx = context()
  const analyser = ctx.createAnalyser()
  analyser.fftSize = 1024
  ctx.createMediaStreamSource(micStream).connect(analyser)
  const buf = new Uint8Array(analyser.fftSize)
  const tick = () => {
    analyser.getByteTimeDomainData(buf)
    let peak = 0
    for (const v of buf) peak = Math.max(peak, Math.abs(v - 128))
    // 普通の声で半分ほどまで振れるよう、振幅の半分で 100 にする
    level.value = Math.min(100, Math.round(peak / 64 * 100))
    if (level.value >= HEARD_LEVEL) heard.value = true
    rafId = requestAnimationFrame(tick)
  }
  tick()
}

async function startCamera() {
  try {
    camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false })
  }
  catch (e) {
    camError.value = mediaErrorMessage(e, 'カメラ')
    return
  }
  if (disposed) {
    camStream.getTracks().forEach(t => t.stop())
    return
  }
  camLabel.value = camStream.getVideoTracks()[0]?.label || '名前のわからないカメラ'
  if (videoRef.value) videoRef.value.srcObject = camStream
}

const KIND_LABEL: Record<string, string> = { audioinput: 'マイク', audiooutput: 'スピーカー', videoinput: 'カメラ' }

async function listDevices() {
  try {
    const all = await navigator.mediaDevices.enumerateDevices()
    devices.value = all
      .filter(d => d.kind in KIND_LABEL)
      .map(d => ({ kind: KIND_LABEL[d.kind]!, label: d.label || '(名前なし)' }))
  }
  catch {
    devices.value = []
  }
}

/** 3 秒録音して、すぐに再生する (自分の声がスピーカーから聞こえれば、マイクとスピーカーの両方が使える) */
// ボタンはマイクが開くまで・録音の間は押せないので、ここではマイクが開いていて録音していない
function record() {
  recordError.value = null
  let recorder: MediaRecorder
  try {
    recorder = new MediaRecorder(micStream!)
  }
  catch {
    recordError.value = 'この端末では録音できません'
    return
  }
  const chunks: Blob[] = []
  recorder.ondataavailable = (ev) => { if (ev.data.size > 0) chunks.push(ev.data) }
  recorder.onstop = () => {
    recState.value = 'idle'
    if (disposed) return
    if (recordedUrl.value) URL.revokeObjectURL(recordedUrl.value)
    recordedUrl.value = URL.createObjectURL(new Blob(chunks, { type: recorder.mimeType }))
    void playRecording()
  }
  recState.value = 'recording'
  recorder.start()
  setTimeout(() => recorder.stop(), RECORD_MS)
}

async function playRecording() {
  await nextTick()
  // 録音が済んでから呼ぶ (音声の要素はマイクが開いている間ずっと在る)
  const el = audioRef.value!
  el.src = recordedUrl.value!
  playing.value = true
  el.onended = () => { playing.value = false }
  try {
    await el.play()
  }
  catch {
    playing.value = false
    recordError.value = '再生できませんでした'
  }
}

/** スピーカーから 1 秒の試験音を鳴らす */
async function playTone() {
  toneError.value = null
  try {
    const ctx = context()
    await ctx.resume()
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.frequency.value = 660
    gain.gain.value = 0.3
    osc.connect(gain).connect(ctx.destination)
    osc.start()
    osc.stop(ctx.currentTime + TONE_MS / 1000)
  }
  catch {
    toneError.value = '試験音を鳴らせませんでした'
  }
}

onMounted(async () => {
  await Promise.all([startMic(), startCamera()])
  // 機器の名前は使用を許可したあとでないと取れないので、開いてから一覧を引く
  if (!disposed) await listDevices()
})

onUnmounted(() => {
  disposed = true
  if (rafId !== null) cancelAnimationFrame(rafId)
  micStream?.getTracks().forEach(t => t.stop())
  camStream?.getTracks().forEach(t => t.stop())
  void audioCtx?.close()
  if (recordedUrl.value) URL.revokeObjectURL(recordedUrl.value)
})
</script>

<template>
  <div class="w-full max-w-lg mx-auto space-y-4" data-testid="media-test">
    <h2 class="text-lg font-bold text-gray-800">マイク・カメラのテスト</h2>
    <p class="text-sm text-gray-600">
      点呼の通話と同じマイク・スピーカー・カメラを使います。違う機器が使われているときは、端末の設定で既定の機器を変えてください。
    </p>

    <!-- マイク -->
    <section class="rounded-xl bg-white border border-gray-200 p-4 space-y-3">
      <h3 class="font-bold text-gray-800">マイク</h3>
      <p v-if="micError" class="text-sm text-red-700" data-testid="media-test-mic-error">{{ micError }}</p>
      <template v-else>
        <p class="text-sm text-gray-600" data-testid="media-test-mic-label">{{ micLabel ?? '開いています…' }}</p>
        <div class="h-4 rounded-full bg-gray-200 overflow-hidden">
          <div
            class="h-full transition-[width] duration-75"
            :class="level >= HEARD_LEVEL ? 'bg-green-500' : 'bg-gray-400'"
            :style="{ width: `${level}%` }"
            data-testid="media-test-level"
          />
        </div>
        <p class="text-sm" :class="heard ? 'text-green-700 font-bold' : 'text-gray-500'" data-testid="media-test-heard">
          {{ heard ? '声を拾っています' : '声を出すと、上のバーが動きます' }}
        </p>
        <div class="flex items-center gap-3">
          <button
            class="px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-bold disabled:opacity-50"
            :disabled="!micLabel || recState === 'recording'"
            data-testid="media-test-record"
            @click="record"
          >
            {{ recState === 'recording' ? '録音中 (3 秒)…' : '3 秒録音して聞く' }}
          </button>
          <button
            v-if="recordedUrl && recState === 'idle'"
            class="px-4 py-2 rounded-lg border border-gray-300 text-sm"
            :disabled="playing"
            data-testid="media-test-replay"
            @click="playRecording"
          >
            もう一度聞く
          </button>
        </div>
        <p v-if="recordError" class="text-sm text-red-700" data-testid="media-test-record-error">{{ recordError }}</p>
        <audio ref="audioRef" class="hidden" />
      </template>
    </section>

    <!-- スピーカー -->
    <section class="rounded-xl bg-white border border-gray-200 p-4 space-y-3">
      <h3 class="font-bold text-gray-800">スピーカー</h3>
      <button
        class="px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-bold"
        data-testid="media-test-tone"
        @click="playTone"
      >
        試験音を鳴らす
      </button>
      <p class="text-sm text-gray-500">「ピー」と 1 秒鳴れば使えます。聞こえないときは音量とミュートを確かめてください。</p>
      <p v-if="toneError" class="text-sm text-red-700" data-testid="media-test-tone-error">{{ toneError }}</p>
    </section>

    <!-- カメラ -->
    <section class="rounded-xl bg-white border border-gray-200 p-4 space-y-3">
      <h3 class="font-bold text-gray-800">カメラ</h3>
      <p v-if="camError" class="text-sm text-red-700" data-testid="media-test-cam-error">{{ camError }}</p>
      <template v-else>
        <p class="text-sm text-gray-600" data-testid="media-test-cam-label">{{ camLabel ?? '開いています…' }}</p>
        <video ref="videoRef" autoplay playsinline muted class="w-full rounded-lg bg-gray-900 aspect-video object-contain" />
      </template>
    </section>

    <!-- 見つかった機器 -->
    <section v-if="devices.length" class="rounded-xl bg-white border border-gray-200 p-4 space-y-2" data-testid="media-test-devices">
      <h3 class="font-bold text-gray-800">この端末の機器</h3>
      <ul class="text-sm text-gray-600 space-y-1">
        <li v-for="(d, i) in devices" :key="i">{{ d.kind }}: {{ d.label }}</li>
      </ul>
    </section>

    <button class="w-full text-sm text-gray-500 hover:text-gray-700 underline" data-testid="media-test-close" @click="emit('close')">
      {{ props.closeLabel }}
    </button>
  </div>
</template>
