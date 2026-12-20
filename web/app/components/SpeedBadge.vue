<script setup lang="ts">
/** 車両の速度の印。背景の色で分ける (四捨五入した km/h で 0 = 灰、60 まで = 緑、90 まで = 黄、それより上 = 赤)。速度の無い記録では何も出さない */
const props = defineProps<{ speed: number | null }>()

const kmh = computed(() => Math.round(props.speed ?? 0))
const color = computed(() =>
  kmh.value > 90
    ? 'bg-red-200 text-red-900'
    : kmh.value > 60
      ? 'bg-yellow-200 text-yellow-900'
      : kmh.value > 0 ? 'bg-green-200 text-green-900' : 'bg-gray-200 text-gray-700')
</script>

<template>
  <span v-if="speed !== null" class="inline-block whitespace-nowrap rounded px-1 text-xs" :class="color" data-testid="speed-badge">{{ kmh }} km/h</span>
</template>
