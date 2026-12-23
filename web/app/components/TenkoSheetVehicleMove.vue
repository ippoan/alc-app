<script setup lang="ts">
/**
 * 点呼簿の電話・測定 1 件を、手で別の車の行へ移すボタン (Refs ippoan/alc-app#1214)。
 * 同じ日に 2 台以上に乗った人にだけ「3882 へ」と出す。移した物は「3821 から」と「戻す」。何も無ければ何も出さない
 */
defineProps<{
  /** 移せる車番 (今の車は入れない) */
  cars: readonly string[]
  /** 手で移してあるか */
  moved: boolean
  /** 移す前の車番 (分からなければ空) */
  from: string
}>()
defineEmits<{ /** 空なら戻す */ move: [key: string] }>()
</script>

<template>
  <span v-if="moved || cars.length" class="flex items-center gap-1 text-xs font-normal text-gray-800" data-testid="sheet-vehicle-move">
    <template v-if="moved">
      <span class="text-amber-700" data-testid="sheet-vehicle-moved">{{ from || '車両不明' }} から</span>
      <button type="button" class="rounded border bg-white px-1.5 py-0.5 hover:bg-gray-50" title="手で選んだ車をやめて、元の車に戻します" data-testid="sheet-vehicle-back" @click="$emit('move', '')">戻す</button>
    </template>
    <template v-else>
      <button v-for="key in cars" :key="key" type="button" class="rounded border border-purple-400 bg-white px-1.5 py-0.5 text-purple-800 hover:bg-purple-50" :title="`この日に乗っている ${key} の行へ移します`" data-testid="sheet-vehicle-to" @click="$emit('move', key)">{{ key }} へ</button>
    </template>
  </span>
</template>
