<script setup lang="ts">
// 業務後点呼の運行報告で録音した音声 (「運行の状況」・「交替する運転者への通告」) を押したら取得して再生する
// (Refs yhonda-ohishi-alc/alc-app#676)。録音は audio/webm のまま再生する。
// 「MP3 で保存」はブラウザの中で MP3 にして保存する (変換は `~/utils/audio-mp3` を押したときだけ読む)。
// 変換できなければ 1 行出して元の webm を保存する
import { fetchReportAudio, type ReportAudioKind, type RequestTokenScope } from '~/utils/api'

const props = withDefaults(defineProps<{
  sessionId: string
  kind: ReportAudioKind
  /** 音声があるか (点呼の `report_*_audio_url` が入っているか)。無ければ何も出さない */
  hasAudio: boolean
  /** 取得に使う鍵の scope (運行管理者席の閲覧は 'tenko-monitor') */
  scope?: RequestTokenScope
  /** 保存するファイル名に入れる点呼の日付 (YYYY-MM-DD。先頭 10 字を使う)。無ければ今日 */
  tenkoDate?: string
  /** 一覧の列向け: ボタンを文字なしのアイコンだけにする (title / aria-label で名前を出す) */
  compact?: boolean
}>(), { scope: 'tenko-monitor', tenkoDate: undefined, compact: false })

const KIND_LABEL: Record<ReportAudioKind, string> = {
  vehicle_road: '車両道路',
  driver_alternation: '交替通告',
}

const audioUrl = ref<string | null>(null)
/** プレーヤーを出しているか。閉じても audioUrl は残し、もう一度の再生・MP3 保存で使い回す */
const open = ref(false)
const player = ref<HTMLAudioElement | null>(null)
const loading = ref(false)
const failed = ref(false)
const saving = ref(false)
const convertFailed = ref(false)

let unmounted = false

async function load() {
  if (audioUrl.value) {
    open.value = true
    return
  }
  loading.value = true
  failed.value = false
  const url = await fetchReportAudio(props.sessionId, props.kind, props.scope)
  if (unmounted) {
    if (url) URL.revokeObjectURL(url)
    return
  }
  loading.value = false
  audioUrl.value = url
  failed.value = !url
  open.value = !!url
}

function close() {
  player.value?.pause()
  open.value = false
}

/** 端末の今日 (YYYY-MM-DD) */
function today(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function download(blob: Blob, ext: 'mp3' | 'webm') {
  const href = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = href
  a.download = `運行報告_${KIND_LABEL[props.kind]}_${props.tenkoDate?.slice(0, 10) || today()}.${ext}`
  a.click()
  URL.revokeObjectURL(href)
}

async function saveMp3() {
  saving.value = true
  failed.value = false
  convertFailed.value = false
  try {
    // 再生で取得済みならその URL を使う。無ければ取り、使い終えたら解放する
    const fresh = audioUrl.value ? null : await fetchReportAudio(props.sessionId, props.kind, props.scope)
    const url = audioUrl.value ?? fresh
    if (!url) {
      failed.value = true
      return
    }
    const webm = await (await fetch(url)).blob()
    if (fresh) URL.revokeObjectURL(fresh)
    try {
      const { webmBlobToMp3 } = await import('~/utils/audio-mp3')
      download(await webmBlobToMp3(webm), 'mp3')
    } catch {
      convertFailed.value = true
      download(webm, 'webm')
    }
  } finally {
    saving.value = false
  }
}

onUnmounted(() => {
  unmounted = true
  if (audioUrl.value) URL.revokeObjectURL(audioUrl.value)
})
</script>

<template>
  <span v-if="hasAudio" class="inline-block align-middle" data-testid="report-audio">
    <template v-if="audioUrl && open">
      <audio ref="player" :src="audioUrl" controls autoplay preload="metadata" class="h-8 align-middle" />
      <button
        type="button"
        class="ml-1 px-2 py-0.5 rounded border border-gray-300 text-gray-700 text-xs hover:bg-gray-50 align-middle"
        title="閉じる"
        aria-label="閉じる"
        data-testid="report-audio-close"
        @click="close"
      >
        <span class="inline-block w-4 text-center" aria-hidden="true">×</span>
      </button>
    </template>
    <button
      v-else
      type="button"
      class="px-2 py-0.5 rounded border border-blue-300 text-blue-700 text-xs hover:bg-blue-50 disabled:opacity-50"
      :disabled="loading"
      data-testid="report-audio-play"
      :title="compact ? '音声を再生' : undefined"
      :aria-label="compact ? '音声を再生' : undefined"
      @click="load"
    >
      <span v-if="compact" class="inline-block w-4 text-center" :class="{ 'animate-pulse': loading }" aria-hidden="true" data-testid="report-audio-play-icon">▶</span>
      <template v-else>{{ loading ? '読み込み中…' : '▶ 音声を再生' }}</template>
    </button>
    <button
      type="button"
      class="ml-1 px-2 py-0.5 rounded border border-gray-300 text-gray-700 text-xs hover:bg-gray-50 disabled:opacity-50"
      :disabled="saving"
      data-testid="report-audio-mp3"
      :title="compact ? 'MP3 で保存' : undefined"
      :aria-label="compact ? 'MP3 で保存' : undefined"
      @click="saveMp3"
    >
      <svg
        v-if="compact"
        class="inline-block h-4 w-4 align-middle"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
        data-testid="report-audio-mp3-icon"
      >
        <path d="M12 4v11" />
        <path d="M7 10l5 5 5-5" />
        <path d="M5 20h14" />
      </svg>
      <template v-else>{{ saving ? '変換中…' : 'MP3 で保存' }}</template>
    </button>
    <span v-if="failed" class="block text-xs text-red-600" data-testid="report-audio-error">音声を読み込めませんでした</span>
    <span v-if="convertFailed" class="block text-xs text-red-600" data-testid="report-audio-mp3-error">MP3 に変換できませんでした</span>
  </span>
</template>
