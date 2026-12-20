<script setup lang="ts">
/**
 * 着信履歴の表に混ぜる、検知器の測定 1 件の列 (着信時刻の右の 5 列。着信の行と同じ列に置く。点呼の印は slot)。
 * 車両は、その日の測定に一番近いデジタコの記録から引いた物で、前の運行の車両のこともあるので、記録の時刻を必ず添える
 */
import { callTime } from '~/utils/tenko-sheet'
import { callName, callerKey } from '~/utils/phone-call-nth'
import type { MeasureRow } from '~/utils/measure-rows'

defineProps<{ row: MeasureRow }>()
/** 名前を押した (その人だけに絞る・戻す) */
const emit = defineEmits<{ only: [] }>()
</script>

<template>
  <td class="py-2 px-1.5 whitespace-normal min-w-32">
    <p class="flex items-baseline text-gray-800" data-testid="phone-measure-name">
      <span class="whitespace-nowrap"><button v-if="callerKey(row)" type="button" class="text-left hover:underline" data-testid="phone-history-only" @click="emit('only')">{{ callName(row) }}</button><span v-else>{{ callName(row) }}</span><span v-if="row.employee_name && row.employee_code" class="ml-1 text-xs text-gray-500">({{ row.employee_code }})</span></span>
      <span v-if="row.employee_office || row.employee_department" class="ml-auto grid min-w-[1.625rem] grid-cols-1 pl-0.5 text-right text-xs text-gray-500" :title="row.employee_department!" data-testid="phone-history-department"><span class="truncate">{{ row.employee_office || row.employee_department }}</span></span>
    </p>
    <p v-if="row.position" class="break-words text-xs text-gray-500" title="この日の、測定に一番近いデジタコの記録の車両と、その記録の時刻です" data-testid="phone-measure-vehicle">{{ row.position.vehicle_name }} <span class="whitespace-nowrap">({{ callTime({ started_at: row.position.at }) }} の記録)</span></p>
  </td>
  <td class="py-2 px-1.5 whitespace-normal"><slot /></td>
  <td class="py-2 px-1.5" :class="row.alert ? 'text-red-600 font-bold' : 'text-gray-700'" :title="row.alcohol === null ? '旧検知機の PC から読めたときに値が出ます' : 'アルコール値'" data-testid="phone-measure-alcohol">{{ row.alcohol === null ? '—' : row.alcohol || '値なし' }}</td>
  <td class="py-2 px-1.5 text-xs"><span class="rounded px-1.5 py-0.5" :class="row.source === 'legacy' ? 'bg-stone-200 text-stone-700' : 'bg-cyan-100 text-cyan-800'" data-testid="phone-measure-source">{{ row.source === 'legacy' ? '旧検知' : '新検知' }}</span></td>
  <td class="py-2 px-1.5" />
</template>
