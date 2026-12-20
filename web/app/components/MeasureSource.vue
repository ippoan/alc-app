<script setup lang="ts">
/** 検知器の測定の出どころの印 (「旧検知」「新検知」) */
import type { MeasurementSource } from '~/types'

defineProps<{ source: MeasurementSource }>()
</script>

<template>
  <span class="whitespace-nowrap rounded px-1.5 py-0.5 text-xs" :class="source === 'legacy' ? 'bg-stone-200 text-stone-700' : 'bg-cyan-100 text-cyan-800'" data-testid="measure-source">{{ source === 'legacy' ? '旧検知' : '新検知' }}</span>
</template>
