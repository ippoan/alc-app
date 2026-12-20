<script setup lang="ts">
/** その人のその日の何回目の着信かの印 (`nthCallsOfDay`)。2 件以上あるうちの一番新しい着信は「新」。背景はどれも同じ 1 色。数えられない着信では何も出さない */
import type { NthCall } from '~/utils/phone-call-nth'

defineProps<{ nth: NthCall | undefined }>()
</script>

<template>
  <span v-if="nth" class="mr-1 inline-block rounded bg-violet-200 px-1 text-center font-sans text-xs text-violet-900" :title="nth.latest ? `この日 ${nth.n} 回目 (一番新しい着信)` : `この日 ${nth.n} 回目の着信`" data-testid="phone-history-nth">{{ nth.latest ? '新' : nth.n }}</span>
</template>
