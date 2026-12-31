<script setup lang="ts">
/**
 * 管理画面「環境センサー」の履歴: 端末ごとの折れ線と CSV。
 * 線は期間に合わせた間隔の平均、CSV は出ている期間の測定そのまま (1 分ごと)。どちらも校正済み
 */
import type { EnvHistoryRow, EnvSensorDevice } from '~/types/env-sensor'
import { envSensorHistory } from '~/utils/api'
import { saveCsv, toCsv } from '~/utils/csv'
import { jstMinute, linePath, niceTicks, timeTicks } from '~/utils/env-history-chart'

const props = defineProps<{ devices: Pick<EnvSensorDevice, 'id' | 'name'>[] }>()

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
/** 線の色。端末の並び順で決め、足りない分は回さず灰色 (名前は凡例と値の表で分かる) */
const COLORS = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647']
const METRICS = [
  { column: 1, label: '温度', unit: '℃' },
  { column: 2, label: '湿度', unit: '%' },
  { column: 3, label: '気圧', unit: 'hPa' },
] as const
/** step = 線の 1 点の間隔、tick = 横の目盛りの間隔 */
const RANGES = [
  { label: '3 時間', length: 3 * HOUR, step: MIN, tick: 30 * MIN },
  { label: '1 日', length: DAY, step: 5 * MIN, tick: 4 * HOUR },
  { label: '7 日', length: 7 * DAY, step: 30 * MIN, tick: DAY },
  { label: '30 日', length: 30 * DAY, step: 2 * HOUR, tick: 5 * DAY },
] as const
const W = 800
const H = 260
const LEFT = 48
const RIGHT = 790
const TOP = 12
const BOTTOM = 232

// 選んだものを `===` で比べるので、中を包まない shallowRef
const metric = shallowRef<typeof METRICS[number]>(METRICS[0])
const range = shallowRef<typeof RANGES[number]>(RANGES[1])
/** 期間の終わり。null は今 */
const end = ref<number | null>(null)
const shown = ref<{ from: number, to: number, step: number, tick: number } | null>(null)
const series = ref<{ id: string, name: string, color: string, rows: EnvHistoryRow[] }[]>([])
const loading = ref(false)
const saving = ref(false)
const error = ref<string | null>(null)

let request = 0
async function load(): Promise<void> {
  const mine = ++request
  const { length, step, tick } = range.value
  const to = end.value ?? Date.now()
  const from = to - length
  loading.value = true
  error.value = null
  try {
    const rows = await Promise.all(props.devices.map(d => envSensorHistory(d.id, from, to, step)))
    // 期間を続けて切り替えたときは、最後の分だけを出す
    if (mine !== request) return
    series.value = props.devices.map((d, i) => ({ id: d.id, name: d.name, color: COLORS[i] ?? '#666666', rows: rows[i]! }))
    shown.value = { from, to, step, tick }
    hover.value = null
  }
  catch (e) {
    if (mine === request) error.value = (e as Error).message
  }
  finally {
    if (mine === request) loading.value = false
  }
}
/** 前後の期間へ。今に届いたら、今に追従する */
function shift(direction: -1 | 1): void {
  const to = (end.value ?? Date.now()) + direction * range.value.length
  end.value = to >= Date.now() ? null : to
}
watch([range, end, () => props.devices.map(d => `${d.id} ${d.name}`).join()], () => void load(), { immediate: true })

const ticks = computed(() => niceTicks(series.value.flatMap(s => s.rows.flatMap(r => r[metric.value.column] ?? []))))
const x = (t: number) => LEFT + (t - shown.value!.from) / (shown.value!.to - shown.value!.from) * (RIGHT - LEFT)
const y = (v: number) => BOTTOM - (v - ticks.value[0]!) / (ticks.value.at(-1)! - ticks.value[0]!) * (BOTTOM - TOP)
const lines = computed(() => series.value.map(s => ({ ...s, path: linePath(s.rows, metric.value.column, shown.value!.step, x, y) })))
const times = computed(() => shown.value ? timeTicks(shown.value.from, shown.value.to, shown.value.tick).map(t => ({ t, text: shown.value!.tick < DAY ? jstMinute(t).slice(11) : jstMinute(t).slice(5, 10) })) : [])

/** なぞっている時刻 (線の点の時刻にそろえる) */
const hover = ref<number | null>(null)
function onMove(e: PointerEvent): void {
  const { from, to, step } = shown.value!
  const box = (e.currentTarget as SVGElement).getBoundingClientRect()
  const ratio = ((e.clientX - box.left) / box.width * W - LEFT) / (RIGHT - LEFT)
  hover.value = Math.round((from + Math.min(1, Math.max(0, ratio)) * (to - from)) / step) * step
}
const text = (v: number | null | undefined) => v == null ? '—' : v.toFixed(1)
/** 端末ごとの、なぞった時刻の値と、期間の最低・最高 */
const summary = computed(() => series.value.map((s) => {
  const values = s.rows.flatMap(r => r[metric.value.column] ?? [])
  return {
    ...s,
    at: text(s.rows.find(r => r[0] === hover.value)?.[metric.value.column]),
    min: text(values.length ? values.reduce((a, b) => Math.min(a, b)) : null),
    max: text(values.length ? values.reduce((a, b) => Math.max(a, b)) : null),
  }
}))

async function download(): Promise<void> {
  const { from, to } = shown.value!
  saving.value = true
  error.value = null
  try {
    const all = await Promise.all(series.value.map(async s => (await envSensorHistory(s.id, from, to, 0)).map(([t, ...v]) => [jstMinute(t), s.name, ...v])))
    const day = (ms: number) => jstMinute(ms).slice(0, 10).replaceAll('-', '')
    saveCsv(toCsv([['日時', '端末', '温度(℃)', '湿度(%)', '気圧(hPa)'], ...all.flat()]), `環境センサー_${day(from)}-${day(to)}.csv`)
  }
  catch (e) {
    error.value = (e as Error).message
  }
  finally {
    saving.value = false
  }
}
const button = (on: boolean) => ['px-3 py-1.5 border rounded-lg text-sm', on ? 'border-blue-600 bg-blue-50 text-blue-800' : 'border-gray-300 hover:bg-gray-50']
</script>

<template>
  <div class="bg-white rounded-xl p-4 shadow-sm space-y-3" data-testid="env-sensor-history">
    <div class="flex flex-wrap items-center gap-2">
      <h2 class="text-sm font-medium text-gray-800 mr-2">履歴</h2>
      <button v-for="m in METRICS" :key="m.label" :class="button(metric === m)" :aria-pressed="metric === m" data-testid="env-history-metric" @click="metric = m">{{ m.label }}</button>
      <span class="w-2" />
      <button v-for="r in RANGES" :key="r.label" :class="button(range === r)" :aria-pressed="range === r" data-testid="env-history-range" @click="range = r">{{ r.label }}</button>
      <button :class="button(false)" data-testid="env-history-prev" @click="shift(-1)">前へ</button>
      <button :class="button(false)" :disabled="end === null" class="disabled:opacity-40" data-testid="env-history-next" @click="shift(1)">次へ</button>
      <button :disabled="saving || !shown" class="ml-auto px-3 py-1.5 rounded-lg bg-blue-600 text-white text-sm disabled:opacity-50" data-testid="env-history-csv" @click="download()">
        {{ saving ? '作っています…' : 'CSV をダウンロード' }}
      </button>
    </div>
    <p v-if="error" class="text-sm text-red-700" data-testid="env-history-error">{{ error }}</p>
    <template v-if="shown">
      <p class="text-xs text-gray-500">
        {{ jstMinute(shown.from) }} 〜 {{ jstMinute(shown.to) }} ({{ metric.unit }})
        <span v-if="loading">読み込んでいます…</span>
      </p>
      <p v-if="ticks.length === 0" class="py-12 text-center text-sm text-gray-500">この期間の測定はありません</p>
      <svg v-else :viewBox="`0 0 ${W} ${H}`" class="w-full touch-pan-y" role="img" :aria-label="`${metric.label}の履歴`" data-testid="env-history-chart" @pointermove="onMove" @pointerdown="onMove" @pointerleave="hover = null">
        <g v-for="v in ticks" :key="v">
          <line :x1="LEFT" :x2="RIGHT" :y1="y(v)" :y2="y(v)" stroke="#e5e7eb" />
          <text :x="LEFT - 6" :y="y(v)" text-anchor="end" dominant-baseline="middle" font-size="12" fill="#666666">{{ v }}</text>
        </g>
        <text v-for="t in times" :key="t.t" :x="x(t.t)" :y="BOTTOM + 18" text-anchor="middle" font-size="12" fill="#666666">{{ t.text }}</text>
        <line v-if="hover !== null" :x1="x(hover)" :x2="x(hover)" :y1="TOP" :y2="BOTTOM" stroke="#9ca3af" />
        <path v-for="l in lines" :key="l.id" :d="l.path" fill="none" :stroke="l.color" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" data-testid="env-history-line" />
      </svg>
      <table v-if="ticks.length > 0" class="text-sm text-gray-800">
        <thead class="text-xs text-gray-500">
          <tr>
            <th class="pr-6 text-left font-normal">端末</th>
            <th class="pr-6 text-right font-normal">最低</th>
            <th class="pr-6 text-right font-normal">最高</th>
            <th class="text-right font-normal">{{ hover === null ? 'グラフをなぞるとその時刻の値' : jstMinute(hover) }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="s in summary" :key="s.id" data-testid="env-history-row">
            <td class="pr-6"><span class="inline-block w-4 h-1 mr-2 rounded align-middle" :style="{ background: s.color }" />{{ s.name }}</td>
            <td class="pr-6 text-right tabular-nums">{{ s.min }}</td>
            <td class="pr-6 text-right tabular-nums">{{ s.max }}</td>
            <td class="text-right tabular-nums">{{ s.at }}</td>
          </tr>
        </tbody>
      </table>
    </template>
  </div>
</template>
