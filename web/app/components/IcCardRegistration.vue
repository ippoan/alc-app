<script setup lang="ts">
/**
 * ハンバーガーの「ICカードの登録」。運行者が自分の IC カード (社員証など) を、ログインなしでキオスクから登録する。
 *
 * **免許証をかざす → 顔認証 (1:1) → IC カードをかざす → 登録** の順。登録先は免許証と顔で確かめた本人だけで、
 * 人を選ぶ欄は無い (別の人に付けられない)。社員番号での特定・指静脈・顔認証の省略も用意しない。
 *
 * IC カードの受け口は 2 つ: USB の機体の `EVT TIMECARD` (`useUsbHub().nfc`) と、NFC ブリッジの素の読み取り (`NfcStatus`)。
 * この画面を出している間は、かざしたカードを打刻にしない (`pages/index.vue` が `useHubTimecardPunch` を止める)。
 * **カードの番号は画面にもログにも出さない。**
 */
import type { ApiEmployee, FaceAuthResult, NfcReadEvent, NfcReadSource } from '~/types'
import { createTimecardCard, getEmployeeByNfcId, lookupEmployeeByCard } from '~/utils/api'
import { checkFaceApproval } from '~/utils/face-approval'
import { employeeLookupFailureMessage, employeeNotFoundByNfc, failureStatus } from '~/utils/employee-lookup-messages'
import { useStepLog } from '~/utils/page-log'
import { cardEventLookupId } from '~/composables/useAlarmDevice'

withDefaults(defineProps<{
  /** 閉じるボタンの文言 (開いた画面に戻る) */
  closeLabel?: string
}>(), { closeLabel: '通常点呼に戻る' })
const emit = defineEmits<{ close: [] }>()

/** 顔認証の後、IC カードを待つ上限。離れた後に次の人のカードが前の人に付かないように最初へ戻す */
const CARD_WAIT_MS = 60_000

const step = ref<'license' | 'face' | 'card' | 'done'>('license')
useStepLog('card_register', step)

const employee = ref<ApiEmployee | null>(null)
const busy = ref(false)
const error = ref<string | null>(null)
/** 登録済みだった (このカードは前からこの人のもの) */
const alreadyMine = ref(false)

let cardTimer: ReturnType<typeof setTimeout> | undefined

function reset(message: string | null = null) {
  clearTimeout(cardTimer)
  step.value = 'license'
  employee.value = null
  alreadyMine.value = false
  error.value = message
}

async function onLicenseStepRead(nfcId: string, _expiry?: Date, _source?: NfcReadSource, cardType?: NfcReadEvent['card_type']) {
  if (busy.value) return
  if (cardType !== 'driver_license') {
    error.value = '先に運転免許証をタッチしてください'
    return
  }
  busy.value = true
  error.value = null
  try {
    const found = await getEmployeeByNfcId(nfcId, 'default')
    const approval = checkFaceApproval(found)
    if (approval.kind === 'require_face') {
      employee.value = found
      step.value = 'face'
    }
    else {
      error.value = `${approval.message}。顔が登録・承認されてから、もう一度行ってください`
    }
  }
  catch (e) {
    error.value = employeeLookupFailureMessage(e, employeeNotFoundByNfc(nfcId))
  }
  finally {
    busy.value = false
  }
}

function onFaceVerified(_result: FaceAuthResult) {
  error.value = null
  step.value = 'card'
  cardTimer = setTimeout(() => reset('時間が過ぎたので最初に戻りました。もう一度、免許証からやり直してください'), CARD_WAIT_MS)
}

/** 409 のとき、カードの持ち主が本人かを確かめる (ほかの人の名前は出さない) */
async function isMine(cardId: string, employeeId: string): Promise<boolean> {
  try {
    return (await lookupEmployeeByCard(cardId, 'default')).id === employeeId
  }
  catch {
    return false
  }
}

async function registerCard(cardId: string) {
  if (step.value !== 'card' || busy.value) return
  const employeeId = employee.value!.id
  clearTimeout(cardTimer)
  busy.value = true
  error.value = null
  try {
    await createTimecardCard({ employee_id: employeeId, card_id: cardId })
    step.value = 'done'
  }
  catch (e) {
    if (failureStatus(e) !== 409) {
      reset('登録できませんでした。通信を確かめて、もう一度免許証からやり直してください')
    }
    else if (await isMine(cardId, employeeId)) {
      alreadyMine.value = true
      step.value = 'done'
    }
    else {
      reset('このカードは登録済みです。運行管理者に確認してください')
    }
  }
  finally {
    busy.value = false
  }
}

/** NFC ブリッジの読み取り。免許証は IC カードとして登録しない */
function onCardStepRead(id: string, _expiry?: Date, _source?: NfcReadSource, cardType?: NfcReadEvent['card_type']) {
  if (cardType === 'driver_license') {
    error.value = '免許証ではなく、登録する IC カードをタッチしてください'
    return
  }
  void registerCard(id)
}

/** USB の機体の読み取り。免許証の行 (`NFC_LICENSE`・`card_kind=license`) は採らない */
const offCard = useUsbHub().nfc.onEvent((name, args) => {
  if (name !== 'TIMECARD') return
  const cardId = cardEventLookupId(name, args)
  if (cardId) void registerCard(cardId)
})
onUnmounted(() => {
  offCard()
  clearTimeout(cardTimer)
})
</script>

<template>
  <div class="bg-white rounded-2xl p-4 shadow-sm" data-testid="ic-card-registration">
    <h2 class="text-lg font-semibold text-gray-700 mb-2">ICカードの登録</h2>
    <p v-if="employee" data-testid="ic-card-name" class="text-lg font-bold text-gray-900 mb-2">{{ employee.name }}さん</p>

    <!-- 1: 免許証 -->
    <div v-if="step === 'license'" data-testid="ic-card-license">
      <p class="mb-3 text-gray-700">運転免許証をタッチしてください。次に顔認証をします</p>
      <NfcStatus license-only compact @read="onLicenseStepRead" />
      <p v-if="busy" class="mt-3 text-sm text-gray-500">確認中...</p>
    </div>

    <!-- 2: 顔認証 -->
    <FaceIdentityOption
      v-else-if="step === 'face'"
      :employee="employee!"
      :log-context="{ screen: 'kiosk' }"
      auto
      label="顔認証をする"
      back-label="最初に戻る"
      failure-hint="もう一度お試しください"
      @verified="onFaceVerified"
      @back="reset()"
    />

    <!-- 3: IC カード -->
    <div v-else-if="step === 'card'" data-testid="ic-card-touch">
      <p class="mb-3 text-xl font-bold text-gray-900">登録する IC カードをタッチしてください</p>
      <NfcStatus compact @read="onCardStepRead" />
      <p v-if="busy" class="mt-3 text-sm text-gray-500">登録中...</p>
    </div>

    <!-- 4: 登録できた -->
    <div v-else data-testid="ic-card-done" class="text-center">
      <p class="text-green-700 font-medium">
        {{ alreadyMine ? 'このカードはすでに登録されています' : 'ICカードを登録しました' }}
      </p>
      <button
        data-testid="ic-card-next"
        class="w-full mt-6 px-4 py-3 bg-blue-600 text-white rounded-xl font-medium hover:bg-blue-700 transition-colors"
        @click="reset()"
      >
        続けて登録する
      </button>
    </div>

    <p v-if="error" data-testid="ic-card-error" class="mt-3 text-sm text-red-600">{{ error }}</p>

    <button
      :disabled="busy"
      data-testid="ic-card-close"
      class="w-full mt-4 px-4 py-2 bg-gray-200 text-gray-700 rounded-xl text-sm font-medium hover:bg-gray-300 disabled:opacity-50 transition-colors"
      @click="emit('close')"
    >
      {{ closeLabel }}
    </button>
  </div>
</template>
