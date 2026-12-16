import type {
  TenkoSchedule, TenkoSession, TenkoSessionStatus, TenkoType,
  FaceAuthResult, SubmitMedicalData,
  SubmitSelfDeclaration, SubmitDailyInspection, SubmitOperationReport,
  StartTenkoSession, SafetyJudgment, CarryingItem, CarryingItemCheckInput,
  TenkoRemoteEscalationReason, TenkoVitalsEscalationReason, UpdateTenkoSessionVehicle,
} from '~/types'
import {
  getPendingSchedules, startTenkoSession,
  updateMeasurement, submitMedical, submitSelfDeclaration,
  submitDailyInspection, confirmInstruction, submitReport,
  cancelTenkoSession, interruptTenkoSession, uploadFacePhoto, escalateTenkoSessionToRemote,
  getCarryingItems, submitCarryingItemChecks, listTenkoSessions,
  selfResumeTenkoSession, updateTenkoSessionVehicle, apiErrorCode, apiErrorMessage,
  getMeasurements, getTenkoSession,
} from '~/utils/api'
import { noPendingSchedule } from '~/utils/employee-lookup-messages'
import { isDevDevice } from '~/utils/token-selection'
import { useStepLog } from '~/utils/page-log'
import { reportApiFailure } from '~/utils/equipment-failure-report'
import type { KioskFailureType } from '~/utils/equipment-failure-report'
import { isInPersonTenkoMethod, isResumableInAutoTab } from '~/utils/tenko-type'
import { tenkoPhase, isTenkoPhaseOpenInterrupt } from '~/utils/tenko-phase'
import { currentLocation } from '~/composables/useGpsFix'
import {
  PREVIEW_EMPLOYEE_ID, PREVIEW_EMPLOYEE_NAME, previewCarryingItems, previewSchedule, previewSession,
} from '~/utils/tenko-preview'

/** 自動点呼 (業務前) に要る血圧の記録の日数 */
const BP_HISTORY_REQUIRED_DAYS = 10
const BP_HISTORY_IN_PERSON_NOTICE = '血圧の記録が 10 日分そろっていないため、対面点呼になります。終わったら運行管理者に会って確認を受けてください。'
/**
 * 測定台の血圧が無い (有効時間を過ぎた) ため、サーバーが体温・血圧の段で遠隔点呼へ切り替えたときの理由
 * (業務前 七・八・十。血圧は測定台で測り、点呼が有効時間内の最新の値を引き当てる)
 */
export const STAND_BP_MISSING_REASON = '測定台の血圧がありません'
/** サーバーが `remote_escalation_reason` に入れる、血圧が平時の値の許容幅を超えたときの語 (Refs ippoan/alc-app#987) */
const SERVER_BP_OVER_TOLERANCE_REASON: TenkoVitalsEscalationReason = '血圧が平時の値の許容幅を超えている'
/** 血圧が平時の値の許容幅を超えたため、サーバーが体温・血圧の段で遠隔点呼へ切り替えたときの理由 (開発用の端末でも切り替わる) */
export const BP_OVER_TOLERANCE_REASON = '血圧が平時の値の許容幅を超えています'
/** サーバーが `remote_escalation_reason` に入れる、体温が平時の値の許容幅を超えたときの語 (Refs ippoan/alc-app#983) */
const SERVER_TEMPERATURE_OVER_TOLERANCE_REASON: TenkoVitalsEscalationReason = '体温が平時の値の許容幅を超えている'
/** 体温が平時の値の許容幅を超えたため、サーバーが体温・血圧の段で遠隔点呼へ切り替えたときの理由 */
export const TEMPERATURE_OVER_TOLERANCE_REASON = '体温が平時の値から外れています'
/** 体温・血圧の中断で「遠隔点呼へ移行」を送れなかったとき (中断のまま。Refs yhonda-ohishi-alc/alc-app#676) */
export const VITALS_ESCALATE_FAILED_MESSAGE
  = '遠隔点呼へ移行できませんでした。もう一度押すか、「中断」を選んで運行管理者の確認を待ってください'
/** 開発用の端末で測定台の血圧が無いとき (サーバーは切り替えない) の警告 */
const DEV_STAND_BP_MISSING_NOTICE = '測定台の血圧がありません (開発用の端末なので、自動点呼のまま進めます)'
/** 指示の確認の前に車両番号が無いとサーバーが断ったとき (業務前 二十 ハ) */
const VEHICLE_REQUIRED_MESSAGE = '車両番号を登録してから点呼を終えてください'
/** 自己再開で、照合した人が点呼の乗務員と違うとサーバーが断ったとき */
const IDENTITY_MISMATCH_MESSAGE = '本人確認の結果が点呼の乗務員と一致しません。本人の指を置いてください'

/** UI ステップ (バックエンド status とは別) */
export type TenkoStep =
  | 'nfc'
  | 'schedule_select'
  | 'face_auth'
  | 'vehicle'
  | 'alcohol'
  | 'medical'
  | 'self_declaration'
  | 'safety_result'
  | 'daily_inspection'
  | 'carrying_items'
  | 'instruction'
  | 'report'
  | 'completed'
  | 'interrupted'
  | 'cancelled'

/**
 * 「続きから再開」をサーバに残すときの `resume_reason` (Refs ippoan/alc-app#351)。
 *
 * **固定文字列を必ず入れる。** キオスクは device token で通る = `AuthUser` が無いので
 * `resumed_by_user_id` は NULL のままになる。あの列は「どの管理者が再開を承認したか」で
 * あって、自己再開に管理者は居ない — 空のままだと後から「なぜ NULL か」が読めないので、
 * 理由の側に「管理者ではなくキオスクが自分で再開した」と書き残す。
 *
 * **本人確認は指静脈** (業務前 十三): 再開は指静脈で本人と分かってからしか self-resume を呼ばない。
 * 書いてあることと実際の確認方法が食い違わないようにする。
 */
export const KIOSK_SELF_RESUME_REASON = 'キオスク自己再開 (指静脈で本人確認済)'

/**
 * 体温・血圧の測定から有効時間を過ぎ、サーバーが `medical_pending` へ戻したときの案内
 * (業務前 八)。測り直しの段へ着いたときに出す。
 */
export const MEDICAL_EXPIRED_MESSAGE
  = '体温・血圧の測定から有効時間を過ぎました。もう一度測定してください'

/**
 * 体温の無い送信をサーバーが 400 `temperature_required` で断ったときの案内。体温は毎回測る (業務前 七。
 * 要件 18 — 体温を測らないまま点呼を進めない。Refs ippoan/alc-app#724)。体温・血圧の段に留まって測らせる
 */
export const TEMPERATURE_REQUIRED_MESSAGE = '体温を測ってから次へ進んでください'

/**
 * 終わっている (completed / cancelled) か管理者が中断した点呼を再開しようとしたときの文言
 * (Refs ippoan/alc-app#351、サーバの 400 `session_not_resumable`)。
 *
 * 一覧を引いた後に別の端末で閉じられた、といった行き違いで起きる。こちらも押し直しでは
 * 通らないので、**理由 (もう終わっている) と次の行動を必ず並べる**。
 */
export const SESSION_NOT_RESUMABLE_MESSAGE
  = 'この点呼は再開できません (すでに終了または中断されています)。新しく点呼をやり直してください'

/**
 * 運行管理者が再開していない点呼を続けようとしたときの文言 (サーバの 400 `manager_resume_required`)。
 * 運転者が自分で止めた点呼は途中から続けられない (業務前 十二・2025/10/6 FAQ)。候補は先に絞ってあるので、
 * 一覧を引いた後に別の端末で続けられた、といった行き違いでだけ起きる
 */
export const MANAGER_RESUME_REQUIRED_MESSAGE
  = 'この点呼は続きから再開できません (運行管理者が再開した点呼だけ続けられます)。新しく点呼をやり直してください'

/**
 * 「続きから再開」の候補にするか: 運行管理者が再開した点呼 (`resumed_by_name` は管理者の再開だけが埋める) で、
 * まだ運転者が本人確認して続けていないもの (`resume_identity_method` が空)。運転者が自分で止めた点呼
 * (「最初からやり直す」や画面の閉じ忘れ) は途中から続けさせず、最初からやり直す (業務前 十二・2025/10/6 FAQ)
 */
export function isManagerResumed(s: TenkoSession): boolean {
  return Boolean(s.resumed_by_name) && !s.resume_identity_method
}

/** 安全判定の項目のうち体温・血圧のもの (サーバーの `VITAL_ITEMS` と同じ) */
const VITAL_ITEMS = ['systolic', 'diastolic', 'temperature']

/**
 * 体温・血圧が平時の値の許容幅を超えたため、サーバーが体温・血圧の段で中断した自動点呼か (Refs ippoan/alc-app#676)。
 * サーバー (alc-measurements-worker の `interrupted_for_vitals`) と同じ見方: 自動点呼・自己申告の前・
 * 安全判定の `failed_items` に体温・血圧の項目。乗務員が「遠隔点呼へ移行」を選ぶと遠隔点呼で、運行管理者が再開すると
 * 自動点呼のまま自己申告の段から続く (古いサーバーは再開で遠隔点呼へ切り替える)
 */
export function isVitalsInterrupted(s: TenkoSession): boolean {
  return s.status === 'interrupted'
    && s.tenko_method === '自動点呼'
    && !s.self_declaration
    && (s.safety_judgment?.failed_items ?? []).some(i => VITAL_ITEMS.includes(i))
}

/**
 * 体温・血圧の許容外で遠隔点呼へ切り替わった点呼の、画面に出す理由 (切り替わっていなければ null)。
 * 企業オプション「自動で遠隔点呼へ」がオンのとき・乗務員が「遠隔点呼へ移行」を選んだとき・古いサーバーの再開で
 * 切り替わる (Refs ippoan/alc-app#676)
 */
function vitalsEscalationReason(s: TenkoSession) {
  if (s.tenko_method !== '遠隔点呼') return null
  if (s.remote_escalation_reason === SERVER_BP_OVER_TOLERANCE_REASON) return BP_OVER_TOLERANCE_REASON
  if (s.remote_escalation_reason === SERVER_TEMPERATURE_OVER_TOLERANCE_REASON) return TEMPERATURE_OVER_TOLERANCE_REASON
  return null
}

/** 体温・血圧の段の数え下げ (`BleStatus`) から送るときの指定 (Refs yhonda-ohishi-alc/alc-app#676) */
export interface VitalsOverSubmitOptions {
  /** 画面が許容外と判断して送る。体温が無くても送る */
  vitalsOver?: boolean
  /** 送って中断になったら、続けて遠隔点呼へ移す (① 中断の設定で「遠隔点呼へ移行」を押した) */
  thenRemote?: boolean
}

export function useTenkoKiosk(options?: {
  remoteMode?: boolean
  allowResume?: boolean
  preview?: boolean
  /**
   * 新しい点呼のセッションが始まった直後に呼ぶ (再開では呼ばない)。画面はここで打刻を書き、
   * セッションの測定 (`measurement_id`) に結ぶ — 打刻履歴に点呼の区分が出る
   */
  onSessionStarted?: (s: TenkoSession) => void
}) {
  /**
   * 最初から遠隔点呼として始めたか。**setup の 1 回だけで決まる定数**で、
   * 途中では変わらない。段の一覧 (`stepLabels` / `stepKeys`) はこの値だけを見るので、
   * 遠隔へ切り替えても**段の数が変わらず現在地がずれない**。
   */
  const remoteMode = options?.remoteMode ?? false
  /** 画面確認 (開発用の端末のハンバーガーから開く)。実際の点呼は作らない (下の「画面確認」の節) */
  const preview = options?.preview ?? false
  /**
   * 本人特定のときに未完了セッションも引くか (Refs ippoan/alc-app#343)。
   * **既定は `false` = 今までどおり** — この composable は通常点呼・遠隔点呼と共有なので、
   * 新しい導線を足す側 (`TenkoKiosk.vue`) が明示的に有効化する
   * (`BleStatus.vue` の `showBpUi` を `TenkoKiosk.vue` だけが切るのと同じ流儀)。
   */
  const allowResume = options?.allowResume ?? false
  /**
   * 自動点呼の途中から遠隔点呼へ昇格したか (Refs ippoan/alc-app-s3#135)。
   * `remoteMode` とは**混ぜない** — 混ぜると段の一覧が途中で変わる。
   */
  const escalatedToRemote = ref(false)
  /** 切り替えた理由 (未切り替えは null)。画面の文言とサーバへの通知の両方が見る */
  const escalationReason = ref<
    | TenkoRemoteEscalationReason
    | typeof STAND_BP_MISSING_REASON
    | typeof BP_OVER_TOLERANCE_REASON
    | typeof TEMPERATURE_OVER_TOLERANCE_REASON
    | null
  >(null)
  /**
   * いま遠隔か。最初から遠隔 / 途中で昇格 のどちらでも true。
   * **画面の「遠隔かどうか」の判定はすべてこれ 1 つを見る。**
   */
  const isRemote = computed(() => remoteMode || escalatedToRemote.value)
  /**
   * 開始のときに利用者へ知らせる、止めない案内 (赤い失敗ではない)。
   * 血圧の記録が 10 日分に満たないとき: 開発用の端末は警告だけ、通常の端末は対面点呼への切り替えの知らせ。
   */
  const startNotice = ref<string | null>(null)
  /**
   * 点呼に結ぶ予定の今日の血圧 (体温・血圧の段に入ったときにサーバーから 1 回引く。Refs ippoan/alc-app#987)。
   * `undefined` = 取れていない (古い backend・失敗)、`null` = 今日の血圧が無い
   */
  const standBp = ref<TenkoSession['stand_bp']>(undefined)
  /**
   * 乗務員の体温の平時の値と許容幅 (`standBp` と同じ時に引く)。画面で体温の枠を赤にするためだけに使い、
   * 判定はサーバーが体温の送信で行う。`undefined` = 取れていない、`null` = 平時の値が無い
   */
  const temperatureBaseline = ref<TenkoSession['temperature_baseline']>(undefined)
  /**
   * サーバが `devices.bp_enabled` を引くための端末識別子 (Refs ippoan/alc-app#322)。
   * CoreS3 端末では `devices` に行が無いので**構造的に常に空**。
   */
  const { deviceId } = useAuth()
  const step = ref<TenkoStep>('nfc')
  // 段が変わるたびに `PC STEP tenko.<段>` を端末ログへ (Refs ippoan/alc-app#813)
  useStepLog('tenko', step)
  const employeeId = ref('')
  const employeeName = ref('')
  const pendingSchedules = ref<TenkoSchedule[]>([])
  /**
   * 途中で止まったまま残っている、アルコール未測定のセッション (Refs ippoan/alc-app#343)。
   * `allowResume` が false のあいだは**常に空**。
   */
  const resumableSessions = ref<TenkoSession[]>([])
  /**
   * 中断したまま運行管理者の再開を待っている自動点呼 (Refs yhonda-ohishi-alc/alc-app#676)。予定の選択に押せない形で
   * 出す (乗務員が「まだ続けられない」と分かるように)。`allowResume` が false のあいだは**常に空**
   */
  const interruptedSessions = ref<TenkoSession[]>([])
  /**
   * 指静脈で本人確認が済むのを待っている「続きから再開」(業務前 十三)。
   * 非 null のあいだ `face_auth` の段に居て、本人確認が通ると `onFaceAuthComplete` が
   * 新しいセッションを起こさずにこのセッションを self-resume する。
   */
  const pendingResume = ref<TenkoSession | null>(null)
  /** 車両番号の段の入力欄の値 (予定・セッションの車両番号が初期値)。読み込み中の表示替えで消えないよう composable が持つ */
  const vehicleInput = ref('')
  /** 車検証で登録できなかった (一致しなかった) ので、車両番号の入力が要る */
  const vehicleManualRequired = ref(false)
  /** 体温・血圧が有効時間切れで戻された点呼。測り直しの段に着いたときに案内を出す */
  const medicalSentBack = ref(false)
  const selectedSchedule = ref<TenkoSchedule | null>(null)
  /** 画面で選んだ点呼種別 (遠隔点呼で使う)。未選択は null で、既定 (業務前) に委ねる */
  const selectedTenkoType = ref<TenkoType | null>(null)
  /**
   * 開発用の端末が予定なしで進んだか。サーバーへ `tenko_method: 自動点呼` を付けて、その場で開発用の予定を
   * 作らせ自動点呼で始める (業務前も進める)。本番の端末では立たない
   */
  const devAutoWithoutSchedule = ref(false)
  const session = ref<TenkoSession | null>(null)
  const carryingItems = ref<CarryingItem[]>([])
  const error = ref<string | null>(null)
  const isLoading = ref(false)

  // 顔認証結果
  const faceSnapshot = ref<Blob | null>(null)
  /**
   * 顔が未登録でスキップした本人確認か (Refs ippoan/alc-app-s3#135)。
   * いまサーバへ送るのは「顔写真なし」= `identity_face_photo_url` が無いことだけ。
   * サーバ側にスキップを表す欄が入る次の PR で、ここを送信本体へ繋ぐ。
   */
  const faceSkipped = ref(false)
  const facePhotoUrl = ref<string | null>(null)

  // 安全判定結果
  const safetyJudgment = ref<SafetyJudgment | null>(null)

  // --- 現在の点呼タイプ ---
  const tenkoType = computed<TenkoType | null>(() =>
    session.value?.tenko_type
      ?? selectedTenkoType.value
      ?? selectedSchedule.value?.tenko_type
      ?? (remoteMode || preview ? 'pre_operation' : null),
  )
  const isPreOperation = computed(() => tenkoType.value === 'pre_operation')

  // --- ステップ定義 (点呼タイプ別) ---
  // stepLabels と stepKeys は同じ並び・同じ長さ (ずれると今の段と違う段が光る。2026-11-02 に「携行品」が抜けていた)
  const stepLabels = computed(() => {
    const scheduleLabel = remoteMode ? [] : ['予定選択']
    // 車両番号の段は自動点呼にも遠隔点呼にも入る (遠隔点呼の記録にも車両を識別できる表示が要る)
    if (isPreOperation.value) {
      return ['NFC', ...scheduleLabel, '本人確認', '車両番号', '体温・血圧', '自己申告', '日常点検', '携行品', 'アルコール', '指示確認', '完了']
    }
    // 業務後はサーバーの順 (アルコール → 運行報告 → 指示確認。report_pending の後に instruction_pending) に合わせる
    return ['NFC', ...scheduleLabel, '本人確認', '車両番号', 'アルコール', '運行報告', '指示確認', '完了']
  })
  const stepKeys = computed<TenkoStep[]>(() => {
    const scheduleKey: TenkoStep[] = remoteMode ? [] : ['schedule_select']
    if (isPreOperation.value) {
      return ['nfc', ...scheduleKey, 'face_auth', 'vehicle', 'medical', 'self_declaration', 'daily_inspection', 'carrying_items', 'alcohol', 'instruction', 'completed']
    }
    return ['nfc', ...scheduleKey, 'face_auth', 'vehicle', 'alcohol', 'report', 'instruction', 'completed']
  })
  const currentStepIndex = computed(() => {
    const idx = stepKeys.value.indexOf(step.value)
    // safety_result / interrupted / cancelled はステップバーに表示しない
    if (idx === -1) {
      if (step.value === 'safety_result') return stepKeys.value.indexOf('self_declaration') + 1
      if (step.value === 'interrupted' || step.value === 'cancelled') return stepKeys.value.length - 1
    }
    return idx
  })

  // --- 乗務員特定 ---
  async function identifyEmployee(empId: string, empName: string) {
    error.value = null
    employeeId.value = empId
    employeeName.value = empName

    // 遠隔点呼: 予定は**選ばない** (selectedSchedule に入れない)。予定と結びつけて送ると、サーバーがそれを
    // 自動点呼として始めてしまう (Refs yhonda-ohishi-alc/alc-app#676)。予定から引き継ぐのは種別 (業務前/業務後) だけで、
    // 画面で種別を選んでいればそちらを優先する (Refs #310)。予定が取れない/無ければ業務前 (tenkoType の既定)
    if (remoteMode) {
      try {
        const schedules = await getPendingSchedules(empId)
        pendingSchedules.value = schedules
        selectedTenkoType.value ??= schedules[0]?.tenko_type ?? null
      } catch {
        // 種別の引き継ぎは付加機能。照会が落ちても止めない
      }
      step.value = 'face_auth'
      return
    }

    isLoading.value = true
    resumableSessions.value = []
    interruptedSessions.value = []
    try {
      // 未完了セッションの照会は予定の取得と**同時に**投げる (待ち時間は 1 往復ぶんのまま)。
      // `_fetchResumableSessions` は決して reject しない — 再開は「あれば出る」付加機能で、
      // 照会が落ちたくらいで本人特定そのものを止めない (Refs ippoan/alc-app#343)
      const resumable = allowResume
        ? _fetchResumableSessions(empId)
        : Promise.resolve({ resumable: [], interrupted: [] })
      const schedules = await getPendingSchedules(empId)
      pendingSchedules.value = schedules
      const found = await resumable
      resumableSessions.value = found.resumable
      interruptedSessions.value = found.interrupted
      // 予定が 0 件でも schedule_select へ進む。画面は「自動点呼の予定がありません。運行管理者に予定を入れて
      // もらってください」を出し、点呼は始めない (業務前・業務後とも。遠隔点呼にもしない。
      // Refs yhonda-ohishi-alc/alc-app#676)。開発用の端末だけ予定なしで始める導線が出る
      step.value = 'schedule_select'
    } catch (e) {
      _fail(e, '予定取得に失敗しました', '予定の取得')
    } finally {
      isLoading.value = false
    }
  }

  /**
   * 中断した点呼を引く (Refs ippoan/alc-app#343・yhonda-ohishi-alc/alc-app#676)。
   *
   * 中断の再開は**中断した点呼 (親) に結ぶ新しい点呼 (子)** で続ける (alc-measurements-worker の self-resume)。
   * 運行管理者の再開は親を `interrupted` のまま残すので、**`interrupted` の 1 本だけ**を引く (サーバーは
   * `interrupted` 以外の self-resume を `session_not_resumable` で断る)。フィルタ無しで引くと 1 ページが過去の
   * 完了セッションで埋まるので status で絞る。
   *
   * **落ちたら空を返す。** 決して reject しない (再開は「あれば出る」付加機能)。
   */
  async function _fetchResumableSessions(empId: string): Promise<{ resumable: TenkoSession[], interrupted: TenkoSession[] }> {
    let found: TenkoSession[]
    try {
      // 段階で絞る (中断中・再開済み。古いサーバーは無視するので下で段階で選る)
      found = (await listTenkoSessions({ employee_id: empId, status: 'interrupted', phase: 'interrupted,resumed_waiting' })).sessions
    } catch {
      return { resumable: [], interrupted: [] }
    }
    const byStartedDesc = (a: TenkoSession, b: TenkoSession) => (b.started_at ?? '').localeCompare(a.started_at ?? '')
    // まだ続き (子) が無い中断だけ。タブと点呼の方法を合わせる (自動点呼のタブで遠隔点呼の中断を拾わない。`isResumableInAutoTab`)。
    // 運行管理者が中断のまま終えたもの・子で続けたものは出さない。段階 (`tenkoPhase`) が中断中か再開済みのものだけ
    // (Refs yhonda-ohishi-alc/alc-app#676)
    const open = found.filter(s => isTenkoPhaseOpenInterrupt(tenkoPhase(s)) && isResumableInAutoTab(s))
    // 運行管理者が再開した中断は「続きから再開」(アルコール測定済みでも子で続けられる)、まだ再開していなければ
    // 「中断中 (再開待ち)」。運転者が続け済み (古い作りで `resume_identity_method` が入った) のものはどちらにも出さない
    return {
      resumable: open.filter(isManagerResumed).sort(byStartedDesc),
      interrupted: open.filter(s => !s.resumed_by_name).sort(byStartedDesc),
    }
  }

  /**
   * 拾った未完了セッションを続きから再開する (Refs ippoan/alc-app#343、業務前 十三)。
   *
   * **新しいセッションは起こさないし、新しいスイッチも書かない。** ここでは再開を
   * 「指静脈の本人確認待ち」に置くだけ (`pendingResume` + `face_auth` の段)。
   * 本人確認が通ると `onFaceAuthComplete` が self-resume を呼び、返ってきた status で
   * 既存の `_advanceByStatus` に渡す。**指静脈で本人と分かる前に、サーバーへは何も言わない。**
   */
  async function resumeSession(s: TenkoSession) {
    error.value = null
    // 指示事項と運行管理者名は予定側にしか無い。まだ未実施予定として残っていれば拾う
    // (消費済みなら取れないので、指示は出ないまま続きへ進む)
    selectedSchedule.value = pendingSchedules.value.find(p => p.id === s.schedule_id) ?? null
    session.value = s
    pendingResume.value = s
    step.value = 'face_auth'
  }

  /**
   * 指静脈で本人確認が通ったあと、再開の事実と時刻をサーバーへ残して続きへ進む
   * (Refs ippoan/alc-app#351)。サーバーは中断した点呼 (親) に結ぶ新しい点呼 (子) を作って返す
   * (Refs yhonda-ohishi-alc/alc-app#676)。
   *
   * 返ってきた子の status で進める (`_enterAfterStart`) — 子は中断した段から始まる (体温・血圧の中断なら
   * 測り直し)。写した体温・血圧が有効時間切れなら `medical_pending` から始まるので、測り直しの段へ入る。
   *
   * **無言では止めない** — 失敗の種類ごとに、理由と次の行動を必ず画面に出す:
   *
   * - `session_not_resumable` / `manager_resume_required` — **押し直しても永久に通らない**ので、
   *   文言を出して `reset()` で最初の画面 (乗務員 ID) へ戻す。新しい点呼としてやり直す
   * - それ以外 (通信断・上流の不調など) — 本人確認の段に留めて**もう一度指を置かせる**
   *   (`pendingResume` は残す)。ここで黙って続きへ通すと、直そうとしている #351 の症状
   *   (実施時刻がどこにも残らない点呼) をそのまま作ってしまう
   */
  async function _finishResume(s: TenkoSession, auth: FaceAuthResult) {
    error.value = null
    isLoading.value = true
    try {
      // 本人確認のとき撮った顔 (自己点検表 ト①)。保存できなければ再開しない (開始と同じ)
      let photoUrl: string | undefined
      if (auth.snapshot) {
        try {
          photoUrl = await uploadFacePhoto(auth.snapshot)
        }
        catch (e) {
          _fail(e, '再開に失敗しました', '顔写真の保存', 'photo_storage_error')
          return
        }
      }
      // 照合で決まった人と方法をサーバーへ渡す (サーバーが点呼の乗務員と突き合わせる。業務前 十三)
      // 応答は中断した点呼 (親) に結んだ新しい点呼 (子)。以後の段はこの子で進める
      const resumed = await selfResumeTenkoSession(s.id, {
        reason: KIOSK_SELF_RESUME_REASON,
        identity: { employee_id: employeeId.value, method: auth.method ?? 'face' },
        ...(photoUrl ? { identity_face_photo_url: photoUrl } : {}),
      })
      pendingResume.value = null
      // 子が体温・血圧の測り直しから始まるのは、中断した段がそこ (体温・血圧で中断・まだ測っていない) のときと、
      // 写した測定が有効時間を過ぎたとき。後者だけ「有効時間切れ」の案内を出す (サーバーの `child_start`)
      medicalSentBack.value = resumed.status === 'medical_pending'
        && !isVitalsInterrupted(s) && Boolean(s.medical_measured_at)
      _adoptVitalsEscalation(resumed)
      _enterAfterStart(resumed, true)
    } catch (e) {
      if (apiErrorCode(e) === 'identity_mismatch') {
        // 照合した人が点呼の乗務員と違う。本人確認の段に留めて置き直させる
        error.value = IDENTITY_MISMATCH_MESSAGE
        step.value = 'face_auth'
        return
      }
      if (apiErrorCode(e) === 'session_not_resumable') {
        // reset() が error も畳むので、文言は**戻した後**に載せる
        reset()
        error.value = SESSION_NOT_RESUMABLE_MESSAGE
        return
      }
      if (apiErrorCode(e) === 'manager_resume_required') {
        reset()
        error.value = MANAGER_RESUME_REQUIRED_MESSAGE
        return
      }
      _fail(e, '点呼の再開に失敗しました', '点呼の再開')
    } finally {
      isLoading.value = false
    }
  }

  /** 前の status が体温・血圧の段より先なのに、サーバーが `medical_pending` へ戻したか (測定の有効時間切れ) */
  function _sentBackToMedical(prev: string, next: TenkoSession): boolean {
    return next.status === 'medical_pending' && prev !== 'medical_pending'
  }

  /** 開発用の端末で、血圧の記録が 10 日分に満たなければ警告の文言を返す。数えられなければ null */
  async function _devBpHistoryWarning(empId: string): Promise<string | null> {
    try {
      const res = await getMeasurements({ employee_id: empId, per_page: 100 })
      const days = new Set<string>()
      for (const m of res.measurements) {
        if (m.systolic == null || m.diastolic == null) continue
        const at = new Date(m.medical_measured_at ?? m.measured_at)
        if (Number.isNaN(at.getTime())) continue
        days.add(at.toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' }))
      }
      return days.size < BP_HISTORY_REQUIRED_DAYS
        ? `血圧の記録が ${BP_HISTORY_REQUIRED_DAYS} 日分そろっていません (いま ${days.size} 日分)。開発用の端末なので、このまま続けます。`
        : null
    } catch {
      return null
    }
  }

  /**
   * 失敗を画面に出し、機器・保存・通信の失敗なら故障として記録する。
   * 4xx (入力の不備など) は記録されない (`reportApiFailure` が除く)。
   * `type` は何が失敗したか分かっている場面 (測定の記録など) だけ渡す。
   */
  function _fail(e: unknown, fallback: string, what: string, type?: KioskFailureType) {
    error.value = e instanceof Error ? e.message : fallback
    reportApiFailure(e, what, { sessionId: session.value?.id, type })
  }

  /**
   * 開始・再開の直後の行き先を決める。**車両番号の段 (業務前 二十 ハ) を先に挟む**:
   * 自動点呼も遠隔点呼も。車検証から取れた車両番号 (`carins`) があれば飛ばす。再開では、車両番号が
   * まだ無い点呼だけ通す (予定や手入力で入っていれば、前に確認済み)。
   * 段を終えたら `onVehicleSubmit` が同じ status で `_advanceByStatus` へ渡す。
   */
  function _enterAfterStart(s: TenkoSession, resumed: boolean) {
    session.value = s
    const needsVehicle = s.vehicle_number_source !== 'carins'
      && (!resumed || !s.vehicle_number)
    if (!needsVehicle) {
      _advanceByStatus(s.status)
      return
    }
    vehicleInput.value = s.vehicle_number ?? _scheduleVehicleNumber()
    vehicleManualRequired.value = false
    step.value = 'vehicle'
  }

  /**
   * 予定に載っている車両番号 (車両番号の段の入力欄に最初から入れておく値)。遠隔点呼は予定を選ばないが、
   * 表示は今までどおり予定の 1 件目から拾う (点呼の開始には結びつけない。Refs yhonda-ohishi-alc/alc-app#676)
   */
  function _scheduleVehicleNumber(): string {
    const schedule = selectedSchedule.value ?? (remoteMode ? pendingSchedules.value[0] : undefined)
    return schedule?.vehicle_number ?? ''
  }

  /**
   * 車両番号を登録して次の段へ進む (業務前 二十 ハ)。車検証の管理番号か、入力した車両番号を渡す。
   * 車検証が見つからない (`vehicle_required`) ときは文言を出して入力欄を開かせる。
   */
  async function onVehicleSubmit(data: UpdateTenkoSessionVehicle) {
    if (!session.value) return
    error.value = null
    isLoading.value = true
    try {
      const s = await updateTenkoSessionVehicle(session.value.id, data)
      session.value = s
      vehicleManualRequired.value = false
      _advanceByStatus(s.status)
    } catch (e) {
      if (apiErrorCode(e) === 'vehicle_required') {
        vehicleManualRequired.value = true
        error.value = apiErrorMessage(e) ?? '車両番号を入力してください'
      } else {
        _fail(e, '車両番号の登録に失敗しました', '車両番号の登録')
      }
    } finally {
      isLoading.value = false
    }
  }

  // --- スケジュール選択 → セッション開始 ---
  async function selectSchedule(schedule: TenkoSchedule) {
    error.value = null
    selectedSchedule.value = schedule
    step.value = 'face_auth'
  }

  /**
   * 予定を選ばずに進む。**開発用の端末だけ** — 予定なしでも自動点呼として始める ({@link devAutoWithoutSchedule}。
   * サーバーがその場で開発用の予定を作る)。本番の端末では何もしない: 予定の無い自動点呼は始めない
   * (以前あった「予定なしで業務後として進む」(ippoan/alc-app#322) は撤去。Refs yhonda-ohishi-alc/alc-app#676)
   */
  function proceedWithoutSchedule(type: TenkoType) {
    if (!isDevDevice('kiosk')) return
    error.value = null
    selectedTenkoType.value = type
    devAutoWithoutSchedule.value = true
    step.value = 'face_auth'
  }

  // --- 顔認証完了 → セッション開始 + アルコール測定 ---
  async function onFaceAuthComplete(result: FaceAuthResult) {
    if (!result.verified) return
    // 再開の本人確認 (業務前 十三): 新しいセッションは起こさず、止まっている点呼を self-resume する
    if (pendingResume.value) {
      await _finishResume(pendingResume.value, result)
      return
    }
    // 自動点呼は予定が要る (業務前・業務後とも)。無ければ始めずに案内する (開発用の端末の予定なしは除く)
    if (!remoteMode && !selectedSchedule.value && !devAutoWithoutSchedule.value) {
      error.value = noPendingSchedule()
      return
    }
    error.value = null
    isLoading.value = true

    faceSnapshot.value = result.snapshot ?? null
    faceSkipped.value = result.skipped === true

    try {
      // 顔写真アップロード
      let photoUrl: string | undefined
      if (result.snapshot) {
        try {
          photoUrl = await uploadFacePhoto(result.snapshot)
        } catch (e) {
          // 写真が保存できなければ開始しない (従来どおり)。保存の失敗として記録する
          _fail(e, 'セッション開始に失敗しました', '顔写真の保存', 'photo_storage_error')
          return
        }
        facePhotoUrl.value = photoUrl
      }

      // セッション開始。
      // 点呼の方法は開始で明示する。予定の有無から推し量らない (遠隔点呼が予定と結びついて自動点呼になるのを防ぐ。
      // ユーザー決定 2026-12-16。Refs yhonda-ohishi-alc/alc-app#676)
      // - 遠隔点呼: 予定を付けない。種別 (業務前/業務後) は画面で選んだもの・予定から引き継いだものを送る
      // - 自動点呼: 選んだ予定を付ける。開発用の端末の予定なしだけは予定を付けず、サーバーがその場で開発用の予定を作る
      const who = { employee_id: employeeId.value, identity_face_photo_url: photoUrl }
      const body: StartTenkoSession = remoteMode
        ? { tenko_method: '遠隔点呼', tenko_type: tenkoType.value!, ...who }
        : selectedSchedule.value
          ? { tenko_method: '自動点呼', schedule_id: selectedSchedule.value.id, ...who }
          : { tenko_method: '自動点呼', tenko_type: tenkoType.value!, ...who }
      // 本人確認の方法 (サーバーが本人確認の記録に残す。自己点検表 ト①)
      if (result.method) body.identity_method = result.method
      // GPS 版の機体をつないでいれば位置を付ける (NOFIX でも止めない。Refs ippoan/alc-app#514)
      const location = currentLocation()
      if (location !== undefined) body.location = location
      // 開発用の端末だけ、血圧の記録が 10 日分そろっているかを先に数えて警告する (止めない)
      startNotice.value = null
      if (!remoteMode && tenkoType.value !== 'post_operation' && isDevDevice('kiosk')) {
        startNotice.value = await _devBpHistoryWarning(employeeId.value)
      }
      const s = await startTenkoSession(body)
      _enterAfterStart(s, false)
      options?.onSessionStarted?.(s)
      // サーバが血圧の記録不足で対面点呼に切り替えて返しても、画面は通常の自動点呼の段のまま進める
      // (通話はしない。最後に運行管理者に会って確認を受ける)。知らせだけ出す
      if (!remoteMode && selectedSchedule.value && isInPersonTenkoMethod(s.tenko_method)) startNotice.value = BP_HISTORY_IN_PERSON_NOTICE
    } catch (e) {
      _fail(e, 'セッション開始に失敗しました', '点呼の開始')
      // 予定が無い (409)・遠隔点呼に予定を付けた (400) は、サーバーの本文でなく画面の文言で出す
      const code = apiErrorCode(e)
      if (code === 'schedule_required' || code === 'schedule_not_allowed_for_remote') error.value = apiErrorMessage(e)
    } finally {
      isLoading.value = false
    }
  }

  // --- アルコールの段 (測定の保存で進める。Refs ippoan/rust-alc-api#680) ---
  /**
   * 測定を完了で保存し、**同じ保存で**アルコールの段を進める (`PUT /api/measurements/{id}` に
   * `tenko_session_id`)。段の結果はサーバが**測定の行の**結果・値・顔写真から決める (本文の結果を信じる
   * 旧い段の口 `PUT /tenko/sessions/{id}/alcohol` は使わない)。
   *
   * 戻り値は「測り直しが要るか」: 結果が点呼にならない (`error` など) とセッションは本人確認済みのまま
   * 返ってくるので、呼び手は新しい測定を起こして測り直させる。保存に失敗したときも `true`
   * (同じ測定は完了済みかもしれないので、測り直しは新しい測定で)。
   */
  async function onAlcoholMeasured(measurementId: string, fields: Record<string, unknown>): Promise<boolean> {
    if (!session.value) return false
    error.value = null
    isLoading.value = true

    try {
      const saved = await updateMeasurement(measurementId, { ...fields, tenko_session_id: session.value.id })
      const s = saved.tenko_session
      if (!s) {
        error.value = 'アルコール測定を点呼に載せられませんでした。もう一度測ってください'
        return true
      }
      session.value = s
      if (s.status === 'identity_verified') {
        error.value = '測定結果を点呼に使えませんでした。もう一度測ってください'
        return true
      }
      // 検知 → cancelled、業務前 → instruction_pending、業務後 → report_pending
      _advanceByStatus(s.status)
      return false
    } catch (e) {
      _fail(e, 'アルコール結果送信に失敗しました', 'アルコール測定の記録', 'measurement_recording_failed')
      return true
    } finally {
      isLoading.value = false
    }
  }

  // --- 医療データ送信 (業務前のみ) ---
  async function onMedicalSubmit(data: SubmitMedicalData, opts?: VitalsOverSubmitOptions) {
    if (!session.value) return
    const hasTemperature = typeof data.temperature === 'number' && !Number.isNaN(data.temperature)
    // 体温は毎回測る (業務前 七。要件 18。Refs ippoan/alc-app#724)。体温が無い (デモ端末の手入力で欄を空にした
    // `''` を含む) ときは送らずに同じ段で測らせる — サーバーも 400 `temperature_required` で断る。
    // ただし画面が許容外と判断して数え下げから送るときは体温なしで送る (サーバーが許容外の血圧だけで中断・遠隔・中止にする。
    // Refs yhonda-ohishi-alc/alc-app#676)
    if (!hasTemperature && !opts?.vitalsOver) {
      error.value = TEMPERATURE_REQUIRED_MESSAGE
      return
    }
    if (opts?.vitalsOver) vitalsDecidedOnScreen.value = true
    error.value = null

    isLoading.value = true

    try {
      // 端末の血圧計有無 (devices.bp_enabled) をサーバが判定するための端末識別子。
      // bp_enabled 自体は送らない (フェイルクローズ設計、Refs ippoan/alc-app#322)
      const body: SubmitMedicalData = deviceId.value ? { ...data, device_id: deviceId.value } : data
      const s = await submitMedical(session.value.id, body)
      session.value = s
      if (s.status === 'interrupted') {
        // 体温・血圧が平時の値の許容幅を超えたので、サーバーが中断した。中断の画面で引っかかった項目を出し、
        // 運行管理者の再開を待つ (Refs ippoan/alc-app#676)
        safetyJudgment.value = s.safety_judgment
      } else if (_adoptVitalsEscalation(s)) {
        // 許容外で遠隔点呼へ切り替わった (古いサーバーは中断せずにここで切り替える)
      } else if (!isRemote.value && s.systolic == null) {
        if (s.tenko_method === '遠隔点呼') {
          // 測定台の血圧が無いので、サーバーが遠隔点呼へ切り替えた。画面も同じセッションのまま遠隔へ移す
          escalatedToRemote.value = true
          escalationReason.value = STAND_BP_MISSING_REASON
        } else if (isDevDevice('kiosk')) {
          startNotice.value = DEV_STAND_BP_MISSING_NOTICE
        }
      }
      _advanceByStatus(s.status)
    } catch (e) {
      const code = apiErrorCode(e)
      if (code === 'measurement_expired') {
        // 測定から有効時間を過ぎている (業務前 八)。体温・血圧の段に留まって測り直させる
        // (読み込み表示が終われば段が作り直され、前の測定値は消えている)
        error.value = apiErrorMessage(e) ?? MEDICAL_EXPIRED_MESSAGE
      } else if (code === 'temperature_required') {
        // 体温が無い (要件 18)。機器の故障ではないので故障に残さず、同じ段で体温を測らせる。
        // 体温なしの送信を受けないサーバーなら、この点呼では数え下げをやめて体温を待つ表示に戻す
        error.value = apiErrorMessage(e) ?? TEMPERATURE_REQUIRED_MESSAGE
        vitalsCountdownBlocked.value = true
      } else {
        _fail(e, '医療データ送信に失敗しました', '体温・血圧の記録', 'measurement_recording_failed')
      }
    } finally {
      isLoading.value = false
    }
    // 数え下げの画面で「遠隔点呼へ移行」を押していた (① 中断の設定)。中断になったらそのまま遠隔点呼へ移す
    if (opts?.thenRemote && awaitingVitalsResume.value) await escalateVitalsToRemote()
  }

  // --- 自己申告送信 ---
  async function onSelfDeclarationSubmit(data: SubmitSelfDeclaration) {
    if (!session.value) return
    error.value = null
    isLoading.value = true

    try {
      const s = await submitSelfDeclaration(session.value.id, data)
      session.value = s

      // 安全判定結果を取得
      if (s.safety_judgment) {
        safetyJudgment.value = s.safety_judgment
      }

      _advanceByStatus(s.status)
    } catch (e) {
      _fail(e, '自己申告送信に失敗しました', '自己申告の送信')
    } finally {
      isLoading.value = false
    }
  }

  // --- 日常点検送信 ---
  async function onDailyInspectionSubmit(data: SubmitDailyInspection) {
    if (!session.value) return
    error.value = null
    isLoading.value = true

    try {
      const s = await submitDailyInspection(session.value.id, data)
      session.value = s

      if (s.status === 'cancelled') {
        step.value = 'cancelled'
        return
      }
      _advanceByStatus(s.status)
    } catch (e) {
      _fail(e, '日常点検送信に失敗しました', '日常点検の送信')
    } finally {
      isLoading.value = false
    }
  }

  // --- 携行品チェック ---
  async function loadCarryingItems() {
    try {
      carryingItems.value = await getCarryingItems()
    } catch {
      carryingItems.value = []
    }
    // マスタが空なら自動スキップ
    if (carryingItems.value.length === 0 && step.value === 'carrying_items') {
      step.value = 'alcohol'
    }
  }

  async function onCarryingItemsSubmit(checks: CarryingItemCheckInput[]) {
    if (!session.value) return
    error.value = null
    isLoading.value = true

    try {
      const prev = session.value.status
      const s = await submitCarryingItemChecks(session.value.id, checks)
      session.value = s
      // 携行品の後にアルコールの段へ進めるとき、体温・血圧の測定が有効時間を過ぎていると
      // サーバーが `medical_pending` へ戻す (業務前 八)。測り直しの段で理由を出す
      medicalSentBack.value = _sentBackToMedical(prev, s)
      _advanceByStatus(s.status)
    } catch (e) {
      _fail(e, '携行品チェック送信に失敗しました', '携行品チェックの送信')
    } finally {
      isLoading.value = false
    }
  }

  // --- 指示確認 ---
  async function onInstructionConfirm() {
    if (!session.value) return
    error.value = null
    isLoading.value = true

    try {
      const s = await confirmInstruction(session.value.id)
      session.value = s
      _advanceByStatus(s.status)
    } catch (e) {
      if (apiErrorCode(e) === 'vehicle_required') {
        // 車両番号が無いまま終えようとした (業務前 二十 ハ)。車両番号の段へ戻して入れさせ、そこから指示の確認へ戻る
        vehicleInput.value = _scheduleVehicleNumber()
        vehicleManualRequired.value = true
        step.value = 'vehicle'
        error.value = VEHICLE_REQUIRED_MESSAGE
        return
      }
      _fail(e, '指示確認に失敗しました', '指示確認の送信')
    } finally {
      isLoading.value = false
    }
  }

  // --- 運行報告送信 (業務後のみ) ---
  async function onReportSubmit(data: SubmitOperationReport) {
    if (!session.value) return
    error.value = null
    isLoading.value = true

    try {
      const s = await submitReport(session.value.id, data)
      session.value = s
      _advanceByStatus(s.status)
    } catch (e) {
      _fail(e, '運行報告送信に失敗しました', '運行報告の送信')
    } finally {
      isLoading.value = false
    }
  }

  // --- キャンセル ---
  async function cancel(reason: string) {
    if (!session.value) return
    error.value = null

    try {
      const s = await cancelTenkoSession(session.value.id, { reason })
      session.value = s
      step.value = 'cancelled'
    } catch (e) {
      _fail(e, 'キャンセルに失敗しました', '点呼の中止の送信')
    }
  }

  // --- 中断 (機器が使えず続けられない。Refs ippoan/alc-app#724) ---
  /**
   * キオスクから点呼を中断する。運行管理者が直して再開するか、中止するかを決める (要件 18: 確認・記録が欠けたまま
   * 完了させない)。**画面を先に中断へ移してから**サーバへ知らせる — 送れなくても測定へは進ませない
   */
  async function interrupt(reason: string) {
    if (!session.value) return
    error.value = null
    step.value = 'interrupted'
    try {
      session.value = await interruptTenkoSession(session.value.id, { reason })
    } catch (e) {
      _fail(e, '点呼の中断を送れませんでした', '点呼の中断の送信')
    }
  }

  /**
   * 体温・血圧の段で、点呼に結ぶ予定の今日の血圧を引く。取れなければ `undefined` のまま (画面は今までどおり)。
   * **失敗を故障に残さない・点呼を止めない** — 見せるための値で、判定はサーバーが体温の送信で行う
   */
  async function _loadStandBp() {
    standBp.value = undefined
    temperatureBaseline.value = undefined
    try {
      // 段は必ずセッションの応答から決まる (呼ぶ側が先に session を入れている)
      const id = session.value!.id
      const s = await getTenkoSession(id)
      // 引いている間に別の点呼へ移っていたら捨てる
      if (session.value?.id === id) {
        standBp.value = s.stand_bp
        temperatureBaseline.value = s.temperature_baseline
      }
    } catch {
      // 取れなくても何もしない
    }
  }

  /**
   * サーバーが体温・血圧の許容外で遠隔点呼へ切り替えた点呼なら、画面も同じセッションのまま遠隔へ移す
   * (運行管理者の再開の後。今までの切り替えと同じ画面の流れ)。移したら true
   */
  function _adoptVitalsEscalation(s: TenkoSession): boolean {
    const reason = vitalsEscalationReason(s)
    if (isRemote.value || reason === null) return false
    escalatedToRemote.value = true
    escalationReason.value = reason
    return true
  }

  /**
   * 体温・血圧の許容外で中断した点呼の中断の画面 (乗務員が「遠隔点呼へ移行」か「中断」を選ぶ)。
   * 「中断」を選んだらキオスクはそこで終わる — 運行管理者の再開は待たない (乗務員は後でもう一度免許証から始める。
   * 予定の選択には「中断中 (運行管理者の再開待ち)」として出る。Refs yhonda-ohishi-alc/alc-app#676)
   */
  /**
   * 体温・血圧の段で画面が許容外と判断し、数え下げ (`BleStatus`) から送った (Refs yhonda-ohishi-alc/alc-app#676)。
   * 乗務員はもう 10 秒の猶予と「遠隔点呼へ移行」を見ているので、中断の画面で 2 択の数え下げを重ねない
   */
  const vitalsDecidedOnScreen = ref(false)
  /**
   * 体温なしの送信がサーバーに 400 `temperature_required` で断られた (体温なしを受けない古いサーバー)。
   * この点呼では数え下げをやめ、体温を測ってから進む今までの表示に戻す
   */
  const vitalsCountdownBlocked = ref(false)
  const awaitingVitalsResume = computed(() => step.value === 'interrupted'
    && session.value !== null && isVitalsInterrupted(session.value))
  /** 「遠隔点呼へ移行」を送れなかったときの文言 (中断の画面に赤字で 1 行) */
  const vitalsEscalateError = ref<string | null>(null)
  watch(awaitingVitalsResume, () => {
    vitalsEscalateError.value = null
  })

  /**
   * 体温・血圧の中断の画面で乗務員が「遠隔点呼へ移行」を選んだ (Refs yhonda-ohishi-alc/alc-app#676)。
   * サーバーが同じセッションのまま遠隔点呼へ切り替え、自己申告の段から遠隔点呼で続ける。
   * 理由の語はサーバーが自分で切り替えるときと同じ規則 (血圧の項目があれば血圧の語) で選ぶ。
   * **送れなければ中断のまま** (赤字 1 行)。サーバーは中断中 (段階 `interrupted`) だけを受け、中断で終了・再開済み・
   * 子で続けた中断は 409 `session_interrupted` で断るので、それらは送らない
   */
  async function escalateVitalsToRemote() {
    if (!awaitingVitalsResume.value || tenkoPhase(session.value!) !== 'interrupted') return
    const id = session.value!.id
    // 体温・血圧の中断 (`isVitalsInterrupted`) なので安全判定の項目は必ずある
    const failed = session.value!.safety_judgment!.failed_items
    const bp = failed.includes('systolic') || failed.includes('diastolic')
    vitalsEscalateError.value = null
    isLoading.value = true
    try {
      const s = await escalateTenkoSessionToRemote(
        id, bp ? SERVER_BP_OVER_TOLERANCE_REASON : SERVER_TEMPERATURE_OVER_TOLERANCE_REASON)
      session.value = s
      escalatedToRemote.value = true
      escalationReason.value = bp ? BP_OVER_TOLERANCE_REASON : TEMPERATURE_OVER_TOLERANCE_REASON
      _advanceByStatus(s.status)
    } catch {
      vitalsEscalateError.value = VITALS_ESCALATE_FAILED_MESSAGE
    } finally {
      isLoading.value = false
    }
  }

  // --- バックエンド status → UI step マッピング ---
  function _advanceByStatus(status: TenkoSessionStatus) {
    switch (status) {
      case 'identity_verified':
        step.value = 'alcohol'
        break
      case 'medical_pending':
        step.value = 'medical'
        void _loadStandBp()
        if (medicalSentBack.value) {
          medicalSentBack.value = false
          error.value = MEDICAL_EXPIRED_MESSAGE
        }
        break
      case 'self_declaration_pending':
        step.value = 'self_declaration'
        break
      case 'safety_judgment_pending':
        // 自動判定は即座にレスポンスに反映されるので
        // session.safety_judgment をチェック
        if (session.value?.safety_judgment?.status === 'fail') {
          step.value = 'interrupted'
        } else {
          step.value = 'daily_inspection'
        }
        break
      case 'daily_inspection_pending':
        step.value = 'daily_inspection'
        break
      case 'carrying_items_pending':
        step.value = 'carrying_items'
        break
      case 'instruction_pending':
        step.value = 'instruction'
        break
      case 'report_pending':
        step.value = 'report'
        break
      case 'completed':
      // 遠隔点呼の乗務員の側の終わり。完了の画面で「判定待ち」を出す (閉じるのは運行管理者の判定)
      case 'judgment_pending':
        step.value = 'completed'
        break
      case 'cancelled':
        step.value = 'cancelled'
        break
      case 'interrupted':
        step.value = 'interrupted'
        break
      default:
        break
    }
  }

  // --- 遠隔点呼への切り替え (血圧が測れないとき。Refs ippoan/alc-app-s3#135) ---
  /**
   * 同じセッションのまま遠隔へ移す。**新しいセッションは起こさない** (点呼が二重になる)。
   *
   * `reason` は `TENKO_REMOTE_ESCALATION_REASONS` から画面で選ばせた語。サーバは必須で受ける。
   *
   * **画面の状態を先に遠隔へ移してから**サーバへ知らせる。握り潰すのは**通信の失敗だけ**で、
   * 「サーバが応えなかったから切り替わらない」は起こさない — 現場でそれが一番困る。
   */
  async function escalateToRemote(reason: TenkoRemoteEscalationReason) {
    if (isRemote.value) return
    escalatedToRemote.value = true
    escalationReason.value = reason
    if (!session.value) return
    try {
      session.value = await escalateTenkoSessionToRemote(session.value.id, reason)
    } catch {
      // サーバ側の口は別 PR。無くても遠隔の画面には入れる (ここで止めない)
    }
  }

  // --- リセット ---
  function reset() {
    step.value = 'nfc'
    devAutoWithoutSchedule.value = false
    employeeId.value = ''
    employeeName.value = ''
    pendingSchedules.value = []
    resumableSessions.value = []
    interruptedSessions.value = []
    selectedSchedule.value = null
    selectedTenkoType.value = null
    session.value = null
    error.value = null
    isLoading.value = false
    faceSnapshot.value = null
    facePhotoUrl.value = null
    faceSkipped.value = false
    safetyJudgment.value = null
    escalatedToRemote.value = false
    escalationReason.value = null
    startNotice.value = null
    standBp.value = undefined
    temperatureBaseline.value = undefined
    pendingResume.value = null
    vehicleInput.value = ''
    vehicleManualRequired.value = false
    medicalSentBack.value = false
    vitalsDecidedOnScreen.value = false
    vitalsCountdownBlocked.value = false
  }

  // --- 画面確認 (開発用の端末のハンバーガーから開く。実際の点呼は作らない) ---
  /**
   * 画面確認のあいだは、段を進める操作をすべて**サーバーに送らずに次の段へ移るだけ**の版に差し替える。
   * 段の画面そのもの (`TenkoKiosk.vue` のテンプレート) は本物と同じものを出す。
   * 段の画面が読む値 (乗務員・予定・セッション) は見本で埋める
   */
  /** 段の画面が読む値 (乗務員・予定・セッション) を見本で埋める */
  function _fillPreview(next: TenkoStep) {
    employeeId.value = PREVIEW_EMPLOYEE_ID
    employeeName.value = PREVIEW_EMPLOYEE_NAME
    // 画面確認では点呼種別が空にならない (既定は業務前。上の `tenkoType`)
    const type = tenkoType.value!
    if (!remoteMode) {
      pendingSchedules.value = [previewSchedule(type)]
      selectedSchedule.value = previewSchedule(type)
    }
    const status = next === 'cancelled' ? 'cancelled'
      : next === 'completed' && isRemote.value ? 'judgment_pending'
        : 'completed'
    session.value = previewSession(type, status, isRemote.value)
    if (next === 'carrying_items') carryingItems.value = previewCarryingItems()
  }
  /** 段を移る (最初の段へ戻すときは何も残さない) */
  function previewGoTo(next: TenkoStep) {
    error.value = null
    startNotice.value = null
    if (next === 'nfc') {
      // 最初の段へ戻っても、操作帯で選んだ点呼種別は残す
      previewSetType(selectedTenkoType.value)
      return
    }
    _fillPreview(next)
    step.value = next
  }
  /** 今の段の次へ (段の一覧に無い段・最後の段からは完了へ) */
  function previewNext() {
    const keys = stepKeys.value
    const i = keys.indexOf(step.value)
    previewGoTo(i >= 0 && i < keys.length - 1 ? keys[i + 1]! : 'completed')
  }
  /** 点呼種別を変える (遠隔点呼の最初の画面のボタンと同じ値)。段の一覧が変わるので最初の段へ戻す */
  function previewSetType(type: TenkoType | null) {
    reset()
    selectedTenkoType.value = type
  }
  const previewActions: {
    identifyEmployee: typeof identifyEmployee
    selectSchedule: typeof selectSchedule
    resumeSession: typeof resumeSession
    proceedWithoutSchedule: typeof proceedWithoutSchedule
    onFaceAuthComplete: typeof onFaceAuthComplete
    onVehicleSubmit: typeof onVehicleSubmit
    onAlcoholMeasured: typeof onAlcoholMeasured
    onMedicalSubmit: typeof onMedicalSubmit
    onSelfDeclarationSubmit: typeof onSelfDeclarationSubmit
    onDailyInspectionSubmit: typeof onDailyInspectionSubmit
    loadCarryingItems: typeof loadCarryingItems
    onCarryingItemsSubmit: typeof onCarryingItemsSubmit
    onInstructionConfirm: typeof onInstructionConfirm
    onReportSubmit: typeof onReportSubmit
    escalateToRemote: typeof escalateToRemote
    escalateVitalsToRemote: typeof escalateVitalsToRemote
    cancel: typeof cancel
    interrupt: typeof interrupt
  } = {
    identifyEmployee: async () => previewNext(),
    selectSchedule: async () => previewNext(),
    resumeSession: async () => previewNext(),
    proceedWithoutSchedule: () => previewNext(),
    onFaceAuthComplete: async () => previewNext(),
    onVehicleSubmit: async () => previewNext(),
    onAlcoholMeasured: async () => {
      previewNext()
      return false
    },
    onMedicalSubmit: async () => previewNext(),
    onSelfDeclarationSubmit: async () => previewNext(),
    onDailyInspectionSubmit: async () => previewNext(),
    loadCarryingItems: async () => {
      carryingItems.value = previewCarryingItems()
    },
    onCarryingItemsSubmit: async () => previewNext(),
    onInstructionConfirm: async () => previewNext(),
    onReportSubmit: async () => previewNext(),
    escalateToRemote: async (reason: TenkoRemoteEscalationReason) => {
      escalatedToRemote.value = true
      escalationReason.value = reason
    },
    escalateVitalsToRemote: async () => previewNext(),
    cancel: async () => previewGoTo('cancelled'),
    interrupt: async () => previewGoTo('interrupted'),
  }

  return {
    // State
    step,
    employeeId,
    employeeName,
    pendingSchedules,
    resumableSessions,
    interruptedSessions,
    selectedSchedule,
    selectedTenkoType,
    session,
    error,
    isLoading,
    faceSnapshot,
    faceSkipped,
    safetyJudgment,
    tenkoType,
    isPreOperation,
    escalatedToRemote,
    escalationReason,
    startNotice,
    standBp,
    temperatureBaseline,
    isRemote,
    awaitingVitalsResume,
    vitalsEscalateError,
    vitalsDecidedOnScreen,
    vitalsCountdownBlocked,
    pendingResume,
    vehicleInput,
    vehicleManualRequired,

    // Step indicator
    stepLabels,
    stepKeys,
    currentStepIndex,

    // Actions
    identifyEmployee,
    selectSchedule,
    resumeSession,
    proceedWithoutSchedule,
    onFaceAuthComplete,
    onVehicleSubmit,
    onAlcoholMeasured,
    onMedicalSubmit,
    onSelfDeclarationSubmit,
    onDailyInspectionSubmit,
    carryingItems,
    loadCarryingItems,
    onCarryingItemsSubmit,
    onInstructionConfirm,
    onReportSubmit,
    escalateToRemote,
    escalateVitalsToRemote,
    cancel,
    interrupt,
    reset,

    // 画面確認
    previewGoTo,
    previewNext,
    previewSetType,
    ...(preview ? previewActions : {}),
  }
}
