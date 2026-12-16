<script setup lang="ts">
import type { VeinEnrollChoice, VeinEnrollStrictChoice } from '~/composables/useVeinEnroll'
import { veinEnrollCompareText, VEIN_ENROLL_CONFIRM_STREAK } from '~/utils/vein-enroll-score'

/**
 * 指静脈の登録で選ばせる (Refs ippoan/alc-app-s3#390)。確かめの照合 (記録に入れない撮影) が、撮る総数の上限までに
 * {@link VEIN_ENROLL_CONFIRM_STREAK} 回続けて合格しなかったとき: 「もう一度撮る」「それでも登録する」「今の記録を残す」
 * (今の記録が無い人は「今の記録を残す」を出さない)。撮る総数の上限に届いたら「もう一度」は押せない。
 * 登録の画面 (`VeinRegistration`) と顔登録の画面 (`pages/register.vue`) の両方が出す (出さないと登録がここで待ち続ける)
 */
defineProps<{ choice: VeinEnrollStrictChoice }>()
const emit = defineEmits<{ choose: [VeinEnrollChoice] }>()
</script>

<template>
  <div data-testid="vein-strict-choice" class="mt-3 p-3 rounded-xl border border-amber-300 bg-amber-50 text-sm">
    <p class="font-medium text-amber-800">上限まで撮りましたが、確かめの照合が {{ VEIN_ENROLL_CONFIRM_STREAK }} 回続けて合うところまで届きませんでした</p>
    <p data-testid="vein-strict-baseline" class="mt-1 text-amber-800">{{ veinEnrollCompareText(choice.compare) }}</p>
    <button
      data-testid="vein-strict-retry"
      class="w-full mt-2 px-4 py-2 bg-blue-600 text-white rounded-xl font-medium hover:bg-blue-700 transition-colors disabled:bg-gray-300 disabled:cursor-not-allowed"
      :disabled="!choice.canRetry"
      @click="emit('choose', 'retry')"
    >
      もう一度撮る
    </button>
    <p v-if="!choice.canRetry" data-testid="vein-strict-limit" class="mt-1 text-xs text-gray-600 text-center">撮る回数の上限に届きました</p>
    <button
      data-testid="vein-strict-register"
      class="w-full mt-2 px-4 py-2 bg-gray-200 text-gray-800 rounded-xl font-medium hover:bg-gray-300 transition-colors"
      @click="emit('choose', 'register')"
    >
      それでも登録する
    </button>
    <button
      v-if="choice.compare.old"
      data-testid="vein-strict-keep-old"
      class="w-full mt-2 px-4 py-2 bg-white border border-gray-300 text-gray-800 rounded-xl font-medium hover:bg-gray-50 transition-colors"
      @click="emit('choose', 'keep_old')"
    >
      今の記録を残す (登録しない)
    </button>
  </div>
</template>
