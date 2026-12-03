<script setup lang="ts">
/**
 * 生体認証符号・体温・血圧の取扱いへの同意の画面 (文面と版は `utils/biometric-consent`)。
 * 指静脈の登録 (`VeinRegistration`・`pages/register.vue`) が、登録のたびに読み取りの前に出す。
 */
import {
  BIOMETRIC_CONSENT_DECLINE_NOTE,
  BIOMETRIC_CONSENT_ITEMS,
  BIOMETRIC_CONSENT_PURPOSE,
  BIOMETRIC_CONSENT_TITLE,
} from '~/utils/biometric-consent'

defineProps<{
  /** 同意する人の氏名 */
  name: string
}>()
const emit = defineEmits<{ agree: []; decline: [] }>()
</script>

<template>
  <div data-testid="biometric-consent">
    <p class="text-lg font-bold text-gray-900 mb-2">{{ name }}さん</p>
    <h3 class="text-base font-semibold text-gray-800 mb-2">{{ BIOMETRIC_CONSENT_TITLE }}</h3>
    <p class="text-sm text-gray-700">登録の前にお読みください。次の情報を取得し、記録します。</p>
    <ul class="mt-2 ml-5 list-disc text-sm text-gray-700">
      <li v-for="item in BIOMETRIC_CONSENT_ITEMS" :key="item">{{ item }}</li>
    </ul>
    <p class="mt-2 text-sm text-gray-700">{{ BIOMETRIC_CONSENT_PURPOSE }}</p>
    <p class="mt-1 text-sm text-gray-500">{{ BIOMETRIC_CONSENT_DECLINE_NOTE }}</p>
    <button
      data-testid="biometric-consent-agree"
      class="w-full mt-4 px-4 py-3 bg-blue-600 text-white rounded-xl font-medium hover:bg-blue-700 transition-colors"
      @click="emit('agree')"
    >
      同意して登録へ進む
    </button>
    <button
      data-testid="biometric-consent-decline"
      class="w-full mt-2 px-4 py-2 text-sm text-gray-600 hover:underline"
      @click="emit('decline')"
    >
      同意しない
    </button>
  </div>
</template>
