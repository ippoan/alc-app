<script setup lang="ts">
/**
 * カメラのタイルの下の「録画を見る」(IDIS の録画機のチャンネルのカメラだけ。`useCamRec`)。
 * 開くと録画のある日を読み、日を選ぶと 0〜23 時の録画の有無を出す。時を押すとその時の頭から、時刻を入れて「ここから再生」でその時刻から、
 * シークバー (その日の 0:00〜24:00。録画のある時間に色) で離した所から、タイルの映像のまま再生する (自分の分だけ。他の人はライブのまま)。
 * 再生中はつまみが再生の位置に付いていく (動かしている間は止める)。±1 分で前後に飛ぶ。「ライブに戻る」で戻す。
 * 「範囲を選んで MP4 で保存…」: 窓 (`CamRecSaveModal`) で開始・終了をシークバーで選び (再生位置で印も付けられる)、
 * 拠点 PC が録画機から作った MP4 をこの PC に送って保存する。途中経過・結果・中止はここに出す。
 * `recAt` (`YYYY-MM-DDTHH:MM:SS`) があれば、出たときに 1 回だけ開いてその日を読み、時刻の欄を埋める。入れたら `applied` を知らせる。
 * `autoPlay` なら続けて「ここから再生」を 1 回押したのと同じにする (指静脈の履歴のカメラの窓 `VeinCamRecModal` から)。
 * 無ければ再生はしない (カメラ一覧タブの `?cam=&at=`)。
 */
import type { useCamRec } from '~/composables/useCamRec'

const props = defineProps<{ rec: ReturnType<typeof useCamRec>, recAt?: string, autoPlay?: boolean }>()
const emit = defineEmits<{ applied: [] }>()
const r = props.rec

const open = ref(false)
const time = ref('')

const pad = (n: number) => String(n).padStart(2, '0')

function toggle() {
  open.value = !open.value
  if (open.value && !r.days.value) r.loadDays()
}

/** `recAt` の日を開き、時刻の欄を埋める (録画が使えないカメラ・形の違う値では何もしない) */
function applyRecAt(at: string | undefined) {
  const m = at?.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})$/)
  if (!m || r.caps.value?.unavailable) return
  open.value = true
  time.value = m[2]!
  r.loadDays()
  r.loadDay(m[1]!)
  emit('applied')
  if (props.autoPlay) playAt()
}

// 日の一覧が来たら一番新しい日を開く
watch(() => r.days.value, (days) => {
  const first = days?.[0]
  if (first && !r.day.value) r.loadDay(first)
})

function playHour(h: number) {
  time.value = `${pad(h)}:00:00`
  r.play(`${r.day.value}T${time.value}`)
}

function playAt() {
  if (r.day.value && time.value) r.play(`${r.day.value}T${time.value}`)
}
applyRecAt(props.recAt)

const DAY_SECS = 86_400

function hms(sec: number) {
  return `${pad(Math.floor(sec / 3600))}:${pad(Math.floor(sec / 60) % 60)}:${pad(sec % 60)}`
}

/** 再生の位置 (選んだ日の秒)。再生していない・別の日なら null */
const posSec = computed(() => {
  const p = r.pos.value
  if (!r.playing.value || !p.startsWith(`${r.day.value} `)) return null
  const [h, m, s] = p.slice(11).split(':').map(Number)
  return h! * 3600 + m! * 60 + s!
})

/** つまみを動かしている間の値 (離すまで再生の位置で上書きしない) */
const dragging = ref<number | null>(null)
const seekValue = computed(() => dragging.value ?? posSec.value ?? 0)

/** 録画のある時間に色を付けた帯 (1 時間 = 1/24) */
const seekBackground = computed(() => {
  const hours = r.hours.value ?? []
  const stops = hours.map((has, h) => {
    const c = has ? '#93c5fd' : '#e5e7eb'
    return `${c} ${(h / 24) * 100}% ${((h + 1) / 24) * 100}%`
  })
  return stops.length ? `linear-gradient(to right, ${stops.join(', ')})` : '#e5e7eb'
})

function seekTo(sec: number) {
  dragging.value = null
  const t = hms(Math.min(Math.max(Math.round(sec), 0), DAY_SECS - 1))
  time.value = t
  r.play(`${r.day.value}T${t}`)
}

function onSeekInput(ev: Event) {
  dragging.value = Number((ev.target as HTMLInputElement).value)
}

function onSeekChange(ev: Event) {
  seekTo(Number((ev.target as HTMLInputElement).value))
}

/** 保存する範囲を選ぶ窓 */
const saveOpen = ref(false)

/** 今の位置 (再生していなければ入れた時刻)。日の秒 */
function startSec() {
  const [h, m, s] = (time.value || '00:00:00').split(':').map(Number)
  return posSec.value ?? (h! * 3600 + m! * 60 + (s ?? 0))
}

const dlBusy = computed(() => r.dl.value?.state === 'fetching' || r.dl.value?.state === 'sending')

const dlText = computed(() => {
  const d = r.dl.value
  if (!d) return ''
  const mb = (b?: number) => `${((b ?? 0) / 1e6).toFixed(1)} MB`
  switch (d.state) {
    case 'fetching': return `録画機から読んでいます… ${d.time ?? ''} (${d.frames ?? 0} フレーム)`
    case 'sending': return `この PC へ送っています… ${mb(d.received)} / ${mb(d.size)}`
    case 'done': return `保存しました: ${d.name} (${mb(d.size)})`
    default: return `取り出せませんでした: ${d.message}`
  }
})

/** 今の位置 (再生していなければ入れた時刻) から ±秒 */
function skip(delta: number) {
  seekTo(startSec() + delta)
}
</script>

<template>
  <p v-if="rec.caps.value?.unavailable" class="text-xs text-gray-500" data-testid="cam-rec-unavailable">
    録画: 使えません ({{ rec.caps.value.unavailable }})
  </p>
  <div v-else class="text-xs space-y-2" data-testid="cam-rec">
    <div class="flex flex-wrap items-center gap-2">
      <button
        type="button"
        class="px-2 py-1 rounded border border-gray-300 hover:bg-gray-50"
        data-testid="cam-rec-toggle"
        @click="toggle"
      >
        {{ open ? '録画を閉じる' : `録画を見る (${rec.caps.value?.source === 'sd' ? 'SD' : `CH${rec.caps.value?.channel}`})` }}
      </button>
      <button
        v-if="rec.playing.value"
        type="button"
        class="px-2 py-1 rounded bg-blue-600 text-white"
        data-testid="cam-rec-live"
        @click="rec.live()"
      >
        ライブに戻る
      </button>
      <span v-if="rec.playing.value" class="text-red-600 inline-flex items-center gap-1" data-testid="cam-rec-pos"><CamSpinner v-if="rec.buffering.value" />録画を再生中 {{ rec.pos.value }}</span>
      <span v-if="rec.message.value" class="text-gray-600" data-testid="cam-rec-message">{{ rec.message.value }}</span>
    </div>

    <div v-if="open" class="space-y-2" data-testid="cam-rec-body">
      <p v-if="rec.loading.value === 'days'" class="text-gray-500 inline-flex items-center gap-1">
        <CamSpinner />
        録画のある日を読んでいます…
      </p>
      <p v-else-if="rec.days.value && !rec.days.value.length" class="text-gray-500" data-testid="cam-rec-no-days">
        録画がありません
      </p>
      <select
        v-else-if="rec.days.value"
        :value="rec.day.value"
        class="border rounded px-2 py-1"
        data-testid="cam-rec-day"
        @change="rec.loadDay(($event.target as HTMLSelectElement).value)"
      >
        <option v-for="d in rec.days.value" :key="d" :value="d">
          {{ d }}
        </option>
      </select>

      <p v-if="rec.loading.value === 'day'" class="text-gray-500 inline-flex items-center gap-1">
        <CamSpinner />
        時間ごとの録画を読んでいます…
      </p>
      <div v-else-if="rec.hours.value" class="flex flex-wrap gap-1" data-testid="cam-rec-hours">
        <button
          v-for="(has, h) in rec.hours.value"
          :key="h"
          type="button"
          class="w-8 py-0.5 rounded border"
          :class="has ? 'bg-blue-600 text-white border-blue-600' : 'text-gray-300 border-gray-200'"
          :disabled="!has"
          :title="has ? `${h} 時の頭から再生` : '録画なし'"
          :data-testid="`cam-rec-hour-${h}`"
          @click="playHour(h)"
        >
          {{ h }}
        </button>
      </div>

      <div v-if="rec.hours.value && rec.hours.value.length" class="space-y-1" data-testid="cam-rec-seek">
        <input
          type="range"
          min="0"
          :max="DAY_SECS - 1"
          step="1"
          :value="seekValue"
          class="w-full h-2 rounded appearance-none cursor-pointer"
          :style="{ background: seekBackground }"
          aria-label="録画の時刻"
          data-testid="cam-rec-seek-bar"
          @input="onSeekInput"
          @change="onSeekChange"
        >
        <div class="flex items-center justify-between text-gray-500">
          <span>0:00</span>
          <span class="flex items-center gap-2">
            <button type="button" class="px-2 rounded border border-gray-300" data-testid="cam-rec-back" @click="skip(-60)">-1分</button>
            <span class="text-gray-700 tabular-nums" data-testid="cam-rec-seek-time">{{ hms(seekValue) }}</span>
            <button type="button" class="px-2 rounded border border-gray-300" data-testid="cam-rec-forward" @click="skip(60)">+1分</button>
          </span>
          <span>24:00</span>
        </div>
      </div>

      <div v-if="rec.day.value" class="flex items-center gap-2">
        <input v-model="time" type="time" step="1" class="border rounded px-2 py-1" data-testid="cam-rec-time">
        <button
          type="button"
          class="px-2 py-1 rounded border border-blue-600 text-blue-700 disabled:opacity-50"
          :disabled="!time"
          data-testid="cam-rec-play"
          @click="playAt"
        >
          ここから再生
        </button>
        <span class="text-gray-500">時刻は録画機の時計です</span>
      </div>

      <div v-if="rec.day.value" class="flex flex-wrap items-center gap-2" data-testid="cam-rec-dl">
        <button
          type="button"
          class="px-2 py-1 rounded border border-blue-600 text-blue-700 disabled:opacity-50"
          :disabled="dlBusy"
          data-testid="cam-rec-dl-start"
          @click="saveOpen = true"
        >
          範囲を選んで MP4 で保存…
        </button>
        <button v-if="dlBusy" type="button" class="px-2 py-1 rounded border border-gray-300" data-testid="cam-rec-dl-cancel" @click="rec.cancelDownload()">
          中止
        </button>
        <CamSpinner v-if="dlBusy" class="text-blue-600" />
        <span
          v-if="dlText"
          :class="rec.dl.value?.state === 'error' ? 'text-red-600' : rec.dl.value?.state === 'done' ? 'text-green-700' : 'text-gray-600'"
          data-testid="cam-rec-dl-status"
        >{{ dlText }}</span>
      </div>
      <CamRecSaveModal v-if="saveOpen" :rec="rec" :start="startSec()" @close="saveOpen = false" />
    </div>
  </div>
</template>
