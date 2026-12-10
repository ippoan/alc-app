<script setup lang="ts">
import { fetchCallRecording, listCallRecordings, type CallRecording, type CallRecordingSide, type RequestTokenScope } from '~/utils/api'
import { onWebmLoadedMetadata, onWebmTimeUpdate } from '~/utils/webm-duration'

/**
 * 点呼 1 件の通話の録画 (遠隔点呼・IT点呼。Refs ippoan/alc-app#870)。運転者の端末で録ったもの
 * (運行管理者の顔と声が届いたか) と、運行管理者側で録ったもの (運転者の顔と声が届いたか) に分け、
 * 60 秒ごとの区切りを順に並べる。押した 1 本だけを取り切って再生する。録画は 7 日で消える。
 * 一覧が空 (録画が無い・消えた・取れない) なら何も出さない。
 */
const props = withDefaults(defineProps<{
  sessionId: string
  /** 取得に使う鍵の scope (運行管理者席の閲覧は 'tenko-monitor') */
  scope?: RequestTokenScope
}>(), { scope: 'tenko-monitor' })

const recordings = ref<CallRecording[]>([])
const playing = ref<CallRecording | null>(null)
/** 取り切った blob の object URL。取得中は空 */
const playingSrc = ref('')
const playError = ref('')
/** 押した回数。取り終える前に閉じた・別の区切りを押したかを見分ける */
let playSeq = 0

const SIDES: { side: CallRecordingSide, label: string }[] = [
  { side: 'driver', label: '運転者の端末で録った' },
  { side: 'manager', label: '運行管理者側で録った' },
]

const groups = computed(() => SIDES
  .map(({ side, label }) => ({
    side,
    label,
    items: recordings.value.filter(r => r.side === side).sort((a, b) => a.seq - b.seq),
  }))
  .filter(g => g.items.length > 0))

async function load() {
  closePlayer()
  try {
    recordings.value = await listCallRecordings(props.sessionId, props.scope)
  }
  catch {
    recordings.value = []
  }
}

async function play(rec: CallRecording) {
  closePlayer()
  const seq = playSeq
  playing.value = rec
  const url = await fetchCallRecording(props.sessionId, rec.name, props.scope)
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
  playing.value = null
}

/** 区切りの順番 (seq 0 が 1 本目。1 本はおよそ 1 分) */
function segmentLabel(rec: CallRecording): string {
  return `${rec.seq + 1} 本目`
}

watch(() => props.sessionId, load, { immediate: true })
onUnmounted(closePlayer)
</script>

<template>
  <div v-if="groups.length > 0" class="bg-gray-50 rounded-lg p-3" data-testid="call-recordings">
    <h4 class="font-medium text-gray-700 mb-1">通話の録画 (7 日で消えます)</h4>
    <div v-for="g in groups" :key="g.side" class="mt-1" :data-testid="`call-recordings-${g.side}`">
      <div class="text-sm text-gray-500">{{ g.label }}</div>
      <div class="flex flex-wrap gap-1 mt-1">
        <button
          v-for="rec in g.items"
          :key="rec.name"
          type="button"
          :class="['px-2 py-1 text-xs rounded border', playing?.name === rec.name ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-100']"
          data-testid="call-recording-play"
          @click="play(rec)"
        >
          {{ segmentLabel(rec) }}
        </button>
      </div>
    </div>
    <div v-if="playing" class="mt-2 space-y-1" data-testid="call-recording-player">
      <p v-if="playError" class="text-red-600 text-xs" data-testid="call-recording-error">{{ playError }}</p>
      <p v-else-if="!playingSrc" class="text-sm text-gray-400" data-testid="call-recording-loading">録画を読み込んでいます…</p>
      <video
        v-else
        :src="playingSrc"
        controls
        autoplay
        playsinline
        class="w-full max-h-80 rounded bg-black"
        data-testid="call-recording-video"
        @loadedmetadata="onWebmLoadedMetadata"
        @timeupdate="onWebmTimeUpdate"
      />
      <button type="button" class="text-xs text-gray-500 underline" data-testid="call-recording-close" @click="closePlayer">閉じる</button>
    </div>
  </div>
</template>
