<script setup lang="ts">
/** デジタコの住所を 2 行で出す: 都道府県からの住所と、その下に場所の名前 (在るときだけ) */
import { splitAddress } from '~/utils/address'

const props = defineProps<{ address: string }>()
const lines = computed(() => splitAddress(props.address))
</script>

<template>
  <span class="block">{{ lines.address }}</span>
  <span v-if="lines.place" class="block" data-testid="address-place">{{ lines.place }}</span>
</template>
