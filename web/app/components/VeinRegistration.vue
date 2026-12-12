<script setup lang="ts">
import { getEmployeeByCode, getEmployeeByNfcId } from '~/utils/api'
import { employeeNotFoundByCode, employeeNotFoundByNfc, employeeLookupFailureMessage } from '~/utils/employee-lookup-messages'
import { VEIN_BRIGHTNESS_TEXT } from '~/composables/useVeinEnroll'
import { veinEnrollCompareText, VEIN_ENROLL_CONFIRM_STREAK } from '~/utils/vein-enroll-score'

/**
 * 血圧測定タブの指静脈登録 (Refs ippoan/vein-match#20)。
 *
 * **カードをかざす (または社員番号を打つ) → 指を 2 回読ませる → 登録** だけを行う。
 * 乗務員の特定は NFC か画面のキーパッドの社員番号 (測定台の端末は乗務員の一覧を引けない)。
 * 番号では他人の指を登録できてしまうので、登録は管理者が承認するまで照合に使われない
 * (承認は乗務員一覧、Refs ippoan/alc-app#436)。読み取りと保存の手順は顔登録画面と同じ
 * `useVeinEnroll` の 1 か所。
 *
 * 入口は BloodPressureMeasurement が Vein Station の接続中だけ出す。カード・社員番号で決まった人に
 * 指静脈の記録が無かったときも、その人 (`employee`) でここを開く。
 *
 * 人が決まったら、指を読ませる前に毎回同意の画面 (`BiometricConsent`) を出す。同意しなければ登録せず人の特定に戻る。
 */

const props = withDefaults(defineProps<{
  /** 本人が先に決まっているとき (血圧測定でカード・社員番号の後、指静脈の記録が無かった人)。特定の段を飛ばす */
  employee?: { id: string; name: string } | null
  /** 運行管理者の画面から開いたとき `'manager-device'` (送信を席の鍵で通す)。省略は今までどおり */
  scope?: 'manager-device'
  /** 閉じるボタンの文言 (開いた画面に戻る) */
  closeLabel?: string
}>(), { employee: null, scope: undefined, closeLabel: '血圧測定に戻る' })
const emit = defineEmits<{ close: [] }>()

const vein = useVeinEnroll({ scope: props.scope })
const employeeId = ref(props.employee?.id ?? '')
const employeeName = ref(props.employee?.name ?? '')

/** 登録の直後に試した照合の結果 (`ok` = 登録した本人と一致)。打刻・点呼には使わない */
const tryResult = ref<{ ok: boolean; text: string } | null>(null)
/** 「照合を試す」を押してから終わるまで (同期を待つ間も含む) */
const trying = ref(false)

/**
 * 登録の直後に、点呼と同じ照合をその場で 1 回試す (Refs ippoan/alc-app#738)。カード無しの 1:N で、
 * 指だけで当たるかを見る。結果を出すだけで、打刻・点呼・画面の遷移はしない (`onEmployee` は常に null)。
 * 指を置いただけでは始めない (`isIdle` は常に偽。ボタンを押したときだけ)
 */
const tryVein = useVeinEmployeeIdentify({
  scope: props.scope,
  label: 'enroll-try',
  isIdle: () => false,
  missMessage: '一致する人がいませんでした。指を置き直してもう一度試してください',
  pendingMessage: tryPendingMessage,
  onStart: () => { tryResult.value = null },
  onEmployee: (emp, via) => showTry(emp.id, emp.name, via, false),
  // 承認待ちの記録で当たったとき: 今登録した本人なら試しの結果として出す (点呼・打刻の判定は承認待ちのまま変えない)。
  // モジュールの記録は消さない — 登録の場で撮った記録は消すと戻せず、承認後もそのまま使う (Refs ippoan/alc-app#738)
  // 別の人の承認待ちは今までどおり理由として出す
  onPending: (id, name, via) => id === employeeId.value ? showTry(id, name ?? 'この人', via, true) : tryPendingMessage(name),
})

function tryPendingMessage(name: string | null): string {
  return `${name ?? 'この人'}さんの記録は、まだ承認待ちです。承認されると照合に使えます`
}

function showTry(id: string, name: string, via: 'FV' | 'FP' | null, pending: boolean): null {
  const layer = via === 'FV' ? '(静脈)' : via === 'FP' ? '(指紋互換)' : ''
  const note = pending ? '(承認待ちのまま試しました。点呼で使えるのは承認の後です)' : ''
  tryResult.value = id === employeeId.value
    ? { ok: true, text: `${name}さんとして照合できました${layer}${note}` }
    : { ok: false, text: `別の人(${name}さん)と一致しました` }
  return null
}

async function tryIdentify() {
  trying.value = true
  // 今登録した記録を照合の写しに入れてから試す
  await tryVein.sync()
  await tryVein.identify()
  trying.value = false
}

function clearTry() {
  tryResult.value = null
  tryVein.error.value = null
}

// 登録・照合の読み取りの間は「機体を使用中」と申告する — 指静脈端末のファームの更新をその間は始めない
// (運行管理者席の 1 台指定の更新。Refs ippoan/alc-app-s3#352)
useKioskScreen().declareDeviceBusy(() => vein.registering.value || trying.value)
const lookupError = ref<string | null>(null)

async function lookup(find: () => Promise<{ id: string; name: string }>, notFound: string) {
  lookupError.value = null
  try {
    const emp = await find()
    employeeId.value = emp.id
    employeeName.value = emp.name
  } catch (e) {
    lookupError.value = employeeLookupFailureMessage(e, notFound)
  }
}

function onNfcRead(nfcId: string) {
  return lookup(() => getEmployeeByNfcId(nfcId, props.scope), employeeNotFoundByNfc(nfcId))
}

// 社員番号のキーパッド (`EmployeeCodeKeypad`) が打った番号
const code = ref('')

function submitCode() {
  const c = code.value
  return lookup(() => getEmployeeByCode(c, props.scope ?? 'bp-station'), employeeNotFoundByCode(c))
}

function next() {
  employeeId.value = ''
  employeeName.value = ''
  lookupError.value = null
  code.value = ''
  vein.reset()
  clearTry()
}
</script>

<template>
  <div class="bg-white rounded-2xl p-4 shadow-sm">
    <!-- 1 の段は見出しを NFC の状態と同じ行に置く (縦の短い画面でもキーパッドの「決定」まで収める) -->
    <h2 v-if="employeeId" class="text-lg font-semibold text-gray-700 mb-2">指静脈の登録</h2>

    <!-- 1: カードをかざす / 社員番号を打つ -->
    <template v-if="!employeeId">
      <!-- 縦の短い画面でもキーパッドの「決定」まで 1 画面に収まるよう、カードの枠は小さい方で出す -->
      <NfcStatus license-only compact @read="onNfcRead">
        <template #title>
          <h2 class="text-lg font-semibold text-gray-700 mr-auto">指静脈の登録</h2>
        </template>
      </NfcStatus>
      <div class="mt-2">
        <p class="text-sm text-gray-500 mb-1">カードが無いときは社員番号を入力</p>
        <EmployeeCodeKeypad v-model="code" @submit="submitCode" />
      </div>
      <p v-if="lookupError" class="mt-3 text-sm text-red-600">{{ lookupError }}</p>
    </template>

    <!-- 4: 登録できた -->
    <div v-else-if="vein.registered.value" class="text-center">
      <p class="text-lg font-bold text-gray-900 mb-2">{{ employeeName }}さん</p>
      <p class="text-green-700 font-medium">指静脈を登録しました</p>
      <p v-if="vein.outcome.value === 'auto_approved'" data-testid="vein-registered-auto" class="mt-1 text-sm text-green-700">
        登録済みの指と合ったので、この端末の分は自動で承認しました。すぐに使えます
      </p>
      <p v-else-if="vein.outcome.value === 'device_pending'" data-testid="vein-registered-device-pending" class="mt-1 text-sm text-amber-700">
        登録済みの指と合わなかったので、この端末の分だけ承認待ちです。ほかの端末では今までどおり使えます
      </p>
      <p v-else class="mt-1 text-sm text-gray-500">管理者の承認後に使えます</p>
      <p v-if="vein.baselineCompare.value" data-testid="vein-registered-baseline" class="mt-1 text-sm text-gray-600">{{ veinEnrollCompareText(vein.baselineCompare.value) }}</p>
      <button
        data-testid="vein-try"
        class="w-full mt-6 px-4 py-3 bg-white border border-blue-600 text-blue-700 rounded-xl font-medium hover:bg-blue-50 transition-colors disabled:border-gray-300 disabled:text-gray-400 disabled:cursor-not-allowed"
        :disabled="trying"
        @click="tryIdentify"
      >
        {{ trying ? (tryVein.again.value ? 'もう一度置いてください' : '指を置いてください…') : '照合を試す' }}
      </button>
      <p v-if="tryResult" data-testid="vein-try-result" class="mt-2 text-sm font-medium" :class="tryResult.ok ? 'text-green-700' : 'text-red-600'">
        {{ tryResult.text }}
      </p>
      <p v-if="tryVein.error.value" data-testid="vein-try-error" class="mt-2 text-sm text-red-600">{{ tryVein.error.value }}</p>
      <button
        class="w-full mt-3 px-4 py-3 bg-blue-600 text-white rounded-xl font-medium hover:bg-blue-700 transition-colors"
        @click="next"
      >
        次の人へ
      </button>
    </div>

    <!-- 2: 同意の画面 (登録のたびに) -->
    <BiometricConsent
      v-else-if="!vein.consented.value"
      :name="employeeName"
      @agree="vein.agreeConsent()"
      @decline="next"
    />

    <!-- 3: 指を読ませる -->
    <template v-else>
      <p class="text-lg font-bold text-gray-900 mb-2">{{ employeeName }}さん</p>
      <button
        class="w-full px-4 py-3 bg-blue-600 text-white rounded-xl font-medium hover:bg-blue-700 transition-colors disabled:bg-gray-300 disabled:cursor-not-allowed"
        :disabled="!!vein.disabledReason.value || vein.registering.value"
        @click="vein.enroll(employeeId)"
      >
        {{ vein.registering.value ? '指静脈を読み取り中... (端末の案内に従ってください)' : '指静脈を登録' }}
      </button>
      <button
        v-if="vein.strictEnroll.value && !vein.registering.value"
        data-testid="vein-enroll-loose"
        class="w-full mt-2 px-4 py-2 text-sm text-blue-700 hover:underline disabled:text-gray-400"
        :disabled="!!vein.disabledReason.value"
        @click="vein.enroll(employeeId, { loose: true })"
      >
        登録できないときは、照合の厳しさ 1 で登録する
      </button>
      <p v-if="vein.disabledReason.value && !vein.registering.value" class="mt-2 text-sm text-gray-500 text-center">
        {{ vein.disabledReason.value }}
      </p>
      <p v-if="vein.notice.value" class="mt-2 text-sm text-blue-700 text-center">{{ vein.notice.value }}</p>
      <p v-if="vein.confirmStreak.value !== null" data-testid="vein-confirm-streak" class="mt-1 text-sm font-medium text-gray-700 text-center">確かめ {{ vein.confirmStreak.value }}/{{ VEIN_ENROLL_CONFIRM_STREAK }}</p>
      <VeinEnrollStrictChoice v-if="vein.strictChoice.value" :choice="vein.strictChoice.value" @choose="vein.chooseStrict" />
      <!-- 直前の 1 回の撮影の明るさ (撮れなかった回も)。暗い・明るすぎるときは置き方の案内 -->
      <p
        v-if="vein.brightness.value"
        data-testid="vein-brightness"
        :class="['mt-2 text-sm text-center font-medium', vein.brightness.value.level === 'ok' ? 'text-green-700' : 'text-orange-600']"
      >
        明るさ {{ vein.brightness.value.gray }}: {{ VEIN_BRIGHTNESS_TEXT[vein.brightness.value.level] }}
      </p>
      <!-- 撮った枚ごとの判定 (○ = 本人の他の枚と合う / × = 抜いた / … = まだ決められない / 確認の撮影 = 6 枚の後の確かめの照合の撮影 (記録に入れない)) と、あと何枚か -->
      <!-- 1 枚 1 行だと縦の短い画面で下が隠れるので、短い行は横に並べる (長い × の行は 1 行を取る) -->
      <div v-if="vein.shots.value.length" data-testid="vein-shots" class="mt-2 text-sm">
        <ul class="flex flex-wrap gap-x-4 gap-y-0.5">
          <li
            v-for="shot in vein.shots.value"
            :key="shot.n"
            :data-testid="`vein-shot-${shot.n}`"
            :class="shot.state === 'ok' ? 'text-green-700' : shot.state === 'ng' ? 'text-red-600' : 'text-gray-500'"
          >
            {{ shot.n }} 枚目: {{ shot.state === 'ok' ? '○ 合っています' : shot.state === 'ng' ? (shot.reason === 'other' ? '× 他の人と似ています (使いません)' : '× 他の撮影と合いません (使いません)') : shot.state === 'check' ? '確認の撮影' : '… 判定待ち' }}
          </li>
        </ul>
        <p v-if="vein.remaining.value > 0" data-testid="vein-remaining" class="mt-1 font-medium text-gray-700">あと {{ vein.remaining.value }} 枚</p>
      </div>
      <p v-if="vein.error.value" class="mt-2 text-sm text-red-600 text-center whitespace-pre-line">{{ vein.error.value }}</p>
      <button
        v-if="!vein.registering.value"
        class="w-full mt-3 px-4 py-2 text-sm text-gray-600 hover:underline"
        @click="next"
      >
        別の人にする
      </button>
    </template>

    <button
      v-if="!vein.registering.value"
      class="w-full mt-4 px-4 py-2 bg-gray-200 text-gray-700 rounded-xl text-sm font-medium hover:bg-gray-300 transition-colors"
      @click="emit('close')"
    >
      {{ closeLabel }}
    </button>
  </div>
</template>
