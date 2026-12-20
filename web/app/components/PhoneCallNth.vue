<script setup lang="ts">
/**
 * その人のその日の何回目の着信かの印 (`nthCallsOfDay`)。2 件以上あるうちの一番新しい着信は「新」。
 * 背景は 1 回目・2 回目・3 回目以上・新で分ける。幅は「新」(1 文字 + 左右の余白) にそろえる。数えられない着信では何も出さない
 */
import type { NthCall } from '~/utils/phone-call-nth'

const props = defineProps<{ nth: NthCall | undefined }>()

const COLORS = ['bg-violet-200 text-violet-900', 'bg-pink-300 text-pink-900', 'bg-amber-800 text-white']
const color = computed(() => props.nth && (props.nth.latest ? 'bg-gray-800 text-white' : COLORS[Math.min(props.nth.n, COLORS.length) - 1]))
</script>

<template>
  <span v-if="nth" class="min-w-[calc(1em+0.25rem)] rounded px-0.5 text-center text-xs" :class="color" :title="nth.latest ? `この日 ${nth.n} 回目 (一番新しい着信)` : `この日 ${nth.n} 回目の着信`" data-testid="phone-history-nth">{{ nth.latest ? '新' : nth.n }}</span>
</template>
