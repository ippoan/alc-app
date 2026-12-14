<script setup lang="ts">
/**
 * ハンバーガーの「顔認証の確認」(Refs ippoan/alc-app#1015)。カードをかざす (または社員番号を打つ) → 顔で照合し、
 * 一致・不一致と一致度 (マスクなし・マスクあり) を大きく出す。照合だけで何も保存しない
 * (同意の画面は出さない・認証の履歴と不一致メールに載せない = `logContext` を渡さない)。
 * 照合の画面 (`FaceAuth`) は `debug` で 1 コマごとの値を左上に出す。「ログ送信」で端末の診断ログを今すぐ送る。
 */
import type { FaceAuthResult } from '~/types'
import { sendDiagNow } from '~/utils/diag-send'

const props = withDefaults(defineProps<{
  /** 運行管理者の画面から開いたとき `'manager-device'` (人の特定を席の鍵で通す)。省略は今までどおり */
  scope?: 'manager-device'
  /** 閉じるボタンの文言 (開いた画面に戻る) */
  closeLabel?: string
}>(), { scope: undefined, closeLabel: '通常点呼に戻る' })
const emit = defineEmits<{ close: [] }>()

const employeeId = ref('')
const employeeName = ref('')
const result = ref<FaceAuthResult | null>(null)
/** 照合の画面を作り直す番号 (「もう一度」) */
const round = ref(0)
const sending = ref(false)
const sendResult = ref('')

const pct = (v: number) => `${(v * 100).toFixed(0)}%`

function onFound(emp: { id: string; name: string }) {
  employeeId.value = emp.id
  employeeName.value = emp.name
}

function again() {
  result.value = null
  round.value++
}

function other() {
  result.value = null
  employeeId.value = ''
  employeeName.value = ''
}

async function sendLog() {
  sending.value = true
  sendResult.value = await sendDiagNow(String(useRuntimeConfig().public.signalingUrl))
  sending.value = false
}
</script>

<template>
  <div class="bg-white rounded-2xl p-4 shadow-sm">
    <h2 v-if="employeeId" class="text-lg font-semibold text-gray-700 mb-2">顔認証の確認</h2>

    <!-- 1: カードをかざす / 社員番号を打つ -->
    <EmployeeLookup v-if="!employeeId" :scope="props.scope" @found="onFound">
      <template #title>
        <h2 class="text-lg font-semibold text-gray-700 mr-auto">顔認証の確認</h2>
      </template>
    </EmployeeLookup>

    <template v-else>
      <p class="text-lg font-bold text-gray-900 mb-2">{{ employeeName }}さん</p>
      <!-- 3: 結果 -->
      <div v-if="result" data-testid="face-test-result" class="text-center">
        <p class="text-4xl font-bold" :class="result.verified ? 'text-green-600' : 'text-red-600'">
          {{ result.verified ? '一致' : '不一致' }}
        </p>
        <p class="mt-2 text-2xl font-bold text-gray-900">一致度 {{ pct(result.similarity) }}</p>
        <p class="mt-1 text-lg text-gray-700" data-testid="face-test-detail">
          マスクなし {{ result.unmasked == null ? '-' : pct(result.unmasked) }} /
          マスクあり {{ result.masked == null ? 'この端末に無し' : pct(result.masked) }}
        </p>
        <div class="mt-4 flex gap-3">
          <button
            data-testid="face-test-again"
            class="flex-1 px-4 py-3 bg-blue-600 text-white rounded-xl font-medium hover:bg-blue-700 transition-colors"
            @click="again"
          >
            もう一度
          </button>
          <button
            data-testid="face-test-other"
            class="flex-1 px-4 py-3 bg-white border border-blue-600 text-blue-700 rounded-xl font-medium hover:bg-blue-50 transition-colors"
            @click="other"
          >
            別の人
          </button>
        </div>
      </div>
      <!-- 2: 顔で照合 (画面いっぱい。「× 中止」で人の特定に戻る) -->
      <FaceAuth
        v-else
        :key="round"
        :employee-id="employeeId"
        mode="verify"
        allow-masked
        debug
        @result="result = $event"
        @cancel="other"
      />
    </template>

    <div class="mt-4 flex items-center gap-2 text-sm">
      <button
        data-testid="face-test-send-log"
        :disabled="sending"
        class="px-3 py-2 rounded-lg bg-gray-100 text-gray-700 hover:bg-gray-200 disabled:opacity-50"
        @click="sendLog"
      >
        {{ sending ? '送信中...' : 'ログ送信' }}
      </button>
      <span v-if="sendResult" data-testid="face-test-send-result" class="text-gray-600">{{ sendResult }}</span>
    </div>

    <button
      data-testid="face-test-close"
      class="w-full mt-4 text-sm text-gray-500 hover:text-gray-700 underline"
      @click="emit('close')"
    >
      {{ props.closeLabel }}
    </button>
  </div>
</template>
