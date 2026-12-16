<script setup lang="ts">
import { getBpCount, getEmployeeByCode, getEmployeeByNfcId, lookupEmployeeByCard } from '~/utils/api'
import { cardEventLookupId } from '~/composables/useAlarmDevice'
import { useStepLog } from '~/utils/page-log'
import { devTiming } from '~/utils/dev-timing'
import { employeeNotFoundByCode, employeeNotFoundByNfc, employeeLookupFailureMessage } from '~/utils/employee-lookup-messages'
import { VEIN_TEMPLATE_SYNC_INTERVAL_MS } from '~/utils/vein-identify'
import { VEIN_EXCLUDED_MESSAGE } from '~/composables/useVeinEmployeeIdentify'
import { restartVeinAndReload } from '~/utils/vein-restart'

/**
 * 血圧だけを測る端末の画面 (Refs ippoan/alc-app-s3#135)。
 *
 * 測る場所と点呼する場所を分けたいという要望から、**指を置く → 血圧を測る → 完了**だけを行う。
 * ここで測った値は「直近の血圧」として後から点呼が引き当てる (引き当て側は別 PR)。
 *
 * - **本人確認は指静脈。指静脈が一致しなければ測らない。** 点呼が測定台の血圧を引き当てるので、
 *   本人確認を生体認証に限る (自己点検表 業務前 七・八・十)。カード・社員番号で人を選んだ後だけ、
 *   「顔認証でやる」で顔認証 (1:1) でも確かめられる (Refs ippoan/alc-app#975)。Vein Station (指静脈読み取り端末) が
 *   つながっていないときは、つなぐよう案内するだけにする。手順は点呼キオスク (`TenkoKiosk`) と同じ (`useVeinEmployeeIdentify`)。
 *   - 指を置くだけ: モジュールの 1:N で特定する (モジュールに入っている人だけ)
 *   - カード・社員番号で先に人を決める: その人の記録をモジュールに用意して 1:1 で照合する
 *     (モジュールの人数の上限を超えても照合できる。Refs ippoan/alc-app-s3#352)。カード・社員番号は人を選ぶだけで、
 *     本人確認にはならない (指静脈が一致しなければ測定へ進まない)
 * - **点呼のセッションは作らない。** `useTenkoKiosk` も `saveMeasurement` も使わない —
 *   前者は点呼のセッションが前提の作りで、後者は `record_as_tenko: true` を固定で送る。
 *   保存は通常点呼と同じ `startMeasurement` → `updateMeasurement` の口を使い、
 *   `record_as_tenko` を**付けない**ので点呼の記録にはならない。
 * - 血圧計が使えない端末では案内だけを出す。判定は**生の `bpEnabled` ではなく
 *   `useBpUiEnabled()` の `bpUiState`** を見る (Refs ippoan/alc-app#353) —
 *   測定台は `devices` に行を持たず `deviceId` が構造的に空なので、サーバ設定
 *   (`devices.bp_enabled`) は**永久に false** で、直参照だと測定台が 1 台も測れない。
 *   `checking` (まだ署名を取りに行っていない) は**「使わない設定」に倒さず待つ** —
 *   倒すと起動直後に必ず詰まる。
 * - Vein Station がつながっているときだけ、最初の段に指静脈の登録 (`VeinRegistration`) への入口を出す
 *   (Refs ippoan/vein-match#20)。血圧計の有無とは関係しないので、血圧計が見つからない端末でも出す。
 * - 血圧を受けたらすぐ完了の段へ進み、保存は裏で行う。保存中は次の人へ進ませず、失敗したら完了の段でやり直せる (Refs ippoan/alc-app#436)
 * - 保存が済んだ完了の段は、結果の下に最初の画面 (指・カード・社員番号) も出し、{@link DONE_RETURN_SECONDS} 秒の
 *   カウントダウンで最初の画面へ戻る。「次の人へ」を押さなくても、次の人が指を置く・カードをかざすとそのまま進む
 */

/** 選んだ人に承認済みの指静脈が無い。登録へ促す (その人で登録画面を開くボタンを出す) */
const NO_RECORD_MESSAGE = 'この人の承認済みの指静脈の記録がありません。登録して運行管理者の承認を受けてください'

type BpStep = 'nfc' | 'measure' | 'done' | 'vein' | 'vein_list' | 'bp_ble' | 'vein_pending' | 'thermo_test' | 'vein_profile'

const { bpUiState } = useBpUiEnabled()
const { latestBloodPressure } = useBleGateway()
const veinSerial = useVeinSerial()
// 指静脈が FP の層でだけ当たったときの「この端末で撮り直す」の提案 (測定は止めない)
const refresh = useVeinRefreshSuggest({ scope: 'default', label: 'bp' })
// 照合の手順・接続・写しの同期・指の合図は点呼キオスクなどと共通 (useVeinEmployeeIdentify)
const vein = useVeinEmployeeIdentify({
  label: 'bp',
  missMessage: '照合できませんでした。もう一度指を置いてください',
  pendingMessage: name => `${name ?? 'この人'}さんの指静脈は未承認です。下の「未承認の指静脈」から運行管理者が承認してください`,
  onEmployee: async (emp, via) => {
    // カード・社員番号で決めた人と違う指: 置き直させる
    if (expected.value && emp.id !== expected.value.id) {
      return `${expected.value.name}さんの指静脈と一致しません。本人の指を置いてください`
    }
    // 有効時間内の血圧が上限なら、測ってから保存で断られる前にここで止める (Refs ippoan/alc-app#676)。
    // 問い合わせの間は照合中 (`vein.busy`) のままなので、指を置き直しても次の照合は始まらない
    if (await bpLimitReached(emp.id)) return BP_LIMIT_MESSAGE
    proceedWithVeinEmployee(emp)
    refresh.offer(emp.id, via)
    return null
  },
  // 待機中 (最初の段で、指静脈の読み取りが走っていない) のときだけ
  // 撮り直しで指を足している間は受けない (登録で置くたびに合図が来て、ポートが登録の応答待ちのまま照合が失敗する)
  isIdle: () => (step.value === 'nfc' || doneSettled.value) && !vein.busy.value && employeeLookups.value === 0 && !refresh.adding.value,
  // カード・社員番号で人が決まっていれば、その人の記録だけをモジュールに用意して 1:1 で照合する
  expectedEmployeeId: () => expected.value?.id ?? null,
  noRecordMessage: NO_RECORD_MESSAGE,
  onStart: () => {
    refresh.clear()
    leaveDone()
  },
})
/** Vein Station が繋がっていて、指静脈で照合できる (つながっていなければ案内だけを出す) */
const veinReady = vein.ready

const step = ref<BpStep>('nfc')
// 段が変わるたびに `PC STEP bp.<段>` を端末ログへ (Refs ippoan/alc-app#813)
useStepLog('bp', step)
/** カード・社員番号で先に決めた人 (指静脈を 1:1 で照合する相手)。指だけの入口・次の人・やり直しで null */
const expected = ref<{ id: string; name: string; face_approval_status?: string } | null>(null)
/** カード・社員番号の照会の応答待ちの件数 (応答が返るまで `step` は動かない) */
const employeeLookups = ref(0)
/** カード・社員番号の照会の失敗 */
const error = ref<string | null>(null)
// ファームの更新を始めてよいかの材料 (Refs ippoan/alc-app#403)。最初の段でなければ機体を使用中。
// 指静脈を読んでいる間も使用中 (段は `nfc` のまま)
useKioskScreen().declareDeviceBusy(() => step.value !== 'nfc' || vein.busy.value)
// 本番 flip 後の新版への載せ替えを、指を待つこの画面でも許す (Refs ippoan/alc-app#387)。
// 測定台は指を待って開いたままになるので、申告しないと古い版を永久に掴み続ける。
// 指静脈の照合中は段が `nfc` でも下ろす (リロードすると指を置いたことが無かったことになる)
useKioskScreen().declareSafeToReload(
  () => step.value === 'nfc' && employeeLookups.value === 0 && !vein.busy.value,
)

// 次の人を待つ段に戻ったとき: 前回の同期から時間がたっていれば取り直す
watch(step, (s) => {
  devTiming('bp.step', { step: s })
  if (s === 'nfc') void vein.sync({ ifOlderThanMs: VEIN_TEMPLATE_SYNC_INTERVAL_MS })
})
const employeeId = ref('')
const employeeName = ref('')
const measureNotice = ref<string | null>(null)
const isSaving = ref(false)
const saveError = ref<string | null>(null)
/**
 * 有効時間内の血圧が上限 (最初 + 測り直し 1 回) に達して保存を断られた (worker が本文なしの 422)。
 * もう一度保存しても同じく断られるので「もう一度保存」は出さず、運行管理者への連絡を促す (Refs ippoan/alc-app#676)
 */
const saveLimited = ref(false)
/** 血圧の保存が上限で断られたときの案内 */
const BP_LIMIT_MESSAGE = '有効時間内の血圧の測定は 2 回までです。運行管理者に連絡してください'
const savedReading = ref<{ systolic: number; diastolic: number; pulse?: number } | null>(null)

/**
 * 静脈認証が通った乗務員が、有効時間内の血圧の上限に達しているか。問い合わせが落ちた (ネットワーク・5xx) ときは
 * 測定に進ませる (保存の 422 が保険として残る)
 */
async function bpLimitReached(employeeId: string): Promise<boolean> {
  try {
    return (await getBpCount(employeeId)).reached
  } catch {
    devTiming('bp.count.failed')
    return false
  }
}

/** 乗務員を控える */
function selectEmployee(emp: { id: string; name: string }) {
  employeeId.value = emp.id
  employeeName.value = emp.name
}

/**
 * カード・社員番号で人を決め、その人の指静脈を 1:1 で照合する (一致したら `onEmployee` から測定へ)。
 * 照合の結果を待たずに戻る (指を置くまで待つので)
 */
async function lookupEmployee(find: () => Promise<{ id: string; name: string; face_approval_status?: string }>, notFound: string) {
  leaveDone()
  error.value = null
  vein.error.value = null
  employeeLookups.value += 1
  try {
    const emp = await find()
    expected.value = { id: emp.id, name: emp.name, face_approval_status: emp.face_approval_status }
  }
  catch (e) {
    error.value = employeeLookupFailureMessage(e, notFound)
    return
  }
  finally {
    employeeLookups.value -= 1
  }
  await vein.identify()
}

function onNfcRead(nfcId: string) {
  return lookupEmployee(() => getEmployeeByNfcId(nfcId), employeeNotFoundByNfc(nfcId))
}

/** USB の機体で読んだ社員証が、打刻のカードの台帳に無かったとき */
const IC_CARD_NOT_REGISTERED = 'この社員証は登録されていません。管理者画面で社員証を登録してください'

// USB でつないだ機体 (Vein Base / Vein Station) で読んだ社員証の IC カード (`EVT TIMECARD`)。
// `NfcStatus` が受けるのは免許証の行だけなので、社員証はここで受け、打刻と同じカードの台帳で引く
// (キオスクの `useHubTimecardPunch` と同じ口)。免許証の行 (`NFC_LICENSE`) は `NfcStatus` に任せて二重にしない。
// 受けるのはカードの入口が出ている間 (`NfcStatus` と同じ。人を選んでいる間は出ない) で、照会中・照合中は受けない
const offHubCard = useUsbHub().nfc.onEvent((name, args) => {
  if (name !== 'TIMECARD') return
  const cardId = cardEventLookupId(name, args)
  if (!cardId) return
  if (!(step.value === 'nfc' || doneSettled.value) || expected.value !== null || employeeLookups.value > 0 || vein.busy.value) return
  void lookupEmployee(() => lookupEmployeeByCard(cardId, 'bp-station'), IC_CARD_NOT_REGISTERED)
})
onUnmounted(offHubCard)

// 社員番号のキーパッド (`EmployeeCodeKeypad`) が打った番号。カードを持っていないときの入口
const code = ref('')

function onCodeSubmit(c: string) {
  return lookupEmployee(() => getEmployeeByCode(c, 'bp-station'), employeeNotFoundByCode(c))
}

/**
 * カード・社員番号で選んだ人に、承認済みの指静脈が無かった・この端末で管理者に外されていた (登録へ促す。
 * 登録し直すと除外は外れる。Refs ippoan/alc-app#745)
 */
const needsRegistration = computed(() => expected.value !== null
  && (vein.error.value === NO_RECORD_MESSAGE || vein.error.value === VEIN_EXCLUDED_MESSAGE))
/** 登録画面を開く相手 (選んだ人。最初の段の入口から開くときは null = 登録画面で人を選ぶ) */
const registrationEmployee = ref<{ id: string; name: string } | null>(null)

/**
 * 指静脈で通った人の記録の一部を、管理者がこの端末で外していた (Refs ippoan/alc-app#745)。測定はそのまま進め、
 * その人で登録画面を開く入口を添える (登録し直すと案内は消える)
 */
function openReRegistration() {
  registrationEmployee.value = { id: employeeId.value, name: employeeName.value }
  vein.reRegister.value = null
  step.value = 'vein'
}

/** 選んだ人で登録画面を開く (カード・社員番号を打ち直させない) */
function openRegistrationForExpected() {
  registrationEmployee.value = expected.value
  clearExpected()
  step.value = 'vein'
}

/** カード・社員番号で決めた人を取り消す (別の人が指だけで始める) */
function clearExpected() {
  // 選んだ人の 1:1 の照合が指を待っていれば止める
  vein.cancel()
  expected.value = null
  code.value = ''
  vein.error.value = null
}

/**
 * 「顔認証でやる」で顔が一致した (カード・社員番号で選んだ人)。指静脈で通ったときと同じく、有効時間内の上限を見てから
 * 測定へ進む (Refs ippoan/alc-app#975)
 */
async function onFaceVerified(_result: unknown, emp: { id: string; name: string }) {
  // 顔で本人と確かめた: 同じ人の指静脈の 1:1 の照合が指を待っていれば止める (通った後に機体が指を待ち続けない)
  vein.cancel()
  if (await bpLimitReached(emp.id)) {
    vein.error.value = BP_LIMIT_MESSAGE
    return
  }
  proceedWithVeinEmployee(emp)
}

/** 指静脈で特定したら測定へ進む (Refs ippoan/alc-app#436)。指静脈が本人確認そのもの */
function proceedWithVeinEmployee(emp: { id: string; name: string }) {
  selectEmployee(emp)
  measureNotice.value = null
  step.value = 'measure'
}

/** 保存 1 件ぶん。`measurementId` は start が通った回に控え、やり直しは update から行う */
interface SaveJob {
  employeeId: string
  bp: NonNullable<typeof latestBloodPressure.value>
  measurementId: string | null
}
let saveJob: SaveJob | null = null

/**
 * 血圧を 1 件だけ保存する。`record_as_tenko` を送らないので点呼の記録は作られない。
 * アルコール値は無いので `alcohol_value` / `result_type` は触らない。
 * 段は動かさない (完了の段は値を受けた時点で出ている)。成功・失敗は `isSaving` / `saveError` で表す。
 */
async function save(job: SaveJob) {
  isSaving.value = true
  saveError.value = null
  saveLimited.value = false
  const t0 = Date.now()
  devTiming('bp.save.begin')
  try {
    if (!job.measurementId) {
      job.measurementId = (await startMeasurement(job.employeeId)).id
      devTiming('bp.save.start-done', { ms: Date.now() - t0 })
    }
    await updateMeasurement(job.measurementId, {
      status: 'completed',
      systolic: job.bp.systolic,
      diastolic: job.bp.diastolic,
      pulse: job.bp.pulse,
      medical_measured_at: job.bp.measuredAt.toISOString(),
    })
    devTiming('bp.save.update-done', { ms: Date.now() - t0 })
  } catch (e) {
    devTiming('bp.save.failed', { ms: Date.now() - t0 })
    if ((e as { status?: number } | null)?.status === 422) {
      saveLimited.value = true
      saveError.value = BP_LIMIT_MESSAGE
    }
    else {
      saveError.value = e instanceof Error ? e.message : '血圧の保存に失敗しました'
    }
  } finally {
    isSaving.value = false
  }
}

// 血圧が届いたらすぐ完了の段へ進み、保存は裏で走らせる。BleStatus が mount 時に読み値を消すので、
// 前の人の値では発火しない (immediate にしないのも同じ理由)。完了の段では弾くので二重に保存しない
watch(latestBloodPressure, (bp) => {
  if (!bp || step.value !== 'measure') return
  savedReading.value = { systolic: bp.systolic, diastolic: bp.diastolic, pulse: bp.pulse }
  step.value = 'done'
  // 保存中に reset されても別の人の ID で保存しないよう、今の乗務員 ID をここで固定する
  saveJob = { employeeId: employeeId.value, bp, measurementId: null }
  void save(saveJob)
})

/** 完了の段の「もう一度保存」。同じ値・同じ ID で、通っていた手前の段は飛ばして続ける */
function onRetrySave() {
  if (!saveJob || isSaving.value) return
  void save(saveJob)
}

// 血圧を待っている間、Vein Station の BLE が止まっていないかを 1 秒ごとに確かめる
const bleWatch = useBleWatch(veinSerial, computed(() => step.value === 'measure'))
/** 止まりの警告から Vein Station を再起動している / 頼めなかった理由 */
const veinRestarting = ref(false)
const veinRestartError = ref<string | null>(null)

/** 遠隔で操作していると USB の抜き差しができないので、画面から再起動する (後でページを読み直す) */
async function onRestartVein() {
  veinRestarting.value = true
  veinRestartError.value = null
  try {
    await restartVeinAndReload(veinSerial.restart)
  }
  catch (e) {
    veinRestartError.value = e instanceof Error ? e.message : String(e)
    veinRestarting.value = false
  }
}

/** BleStatus の「次へ」。血圧が来る前に押されたら進めずに促す */
function onMeasureNext() {
  if (latestBloodPressure.value) return
  measureNotice.value = '血圧がまだ測れていません。血圧計で測ってください'
}

/** 完了の段で、最初の画面へ戻るまでの秒数 */
const DONE_RETURN_SECONDS = 10

/** 完了の段で保存が済んだ (保存中でも失敗でもない)。このときだけ次の人の入口を出し、カウントダウンする */
const doneSettled = computed(() => step.value === 'done' && !isSaving.value && !saveError.value)
/** 最初の画面へ戻るまでの残り秒数。カウントダウンしていなければ null */
const doneLeft = ref<number | null>(null)
let doneTimer: ReturnType<typeof setInterval> | null = null

function stopDoneCountdown() {
  if (doneTimer) clearInterval(doneTimer)
  doneTimer = null
  doneLeft.value = null
}

watch(doneSettled, (settled) => {
  stopDoneCountdown()
  if (!settled) return
  let left = DONE_RETURN_SECONDS
  doneLeft.value = left
  doneTimer = setInterval(() => {
    left -= 1
    doneLeft.value = left
    if (left <= 0) reset()
  }, 1000)
})
onUnmounted(stopDoneCountdown)

/** 完了の段のまま次の人が始めた (指を置いた)。前の人の結果を片付けて最初の段へ */
function leaveDone() {
  if (step.value !== 'done') return
  step.value = 'nfc'
  expected.value = null
  code.value = ''
  employeeId.value = ''
  employeeName.value = ''
  saveJob = null
  savedReading.value = null
}

function reset() {
  refresh.clear()
  step.value = 'nfc'
  expected.value = null
  code.value = ''
  error.value = null
  employeeId.value = ''
  employeeName.value = ''
  vein.error.value = null
  vein.reRegister.value = null
  measureNotice.value = null
  saveError.value = null
  saveLimited.value = false
  saveJob = null
  savedReading.value = null
}
</script>

<template>
  <!-- 自分の枠の中でスクロールする (通常点呼・点呼キオスクと同じ `overflow-y-auto`)。下は画面の下に固定された
       測定ログの帯 (`MeasurementLog`) の高さぶん空ける — 空けないと最後の段 (ボタン) が帯の下に隠れる -->
  <div data-testid="bp-root" class="w-full max-w-md mx-auto overflow-y-auto px-4 pt-4 pb-16 flex flex-col gap-4">
    <!-- 指静脈の登録 (入口は下のボタン) -->
    <VeinRegistration v-if="step === 'vein'" :employee="registrationEmployee" @close="step = 'nfc'; registrationEmployee = null" />

    <!-- この端末の指静脈の一覧 (ID ↔ 乗務員、空き、モジュールの人数) -->
    <VeinModuleList v-else-if="step === 'vein_list'" @close="step = 'nfc'" />
    <BpBluetoothSettings v-else-if="step === 'bp_ble'" @close="step = 'nfc'" />
    <ThermoTest v-else-if="step === 'thermo_test'" @close="step = 'nfc'" />
    <VeinPendingApproval v-else-if="step === 'vein_pending'" @close="step = 'nfc'" />
    <VeinDeviceProfilePanel v-else-if="step === 'vein_profile'" scope="bp-station" @close="step = 'nfc'" />

    <!-- まだ署名を取りに行っている最中: 待つ (ここで「使わない」に倒すと起動直後に詰まる) -->
    <div v-else-if="bpUiState === 'checking'" class="bg-white rounded-2xl p-4 shadow-sm text-center">
      <h2 class="text-lg font-semibold text-gray-700 mb-2">血圧測定</h2>
      <div class="flex items-center justify-center gap-3 py-2 text-sm text-gray-500">
        <span class="inline-block w-5 h-5 border-2 border-gray-300 border-t-blue-600 rounded-full animate-spin" />
        血圧計を確認しています...
      </div>
    </div>

    <!-- 血圧計が使えない端末: 何も測らせない -->
    <div v-else-if="bpUiState !== 'show'" class="bg-white rounded-2xl p-4 shadow-sm text-center">
      <h2 class="text-lg font-semibold text-gray-700 mb-2">血圧測定</h2>
      <p class="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-xl px-4 py-3">
        血圧計が見つかりません
      </p>
      <p class="mt-2 text-xs text-gray-500">
        血圧計の電源が入っていて、この端末とペアリング済みか確認してください。
      </p>
    </div>

    <template v-else>
      <div v-if="error" data-testid="bp-lookup-error" class="bg-red-50 border border-red-200 rounded-xl p-3 text-sm text-red-700">
        {{ error }}
      </div>

      <!-- Step 1: 指を置く (カード・社員番号で人を決めれば 1:1)。完了の段でも保存が済めば結果の下に出す。Vein Station が使えないときは案内だけ -->
      <div v-if="step === 'nfc' || doneSettled" data-testid="bp-entry" class="bg-white rounded-2xl p-4 shadow-sm" :class="{ 'order-last': doneSettled }">
        <h2 class="text-lg font-semibold text-gray-700 mb-4">乗務員ID</h2>
        <div v-if="veinReady" class="flex flex-col">
          <div v-if="expected" data-testid="bp-expected" class="mb-3 flex items-center justify-between gap-2 text-sm text-gray-700">
            <span>{{ expected.name }}さん: 指を置いてください</span>
            <button data-testid="bp-expected-clear" class="text-blue-600 underline" @click="clearExpected">別の人</button>
          </div>
          <button
            data-testid="vein-identify"
            :disabled="vein.busy.value"
            class="w-full px-4 py-6 bg-emerald-600 text-white rounded-2xl text-xl font-bold disabled:opacity-50 hover:bg-emerald-700 transition-colors"
            @click="vein.identify()"
          >
            {{ vein.busy.value ? (vein.again.value ? 'もう一度置いてください…' : '指を置いてください…') : '指を置いて照合' }}
          </button>
          <p v-if="vein.error.value" data-testid="vein-error" class="mt-2 text-sm text-red-600">{{ vein.error.value }}</p>
          <button
            v-if="needsRegistration"
            data-testid="bp-register-expected"
            class="mt-3 w-full px-4 py-3 bg-white border border-emerald-600 text-emerald-700 rounded-xl font-medium hover:bg-emerald-50 transition-colors"
            @click="openRegistrationForExpected"
          >
            {{ expected!.name }}さんの指静脈を登録する
          </button>
          <!-- 選んだ人を指静脈の代わりに顔認証で確かめる (Refs ippoan/alc-app#975) -->
          <FaceIdentityOption
            v-if="expected"
            :key="expected.id"
            class="mt-3"
            :employee="expected"
            :log-context="{ screen: 'bp', scope: 'bp-station' }"
            @verified="onFaceVerified"
          />
          <!-- 人を先に決める入口 (指を置くだけで特定できないとき。照合は指静脈の 1:1) -->
          <template v-if="!expected">
            <h3 class="mt-6 mb-2 text-sm font-medium text-gray-500">カード・社員番号で人を選んでから指を置く</h3>
            <NfcStatus compact @read="onNfcRead" />
            <EmployeeCodeKeypad v-model="code" class="mt-3" @submit="onCodeSubmit" />
          </template>
        </div>
        <p v-else data-testid="vein-unavailable" class="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-xl px-4 py-3">
          血圧は指静脈で本人を確かめてから測ります。Vein Station (指静脈読み取り端末) を USB でつないでください
        </p>
      </div>

      <!-- Step 2: 血圧を測る -->
      <div v-if="step === 'measure'" class="bg-white rounded-2xl p-4 shadow-sm">
        <h2 class="text-lg font-semibold text-gray-700 mb-2">血圧測定</h2>
        <p class="text-sm text-gray-500 mb-4">{{ employeeName }}さん</p>
        <BleStatus @next="onMeasureNext" @skip="reset" />
        <p v-if="measureNotice" class="mt-3 text-sm text-amber-700 text-center">{{ measureNotice }}</p>
        <!-- 指静脈が FP の層でだけ当たった人: この端末で撮り直す提案 (測定はそのまま進められる) -->
        <VeinRefreshSuggest v-if="refresh.target.value !== null" :suggest="refresh" class="mt-3" />
        <!-- 記録の一部を管理者がこの端末で外した人: 測定は進め、登録し直しの入口を添える (Refs ippoan/alc-app#745) -->
        <div v-if="vein.reRegister.value" data-testid="bp-re-register" class="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3">
          <p class="text-sm text-amber-800">{{ vein.reRegister.value }}</p>
          <button
            data-testid="bp-re-register-open"
            class="mt-2 w-full px-4 py-3 bg-white border border-emerald-600 text-emerald-700 rounded-xl font-medium hover:bg-emerald-50 transition-colors"
            @click="openReRegistration"
          >
            {{ employeeName }}さんの指静脈を登録し直す
          </button>
        </div>
        <div v-if="bleWatch.state.value !== 'ok'" data-testid="ble-watch-warning" class="mt-3 text-sm text-red-600 text-center">
          <p>血圧計との通信が止まっています。Vein Station を再起動してください</p>
          <button
            data-testid="ble-watch-restart"
            :disabled="veinRestarting"
            class="mt-2 w-full px-4 py-3 rounded-xl bg-amber-500 text-white font-medium disabled:opacity-50"
            @click="onRestartVein"
          >
            {{ veinRestarting ? '再起動しています… (数秒後に画面を読み込み直します)' : 'Vein Station を再起動' }}
          </button>
          <p v-if="veinRestartError" data-testid="ble-watch-restart-error" class="mt-1">{{ veinRestartError }}</p>
        </div>
      </div>

      <!-- Step 3: 完了 -->
      <div v-else-if="step === 'done'" class="bg-white rounded-2xl p-4 shadow-sm text-center">
        <h2 class="text-lg font-semibold text-gray-700 mb-2">測定完了</h2>
        <p class="text-sm text-gray-500 mb-4">{{ employeeName }}さん</p>
        <p v-if="savedReading" class="text-3xl font-mono font-bold text-blue-700">
          {{ savedReading.systolic }}<span class="text-lg font-normal">/</span>{{ savedReading.diastolic }}
          <span class="text-sm font-normal text-gray-500">mmHg</span>
        </p>
        <p v-if="savedReading?.pulse" class="mt-1 text-sm text-gray-500">
          脈拍 {{ savedReading.pulse }} bpm
        </p>
        <p v-if="isSaving" class="mt-3 text-sm text-gray-500">保存中...</p>
        <template v-else-if="saveError">
          <p data-testid="save-error" class="mt-3 text-sm text-red-600">{{ saveError }}</p>
          <button
            v-if="!saveLimited"
            data-testid="retry-save"
            class="w-full mt-3 px-4 py-3 bg-white border border-blue-600 text-blue-700 rounded-xl font-medium hover:bg-blue-50 transition-colors"
            @click="onRetrySave"
          >
            もう一度保存
          </button>
        </template>
        <p v-if="doneLeft !== null" data-testid="bp-done-countdown" class="mt-4 text-sm text-gray-500">
          あと {{ doneLeft }} 秒で最初の画面に戻ります (下で次の人がそのまま始められます)
        </p>
        <button
          :disabled="isSaving"
          class="w-full mt-3 px-4 py-3 bg-blue-600 text-white rounded-xl font-medium hover:bg-blue-700 transition-colors disabled:opacity-50"
          @click="reset"
        >
          次の人へ
        </button>
      </div>
    </template>

    <div v-if="step === 'nfc' && veinSerial.isConnected.value" class="grid grid-cols-2 gap-3">
      <button
        class="w-full px-4 py-3 bg-white border border-blue-600 text-blue-700 rounded-xl font-medium hover:bg-blue-50 transition-colors"
        @click="step = 'vein'"
      >
        指静脈を登録する
      </button>
      <button
        data-testid="vein-module-list-open"
        class="w-full px-4 py-3 bg-white border border-gray-300 text-gray-700 rounded-xl font-medium hover:bg-gray-50 transition-colors"
        @click="step = 'vein_list'"
      >
        この端末の指静脈の一覧
      </button>
      <button
        data-testid="vein-pending-open"
        class="col-span-2 w-full px-4 py-3 bg-white border border-amber-500 text-amber-700 rounded-xl font-medium hover:bg-amber-50 transition-colors"
        @click="step = 'vein_pending'"
      >
        未承認の指静脈 (運行管理者の指で承認)
      </button>
      <button
        data-testid="vein-profile-open"
        class="col-span-2 w-full px-4 py-3 bg-white border border-gray-300 text-gray-700 rounded-xl font-medium hover:bg-gray-50 transition-colors"
        @click="step = 'vein_profile'"
      >
        指静脈の診断
      </button>
      <button
        data-testid="bp-ble-open"
        class="col-span-2 w-full px-4 py-3 bg-white border border-gray-300 text-gray-700 rounded-xl font-medium hover:bg-gray-50 transition-colors"
        @click="step = 'bp_ble'"
      >
        血圧計 (Bluetooth) の設定・ペアリング
      </button>
      <button
        data-testid="thermo-test-open"
        class="col-span-2 w-full px-4 py-3 bg-white border border-gray-300 text-gray-700 rounded-xl font-medium hover:bg-gray-50 transition-colors"
        @click="step = 'thermo_test'"
      >
        体温計の受信テスト (続けて測る)
      </button>
    </div>
  </div>
</template>
