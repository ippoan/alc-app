<script setup lang="ts">
/** 点呼簿の帯グラフ (`TenkoDayTimeline`) の凡例。表ごとに 1 つ出す */
import { TIMELINE_BARS } from '~/utils/tenko-timeline'
</script>

<template>
  <div class="flex flex-wrap gap-x-3 gap-y-1 text-xs text-gray-500" data-testid="tenko-timeline-legend">
    <span v-for="b in TIMELINE_BARS" :key="b.label" class="flex items-center gap-1"><span class="inline-block h-2 w-3" :class="b.color" />{{ b.label }}</span>
    <span class="flex items-center gap-1"><span class="inline-block h-1 w-3 bg-gray-500" />日報</span>
    <span>☎ 電話</span><span>◆ 検知器</span>
  </div>
</template>
