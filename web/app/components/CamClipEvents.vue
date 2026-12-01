<script setup lang="ts">
import { fetchCamClip, listCamClipsCameras, listCamClipsCamerasForTenko, listCamClipsEvents, runCamClipsAuto } from '~/utils/api'
import type { CamClipsCameraSummary, CamClipsEvent } from '~/utils/cam-clips'
import { clipSrc, errorText, eventKindLabel, eventSourceLabel, formatJst, summarizeAutoRun } from '~/utils/cam-clips'
import { FETCH_TIMEOUT_MESSAGE_WRITE } from '~/utils/fetch-timeout'
import { jstTodayDate } from '~/utils/jst'

/**
 * 拠点カメラの自動切り出しの一覧 (Refs ippoan/alc-cam#2)。カメラと JST の日付を選ぶと、
 * その日のイベント (アルコール・血圧・打刻・免許証・指静脈登録) と切り出しの結果を時刻順に出す。読み取りだけ。
 * 再生は押した行の 1 本だけをモーダルで出す (同じ clip が複数のイベントに付くので、行ごとには並べない)。
 * 閉じるのは閉じるボタン・背景クリック・Esc。閉じると video は DOM から外れ、再生が止まる。
 */

const props = defineProps<{
  /**
   * 運行管理者の画面に置くとき。見るだけにして「今すぐ切り出す」を出さず、一覧と再生は運行管理者席の口で取る
   * (管理者ログインの無い席は席の鍵)。席の鍵は `<video src>` に付けられないので、再生は 1 本を取り切ってから出す
   */
  seat?: boolean
}>()

const cameras = ref<CamClipsCameraSummary[]>([])
const cameraId = ref('')
const date = ref(jstTodayDate())
const events = ref<CamClipsEvent[]>([])
const loaded = ref(false)
const error = ref('')
const running = ref(false)
const runResult = ref('')
const playing = ref<{ sourceId: string, key: string, occurredAt: string, kind: CamClipsEvent['kind'] } | null>(null)
/** 再生する URL。管理者の画面は proxy の URL (cookie 認証でシークできる)、席は取り切った blob の object URL。取得中は空 */
const playingSrc = ref('')
const playError = ref('')
/** 押した回数。取り終える前に閉じた・別の行を押したかを見分ける (ref の中身は proxy なので同一性では比べられない) */
let playSeq = 0
/** 端末の表示名 (機体の鍵のラベル)。取れなくても一覧は出す (名前が「名前未登録の端末」になるだけ) */
const { nameOf } = useDeviceNames()

/** 同じ source_id が アルコール・血圧の 2 イベントになりうる (source_table が違う) ので、行の key は 3 つで組む */
function rowKey(ev: CamClipsEvent): string {
  return `${ev.source_table}:${ev.source_id}:${ev.kind}`
}

async function loadEvents() {
  closePlayer()
  if (!cameraId.value || !date.value) return
  try {
    events.value = await listCamClipsEvents(cameraId.value, date.value, props.seat ? 'manager-device' : 'admin')
    error.value = ''
  }
  catch (e) {
    events.value = []
    error.value = errorText(e, 'イベントを取得できませんでした')
  }
  loaded.value = true
}

onMounted(async () => {
  try {
    cameras.value = (await (props.seat ? listCamClipsCamerasForTenko() : listCamClipsCameras())).cameras
  }
  catch (e) {
    error.value = errorText(e, 'カメラの一覧を取得できませんでした')
    return
  }
  if (cameras.value.length === 1) cameraId.value = cameras.value[0]!.id
})

watch([cameraId, date], loadEvents)

/**
 * 今日以外を選んでいるときの、切り出す日。今日なら undefined で、今までどおり直近 24 時間を切る
 * (前日の夜の分も拾える)。止まっていた間の日を後から取り返すため (Refs ippoan/alc-cam#35)
 */
const pastDate = computed(() => (date.value && date.value !== jstTodayDate() ? date.value : undefined))

/**
 * 切り出し中に一覧を引き直す間隔。ingest はまとまりを 1 つ切るたびに結果を書くので、途中で引けば切れた行から順に
 * 「未切り出し」→「切り出し済み / 失敗」に変わる (1 回の呼び出しは 1〜2 分かかる)
 */
const PROGRESS_INTERVAL_MS = 5000
/** 引き直しの世代。止めた・次の切り出しを始めたら上がり、古い回の結果と次の予約を捨てる */
let progressSeq = 0
let progressTimer: ReturnType<typeof setTimeout> | undefined

/**
 * 押した時点のカメラと日付で、前の回が終わってから 5 秒おきに引き直す (重ならない)。再生中の動画は閉じない。
 * 失敗しても error は出さず次の回を待つ (本体の呼び出しの結果が主)。画面の日付・カメラが変わっていたら反映しない
 */
function startProgress(cam: string, day: string) {
  const seq = ++progressSeq
  const tick = async () => {
    try {
      const list = await listCamClipsEvents(cam, day, 'admin')
      if (seq === progressSeq && `${cameraId.value}|${date.value}` === `${cam}|${day}`) events.value = list
    }
    catch {
      // 次の回を待つ
    }
    if (seq === progressSeq) progressTimer = setTimeout(tick, PROGRESS_INTERVAL_MS)
  }
  progressTimer = setTimeout(tick, PROGRESS_INTERVAL_MS)
}

function stopProgress() {
  progressSeq += 1
  clearTimeout(progressTimer)
}

/** cron (毎時 0 分) と同じ自動切り出しを、選んだカメラで回す。今日以外を選んでいればその日を切る */
async function runNow() {
  running.value = true
  runResult.value = ''
  const day = pastDate.value
  startProgress(cameraId.value, date.value)
  try {
    const r = (await (day ? runCamClipsAuto(cameraId.value, day) : runCamClipsAuto(cameraId.value))).cameras[0]!
    stopProgress()
    // 1 回で切り切れなかった分は「次回へ」。日付を渡したときは cron が拾わないので、押し直しを促す
    runResult.value = summarizeAutoRun(r) + (day && r.ok && r.deferred > 0 ? '。もう一度押すと続きを切ります' : '')
    await loadEvents()
  }
  catch (e) {
    const msg = errorText(e, '切り出しを実行できませんでした')
    error.value = msg === FETCH_TIMEOUT_MESSAGE_WRITE
      ? '時間がかかっています。裏で続いている可能性があるので、少し後に一覧を更新してください'
      : msg
  }
  finally {
    stopProgress()
    running.value = false
  }
}

async function play(ev: CamClipsEvent) {
  closePlayer()
  const key = ev.clip!.key
  playing.value = { sourceId: ev.source_id, key, occurredAt: ev.occurred_at, kind: ev.kind }
  if (!props.seat) {
    playingSrc.value = clipSrc(key)
    return
  }
  const seq = playSeq
  const url = await fetchCamClip(key)
  // 取り終える前に閉じた・別の行を押した: 使わない URL は捨てる
  if (seq !== playSeq) {
    if (url) URL.revokeObjectURL(url)
    return
  }
  if (url) playingSrc.value = url
  else playError.value = '録画を取得できませんでした'
}

function closePlayer() {
  playSeq += 1
  if (playingSrc.value.startsWith('blob:')) URL.revokeObjectURL(playingSrc.value)
  playingSrc.value = ''
  playError.value = ''
  playing.value = null
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') closePlayer()
}

onMounted(() => {
  document.addEventListener('keydown', onKeydown)
})

onUnmounted(() => {
  stopProgress()
  document.removeEventListener('keydown', onKeydown)
  closePlayer()
})
</script>

<template>
  <div class="bg-white rounded-xl p-4 shadow-sm space-y-3 mt-4" data-testid="cam-clips-events">
    <h3 class="font-bold text-sm">自動切り出しの一覧</h3>
    <div class="flex flex-wrap items-end gap-3 text-sm">
      <label>
        カメラ
        <select v-model="cameraId" class="block border rounded px-2 py-1" data-testid="cam-clips-events-camera">
          <option value="">(選んでください)</option>
          <option v-for="c in cameras" :key="c.id" :value="c.id">{{ c.name }}</option>
        </select>
      </label>
      <button
        v-if="!props.seat"
        class="px-3 py-1 rounded bg-blue-600 text-white disabled:opacity-50"
        :disabled="!cameraId || running"
        data-testid="cam-clips-events-run"
        @click="runNow"
      >
        {{ running ? '切り出し中…' : pastDate ? 'この日を切り出す' : '今すぐ切り出す' }}
      </button>
      <label>
        日付 (JST)
        <input v-model="date" type="date" class="block border rounded px-2 py-1" data-testid="cam-clips-events-date">
      </label>
    </div>
    <p v-if="running" class="text-xs text-gray-500" data-testid="cam-clips-events-progress">切り出した行から順に変わります</p>
    <p v-if="runResult" class="text-sm text-gray-700" data-testid="cam-clips-events-run-result">{{ runResult }}</p>
    <p v-if="error" class="text-sm text-red-600" data-testid="cam-clips-events-error">{{ error }}</p>
    <p v-else-if="loaded && events.length === 0" class="text-sm text-gray-500" data-testid="cam-clips-events-empty">
      この日のイベントはありません
    </p>
    <div v-else-if="events.length > 0" class="overflow-x-auto">
      <table class="w-full text-sm">
        <thead>
          <tr class="text-left text-gray-500">
            <th class="py-1 pr-3">時刻</th>
            <th class="py-1 pr-3">種類</th>
            <th class="py-1 pr-3">端末</th>
            <th class="py-1">切り出し</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="ev in events" :key="rowKey(ev)" class="border-t" data-testid="cam-clips-events-row">
            <td class="py-2 pr-3" data-testid="cam-clips-events-time">{{ formatJst(ev.occurred_at) }}</td>
            <td class="py-2 pr-3" data-testid="cam-clips-events-kind">{{ eventSourceLabel(ev) }}</td>
            <td class="py-2 pr-3" :title="ev.device_id" data-testid="cam-clips-events-device">
              <span class="font-semibold" data-testid="cam-clips-events-device-name">{{ nameOf(ev.device_id) }}</span>
              <span
                v-if="ev.is_dev"
                class="ml-1 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-xs"
                data-testid="cam-clips-events-dev"
              >開発端末</span>
            </td>
            <td class="py-2">
              <span v-if="ev.clip === null" class="text-gray-500" data-testid="cam-clips-events-none">未切り出し</span>
              <span v-else-if="ev.clip.status === 'failed'" class="text-red-600" data-testid="cam-clips-events-failed">
                失敗<template v-if="ev.clip.error">: {{ ev.clip.error }}</template>
              </span>
              <button
                v-else
                class="text-xs text-blue-700 underline"
                data-testid="cam-clips-events-play"
                @click="play(ev)"
              >
                再生
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <div
      v-if="playing"
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
      data-testid="cam-clips-events-modal"
      @click.self="closePlayer"
    >
      <div class="bg-white rounded-2xl shadow-xl w-full max-w-3xl mx-4 p-4 space-y-3">
        <div class="flex items-center justify-between">
          <h4 class="font-bold text-sm">{{ formatJst(playing.occurredAt) }} {{ eventKindLabel(playing.kind) }}</h4>
          <button
            class="px-3 py-1 rounded border text-sm"
            data-testid="cam-clips-events-modal-close"
            @click="closePlayer"
          >
            閉じる
          </button>
        </div>
        <p v-if="playError" class="text-sm text-red-600" data-testid="cam-clips-events-play-error">{{ playError }}</p>
        <p v-else-if="!playingSrc" class="text-sm text-gray-500" data-testid="cam-clips-events-play-loading">録画を読み込んでいます…</p>
        <video
          v-else
          :src="playingSrc"
          controls
          autoplay
          preload="metadata"
          class="w-full bg-black"
          data-testid="cam-clips-events-video"
        />
      </div>
    </div>
  </div>
</template>
