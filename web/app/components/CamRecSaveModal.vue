<script setup lang="ts">
/**
 * 録画を MP4 で保存する範囲を選ぶ窓 (カメラのタイルの録画のパネルから開く)。
 * その日の 0:00〜24:00 のシークバーを「開始」「終了」の 2 本 (録画のある時間に色)。再生しながら
 * 「再生位置を開始に / 終了に」で印を付けられ、±10 秒・±1 分で詰める。1 回 2 時間まで (host と同じ上限)。
 * 「保存」で取り出しを頼んで閉じる (途中経過はパネルに出る)。窓は画面の下に寄せ、背景は薄くして上の映像を見ながら選べるようにする。
 */
import type { useCamRec } from '~/composables/useCamRec'

const props = defineProps<{
  rec: ReturnType<typeof useCamRec>
  /** 開いたときの開始 (日の秒。再生中の位置か入れた時刻) */
  start: number
}>()
const emit = defineEmits<{ close: [] }>()
const r = props.rec

const DAY_SECS = 86_400
/** 1 回に取り出せる長さの上限 (秒。host と同じ) */
const MAX_SECS = 2 * 3600

const pad = (n: number) => String(n).padStart(2, '0')
const hms = (sec: number) => `${pad(Math.floor(sec / 3600))}:${pad(Math.floor(sec / 60) % 60)}:${pad(sec % 60)}`
const clamp = (sec: number) => Math.min(Math.max(Math.round(sec), 0), DAY_SECS - 1)

const from = ref(clamp(props.start))
const to = ref(clamp(props.start + 5 * 60))

/** 再生の位置 (選んだ日の秒)。再生していない・別の日なら null */
const posSec = computed(() => {
  const p = r.pos.value
  if (!r.playing.value || !p.startsWith(`${r.day.value} `)) return null
  const [h, m, s] = p.slice(11).split(':').map(Number)
  return h! * 3600 + m! * 60 + s!
})

const background = computed(() => {
  const stops = (r.hours.value ?? []).map((has, h) => `${has ? '#93c5fd' : '#e5e7eb'} ${(h / 24) * 100}% ${((h + 1) / 24) * 100}%`)
  return stops.length ? `linear-gradient(to right, ${stops.join(', ')})` : '#e5e7eb'
})

const length = computed(() => to.value - from.value)
const problem = computed(() => {
  if (length.value <= 0) return '終了は開始より後にしてください'
  if (length.value > MAX_SECS) return '1 回に保存できるのは 2 時間までです'
  return ''
})

function lengthText(sec: number) {
  const m = Math.floor(sec / 60)
  return m >= 60 ? `${Math.floor(m / 60)} 時間 ${m % 60} 分 ${sec % 60} 秒` : `${m} 分 ${sec % 60} 秒`
}

function setFrom(sec: number) {
  from.value = clamp(sec)
}
function setTo(sec: number) {
  to.value = clamp(sec)
}

function onRange(which: 'from' | 'to', ev: Event) {
  const v = Number((ev.target as HTMLInputElement).value)
  if (which === 'from') setFrom(v)
  else setTo(v)
}

/** 開始の位置から見る (窓は開いたまま。映像は後ろのタイルに出る) */
function preview(sec: number) {
  r.play(`${r.day.value}T${hms(sec)}`)
}

function save() {
  if (problem.value) return
  r.download(`${r.day.value}T${hms(from.value)}`, `${r.day.value}T${hms(to.value)}`)
  emit('close')
}

const STEPS = [-60, -10, 10, 60] as const
const stepLabel = (d: number) => (Math.abs(d) >= 60 ? `${d > 0 ? '+' : '-'}1分` : `${d > 0 ? '+' : '-'}10秒`)
</script>

<template>
  <div class="fixed inset-0 z-50 flex items-end justify-center bg-black/20 p-2" data-testid="cam-rec-save" @click.self="emit('close')">
    <div class="w-full max-w-lg bg-white rounded-xl shadow-lg p-4 space-y-3 text-xs">
      <div class="flex items-center justify-between">
        <h3 class="text-sm font-semibold text-gray-800">
          MP4 で保存する範囲 ({{ rec.day.value }})
        </h3>
        <button type="button" class="text-gray-400 hover:text-gray-700 text-base" aria-label="閉じる" data-testid="cam-rec-save-close" @click="emit('close')">
          ✕
        </button>
      </div>
      <p class="text-gray-500">
        再生しながら「再生位置を開始に」「再生位置を終了に」で印を付けられます。時刻は録画機の時計です。
      </p>
      <p v-if="posSec !== null" class="text-red-600" data-testid="cam-rec-save-pos">
        再生位置 {{ hms(posSec) }}
      </p>

      <div v-for="which in (['from', 'to'] as const)" :key="which" class="space-y-1">
        <div class="flex items-center justify-between">
          <span class="text-gray-600">{{ which === 'from' ? '開始' : '終了' }}</span>
          <span class="tabular-nums text-gray-800 font-medium" :data-testid="`cam-rec-save-${which}-time`">{{ hms(which === 'from' ? from : to) }}</span>
        </div>
        <input
          type="range"
          min="0"
          :max="DAY_SECS - 1"
          step="1"
          :value="which === 'from' ? from : to"
          class="w-full h-2 rounded appearance-none cursor-pointer"
          :style="{ background }"
          :aria-label="which === 'from' ? '開始' : '終了'"
          :data-testid="`cam-rec-save-${which}`"
          @input="onRange(which, $event)"
        >
        <div class="flex flex-wrap items-center gap-1">
          <button
            v-for="d in STEPS"
            :key="d"
            type="button"
            class="px-2 rounded border border-gray-300"
            :data-testid="`cam-rec-save-${which}-step${d}`"
            @click="which === 'from' ? setFrom(from + d) : setTo(to + d)"
          >
            {{ stepLabel(d) }}
          </button>
          <button
            type="button"
            class="px-2 rounded border border-blue-600 text-blue-700 disabled:opacity-40"
            :disabled="posSec === null"
            :data-testid="`cam-rec-save-${which}-mark`"
            @click="which === 'from' ? setFrom(posSec!) : setTo(posSec!)"
          >
            再生位置を{{ which === 'from' ? '開始' : '終了' }}に
          </button>
          <button
            type="button"
            class="px-2 rounded border border-gray-300"
            :data-testid="`cam-rec-save-${which}-preview`"
            @click="preview(which === 'from' ? from : to)"
          >
            ここを見る
          </button>
        </div>
      </div>

      <div class="flex items-center justify-between gap-2">
        <span :class="problem ? 'text-red-600' : 'text-gray-600'" data-testid="cam-rec-save-length">
          {{ problem || `長さ ${lengthText(length)}` }}
        </span>
        <div class="flex gap-2">
          <button type="button" class="px-3 py-1 rounded border border-gray-300" data-testid="cam-rec-save-cancel" @click="emit('close')">
            やめる
          </button>
          <button
            type="button"
            class="px-3 py-1 rounded bg-blue-600 text-white disabled:opacity-50"
            :disabled="!!problem"
            data-testid="cam-rec-save-ok"
            @click="save"
          >
            保存
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
