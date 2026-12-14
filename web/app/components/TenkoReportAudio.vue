<script setup lang="ts">
// 業務後点呼の運行報告で録音した音声 (「運行の状況」・「交替する運転者への通告」) を押したら取得して再生する
// (Refs yhonda-ohishi-alc/alc-app#676)。録音は audio/webm のまま再生する。
import { fetchReportAudio, type ReportAudioKind, type RequestTokenScope } from '~/utils/api'

const props = withDefaults(defineProps<{
  sessionId: string
  kind: ReportAudioKind
  /** 音声があるか (点呼の `report_*_audio_url` が入っているか)。無ければ何も出さない */
  hasAudio: boolean
  /** 取得に使う鍵の scope (運行管理者席の閲覧は 'tenko-monitor') */
  scope?: RequestTokenScope
}>(), { scope: 'tenko-monitor' })

const audioUrl = ref<string | null>(null)
const loading = ref(false)
const failed = ref(false)

let unmounted = false

async function load() {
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
}

onUnmounted(() => {
  unmounted = true
  if (audioUrl.value) URL.revokeObjectURL(audioUrl.value)
})
</script>

<template>
  <span v-if="hasAudio" class="inline-block align-middle" data-testid="report-audio">
    <audio v-if="audioUrl" :src="audioUrl" controls autoplay preload="metadata" class="h-8 align-middle" />
    <button
      v-else
      type="button"
      class="px-2 py-0.5 rounded border border-blue-300 text-blue-700 text-xs hover:bg-blue-50 disabled:opacity-50"
      :disabled="loading"
      data-testid="report-audio-play"
      @click="load"
    >
      {{ loading ? '読み込み中…' : '▶ 音声を再生' }}
    </button>
    <span v-if="failed" class="block text-xs text-red-600" data-testid="report-audio-error">音声を読み込めませんでした</span>
  </span>
</template>
