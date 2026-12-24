<script setup lang="ts">
/** 社員アプリを最後に開いたときの携帯の状態 (Refs ippoan/alc-app#1250)。携帯の自己申告なので、見せるだけ */
import type { ApiEmployeePhone } from '~/utils/api'
import { phoneOffItems } from '~/utils/phone-app-status'

const props = defineProps<{ phone: Pick<ApiEmployeePhone, 'status' | 'status_at'> }>()
const off = computed(() => props.phone.status ? phoneOffItems(props.phone.status) : [])
const openedAt = computed(() => props.phone.status_at
  ? new Date(props.phone.status_at).toLocaleString('ja-JP', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
  : null)
</script>

<template>
  <span v-if="phone.status && openedAt" data-testid="phone-app-status" class="block text-xs text-gray-500">
    アプリ {{ phone.status.app }}・Android {{ phone.status.android }} ({{ openedAt }} に開いたとき)
    <span v-if="off.length === 0" class="block text-green-700">サポートで操作できます</span>
    <span v-if="phone.status.nfc === null" class="block">NFC の無い携帯です (かざして点呼はできません)</span>
    <span v-for="item in off" :key="item" class="block text-amber-700">{{ item }}</span>
  </span>
  <span v-else data-testid="phone-app-status" class="block text-xs text-gray-400">アプリの状態はまだ届いていません</span>
</template>
