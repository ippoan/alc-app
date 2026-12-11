<script setup lang="ts">
/**
 * 「録画データの取り出し」: この PC の IDIS の NVR から、録画のある日 → 時間 × カメラの表 → カメラと時間帯を選んで
 * MP4 を取り出す (`useCamIdis`)。保存先はこの PC (拡張 alc-cam と host が入っていて、host に NVR の設定がある PC)。
 * 録画のある枠を押すと、そのカメラの 1 時間を開始・終了に入れる。
 */
import { hourRange, useCamIdis } from '~/composables/useCamIdis'

const { cameras, days, day, hours, job, loading, error, outdated, updateNote, loadDays, loadDay, start, cancel, requestUpdate } = useCamIdis()

const cam = ref(0)
const from = ref('')
const to = ref('')

/** その日に録画のあるカメラ (表の列) */
const dayCams = computed(() => [...new Set((hours.value ?? []).flat())].sort((a, b) => a - b))

function pick(h: number, c: number) {
  cam.value = c
  const r = hourRange(day.value, h)
  from.value = r.from
  to.value = r.to
}

const running = computed(() => job.value?.state === 'running')
const canFetch = computed(() => !running.value && !!from.value && !!to.value)

function mb(b?: number) {
  return `${((b ?? 0) / 1e6).toFixed(1)} MB`
}

function label(c: number) {
  return cameras.value[c] ?? `CH${c + 1}`
}

const jobText = computed(() => {
  const j = job.value
  if (!j) return ''
  const what = `${label(j.cam)} ${j.from.replace('T', ' ')} 〜 ${j.to.replace('T', ' ')}`
  if (j.state === 'running') return `取り出し中: ${what} … ${j.time ? `${j.time} まで ` : ''}${j.frames ?? 0} フレーム ${mb(j.bytes)}`
  if (j.state === 'done') {
    const gaps = j.gaps ? `、途切れ ${j.gaps} か所` : ''
    return `保存しました (この PC): ${j.path} — ${j.first} 〜 ${j.last}、${j.frames} フレーム${gaps}、${mb(j.bytes)}`
  }
  return `失敗: ${what}: ${j.message}`
})

async function onFetch() {
  await start(cam.value, from.value, to.value)
}
</script>

<template>
  <section class="w-full max-w-3xl mx-auto bg-white rounded-lg shadow p-4 space-y-3" data-testid="cam-idis-fetch">
    <div>
      <h2 class="text-lg font-semibold text-gray-800">
        録画データの取り出し
      </h2>
      <p class="text-xs text-gray-500">
        この PC につながる監視カメラの録画機 (IDIS) から、選んだカメラと時間帯を MP4 にしてこの PC に保存します。
        時刻は録画機の時計です。録画機の接続先とパスワードは、この PC が担当する録画機のチャンネル (録画の画面で登録したカメラ) の設定を使います。
      </p>
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <button
        type="button"
        class="px-3 py-1.5 rounded bg-blue-600 text-white text-sm disabled:opacity-50"
        :disabled="loading !== ''"
        data-testid="cam-idis-list"
        @click="loadDays"
      >
        {{ loading === 'list' ? '読んでいます…' : '録画のある日を読む' }}
      </button>
      <select
        v-if="days && days.length"
        :value="day"
        class="border rounded px-2 py-1 text-sm"
        data-testid="cam-idis-day"
        @change="loadDay(($event.target as HTMLSelectElement).value)"
      >
        <option v-for="d in days" :key="d.date" :value="d.date">
          {{ d.date }} ({{ d.cams.map(c => `CH${c + 1}`).join(' ') }})
        </option>
      </select>
      <span v-if="days && !days.length" class="text-sm text-gray-500" data-testid="cam-idis-no-days">録画がありません</span>
    </div>

    <div v-if="error" class="flex flex-wrap items-center gap-2">
      <p class="text-sm text-red-600" data-testid="cam-idis-error">
        {{ error }}
      </p>
      <button
        v-if="outdated"
        type="button"
        class="px-3 py-1 rounded border border-blue-600 text-blue-700 text-sm"
        data-testid="cam-idis-update"
        @click="requestUpdate"
      >
        今すぐ更新
      </button>
    </div>
    <p v-if="updateNote" class="text-sm text-gray-600" data-testid="cam-idis-update-note">
      {{ updateNote }}
    </p>

    <p v-if="loading === 'day'" class="text-sm text-gray-500">
      {{ day }} の時間ごとの録画を読んでいます…
    </p>
    <p v-else-if="hours && !dayCams.length" class="text-sm text-gray-500" data-testid="cam-idis-no-hours">
      {{ day }} は録画がありません
    </p>
    <div v-else-if="hours" class="overflow-x-auto">
      <p class="text-xs text-gray-500 mb-1">
        録画のある枠を押すと、そのカメラの 1 時間を開始・終了に入れます
      </p>
      <table class="text-xs border-collapse" data-testid="cam-idis-hours">
        <thead>
          <tr>
            <th class="border px-2 text-gray-500 font-normal">
              時
            </th>
            <th v-for="c in dayCams" :key="c" class="border px-2 text-gray-500 font-normal whitespace-nowrap">
              {{ label(c) }}
            </th>
          </tr>
        </thead>
        <tbody>
          <template v-for="(list, h) in hours" :key="h">
            <tr v-if="list.length">
              <th class="border px-2 text-gray-500 font-normal">
                {{ String(h).padStart(2, '0') }}時
              </th>
              <td v-for="c in dayCams" :key="c" class="border text-center">
                <button
                  v-if="list.includes(c)"
                  type="button"
                  class="w-full px-2 bg-blue-600 text-white"
                  :data-testid="`cam-idis-cell-${h}-${c}`"
                  :title="`${label(c)} ${h} 時台を選ぶ`"
                  @click="pick(h, c)"
                >
                  ■
                </button>
              </td>
            </tr>
          </template>
        </tbody>
      </table>
    </div>

    <div class="grid gap-2 sm:grid-cols-3 text-sm">
      <label class="flex flex-col gap-1">
        <span class="text-gray-600">カメラ</span>
        <select v-model.number="cam" class="border rounded px-2 py-1" data-testid="cam-idis-cam">
          <option v-for="(name, i) in cameras" :key="i" :value="i">{{ name }}</option>
        </select>
      </label>
      <label class="flex flex-col gap-1">
        <span class="text-gray-600">開始</span>
        <input v-model="from" type="datetime-local" step="1" class="border rounded px-2 py-1" data-testid="cam-idis-from">
      </label>
      <label class="flex flex-col gap-1">
        <span class="text-gray-600">終了</span>
        <input v-model="to" type="datetime-local" step="1" class="border rounded px-2 py-1" data-testid="cam-idis-to">
      </label>
    </div>

    <div class="flex items-center gap-2">
      <button
        type="button"
        class="px-3 py-1.5 rounded bg-blue-600 text-white text-sm disabled:opacity-50"
        :disabled="!canFetch"
        data-testid="cam-idis-start"
        @click="onFetch"
      >
        取り出し
      </button>
      <button
        v-if="running"
        type="button"
        class="px-3 py-1.5 rounded border border-blue-600 text-blue-700 text-sm"
        data-testid="cam-idis-cancel"
        @click="cancel"
      >
        中止
      </button>
    </div>

    <p
      v-if="jobText"
      class="text-sm break-all"
      :class="job?.state === 'done' ? 'text-green-700' : job?.state === 'error' ? 'text-red-600' : 'text-gray-700'"
      data-testid="cam-idis-job"
    >
      {{ jobText }}
    </p>
  </section>
</template>
