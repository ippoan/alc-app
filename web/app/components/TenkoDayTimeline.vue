<script setup lang="ts">
/**
 * 点呼簿の車の 1 日 (0〜24 時) の帯グラフ。上に電話 (☎)・検知器の測定 (◆) の時刻と始・中・終の印、
 * 太い帯に動態 (運転・積み・降し・停車など・休憩・休息)、下の細い帯に日報 (運行) を出す。見るだけで、押す所は無い。凡例は表に 1 つ (`TenkoTimelineLegend`) (Refs ippoan/alc-app#1214)
 */
import type { DtakoOperation, DtakoVehicleLog } from '~/types'
import type { TimedEntry } from '~/utils/tenko-sheet'
import { operationBars, stateBars, timelineMarks, TIMELINE_BARS } from '~/utils/tenko-timeline'

const props = defineProps<{ date: string, entries: (TimedEntry & { id: string })[], logs: DtakoVehicleLog[], operations: DtakoOperation[], /** 表で選んでいる電話・測定の id */ selected?: string, /** 出す物が無くても、空の帯を出す */ always?: boolean }>()

const LANE_PX = 18
const HOURS = [0, 3, 6, 9, 12, 15, 18, 21, 24]
const bars = computed(() => stateBars(props.logs, props.date))
const reports = computed(() => operationBars(props.operations, props.date))
const marks = computed(() => timelineMarks(props.entries, props.date))
const lanes = computed(() => Math.max(0, ...marks.value.map(m => m.lane + 1)))
</script>

<template>
  <div v-if="always || bars.length || reports.length || marks.length" class="min-w-[36rem] pl-2 pr-4 pb-2 text-[11px] leading-none text-gray-500" data-testid="tenko-timeline">
    <div class="relative" :style="{ paddingTop: `${lanes * LANE_PX}px` }">
      <div class="relative h-4 rounded-sm bg-gray-100">
        <div v-for="(b, i) in bars" :key="i" class="absolute inset-y-0" :class="TIMELINE_BARS[b.kind].color" :style="{ left: `${b.left}%`, width: `${b.width}%` }" :title="b.title" data-testid="tenko-timeline-state" />
      </div>
      <div v-if="reports.length" class="relative mt-0.5 h-1">
        <div v-for="(b, i) in reports" :key="i" class="absolute inset-y-0 rounded-sm bg-gray-400" :style="{ left: `${b.left}%`, width: `${b.width}%` }" title="日報" data-testid="tenko-timeline-operation" />
      </div>
      <!-- 名札は線の横に付け、重なる分は上の段へ。線は帯の下まで引く -->
      <div
        v-for="m in marks" :key="m.id" class="pointer-events-none absolute bottom-0 border-l-2" :class="m.kinds ? 'border-blue-700 text-blue-800' : 'border-amber-600 text-amber-700'"
        :style="{ left: `${m.left}%`, top: `${(lanes - 1 - m.lane) * LANE_PX}px` }" data-testid="tenko-timeline-mark"
      >
        <span class="absolute top-0 flex items-center gap-0.5 whitespace-nowrap rounded px-0.5" :class="[m.toLeft ? 'right-0.5' : 'left-0', m.id === selected ? 'bg-blue-100 ring-2 ring-blue-400' : 'bg-white/80']" :data-selected="m.id === selected">
          <span class="text-sm leading-none">{{ m.symbol }}</span><span v-if="m.kinds" class="rounded border px-0.5" :class="m.auto ? 'border-dashed border-blue-500 bg-blue-50 text-blue-700' : 'border-blue-600 bg-blue-600 text-white'" :title="m.auto ? '自動' : undefined" :data-auto="m.auto">{{ m.kinds }}</span>{{ m.time }}
        </span>
      </div>
    </div>
    <div class="relative mt-1 h-3">
      <span v-for="h in HOURS" :key="h" class="absolute -translate-x-1/2" :style="{ left: `${h / 24 * 100}%` }">{{ h }}</span>
    </div>
  </div>
</template>
