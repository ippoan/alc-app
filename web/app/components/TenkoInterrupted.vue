<script setup lang="ts">
import type { SafetyJudgment } from '~/types'

const props = defineProps<{
  employeeName: string
  reason?: string
  safetyJudgment?: SafetyJudgment | null
  /**
   * 体温・血圧が平時の範囲外で中断した (Refs ippoan/alc-app#676)。乗務員に「遠隔点呼へ移行」か「中断」を選ばせ、
   * 「中断」なら運行管理者の確認を待つ (再開されると本人確認をして自動点呼のまま続く)
   */
  awaitingManagerResume?: boolean
  /** 「遠隔点呼へ移行」を送っている間 */
  escalating?: boolean
  /** 「遠隔点呼へ移行」を送れなかったときの文言 (赤字 1 行) */
  escalateError?: string | null
}>()

const emit = defineEmits<{
  reset: []
  escalateRemote: []
}>()

/** 「中断」を選んで 2 択を閉じたか */
const chosenWait = ref(false)
const showChoice = computed(() => props.awaitingManagerResume && !chosenWait.value)

const failItemLabels: Record<string, string> = {
  illness: '疾病',
  fatigue: '疲労',
  sleep_deprivation: '睡眠不足',
  systolic: '収縮期血圧',
  diastolic: '拡張期血圧',
  temperature: '体温',
}
</script>

<template>
  <div class="flex flex-col items-center gap-4">
    <!-- 警告アイコン -->
    <div class="w-16 h-16 rounded-full bg-red-100 flex items-center justify-center">
      <svg class="w-8 h-8 text-red-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5">
        <path stroke-linecap="round" stroke-linejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
      </svg>
    </div>

    <h3 class="text-xl font-bold text-red-700">点呼中断</h3>
    <p class="text-gray-500 text-sm">{{ employeeName }}</p>

    <!-- 安全判定失敗の詳細 -->
    <div v-if="safetyJudgment && safetyJudgment.status === 'fail'" class="w-full rounded-xl border border-red-200 bg-red-50 p-4">
      <p class="text-sm font-medium text-red-700 mb-2">安全運転判定: 不合格</p>
      <ul class="text-sm text-red-600 space-y-1">
        <li v-for="item in safetyJudgment.failed_items" :key="item" class="flex items-center gap-2">
          <span class="text-red-500">&#x2717;</span>
          {{ failItemLabels[item] || item }}
        </li>
      </ul>
    </div>

    <!-- その他の理由 -->
    <div v-else-if="reason" class="w-full rounded-xl border border-red-200 bg-red-50 p-4">
      <p class="text-sm text-red-700">{{ reason }}</p>
    </div>

    <div v-if="showChoice" data-testid="vitals-choice" class="w-full flex flex-col gap-3">
      <p class="text-sm text-gray-700 font-medium text-center">体温・血圧が平時の範囲外のため点呼を中断しました。どちらかを選んでください</p>
      <button
        data-testid="vitals-escalate-remote"
        class="w-full py-5 bg-blue-600 text-white rounded-xl text-lg font-bold hover:bg-blue-700 transition-colors disabled:opacity-50"
        :disabled="escalating"
        @click="emit('escalateRemote')"
      >
        遠隔点呼へ移行
      </button>
      <button
        data-testid="vitals-wait-manager"
        class="w-full py-5 bg-white border-2 border-amber-400 text-amber-800 rounded-xl text-lg font-bold hover:bg-amber-50 transition-colors disabled:opacity-50"
        :disabled="escalating"
        @click="chosenWait = true"
      >
        中断 (運行管理者の確認を待つ)
      </button>
      <p v-if="escalateError" data-testid="vitals-escalate-error" class="text-sm text-red-600 text-center">{{ escalateError }}</p>
    </div>
    <div v-else-if="awaitingManagerResume" data-testid="vitals-awaiting-manager" class="w-full bg-amber-50 border border-amber-200 rounded-xl p-4 text-center">
      <p class="text-sm text-amber-700 font-medium">運行管理者の確認を待っています。再開されたら続きから点呼を続けます</p>
      <p class="mt-1 text-xs text-amber-700">再開されたら指静脈で本人確認をします。この画面のままお待ちください</p>
    </div>
    <div v-else class="w-full bg-amber-50 border border-amber-200 rounded-xl p-4 text-center">
      <p class="text-sm text-amber-700 font-medium">運行管理者に連絡してください</p>
    </div>

    <button
      class="w-full py-3 bg-gray-200 text-gray-700 rounded-xl font-medium hover:bg-gray-300 transition-colors"
      @click="emit('reset')"
    >
      最初に戻る
    </button>
  </div>
</template>
