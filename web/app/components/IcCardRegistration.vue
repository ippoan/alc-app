<script setup lang="ts">
/**
 * ハンバーガーの「ICカードの登録」と「携帯の登録」(`kind`)。運行者が自分の IC カード (社員証など) か携帯を、
 * ログインなしでキオスクから登録する。
 *
 * **免許証をかざす → 顔認証 (1:1) → IC カードをかざす (携帯は Chrome から社員アプリへ渡す) → 登録** の順。登録先は免許証と顔で確かめた本人だけで、
 * 人を選ぶ欄は無い (別の人に付けられない)。指静脈・顔認証の省略は用意しない。
 *
 * **携帯だけは、免許証の代わりに登録済みの IC カード (今の社員証) か社員番号でも始められる** (ユーザーの決定 2026-12-24。
 * 免許証を持たない人・手元に無い人のため)。どれで始めても、承認済みの顔での顔認証は必ず通す。IC カードの登録は免許証だけ
 *
 * IC カードの受け口は 2 つ: USB の機体の `EVT TIMECARD` (`useUsbHub().nfc`) と、NFC ブリッジの素の読み取り (`NfcStatus`)。
 * この画面を出している間は、かざしたカードを打刻にしない (`pages/index.vue` が `useHubTimecardPunch` を止める)。
 * **カードの番号は画面にもログにも出さない。**
 *
 * 携帯 (Refs ippoan/alc-app#1250) は `utils/phone-credential.ts`。Chrome の QR を本人の携帯で読み、携帯がこの PC の近くに
 * あることを Chrome が Bluetooth で確かめる。Chrome の画面はボタンを押した直後にしか出せない。
 * 登録できたら、携帯に聞ける読み取り機の端末では、その場でかざして確かめる (`usePhoneRegisterCheck`)
 */
import type { ApiEmployee, FaceAuthResult, NfcReadEvent, NfcReadSource } from '~/types'
import { createEmployeePhoneCode, createTimecardCard, getEmployeeByCode, getEmployeeByNfcId, lookupEmployeeByCard } from '~/utils/api'
import { checkFaceApproval } from '~/utils/face-approval'
import { employeeLookupFailureMessage, employeeNotFoundByCode, employeeNotFoundByNfc, failureStatus } from '~/utils/employee-lookup-messages'
import { useStepLog } from '~/utils/page-log'
import { canIssuePhoneCredential, issuePhoneCredential } from '~/utils/phone-credential'
import { hasHceCap } from '~/utils/device-line'
import { cardEventLookupId } from '~/composables/useAlarmDevice'
import type { PhoneCheckResult } from '~/composables/usePhoneRegisterCheck'

const props = withDefaults(defineProps<{
  /** 閉じるボタンの文言 (開いた画面に戻る) */
  closeLabel?: string
  /** 登録する物 */
  kind?: 'card' | 'phone'
}>(), { closeLabel: '通常点呼に戻る', kind: 'card' })
const emit = defineEmits<{ close: [] }>()

/** Chrome の画面で携帯を待つ上限 */
const PHONE_WAIT_MS = 180_000
/** 顔認証の後、IC カード (携帯はボタン) を待つ上限。離れた後に次の人のカードが前の人に付かないように最初へ戻す */
const CARD_WAIT_MS = 60_000

const step = ref<'license' | 'face' | 'card' | 'check' | 'done'>('license')
useStepLog(props.kind === 'phone' ? 'phone_register' : 'card_register', step)

const employee = ref<ApiEmployee | null>(null)
/** 打った社員番号 (携帯だけ) */
const code = ref('')
const busy = ref(false)
const error = ref<string | null>(null)
/** 登録済みだった (このカードは前からこの人のもの) */
const alreadyMine = ref(false)

/** 携帯を確かめた結果 (まだ・確かめずに終えたら null) */
const checked = ref<PhoneCheckResult | null>(null)

let cardTimer: ReturnType<typeof setTimeout> | undefined

function reset(message: string | null = null) {
  clearTimeout(cardTimer)
  step.value = 'license'
  employee.value = null
  code.value = ''
  alreadyMine.value = false
  checked.value = null
  error.value = message
}

async function onLicenseStepRead(nfcId: string, _expiry?: Date, _source?: NfcReadSource, cardType?: NfcReadEvent['card_type']) {
  if (cardType === 'driver_license') return identify(() => getEmployeeByNfcId(nfcId, 'default'), employeeNotFoundByNfc(nfcId))
  if (props.kind === 'phone') return identifyByCard(nfcId)
  if (!busy.value) error.value = '先に運転免許証をタッチしてください'
}

/** 携帯だけ: 登録済みの IC カード (今の社員証) で始める */
function identifyByCard(cardId: string) {
  return identify(() => lookupEmployeeByCard(cardId, 'default'), 'このカードは登録されていません。免許証をタッチするか、社員番号を入力してください')
}

/** 携帯だけ: 社員番号で始める */
function identifyByCode(typed: string) {
  return identify(() => getEmployeeByCode(typed), employeeNotFoundByCode(typed))
}

/** 人を決めて、顔認証へ進む (顔が承認済みの人だけ) */
async function identify(find: () => Promise<ApiEmployee>, notFound: string) {
  if (busy.value) return
  busy.value = true
  error.value = null
  try {
    const found = await find()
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
    error.value = employeeLookupFailureMessage(e, notFound)
  }
  finally {
    busy.value = false
  }
}

function onFaceVerified(_result: FaceAuthResult) {
  error.value = null
  step.value = 'card'
  waitForTouch()
}

function waitForTouch() {
  cardTimer = setTimeout(() => reset(`時間が過ぎたので最初に戻りました。もう一度、${props.kind === 'phone' ? '最初' : '免許証'}からやり直してください`), CARD_WAIT_MS)
}

// --- 携帯 ---
const canIssue = canIssuePhoneCredential()
let issuing: AbortController | null = null

async function registerPhone() {
  clearTimeout(cardTimer)
  busy.value = true
  error.value = null
  const current = issuing = new AbortController()
  const limit = setTimeout(() => current.abort(), PHONE_WAIT_MS)
  try {
    const { code } = await createEmployeePhoneCode(employee.value!.id)
    if (await issuePhoneCredential(code, current.signal)) {
      startCheck()
      return
    }
    error.value = '携帯からの返事が届きませんでした。社員アプリに「社員証」と出ていれば、登録は済んでいます。出ていなければ、携帯の Bluetooth をオンにしてこの PC のそばに置き、もう一度押してください'
  }
  catch (e) {
    error.value = failureStatus(e) === 404
      ? '在籍していない人の携帯は登録できません'
      : '登録を始められませんでした。通信を確かめて、もう一度押してください'
  }
  finally {
    clearTimeout(limit)
    busy.value = false
    // 閉じた後に、最初へ戻す待ちを始めない
    if (step.value === 'card' && issuing) waitForTouch()
  }
}

// --- 携帯の確認 ---
const vein = useVeinSerial()
const { checking, message: checkMessage } = usePhoneRegisterCheck(
  () => step.value === 'check',
  () => employee.value!.id,
  finishCheck,
)

const CHECK_RESULT: Record<PhoneCheckResult, string> = {
  none: '社員証として読めました。Suica などは付いていませんでした',
  ignored: '社員証として読めました。一緒に読めた Suica などは、次から無視します',
  own: '社員証として読めました。一緒に読めたカードは、本人の IC カードとして登録済みです',
}

/** 登録は済んでいるので、かざさずに離れたら確かめずに終える */
function startCheck() {
  if (!hasHceCap(vein.deviceInfo.value)) return finishCheck(null)
  step.value = 'check'
  cardTimer = setTimeout(finishCheck, CARD_WAIT_MS, null)
}

function finishCheck(result: PhoneCheckResult | null) {
  clearTimeout(cardTimer)
  checked.value = result
  step.value = 'done'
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
  if (props.kind !== 'card' || step.value !== 'card' || busy.value) return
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
  if (!cardId) return
  if (props.kind === 'phone' && step.value === 'license') void identifyByCard(cardId)
  else void registerCard(cardId)
})
onUnmounted(() => {
  offCard()
  clearTimeout(cardTimer)
  issuing?.abort()
  issuing = null
})
</script>

<template>
  <div class="bg-white rounded-2xl p-4 shadow-sm" data-testid="ic-card-registration">
    <h2 class="text-lg font-semibold text-gray-700 mb-2">{{ kind === 'phone' ? '携帯の登録' : 'ICカードの登録' }}</h2>
    <p v-if="employee" data-testid="ic-card-name" class="text-lg font-bold text-gray-900 mb-2">{{ employee.name }}さん</p>

    <!-- 1: 免許証 (携帯は、社員証か社員番号でもよい) -->
    <div v-if="step === 'license'" data-testid="ic-card-license">
      <p class="mb-3 text-gray-700">{{ kind === 'phone' ? '運転免許証か社員証をタッチするか、社員番号を入力してください' : '運転免許証をタッチしてください' }}。次に顔認証をします</p>
      <NfcStatus :license-only="kind !== 'phone'" compact @read="onLicenseStepRead" />
      <EmployeeCodePicker v-if="kind === 'phone'" v-model="code" class="mt-3" @pick="identifyByCode($event.code!)" @submit="identifyByCode" />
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

    <!-- 3: 携帯 -->
    <div v-else-if="step === 'card' && kind === 'phone'" data-testid="phone-register">
      <ol class="mb-3 list-decimal pl-5 space-y-1 text-gray-700">
        <li>携帯の Bluetooth をオンにして、この PC のそばに置く</li>
        <li>下のボタンを押す。QR が出る</li>
        <li>携帯で「社員アプリ」を開き、「登録用カメラ起動」で読む</li>
        <li>携帯で「社員アプリ」を選ぶ</li>
      </ol>
      <button
        data-testid="phone-register-start"
        :disabled="busy || !canIssue"
        class="w-full px-4 py-4 bg-blue-600 text-white rounded-xl text-lg font-bold hover:bg-blue-700 disabled:opacity-50 transition-colors"
        @click="registerPhone"
      >
        {{ busy ? '携帯を待っています...' : '携帯を登録する' }}
      </button>
      <p v-if="!canIssue" data-testid="phone-register-unsupported" class="mt-2 text-sm text-red-600">この PC の Chrome では登録できません。Chrome を最新にしてください</p>
    </div>

    <!-- 3: IC カード -->
    <div v-else-if="step === 'card'" data-testid="ic-card-touch">
      <p class="mb-3 text-xl font-bold text-gray-900">登録する IC カードをタッチしてください</p>
      <NfcStatus compact @read="onCardStepRead" />
      <p v-if="busy" class="mt-3 text-sm text-gray-500">登録中...</p>
    </div>

    <!-- 4: 携帯をかざして確かめる -->
    <div v-else-if="step === 'check'" data-testid="phone-check">
      <p class="mb-1 text-green-700 font-medium">携帯を登録しました</p>
      <p class="mb-3 text-xl font-bold text-gray-900">続けて、携帯を読み取り機にかざしてください</p>
      <p class="mb-3 text-sm text-gray-600">社員証として読めるかを確かめます。携帯の中の Suica なども一緒に見つけて、次から無視します。打刻は残りません</p>
      <p data-testid="phone-check-no-nfc" class="mb-3 text-sm text-gray-600">NFC の無い携帯はかざせません。「確かめずに終える」を押してください (登録は済んでいます)</p>
      <p v-if="checking" data-testid="phone-check-busy" class="text-sm text-gray-500">確かめています。携帯はそのまま置いてください...</p>
      <p v-else-if="checkMessage" data-testid="phone-check-message" class="text-sm text-red-600">{{ checkMessage }}</p>
      <button
        data-testid="phone-check-skip"
        class="w-full mt-4 px-4 py-2 border border-gray-300 text-gray-700 rounded-xl text-sm font-medium hover:bg-gray-50 transition-colors"
        @click="finishCheck(null)"
      >
        確かめずに終える
      </button>
    </div>

    <!-- 5: 登録できた -->
    <div v-else data-testid="ic-card-done" class="text-center">
      <p class="text-green-700 font-medium">
        {{ alreadyMine ? 'このカードはすでに登録されています' : kind === 'phone' ? '携帯を登録しました' : 'ICカードを登録しました' }}
      </p>
      <p v-if="checked" data-testid="phone-check-result" class="mt-2 text-sm text-gray-700">{{ CHECK_RESULT[checked] }}</p>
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
