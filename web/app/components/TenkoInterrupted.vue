<script setup lang="ts">
import type { SafetyJudgment } from '~/types'

const props = defineProps<{
  employeeName: string
  reason?: string
  safetyJudgment?: SafetyJudgment | null
  /**
   * 体温・血圧が平時の範囲外で中断した (Refs ippoan/alc-app#676)。「遠隔点呼へ移行」と「中断」の 2 択を出し、
   * {@link VITALS_CHOICE_S} 秒で機器が「中断」に進める (本人のボタンは早めるだけ)。「中断」ならキオスクはそこで終わる
   * (`ended` と同じ案内を出して最初の画面へ戻る)
   */
  awaitingManagerResume?: boolean
  /**
   * 中断したらキオスクを終わらせる (Refs yhonda-ohishi-alc/alc-app#676)。運行管理者の再開は待たず、「もう一度免許証から
   * 始めて『続きから再開』を選ぶ」案内と「最初の画面に戻る」を出し、押さなくても {@link ENDED_RESET_S} 秒で戻る
   */
  ended?: boolean
  /**
   * 再開しない中断 (企業設定が ③ 中止。Refs yhonda-ohishi-alc/alc-app#676)。終わりの案内を「続きから再開」でなく
   * 「中止しました。運行管理者に連絡してください」にする
   */
  noResume?: boolean
  /** 「遠隔点呼へ移行」を送っている間 */
  escalating?: boolean
  /** 「遠隔点呼へ移行」を送れなかったときの文言 (赤字 1 行) */
  escalateError?: string | null
}>()

const emit = defineEmits<{
  reset: []
  escalateRemote: []
}>()

/** 「中断」に進んで 2 択を閉じたか (ボタンか数え下げの 0) */
const chosenWait = ref(false)
const showChoice = computed(() => props.awaitingManagerResume && !chosenWait.value)
/** 終わりの案内を出しているか (2 択で「中断」を選んだ後も含む) */
const showEnded = computed(() => !showChoice.value && (props.ended || (props.awaitingManagerResume && chosenWait.value)))

/**
 * 2 択を出してから機器が「中断」に進めるまでの秒数 (Refs yhonda-ohishi-alc/alc-app#676)。中断は機器の判断
 * (体温・血圧の許容外) だけにし、本人の「中断」ボタンはこれを待たずに早めるだけ
 */
const VITALS_CHOICE_S = 10
/** 「中断」に進むまでの残り秒数。数えていなければ null */
const choiceLeft = ref<number | null>(null)
let choiceTimer: ReturnType<typeof setInterval> | null = null
function stopChoiceTimer() {
  if (choiceTimer !== null) clearInterval(choiceTimer)
  choiceTimer = null
  choiceLeft.value = null
}
function startChoiceTimer() {
  stopChoiceTimer()
  choiceLeft.value = VITALS_CHOICE_S
  choiceTimer = setInterval(() => {
    // 「遠隔点呼へ移行」を送っている間は数えない
    if (props.escalating) return
    choiceLeft.value = choiceLeft.value! - 1
    if (choiceLeft.value <= 0) {
      stopChoiceTimer()
      chosenWait.value = true
    }
  }, 1000)
}
watch(showChoice, (shown) => {
  if (shown) startChoiceTimer()
  else stopChoiceTimer()
}, { immediate: true })
// 「遠隔点呼へ移行」を送れなかったら、選び直せるように数え直す
watch(() => props.escalateError, (err) => {
  if (err && showChoice.value) startChoiceTimer()
})
// 画面を離れたら止める
onBeforeUnmount(stopChoiceTimer)

/** 終わりの案内から最初の画面へ自動で戻るまでの秒数 */
const ENDED_RESET_S = 15
/** 最初の画面へ戻るまでの残り秒数。数えていなければ null */
const resetLeft = ref<number | null>(null)
let resetTimer: ReturnType<typeof setInterval> | null = null
function stopResetTimer() {
  if (resetTimer !== null) clearInterval(resetTimer)
  resetTimer = null
  resetLeft.value = null
}
watch(showEnded, (shown) => {
  stopResetTimer()
  if (!shown) return
  resetLeft.value = ENDED_RESET_S
  resetTimer = setInterval(() => {
    resetLeft.value = resetLeft.value! - 1
    if (resetLeft.value <= 0) {
      stopResetTimer()
      emit('reset')
    }
  }, 1000)
}, { immediate: true })
// 画面を離れたら止める
onBeforeUnmount(stopResetTimer)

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
      <p class="text-sm text-gray-700 font-medium text-center">体温・血圧が平時の範囲外のため点呼を中断します。遠隔点呼へ移行する場合はボタンを押してください</p>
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
      <p v-if="choiceLeft !== null" data-testid="vitals-choice-countdown" class="text-sm text-gray-500 text-center">あと {{ choiceLeft }} 秒で中断します</p>
      <p v-if="escalateError" data-testid="vitals-escalate-error" class="text-sm text-red-600 text-center">{{ escalateError }}</p>
    </div>
    <div v-else-if="showEnded" data-testid="interrupt-ended" class="w-full bg-amber-50 border border-amber-200 rounded-xl p-4 text-center">
      <p v-if="noResume" data-testid="interrupt-ended-no-resume" class="text-sm text-amber-700 font-medium">点呼を中止しました。運行管理者に連絡してください</p>
      <p v-else class="text-sm text-amber-700 font-medium">点呼を中断しました。運行管理者が再開したら、もう一度免許証から始めて『続きから再開』を選んでください</p>
      <p v-if="resetLeft !== null" data-testid="interrupt-ended-countdown" class="mt-1 text-xs text-amber-700">{{ resetLeft }} 秒後に最初の画面に戻ります</p>
    </div>
    <div v-else class="w-full bg-amber-50 border border-amber-200 rounded-xl p-4 text-center">
      <p class="text-sm text-amber-700 font-medium">運行管理者に連絡してください</p>
    </div>

    <button
      data-testid="interrupt-reset"
      class="w-full py-3 bg-gray-200 text-gray-700 rounded-xl font-medium hover:bg-gray-300 transition-colors"
      @click="emit('reset')"
    >
      {{ showEnded ? '最初の画面に戻る' : '最初に戻る' }}
    </button>
  </div>
</template>
