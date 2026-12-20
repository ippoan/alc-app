<script setup lang="ts">
/** デジタコの住所を 2 行で出す: 都道府県からの住所と、その下に場所の名前 */
import { splitAddress } from '~/utils/address'

const props = defineProps<{
  address: string
  /**
   * いつも 2 行ちょうどの高さにする: どちらも折り返さず、入らない分を「…」で切り (マウスを載せると全部出る)、場所の名前が無くても行を空ける。
   * 渡さなければ折り返し、場所の名前は在るときだけ出す
   */
  fixedLines?: boolean
}>()
const lines = computed(() => splitAddress(props.address))
</script>

<template>
  <!-- w-fit: 箱を文字の幅にする (`PhoneCallHistory` は文字の上だけを押せるようにする) -->
  <template v-if="fixedLines">
    <!-- grid-cols-1: 表の幅に余りが在れば住所の分まで列を広げ、足りなければ縮める -->
    <span class="grid grid-cols-1"><span class="w-fit max-w-full truncate" :title="lines.address" data-testid="address-main">{{ lines.address }}</span></span>
    <!-- w-0 min-w-full: 幅は親に合わせ、長い名前で表の列を広げない -->
    <span class="block w-0 min-w-full"><span v-if="lines.place" class="block w-fit max-w-full truncate" :title="lines.place" data-testid="address-place">{{ lines.place }}</span><template v-else>&nbsp;</template></span>
  </template>
  <template v-else>
    <span class="block w-fit">{{ lines.address }}</span>
    <span v-if="lines.place" class="block w-fit" data-testid="address-place">{{ lines.place }}</span>
  </template>
</template>
