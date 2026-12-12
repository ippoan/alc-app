<script setup lang="ts">
import type { VeinEnrollChoice, VeinEnrollStrictChoice } from '~/composables/useVeinEnroll'
import { veinEnrollCompareText } from '~/utils/vein-enroll-score'

/**
 * 指静脈の登録で選ばせる (Refs ippoan/alc-app-s3#390)。
 * - 照合の撮影で差し替えても外れる枚が残ったとき: 「もう一度撮って差し替える」か「このまま登録する」
 * - 照合が今の記録より良くならなかったとき (`choice.baseline`): 「もう一度撮る」「それでも登録する」「今の記録を残す」
 * 撮る総数の上限に届いたら「もう一度」は押せない。
 * 登録の画面 (`VeinRegistration`) と顔登録の画面 (`pages/register.vue`) の両方が出す (出さないと登録がここで待ち続ける)
 */
defineProps<{ choice: VeinEnrollStrictChoice }>()
const emit = defineEmits<{ choose: [VeinEnrollChoice] }>()
</script>

<template>
  <div data-testid="vein-strict-choice" class="mt-3 p-3 rounded-xl border border-amber-300 bg-amber-50 text-sm">
    <template v-if="choice.baseline">
      <p class="font-medium text-amber-800">新しい記録は、今の記録より照合が良くなりませんでした</p>
      <p data-testid="vein-strict-baseline" class="mt-1 text-amber-800">{{ veinEnrollCompareText(choice.baseline) }}</p>
    </template>
    <p v-else class="font-medium text-amber-800">
      合わない撮影が {{ choice.out.length }} 枚あります ({{ choice.out.map(o => `${o.n} 枚目: 中央値 ${Math.round(o.median)}`).join('、') }})
    </p>
    <button
      data-testid="vein-strict-retry"
      class="w-full mt-2 px-4 py-2 bg-blue-600 text-white rounded-xl font-medium hover:bg-blue-700 transition-colors disabled:bg-gray-300 disabled:cursor-not-allowed"
      :disabled="!choice.canRetry"
      @click="emit('choose', 'retry')"
    >
      {{ choice.baseline ? 'もう一度撮る' : 'もう一度撮って差し替える' }}
    </button>
    <p v-if="!choice.canRetry" data-testid="vein-strict-limit" class="mt-1 text-xs text-gray-600 text-center">撮る回数の上限に届きました</p>
    <button
      data-testid="vein-strict-register"
      class="w-full mt-2 px-4 py-2 bg-gray-200 text-gray-800 rounded-xl font-medium hover:bg-gray-300 transition-colors"
      @click="emit('choose', 'register')"
    >
      {{ choice.baseline ? 'それでも登録する' : 'このまま登録する' }}
    </button>
    <button
      v-if="choice.baseline"
      data-testid="vein-strict-keep-old"
      class="w-full mt-2 px-4 py-2 bg-white border border-gray-300 text-gray-800 rounded-xl font-medium hover:bg-gray-50 transition-colors"
      @click="emit('choose', 'keep_old')"
    >
      今の記録を残す (登録しない)
    </button>
  </div>
</template>
