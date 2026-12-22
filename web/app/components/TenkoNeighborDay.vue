<script setup lang="ts">
/**
 * 点呼簿の 1 行の、前の日・次の日の帯グラフ。その日に乗務員が乗っていた車ごとに 1 本 (`neighborStrips`)。
 * 動態は開いたときに車ごとに 1 回だけ読む (Refs ippoan/alc-app#1214)
 */
import type { DtakoVehicleLog } from '~/types'
import { jstMonthDay } from '~/utils/jst'
import type { NeighborStrip } from '~/utils/tenko-timeline'

const props = defineProps<{ day: string, strips: NeighborStrip[], loadLogs: (key: string, day: string) => Promise<DtakoVehicleLog[]> }>()

/** 車番ごとの、読んだ動態。読んでいる間は null、読めなければ 'error' */
const logs = ref(new Map<string, DtakoVehicleLog[] | null | 'error'>())
const logsOf = (key: string) => {
  const v = logs.value.get(key)
  return Array.isArray(v) ? v : []
}
watch(() => props.strips.map(s => s.key), (keys) => {
  for (const key of keys.filter(k => !logs.value.has(k))) {
    logs.value.set(key, null)
    props.loadLogs(key, props.day).then(v => logs.value.set(key, v), () => logs.value.set(key, 'error'))
  }
}, { immediate: true })
</script>

<template>
  <div class="bg-gray-50" data-testid="tenko-neighbor-day">
    <div v-for="s in strips" :key="s.key" data-testid="tenko-neighbor-strip">
      <p class="px-2 pt-1 text-xs text-gray-600">
        <b>{{ jstMonthDay(day) }}</b> {{ s.key }}
        <span v-if="logs.get(s.key) === null" class="text-gray-400" data-testid="tenko-neighbor-loading">動態を読んでいます…</span>
        <span v-else-if="logs.get(s.key) === 'error'" class="text-red-700" data-testid="tenko-neighbor-error">動態を読めませんでした</span>
      </p>
      <TenkoDayTimeline always :date="day" :entries="s.entries" :logs="logsOf(s.key)" :operations="s.operations" />
    </div>
  </div>
</template>
