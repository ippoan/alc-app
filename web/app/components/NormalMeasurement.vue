<script setup lang="ts">
import type { ApiEmployee, MeasurementResult, TenkoType, CarInspectionLookupResponse, NormalMeasurementStep, NfcReadEvent, NfcReadSource } from '~/types'
import { getEmployeeByNfcId, getEmployeeByCode, startMeasurement, updateMeasurement, confirmMeasurementTenko, lookupCarInspection, punchTimecard, uploadFacePhoto } from '~/utils/api'
import { useStepLog } from '~/utils/page-log'
import { checkLicenseExpiry, checkLicenseExpiryFromString, daysUntilExpiry, formatExpiryDate, expiryTone, EXPIRY_TONE_CLASS, type LicenseExpiryStatus, type ExpiryTone } from '~/utils/license'
import { employeeNotFoundByNfc, employeeNotFoundByCode, employeeLookupFailureMessage, deviceUnregisteredMessage } from '~/utils/employee-lookup-messages'
import { evtArg } from '~/composables/useCoreS3Serial'
import type { PunchCardKind } from '~/utils/card-kind'
import { phoneTenkoDeskMin } from '~/utils/phone-tenko'
import { needsPhoneNfcConfirm, notePhoneNfcMeasured } from '~/utils/phone-nfc'
import { deviceSendsPunch, hasHceCap } from '~/utils/device-line'
import type { PhoneStart } from '~/composables/useHubTimecardPunch'
import type { PhoneTenkoPerson } from '~/utils/api'
import { IDENTITY_METHOD, IT_TENKO_ALLOW_IC_CARD, IT_TENKO_METHOD, type IdentityMethod } from '~/utils/it-tenko'

const { isDemoMode: isDemoModeFromUrl } = useDemoMode()

const props = defineProps<{
  demoMode?: boolean
  landscape?: boolean
  /**
   * IT点呼 として動かす (Refs ippoan/alc-app#387)。通常点呼との違いは 3 つだけ:
   *
   * - カードでの本人確認は**免許証だけ** (IC カード・免許証でないカードは受けない)。社員番号の手入力は受ける
   * - 完了の PUT に `tenko_method: 'IT点呼'` を足す
   * - 保存のあと運行管理者と通話し、**運行管理者の判定が付いたら完了**
   *
   * 画面を複製せず prop にしてあるのは、通常点呼へ統合するときに既定値を変えるだけで
   * 済ませるため。**指定しなければ今までの通常点呼と 1 つも変わらない。**
   */
  itMode?: boolean
  /**
   * 通常点呼の流れの中で IT点呼 を**選べる**ようにする (Refs ippoan/alc-app#387, #436)。
   * 測定の結果は届いた時点で保存し、点呼の記録だけを確定待ちにして、結果の画面で
   * 「IT点呼 / 終了」を押してもらう (押されなければ通常点呼で確定する)。
   *
   * 確定待ちにするのは `canOfferItChoice()` の条件を全部満たした回だけで、満たさない回は
   * 今までどおり保存の PUT で点呼の記録まで作る。**指定しなければ (false でも) 今までの通常点呼と
   * 1 つも変わらない。** 本人確認の入口 (社員証・手入力) は `itMode` と違って狭めない。
   */
  itSelectable?: boolean
}>()
const emit = defineEmits<{
  /** 機体のカード以外の入口 (免許証・手入力・携帯で点呼) で本人確認が始まった。検算中の携帯 (`useHubTimecardPunch`) を捨てる合図 */
  identify: []
}>()

const isDemoMode = computed(() => props.demoMode || isDemoModeFromUrl.value)

// --- IT点呼 (itMode か itSelectable のときだけ) ---
// **通常点呼では生成しない** — 通話の composable は `useWebRtc` / `useCamera` を抱えるので、
// 作るだけで unmount 時の後始末が増える。生成は setup の 1 度きりなので、mount の後で
// `itSelectable` が立った画面は次に mount されるまで IT点呼 を選べない
const itCall = props.itMode || props.itSelectable ? useItTenkoCall() : null
const itCallState = computed(() => itCall?.state.value ?? null)
const itJudgment = computed(() => itCall?.judgment.value ?? null)
/** 通話に進めなかった (点呼の記録の id が返らない / オフライン / 保存に失敗) */
const itCallNotStarted = ref(false)
const IT_LICENSE_ONLY_MESSAGE = 'IT点呼は免許証で本人確認してください'

// --- 通常点呼の中で IT点呼 を選ぶ (itSelectable のときだけ。Refs ippoan/alc-app#387, #436) ---
// 測定は結果が出た時点で保存する (待つ間に画面を閉じても測定値が残る)。点呼の記録だけを
// 確定待ちにし、結果の画面で「IT点呼 / 終了」を押したときに確定する。押されなければ
// 30 秒で通常点呼として確定し、それも届かなければサーバーの見回りが通常点呼で確定する。
// 段 (`step`) は増やさない — `step === 'result'` のまま持つ。

/** 何も押されないまま通常点呼として確定するまでの秒数 */
const IT_OFFER_TIMEOUT_S = 30
/**
 * 今回の本人確認の方法。入口 (免許証 / 免許証でないカード / 機体で読んだ社員証 / 手入力 / 携帯) が 1 つ入れ、
 * `reset` で消す。読むのは IT点呼 を選べるかの判定と、測定の保存の `identity_method`
 */
const identityMethod = ref<IdentityMethod | null>(null)
/** 保存した測定の点呼が確定待ちか (結果の画面に「IT点呼 / 終了」を出す) */
const tenkoPending = ref(false)
/** 確定待ちの残り秒数 (画面に出す) */
const itOfferSecondsLeft = ref(0)
/** 確定の呼び出し中 (ボタンを押せなくする) */
const tenkoConfirming = ref(false)
/** 確定についての案内 (409 など)。null = 出さない */
const tenkoNotice = ref<string | null>(null)
/** 今回の点呼で IT点呼 を選び、確定できたか */
const itChosen = ref(false)
let itOfferTimer: ReturnType<typeof setInterval> | null = null

/**
 * 今回の点呼を IT点呼 として扱うか — `itMode` (最初から IT点呼) か、結果の画面で選んだ。
 * **保存後の動きはこれ 1 つで分ける。** 本人確認の制限と見出しは `itMode` のまま
 */
const itActive = computed(() => itCall !== null && (props.itMode || itChosen.value))

/**
 * IT点呼 を選べる回か。**1 つでも欠けたら確定待ちにせず、今までどおり保存で点呼まで記録する。**
 * 本人確認は運転免許証・社員番号の手入力・本人の携帯 (かざす・机に置くのどちらも) か、(`IT_TENKO_ALLOW_IC_CARD` の
 * あいだ) この端末に繋いだ機体で読んだ社員証。別の端末の打刻から始めた回・免許証でないカードでは選べない。
 * 測定の開始レコードが無い回 (`activeMeasurementId` が null) は保存が端末のキューへ回り、
 * IT点呼 を選んでも成立しないので選べない
 */
function canOfferItChoice(): boolean {
  return itCall !== null
    && props.itSelectable === true
    && !props.itMode
    && (identityMethod.value === IDENTITY_METHOD.LICENSE
      || identityMethod.value === IDENTITY_METHOD.MANUAL
      || identityMethod.value === IDENTITY_METHOD.PHONE
      || (IT_TENKO_ALLOW_IC_CARD && identityMethod.value === IDENTITY_METHOD.IC_CARD))
    && isOnline.value
    && !isDemoMode.value
    && activeMeasurementId.value !== null
}

function stopItOfferTimer() {
  if (itOfferTimer !== null) {
    clearInterval(itOfferTimer)
    itOfferTimer = null
  }
}

/** 確定待ちを始める (結果の画面に「IT点呼 / 終了」と残り秒数を出す) */
function openItOffer(measurementId: string) {
  tenkoPending.value = true
  itOfferSecondsLeft.value = IT_OFFER_TIMEOUT_S
  itOfferTimer = setInterval(() => {
    itOfferSecondsLeft.value -= 1
    if (itOfferSecondsLeft.value <= 0) {
      // 放置 → 通常点呼で確定し、結果の画面を「次の測定へ」の形に戻す (自動では次へ戻らない)
      stopItOfferTimer()
      tenkoPending.value = false
      confirmAsNormal(measurementId)
    }
  }, 1000)
}

/**
 * 通常点呼で確定する。**結果を待たない** — 通信の失敗・409 (既に確定済み) のどれでも、
 * 確定はサーバーの見回りが済ませるので画面を止めない
 */
function confirmAsNormal(measurementId: string) {
  confirmMeasurementTenko(measurementId, '通常点呼').catch((e) => {
    console.warn('[Measurement] tenko confirm (normal) failed:', e)
  })
}

/** 「終了」: 通常点呼で確定して次の測定へ */
function finishItOffer() {
  const id = activeMeasurementId.value
  stopItOfferTimer()
  if (id) confirmAsNormal(id)
  reset('finish')
}

/** 「IT点呼」: IT点呼 で確定し、返った点呼の記録で運行管理者との通話を始める */
async function chooseIt() {
  const id = activeMeasurementId.value
  if (!itCall || !id || tenkoConfirming.value) return
  stopItOfferTimer()
  tenkoConfirming.value = true
  try {
    const confirmed = await confirmMeasurementTenko(id, IT_TENKO_METHOD)
    itChosen.value = true
    if (confirmed.tenko_session_id) void itCall.start(confirmed.tenko_session_id)
    else itCallNotStarted.value = true
  } catch (e) {
    console.warn('[Measurement] tenko confirm (IT) failed:', e)
    tenkoNotice.value = (e as { status?: number })?.status === 409
      ? '通常点呼として記録済みのため、IT点呼 は選べません'
      : '通信に失敗したため、通常点呼として記録されます'
  } finally {
    tenkoConfirming.value = false
    tenkoPending.value = false
  }
}
// 確定待ちのまま画面を離れたら、残り秒数は数えない (確定はサーバーの見回りが済ませる)
onUnmounted(stopItOfferTimer)

/**
 * IT点呼 で運行管理者の判定が入った後・取り消された後、最初の画面へ自動で戻るまでの秒数。遠隔点呼の完了画面
 * (`TenkoKiosk` の `REMOTE_COMPLETED_RESET_S`) と同じ 30 秒。押せば待たずに戻る (「次の測定へ」)
 */
const IT_JUDGED_RESET_S = 30
/** 判定・取消の後、最初の画面へ戻るまでの残り秒数 (数えていなければ null) */
const itJudgedResetLeft = ref<number | null>(null)
let itJudgedResetTimer: ReturnType<typeof setInterval> | null = null
function stopItJudgedReset() {
  if (itJudgedResetTimer !== null) clearInterval(itJudgedResetTimer)
  itJudgedResetTimer = null
  itJudgedResetLeft.value = null
}
/** 運行管理者とのやり取りが終わったか (判定が付いた / 運行管理者が点呼を取り消した) */
const itSettled = computed(() => itCallState.value === 'judged' || itCallState.value === 'cancelled')
watch(itSettled, (settled) => {
  stopItJudgedReset()
  if (!settled) return
  itJudgedResetLeft.value = IT_JUDGED_RESET_S
  itJudgedResetTimer = setInterval(() => {
    itJudgedResetLeft.value = (itJudgedResetLeft.value ?? 1) - 1
    if (itJudgedResetLeft.value <= 0) reset('it-judged-timeout')
  }, 1000)
})
onUnmounted(stopItJudgedReset)

const step = ref<NormalMeasurementStep>('nfc')
// 段が変わるたびに `PC STEP normal.<段>` を端末ログへ (Refs ippoan/alc-app#813)
useStepLog('normal', step)
const employeeId = ref('')
const measurementResult = ref<MeasurementResult | null>(null)
/**
 * 結果カードに出す吹き込みの写真 (手元の Blob)。サーバーに上げた後の `facePhotoUrl` は認証の要る
 * 置き場の URL で、`<img src>` に直接入れると読めず壊れた画像になるので、撮った Blob をそのまま出す
 */
const resultFacePhoto = ref<Blob | null>(null)

// 点呼種別は choice の段 (免許証タッチの直後) で選び終えている (Refs ippoan/alc-app-s3#135)
const tenkoType = ref<TenkoType>('normal')

/**
 * 車検証の段を飛ばして体温へ進む。
 *
 * **種別は上書きしない** — 始業で入ってきた人がスキップしても `pre_operation` のまま
 * 体温へ進む (以前はここで `'normal'` を代入していたため、始業が消えていた。
 * Refs ippoan/alc-app-s3#135)
 */
function skipVehicleStep() {
  clearCarinsAdvanceTimer()
  step.value = 'medical'
}

/**
 * 免許証タッチの直後の段 (choice)。「アルコールチェック / 始業点呼 / 終業点呼」を選ぶ
 * (Refs ippoan/alc-app-s3#135)。
 *
 * **アルコールチェック = 種別なしの測定**。点呼種別の列は NULL を受けない
 * (`migrations/140_normal_tenko_sessions.sql` の CHECK / `015` の NOT NULL) ので、
 * スキップと同じ `'normal'` で記録する
 * (保存経路は増やさない — 既存の完了 PUT / offline-queue をそのまま通る)。
 *
 * **車検証の段へ進むのは始業点呼だけ。** 終業に車検証は要らない (ユーザー判断) ので、
 * 終業点呼はアルコールチェックと同じく車検証を飛ばして体温へ直行する。種別
 * (`'post_operation'`) はそのまま残るので、完了の PUT には終業として載る。
 */
function chooseType(type: TenkoType) {
  tenkoType.value = type
  step.value = type === 'pre_operation' ? 'vehicle' : 'medical'
}

// --- 免許証タッチのその場で打刻する (Refs ippoan/alc-app-s3#135) ---
// 既存の打刻の口 (`~/utils/api.ts` → alc-app の server route → cf-alc-recorder) を
// そのまま通す。新しい API は作らない。
// **何も選ばずに離れても打刻は残る** = 打刻だけの人はタッチして終われる。

/**
 * 同じカードの連続タップで 2 回打刻しないための窓。
 *
 * 値は `useNfcReader.ts` の `DEDUPE_WINDOW_MS` (3000) に揃えてある — 免許証の通り道は
 * 既に「同じ ID を 3 秒以内に再受信したら捨てる」ので、ここだけ別の長さにすると
 * 同じ操作が経路 (PC ブリッジ / CoreS3 直結) によって違う結果になる。
 * `onNfcRead` は `await` を挟むため、1 回目の応答が返る前に 2 回目が段のガードを
 * 通り抜けて届きうる — その取りこぼしをこちら側の窓で止める。
 */
const PUNCH_REPEAT_WINDOW_MS = 3000

/** 打刻できた時刻 (choice の段の上に出す)。null = 打てていない */
const punchedAt = ref<Date | null>(null)
/** 打刻の失敗理由 (赤い帯で出す) */
const punchErrorMessage = ref<string | null>(null)
/** 打刻を見送った理由。オフライン (通信なし) と手入力 (その人の免許証が未登録で、打刻の名目にするカードが無い) */
const punchSkipReason = ref<'offline' | 'manual' | null>(null)
/** 直前に打刻を試みたカードと時刻 (連続タップの除去に使う。表示しないので ref にしない) */
let lastPunchedCardId: string | null = null
let lastPunchedAt = 0

const punchedAtLabel = computed(() => punchedAt.value
  ? punchedAt.value.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })
  : '')

function clearPunchState() {
  punchedAt.value = null
  punchErrorMessage.value = null
  punchSkipReason.value = null
}

/**
 * 打刻失敗の文言。**status を握りつぶさない** — 未ペアリング (資格情報が無い) と
 * 通信障害を同じ文言にすると、現地で「ペアリングすれば直る」と分からない。
 * 打刻の失敗の切り分けはこの component が持つ。
 */
function punchFailureMessage(e: unknown): string {
  const err = e as { punchFailure?: string, status?: number } | undefined
  if (err?.punchFailure === 'unpaired') return deviceUnregisteredMessage
  if (err?.punchFailure === 'forbidden') return 'この端末では打刻できません (ペアリングの種別を確認してください)'
  return err?.status ? `打刻に失敗しました (${err.status})` : '打刻に失敗しました'
}

// 免許証の打刻を画面が書くかの判定に、Vein Station の名乗り (FLAVOR) を見る (`deviceSendsPunch`)
const veinSerial = useVeinSerial()

/**
 * 打刻する (best-effort: 失敗しても投げない)。**点呼を打刻の失敗で止めない**。
 * オフラインでは打たない — 打刻のキューイングはこの段では持たない
 * (未送信の測定結果キューに打刻を混ぜると flush の経路が濁る)。 *
 * 測定の開始レコードがあれば (`activeMeasurementId`) その id を打刻に載せ、打刻と点呼を
 * 1 対 1 で結ぶ (Refs ippoan/alc-app#436)。無い回 (開始の失敗) は今どおり打刻だけ。
 * `cardKind` (分かるときだけ) も載せる — 打刻履歴の免許証/IC の印になる。
 */
async function tryPunch(cardId: string, cardKind?: PunchCardKind) {
  if (!isOnline.value) {
    punchSkipReason.value = 'offline'
    return
  }
  const now = Date.now()
  if (cardId === lastPunchedCardId && now - lastPunchedAt < PUNCH_REPEAT_WINDOW_MS) return
  // **往復を待つ前に**記録する — 応答を待ってから記録すると、待っているあいだに
  // 届いた 2 回目のタップが窓をすり抜けて打刻が 2 行入る
  lastPunchedCardId = cardId
  lastPunchedAt = now
  try {
    await punchTimecard(cardId, activeMeasurementId.value, cardKind)
    punchedAt.value = new Date()
  }
  catch (e) {
    punchErrorMessage.value = punchFailureMessage(e)
  }
}

// PC の今の段を CoreS3 に送り、画面を連動させる (Refs ippoan/alc-app-s3#135)
const { syncStep, sendResult, sendMeasurementId } = useCoreS3Stage()
watch(step, syncStep, { immediate: true })

// 電子車検証の管理番号・車両 ID (タップで保持。段は進めない。Refs ippoan/alc-app-s3#110)
const carinsCertNo = ref<string | undefined>(undefined)
const carinsVehicleId = ref<string | undefined>(undefined)
/** rc= (読み取り失敗、再タップ促し) */
const carinsReadError = ref(false)
const carinsLookup = ref<CarInspectionLookupResponse | null>(null)
/** matched_by === 'none' は別に灰表示するのでここでは判定しない */
const carinsExpiryStatus = computed<LicenseExpiryStatus | null>(() => {
  const expiresOn = carinsLookup.value?.expires_on
  return expiresOn ? checkLicenseExpiryFromString(expiresOn) : null
})

/**
 * 車検の期限の帯は **5 通りのどれかを必ず 1 つ描く** (Refs ippoan/alc-app-s3#135)。
 *
 * 以前は「未登録 / 期限切れ / 期限間近」の 3 分岐しか無く、**期限が有効なとき**と
 * **照合は当たったのに期限が取れなかったとき**はどれにも当たらず、画面には
 * 「車検証: 読取済み」だけが残って期限が出なかった (本番で 2 回報告)。
 * 色は `EXPIRY_TONE_CLASS.banner` の表をそのまま引く (新しい色の表は作らない)。
 */
const carinsExpiryBanner = computed<{ tone: ExpiryTone['tone']; text: string }>(() => {
  if (carinsLookup.value?.matched_by === 'none') return { tone: expiryTone(null).tone, text: '車検証データ未登録' }

  const expiresOn = carinsLookup.value?.expires_on
  const daysLeft = daysUntilExpiry(expiresOn)
  // 照合は当たったのに期限が無い / 読めない (lookup 自体が失敗した場合も含む) — 黙らずに灰で言う
  if (!expiresOn || daysLeft === null) return { tone: expiryTone(null).tone, text: '車検の有効期限を取得できませんでした' }

  const date = expiresOn.replace(/-/g, '/')
  const status = carinsExpiryStatus.value
  const tone = expiryTone(status).tone
  return status === 'expired'
    ? { tone, text: `車検の有効期限が切れています (${date}、${-daysLeft} 日前)` }
    : { tone, text: `車検: ${date} まで (あと ${daysLeft} 日)` }
})

/**
 * 車検証を読めてから体温の段へ自動で進むまでの待ち時間 (Refs ippoan/alc-app-s3#135)。
 *
 * 読めたらボタンを押さずに進むが、**期限の帯 (色付き) を読む時間だけは残す** —
 * 0 にすると期限切れの赤が目に入る前に画面が切り替わる。
 */
const CARINS_AUTO_ADVANCE_MS = 1500
let carinsAdvanceTimer: ReturnType<typeof setTimeout> | null = null
function clearCarinsAdvanceTimer() {
  if (carinsAdvanceTimer === null) return
  clearTimeout(carinsAdvanceTimer)
  carinsAdvanceTimer = null
}

// 電子車検証の段で CoreS3 の NFC_CARINS を直接受ける (新しい component は作らず、
// 免許証の通り道 (useNfcReader) にも流さない。Refs ippoan/alc-app-s3#135)。
// 番号を保持したまま帯を出し、少し置いてから自動で体温の段へ進む
// (Refs ippoan/alc-app-s3#110、#135)。電子車検証の読み取りは CoreS3 のみ (Vein Station・測定台の ATOM S3 には無い機能なので useUsbHub に寄せない。Refs ippoan/alc-app#436)
const offCarinsEvent = useCoreS3Serial().onEvent((name, args) => {
  if (name !== 'NFC_CARINS' || step.value !== 'vehicle') return

  const rc = evtArg(args, 'rc')
  if (rc) {
    // 再タップで上書きされるまで残す。読めていないので自動では進めない
    clearCarinsAdvanceTimer()
    carinsReadError.value = true
    return
  }

  const mgno = evtArg(args, 'mgno')
  const carid = evtArg(args, 'carid')
  carinsReadError.value = false
  // 旧 firmware (引数なし) は番号なしのまま段に留まる
  if (!mgno && !carid) return

  // タイマー中に別のカードがタップされたら、古いタイマーでは進めない
  clearCarinsAdvanceTimer()
  carinsCertNo.value = mgno || undefined
  carinsVehicleId.value = carid || undefined
  carinsLookup.value = null
  lookupCarInspection(carinsCertNo.value, carinsVehicleId.value)
    .then((res) => { carinsLookup.value = res })
    // lookupCarInspection 自身が失敗を吸収する契約だが、テストの直接モック等でも
    // 確実に警告なしで進めるため二重に守る
    .catch(() => { carinsLookup.value = null })
    .finally(() => {
      // 読めたら自動で次の段へ (lookup が失敗しても点呼は止めない)。
      // 待っている間に段が変わっていたら何もしない
      if (step.value !== 'vehicle') return
      clearCarinsAdvanceTimer()
      carinsAdvanceTimer = setTimeout(() => {
        carinsAdvanceTimer = null
        step.value = 'medical'
      }, CARINS_AUTO_ADVANCE_MS)
    })
})
onUnmounted(offCarinsEvent)
onUnmounted(clearCarinsAdvanceTimer)
// 段が vehicle から離れたらタイマーを捨てる (戻ってきたときに二重に進まない)
watch(step, (s) => { if (s !== 'vehicle') clearCarinsAdvanceTimer() })

const saveError = ref<string | null>(null)
const isSaving = ref(false)
const saveStatus = ref<'saved' | 'queued' | null>(null)

// 免許証有効期限
const licenseExpiryDate = ref<Date | null>(null)
const licenseExpiryStatus = ref<LicenseExpiryStatus | null>(null)

// オフライン同期
const { isOnline, pending, isSyncing, save: offlineSave, syncQueue } = useOfflineSync()

// シングルトン再呼出で共有状態取得
const { isSyncing: isFaceSyncing, sync: faceSync } = useFaceSync()

// 手動入力フォールバック
const manualIdInput = ref('')
const useManualInput = ref(false)

// 測定レコード早期作成
const activeMeasurementId = ref<string | null>(null)

// 録画 (measuring ステップ用)。配線は `useBlowVideoRecording` に括り出してあり、
// キオスク (自動点呼・遠隔点呼) も同じものを使う (Refs ippoan/alc-app#349)
const {
  videoRef: measuringVideoRef,
  isCameraActive: isMeasuringCameraActive,
  isRecording,
  videoStoreId,
  uploadStatus: videoUploadStatus,
  retryPendingUploads: retryPendingVideoUploads,
  startCamera: startMeasuringCamera,
  stopCamera: stopMeasuringCamera,
  onAlcStateChange,
  snapshot: takeBlowSnapshot,
  takeMeasuringPhoto,
  finishRecording: finishVideoRecording,
  uploadRecording: uploadVideoRecording,
  reset: resetVideoRecording,
} = useBlowVideoRecording()

/** 測定開始レコードを作成 (best-effort: 失敗しても測定フローは続行) */
async function tryStartMeasurement(empId: string) {
  console.log('[Measurement] tryStartMeasurement called, isOnline:', isOnline.value)
  if (!isOnline.value) return
  try {
    const m = await startMeasurement(empId)
    activeMeasurementId.value = m.id
    // CoreS3 が点呼中の体温・血圧・アルコールの記録にこの id を載せる (サーバが測定に結ぶ)
    sendMeasurementId(m.id)
    console.log('[Measurement] startMeasurement success, id:', m.id)
  } catch (e) {
    console.warn('[Measurement] startMeasurement failed:', e)
    activeMeasurementId.value = null
  }
}

// NFC 読み取り → employee UUID を解決
const employeeName = ref('')
const approvalError = ref<string | null>(null)

/**
 * 段が `nfc` のまま本人確認の照会 (社員の照合 → 測定の開始 → 打刻) を待っている件数
 * (Refs ippoan/alc-app#387)。入口は 3 つ — カードのタッチ・手入力・機体で読んだ社員証。
 * どれも応答が返るまで `step` は `nfc` のままなので、「待機中」の判定には段だけでなくこれも要る。
 * 照会中に届いた 2 回目 (タッチ・決定の二度押し・候補の氏名) は**受けない** (`isIdentifying`)。
 * 受けると測定の開始が 2 本立ち、打刻は 1 本目に、結果は 2 本目に付く — 1 本目が「測定中」の
 * まま打刻履歴に残る (2026-12-11 に Vein Station の dev 端末で実測: 開始 2 回・打刻 1 回)
 */
const identityLookups = ref(0)
/** 照会中か。入口 3 つの先頭で見て、照会中なら何もしない */
const isIdentifying = () => identityLookups.value > 0

/**
 * 社員が決まったところから種別の選択 (choice) の手前までの共通部分。
 * **打刻は含まない** — 打刻が要るかどうかは入口ごとに違う (免許証のタッチは打つ、
 * 手入力と IC カードは打たない)。
 *
 * **顔データの同期は待たない** (Refs ippoan/rust-alc-api#644)。待っていたころは
 * 読み取りから `choice` が出るまで**実測 1.5〜6.2 秒**かかっていた —
 * `getFaceData()` が承認済み**全社員ぶん**の embedding を返すため。
 *
 * 待たなくて成立するのは、**顔認証が走るのは体温の後**だから。`choice` を出した
 * 時点ではまだ要らず、背景の同期はそれまでに終わる。間に合わなかった場合の
 * 落ち方 (`verified: false`) は、同期が失敗したときと同じで新しくはない。
 */
async function prepareMeasurementFor(emp: { id: string, name: string }) {
  employeeId.value = emp.id
  employeeName.value = emp.name
  await tryStartMeasurement(emp.id)
  // **await しない。** 失敗は useFaceSync が syncError に畳むので握り潰してよい
  void faceSync()
}

/**
 * NFC の読み取り。`source` は**誰が読んだか** (Refs ippoan/rust-alc-api#644)。
 *
 * # なぜ `source` で打刻を出し分けるのか
 *
 * **機体が自分で打刻を送る構成 (CoreS3・LAN 版の打刻端末) では、その時点でサーバ側に
 * 打刻が既に入っている** — ここで重ねて打つと**同じ 1 タップが 2 行**になる
 * (免許証のチップ付き + チップ無し)。
 *
 * **それ以外 (Vein Station 版・NFC ブリッジ (9876)・血圧測定台) は、ここで打たないと
 * 打刻が丸ごと消える**。WebSerial の無い環境 (Android WebView) はブリッジしか無く、
 * **Android 版が入ったときの唯一の打刻口**になる。
 *
 * 判定は `deviceSendsPunch` の 1 か所 (IC カードの `useHubTimecardPunch` と共有)。
 * **`source` が無い・機体の FLAVOR が分からないときは打つ。** 判断材料が無いなら
 * 「打刻が消える」より「2 行になる」方が軽い (消えた打刻は後から作れないが、重複は消せる)。
 */
async function onNfcRead(nfcId: string, expiryDate?: Date, source?: NfcReadSource, cardType?: NfcReadEvent['card_type']) {
  // **測定中のタップで段が巻き戻らないようにする。このガードを外さない**
  // (Refs ippoan/alc-app-s3#135)
  if (step.value !== 'nfc' || isIdentifying()) return
  beginIdentify()
  approvalError.value = null
  clearPunchState()
  // IT点呼 の本人確認は免許証だけ。`cardType` は**その読み取り自身**が運んできた値で、
  // 免許証イベントから作られた read にしか載らない (素の読み取り = undefined も断る)。
  // 通常点呼では見ない
  if (props.itMode && cardType !== 'driver_license') {
    approvalError.value = IT_LICENSE_ONLY_MESSAGE
    return
  }
  if (expiryDate) {
    licenseExpiryDate.value = expiryDate
    licenseExpiryStatus.value = checkLicenseExpiry(expiryDate)
  }
  identityLookups.value += 1
  try {
    const emp = await getEmployeeByNfcId(nfcId)
    await prepareMeasurementFor(emp)
    identityMethod.value = cardType === 'driver_license' ? IDENTITY_METHOD.LICENSE : IDENTITY_METHOD.NFC_CARD
    // 打刻は best-effort。**失敗しても種別の選択へ必ず進む**
    if (!deviceSendsPunch(source, veinSerial.deviceInfo.value?.flavor)) await tryPunch(nfcId, cardType === 'driver_license' ? 'license' : undefined)
    step.value = 'choice'
  } catch (e) {
    const msg = employeeLookupFailureMessage(e, employeeNotFoundByNfc(nfcId))
    console.error(msg)
    approvalError.value = msg
  } finally {
    identityLookups.value -= 1
  }
}

/** 待機中 (免許証のタッチ待ち) か。呼び出し元が別の導線を出してよいのはこの間だけ */
const isIdle = computed(() => step.value === 'nfc')
// ファームの更新を始めてよいかの材料 (Refs ippoan/alc-app#403)。待機中でなければ機体を使用中
useKioskScreen().declareDeviceBusy(() => !isIdle.value)

// 本番 flip 後の新版への載せ替えを、待機中のこの画面でも許す (Refs ippoan/alc-app#387)。
// 通常点呼・IT点呼 のタブはカードのタッチを待って開いたままになるので、申告しないと古い版を
// 永久に掴み続ける。**`isIdle` より狭い** — 段が `nfc` でも、リロードで失うものがある間は下ろす:
// 本人確認の照会中 / 手入力の欄に文字が在る /
// 未送信の測定や顔データを同期している
const reloadSafe = computed(() => step.value === 'nfc'
  && identityLookups.value === 0
  && manualIdInput.value === ''
  && !isSyncing.value
  && !isFaceSyncing.value)
useKioskScreen().declareSafeToReload(reloadSafe)

/**
 * **社員を指定して**測定へ入る (Refs ippoan/rust-alc-api#644)。
 *
 * IC カードは USB の機体にかざされ、社員は呼び出し元 (`useHubTimecardPunch` の照会・
 * 打刻の行) が引いてある — `onNfcRead` は通らない。そこで「照合」を抜いた残り
 * (測定レコードの作成 → 顔データ同期 → 体温) をここから始める。
 *
 * `punchCardId` = 画面が打刻を書く構成のときだけ渡されるカード (Refs ippoan/alc-app#436)。
 * 渡されたら測定の開始の後に `tryPunch` で打刻し、測定の id を載せる (打刻と点呼が 1 対 1)。
 * **機体が自分で送る構成では渡されない** (ここで打つと同じタップで打刻が 2 行入る)。
 * `punchCardKind` = そのカードの種別 (機体の `card_kind=`)。打刻に載せ、打刻履歴の IC の印にする。
 *
 * 呼び出し元が段を知らずに呼んでも巻き戻らないよう、`onNfcRead` と**同じガード**を
 * 置く (Refs ippoan/alc-app-s3#135)。始められたかを返す。
 *
 * 呼び出し元はこの端末に繋いだ機体が読んだカードだけ (別の端末の打刻からは始めない) ので、
 * 本人確認の方法は常に `ic_card`。
 */
async function startForEmployee(id: string, name: string, punchCardId: string | null = null, punchCardKind?: PunchCardKind): Promise<boolean> {
  // IT点呼 の本人確認は免許証だけ (IC カードの打刻からは始めない)
  if (props.itMode) return false
  if (step.value !== 'nfc' || isIdentifying()) return false
  approvalError.value = null
  clearPunchState()
  identityLookups.value += 1
  try {
    await prepareMeasurementFor({ id, name })
    // 打刻は best-effort (失敗しても測定へ進む)。測定の開始の後なので測定の id が載る
    if (punchCardId !== null) await tryPunch(punchCardId, punchCardKind)
  } finally {
    identityLookups.value -= 1
  }
  identityMethod.value = IDENTITY_METHOD.IC_CARD
  // IC カードの打刻は免許証の確認を経ていないので、点呼 (始業/終業) には入れない。
  // 「〈名前〉さんのアルコールチェックへ」の文言どおり、種別なしの測定へ直行する
  // (Refs ippoan/rust-alc-api#644)
  chooseType('normal')
  return true
}

// --- 携帯をかざして点呼 (Refs ippoan/alc-app#1250)。検算とカードの見きわめは `useHubTimecardPunch` ---

const phoneNfcActive = usePhoneNfcSetting().active
/** かざした携帯で始めてよいか (通常点呼の最初の段で、まだ誰も始めていない) */
const phoneNfcReady = computed(() => phoneNfcActive.value && !props.itMode && !isDemoMode.value && isOnline.value
  && step.value === 'nfc' && identityLookups.value === 0)

// 結果の画面や測定の途中でタブを移った回も「終わった」に数える (置いたままの携帯で、続けて自動では始めない)
onUnmounted(() => { if (employeeId.value) notePhoneNfcMeasured(employeeId.value, Date.now()) })

/** 「〇〇さんで始めますか」を閉じるまで */
const PHONE_ASK_MS = 30_000
/** 「〇〇さんで始めますか」を出している人 */
const phoneAsk = ref<{ name: string, answer: (yes: boolean) => void } | null>(null)

/** 自動で始めずに、名前を確かめる。触らない・別の読み取りや入口が始まったら false */
function askPhone(name: string): Promise<boolean> {
  return new Promise((resolve) => {
    const answer = (yes: boolean) => {
      clearTimeout(timer)
      phoneAsk.value = null
      resolve(yes)
    }
    const timer = setTimeout(answer, PHONE_ASK_MS, false)
    phoneAsk.value = { name, answer }
  })
}
const closePhoneAsk = () => phoneAsk.value?.answer(false)
onUnmounted(closePhoneAsk)

/** 機体のカード以外の入口で始まった */
function beginIdentify() {
  closePhoneAsk()
  emit('identify')
}

/** 携帯で始めた今の測定の印。`reset` で外れる */
let phoneSession: object | null = null

/** 検算の通った携帯の人で始める。打刻は、一緒に読めたカードを見きわめた後に `punch` で書く */
async function startForPhone(person: PhoneTenkoPerson): Promise<PhoneStart | null> {
  if (!phoneNfcReady.value) return null
  approvalError.value = null
  if (needsPhoneNfcConfirm(person.employee_id, Date.now()) && !(await askPhone(person.name))) return null
  if (!phoneNfcReady.value) return null
  clearPunchState()
  identityLookups.value += 1
  await prepareMeasurementFor({ id: person.employee_id, name: person.name })
  identityLookups.value -= 1
  identityMethod.value = IDENTITY_METHOD.PHONE
  step.value = 'choice'
  const session = phoneSession = {}
  const measurementId = activeMeasurementId.value
  return {
    async punch(card) {
      const cardId = card?.cardId ?? person.nfc_id
      if (phoneSession === session) {
        if (cardId) await tryPunch(cardId, 'phone')
        else punchSkipReason.value = 'manual'
      }
      // もう次の人の画面なので、結果は出さずに打刻だけ残す
      else if (cardId) await punchTimecard(cardId, measurementId, 'phone').catch(() => console.warn('[Measurement] 携帯で始めた測定の打刻に失敗'))
    },
    abort(message) {
      if (phoneSession !== session || !INTERRUPTIBLE_STEPS.has(step.value)) return
      reset('phone-mismatch')
      approvalError.value = message
    },
  }
}

/** 最初の画面に、携帯の読み取りの案内を出す */
function showPhoneNotice(message: string) {
  closePhoneAsk()
  // 測定中に読めた分は出さない (次の人の最初の画面に残ってしまう)
  if (step.value === 'nfc') approvalError.value = message
}

/** 機体でカードか携帯の読み取りが始まった: 選びかけの「携帯で点呼」と「始めますか」をやめる */
function onHubRead() {
  phoneTenko.value?.cancel()
  closePhoneAsk()
}

defineExpose({ isIdle, startForEmployee, phoneNfcReady, startForPhone, showPhoneNotice, onHubRead })

// 手動入力 (社員番号のキーパッド + 氏名の候補、`EmployeeCodePicker`)。通常点呼・IT点呼 のどちらでも使える
const manualError = ref<string | null>(null)

/** 候補の氏名を押した: その人で始める (照会は済んでいる) */
function onManualPick(emp: ApiEmployee) {
  return startManual(async () => emp, emp.code ?? '')
}

/** キーパッドの「決定」: 打った番号そのままで照会する (氏名の一覧が読めないときの道) */
function onManualSubmit() {
  const input = manualIdInput.value.trim()
  if (!input) return
  return startManual(() => getEmployeeByCode(input), input)
}

/** `method` は手入力か、携帯で点呼 */
async function startManual(
  find: () => Promise<Pick<ApiEmployee, 'id' | 'name'> & { nfc_id?: string | null }>,
  input: string,
  method: IdentityMethod = IDENTITY_METHOD.MANUAL,
) {
  if (step.value !== 'nfc' || isIdentifying()) return
  beginIdentify()
  manualError.value = null
  approvalError.value = null
  clearPunchState()
  identityLookups.value += 1
  try {
    const emp = await find()
    await prepareMeasurementFor(emp)
    identityMethod.value = method
    // 打刻はカードで社員を引くので、その人の免許証 (nfc_id) を名目にして、種別で手入力・携帯と分かるようにする。
    // 免許証が未登録の人は打刻できない
    if (emp.nfc_id) await tryPunch(emp.nfc_id, method === IDENTITY_METHOD.PHONE ? 'phone' : 'manual')
    else punchSkipReason.value = 'manual'
    step.value = 'choice'
  } catch (e) {
    manualError.value = employeeLookupFailureMessage(e, employeeNotFoundByCode(input))
  } finally {
    identityLookups.value -= 1
  }
}

/**
 * 携帯で点呼 (Refs ippoan/alc-app#1237): この端末の「机の上」の基準。使わない端末 (既定)・基準を合わせていない端末・
 * IT点呼 は null で、部品ごと置かない。ビーコンを出すのは `pages/index.vue` (画面全体で 1 本)
 */
const phoneDeskMin = props.itMode ? null : phoneTenkoDeskMin(usePhoneTenkoSettings().settings.value)

/**
 * 携帯の名前を押した後に、社員番号を打った・カードや手入力の照会が始まったら、携帯のほうをやめる。別の人が
 * 始めたのに、押してあった携帯の人で先へ進まないように。照会が失敗しても戻さない (もう一度押してもらう)
 */
const phoneTenko = ref<{ cancel: () => void } | null>(null)
watch([manualIdInput, identityLookups], () => phoneTenko.value?.cancel(), { flush: 'sync' })
// 社員番号を打ち始めたら、検算中の携帯でも始めない
watch(manualIdInput, (typed) => { if (typed) beginIdentify() }, { flush: 'sync' })

/** 本人の携帯が机の上に在ると確かめられた。カード・手入力の照会が先に始まっていれば、そちらで進む (`startManual` のガード) */
function onPhonePick(person: { employee_id: string, name: string, nfc_id: string | null }) {
  return startManual(async () => ({ id: person.employee_id, name: person.name, nfc_id: person.nfc_id }), '', IDENTITY_METHOD.PHONE)
}

// BLE Medical Gateway
const {
  latestTemperature: bleTemperature,
  latestBloodPressure: bleBloodPressure,
  // FC-1200 の進み。**待機画面からでも立つ** (#295 で購読を wire() の外へ出した)
  alcoholStage,
} = useBleGateway()

// 本人確認の前に届いたアルコール測定の通知 (Refs ippoan/rust-alc-api#644)。
// wire() には触らない — StrayAlcoholModal.vue に表示・タイマーを全部持たせる
const { latest: strayAlcohol } = useStrayAlcohol()

// この端末で血圧計を使うか (Refs ippoan/alc-app-s3#135)
const { bpEnabled } = useBloodPressureSetting()
// 体温の段の名前は、BleStatus が自動で進む条件に使うのと同じ `showBpUi` で決める
// (`bpEnabled` では CoreS3 キオスクが常に false で、血圧を待っているのに「体温」と出ていた)
const { showBpUi } = useBpUiEnabled()

// 医療ステップ: BLE / 手動入力 タブ
const medicalInputTab = ref<'ble' | 'manual'>('ble')
watch(isDemoMode, (v) => {
  if (v) medicalInputTab.value = 'manual'
}, { immediate: true })

// 手動入力の医療データ (BLE未接続フォールバック用)
const manualMedicalData = ref<import('~/types').SubmitMedicalData | null>(null)
const medicalInputSource = ref<'ble' | 'manual' | null>(null)
/** 体温の段を「スキップ」したか。完了の保存で `medical_skipped` を送り、点呼の一覧に「スキップ」と出す */
const medicalSkipped = ref(false)
// 体温計がつながっていた機体の名前 (CoreS3 / Vein Station)。「次へ」の時点で控え、結果の札に出す。
// 機体によらず「CoreS3」と出ていた (Refs ippoan/alc-app#735)
const { thermo: thermoHub } = useUsbHub()
const medicalSourceLabel = ref<string | null>(null)

onMounted(() => {
  // 録画: 7日超のローカル録画を削除 + 未アップロード分をリトライ
  void retryPendingVideoUploads()
})

// BLE 体温・血圧を取得時に即レコード更新（best-effort）
watch(bleTemperature, (t) => {
  console.log('[Measurement] bleTemperature changed:', t?.value, 'activeMeasurementId:', activeMeasurementId.value)
  if (t && activeMeasurementId.value) {
    updateMeasurement(activeMeasurementId.value, {
      temperature: t.value,
      medical_measured_at: t.measuredAt.toISOString(),
    })
      .then(() => console.log('[Measurement] temperature saved'))
      .catch(e => console.error('[Measurement] temperature update failed:', e))
  }
})

watch(bleBloodPressure, (bp) => {
  console.log('[Measurement] bleBloodPressure changed:', bp, 'activeMeasurementId:', activeMeasurementId.value)
  if (bp && activeMeasurementId.value) {
    updateMeasurement(activeMeasurementId.value, {
      systolic: bp.systolic,
      diastolic: bp.diastolic,
      pulse: bp.pulse,
      medical_measured_at: bp.measuredAt.toISOString(),
    })
      .then(() => console.log('[Measurement] blood pressure saved'))
      .catch(e => console.error('[Measurement] blood pressure update failed:', e))
  }
})

// BLE ステップ → 次へ or スキップ
function onMedicalNext() {
  medicalInputSource.value = 'ble'
  medicalSourceLabel.value = thermoHub.label.value
  step.value = 'measuring'
}
function onMedicalSkip() {
  medicalSkipped.value = true
  medicalInputSource.value = null
  medicalSourceLabel.value = null
  step.value = 'measuring'
}

// 手動入力 → 次へ
function onManualMedicalSubmit(data: import('~/types').SubmitMedicalData) {
  manualMedicalData.value = data
  medicalInputSource.value = 'manual'
  medicalSourceLabel.value = null
  step.value = 'measuring'
}

// 段の移り変わりを残す。`[Measurement]` は診断ログとしてサーバーへ送られるので、点呼が未完了で
// 止まった回にどの段で止まったかを後から追える (Refs #676)
watch(step, (s, prev) => console.log('[Measurement] step', prev, '->', s))

// measuring ステップでカメラ起動/停止 (デモモードは FC-1200 の state 変化が来ないので即録画)
watch(step, async (s, prev) => {
  if (s === 'measuring') {
    await startMeasuringCamera({ recordImmediately: isDemoMode.value })
  } else if (prev === 'measuring') {
    stopMeasuringCamera()
  }
})

// FC-1200 測定結果 → BLE 医療データ / 手動入力データをマージ → API に保存
async function onMeasurementResult(result: MeasurementResult) {
  // 保存する測定の id は**最初に控える**。結果画面は保存中も「次の測定へ」(reset) を出しているので、
  // 写真のアップロード等を待つ間に押されると `activeMeasurementId` が null に戻る。後から読むと
  // 完了の PUT が `/measurements/null` (404) になり、作り直しの経路で別の測定に点呼が付いて、
  // 始めた測定は started のまま残っていた (2026-11-12 に 2 件。Refs #676)
  const savingId = activeMeasurementId.value
  // 本人確認の方法・体温の入れ方も同じ理由で控える (`reset` が消すので、後から読むと点呼の記録で空になる)
  const savingIdentityMethod = identityMethod.value
  const savingMedicalSkipped = medicalSkipped.value
  const savingMedicalManual = medicalInputSource.value === 'manual'
  // 吹き込みの写真。FC-1200 が測定中 (measuring) に入った瞬間に撮った控えを使う
  // (顔がまだ機器の前にある)。控えが無ければここで撮る — 録画を止めるとカメラが落ちるので
  // その前に。upload は保存の中で行う (中断された測定の写真をサーバーに残さないため)
  const blowPhoto = takeMeasuringPhoto() ?? await takeBlowSnapshot().catch(() => null)
  resultFacePhoto.value = blowPhoto
  result.tenkoType = tenkoType.value
  result.carinsCertNo = carinsCertNo.value
  result.carinsVehicleId = carinsVehicleId.value
  // BLE Medical Gateway のデータをマージ
  if (bleTemperature.value) {
    result.temperature = bleTemperature.value.value
  }
  if (bleBloodPressure.value) {
    result.systolic = bleBloodPressure.value.systolic
    result.diastolic = bleBloodPressure.value.diastolic
    result.pulse = bleBloodPressure.value.pulse
  }
  // BLE データがない場合は手動入力データをマージ
  if (!bleTemperature.value && manualMedicalData.value?.temperature !== undefined) {
    result.temperature = manualMedicalData.value.temperature
  }
  if (!bleBloodPressure.value && manualMedicalData.value) {
    if (manualMedicalData.value.systolic !== undefined) result.systolic = manualMedicalData.value.systolic
    if (manualMedicalData.value.diastolic !== undefined) result.diastolic = manualMedicalData.value.diastolic
    if (manualMedicalData.value.pulse !== undefined) result.pulse = manualMedicalData.value.pulse
  }
  if (manualMedicalData.value?.medical_measured_at && !bleTemperature.value && !bleBloodPressure.value) {
    result.medicalMeasuredAt = new Date(manualMedicalData.value.medical_measured_at)
  }
  if (bleTemperature.value || bleBloodPressure.value) {
    const times = [
      bleTemperature.value?.measuredAt,
      bleBloodPressure.value?.measuredAt,
    ].filter((t): t is Date => t !== undefined)
    if (times.length > 0) {
      result.medicalMeasuredAt = times.sort((a, b) => b.getTime() - a.getTime())[0]
    }
  }

  measurementResult.value = result
  step.value = 'result'

  // 録画停止 + ローカル保存 (カメラもここで落ちる)
  await finishVideoRecording(employeeId.value, savingId || undefined)

  isSaving.value = true
  saveError.value = null
  saveStatus.value = null
  // IT点呼 の通話の部屋の id (= 完了の PUT が作った点呼の記録)。通常点呼では使わない
  let itSessionId: string | null = null
  try {
    console.log('[Measurement] savingId:', savingId, 'isOnline:', isOnline.value)
    if (savingId && isOnline.value) {
      // 吹き終わりの写真を保存して測定に載せる (失敗しても測定の保存は止めない。オフラインは対象外)
      if (blowPhoto) {
        try {
          result.facePhotoUrl = await uploadFacePhoto(blowPhoto)
        }
        catch (e) {
          console.warn('[Measurement] blow photo upload failed:', e)
        }
      }
      // started レコードを completed に更新
      const updateData: Record<string, unknown> = {
        status: 'completed',
        alcohol_value: result.alcoholValue,
        result_type: result.resultType,
        device_use_count: result.deviceUseCount,
        face_photo_url: result.facePhotoUrl,
        measured_at: result.measuredAt.toISOString(),
        temperature: result.temperature,
        systolic: result.systolic,
        diastolic: result.diastolic,
        pulse: result.pulse,
        medical_measured_at: result.medicalMeasuredAt?.toISOString(),
        face_verified: null,
        medical_manual_input: savingMedicalManual ? true : undefined,
        record_as_tenko: true,
        tenko_type: result.tenkoType ?? 'normal',
        carins_cert_no: result.carinsCertNo,
        carins_vehicle_id: result.carinsVehicleId,
      }
      // **通常点呼では key ごと足さない** (body を今までと同一に保つ)
      if (itActive.value) updateData.tenko_method = IT_TENKO_METHOD
      // IT点呼 を選べる回は点呼の記録を確定待ちにする (`tenko_method` は確定のときに送る)
      if (canOfferItChoice()) updateData.defer_tenko = true
      // 本人確認の方法は IT点呼 に限らず送る。**値が無い回は key ごと足さない**
      if (savingIdentityMethod) updateData.identity_method = savingIdentityMethod
      // 体温の段をスキップした回だけ送る。**スキップしていない回は key ごと足さない**
      if (savingMedicalSkipped) updateData.medical_skipped = true
      // carins の番号は console に出さない (simplify-reviewer の検査点、Refs ippoan/alc-app-s3#110)
      const loggableUpdateData: Record<string, unknown> = { ...updateData }
      delete loggableUpdateData.carins_cert_no
      delete loggableUpdateData.carins_vehicle_id
      console.log('[Measurement] updateMeasurement PUT data:', JSON.stringify(loggableUpdateData))
      const saved = await updateMeasurement(savingId, updateData)
      if (itActive.value) itSessionId = saved.tenko_session_id ?? null
      console.log('[Measurement] updateMeasurement success')
      saveStatus.value = 'saved'
      // 保存中に「次の測定へ」で戻った回は出さない (確定はサーバーの見回りが済ませる)
      if (saved.tenko_pending === true && activeMeasurementId.value === savingId) openItOffer(savingId)

      // 録画をバックグラウンドでアップロード (録画が無ければ何もしない)
      uploadVideoRecording(savingId)
    } else {
      // オフラインまたは activeMeasurementId なし → 従来のフロー
      console.log('[Measurement] fallback to offlineSave')
      saveStatus.value = await offlineSave(result, undefined, savingId || undefined, videoStoreId.value || undefined)
    }
  } catch (e) {
    // 更新失敗時はオフラインキューにフォールバック
    console.error('[Measurement] updateMeasurement failed:', e)
    try {
      saveStatus.value = await offlineSave(result, undefined, savingId || undefined, videoStoreId.value || undefined)
    } catch (e2) {
      saveError.value = e2 instanceof Error ? e2.message : '保存エラー'
      console.warn('測定結果の保存に失敗:', e2)
    }
  } finally {
    isSaving.value = false
  }

  // IT点呼: 点呼の記録ができていれば運行管理者との通話へ (検知ありでも進む — 判定は
  // 運行管理者がする)。できていなければ通話には進まず、結果画面に案内を出す。
  // オフライン・保存失敗の測定は上の再送のとおり**通常点呼として**記録される
  // (通話も判定も無いので IT点呼 としては成立していない)
  if (itCall && itActive.value) {
    if (itSessionId) void itCall.start(itSessionId)
    else itCallNotStarted.value = true
  }

  sendResult(result)
}

/**
 * IT点呼 で運行管理者の判定を待っているあいだか。**このあいだは `ResultCard` を出さない** —
 * あの中の「次の測定へ」は「点呼が済んだ」と読める。判定前に出る口は、未完了であることを
 * 明示した「未完了のまま終了」と、通話のつなぎ直しだけにする。
 *
 * **IT点呼 に進むと決まった時点から判定が付く (か取り消される) までずっと** (保存中・通話を開いている途中・
 * 通話中・通話を開けなかった `unavailable` のどれでも)。以前は `connecting` / `calling` と
 * 保存中だけを見ていたため、それ以外の瞬間に「次の測定へ」が出うる形だった
 * (判定待ちのまま残った IT点呼 の調査。Refs ippoan/alc-app-s3#352)。
 * 点呼の記録が無く通話に進めなかった回 (`itCallNotStarted`) は判定を待つものが無いので含めない
 * (オフライン・保存失敗の測定は通常点呼として記録される)。
 */
const itAwaitingJudgment = computed(() => itActive.value
  && !itSettled.value
  && !itCallNotStarted.value)
/**
 * 「未完了のまま終了」の確認を出しているか。判定待ちの画面のボタンはこれ 1 つだけなので、
 * 「終わり」と読んで押され、通話の直後に部屋が消えて判定待ちのまま残っていた
 * (Refs ippoan/alc-app-s3#352)。押したら確認を挟み、既定は「戻る」
 */
const itCallEndConfirming = ref(false)
function askItCallEnd() {
  itCallEndConfirming.value = true
  console.info('[Measurement] it-call-end confirm shown')
}
function cancelItCallEnd() {
  itCallEndConfirming.value = false
  console.info('[Measurement] it-call-end confirm: back')
}
function confirmItCallEnd() {
  itCallEndConfirming.value = false
  console.info('[Measurement] it-call-end confirm: end')
  reset('it-call-end')
}
// 確認を出している間に判定が付いた・判定待ちでなくなったら、確認は閉じる
watch(() => itAwaitingJudgment.value, (awaiting) => { if (!awaiting) itCallEndConfirming.value = false })

/** IT点呼 の通話を開いている途中か通話中 (ボタン由来の reset を受けない) */
const itCallLive = computed(() => itActive.value
  && (itCallState.value === 'connecting' || itCallState.value === 'calling'))
/** 通話が切れた / signaling に断られた (再接続のボタンを出す。`TenkoKiosk.vue` と同じ) */
const itCallBroken = computed(() => itCall !== null
  && (itCall.isDisconnected.value || itCall.error.value !== null))

/**
 * フッタに「キャンセル」を出すか (Refs ippoan/rust-alc-api#644)。
 *
 * **`result` では出さない。** あの段では測定が**もう保存されている**ので、
 * 「キャンセル」と書くと**記録を取り消せるように読める** (実際は待機画面へ戻るだけ)。
 * しかも `ResultCard` が同じ `reset()` を**「次の測定へ」**として既に出しているので、
 * 退路も失われない。
 *
 * `nfc` で出さないのは従来どおり (やめる対象の流れがまだ無い)。
 */
const showCancel = computed(() => step.value !== 'nfc' && step.value !== 'result')

/**
 * 待機画面へ戻る口がどこから呼ばれたか (診断ログに出す)。
 * - `next`: 結果の画面の「次の測定へ」 / `finish`: 「IT点呼 / 終了」の「終了」 /
 *   `cancel`: 測定途中の「キャンセル」 — **ボタン由来**。IT点呼 の通話中は受けない
 * - `phone-mismatch`: 携帯で始めた直後に、別の人のカードが重なっていたと分かった
 * - `it-call-end`: 判定待ちの画面の「未完了のまま終了」 / `it-judged-timeout`: 判定・取消の後の自動戻り
 */
type ResetBy = 'phone-mismatch' | 'next' | 'finish' | 'cancel' | 'it-call-end' | 'it-judged-timeout'
const RESET_BLOCKED_DURING_IT_CALL: ReadonlySet<ResetBy> = new Set(['next', 'finish', 'cancel'])

/**
 * 結果を持たない段 (この段でやめた測定は「中断」として送る。Refs ippoan/alc-app#857)。
 * 結果の段・保存中・確定待ち・IT点呼 は送らない — 結果を持つ回は完了の PUT が記録する
 */
const INTERRUPTIBLE_STEPS: ReadonlySet<NormalMeasurementStep> = new Set(['choice', 'vehicle', 'medical', 'measuring'])
/** 「中断」を送った測定の id。同じ id に 2 回送らない (pagehide の後の unmount 等) */
const interruptSentIds = new Set<string>()

/**
 * 途中でやめた測定を「中断」としてサーバへ送る (Refs ippoan/alc-app#857)。打刻履歴が「確定待ち」の
 * まま続きがあるように見えないため。`cancel` = 「キャンセル」ボタン / `left` = 画面を離れた
 * (keepalive 付き — ページが消えても送り切る)。結果は待たず、失敗は捨てる (届かなかった回は
 * 打刻履歴の側が測定の開始からの経過時間で「中断」と見なす)
 */
function sendInterrupted(reason: 'cancel' | 'left') {
  const id = activeMeasurementId.value
  if (!id || interruptSentIds.has(id)) return
  if (!INTERRUPTIBLE_STEPS.has(step.value) || isSaving.value || measurementResult.value) return
  if (tenkoPending.value || itActive.value) return
  interruptSentIds.add(id)
  const body = { status: 'interrupted', interrupt_reason: reason }
  void (async () => {
    try {
      await (reason === 'left' ? updateMeasurement(id, body, { keepalive: true }) : updateMeasurement(id, body))
    }
    catch (e) {
      console.warn('[Measurement] interrupted PUT failed:', e)
    }
  })()
}

const onPageHide = () => sendInterrupted('left')
onMounted(() => window.addEventListener('pagehide', onPageHide))
onUnmounted(() => {
  window.removeEventListener('pagehide', onPageHide)
  sendInterrupted('left')
})

// リセット
function reset(by: ResetBy) {
  // IT点呼 の判定待ちで戻る回は 1 行残す (端末のログは R2 に上がるので、判定待ちのまま残った
  // 点呼がどの口から戻ったかを後から追える。Refs ippoan/alc-app-s3#352)
  if (itAwaitingJudgment.value) console.warn(`[Measurement] reset during IT call by ${by}`)
  // 通話中に「次の測定へ」等が届いても切らない (判定待ちの画面には出していない口。念のための守り)
  if (itCallLive.value && RESET_BLOCKED_DURING_IT_CALL.has(by)) return
  // 結果を持たない段の「キャンセル」は「中断」として送る (下で id が null に戻る前に)
  if (by === 'cancel' || by === 'phone-mismatch') sendInterrupted('cancel')
  // 取り違えで取り消した回は「終わった」に数えない (本人がすぐかざし直せる)
  if (by !== 'phone-mismatch') notePhoneNfcMeasured(employeeId.value, Date.now())
  phoneSession = null
  stopItJudgedReset()
  itCallEndConfirming.value = false
  itCall?.stop()
  itCallNotStarted.value = false
  stopItOfferTimer()
  tenkoPending.value = false
  itOfferSecondsLeft.value = 0
  tenkoConfirming.value = false
  tenkoNotice.value = null
  itChosen.value = false
  identityMethod.value = null
  step.value = 'nfc'
  employeeId.value = ''
  employeeName.value = ''
  tenkoType.value = 'normal'
  manualIdInput.value = ''
  manualError.value = null
  useManualInput.value = false
  measurementResult.value = null
  resultFacePhoto.value = null
  saveError.value = null
  saveStatus.value = null
  isSaving.value = false
  licenseExpiryDate.value = null
  licenseExpiryStatus.value = null
  carinsCertNo.value = undefined
  carinsVehicleId.value = undefined
  carinsReadError.value = false
  carinsLookup.value = null
  clearCarinsAdvanceTimer()
  clearPunchState()
  lastPunchedCardId = null
  lastPunchedAt = 0
  activeMeasurementId.value = null
  manualMedicalData.value = null
  medicalSkipped.value = false
  medicalInputSource.value = null
  medicalSourceLabel.value = null
  resetVideoRecording()
}

const stepLabel = computed<Record<string, string>>(() => ({
  nfc: 'NFC',
  vehicle: '車検証',
  medical: showBpUi.value ? '体温・血圧' : '体温',
  measuring: '測定',
  result: '結果',
}))
/**
 * 段の見出し。**車検証の段を通るのは始業点呼だけ**なので、アルコールチェックと
 * 終業点呼では見出しからも「車検証」を落とす (Refs ippoan/alc-app-s3#135)。
 */
const stepKeys = computed<string[]>(() => tenkoType.value === 'pre_operation'
  ? ['nfc', 'vehicle', 'medical', 'measuring', 'result']
  : ['nfc', 'medical', 'measuring', 'result'])
const steps = computed(() => stepKeys.value.map(k => stepLabel.value[k]!))
// choice は免許証をタッチした人がその場で種別を選ぶだけの段なので、見出しの現在地は
// NFC のまま動かさない (CoreS3 に送る段階も `choice: 'NFC'` で揃えてある)
const currentStepIndex = computed(() => stepKeys.value.indexOf(step.value === 'choice' ? 'nfc' : step.value))
</script>

<template>
  <div :class="[
    'w-full flex-1 overflow-y-auto p-4',
    landscape ? 'flex gap-4 max-w-4xl mx-auto' : 'flex flex-col items-center tenko-portrait'
  ]">
    <StrayAlcoholModal :reading="strayAlcohol" :step="step" :stage="alcoholStage" />
    <!-- 左列 (横画面) / 上部 (縦画面): バナー + ステップ + フッターリンク -->
    <div :class="landscape ? 'w-2/5 flex flex-col shrink-0' : 'w-full flex flex-col items-center'">
      <!-- オフラインバナー -->
      <div
        v-if="!isOnline"
        :class="['w-full bg-amber-50 border border-amber-200 rounded-xl px-4 py-2 mb-2 text-center text-sm text-amber-700', landscape ? '' : 'max-w-md']"
      >
        オフライン — 測定結果はローカルに保存されます
      </div>
      <!-- 未送信キュー通知 -->
      <div
        v-if="pending > 0 && isOnline && !isSyncing"
        :class="['w-full bg-blue-50 border border-blue-200 rounded-xl px-4 py-2 mb-2 flex items-center justify-between text-sm', landscape ? '' : 'max-w-md']"
      >
        <span class="text-blue-700">未送信の測定結果: {{ pending }}件</span>
        <button class="text-blue-600 font-medium hover:underline" @click="syncQueue">同期する</button>
      </div>
      <div
        v-if="isSyncing"
        :class="['w-full bg-blue-50 border border-blue-200 rounded-xl px-4 py-2 mb-2 text-center text-sm text-blue-700', landscape ? '' : 'max-w-md']"
      >
        同期中...
      </div>
      <div
        v-if="isFaceSyncing"
        :class="['w-full bg-green-50 border border-green-200 rounded-xl px-4 py-2 mb-2 text-center text-sm text-green-700', landscape ? '' : 'max-w-md']"
      >
        顔データ同期中...
      </div>

      <!-- 免許証有効期限切れ警告 -->
      <div
        v-if="licenseExpiryStatus === 'expired' && licenseExpiryDate"
        :class="['w-full border rounded-xl px-4 py-2 mb-2 text-center text-sm', EXPIRY_TONE_CLASS.banner[expiryTone('expired').tone], landscape ? '' : 'max-w-md']"
      >
        免許証の有効期限が切れています ({{ formatExpiryDate(licenseExpiryDate) }})
      </div>
      <div
        v-if="licenseExpiryStatus === 'expiring_soon' && licenseExpiryDate"
        :class="['w-full border rounded-xl px-4 py-2 mb-2 text-center text-sm', EXPIRY_TONE_CLASS.banner[expiryTone('expiring_soon').tone], landscape ? '' : 'max-w-md']"
      >
        免許証の有効期限が近づいています ({{ formatExpiryDate(licenseExpiryDate) }})
      </div>

      <header :class="['w-full text-center', landscape ? 'py-2' : 'max-w-md py-3 tenko-header']">
        <h1 :class="['font-bold text-gray-800', landscape ? 'text-lg' : 'text-2xl']">{{ itMode ? 'IT点呼' : 'アルコールチェッカー' }}</h1>
        <!-- ステップインジケーター -->
        <div :class="['flex items-center mt-2', landscape ? 'flex-wrap gap-1 justify-center' : 'justify-center tenko-steps']">
          <template v-for="(s, i) in steps" :key="i">
            <div
              class="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold whitespace-nowrap"
              :class="{
                'bg-blue-600 text-white': i === currentStepIndex,
                'bg-green-500 text-white': i < currentStepIndex,
                'bg-gray-200 text-gray-400': i > currentStepIndex,
              }"
            >
              <svg v-if="i < currentStepIndex" class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="3">
                <path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7" />
              </svg>
              {{ s }}
            </div>
            <svg
              v-if="i < steps.length - 1"
              class="w-4 h-4 mx-1 shrink-0"
              :class="i < currentStepIndex ? 'text-green-400' : 'text-gray-300'"
              fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5"
            >
              <path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7" />
            </svg>
          </template>
        </div>
      </header>

      <!-- フッターリンク (横画面時は左列に配置) -->
      <div v-if="landscape" class="mt-auto pt-2">
        <div class="flex flex-wrap justify-center gap-4">
          <button
            v-if="showCancel"
            data-testid="footer-cancel-landscape"
            class="text-gray-500 hover:text-gray-700 text-sm"
            @click="reset('cancel')"
          >
            キャンセル
          </button>
          <NuxtLink to="/register" class="text-blue-600 hover:underline text-sm">
            顔登録
          </NuxtLink>
          <NuxtLink to="/maintenance" class="text-blue-600 hover:underline text-sm">
            メンテナンス
          </NuxtLink>
        </div>
      </div>
    </div>

    <!-- 右列 (横画面) / メインコンテンツ (縦画面)。縦画面では below-card スロット (本日の打刻履歴等) を
         「縦の余白が足りるか」で判定して並べる (下の <style> の @media (max-height) 参照) — 低解像度
         や高倍率で縦が窮屈になったときだけ横並び2列にして全体の高さを縮め、縦に余裕があるときは
         従来どおり縦積みのまま (幅で判定すると横幅は広いのに縦が窮屈、というケースを拾えないため)。
         横画面時は display:contents で透過し、既存の3カラム flex (左列/main/below-card) をそのまま保つ -->
    <div :class="landscape ? 'contents' : 'tenko-below-card-area'">
    <main :class="['flex-1', landscape ? 'w-full min-h-0 overflow-y-auto' : 'w-full max-w-md']">
      <!-- 携帯で点呼。名前は nfc の段だけ。オフラインの間は名前を出さないが、部品は置いたまま -->
      <PhoneTenko
        v-if="phoneDeskMin !== null && !isDemoMode"
        ref="phoneTenko"
        :desk-min="phoneDeskMin"
        :ready="step === 'nfc' && isOnline"
        @pick="onPhonePick"
        @begin="beginIdentify"
      />

      <!-- Step 1: NFC / 手動入力 -->
      <div v-if="step === 'nfc'" class="flex flex-col gap-4">
        <div class="bg-white rounded-2xl p-6 shadow-sm">
          <h2 class="text-lg font-semibold text-gray-700 mb-4">乗務員ID</h2>

          <!-- 承認エラー -->
          <div v-if="approvalError" class="bg-red-50 border border-red-200 rounded-xl p-3 mb-4 text-sm text-red-700">
            {{ approvalError }}
          </div>

          <!-- 携帯をかざして点呼: 測定が終わったばかりの人は、名前を 1 回確かめる -->
          <div v-if="phoneAsk" data-testid="phone-nfc-ask" class="bg-blue-50 border border-blue-200 rounded-xl p-4 mb-4">
            <p class="text-lg text-gray-800 mb-2">{{ phoneAsk.name }}さんで始めますか</p>
            <div class="grid grid-cols-2 gap-2">
              <button data-testid="phone-nfc-ask-no" class="px-4 py-3 border border-gray-300 bg-white rounded-xl text-gray-700" @click="phoneAsk.answer(false)">やめる</button>
              <button data-testid="phone-nfc-ask-yes" class="px-4 py-3 bg-blue-600 text-white rounded-xl font-medium" @click="phoneAsk.answer(true)">始める</button>
            </div>
          </div>

          <!-- IT点呼 はデモモードでは使えない (デモは手入力だけで、免許証の本人確認が無い) -->
          <div
            v-if="itMode && isDemoMode"
            data-testid="it-demo-blocked"
            :class="['w-full border rounded-xl px-4 py-2 text-center text-sm', EXPIRY_TONE_CLASS.banner.yellow]"
          >
            IT点呼はデモモードでは使えません
          </div>

          <!-- NFC モード -->
          <div v-else-if="!useManualInput && !isDemoMode">
            <NfcStatus @read="onNfcRead" />
            <p v-if="phoneNfcReady" data-testid="phone-nfc-hint" class="mt-2 text-center text-xs text-gray-500">携帯をかざしても始められます</p>
            <!-- 手入力 (社員番号) は 通常点呼・IT点呼 のどちらでも使える。カードで来るときは IT点呼 は免許証だけ -->
            <button
              class="w-full mt-4 text-sm text-gray-500 hover:text-gray-700 underline"
              @click="useManualInput = true"
            >
              手動でIDを入力する
            </button>
          </div>

          <!-- 手動入力モード -->
          <div v-else>
            <p class="text-sm text-gray-500 mb-2">
              {{ isDemoMode ? 'デモ: 社員番号を入力してください' : '社員番号を入力してください' }}
            </p>
            <p v-if="!isDemoMode" data-testid="manual-punch-note" class="text-xs text-amber-700 mb-4">
              ※ 免許証が未登録の人は打刻されません
            </p>
            <EmployeeCodePicker v-model="manualIdInput" @pick="onManualPick" @submit="onManualSubmit" />
            <p v-if="manualError" class="mt-2 text-sm text-red-600">{{ manualError }}</p>
            <button
              v-if="!isDemoMode"
              class="w-full mt-2 text-sm text-gray-500 hover:text-gray-700 underline"
              @click="useManualInput = false"
            >
              NFC で読み取る
            </button>
          </div>
        </div>
      </div>

      <!-- Step 1.5: 種別の選択 (免許証タッチの直後。打刻はここへ来る前に済んでいる、
           Refs ippoan/alc-app-s3#135) -->
      <div v-if="step === 'choice'" class="flex flex-col gap-4">
        <div class="bg-white rounded-2xl p-6 shadow-sm">
          <!-- 打刻の結果 (何も選ばずに離れても打刻は残る) -->
          <div
            v-if="punchedAt"
            data-testid="punch-done"
            :class="['w-full border rounded-xl px-4 py-2 mb-4 text-center text-sm', EXPIRY_TONE_CLASS.banner.green]"
          >
            打刻しました {{ punchedAtLabel }}
          </div>
          <div
            v-else-if="punchErrorMessage"
            data-testid="punch-failed"
            :class="['w-full border rounded-xl px-4 py-2 mb-4 text-center text-sm', EXPIRY_TONE_CLASS.banner.red]"
          >
            {{ punchErrorMessage }}
          </div>
          <div
            v-else-if="punchSkipReason"
            data-testid="punch-skipped"
            :class="['w-full border rounded-xl px-4 py-2 mb-4 text-center text-sm', EXPIRY_TONE_CLASS.banner.yellow]"
          >
            {{ punchSkipReason === 'offline' ? 'オフライン — 打刻は記録されません' : '免許証が未登録のため打刻されません' }}
          </div>

          <h2 class="text-lg font-semibold text-gray-700 mb-2">操作を選んでください</h2>
          <p class="text-sm text-gray-500 mb-4">{{ employeeName }}</p>

          <div class="flex flex-col gap-3">
            <button
              data-testid="choice-alcohol"
              class="w-full px-6 py-3 bg-blue-600 text-white rounded-xl font-medium hover:bg-blue-700 transition-colors"
              @click="chooseType('normal')"
            >
              アルコールチェック
            </button>
            <button
              data-testid="choice-pre-operation"
              class="w-full px-6 py-3 bg-blue-600 text-white rounded-xl font-medium hover:bg-blue-700 transition-colors"
              @click="chooseType('pre_operation')"
            >
              始業点呼
            </button>
            <button
              data-testid="choice-post-operation"
              class="w-full px-6 py-3 bg-blue-600 text-white rounded-xl font-medium hover:bg-blue-700 transition-colors"
              @click="chooseType('post_operation')"
            >
              終業点呼
            </button>
          </div>
        </div>
      </div>

      <!-- Step 2: 電子車検証 (タップ待ち。読めたら自動で次へ。スキップだけ手で選べる、Refs ippoan/alc-app-s3#135) -->
      <div v-if="step === 'vehicle'" class="flex flex-col gap-4">
        <div class="bg-white rounded-2xl p-6 shadow-sm">
          <h2 class="text-lg font-semibold text-gray-700 mb-4">電子車検証をタップしてください</h2>
          <p class="text-sm text-gray-500 mb-4">{{ employeeName }}</p>

          <!-- 読み取り失敗 (rc=): 再タップを促す (Refs ippoan/alc-app-s3#110) -->
          <div
            v-if="carinsReadError"
            :class="['w-full border rounded-xl px-4 py-2 mb-4 text-center text-sm', EXPIRY_TONE_CLASS.banner.red]"
          >
            車検証を読み取れませんでした。もう一度タップしてください
          </div>

          <!-- 番号を保持中 (段はここに留まる) -->
          <div v-else-if="carinsCertNo || carinsVehicleId" class="mb-4">
            <p class="text-sm text-green-700 mb-2">
              車検証: 読取済み<template v-if="carinsLookup?.car_no"> (登録番号 = {{ carinsLookup.car_no }})</template>
            </p>
            <!-- 期限は必ず 1 つ出す (有効なら緑、取れなければ灰。出ない状態を作らない) -->
            <div
              data-testid="carins-expiry"
              :class="['w-full border rounded-xl px-4 py-2 text-center text-sm', EXPIRY_TONE_CLASS.banner[carinsExpiryBanner.tone]]"
            >
              {{ carinsExpiryBanner.text }}
            </div>
          </div>

          <div class="flex flex-col gap-3">
            <!-- 始業・終業は choice の段で選び終えているのでここには置かない。
                 スキップは主要動作の青 (choice の 3 ボタン) と別系統の灰アウトラインにする —
                 タップ待ちの画面で押し間違えると車検証なしで進んでしまうため (Refs ippoan/alc-app-s3#135) -->
            <button
              data-testid="vehicle-skip"
              class="w-full px-6 py-3 bg-white border-2 border-gray-300 text-gray-600 rounded-xl font-medium hover:bg-gray-50 transition-colors"
              @click="skipVehicleStep"
            >
              スキップ
            </button>
          </div>
        </div>
      </div>

      <!-- Step 3: 体温・血圧 (BLE Medical Gateway / 手動入力) -->
      <div v-if="step === 'medical'" class="flex flex-col gap-4">
        <div class="bg-white rounded-2xl p-6 shadow-sm">
          <h2 class="text-lg font-semibold text-gray-700 mb-2">{{ showBpUi ? '体温・血圧' : '体温' }}</h2>
          <p class="text-sm text-gray-500 mb-4">{{ employeeName }}</p>

          <!-- タブ切替 (デモ時は BLE タブ非表示) -->
          <div v-if="!isDemoMode" class="flex gap-1 bg-gray-100 rounded-lg p-1 mb-4">
            <button
              class="flex-1 px-3 py-1.5 rounded-md text-sm font-medium transition-colors"
              :class="medicalInputTab === 'ble' ? 'bg-white text-gray-800 shadow-sm' : 'text-gray-500 hover:text-gray-700'"
              data-testid="medical-tab-ble"
              @click="medicalInputTab = 'ble'"
            >
              {{ thermoHub.label.value ?? '機器から' }}
            </button>
            <button
              class="flex-1 px-3 py-1.5 rounded-md text-sm font-medium transition-colors"
              :class="medicalInputTab === 'manual' ? 'bg-white text-gray-800 shadow-sm' : 'text-gray-500 hover:text-gray-700'"
              @click="medicalInputTab = 'manual'"
            >
              手動入力
            </button>
          </div>

          <BleStatus
            v-if="medicalInputTab === 'ble'"
            temperature-notice
            @next="onMedicalNext"
            @skip="onMedicalSkip"
          />
          <ManualMedicalInput
            v-else
            @submit="onManualMedicalSubmit"
            @skip="onMedicalSkip"
          />

          <!-- 点呼そのものをやめて待機画面へ戻る (Refs ippoan/rust-alc-api#644)。
               **タブの外に置く** — BLE タブ / 手動入力タブのどちらでも同じ位置に出す
               (「次へ」「スキップ」は BleStatus / ManualMedicalInput の中にあり、
               片方に足すともう片方で出ない)。
               **押すのは既存の `reset()`。新しい経路を作らない** —
               打刻は取り消さない (NFC の段は通過済みで、打刻は事実として起きている) -->
          <button
            data-testid="medical-cancel"
            class="w-full mt-4 px-4 py-3 text-gray-500 hover:text-gray-700 text-sm"
            @click="reset('cancel')"
          >
            キャンセル
          </button>
        </div>
      </div>

      <!-- Step 4: FC-1200 測定 -->
      <div v-if="step === 'measuring'" class="flex flex-col gap-4">
        <div class="bg-white rounded-2xl p-6 shadow-sm tenko-measure-card">
          <h2 class="text-lg font-semibold text-gray-700 mb-4">アルコール測定</h2>
          <p class="text-sm text-gray-500 mb-4">{{ employeeName }}</p>

          <!-- 録画カメラプレビュー (v-show: useCamera.start の時点で video が在る必要がある。v-if だと srcObject が入らず映像が出ない) -->
          <div v-show="isMeasuringCameraActive" class="relative mb-4 flex justify-center">
            <video
              ref="measuringVideoRef"
              autoplay
              playsinline
              muted
              class="w-full aspect-video rounded-lg object-cover border border-gray-200 tenko-measure-video"
            />
            <div
              v-if="isRecording"
              class="absolute top-1 left-1 flex items-center gap-1 bg-red-600 text-white text-xs px-1.5 py-0.5 rounded"
            >
              <span class="w-2 h-2 rounded-full bg-white animate-pulse" />
              録画中
            </div>
          </div>

          <AlcMeasurement
            :employee-id="employeeId"
            :demo-mode="isDemoMode"
            @result="onMeasurementResult"
            @state-change="onAlcStateChange"
          />
        </div>
      </div>

      <!-- Step 5: 結果表示 -->
      <div v-if="step === 'result' && measurementResult" class="flex flex-col gap-4">
        <!-- IT点呼: 運行管理者の判定を待つあいだ。ResultCard (「次の測定へ」を持つ) は出さない -->
        <div
          v-if="itCall && itAwaitingJudgment"
          data-testid="it-call-panel"
          class="bg-white rounded-2xl p-6 shadow-sm flex flex-col gap-3"
        >
          <h2 class="text-lg font-semibold text-gray-700">IT点呼 — 運行管理者の判定を待っています</h2>
          <p class="text-sm text-gray-500">
            {{ employeeName }} / アルコール濃度 {{ measurementResult.alcoholValue.toFixed(2) }} mg/L
          </p>
          <ClientOnly>
            <TenkoVideoCall
              v-if="!isSaving && itCallState !== 'unavailable'"
              :local-stream="itCall.localStream.value"
              :remote-stream="itCall.remoteStream.value"
              :is-peer-connected="itCall.isPeerConnected.value"
              :is-connected="itCall.isConnected.value"
              :audio-levels="itCall.audioLevels.value"
            />
          </ClientOnly>
          <p v-if="itCall.error.value" data-testid="it-call-error" class="text-sm text-red-600">
            {{ itCall.error.value }}
          </p>
          <!-- 切断時ボタン -->
          <button
            v-if="itCallBroken"
            data-testid="it-call-reconnect"
            class="w-full py-1.5 text-sm rounded-lg bg-blue-500 hover:bg-blue-400 text-white font-medium"
            @click="itCall.reconnect()"
          >
            再接続
          </button>
          <!-- 乗務員はいつでも自分で出られる。判定が付くまで点呼は未完了のまま残り、通話が
               成立しなかった分はあとで運行管理者が確定する — 端末を判定待ちで塞がない。
               保存中だけは出さない (保存が終わる前に戻ると、戻ったあとの画面で通話が始まる) -->
          <template v-if="!isSaving">
            <p class="text-sm text-gray-500 text-center">
              運行管理者の確認が済むまで、この点呼は未完了です
            </p>
            <button
              data-testid="it-call-end"
              class="w-full py-1.5 text-sm rounded-lg bg-gray-200 hover:bg-gray-300 text-gray-700 font-medium"
              @click="askItCallEnd"
            >
              未完了のまま終了
            </button>
          </template>
          <!-- 「未完了のまま終了」の確認。既定は「戻る」(外側を押しても戻る)。window.confirm は
               キオスクの全画面で出ないことがあるので画面内に出す -->
          <div
            v-if="itCallEndConfirming"
            data-testid="it-call-end-confirm"
            class="fixed inset-0 z-50 flex items-center justify-center bg-black/70"
            @click.self="cancelItCallEnd"
          >
            <div class="bg-white rounded-2xl shadow-xl p-8 text-center max-w-sm flex flex-col gap-4">
              <p class="text-lg font-semibold text-gray-800">運行管理者の判定がまだです。終了しますか？</p>
              <button
                data-testid="it-call-end-back"
                class="w-full px-6 py-3 bg-blue-600 text-white rounded-xl font-medium hover:bg-blue-700"
                autofocus
                @click="cancelItCallEnd"
              >
                戻る
              </button>
              <button
                data-testid="it-call-end-ok"
                class="w-full px-4 py-2 bg-gray-200 text-gray-700 rounded-lg text-sm hover:bg-gray-300"
                @click="confirmItCallEnd"
              >
                終了する
              </button>
            </div>
          </div>
        </div>
        <ResultCard
          v-else
          :result="measurementResult"
          :face-photo-blob="resultFacePhoto"
          :employee-name="employeeName"
          :it-offer="tenkoPending ? { secondsLeft: itOfferSecondsLeft, busy: tenkoConfirming } : null"
          @reset="reset('next')"
          @it="chooseIt"
          @finish="finishItOffer"
        />
        <!-- IT点呼 を選べなかった (既に通常点呼で記録済み / 通信の失敗) -->
        <div
          v-if="tenkoNotice"
          data-testid="tenko-notice"
          :class="['w-full border rounded-xl px-4 py-2 text-center text-sm', EXPIRY_TONE_CLASS.banner.yellow]"
        >
          {{ tenkoNotice }}
        </div>
        <!-- IT点呼: 運行管理者の判定 -->
        <div
          v-if="itJudgment"
          data-testid="it-judgment"
          :class="['w-full border rounded-xl px-4 py-2 text-center text-sm', EXPIRY_TONE_CLASS.banner[itJudgment.judgment === 'ok' ? 'green' : 'red']]"
        >
          運行管理者の判定: {{ itJudgment.judgment === 'ok' ? 'OK' : 'NG' }}<template v-if="itJudgment.reason"> ({{ itJudgment.reason }})</template>
        </div>
        <!-- IT点呼: 待っている間に運行管理者が取り消した -->
        <div
          v-if="itCallState === 'cancelled'"
          data-testid="it-call-cancelled"
          :class="['w-full border rounded-xl px-4 py-2 text-center text-sm', EXPIRY_TONE_CLASS.banner.yellow]"
        >
          運行管理者が点呼を取り消しました
        </div>
        <p v-if="itJudgedResetLeft !== null" data-testid="it-judged-countdown" class="text-sm text-gray-500 text-center">
          あと {{ itJudgedResetLeft }} 秒で最初の画面に戻ります
        </p>
        <!-- IT点呼: 通話に進めなかった (記録の id が無い / オフライン / 保存失敗 / 通話を開けない) -->
        <div
          v-if="itCallNotStarted || itCallState === 'unavailable'"
          data-testid="it-call-not-started"
          :class="['w-full border rounded-xl px-4 py-2 text-center text-sm', EXPIRY_TONE_CLASS.banner.red]"
        >
          IT点呼の通話を始められませんでした。運行管理者に連絡してください
          <button
            v-if="itCall && itCallState === 'unavailable'"
            data-testid="it-call-retry"
            class="block w-full mt-2 underline"
            @click="itCall.reconnect()"
          >
            もう一度つなぐ
          </button>
        </div>
        <!-- 医療データ入力元バッジ -->
        <div
          v-if="medicalInputSource && (measurementResult.temperature || (bpEnabled && measurementResult.systolic))"
          class="text-center text-xs"
        >
          <span
            data-testid="medical-source-badge"
            class="inline-flex items-center gap-1 px-2 py-1 rounded-full"
            :class="medicalInputSource === 'manual' ? 'bg-amber-100 text-amber-700' : 'bg-blue-100 text-blue-700'"
          >
            {{ medicalInputSource === 'manual' ? '手動入力' : (medicalSourceLabel ?? '機器から') }}
          </span>
        </div>
        <!-- API 保存状態 -->
        <div v-if="isSaving" class="text-center text-sm text-gray-500">
          保存中...
        </div>
        <div v-else-if="saveStatus === 'queued'" class="text-center text-sm text-amber-600">
          オフラインのためローカルに保存しました (オンライン復帰時に自動送信)
        </div>
        <div v-else-if="saveError" class="text-center text-sm text-red-500">
          保存失敗: {{ saveError }}
        </div>
        <!-- 録画アップロード状態 -->
        <div v-if="videoUploadStatus" class="text-center text-xs">
          <span
            class="inline-flex items-center gap-1 px-2 py-1 rounded-full"
            :class="{
              'bg-blue-100 text-blue-700': videoUploadStatus === 'uploading',
              'bg-green-100 text-green-700': videoUploadStatus === 'uploaded',
              'bg-amber-100 text-amber-700': videoUploadStatus === 'pending',
              'bg-red-100 text-red-700': videoUploadStatus === 'failed',
            }"
          >
            <template v-if="videoUploadStatus === 'uploading'">
              <span class="w-2 h-2 rounded-full bg-blue-500 animate-pulse" />
              録画アップロード中...
            </template>
            <template v-else-if="videoUploadStatus === 'uploaded'">
              録画アップロード完了
            </template>
            <template v-else-if="videoUploadStatus === 'pending'">
              録画はローカルに保存済み (後でアップロード)
            </template>
            <template v-else-if="videoUploadStatus === 'failed'">
              録画アップロード失敗 (次回起動時にリトライ)
            </template>
          </span>
        </div>
      </div>
    </main>

    <!-- 呼び出し元がカードの下 (縦画面・幅が無いとき) / 横2列目 (縦画面・幅があるとき) に足したい内容
         (例: 本日の打刻履歴)。空なら何も出ない。
         直後のナビゲーションより上に出すことで、リンクの塊を画面最下部に保つ (Refs #238) -->
    <slot name="below-card" />
    </div>

    <!-- ナビゲーション (縦画面時のみ。横画面時は左列に配置) -->
    <footer v-if="!landscape" class="w-full max-w-md py-4">
      <div class="flex justify-center gap-4">
        <button
          v-if="showCancel"
          data-testid="footer-cancel"
          class="text-gray-500 hover:text-gray-700 text-sm"
          @click="reset('cancel')"
        >
          キャンセル
        </button>
        <NuxtLink to="/register" class="text-blue-600 hover:underline text-sm">
          顔登録
        </NuxtLink>
        <NuxtLink to="/maintenance" class="text-blue-600 hover:underline text-sm">
          メンテナンス
        </NuxtLink>
      </div>
    </footer>
  </div>
</template>

<style scoped>
/* 縦画面のメインカード + below-card スロット (本日の打刻履歴等)。
   既定は縦積み (自然な読み順)。ビューポートの縦が窮屈なとき (低解像度・高倍率) だけ
   横並び2列にして全体の高さを縮める。幅ではなく高さで判定する (幅は広いのに縦だけ
   窮屈、というケースを拾うため) */
.tenko-below-card-area {
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1rem;
}

@media (max-height: 820px) {
  .tenko-below-card-area {
    flex-direction: row;
    flex-wrap: wrap;
    align-items: flex-start;
    justify-content: center;
  }
  /* 縦積み用の w-full (幅100%) は横並びだと1列を占領してしまうので、この高さでは
     基準幅を持たせて可変にする。max-w-md (Tailwind) はそのまま上限として効く */
  .tenko-below-card-area > * {
    width: auto;
    flex: 1 1 320px;
  }
  /* 縦が窮屈なときは上を詰める — アルコール測定の段で FC-1200 の案内が画面の下に
     押し出されて隠れるため。見出しと段の表示を 1 行にまとめ、余白とカメラの高さを削る */
  .tenko-portrait {
    padding-top: 0.25rem;
  }
  .tenko-header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    column-gap: 0.75rem;
    padding-top: 0;
    padding-bottom: 0.5rem;
    max-width: none;
  }
  .tenko-header h1 {
    font-size: 1.125rem;
    line-height: 1.75rem;
  }
  .tenko-header .tenko-steps {
    margin-top: 0;
  }
  .tenko-measure-card {
    padding: 1rem;
  }
  .tenko-measure-card h2 {
    margin-bottom: 0.25rem;
  }
  .tenko-measure-card h2 + p {
    margin-bottom: 0.5rem;
  }
  .tenko-measure-video {
    max-height: 30vh;
  }
}
</style>
