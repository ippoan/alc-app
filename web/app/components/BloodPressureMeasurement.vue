<script setup lang="ts">
import { getBpCount, getEmployeeByCode, getEmployeeById, getEmployeeByNfcId, lookupEmployeeByCard } from '~/utils/api'
import { cardEventLookupId } from '~/composables/useAlarmDevice'
import type { BloodPressureReading } from '~/types'
import { useStepLog } from '~/utils/page-log'
import { devTiming } from '~/utils/dev-timing'
import { employeeNotFoundByCode, employeeNotFoundByNfc, employeeLookupFailureMessage } from '~/utils/employee-lookup-messages'
import { PHONE_NFC_FAILED_MESSAGE } from '~/utils/phone-nfc'
import { restartVeinAndReload } from '~/utils/vein-restart'

/**
 * 血圧だけを測る端末の画面 (Refs ippoan/alc-app-s3#135)。
 *
 * 測る場所と点呼する場所を分けたいという要望から、**人を決める → 顔で確かめる → 血圧を測る → 完了**だけを行う。
 * ここで測った値は「直近の血圧」として後から点呼が引き当てる (引き当て側は別 PR)。
 *
 * - **本人確認は顔認証だけ。顔が一致しなければ測らない。** 点呼が測定台の血圧を引き当てるので、
 *   本人確認を生体認証に限る (自己点検表 業務前 七・八・十)。免許証・社員証・携帯 (社員アプリ)・社員番号は
 *   人を選ぶだけで、本人確認にはならない。**指静脈は使わない** (2026-12-26 ユーザー決定。指静脈の無い
 *   ESP32-C6 の端末でも、指静脈のある端末でも同じ手順にする)
 *   - 顔の登録が無い・未承認の人は測れない (理由を出す。スキップはさせない)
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
 * - 端末がつながっていれば、最初の段に血圧計 (Bluetooth) の設定と体温計の受信テストの入口を出す。
 *   血圧計の有無とは関係しないので、血圧計が見つからない端末でも出す
 * - 血圧を受けたらすぐ完了の段へ進み、保存は裏で行う。保存中は次の人へ進ませず、失敗したら完了の段でやり直せる (Refs ippoan/alc-app#436)
 * - 途中で切れた測定は、次の接続で遅れて届く。**測った時刻で人に結び**、次の人の値にしない ({@link ownerOf})
 * - 保存が済んだ完了の段は、結果の下に最初の画面 (カード・携帯・社員番号) も出し、{@link DONE_RETURN_SECONDS} 秒の
 *   カウントダウンで最初の画面へ戻る。「次の人へ」を押さなくても、次の人がカード・携帯をかざすとそのまま進む
 */

/** 顔で確かめる人 (`FaceIdentityOption` が顔の登録の状態を見る) */
type FaceTarget = { id: string; name: string; face_approval_status?: string; face_embedding_at?: string | null }

type BpStep = 'nfc' | 'measure' | 'done' | 'bp_ble' | 'thermo_test'

const { bpUiState } = useBpUiEnabled()
const { latestBloodPressure, clearReadings } = useBleGateway()
// USB でつないだ端末 (Vein Station / Station C6)。血圧・カード・携帯はここから届く
const station = useVeinSerial()
onMounted(() => { void station.connect() })

const step = ref<BpStep>('nfc')
// 段が変わるたびに `PC STEP bp.<段>` を端末ログへ (Refs ippoan/alc-app#813)
useStepLog('bp', step)
/** カード・携帯・社員番号で決めた、これから顔で確かめる人。次の人・やり直しで null */
const expected = ref<FaceTarget | null>(null)
/** カード・社員番号の照会の応答待ちの件数 (応答が返るまで `step` は動かない) */
const employeeLookups = ref(0)
/** 顔で確かめた後の、血圧の回数の問い合わせの途中 */
const checkingLimit = ref(false)
/** 人を決められなかった・測定へ進めなかった理由 */
const error = ref<string | null>(null)
// ファームの更新を始めてよいかの材料 (Refs ippoan/alc-app#403)。最初の段でなければ機体を使用中。
// 人を決めて顔で確かめている間も使用中 (段は `nfc` のまま)
useKioskScreen().declareDeviceBusy(() => step.value !== 'nfc' || expected.value !== null)
// 本番 flip 後の新版への載せ替えを、次の人を待つこの画面でも許す (Refs ippoan/alc-app#387)。
// 測定台は開いたままになるので、申告しないと古い版を永久に掴み続ける。
// 顔で確かめている間は段が `nfc` でも下ろす (リロードするとかざしたことが無かったことになる)
useKioskScreen().declareSafeToReload(
  () => step.value === 'nfc' && employeeLookups.value === 0 && expected.value === null,
)

watch(step, s => devTiming('bp.step', { step: s }))
const employeeId = ref('')
const employeeName = ref('')
/** 今の人がカード・携帯・社員番号で決まった時刻。前の人の測定はこれより前に終わっている */
let pickedAt = 0
/** 血圧が届かないまま測定の段を離れた人と、その人が血圧計を使っていた間 */
interface Waiting { employeeId: string, from: number, until: number }
let waiting: Waiting[] = []
/** 遅れて届いた血圧を待つ時間 (ms) */
const WAITING_MS = 30 * 60_000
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
 * 顔で確かめた乗務員が、有効時間内の血圧の上限に達しているか。問い合わせが落ちた (ネットワーク・5xx) ときは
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
 * カード・携帯・社員番号で人を決める。決まると顔認証が始まる (`FaceIdentityOption` の `auto`)
 */
async function lookupEmployee(find: () => Promise<FaceTarget>, notFound: string) {
  leaveDone()
  error.value = null
  employeeLookups.value += 1
  try {
    const emp = await find()
    // 待つ間に別の入口で決まっていたら、先に決まった人のまま
    if (acceptsTouch()) {
      expected.value = emp
      pickedAt = Date.now()
    }
  }
  catch (e) {
    error.value = employeeLookupFailureMessage(e, notFound)
  }
  finally {
    employeeLookups.value -= 1
  }
}

/** 人を決める入口が出ているか (最初の段か、保存が済んだ完了の段で、まだ人が決まっていない) */
function acceptsTouch(): boolean {
  return (step.value === 'nfc' || doneSettled.value) && expected.value === null
}

function onNfcRead(nfcId: string) {
  return lookupEmployee(() => getEmployeeByNfcId(nfcId), employeeNotFoundByNfc(nfcId))
}

/** USB の機体で読んだ社員証が、打刻のカードの台帳に無かったとき */
const IC_CARD_NOT_REGISTERED = 'この社員証は登録されていません。管理者画面で社員証を登録してください'

// USB でつないだ端末で読んだ社員証の IC カード (`EVT TIMECARD`) と、かざした携帯の社員アプリの答え (`EVT PHONE`)。
// `NfcStatus` が受けるのは免許証の行だけなので、社員証はここで受け、打刻と同じカードの台帳で引く
// (キオスクの `useHubTimecardPunch` と同じ口)。免許証の行 (`NFC_LICENSE`) は `NfcStatus` に任せて二重にしない。
// 受けるのは人を決める入口が出ている間で、照会中は受けない
const touch = usePhoneTouch({
  key: 'bp',
  active: () => acceptsTouch() && employeeLookups.value === 0,
  onCard: (cardId) => {
    if (!acceptsTouch() || employeeLookups.value > 0) return
    void lookupEmployee(() => lookupEmployeeByCard(cardId, 'bp-station'), IC_CARD_NOT_REGISTERED)
  },
  onPhone: (id) => {
    if (id === null) error.value = PHONE_NFC_FAILED_MESSAGE
    else void lookupEmployee(() => getEmployeeById(id, 'bp-station'), PHONE_NFC_FAILED_MESSAGE)
  },
})
onUnmounted(useUsbHub().nfc.onEvent((name, args) => {
  if (name === 'PHONE') void touch.answer(args)
  else if (name === 'TIMECARD') touch.card(cardEventLookupId(name, args))
}))

// 社員番号のキーパッド (`EmployeeCodeKeypad`) が打った番号。カードを持っていないときの入口
const code = ref('')

function onCodeSubmit(c: string) {
  return lookupEmployee(() => getEmployeeByCode(c, 'bp-station'), employeeNotFoundByCode(c))
}

/** 顔認証の画面が出ている (取り消すボタンは顔認証の側にある) */
const faceActive = ref(false)

/** 顔で確かめないまま立ち去ったとき、次の人がかざせるように最初へ戻すまで (ms) */
const EXPECTED_TIMEOUT_MS = 90_000
watch(expected, (emp, _before, onCleanup) => {
  if (!emp) return
  const timer = setTimeout(clearExpected, EXPECTED_TIMEOUT_MS)
  onCleanup(() => clearTimeout(timer))
})

/** 決めた人を取り消す (別の人が始める) */
function clearExpected() {
  expected.value = null
  faceActive.value = false
  code.value = ''
}

/** 顔が一致した: 有効時間内の上限を見てから測定へ進む (Refs ippoan/alc-app#676) */
async function onFaceVerified(_result: unknown, emp: { id: string; name: string }) {
  if (checkingLimit.value) return
  checkingLimit.value = true
  const reached = await bpLimitReached(emp.id)
  checkingLimit.value = false
  // 待つ間に「別の人」で取り消した
  if (expected.value?.id !== emp.id) return
  clearExpected()
  // 測ってから保存で断られる前に、ここで止める
  if (reached) {
    error.value = BP_LIMIT_MESSAGE
    return
  }
  selectEmployee(emp)
  measureNotice.value = null
  step.value = 'measure'
}

/** 保存 1 件ぶん。`measurementId` は start が通った回に控え、やり直しは update から行う */
interface SaveJob {
  employeeId: string
  bp: BloodPressureReading
  measurementId: string | null
}
let saveJob: SaveJob | null = null

/**
 * 血圧を 1 件だけサーバーへ書く。`record_as_tenko` を送らないので点呼の記録は作られない。
 * アルコール値は無いので `alcohol_value` / `result_type` は触らない。測った時刻が分かればそれを記録する
 */
async function persist(job: SaveJob) {
  const t0 = Date.now()
  if (!job.measurementId) {
    job.measurementId = (await startMeasurement(job.employeeId)).id
    devTiming('bp.save.start-done', { ms: Date.now() - t0 })
  }
  await updateMeasurement(job.measurementId, {
    status: 'completed',
    systolic: job.bp.systolic,
    diastolic: job.bp.diastolic,
    pulse: job.bp.pulse,
    medical_measured_at: (job.bp.takenAt ?? job.bp.measuredAt).toISOString(),
  })
}

/**
 * 今の人の血圧を保存する。
 * 段は動かさない (完了の段は値を受けた時点で出ている)。成功・失敗は `isSaving` / `saveError` で表す。
 */
async function save(job: SaveJob) {
  isSaving.value = true
  saveError.value = null
  saveLimited.value = false
  const t0 = Date.now()
  devTiming('bp.save.begin')
  try {
    await persist(job)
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

/**
 * 届いた血圧が誰のものか。測った時刻が、今の人が決まった後なら今の人、血圧が届かずに離れた人が
 * 使っていた間ならその人。どちらでもなければ null (誰のものか決められないので使わない)。
 * 測った時刻が分からない血圧計では、今までどおり今の人のものとする
 */
function ownerOf(bp: BloodPressureReading): 'current' | Waiting | null {
  const at = (bp.takenAt ?? bp.measuredAt).getTime()
  if (step.value === 'measure' && (!bp.takenAt || at >= pickedAt)) return 'current'
  return waiting.find(w => at >= w.from && at <= w.until) ?? null
}

/** 測定の段で「スキップ」。血圧が後から届いたらこの人に結べるように控える */
function onMeasureSkip() {
  const now = Date.now()
  waiting = [...waiting.filter(w => now - w.until < WAITING_MS), { employeeId: employeeId.value, from: pickedAt, until: now }]
  reset()
}

/** 離れた人の血圧を、その人の測定として保存する。今の人の画面 (段・結果・保存の状態) は動かさない */
async function saveLate(owner: Waiting, bp: BloodPressureReading) {
  waiting = waiting.filter(w => w !== owner)
  try {
    await persist({ employeeId: owner.employeeId, bp, measurementId: null })
    devTiming('bp.late.saved')
  }
  catch {
    devTiming('bp.late.failed')
    error.value = '前の人の血圧が遅れて届きましたが、保存できませんでした。前の人にもう一度測ってもらってください'
  }
}

// 血圧が届いたらすぐ完了の段へ進み、保存は裏で走らせる。BleStatus が mount 時に読み値を消すので、
// 前の人の値では発火しない (immediate にしないのも同じ理由)。完了の段では弾くので二重に保存しない
watch(latestBloodPressure, (bp) => {
  if (!bp) return
  const owner = ownerOf(bp)
  if (owner !== 'current') {
    // 前の人の値を、今の人の画面に出さない
    clearReadings()
    if (owner) void saveLate(owner, bp)
    if (step.value === 'measure') {
      measureNotice.value = owner
        ? '前の人の血圧が遅れて届いたので、前の人の記録に入れます。このまま測ってください'
        : '前に測った血圧が届いたので、使いませんでした。もう一度測ってください'
    }
    return
  }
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

// 血圧を待っている間、端末の BLE が止まっていないかを 1 秒ごとに確かめる
const bleWatch = useBleWatch(station, computed(() => step.value === 'measure'))
/** 止まりの警告から端末を再起動している / 頼めなかった理由 */
const veinRestarting = ref(false)
const veinRestartError = ref<string | null>(null)

/** 遠隔で操作していると USB の抜き差しができないので、画面から再起動する (後でページを読み直す) */
async function onRestartVein() {
  veinRestarting.value = true
  veinRestartError.value = null
  try {
    await restartVeinAndReload(station.restart)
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

/** 完了の段のまま次の人が始めた (かざした・番号を打った)。前の人の結果を片付けて最初の段へ */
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
  step.value = 'nfc'
  expected.value = null
  code.value = ''
  error.value = null
  employeeId.value = ''
  employeeName.value = ''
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
    <BpBluetoothSettings v-if="step === 'bp_ble'" @close="step = 'nfc'" />
    <ThermoTest v-else-if="step === 'thermo_test'" @close="step = 'nfc'" />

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

      <!-- Step 1: 人を決めて顔で確かめる。完了の段でも保存が済めば結果の下に出す -->
      <div v-if="step === 'nfc' || doneSettled" data-testid="bp-entry" class="bg-white rounded-2xl p-4 shadow-sm" :class="{ 'order-last': doneSettled }">
        <template v-if="expected">
          <h2 data-testid="bp-expected" class="text-lg font-semibold text-gray-700 mb-4">{{ expected.name }}さん: カメラで顔を確かめます</h2>
          <FaceIdentityOption
            :key="expected.id"
            :employee="expected"
            auto
            label="もう一度、顔で確かめる"
            back-label="別の人"
            failure-hint="顔で確かめられないと血圧は測れません。運行管理者に連絡してください"
            :log-context="{ screen: 'bp', scope: 'bp-station' }"
            @verified="onFaceVerified"
            @active="faceActive = $event"
            @back="clearExpected"
          />
          <button v-if="!faceActive" data-testid="bp-expected-clear" class="mt-3 text-sm text-blue-600 underline" @click="clearExpected">最初に戻る</button>
        </template>
        <template v-else>
          <h2 class="text-lg font-semibold text-gray-700 mb-1">血圧を測る人</h2>
          <p class="mb-4 text-sm text-gray-500">免許証・社員証・携帯をかざすか、社員番号を入れてください。続けてカメラで顔を確かめます</p>
          <NfcStatus compact @read="onNfcRead" />
          <EmployeeCodeKeypad v-model="code" class="mt-3" @submit="onCodeSubmit" />
        </template>
      </div>

      <!-- Step 2: 血圧を測る -->
      <div v-if="step === 'measure'" class="bg-white rounded-2xl p-4 shadow-sm">
        <h2 class="text-lg font-semibold text-gray-700 mb-2">血圧測定</h2>
        <p class="text-sm text-gray-500 mb-4">{{ employeeName }}さん</p>
        <BleStatus @next="onMeasureNext" @skip="onMeasureSkip" />
        <p v-if="measureNotice" class="mt-3 text-sm text-amber-700 text-center">{{ measureNotice }}</p>
        <div v-if="bleWatch.state.value !== 'ok'" data-testid="ble-watch-warning" class="mt-3 text-sm text-red-600 text-center">
          <p>血圧計との通信が止まっています。端末を再起動してください</p>
          <button
            data-testid="ble-watch-restart"
            :disabled="veinRestarting"
            class="mt-2 w-full px-4 py-3 rounded-xl bg-amber-500 text-white font-medium disabled:opacity-50"
            @click="onRestartVein"
          >
            {{ veinRestarting ? '再起動しています… (数秒後に画面を読み込み直します)' : '端末を再起動' }}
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

    <div v-if="step === 'nfc' && !expected && station.isConnected.value" class="grid gap-3">
      <button
        data-testid="bp-ble-open"
        class="w-full px-4 py-3 bg-white border border-gray-300 text-gray-700 rounded-xl font-medium hover:bg-gray-50 transition-colors"
        @click="step = 'bp_ble'"
      >
        血圧計 (Bluetooth) の設定・ペアリング
      </button>
      <button
        data-testid="thermo-test-open"
        class="w-full px-4 py-3 bg-white border border-gray-300 text-gray-700 rounded-xl font-medium hover:bg-gray-50 transition-colors"
        @click="step = 'thermo_test'"
      >
        体温計の受信テスト (続けて測る)
      </button>
    </div>
  </div>
</template>
