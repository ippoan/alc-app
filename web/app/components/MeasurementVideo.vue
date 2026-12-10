<script setup lang="ts">
import type { ApiMeasurement } from '~/types'
import { fetchMeasurementVideo, type RequestTokenScope } from '~/utils/api'
import { onWebmLoadedMetadata, onWebmTimeUpdate } from '~/utils/webm-duration'

const props = withDefaults(defineProps<{
  measurement: ApiMeasurement
  /** 取得に使う鍵の scope (運行管理者席の閲覧は 'tenko-monitor') */
  scope?: RequestTokenScope
}>(), { scope: 'default' })

const videoUrl = ref<string | null>(null)
const isLoadingVideo = ref(false)

let unmounted = false

async function loadVideo() {
  if (!props.measurement.video_url) return
  isLoadingVideo.value = true
  try {
    const url = await fetchMeasurementVideo(props.measurement.id, props.scope)
    if (unmounted) {
      if (url) URL.revokeObjectURL(url)
      return
    }
    videoUrl.value = url
  } finally {
    if (!unmounted) isLoadingVideo.value = false
  }
}

onMounted(() => {
  loadVideo()
})

onUnmounted(() => {
  unmounted = true
  if (videoUrl.value) {
    URL.revokeObjectURL(videoUrl.value)
  }
})
</script>

<template>
  <div v-if="measurement.video_url" class="space-y-2">
    <p class="text-xs text-gray-400 font-medium">録画</p>
    <div v-if="isLoadingVideo" class="text-sm text-gray-400">読み込み中…</div>
    <video
      v-else-if="videoUrl"
      :src="videoUrl"
      controls
      playsinline
      preload="metadata"
      class="w-full aspect-video rounded-lg bg-black"
      @loadedmetadata="onWebmLoadedMetadata"
      @timeupdate="onWebmTimeUpdate"
    />
    <div v-else class="text-sm text-gray-400">録画を読み込めませんでした</div>
  </div>
</template>
