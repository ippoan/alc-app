<script setup lang="ts">
/**
 * 測定の「吹きかけのときの録画」。点呼の詳細の「本人確認のときの録画」(TenkoIdentityClips) と同じ小さな表示にする:
 * 見出し・測定日時と「録画を再生」・その下に 96×96 の顔写真。動画は開いたときには取らず、押したときに取る (Refs #676)
 */
import type { ApiMeasurement } from '~/types'
import { fetchFacePhoto, fetchMeasurementVideo, type RequestTokenScope } from '~/utils/api'
import { onWebmLoadedMetadata, onWebmTimeUpdate } from '~/utils/webm-duration'

const props = withDefaults(defineProps<{
  measurement: ApiMeasurement
  /** 取得に使う鍵の scope (運行管理者席の閲覧は 'tenko-monitor') */
  scope?: RequestTokenScope
}>(), { scope: 'default' })

/** 再生中か (押してから「閉じる」まで) と、取った動画の object URL */
const playing = ref(false)
const playingSrc = ref('')
const playError = ref('')
let playSeq = 0

const facePhotoUrl = ref('')
let unmounted = false

function formatDate(iso: string) {
  return new Date(iso).toLocaleString('ja-JP', {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit',
  })
}

onMounted(async () => {
  if (!props.measurement.video_url || !props.measurement.face_photo_url) return
  const url = await fetchFacePhoto(props.measurement.id, props.scope)
  if (!url) return
  if (unmounted) {
    URL.revokeObjectURL(url)
    return
  }
  facePhotoUrl.value = url
})

async function play() {
  closePlayer()
  playing.value = true
  const seq = playSeq
  const url = await fetchMeasurementVideo(props.measurement.id, props.scope)
  // 取り終える前に閉じた・もう一度押した: 使わない URL は捨てる
  if (seq !== playSeq) {
    if (url) URL.revokeObjectURL(url)
    return
  }
  if (url) playingSrc.value = url
  else playError.value = '録画を取得できませんでした'
}

function closePlayer() {
  playSeq += 1
  if (playingSrc.value) URL.revokeObjectURL(playingSrc.value)
  playingSrc.value = ''
  playError.value = ''
  playing.value = false
}

onUnmounted(() => {
  unmounted = true
  closePlayer()
  if (facePhotoUrl.value) URL.revokeObjectURL(facePhotoUrl.value)
})
</script>

<template>
  <div v-if="measurement.video_url" class="bg-gray-50 rounded-lg p-3" data-testid="measurement-video">
    <h4 class="font-medium text-gray-700 mb-1">吹きかけのときの録画</h4>
    <div class="text-xs text-gray-700">
      <span>{{ formatDate(measurement.measured_at) }}</span>
      <button class="ml-2 text-blue-600 underline" data-testid="measurement-video-play" @click="play">
        録画を再生
      </button>
      <img
        v-if="facePhotoUrl"
        :src="facePhotoUrl"
        alt="吹きかけのときの顔写真"
        data-testid="measurement-video-face"
        class="mt-1 w-24 h-24 rounded-lg object-cover"
      >
    </div>
    <div v-if="playing" class="mt-2" data-testid="measurement-video-player">
      <video
        v-if="playingSrc"
        :src="playingSrc"
        controls
        autoplay
        playsinline
        class="w-full rounded-lg"
        @loadedmetadata="onWebmLoadedMetadata"
        @timeupdate="onWebmTimeUpdate"
      />
      <p v-else-if="playError" class="text-xs text-red-600" data-testid="measurement-video-error">{{ playError }}</p>
      <p v-else class="text-xs text-gray-500">録画を取得しています...</p>
      <button class="mt-1 text-xs text-gray-500 underline" data-testid="measurement-video-close" @click="closePlayer">閉じる</button>
    </div>
  </div>
</template>
