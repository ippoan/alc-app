<script setup lang="ts">
/**
 * 点呼簿の車の、その日 (日本時間の 00:00〜24:00) の動態の窓。車番の下の「その日の動態を見る」で開く (Refs ippoan/alc-app#1214)。
 * 点呼簿が読んだ動態をそのまま使い、読み直さない。地図と表は電話の位置の窓と同じ部品 (`PositionTrack`)。表の休息は目立つ色。
 * 閉じるのは閉じるボタン・背景・Esc
 */
import type { DtakoVehicleLog } from '~/types'
import { jstMonthDay } from '~/utils/jst'
import { vehicleLogPoints } from '~/utils/tenko-sheet'

const props = defineProps<{ date: string, logs: DtakoVehicleLog[] }>()
const emit = defineEmits<{ close: [] }>()

const points = computed(() => vehicleLogPoints(props.logs))
const title = computed(() => `${jstMonthDay(props.date)} ${props.logs[0]!.VehicleName} の動態`)

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') emit('close')
}
onMounted(() => document.addEventListener('keydown', onKeydown))
onUnmounted(() => document.removeEventListener('keydown', onKeydown))
</script>

<template>
  <Teleport to="body">
    <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/50" data-testid="vehicle-day-track-modal" @click.self="emit('close')">
      <div class="bg-white rounded-2xl shadow-xl w-full max-w-4xl mx-4 p-4 space-y-3 max-h-[95vh] overflow-y-auto text-sm">
        <div class="flex items-center justify-between gap-2">
          <h4 class="font-bold" data-testid="vehicle-day-track-title">{{ title }}</h4>
          <button type="button" class="px-3 py-1 rounded border shrink-0" data-testid="vehicle-day-track-close" @click="emit('close')">閉じる</button>
        </div>
        <PositionTrack :points="points" mark-rest>
          <template #note>
            <p class="text-xs text-gray-600">位置はデジタコの約 10 分おきの記録です</p>
          </template>
        </PositionTrack>
      </div>
    </div>
  </Teleport>
</template>
