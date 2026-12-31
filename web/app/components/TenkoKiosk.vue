<script setup lang="ts">
import type { ApiEmployee, VitalsOutOfRangeAction, FaceAuthResult, MeasurementResult, NfcReadEvent, NfcReadSource, SubmitMedicalData, TenkoRemoteEscalationReason, TenkoSession } from '~/types'
import type { TenkoStep, VitalsOverSubmitOptions } from '~/composables/useTenkoKiosk'
import { TENKO_REMOTE_ESCALATION_REASONS } from '~/types'
import { cancelTenkoSession, getEmployeeByNfcId, getEmployeeByCode, getKioskTenkoSettings, getTenkoSession, punchTimecard, startMeasurement, uploadFacePhoto } from '~/utils/api'
import { vitalsActionOf } from '~/utils/vitals-action'
import { deviceSendsPunch } from '~/utils/device-line'
import type { PunchCardKind } from '~/utils/card-kind'
import { employeeNotFoundByNfc, employeeNotFoundByCode, employeeLookupFailureMessage } from '~/utils/employee-lookup-messages'
import { tenkoTypeLabel, isBpInPersonSession } from '~/utils/tenko-type'
import { PREVIEW_MEDICAL } from '~/utils/tenko-preview'
import { tenkoPhase, isTenkoPhaseCancellable } from '~/utils/tenko-phase'
import { isTenkoAborted } from '~/utils/tenko-status'
import type { LicenseExpiryStatus } from '~/utils/license'
import { VEIN_NO_MATCH_MESSAGE, VEIN_TEMPLATE_SYNC_INTERVAL_MS } from '~/utils/vein-identify'
import { reportApiFailure, reportFailure } from '~/utils/equipment-failure-report'
import { readIdentityFaceSource } from '~/utils/identity-face-setting'
import { DEV_DEVICE_MARK_EVENT, isDevDevice } from '~/utils/token-selection'

const props = defineProps<{
  demoMode?: boolean
  remoteMode?: boolean
  landscape?: boolean
  /**
   * 画面確認 (開発用の端末のハンバーガーから開く)。実際の点呼を作らず、段の画面だけを順に見せる —
   * サーバー・機器 (CoreS3・Vein Station・カメラ・マイク)・通話には一切触れない
   */
  previewMode?: boolean
}>()
/** 画面確認か (setup の 1 回で決まる) */
const isPreview = props.previewMode === true
/** 画面確認の操作帯の点呼種別 */
const PREVIEW_TYPES = ['pre_operation', 'post_operation'] as const
/** 画面確認: NFC の段で、免許証を読んだ直後の表示を出しているか (値は有効期限の状態) */
const previewNfcRead = ref<LicenseExpiryStatus | null>(null)
/** 画面確認の操作帯の、NFC を読んだ直後の表示 3 種 */
const PREVIEW_NFC_READS: { key: LicenseExpiryStatus, label: string }[] = [
  { key: 'valid', label: '読取後' },
  { key: 'expiring_soon', label: '期限間近' },
  { key: 'expired', label: '期限切れ' },
]
/** 画面確認の操作帯の、本人確認の段の表示 7 種 */
const PREVIEW_VEIN_VIEWS = [
  { key: 'waiting', label: '置いて待ち' },
  { key: 'again', label: 'もう一度' },
  { key: 'no_match', label: '不一致' },
  { key: 'other_person', label: '別の人' },
  { key: 'no_record', label: '記録なし' },
  { key: 'missing', label: '未接続' },
  { key: 'camera', label: 'カメラ不可' },
] as const
type PreviewVeinView = typeof PREVIEW_VEIN_VIEWS[number]['key']
/** 画面確認の操作帯の、アルコール測定の段の表示 4 種 (機体につないだ測定の見た目。本物の端末と同じ) */
const PREVIEW_ALC_VIEWS = [
  { key: 'guide', label: '測定の案内', stage: null },
  { key: 'warming_up', label: 'ウォームアップ', stage: 'warming_up' },
  { key: 'blow_waiting', label: '吹きかけ', stage: 'blow_waiting' },
  { key: 'measuring', label: '測定中', stage: 'measuring' },
] as const
type PreviewAlcView = typeof PREVIEW_ALC_VIEWS[number]
/** 画面確認: アルコール測定の段で出している表示 */
const previewAlc = ref<PreviewAlcView | null>(null)
/** 画面確認: 本人確認の段で出している表示 */
const previewVein = ref<PreviewVeinView | null>(null)
/** 画面確認の操作帯で段へ移る (段の中の見本の表示は外す) */
function previewGoToStep(key: TenkoStep) {
  previewNfcRead.value = null
  previewVein.value = null
  previewAlc.value = null
  previewGoTo(key)
}
/** 画面確認の操作帯で、アルコール測定の段の見本の表示へ移る */
function previewShowAlc(view: PreviewAlcView) {
  previewGoTo('alcohol')
  previewAlc.value = view
}
/** 画面確認の操作帯で、本人確認の段の見本の表示へ移る */
function previewShowVein(view: PreviewVeinView) {
  previewGoTo('face_auth')
  previewVein.value = view
}
/** 画面確認の操作帯で、NFC の段の読んだ直後の表示へ移る */
function previewShowNfcRead(status: LicenseExpiryStatus) {
  previewGoTo('nfc')
  previewNfcRead.value = status
}
/** 2 列にする画面幅 (PC の幅)。Android アプリでなくても、これ以上なら 2 列 */
const TWO_COLUMN_MIN_WIDTH = 1200
/** 画面の幅が 2 列にする幅以上か (ウィンドウの大きさを変えたら追う) */
const wideScreen = ref(false)
function measureWideScreen() {
  wideScreen.value = window.innerWidth >= TWO_COLUMN_MIN_WIDTH
}
onMounted(() => {
  measureWideScreen()
  window.addEventListener('resize', measureWideScreen)
})
onUnmounted(() => window.removeEventListener('resize', measureWideScreen))
/** 画面確認: 2 列の並び (左に見出し・段、右に中身) で見るか。最初は画面の幅で決め、操作帯の「2 列」で切り替える */
const previewTwoColumn = ref(false)
onMounted(() => {
  previewTwoColumn.value = wideScreen.value
})
/** 2 列の並びにするか (横画面の Android アプリ・PC の幅・画面確認で 2 列を選んだとき) */
const twoColumn = computed(() => props.landscape === true || (isPreview ? previewTwoColumn.value : wideScreen.value))
/**
 * 予定選択に開発用の端末の「予定なしで業務前として進む」を出すか (開発用のキオスクの鍵のとき。印が変わったら追う)
 */
const scheduleDevDevice = ref(false)
function refreshScheduleDevDevice() {
  scheduleDevDevice.value = isDevDevice('kiosk')
}
onMounted(() => {
  refreshScheduleDevDevice()
  window.addEventListener(DEV_DEVICE_MARK_EVENT, refreshScheduleDevDevice)
})
onUnmounted(() => window.removeEventListener(DEV_DEVICE_MARK_EVENT, refreshScheduleDevDevice))
const { accessToken } = useAuth()
/**
 * 管理者 (Google) のログインが残っているのを警告するか。ログインの鍵があると点呼の通信がその経路を通り、
 * 予定の取得だけが 404 になって点呼が止まる (#983)。開発用の端末は端末の鍵で送るので (#387) 出さない
 */
const adminLoginWarning = computed(() => !isPreview && !!accessToken.value && !scheduleDevDevice.value)
/** 画面確認の操作帯を開いているか (たたむと右下の小さなボタンだけ残る) */
const previewBarOpen = ref(true)
/** 画面確認の操作帯で、段の一覧に無い画面 (途中で止まったときの画面) */
const PREVIEW_EXTRA_STEPS: { key: TenkoStep, label: string }[] = [
  { key: 'interrupted', label: '中断' },
  { key: 'cancelled', label: '中止' },
]

/**
 * 画面確認の操作帯の項目を上から順に並べたもの (段・NFC を読んだ直後・本人確認の表示・中断/中止)。
 * ▲▼ (と キーボードの ↑↓) で 1 つずつ移るのに使う
 */
const previewItems = computed(() => {
  const items: { id: string, go: () => void }[] = []
  for (const key of stepKeys.value) {
    items.push({ id: key, go: () => previewGoToStep(key) })
    if (key === 'nfc') for (const r of PREVIEW_NFC_READS) items.push({ id: `nfc-read-${r.key}`, go: () => previewShowNfcRead(r.key) })
    if (key === 'face_auth') for (const v of PREVIEW_VEIN_VIEWS) items.push({ id: `vein-${v.key}`, go: () => previewShowVein(v.key) })
    if (key === 'alcohol') for (const a of PREVIEW_ALC_VIEWS) items.push({ id: `alc-${a.key}`, go: () => previewShowAlc(a) })
  }
  for (const extra of PREVIEW_EXTRA_STEPS) items.push({ id: extra.key, go: () => previewGoToStep(extra.key) })
  return items
})
/** 今どの項目を出しているか (段の中の見本の表示を出しているときはその項目) */
const previewItemId = computed(() => {
  if (step.value === 'nfc' && previewNfcRead.value) return `nfc-read-${previewNfcRead.value}`
  if (step.value === 'face_auth' && previewVein.value) return `vein-${previewVein.value}`
  if (step.value === 'alcohol' && previewAlc.value) return `alc-${previewAlc.value.key}`
  return step.value
})
/** 操作帯の 1 つ上 (-1) / 下 (+1) の項目へ移る。端では止まる */
function previewMove(delta: -1 | 1) {
  const items = previewItems.value
  const i = items.findIndex(it => it.id === previewItemId.value)
  const next = items[Math.min(Math.max(i + delta, 0), items.length - 1)]
  next?.go()
}
/** キーボードの ↑↓ で操作帯を移る (入力欄にいるときは邪魔しない) */
function onPreviewKey(e: KeyboardEvent) {
  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
  const el = e.target as HTMLElement | null
  if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return
  e.preventDefault()
  previewMove(e.key === 'ArrowUp' ? -1 : 1)
}
onMounted(() => {
  if (isPreview) window.addEventListener('keydown', onPreviewKey)
})
onUnmounted(() => window.removeEventListener('keydown', onPreviewKey))

// シングルトン再呼出で共有状態取得
const { isSyncing: isFaceSyncing } = useFaceSync()

// デモモード (prop 優先、なければ URL クエリ)
const { isDemoMode: isDemoModeFromUrl } = useDemoMode()
const isDemoMode = computed(() => props.demoMode || isDemoModeFromUrl.value)

// --- 遠隔点呼 WebRTC (インスタンス生成のみ; watch は useTenkoKiosk 後に設定) ---
const config = useRuntimeConfig()
const webRtc = useWebRtc('device')
// 遠隔点呼の部屋に入るときは端末の鍵を付ける。signaling が鍵の sub (alarm:<fingerprint>) を
// 管理者画面へ渡し、管理者画面がこの端末の拠点カメラを引く。鍵が取れなければ付けない (従来どおり)
const { getDeviceJwt } = useDeviceToken()
async function roomToken(): Promise<string | undefined> {
  try {
    return (await getDeviceJwt()) ?? undefined
  }
  catch {
    return undefined
  }
}
const camera = useCamera()
// 本人確認 (指静脈の照合) のときの顔を撮るカメラ (自己点検表 ト①。Refs ippoan/alc-app#720)。端末の設定で
// 「この端末のカメラで撮る」のときだけ、本人確認の段で起こす (「監視カメラの録画で残す」なら起こさない)
const identityCamera = useCamera()
const identityVideoRef = identityCamera.videoRef
// 指静脈の照合のときの写真 (認証の履歴) は、起きている間このカメラから撮る (監視カメラの録画で残す設定でも、起きていなければ既定のカメラで撮る)
useVeinMatchPhotoFrom(identityCamera)
let audioStream: MediaStream | null = null  // マイク音声 (WebRTC用)
const combinedStream = ref<MediaStream | null>(null)  // 映像+音声 (TenkoVideoCall用)
// 遠隔点呼の通話を録る (運行管理者の顔と声が届いたかを後から確かめる。Refs ippoan/alc-app#870)
const callRecording = useCallRecording()

// 点呼キオスク状態管理
const {
  step, employeeId, employeeName, pendingSchedules, resumableSessions, selectedSchedule, selectedTenkoType, session,
  error, isLoading, safetyJudgment, tenkoType, isPreOperation,
  escalatedToRemote, escalationReason, startNotice, standBp, temperatureBaseline, isRemote, escalateToRemote,
  awaitingVitalsResume, vitalsEscalateError, escalateVitalsToRemote, vitalsDecidedOnScreen, vitalsCountdownBlocked,
  stepLabels, currentStepIndex,
  vehicleInput, vehicleManualRequired, onVehicleSubmit,
  identifyEmployee, selectSchedule, resumeSession, proceedWithoutSchedule, onFaceAuthComplete,
  interruptedSessions,
  onAlcoholMeasured, onMedicalSubmit, onSelfDeclarationSubmit,
  onDailyInspectionSubmit, carryingItems, loadCarryingItems, onCarryingItemsSubmit,
  onInstructionConfirm, onReportSubmit,
  interrupt, reset, previewGoTo, previewNext, previewSetType, stepKeys,
} = useTenkoKiosk({ remoteMode: props.remoteMode, allowResume: true, preview: isPreview, onSessionStarted: punchForSession })
// NFC の段を離れたら (次へ・NFC を読んだ等)、読んだ直後の表示は外す
// (sync: 操作帯で別の段から移って見本の表示を立てたとき、後から消さないように)
watch(step, (s) => {
  if (s !== 'nfc') previewNfcRead.value = null
  if (s !== 'face_auth') previewVein.value = null
  if (s !== 'alcohol') previewAlc.value = null
}, { flush: 'sync' })

// carrying_items ステップに入ったら携行品マスタをロード
watch(() => step.value, (s) => {
  if (s === 'carrying_items') loadCarryingItems()
})

// --- アルコール測定の録画と測定レコード (Refs ippoan/alc-app#349) ---
// 通常点呼 (`NormalMeasurement`) と同じ `useBlowVideoRecording` を使う。同じ
// component を通る**自動点呼と遠隔点呼の両方**にこれで録画が付く (アルコールの段は
// `isRemote` で分岐していない)。
const {
  videoRef: blowVideoRef,
  isCameraActive: isBlowCameraActive,
  isRecording: isBlowRecording,
  uploadStatus: blowVideoUploadStatus,
  retryPendingUploads: retryPendingVideoUploads,
  startCamera: startBlowCamera,
  onAlcStateChange,
  takeMeasuringPhoto,
  snapshot: takeBlowSnapshot,
  finishRecording: finishBlowRecording,
  uploadRecording: uploadBlowRecording,
  reset: resetBlowRecording,
} = useBlowVideoRecording()

onMounted(() => {
  if (isPreview) return
  // 7 日超のローカル録画を削除 + 未アップロード分をリトライ
  void retryPendingVideoUploads()
})

/**
 * この点呼のアルコール測定の `measurements` 行 (Refs ippoan/alc-app#349)。
 *
 * **`POST /api/measurements/start` → `PUT /api/measurements/{id}` の 2 本だけを使う。**
 * `saveMeasurement` (`POST /api/measurements`、`record_as_tenko: true`) は使わない —
 * あれは `rust-alc-api` 側で `normal_tenko::record` を走らせるので、既に点呼セッションが
 * あるキオスクから呼ぶと `tenko_method = 通常点呼` のセッションがもう 1 本でき、
 * CSV に同じ点呼が二重に (しかも別方式で) 出る。
 *
 * どちらの口も auth-worker の `KIOSK_ROUTES` に入っているので、キオスクの device JWT で
 * `/api/proxy` 経由で通る。
 */
const alcoholMeasurementId = ref<string | null>(null)

/**
 * サーバが点呼の開始で作った測定 (体温・血圧・アルコールの値の置き場。セッションの `measurement_id`) を、最初の
 * アルコール測定に使ったか。測り直しは新しい測定で行う。開始で測定を作らない古いサーバでは使わない
 */
const sessionMeasurementUsed = ref(false)

/** 測定レコードを先に作る (best-effort: 失敗しても点呼は続ける) */
async function startAlcoholMeasurement() {
  if (!employeeId.value || alcoholMeasurementId.value) return
  const fromSession = session.value?.measurement_id
  if (fromSession && !sessionMeasurementUsed.value) {
    sessionMeasurementUsed.value = true
    alcoholMeasurementId.value = fromSession
    return
  }
  try {
    const m = await startMeasurement(employeeId.value)
    alcoholMeasurementId.value = m.id
    // CoreS3 がこの後のアルコールの記録にこの id を載せる
    sendMeasurementId(m.id)
  }
  catch (e) {
    console.warn('[TenkoKiosk] startMeasurement failed:', e)
    alcoholMeasurementId.value = null
    // 測定の記録を作れなかった (通信・サーバーの失敗) — 故障として残す。4xx は残さない
    reportApiFailure(e, 'アルコール測定の記録の作成', {
      sessionId: session.value?.id, type: 'measurement_recording_failed',
    })
  }
}

/**
 * 測定レコードを completed にする本文。**`record_as_tenko` は載せない** (通常点呼の新しいセッションは作らない)。
 * 点呼の段は `onAlcoholMeasured` が同じ保存に `tenko_session_id` を足して進める (Refs ippoan/rust-alc-api#680)
 */
function completedMeasurementFields(result: MeasurementResult): Record<string, unknown> {
  return {
    status: 'completed',
    alcohol_value: result.alcoholValue,
    result_type: result.resultType,
    device_use_count: result.deviceUseCount,
    face_photo_url: result.facePhotoUrl,
    measured_at: result.measuredAt.toISOString(),
    tenko_type: tenkoType.value ?? undefined,
  }
}

// アルコールの段に入ったら録画カメラを起こし、測定レコードを作る。
// **カメラを先に** — プレビューはローカルなので即出せる。逆順にすると
// `startMeasurement` が詰まっている間プレビューが出ない
watch(step, async (s) => {
  if (s !== 'alcohol' || isPreview) return
  // デモモードは FC-1200 の state 変化が来ないので即録画
  if (!(await openBlowCamera())) return
  await startAlcoholMeasurement()
})

/** カメラが起きないときの中断の理由 (運行管理者の画面・記録に出る) */
const CAMERA_FAILURE_INTERRUPT_REASON = 'カメラ故障 (吹きかけ録画を撮れない)'

/**
 * 録画カメラを起こす。起こせなかったときは機器の故障として残し、**点呼を中断する** — 吹きかけ録画・顔写真が
 * 残らないまま完了させない (要件 18。運行管理者が直して再開するか中止する。Refs ippoan/alc-app#724)。
 * 起きたかを返す
 */
async function openBlowCamera(): Promise<boolean> {
  const ok = await startBlowCamera({ recordImmediately: isDemoMode.value })
  if (!ok) {
    reportFailure({
      type: 'photo_storage_error',
      description: 'カメラを起動できず、吹きかけ録画を撮れませんでした',
      device: 'カメラ',
      sessionId: session.value?.id,
    })
    await interrupt(CAMERA_FAILURE_INTERRUPT_REASON)
  }
  return ok
}

// 録画のアップロードに失敗したら故障として残す (録画はローカルに残り、次回起動時にリトライされる)
watch(blowVideoUploadStatus, (status) => {
  if (status !== 'failed') return
  reportFailure({
    type: 'photo_storage_error',
    description: '吹きかけ録画のアップロードに失敗しました',
    device: 'カメラ録画',
    sessionId: session.value?.id,
  })
})

/** アルコール測定器 (FC-1200) の接続・読み取りの失敗 (`AlcMeasurement` の `error`) を故障として残す */
function onAlcDeviceError() {
  reportFailure({
    type: 'measurement_recording_failed',
    description: 'アルコール測定器 (FC-1200) の接続・読み取りに失敗しました',
    device: 'FC-1200',
    sessionId: session.value?.id,
  })
}

// PC の今の段を CoreS3 に送り、画面を連動させる (Refs ippoan/alc-app-s3#135)
const { syncStep, sendResult, sendMeasurementId } = useCoreS3Stage()
if (!isPreview) watch(step, syncStep, { immediate: true })

// セッションの測定を開始の時点で CoreS3 に渡す — 体温・血圧の記録にも載る (段に入ってから作る測定では間に合わない)
watch(() => session.value?.measurement_id, (id) => {
  if (id) sendMeasurementId(id)
})

// 本番 flip 後の新版への載せ替えを「最初の画面に居るとき」だけ許すための現在地 (Refs #338)。
// `useTenkoKiosk` の state は component ごとの素の ref で外からは読めないので、ここで出す。
// 読み込み中は、照会中の要求が消えるため busy 扱いにする。
// ファームの更新中 (待機画面 = `nfc` のまま始まる) も busy — 書き込みの途中でページを落とさない
// (Refs ippoan/alc-app#403)。`track` の getter は登録した時点で評価されるので、`serialOta` は
// これより前で定義する (受けの配線は下の「端末のシリアル OTA」の節)
const serialOta = useSerialOta()
useKioskScreen().track(() => ({
  step: step.value,
  busy: isLoading.value || serialOta.state.value.kind !== 'idle',
}))

/**
 * 運行管理者の判定を待っている (遠隔点呼の乗務員の側は終わり、判定で閉じる)。完了の画面のまま
 */
const awaitingJudgment = computed(() => step.value === 'completed' && session.value?.status === 'judgment_pending')
/**
 * 遠隔点呼で通話の部屋に入るとき (Refs ippoan/alc-app-s3#135)。部屋に入ると運行管理者の画面の「接続待ちデバイス」に
 * 出て、運行管理者席の警告デバイスが着信を鳴らすので、**運行管理者を呼ぶときに入る** (2026-11-01 ユーザー決定)。
 *
 * - 判定待ち: 乗務員が指示確認 (業務後は運行報告) を終えたら入って運行管理者を呼ぶ。運行管理者は通話の中で OK / NG を
 *   押して点呼を閉じる
 * - 途中で遠隔に切り替えた点呼の血圧の段 (`medical`): 血圧が測れず運行管理者を呼ぶのはこの段。signaling の
 *   部屋は**接続したときに登録される**ため、ここで繋がないと切り替えても運行管理者の一覧に出てこない
 */
const isRemoteCallStep = computed(
  () => awaitingJudgment.value || (escalatedToRemote.value && step.value === 'medical'),
)
/** 映像を繋ぐべき状態か。段だけでなく「いま遠隔か」も見るので、段の途中で切り替えても発火する */
const shouldConnectRemote = computed(
  () => isRemote.value && isRemoteCallStep.value,
)

/** 通話パネルの表示。部屋に入っている間だけ (閉じた点呼では部屋から出るので出さない) */
const showVideoCall = computed(
  () => isRemote.value && isRemoteCallStep.value,
)
/**
 * 2 列で画面の上に重ねた通話 (modal) を開いているか。閉じても通話は続く (音声を止めないよう表示を隠すだけ)。
 * 通話が始まるたびに開き直す
 */
const videoModalOpen = ref(true)
watch(showVideoCall, (shown) => {
  if (shown) videoModalOpen.value = true
})

// 点呼が閉じたら (完了・中止) 通話の部屋から出る。残ると運行管理者の画面の「接続待ちデバイス」に
// 終わった点呼が出続ける (2026-11-01 実機)。**判定待ちの間は出ない**。最初の画面に戻るときの
// handleReset も同じく止める
watch([step, () => session.value?.status], ([s, status]) => {
  if (!isRemote.value) return
  if (s === 'cancelled' || (s === 'completed' && status !== 'judgment_pending')) stopRemoteStreams()
})

const NO_MANAGER_CANCEL_REASON = '運行管理者が通話に出なかったため乗務員が中止'
/**
 * 判定待ちの間に取り消された点呼の知らせ (対面点呼・遠隔点呼とも)。段は `completed` のまま status だけが変わる。
 * 中止 (アルコール検知など) は対象にしない。乗務員が「点呼をやめる」で送った取消を取り直しが先に拾うことがあるので、
 * 理由で見分けて「運行管理者が」とは出さない
 */
const cancelledNotice = computed(() => {
  const s = session.value
  if (step.value !== 'completed' || s?.status !== 'cancelled' || isTenkoAborted(s.status, s.cancel_reason)) return null
  return s.cancel_reason === NO_MANAGER_CANCEL_REASON ? '点呼を取り消しました' : '運行管理者が点呼を取り消しました'
})

/** 遠隔点呼の完了の画面から次の点呼へ自動で移るまでの秒数 */
const REMOTE_COMPLETED_RESET_S = 30
/** 次の点呼へ移るまでの残り秒数。数えていなければ null */
const autoResetLeft = ref<number | null>(null)
let autoResetTimer: ReturnType<typeof setInterval> | null = null
function stopAutoReset(): void {
  if (autoResetTimer !== null) clearInterval(autoResetTimer)
  autoResetTimer = null
  autoResetLeft.value = null
}
/**
 * 遠隔点呼が閉じた (運行管理者の判定が済んだ) 完了の画面。30 秒で次の点呼へ移る (2026-11-02 ユーザー指示)。
 * 判定は下の「判定待ちの間はセッションを取り直し」で入る。押せば待たずに移る。
 * **判定待ちの画面も同じく 30 秒で移る** — 乗務員が判定を待つ必要は無い (2026-11-05 ユーザー指示)。
 * ただし血圧の記録不足で対面点呼にした点呼は移らない (運行管理者に会って確認を受けるまで画面に指示を出し続ける)。
 * ただし運行管理者が通話に出ている間は数えない (数えると通話を切ってしまう)。
 * 遠隔点呼の判定待ちは数えない — 運行管理者が通話に出るまで点呼受付の着信の一覧に残す必要があるため。待てないときは「運行管理者が出ないので点呼をやめる」で抜ける (Refs ippoan/alc-app#676)
 * 取り消された点呼は対面点呼・遠隔点呼とも数える
 */
const remoteClosed = computed(() => step.value === 'completed' && (
  cancelledNotice.value !== null
  || (isRemote.value && session.value?.status === 'completed')
  || (!isRemote.value && awaitingJudgment.value && !webRtc.isPeerConnected.value && !(session.value && isBpInPersonSession(session.value)))
))
// 数えている途中で取り消されたら、知らせを読めるよう 30 秒から数え直す
watch([remoteClosed, cancelledNotice], ([closed]) => {
  stopAutoReset()
  if (!closed) return
  autoResetLeft.value = REMOTE_COMPLETED_RESET_S
  autoResetTimer = setInterval(() => {
    autoResetLeft.value = (autoResetLeft.value ?? 1) - 1
    if (autoResetLeft.value <= 0) handleReset()
  }, 1000)
}, { immediate: true })

/**
 * 運行管理者を呼んでいる間 (判定待ち) に運行管理者が通話に出ないとき、乗務員がこの点呼をやめる
 * (取り消しの理由を残して最初の画面へ)。運行管理者が通話に入っている間は出さない
 */
const canCancelForNoManager = computed(() => isRemote.value && awaitingJudgment.value && !webRtc.isPeerConnected.value)
const RESTART_CANCEL_REASON = '乗務員が最初からやり直した'
const cancellingSession = ref(false)
/** この点呼を理由つきで取り消して最初の画面へ。取り消せなかったら画面は戻さず文言を出す (二重押しは 1 回だけ送る) */
async function cancelAndReset(reason: string): Promise<void> {
  if (isPreview) {
    handleReset()
    return
  }
  const id = session.value?.id
  if (!id || cancellingSession.value) return
  cancellingSession.value = true
  try {
    await cancelTenkoSession(id, { reason })
    handleReset()
  }
  catch {
    error.value = '点呼をやめられませんでした。もう一度押してください'
  }
  finally {
    cancellingSession.value = false
  }
}

/**
 * 「最初からやり直す」: 途中の点呼は取り消してから最初の画面へ (残すと次にかざしたとき続きから再開になる)。
 * 点呼が無い・取消せない (終わっている・中断。中断の取消はサーバーが 409 で断る)・判定待ち (IT点呼はサーバーが
 * 乗務員の取消を拒む。遠隔は「運行管理者が出ないので点呼をやめる」が受け持つ) のときは取り消さずに戻るだけ
 */
function restartFromBeginning(): void {
  const s = session.value
  if (!s || !isTenkoPhaseCancellable(tenkoPhase(s)) || s.status === 'judgment_pending') {
    handleReset()
    return
  }
  void cancelAndReset(RESTART_CANCEL_REASON)
}

// 判定待ちの間はセッションを取り直し、判定が入ったら完了の表示に変える (取り直さないと「判定を待っています」の
// まま変わらない)。取れなかった回は次の回に回す
const JUDGMENT_POLL_MS = 5000
let judgmentTimer: ReturnType<typeof setInterval> | null = null
function stopJudgmentPoll(): void {
  if (judgmentTimer) clearInterval(judgmentTimer)
  judgmentTimer = null
}
watch(awaitingJudgment, (waiting) => {
  stopJudgmentPoll()
  if (!waiting || isPreview) return
  judgmentTimer = setInterval(async () => {
    const id = session.value?.id
    if (!id) return
    try {
      const latest = await getTenkoSession(id)
      if (session.value?.id === id) session.value = latest
    }
    catch {
      // 次の回に取り直す
    }
  }, JUDGMENT_POLL_MS)
}, { immediate: true })
onUnmounted(stopJudgmentPoll)

// 遠隔点呼: 繋ぐべき状態になったら WebRTC 接続
watch(shouldConnectRemote, async (connectNow) => {
  if (!connectNow || !session.value?.id || isPreview) return
  try {
    await camera.start('user')
    // カメラ映像 + マイク音声を合成して送信
    let streamToSend = camera.stream.value
    try {
      audioStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false })
      if (streamToSend) {
        streamToSend = new MediaStream([
          ...streamToSend.getVideoTracks(),
          ...audioStream.getAudioTracks(),
        ])
      }
    }
    catch {
      // マイク拒否時はビデオのみで続行
    }
    combinedStream.value = streamToSend
    await webRtc.connect(config.public.signalingUrl, session.value.id, 'room', await roomToken())
    if (streamToSend) {
      await webRtc.startStreaming(streamToSend)
    }
    // デモでは録らない (プレビューは上で抜けている)。再接続 (reconnect) では止めない (相手のストリームの差し替えで区切られる)
    if (!isDemoMode.value) {
      callRecording.start({
        sessionId: session.value.id, side: 'driver', localAudio: audioStream, remoteStream: webRtc.remoteStream, scope: 'default',
      })
    }
  }
  catch {
    // カメラ/WebRTC 失敗は点呼フローをブロックしない
  }
})

// 管理者が切断 → オーバーレイ表示
const hadPeerConnected = ref(false)
watch(
  () => webRtc.isPeerConnected.value,
  (connected) => {
    if (!isRemote.value) return
    if (connected) hadPeerConnected.value = true
  }
)
const isDisconnected = computed(
  () => isRemote.value && hadPeerConnected.value && !webRtc.isPeerConnected.value
)

async function reconnect() {
  if (!session.value?.id) return
  try {
    await webRtc.connect(config.public.signalingUrl, session.value.id, 'room', await roomToken())
    if (camera.stream.value) await webRtc.startStreaming(camera.stream.value)
  } catch {
    // 失敗しても点呼フローはブロックしない
  }
}

// BLE Medical Gateway (体温・血圧)
const {
  latestTemperature: bleTemperature,
  latestBloodPressure: bleBloodPressure,
  error: bleError,
} = useBleGateway()

// 体温計・血圧計 (BLE ゲートウェイ) の接続・読み取りの失敗は、体温・血圧の段にいるあいだだけ故障として残す
// (他の段・他の画面で出たものは、この点呼の記録ではない)
watch(bleError, (message) => {
  if (!message || step.value !== 'medical') return
  reportFailure({
    type: 'measurement_recording_failed',
    description: '体温計・血圧計の接続・読み取りに失敗しました',
    device: '体温計・血圧計',
    sessionId: session.value?.id,
  })
})

/**
 * この端末で血圧を使うか (Refs ippoan/alc-app-s3#135 / ippoan/alc-app#347)。
 * `BleStatus` / `ManualMedicalInput` と同じ `useBpUiEnabled()` を見る — 以前の
 * `bpEnabled` 単独では、CoreS3 キオスクで血圧が必須なのに「遠隔点呼に切り替える」の
 * 逃げ道が出なかった。
 */
const { showBpUi } = useBpUiEnabled()


// --- NFC / 手動入力 ---
const manualIdInput = ref('')
const useManualInput = ref(false)
const manualError = ref<string | null>(null)

// --- 打刻 ---
// 遠隔点呼・自動点呼でも、かざしたカードの打刻を書く (通常点呼の `NormalMeasurement` と同じ)。
// 読んだ時点ではカードを預かるだけで、**点呼が始まったとき** (`onSessionStarted`) にセッションの測定へ結んで
// 打つ — 打刻履歴に「遠隔点呼」「自動点呼」の区分とアルコールの値が出る。再開した点呼では打たない
// (最初の開始で打ってある)。機体が自分で打刻を送る構成 (CoreS3・LAN 版) では重ねて打たない (`deviceSendsPunch`)
let pendingPunch: { cardId: string, cardKind?: PunchCardKind } | null = null

/** 預かったカードの打刻を、始まった点呼の測定に結んで書く (best-effort: 失敗しても点呼は止めない) */
function punchForSession(s: TenkoSession) {
  const p = pendingPunch
  pendingPunch = null
  if (!p) return
  punchTimecard(p.cardId, s.measurement_id, p.cardKind).catch((e) => {
    console.warn('[TenkoKiosk] punchTimecard failed:', e)
  })
}

async function onNfcRead(nfcId: string, _expiry?: Date, source?: NfcReadSource, cardType?: NfcReadEvent['card_type']) {
  if (isPreview) {
    await identifyEmployee('', '')
    return
  }
  pendingPunch = deviceSendsPunch(source, veinSerial.deviceInfo.value?.flavor)
    ? null
    : { cardId: nfcId, cardKind: cardType === 'driver_license' ? 'license' : undefined }
  try {
    const emp = await getEmployeeByNfcId(nfcId)
    identifiedEmployee.value = emp
    await identifyEmployee(emp.id, emp.name)
  } catch (e) {
    reportApiFailure(e, '乗務員の照会')
    error.value = employeeLookupFailureMessage(e, employeeNotFoundByNfc(nfcId))
  }
}

async function onManualSubmit() {
  const input = manualIdInput.value.trim()
  if (!input) return
  manualError.value = null
  // 手入力はカードが無いので打刻しない (通常点呼と同じ)
  pendingPunch = null
  if (isPreview) {
    await identifyEmployee('', '')
    return
  }
  try {
    const emp = await getEmployeeByCode(input)
    identifiedEmployee.value = emp
    await identifyEmployee(emp.id, emp.name)
  } catch (e) {
    reportApiFailure(e, '乗務員の照会')
    manualError.value = employeeLookupFailureMessage(e, employeeNotFoundByCode(input))
  }
}

// --- 指静脈 (Refs ippoan/vein-match#20) ---
// 乗務員の特定は最初の段の NFC (免許証)・社員番号で行い、**その後の顔認証を指静脈に置き換える**
// (遠隔点呼・自動点呼とも)。Vein Station がつながっていれば顔認証の段で指を置かせ、当たった人が
// 最初の段で特定した人と同じなら本人確認とする。**遠隔点呼・自動点呼は Vein Station でしか行わない**
// (2026-11-01 決定) — つながっていない端末はこの段で止める (デモだけは顔認証の画面)。ただし本人が
// 「顔認証でやる」を選べば顔認証 (1:1) で確かめて進める (Refs ippoan/alc-app#975。Vein Station が無くても出す)。
const veinSerial = useVeinSerial()
// 照合の手順・接続・写しの同期・指の合図は 3 つの入口で共通 (useVeinEmployeeIdentify)
/** 最初の段で特定した人と別の人の指だったとき */
function otherPersonVeinMessage() {
  return `${employeeName.value || '最初に確認した人'}さんの指静脈と一致しません。本人の指を置いてください`
}
const VEIN_NO_RECORD_MESSAGE = 'この人の承認済みの指静脈の記録がありません。登録して運行管理者の承認を受けてください'
const vein = useVeinEmployeeIdentify({
  label: 'kiosk',
  missMessage: VEIN_NO_MATCH_MESSAGE,
  pendingMessage: name => `${name ?? 'この人'}さんの指静脈は未承認です。血圧測定の画面の「未承認の指静脈」から運行管理者が承認してください`,
  // 最初の段で特定した人と同じなら本人確認 (端末のカメラで撮る設定なら、その瞬間の顔を 1 枚撮る)。
  // 別の人なら理由を出して置き直させる
  onEmployee: (emp) => {
    if (emp.id !== employeeId.value) {
      return otherPersonVeinMessage()
    }
    if (identityFaceByKiosk.value) void captureIdentityFaceAndAuth()
    else onFaceAuthResult({ verified: true, similarity: 0, skipped: true, method: 'vein' })
    return null
  },
  // 指が置かれた合図で照合を始めるのは、顔認証の段で指静脈を使っているときだけ (「顔認証でやる」の間は受けない)
  isIdle: () => useVeinForIdentity.value && !vein.busy.value && !faceIdentityActive.value,
  // 本人は最初の段で決まっている: その人の記録だけをモジュールに用意して 1:1 で照合する (Refs ippoan/alc-app-s3#352)
  expectedEmployeeId: () => employeeId.value || null,
  noRecordMessage: VEIN_NO_RECORD_MESSAGE,
  // 指静脈リーダー (Vein Station) の読み取り・記録の用意の失敗だけを故障として残す。
  // 不一致・別人・未承認・指を置かなかった、は利用者側のことなので残さない
  onDeviceError: () => reportFailure({
    type: 'face_recognition_error',
    description: '指静脈リーダーの読み取りに失敗しました',
    device: '指静脈リーダー',
    sessionId: session.value?.id,
  }),
})

/** 指静脈の照合を始めてよいか (本人確認の段・Vein Station がつながっている) */
const useVeinForIdentity = computed(() =>
  step.value === 'face_auth' && !isDemoMode.value && !isPreview
  && veinSerial.isSupported && veinSerial.isConnected.value,
)
/** 本人確認の段で止めている理由 (Vein Station が無い)。`null` なら止めていない */
const VEIN_STATION_MISSING_MESSAGE = 'Vein Station (指静脈読み取り端末) が接続されていません。USB でつないでください'
const veinMissingReason = computed<string | null>(() => {
  if (isDemoMode.value || isPreview) return null
  if (!veinSerial.isSupported) return 'この端末では指静脈を読めません (Chrome の Web Serial が要ります)。遠隔点呼・自動点呼は Vein Station をつないだ PC で行ってください'
  if (!veinSerial.isConnected.value) return VEIN_STATION_MISSING_MESSAGE
  return null
})

// 本人確認の段に入ったら、その人の記録をすぐモジュールに書き始める (約 2 秒。指を置くまでの間と重ねる)
watch(useVeinForIdentity, (use) => {
  if (use && employeeId.value) vein.prewrite(employeeId.value)
}, { immediate: true })

// 点呼の開始時 (最初の画面に戻ったとき): 前回の同期から時間がたっていれば取り直す
watch(step, (s) => {
  if (s === 'nfc' && !isPreview) void vein.sync({ ifOlderThanMs: VEIN_TEMPLATE_SYNC_INTERVAL_MS })
})

// --- 端末のシリアル OTA (Refs ippoan/alc-app-s3#279) ---
// 合図の受けは VeinFleetHost.vue (タブに関係なく常に在る。Refs ippoan/alc-app#813)。
// この画面は、点呼の途中 (待機画面 = NFC 待ちで指静脈の読み取り中でない、以外) を「機体を使用中」と申告するだけ
const isKioskIdle = computed(() => step.value === 'nfc' && !vein.busy.value)
// 「更新中」の幕は FirmwareOtaHost.vue が描く (タブに関係なく常に在る。Refs ippoan/alc-app#403)
useKioskScreen().declareDeviceBusy(() => !isKioskIdle.value)

// --- 顔認証結果 ---
// 端末のカメラで残す設定なら、照合した瞬間の顔が無いまま点呼を始めない (指静脈・「顔認証でやる」・再開のどれも。
// 再開も onFaceAuthComplete を通るのでここで揃う)。監視カメラで残す設定・デモ・画面確認は撮らないので今どおり
function onFaceAuthResult(result: FaceAuthResult) {
  if (!result.verified) return
  if (identityFaceByKiosk.value && !result.snapshot) {
    identityFaceError.value = IDENTITY_FACE_FAILED_MESSAGE
    reportFailure({
      type: 'photo_storage_error',
      description: `本人確認 (${result.method === 'vein' ? '指静脈の照合' : '顔認証'}) のときの顔をカメラで撮れませんでした`,
      device: 'カメラ',
      sessionId: session.value?.id,
    })
    return
  }
  onFaceAuthComplete(result)
}

// --- 「顔認証でやる」(Refs ippoan/alc-app#975) ---
// 本人確認の段で、指静脈の代わりに顔認証 (1:1) で確かめる。Vein Station が無い端末でもこれで進められる。
// 通ったら指静脈と同じく点呼を始める (本人確認の方法 `face` と、照合した瞬間の顔をサーバーへ)
/** 顔認証の画面を出している (指静脈のボタン・カメラのプレビューを隠し、指の合図を受けない) */
const faceIdentityActive = ref(false)
/** 最初の段で引いた乗務員の行 (顔の登録の状態を見る) */
const identifiedEmployee = ref<ApiEmployee | null>(null)
/** 「顔認証でやる」で確かめる人 (最初の段で引いた人が今の乗務員のときだけ) */
const faceIdentityEmployee = computed(() =>
  identifiedEmployee.value && identifiedEmployee.value.id === employeeId.value ? identifiedEmployee.value : null)
watch(step, (s) => {
  if (s !== 'face_auth') faceIdentityActive.value = false
})

// --- 本人確認のときの顔 (自己点検表 ト①「生体認証をする時の顔の画像」。Refs ippoan/alc-app#720) ---
/** この端末のカメラで撮るか (端末の設定。デモは顔認証の画面なので撮らない) */
const identityFaceByKiosk = computed(() => !isDemoMode.value && !isPreview && readIdentityFaceSource() === 'kiosk')
/** 撮れなかったときの案内 (撮れなければ点呼を始めない) */
const identityFaceError = ref<string | null>(null)
const IDENTITY_FACE_FAILED_MESSAGE = 'カメラで顔を撮れなかったため点呼を始められません。運行管理者に連絡してください'

// 画面確認: 本人確認の段の表示 (指を置く前後・失敗) を見本で出す。機器には触れず、表示だけを差し替える
const previewVeinMessages: Record<PreviewVeinView, () => string | null> = {
  waiting: () => null,
  again: () => null,
  no_match: () => VEIN_NO_MATCH_MESSAGE,
  other_person: otherPersonVeinMessage,
  no_record: () => VEIN_NO_RECORD_MESSAGE,
  missing: () => null,
  camera: () => null,
}
const veinBusyShown = computed(() => previewVein.value === 'waiting' || previewVein.value === 'again' || vein.busy.value)
const veinAgainShown = computed(() => previewVein.value === 'again' || vein.again.value)
const veinErrorShown = computed(() => (previewVein.value && previewVeinMessages[previewVein.value]()) || vein.error.value)
const veinMissingShown = computed(() => previewVein.value === 'missing' ? VEIN_STATION_MISSING_MESSAGE : veinMissingReason.value)
const identityFaceErrorShown = computed(() => previewVein.value === 'camera' ? IDENTITY_FACE_FAILED_MESSAGE : identityFaceError.value)

/** 指静脈の照合のときの顔を撮るカメラを起こす (本人確認の段で、端末のカメラで撮る設定のとき) */
async function startIdentityCamera() {
  if (step.value !== 'face_auth' || !identityFaceByKiosk.value) return
  identityFaceError.value = null
  try {
    await identityCamera.start('user')
  }
  catch {
    // 起きなくても照合は続けられる (撮る時点で撮れなければ止める)。故障は撮れなかったときに残す
  }
}

// 本人確認の段に入ったらカメラを起こし、出たら止める
watch(step, async (s, prev) => {
  if (prev === 'face_auth' && s !== 'face_auth') identityCamera.stop()
  await startIdentityCamera()
})
// 「顔認証でやる」の間はカメラを顔認証に譲り、指静脈に戻ったら起こし直す
watch(faceIdentityActive, (a) => {
  if (a) identityCamera.stop()
  else void startIdentityCamera()
})

/** 指静脈で本人確認のボタン。画面確認では照合せずに次の段へ */
function onVeinIdentifyClick() {
  if (isPreview) onFaceAuthResult({ verified: true, similarity: 0, skipped: true, method: 'vein' })
  else void vein.identify()
}

/** 照合が一致した瞬間の顔を撮り、本人確認として渡す (撮れなければ onFaceAuthResult が故障として残して止める) */
async function captureIdentityFaceAndAuth() {
  const snapshot = await identityCamera.takeSnapshotAsync()
  onFaceAuthResult({ verified: true, similarity: 0, skipped: true, method: 'vein', snapshot: snapshot ?? undefined })
}

// --- アルコール測定結果 ---
async function onMeasurementResult(result: MeasurementResult) {
  if (isPreview) {
    await onAlcoholMeasured('', {})
    return
  }
  // 段に入ったときの測定の作成が失敗していたら、ここでもう一度作る (段は測定の保存でしか進まない)
  if (!alcoholMeasurementId.value) await startAlcoholMeasurement()
  const measurementId = alcoholMeasurementId.value
  // 吹きかけたときの 1 枚 (検知メールに添付される)。通常点呼と同じく測定中に入った瞬間の 1 枚、
  // 無ければ今の 1 枚。**録画を止める前に** (止めるとカメラが落ちる) (Refs #983)
  const blowPhoto = takeMeasuringPhoto() ?? await takeBlowSnapshot().catch(() => null)
  // **段を進める前に**録画を止めて blob を確定させる (進めると段が unmount される)
  await finishBlowRecording(employeeId.value, measurementId ?? undefined)
  sendResult(result)
  if (!measurementId) return
  uploadBlowRecording(measurementId)
  // 写真を上げて測定に載せる (失敗しても測定の保存は止めない)
  if (blowPhoto) {
    try {
      result.facePhotoUrl = await uploadFacePhoto(blowPhoto)
    }
    catch (e) {
      console.warn('[TenkoKiosk] blow photo upload failed:', e)
    }
  }
  // 測定の保存と同じ要求で段を進める。**待つ** — 段の結果 (検知・次の段) はこの応答で決まる
  const retry = await onAlcoholMeasured(measurementId, completedMeasurementFields(result))
  if (retry) {
    // 測り直しは新しい測定で (この測定は完了済みかもしれない)
    alcoholMeasurementId.value = null
    await openBlowCamera()
    await startAlcoholMeasurement()
  }
}

// --- BLE 医療データ → 送信 ---
function onMedicalNext(opts?: VitalsOverSubmitOptions) {
  medicalInputSource.value = 'ble'
  medicalSourceLabel.value = thermoHub.label.value
  const data: SubmitMedicalData = {}
  if (bleTemperature.value) {
    data.temperature = bleTemperature.value.value
    data.medical_measured_at = bleTemperature.value.measuredAt.toISOString()
  }
  if (bleBloodPressure.value) {
    data.systolic = bleBloodPressure.value.systolic
    data.diastolic = bleBloodPressure.value.diastolic
    data.pulse = bleBloodPressure.value.pulse
    if (!data.medical_measured_at) {
      data.medical_measured_at = bleBloodPressure.value.measuredAt.toISOString()
    }
  }
  onMedicalSubmit(data, opts)
}

/**
 * 体温・血圧の段で画面が許容外と判断し、数え下げ (または設定の動きのボタン・「遠隔点呼へ移行」) から送る
 * (Refs yhonda-ohishi-alc/alc-app#676)。体温が無くても揃っている値で送り、サーバーが企業設定どおりに動かす。
 * 「遠隔点呼へ移行」なら中断になった後に続けて遠隔点呼へ移す (送った後に外れる BleStatus ではなくここから)
 */
function onVitalsOverNext(thenRemote: boolean) {
  onMedicalNext({ vitalsOver: true, thenRemote })
}

// 医療データ入力元トラッキング
const medicalInputSource = ref<'ble' | 'manual' | null>(null)
// 体温計がつながっていた機体の名前 (CoreS3 / Vein Station)。「次へ」の時点で控え、結果の札に出す。
// 機体によらず「CoreS3」と出ていた (Refs ippoan/alc-app#735)
const { thermo: thermoHub } = useUsbHub()
const medicalSourceLabel = ref<string | null>(null)

// --- 遠隔点呼への切り替え (Refs ippoan/alc-app-s3#135) ---
// 理由は自由入力にせず選択肢から選ばせる (サーバが `reason` を必須で受け、後で集計する)
const isChoosingEscalationReason = ref(false)

function chooseEscalationReason(reason: TenkoRemoteEscalationReason) {
  isChoosingEscalationReason.value = false
  escalateToRemote(reason)
}

// --- 体温・血圧が平時の範囲外のときの動き (企業設定の 3 択。Refs yhonda-ohishi-alc/alc-app#676) ---
// 点呼を始めるとき (免許証などで本人が決まり、最初の段を離れたとき) に 1 回だけキオスクの鍵で読む。
// 読めなければ ① `interrupt` (今までの動き) として扱う
const vitalsAction = ref<VitalsOutOfRangeAction>('interrupt')
async function loadVitalsAction() {
  try {
    vitalsAction.value = vitalsActionOf(await getKioskTenkoSettings())
  } catch {
    vitalsAction.value = 'interrupt'
  }
}
watch(step, (s, prev) => {
  if (prev === 'nfc' && s !== 'nfc') void loadVitalsAction()
})
/**
 * ③ 中止: 体温・血圧で中断したら 2 択 (遠隔点呼へ移行 / 中断) を出さずに中断で終える。設定が読めなかったときも
 * 取り違えないよう、セッション自身でも決める (③ の中断はサーバーが中断と同時に `interrupt_closed_at` を入れる)
 */
const vitalsCancelled = computed(() => awaitingVitalsResume.value
  && (vitalsAction.value === 'cancel' || session.value?.interrupt_closed_at != null))
/**
 * 体温・血圧の段の数え下げから送って中断になった (Refs yhonda-ohishi-alc/alc-app#676)。乗務員はその画面で 10 秒と
 * 「遠隔点呼へ移行」を見ているので、2 択の数え下げを重ねずにそのまま中断の案内へ。ただし「遠隔点呼へ移行」を
 * 送れなかったときは選び直せるよう 2 択に戻す
 */
const vitalsEndedOnScreen = computed(() => awaitingVitalsResume.value
  && vitalsDecidedOnScreen.value && !vitalsEscalateError.value)

// --- 健康の段 (体温・血圧・自己申告) の中断は廃止 (Refs yhonda-ohishi-alc/alc-app#676) ---
// 本人の意思だけの中断は再開できない (FAQ) ので、中断は機器の判断 (体温・血圧の許容外) だけにした。
// この理由の文言は、廃止前にキオスクで中断した点呼を開いたときに終わりの案内を出すため (過去の記録を読むためだけ) に残す
const KIOSK_HEALTH_INTERRUPT_REASON = '乗務員が健康状態の確認の途中で中断した'

/**
 * 廃止前のキオスクの「点呼を中断する」で中断した点呼なので、キオスクはそこで終わる。運行管理者の再開は
 * 待たず、乗務員は後でもう一度免許証から始める (Refs yhonda-ohishi-alc/alc-app#676)
 */
const healthInterruptEnded = computed(() => session.value?.cancel_reason === KIOSK_HEALTH_INTERRUPT_REASON)

// 手動入力からの医療データ送信
function onManualMedicalSubmit(data: SubmitMedicalData) {
  medicalInputSource.value = 'manual'
  medicalSourceLabel.value = null
  onMedicalSubmit(data)
}

/** 映像・音声を止める。遠隔だったときだけ呼ぶ */
function stopRemoteStreams() {
  // 最後の区切りを上げる (通話を切る前に止める)
  void callRecording.stop()
  webRtc.disconnect()
  camera.stop()
  audioStream?.getTracks().forEach(t => t.stop())
  audioStream = null
  combinedStream.value = null
}

// --- リセット時に手動入力もクリア ---
function handleReset() {
  // reset() が昇格を畳んで isRemote を false にするので、**先に**映像を止める
  if (isRemote.value) stopRemoteStreams()
  reset()
  manualIdInput.value = ''
  manualError.value = null
  useManualInput.value = false
  vein.error.value = null
  vein.reRegister.value = null
  medicalInputSource.value = null
  medicalSourceLabel.value = null
  isChoosingEscalationReason.value = false
  alcoholMeasurementId.value = null
  sessionMeasurementUsed.value = false
  resetBlowRecording()
}

onUnmounted(() => {
  stopAutoReset()
  if (isRemote.value) stopRemoteStreams()
})
</script>

<template>
  <div :class="[
    'w-full flex-1 overflow-y-auto px-4 pb-4 pt-1',
    twoColumn ? 'flex flex-wrap content-start justify-center gap-4 max-w-[66.667%] mx-auto' : 'flex flex-col items-center'
  ]">
    <!-- 2 列で通話を閉じたあと、もう一度開く (2 列の上に横いっぱいで出す) -->
    <ClientOnly>
      <!-- 横いっぱいの入れ物で包んで 1 段を占め、ボタンは 2 列の幅 (左 144 + 間 16 + 右 448px) に合わせる -->
      <div v-if="showVideoCall && twoColumn && !videoModalOpen" class="basis-full flex justify-center">
        <button
          type="button"
          data-testid="kiosk-video-open"
          class="w-full max-w-[38rem] py-2 rounded-xl bg-gray-900 text-white text-sm font-bold"
          @click="videoModalOpen = true"
        >
          通話を表示
        </button>
      </div>
    </ClientOnly>
    <!-- 左列 (横画面) / 上部 (縦画面): バナー + ステップ。
         2 列の左の列は見出しと段だけなので細く (中身との間を空けすぎない)。ビデオ通話は 2 列では画面の上に重ねて出す -->
    <div
      data-testid="kiosk-left-column"
      :class="twoColumn ? ['flex flex-col shrink-0', 'w-36'] : 'w-full flex flex-col items-center'"
    >
      <!-- 遠隔点呼 ビデオ通話。2 列では左の列が細いので、画面の上に重ねて (modal) 大きく出す -->
      <ClientOnly>
        <div
          v-if="showVideoCall"
          v-show="!twoColumn || videoModalOpen"
          data-testid="kiosk-video-call"
          :class="twoColumn ? 'fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-6' : 'w-full mb-4 max-w-md'"
        >
          <div :class="twoColumn ? 'w-[min(48rem,62vh)]' : ''">
            <div v-if="twoColumn" class="flex justify-end mb-2">
              <button
                type="button"
                data-testid="kiosk-video-close"
                class="px-3 py-1 rounded-lg bg-white/90 hover:bg-white text-gray-700 text-sm font-medium"
                @click="videoModalOpen = false"
              >
                閉じる
              </button>
            </div>
          <TenkoVideoCall
            :local-stream="combinedStream"
            :remote-stream="webRtc.remoteStream.value"
            :is-peer-connected="webRtc.isPeerConnected.value"
            :is-connected="webRtc.isConnected.value"
            :audio-levels="callRecording.levels.value"
          />
          <!-- 切断時ボタン -->
          <div v-if="isDisconnected" class="flex gap-2 mt-2">
            <button
              class="flex-1 py-1.5 text-sm rounded-lg bg-blue-500 hover:bg-blue-400 text-white font-medium"
              @click="reconnect"
            >
              再接続
            </button>
            <button
              class="flex-1 py-1.5 text-sm rounded-lg bg-gray-200 hover:bg-gray-300 text-gray-700 font-medium"
              @click="handleReset"
            >
              終了
            </button>
          </div>
          </div>
        </div>
      </ClientOnly>

      <!-- 遠隔点呼バナー: 点呼の画面を押し下げないよう右上に重ねる。スマホ幅では出さない -->
      <ClientOnly>
        <div
          v-if="isRemote"
          data-testid="remote-banner"
          class="hidden md:block fixed top-2 right-2 z-40 max-w-xs bg-blue-50/95 border border-blue-200 rounded-lg px-3 py-1 text-xs text-blue-700 font-medium shadow-sm"
        >
          {{ escalatedToRemote
            ? `遠隔点呼に切り替えました${escalationReason ? ` (${escalationReason})` : ''} — 運行管理者がビデオ通話で確認しています`
            : '遠隔点呼モード — 運行管理者がビデオ通話で確認しています' }}
        </div>
      </ClientOnly>

      <!-- デモモードバナー -->
      <ClientOnly>
        <div
          v-if="isDemoMode"
          :class="['w-full bg-purple-50 border border-purple-200 rounded-xl px-4 py-2 mb-2 text-center text-sm text-purple-700 font-medium', twoColumn ? '' : 'max-w-md']"
        >
          デモモード — 実機不要で点呼フローを体験できます
        </div>
      </ClientOnly>

      <!-- 画面確認の操作帯: 画面の右端に縦 1 列で重ねる (本物の画面の配置を押し下げない)。たためる。
           段へ直接移る / 次へ / 業務前・業務後 (実際の点呼は作らない) -->
      <div
        v-if="isPreview && previewBarOpen"
        data-testid="preview-bar"
        title="画面確認 — 点呼は記録されません"
        class="fixed right-0 top-14 z-50 flex flex-col items-stretch gap-0.5 p-1 max-h-[calc(100vh-12rem)] overflow-y-auto bg-amber-50/95 border border-r-0 border-amber-300 rounded-l-lg text-amber-900 text-xs whitespace-nowrap shadow"
      >
        <span class="font-bold shrink-0 text-center">画面確認<span class="sr-only"> — 点呼は記録されません</span></span>
        <button
          v-for="t in PREVIEW_TYPES"
          :key="t"
          :data-testid="`preview-type-${t}`"
          class="shrink-0 px-2 py-0.5 rounded border font-bold"
          :class="tenkoType === t ? 'bg-amber-600 text-white border-amber-600' : 'bg-white text-amber-800 border-amber-300'"
          @click="previewSetType(t)"
        >
          {{ tenkoTypeLabel(t) }}
        </button>
        <button
          data-testid="preview-two-column"
          class="shrink-0 px-2 py-0.5 rounded border font-bold"
          :class="previewTwoColumn ? 'bg-amber-600 text-white border-amber-600' : 'bg-white text-amber-800 border-amber-300'"
          @click="previewTwoColumn = !previewTwoColumn"
        >
          2 列
        </button>
        <!-- 1 つ上 / 下の項目へ (キーボードの ↑↓ でも) -->
        <div class="shrink-0 flex gap-0.5">
          <button
            data-testid="preview-up"
            class="flex-1 px-2 py-0.5 rounded bg-amber-600 text-white font-bold"
            aria-label="1 つ上の項目へ"
            @click="previewMove(-1)"
          >
            ▲
          </button>
          <button
            data-testid="preview-down"
            class="flex-1 px-2 py-0.5 rounded bg-amber-600 text-white font-bold"
            aria-label="1 つ下の項目へ"
            @click="previewMove(1)"
          >
            ▼
          </button>
        </div>
        <hr class="shrink-0 border-amber-300">
        <template v-for="(key, i) in stepKeys" :key="key">
          <button
            :data-testid="`preview-step-${key}`"
            class="shrink-0 px-2 py-0 rounded-full border"
            :class="step === key && !(key === 'nfc' && previewNfcRead) && !(key === 'face_auth' && previewVein) && !(key === 'alcohol' && previewAlc) ? 'bg-amber-600 text-white border-amber-600' : 'bg-white text-amber-800 border-amber-300'"
            @click="previewGoToStep(key)"
          >
            {{ stepLabels[i] }}
          </button>
          <!-- NFC を読んだ直後の表示 (緑の枠・読み取り・免許証の有効期限) -->
          <template v-if="key === 'nfc'">
            <button
              v-for="r in PREVIEW_NFC_READS"
              :key="r.key"
              :data-testid="`preview-nfc-read-${r.key}`"
              class="shrink-0 ml-3 px-2 py-0 rounded-full border"
              :class="step === 'nfc' && previewNfcRead === r.key ? 'bg-amber-600 text-white border-amber-600' : 'bg-white text-amber-800 border-amber-300'"
              @click="previewShowNfcRead(r.key)"
            >
              {{ r.label }}
            </button>
          </template>
          <!-- 本人確認の段の表示 (指を置く前後・失敗) -->
          <template v-if="key === 'face_auth'">
            <button
              v-for="v in PREVIEW_VEIN_VIEWS"
              :key="v.key"
              :data-testid="`preview-vein-${v.key}`"
              class="shrink-0 ml-3 px-2 py-0 rounded-full border"
              :class="step === 'face_auth' && previewVein === v.key ? 'bg-amber-600 text-white border-amber-600' : 'bg-white text-amber-800 border-amber-300'"
              @click="previewShowVein(v.key)"
            >
              {{ v.label }}
            </button>
          </template>
          <!-- アルコール測定の段の表示 (機体につないだ測定の見た目) -->
          <template v-if="key === 'alcohol'">
            <button
              v-for="a in PREVIEW_ALC_VIEWS"
              :key="a.key"
              :data-testid="`preview-alc-${a.key}`"
              class="shrink-0 ml-3 px-2 py-0 rounded-full border"
              :class="step === 'alcohol' && previewAlc?.key === a.key ? 'bg-amber-600 text-white border-amber-600' : 'bg-white text-amber-800 border-amber-300'"
              @click="previewShowAlc(a)"
            >
              {{ a.label }}
            </button>
          </template>
        </template>
        <button
          v-for="extra in PREVIEW_EXTRA_STEPS"
          :key="extra.key"
          :data-testid="`preview-step-${extra.key}`"
          class="shrink-0 px-2 py-0 rounded-full border"
          :class="step === extra.key ? 'bg-amber-600 text-white border-amber-600' : 'bg-white text-amber-800 border-amber-300'"
          @click="previewGoToStep(extra.key)"
        >
          {{ extra.label }}
        </button>
        <button
          data-testid="preview-next"
          class="shrink-0 px-2 py-1 rounded bg-amber-600 text-white font-bold"
          @click="previewNext"
        >
          次へ ›
        </button>
        <button
          data-testid="preview-fold"
          class="shrink-0 px-2 py-0.5 rounded border border-amber-300 bg-white"
          aria-label="画面確認の操作帯をたたむ"
          @click="previewBarOpen = false"
        >
          ×
        </button>
      </div>
      <button
        v-if="isPreview && !previewBarOpen"
        data-testid="preview-unfold"
        class="fixed right-0 top-1/2 -translate-y-1/2 z-50 px-1 py-2 rounded-l-lg bg-amber-600/80 text-white text-xs font-bold [writing-mode:vertical-rl]"
        @click="previewBarOpen = true"
      >
        画面確認
      </button>

      <!-- デモ用点呼予定作成 (NFCステップのみ表示) -->
      <ClientOnly>
        <DemoScheduleCreator v-if="isDemoMode && !isRemote && step === 'nfc'" :class="['w-full mb-4', twoColumn ? '' : 'max-w-md']" />
      </ClientOnly>

      <!-- 顔データ同期中 -->
      <div
        v-if="isFaceSyncing"
        :class="['w-full bg-green-50 border border-green-200 rounded-xl px-4 py-2 mb-2 text-center text-sm text-green-700', twoColumn ? '' : 'max-w-md']"
      >
        顔データ同期中...
      </div>

      <header :class="['w-full text-center', twoColumn ? 'py-1' : 'max-w-md pt-0 pb-2']">
        <h1 :class="['font-bold text-gray-800', twoColumn ? 'text-lg' : 'text-2xl']">{{ isRemote ? '遠隔点呼' : '自動点呼' }}</h1>
        <!-- 点呼種別 (遠隔点呼かつ乗務員未特定のみトグル。予定に依存せず画面で選ぶ。Refs #310) -->
        <!-- 2 列のときは左の列が細いので縦に並べる -->
        <div
          v-if="remoteMode && step === 'nfc'"
          data-testid="remote-tenko-type"
          :class="['flex gap-3 mt-2 mx-auto', twoColumn ? 'flex-col w-full' : 'w-full max-w-md']"
        >
          <button
            class="flex-1 py-2.5 rounded-xl text-lg font-bold border-2 transition-colors"
            :class="tenkoType === 'pre_operation'
              ? 'bg-blue-600 text-white border-blue-600'
              : 'bg-white text-blue-600 border-blue-300 hover:bg-blue-50'"
            @click="selectedTenkoType = 'pre_operation'"
          >
            {{ tenkoTypeLabel('pre_operation') }}
          </button>
          <button
            class="flex-1 py-2.5 rounded-xl text-lg font-bold border-2 transition-colors"
            :class="tenkoType === 'post_operation'
              ? 'bg-orange-500 text-white border-orange-500'
              : 'bg-white text-orange-500 border-orange-300 hover:bg-orange-50'"
            @click="selectedTenkoType = 'post_operation'"
          >
            {{ tenkoTypeLabel('post_operation') }}
          </button>
        </div>
        <!-- 自動点呼は予定を選ぶまで種別が決まらないので、NFC・予定選択の段では出さない
             (画面確認は操作帯で選んだ種別が最初から入っているため、本物と揃える) -->
        <p v-else-if="tenkoType && (remoteMode || (step !== 'nfc' && step !== 'schedule_select'))" data-testid="tenko-type-badge" class="mt-1 text-sm">
          <span
            class="px-2 py-0.5 rounded text-xs font-bold"
            :class="isPreOperation ? 'bg-blue-100 text-blue-700' : 'bg-orange-100 text-orange-700'"
          >
            {{ isPreOperation ? '業務前' : '業務後' }}
          </span>
        </p>
        <p v-if="employeeName && step !== 'nfc'" class="mt-1 text-sm font-medium text-gray-600">{{ employeeName }}</p>

        <!-- ステップインジケーター (2 列のときは左の列に縦 1 列で並べ、矢印は出さない) -->
        <div
          v-if="step !== 'nfc'"
          data-testid="step-indicator"
          :class="['flex items-center mt-3', twoColumn ? 'flex-col gap-1' : 'flex-wrap gap-y-1 justify-center']"
        >
          <template v-for="(s, i) in stepLabels" :key="i">
            <div
              class="flex items-center gap-1.5 px-3 rounded-full text-xs font-bold whitespace-nowrap"
              :class="{
                'w-36 justify-center py-1': twoColumn,
                'py-1.5': !twoColumn,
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
              v-if="!twoColumn && i < stepLabels.length - 1"
              class="w-4 h-4 mx-1 shrink-0"
              :class="i < currentStepIndex ? 'text-green-400' : 'text-gray-300'"
              fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5"
            >
              <path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7" />
            </svg>
          </template>
        </div>
        <!-- 記録の一部を管理者がこの端末で外した人: 本人確認は通したうえで登録し直しを勧める (Refs ippoan/alc-app#745) -->
        <p v-if="vein.reRegister.value" data-testid="vein-re-register" class="mt-2 text-center text-sm text-amber-700">{{ vein.reRegister.value }}</p>
      </header>

      <!-- リセットリンク (横画面時は左列に配置) -->
      <div v-if="twoColumn && step !== 'nfc'" class="mt-auto pt-2">
        <div class="flex justify-center">
          <button data-testid="restart-tenko" :disabled="cancellingSession" class="text-gray-500 hover:text-gray-700 text-sm disabled:opacity-50" @click="restartFromBeginning">
            最初からやり直す
          </button>
        </div>
      </div>
    </div>

    <!-- 右列 (横画面) / メインコンテンツ (縦画面) -->
    <main :class="['w-full flex-1', twoColumn ? 'min-h-0 overflow-y-auto max-w-md' : 'max-w-md']">
      <div v-if="adminLoginWarning" data-testid="admin-login-warning" class="bg-red-50 border border-red-300 rounded-xl p-3 mb-4 text-sm text-red-800 font-medium">
        この端末は管理者のアカウントでログインしています。このままでは点呼が始められないことがあります。ログアウトしてください。
      </div>
      <!-- グローバルエラー -->
      <div v-if="startNotice" data-testid="start-notice" class="bg-amber-50 border border-amber-200 rounded-xl p-3 mb-4 text-sm text-amber-800">
        {{ startNotice }}
      </div>
      <div v-if="error" class="bg-red-50 border border-red-200 rounded-xl p-3 mb-4 text-sm text-red-700">
        {{ error }}
      </div>

      <!-- ローディング -->
      <div v-if="isLoading" class="flex justify-center py-8">
        <span class="w-6 h-6 rounded-full border-2 border-blue-600 border-t-transparent animate-spin" />
      </div>

      <!-- Step 1: NFC / 手動入力 -->
      <div v-else-if="step === 'nfc'" class="flex flex-col gap-4">
        <div class="bg-white rounded-2xl p-4 shadow-sm">
          <div v-if="!useManualInput && !isDemoMode">
            <NfcStatus license-only :preview-read="previewNfcRead" @read="onNfcRead">
              <!-- 見出しと NFC の状態を 1 行に -->
              <template #title>
                <h2 class="text-lg font-semibold text-gray-700 mr-auto">乗務員ID</h2>
              </template>
            </NfcStatus>
            <button
              class="w-full mt-4 text-sm text-gray-500 hover:text-gray-700 underline"
              @click="useManualInput = true"
            >
              手動でIDを入力する
            </button>
          </div>

          <div v-else>
            <h2 class="text-lg font-semibold text-gray-700 mb-4">乗務員ID</h2>
            <p class="text-sm text-gray-500 mb-4">
              {{ isDemoMode ? 'デモ: 社員番号を入力してください' : '社員番号を入力してください' }}
            </p>
            <input
              v-model="manualIdInput"
              type="text"
              placeholder="社員番号 (例: 001)"
              class="w-full px-4 py-3 border border-gray-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
              @keyup.enter="onManualSubmit"
            >
            <p v-if="manualError" class="mt-2 text-sm text-red-600">{{ manualError }}</p>
            <button
              :disabled="!manualIdInput.trim()"
              class="w-full mt-4 px-6 py-3 bg-blue-600 text-white rounded-xl font-medium disabled:opacity-50 hover:bg-blue-700 transition-colors"
              @click="onManualSubmit"
            >
              次へ
            </button>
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

      <!-- Step 2: スケジュール選択 -->
      <div v-else-if="step === 'schedule_select'" class="flex flex-col gap-4">
        <div class="bg-white rounded-2xl p-4 shadow-sm">
          <h2 class="text-lg font-semibold text-gray-700 mb-4">点呼予定選択</h2>
          <TenkoScheduleSelect
            :schedules="pendingSchedules"
            :employee-name="employeeName"
            :resumable-sessions="resumableSessions"
            :interrupted-sessions="interruptedSessions"
            :dev-device="scheduleDevDevice"
            @select="selectSchedule"
            @resume="resumeSession"
            @no-schedule="proceedWithoutSchedule"
            @back="handleReset"
          />
        </div>
      </div>

      <!-- Step 3: 本人確認 (指静脈) -->
      <div v-else-if="step === 'face_auth'" class="flex flex-col gap-4">
        <div class="bg-white rounded-2xl p-4 shadow-sm">
          <!-- 本人確認は指静脈か、本人が選んだときの顔認証 (「顔認証でやる」)。デモだけ顔認証の画面 -->
          <FaceAuth
            v-if="isDemoMode"
            :employee-id="employeeId"
            mode="verify"
            :demo-mode="true"
            @result="onFaceAuthResult"
            @cancel="reset"
          />
          <template v-else>
            <h2 class="text-lg font-semibold text-gray-700 mb-4">{{ faceIdentityActive ? '顔認証で本人確認' : '指静脈で本人確認' }}</h2>
            <p v-if="veinMissingShown" v-show="!faceIdentityActive" data-testid="vein-missing" class="text-sm text-red-600">{{ veinMissingShown }}</p>
            <div v-else v-show="!faceIdentityActive">
              <p class="text-sm text-gray-600 mb-4">{{ employeeName }}さん、Vein Station に指を置いてください</p>
              <button
                data-testid="vein-identify"
                :disabled="veinBusyShown"
                class="w-full px-6 py-3 bg-emerald-600 text-white rounded-xl font-medium disabled:opacity-50 hover:bg-emerald-700 transition-colors"
                @click="onVeinIdentifyClick"
              >
                {{ veinBusyShown ? (veinAgainShown ? 'もう一度置いてください…' : '指を置いてください…') : '指静脈で本人確認' }}
              </button>
              <p v-if="veinErrorShown" data-testid="vein-error" class="mt-2 text-sm text-red-600">{{ veinErrorShown }}</p>
              <!-- 本人確認のときの顔を撮るカメラのプレビュー (v-show: start の時点で video が在る必要がある) -->
              <video
                v-show="identityFaceByKiosk"
                ref="identityVideoRef"
                data-testid="identity-face-preview"
                autoplay
                playsinline
                muted
                class="mt-4 w-40 mx-auto aspect-video rounded-lg object-cover border border-gray-200"
              />
            </div>
            <!-- 指静脈の代わりに顔認証で確かめる (Vein Station が無い端末でも出す) -->
            <FaceIdentityOption
              v-if="faceIdentityEmployee"
              class="mt-4"
              :employee="faceIdentityEmployee"
              :disabled="vein.busy.value"
              :log-context="{ screen: 'kiosk' }"
              @active="faceIdentityActive = $event"
              @verified="onFaceAuthResult"
            />
            <!-- 照合の瞬間の顔を撮れなかった (指静脈・顔認証の両方。Vein Station が無い・顔認証の画面の間も見える所に出す) -->
            <p v-if="identityFaceErrorShown" data-testid="identity-face-error" class="mt-2 text-sm text-red-600">{{ identityFaceErrorShown }}</p>
          </template>
        </div>
      </div>

      <!-- Step 3.5: 車両番号 (車検証の読み取りを優先。業務前 二十 ハ) -->
      <div v-else-if="step === 'vehicle'" class="flex flex-col gap-4">
        <div class="bg-white rounded-2xl p-4 shadow-sm">
          <h2 class="text-lg font-semibold text-gray-700 mb-4">車両番号</h2>
          <TenkoVehicleEntry
            v-model="vehicleInput"
            :manual-required="vehicleManualRequired"
            :session-id="session?.id"
            :preview="isPreview"
            :side-by-side="twoColumn"
            @submit="onVehicleSubmit"
          />
        </div>
      </div>

      <!-- Step 4: アルコール測定 -->
      <div v-else-if="step === 'alcohol'" class="flex flex-col gap-4">
        <div class="bg-white rounded-2xl p-4 shadow-sm">
          <h2 class="text-lg font-semibold text-gray-700 mb-4">アルコール測定</h2>

          <!-- 録画カメラプレビュー (v-show: useCamera.start の時点で video が在る必要がある。v-if だと srcObject が入らず映像が出ない) -->
          <div v-show="isBlowCameraActive" class="relative mb-4 flex justify-center">
            <video
              ref="blowVideoRef"
              autoplay
              playsinline
              muted
              class="w-full aspect-video rounded-lg object-cover border border-gray-200"
            />
            <div
              v-if="isBlowRecording"
              class="absolute top-1 left-1 flex items-center gap-1 bg-red-600 text-white text-xs px-1.5 py-0.5 rounded"
            >
              <span class="w-2 h-2 rounded-full bg-white animate-pulse" />
              録画中
            </div>
          </div>

          <AlcMeasurement
            :employee-id="employeeId"
            :demo-mode="isDemoMode || isPreview"
            :preview-hub-stage="previewAlc ? previewAlc.stage : undefined"
            @result="onMeasurementResult"
            @error="onAlcDeviceError"
            @state-change="onAlcStateChange"
          />
        </div>
      </div>

      <!-- Step 5: 体温・血圧 (業務前のみ) -->
      <div v-else-if="step === 'medical'" class="flex flex-col gap-4">
        <div class="bg-white rounded-2xl p-4 shadow-sm">
          <h2 class="text-lg font-semibold text-gray-700 mb-2">{{ showBpUi ? '体温・血圧' : '体温' }}</h2>

          <!--
            体温は機体 (CoreS3) から受けるだけ。手入力はデモの端末だけ (業務前 七・八・十)。
            血圧はキオスクで測らず、測定台で測った有効時間内の最新の値をサーバーが点呼に結ぶ
          -->
          <p v-if="!isDemoMode" class="mb-3 text-sm text-gray-600">
            血圧は測定台で測った値を使います。測っていないときは遠隔点呼に切り替わります。
          </p>

          <!--
            今日の血圧が無いときの案内 (取れていない = undefined なら何も出さない)。
            ある値は下の「血圧」の枠 (BleStatus) に出す。Refs ippoan/alc-app#987
          -->
          <template v-if="showBpUi && !isPreview">
            <p v-if="standBp === null" data-testid="stand-bp-missing" class="mb-3 text-sm text-amber-800">
              今日の血圧がありません。測定台で測ってから進むと、自動点呼のまま進めます。<template v-if="!scheduleDevDevice">このまま進むと遠隔点呼に切り替わります。</template>
            </p>
          </template>

          <!-- 画面確認: 機器につながず、見本の値を出す -->
          <div v-if="isPreview" data-testid="preview-medical" class="flex flex-col gap-3">
            <div class="grid grid-cols-2 gap-2 text-center">
              <div class="rounded-xl bg-gray-50 p-3">
                <p class="text-xs text-gray-500">体温</p>
                <p class="text-2xl font-bold text-gray-800">{{ PREVIEW_MEDICAL.temperature }} ℃</p>
              </div>
              <div v-if="showBpUi" class="rounded-xl bg-gray-50 p-3">
                <p class="text-xs text-gray-500">血圧 (脈拍)</p>
                <p class="text-2xl font-bold text-gray-800">{{ PREVIEW_MEDICAL.systolic }}/{{ PREVIEW_MEDICAL.diastolic }}</p>
                <p class="text-xs text-gray-500">{{ PREVIEW_MEDICAL.pulse }} 拍/分</p>
              </div>
            </div>
            <button
              data-testid="preview-medical-next"
              class="w-full py-3 rounded-xl bg-blue-600 text-white font-medium"
              @click="onManualMedicalSubmit({ ...PREVIEW_MEDICAL })"
            >
              次へ
            </button>
          </div>
          <BleStatus
            v-else-if="!isDemoMode"
            :allow-skip="false"
            temperature-notice
            :hide-bp-status="!showBpUi"
            :stand-bp="standBp"
            :temperature-baseline="temperatureBaseline"
            :vitals-action="vitalsAction"
            :vitals-countdown="!isRemote && !vitalsCountdownBlocked"
            @next="onMedicalNext()"
            @vitals-next="onVitalsOverNext"
          />
          <ManualMedicalInput
            v-else
            :allow-skip="false"
            @submit="onManualMedicalSubmit"
          />

          <!--
            血圧が測れないときの逃げ道 (Refs ippoan/alc-app-s3#135)。
            血圧は必須なのでスキップも手入力もさせず、運行管理者が遠隔で対応する経路へ移す。
            自動点呼のとき出す (最初から遠隔なら出ない)。
            理由は自由入力にせず選択肢から選ばせる — サーバが `reason` を必須で受ける。
          -->
          <template v-if="showBpUi && !isRemote">
            <button
              v-if="!isChoosingEscalationReason"
              class="w-full mt-4 px-4 py-3 bg-amber-600 text-white rounded-xl font-medium hover:bg-amber-700 transition-colors"
              @click="isChoosingEscalationReason = true"
            >
              遠隔点呼に切り替える
            </button>
            <div v-else class="mt-4 border border-amber-200 bg-amber-50 rounded-xl p-3">
              <p class="text-sm font-medium text-amber-800 mb-2">切り替える理由を選んでください</p>
              <button
                v-for="reason in TENKO_REMOTE_ESCALATION_REASONS"
                :key="reason"
                class="w-full mb-2 px-4 py-3 bg-amber-600 text-white rounded-xl font-medium hover:bg-amber-700 transition-colors"
                @click="chooseEscalationReason(reason)"
              >
                {{ reason }}
              </button>
              <button
                class="w-full text-sm text-gray-500 hover:text-gray-700 underline"
                @click="isChoosingEscalationReason = false"
              >
                やめる
              </button>
            </div>
          </template>
        </div>
      </div>

      <!-- Step 6: 自己申告 (業務前のみ) -->
      <div v-else-if="step === 'self_declaration'" class="flex flex-col gap-4">
        <div class="bg-white rounded-2xl p-4 shadow-sm">
          <h2 class="text-lg font-semibold text-gray-700 mb-4">自己申告</h2>
          <TenkoSelfDeclaration @submit="onSelfDeclarationSubmit" />
        </div>
      </div>

      <!-- Step 7: 日常点検 (業務前のみ) -->
      <div v-else-if="step === 'daily_inspection'" class="flex flex-col gap-4">
        <div class="bg-white rounded-2xl p-4 shadow-sm">
          <h2 class="text-lg font-semibold text-gray-700 mb-4">日常点検</h2>
          <TenkoDailyInspection @submit="onDailyInspectionSubmit" />
        </div>
      </div>

      <!-- Step 7.5: 携行品チェック -->
      <div v-else-if="step === 'carrying_items'" class="flex flex-col gap-4">
        <div class="bg-white rounded-2xl p-4 shadow-sm">
          <TenkoCarryingItemsCheck
            v-if="carryingItems.length > 0"
            :items="carryingItems"
            @submit="onCarryingItemsSubmit"
          />
          <div v-else class="text-center py-4 text-gray-400">携行品マスタ未登録</div>
        </div>
      </div>

      <!-- Step 8: 指示確認 -->
      <div v-else-if="step === 'instruction'" class="flex flex-col gap-4">
        <div class="bg-white rounded-2xl p-4 shadow-sm">
          <h2 class="text-lg font-semibold text-gray-700 mb-4">指示事項</h2>
          <TenkoInstruction
            :instruction="session?.instruction ?? selectedSchedule?.instruction ?? null"
            :manager-name="selectedSchedule?.responsible_manager_name ?? ''"
            @confirm="onInstructionConfirm"
          />
        </div>
      </div>

      <!-- Step 9: 運行報告 (業務後のみ) -->
      <div v-else-if="step === 'report'" class="flex flex-col gap-4">
        <div class="bg-white rounded-2xl p-4 shadow-sm">
          <h2 class="text-lg font-semibold text-gray-700 mb-4">運行報告</h2>
          <TenkoOperationReport @submit="onReportSubmit" />
        </div>
      </div>

      <!-- 完了 -->
      <div v-else-if="step === 'completed' && session" class="flex flex-col gap-4">
        <div class="bg-white rounded-2xl p-4 shadow-sm">
          <TenkoCompleted
            :session="session"
            :employee-name="employeeName"
            :auto-reset-seconds="autoResetLeft"
            :awaiting-manager="isRemote"
            :cancelled-notice="cancelledNotice"
            @reset="handleReset"
          />
          <!-- 運行管理者を呼んでいる間 (遠隔点呼の判定待ち)。出ないときは乗務員がやめられる -->
          <div v-if="canCancelForNoManager" data-testid="calling-manager" class="mt-2 rounded-xl bg-amber-50 text-amber-800 text-xs px-3 py-2">
            <p>運行管理者を呼んでいます。通話がつながると、運行管理者が判定して点呼が終わります</p>
            <button
              data-testid="cancel-no-manager"
              :disabled="cancellingSession"
              class="mt-1.5 w-full px-3 py-1 rounded-lg border border-amber-300 bg-white text-amber-800 text-sm disabled:opacity-50"
              @click="cancelAndReset(NO_MANAGER_CANCEL_REASON)"
            >
              運行管理者が出ないので点呼をやめる
            </button>
          </div>
          <!-- 医療データ入力元バッジ (業務前のみ) -->
          <div
            v-if="medicalInputSource && isPreOperation && (session.temperature || (showBpUi && session.systolic))"
            class="mt-3 text-center text-xs"
          >
            <span
              data-testid="medical-source-badge"
              class="inline-flex items-center gap-1 px-2 py-1 rounded-full"
              :class="medicalInputSource === 'manual' ? 'bg-amber-100 text-amber-700' : 'bg-blue-100 text-blue-700'"
            >
              {{ showBpUi ? '体温・血圧' : '体温' }}: {{ medicalInputSource === 'manual' ? '手動入力' : (medicalSourceLabel ?? '機器から') }}
            </span>
          </div>
          <!-- 吹きかけ録画のアップロード状態 (Refs ippoan/alc-app#349) -->
          <div v-if="blowVideoUploadStatus" class="mt-2 text-center text-xs">
            <span
              class="inline-flex items-center gap-1 px-2 py-1 rounded-full"
              :class="{
                'bg-blue-100 text-blue-700': blowVideoUploadStatus === 'uploading',
                'bg-green-100 text-green-700': blowVideoUploadStatus === 'uploaded',
                'bg-amber-100 text-amber-700': blowVideoUploadStatus === 'pending',
                'bg-red-100 text-red-700': blowVideoUploadStatus === 'failed',
              }"
            >
              <template v-if="blowVideoUploadStatus === 'uploading'">
                <span class="w-2 h-2 rounded-full bg-blue-500 animate-pulse" />
                録画アップロード中...
              </template>
              <template v-else-if="blowVideoUploadStatus === 'uploaded'">
                録画アップロード完了
              </template>
              <template v-else-if="blowVideoUploadStatus === 'pending'">
                録画はローカルに保存済み (後でアップロード)
              </template>
              <template v-else-if="blowVideoUploadStatus === 'failed'">
                録画アップロード失敗 (次回起動時にリトライ)
              </template>
            </span>
          </div>
        </div>
      </div>

      <!-- 中断 (安全判定失敗 etc.) -->
      <div v-else-if="step === 'interrupted'" class="flex flex-col gap-4">
        <div class="bg-white rounded-2xl p-4 shadow-sm">
          <TenkoInterrupted
            :employee-name="employeeName"
            :safety-judgment="safetyJudgment"
            :reason="session?.cancel_reason ?? undefined"
            :awaiting-manager-resume="awaitingVitalsResume && !vitalsCancelled && !vitalsEndedOnScreen"
            :ended="healthInterruptEnded || vitalsCancelled || vitalsEndedOnScreen"
            :no-resume="vitalsCancelled"
            :escalating="isLoading"
            :escalate-error="vitalsEscalateError"
            @reset="handleReset"
            @escalate-remote="escalateVitalsToRemote"
          />
        </div>
      </div>

      <!-- キャンセル (アルコール検知 / 日常点検NG) -->
      <div v-else-if="step === 'cancelled'" class="flex flex-col gap-4">
        <div class="bg-white rounded-2xl p-4 shadow-sm">
          <TenkoInterrupted
            :employee-name="employeeName"
            :reason="session?.cancel_reason ?? '点呼がキャンセルされました'"
            @reset="handleReset"
          />
        </div>
      </div>
    </main>

    <!-- ナビゲーション (縦画面時のみ。横画面時は左列に配置) -->
    <footer v-if="!twoColumn" class="w-full max-w-md py-4">
      <div class="flex justify-center gap-4">
        <button
          v-if="step !== 'nfc'"
          data-testid="restart-tenko"
          :disabled="cancellingSession"
          class="text-gray-500 hover:text-gray-700 text-sm disabled:opacity-50"
          @click="restartFromBeginning"
        >
          最初からやり直す
        </button>
      </div>
    </footer>
  </div>
</template>
