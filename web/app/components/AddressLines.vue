<script setup lang="ts">
/** デジタコの住所を 2 行で出す: 都道府県からの住所と、その下に場所の名前 (在るときだけ) */
import { splitAddress } from '~/utils/address'

const props = defineProps<{
  address: string
  /** 場所の名前を 1 行に収め、入らない分を「…」で切る (マウスを載せると全部出る)。渡さなければ折り返す */
  truncatePlace?: boolean
}>()
const lines = computed(() => splitAddress(props.address))
</script>

<template>
  <!-- w-fit: 箱を文字の幅にする (`PhoneCallHistory` は文字の上だけを押せるようにする) -->
  <span class="block w-fit">{{ lines.address }}</span>
  <!-- w-0 min-w-full: 幅は親に合わせ、長い名前で表の列を広げない -->
  <span v-if="lines.place" class="block" :class="{ 'w-0 min-w-full': truncatePlace }">
    <span class="block w-fit" :class="{ 'max-w-full truncate': truncatePlace }" :title="truncatePlace ? lines.place : undefined" data-testid="address-place">{{ lines.place }}</span>
  </span>
</template>
