import type { CardKind } from '~/utils/card-kind'
import type { IdentityMethod, ManagerJudgmentMethod } from '~/utils/it-tenko'

/** 顔認証結果 */
export interface FaceAuthResult {
  verified: boolean
  similarity: number
  snapshot?: Blob
  /** 端末にこの人の顔のデータが無く、照合していない (`similarity` の 0 は一致度ではない。Refs ippoan/alc-app#1015) */
  noTemplate?: boolean
  /** マスクありの顔にも当てたとき (`includeMasked`) の、マスクなしの顔との一致度 */
  unmasked?: number
  /** 同じく、マスクありの顔との一致度。この端末にマスクありの顔が無ければ null */
  masked?: number | null
  /** 顔が未登録でスキップした本人確認 (顔写真は無い。Refs ippoan/alc-app-s3#135) */
  skipped?: boolean
  /** 本人確認の方法 (指静脈で置き換えたときは `vein`。無ければ顔認証) */
  method?: ResumeIdentityMethod
}

/** 測定結果 */
export interface MeasurementResult {
  employeeId: string
  alcoholValue: number
  resultType: 'normal' | 'over' | 'error'
  deviceUseCount: number
  facePhotoUrl?: string
  videoUrl?: string
  measuredAt: Date
  // Medical data (BLE Medical Gateway)
  temperature?: number
  systolic?: number
  diastolic?: number
  pulse?: number
  medicalMeasuredAt?: Date
  /** 通常点呼の種別 (免許証の次の段で選ぶ。Refs ippoan/alc-app-s3#135) */
  tenkoType?: TenkoType
  /** 電子車検証の管理番号 (vehicle 段でタップして保持。Refs ippoan/alc-app-s3#110) */
  carinsCertNo?: string
  /** 電子車検証の車両 ID */
  carinsVehicleId?: string
}

/** NFC 読み取りイベント */
export interface NfcReadEvent {
  type: 'nfc_read'
  employee_id: string
  /**
   * どの経路が読んだか (Refs ippoan/rust-alc-api#644)。
   *
   * **`'cores3'` はハブ端末 (CoreS3) が読んだ = サーバ側で打刻が既に記録されている。**
   * CoreS3 は読めたタッチを全部 uplink へ積む (alc-app-s3 `timecard::punch_record`) ので、
   * ブラウザが重ねて打刻すると**同じ 1 タップが 2 行**になる。
   *
   * **`'bridge'` は NFC ブリッジ (WebSocket 9876) が読んだ = 誰も打刻していない。**
   * ブリッジの先に CoreS3 は居ないので、**ブラウザが打たないと打刻が消える**。
   * WebSerial の無い環境 (Android WebView) はこちらしか無い。
   *
   * **`'bp-station'` は血圧測定台の Atom S3 が読んだ = 誰も打刻していない。**
   * 測定台のファーム (`atoms3-nfc`) は uplink を持たず打刻を送らない
   * (alc-app-s3 `crates/atoms3-nfc/Cargo.toml`) ので、`'bridge'` と同じく
   * **ブラウザが打たないと打刻が消える**。それでも `'bridge'` と分けてあるのは、
   * 読んだのが測定台の端末か Windows の常駐アプリかで**案内の出しようが違う**ため
   * (測定台に NFC ブリッジは置かない、Refs ippoan/alc-app#353)。
   *
   * **`'vein-station'` は Vein Station の Port A の NFC ユニットが読んだ = 誰も打刻していない。**
   * station 版は LAN を持たず自分では打刻を上げないので、`'bridge'` と同じくブラウザが打つ
   * (Refs ippoan/alc-app#436)。
   *
   * **必須にしてある。** optional にすると新しい発火元が黙って打刻を落とす /
   * 二重にする側へ倒れる。
   */
  source: NfcReadSource
  /**
   * カードの種類 (Refs ippoan/alc-app#387)。**免許証イベント (`nfc_license_read` /
   * `EVT NFC_LICENSE`) から作られた read にだけ載る。素の `nfc_read` には載らない。**
   *
   * IT点呼 の本人確認 (免許証だけ) がこれを見る。**read 自身に載せて運ぶ** — 受け手が
   * 「直前の免許証イベント」を覚えておく作りにすると、続けて来た免許証でないカードが
   * 前の人の `'driver_license'` で通ってしまう。
   */
  card_type?: NfcLicenseReadEvent['card_type']
}

/** [`NfcReadEvent.source`] の値。 */
export type NfcReadSource = 'cores3' | 'bridge' | 'bp-station' | 'vein-station'

/** NFC 免許証読み取りイベント */
export interface NfcLicenseReadEvent {
  type: 'nfc_license_read'
  card_id: string
  card_type: 'driver_license' | 'car_inspection' | 'other'
  atr: string
  expiry_date?: string
  remain_count?: number
  felica_uid?: string
}

/** NFC デバッグイベント (APDU ステップログ) */
export interface NfcDebugEvent {
  type: 'nfc_debug'
  message: string
}

/** NFC エラーイベント */
export interface NfcErrorEvent {
  type: 'nfc_error'
  error: string
}

/** NFC ステータスイベント */
export interface NfcStatusEvent {
  type: 'status'
  readers: string[]
  connected: boolean
  version?: string
}

export type NfcEvent = NfcReadEvent | NfcErrorEvent

/** NFC WebSocket イベント (全種別) */
export type NfcWebSocketEvent = NfcReadEvent | NfcLicenseReadEvent | NfcDebugEvent | NfcErrorEvent | NfcStatusEvent

/** FC-1200 測定状態 */
export type Fc1200State =
  | 'idle'
  | 'waiting_connection'
  | 'connected'
  | 'warming_up'
  | 'blow_waiting'
  | 'measuring'
  | 'result_received'

/** FC-1200 WASM イベント (feed() が返す JSON 配列の要素) */
export interface Fc1200Event {
  type: 'state_changed' | 'measurement_result' | 'usage_time' | 'memory_data' | 'date_update_response' | 'error' | 'connected' | 'status' | 'permission_requested'
  from?: string
  to?: Fc1200State
  alcohol_value?: number
  result_type?: 'normal' | 'over' | 'error'
  use_count?: number
  error_code?: string
  message?: string
  // usage_time (RQUT)
  total_seconds?: number
  elapsed_days?: number
  // memory_data (RQDD)
  id?: string
  datetime?: string
  // date_update_response
  success?: boolean
}

/** FC-1200 センサ寿命情報 */
export interface SensorLifetime {
  totalSeconds: number
  elapsedDays: number
}

/** FC-1200 メモリデータ */
export interface MemoryRecord {
  id: string
  datetime: string
  alcoholValue: number
}

/** 顔 embedding レコード */
export interface FaceRecord {
  employeeId: string
  descriptor: Float32Array
  updatedAt: number
  approvalStatus?: 'pending' | 'approved' | 'rejected'
  modelVersion?: string
}

/** API: 測定結果 (サーバー側) */
export interface ApiMeasurement {
  id: string
  tenant_id: string
  employee_id: string
  alcohol_value: number | null
  result_type: string | null
  device_use_count: number
  face_photo_url?: string
  video_url?: string | null
  measured_at: string
  created_at: string
  updated_at: string
  /** `interrupted` = 結果を持たない段でやめた測定 (Refs ippoan/alc-app#857) */
  status: 'started' | 'completed' | 'interrupted'
  /** やめ方 (`cancel` = キャンセルのボタン / `left` = 画面を離れた)。中断でない・古い backend では null / 欠落 */
  interrupt_reason?: 'cancel' | 'left' | null
  face_verified?: boolean | null
  // Medical data (BLE Medical Gateway)
  temperature?: number | null
  systolic?: number | null
  diastolic?: number | null
  pulse?: number | null
  medical_measured_at?: string | null
  medical_manual_input?: boolean | null
  /**
   * 完了の PUT が作った点呼の記録の id (Refs ippoan/alc-app#387)。IT点呼 はこれを通話の
   * 部屋の id に使う。null = 記録が作られなかった (結果がエラー / 完了でない / 作成に失敗 /
   * 同じ乗務員・同じ時刻の別の測定)。この欄を返さない backend では undefined
   */
  tenko_session_id?: string | null
  /**
   * 測定台の血圧を「本人の測定ではない」(テレコ) として運行管理者が外した時刻・理由・外した人の氏名
   * (Refs ippoan/alc-app#676)。外した血圧は回数にも点呼にも入らない。測定そのものは残る。
   * 外していなければ null、この欄を返さない backend では undefined
   */
  bp_excluded_at?: string | null
  bp_excluded_reason?: string | null
  bp_excluded_by_name?: string | null
  /**
   * 点呼に写した測定台の血圧の時刻 (Refs yhonda-ohishi-alc/alc-app#676)。業務前の自動点呼は測定台で
   * 事前に測った血圧をこの測定に写す。写していなければ null、この欄を返さない backend では undefined
   */
  bp_measured_at?: string | null
}

/** API: 乗務員 */
export interface ApiEmployee {
  id: string
  tenant_id: string
  code?: string | null
  nfc_id?: string | null
  name: string
  face_photo_url?: string | null
  face_embedding_at?: string | null
  face_approval_status?: 'none' | 'pending' | 'approved' | 'rejected'
  face_approved_at?: string | null
  license_issue_date?: string | null
  license_expiry_date?: string | null
  role: Array<'driver' | 'manager' | 'admin'>
  created_at: string
  updated_at: string
  /** 退職日 `YYYY-MM-DD` (在籍は null)。大石は乗務員マスタの同期が一番星から埋める */
  retire_date?: string | null
  /** 所属の部門名 (不明は null)。大石は乗務員マスタの同期が一番星の部門から埋める。点呼の営業所 (`TenkoOffice`) とは別 */
  department?: string | null
}

/** 顔特徴量同期用データ */
export interface FaceDataEntry {
  id: string
  face_embedding: number[]
  face_embedding_at: string
  face_model_version?: string
  face_approval_status: string
}

/** API: 測定結果一覧レスポンス */
export interface MeasurementsResponse {
  measurements: ApiMeasurement[]
  total: number
  page: number
  per_page: number
}

/** API: 測定フィルタ */
export interface MeasurementFilter {
  employee_id?: string
  result_type?: 'normal' | 'over' | 'error'
  date_from?: string
  date_to?: string
  page?: number
  per_page?: number
  status?: string
}

/** 認証ユーザー */
export interface AuthUser {
  id: string
  email: string
  name: string
  tenant_id: string
  role: 'admin' | 'viewer'
  /** ログインの方法 (JWT の idp)。LINE WORKS でログインした人だけ「報告 システム管理者」を出す */
  idp?: 'google' | 'lineworks'
}

/** ログインレスポンス */
export interface AuthResponse {
  access_token: string
  refresh_token: string
  expires_in: number
  user: AuthUser
}

/** リフレッシュレスポンス */
export interface RefreshResponse {
  access_token: string
  expires_in: number
}

/** シグナリングメッセージ (クライアント → サーバー) */
export interface SignalingOutMessage {
  type: 'sdp_offer' | 'sdp_answer' | 'ice_candidate' | 'ping' | 'end_share'
  sdp?: string
  candidate?: RTCIceCandidateInit
}

/** シグナリングメッセージ (サーバー → クライアント) */
export interface SignalingInMessage {
  type: 'sdp_offer' | 'sdp_answer' | 'ice_candidate' | 'peer_joined' | 'peer_left' | 'error' | 'pong' | 'end_share'
  sdp?: string
  candidate?: RTCIceCandidateInit
  role?: 'device' | 'admin'
  /** 遠隔点呼の部屋で、device (kiosk) が入室時に自己申告した端末 ID。admin への peer_joined にだけ載る */
  device_id?: string
  message?: string
}

// --- BLE Medical Gateway ---

/** BLE Medical Gateway デバイス種別 */
export type BleDeviceType = 'thermometer' | 'blood_pressure'

/** 体温測定結果 */
export interface TemperatureReading {
  value: number
  unit: 'celsius'
  measuredAt: Date
}

/** 血圧測定結果 */
export interface BloodPressureReading {
  systolic: number
  diastolic: number
  pulse?: number
  unit: 'mmHg'
  /** 届いた時刻 */
  measuredAt: Date
  /** 血圧計の時刻から求めた、測った時刻 (`bpTakenAt`)。時刻を付けない血圧計では無い */
  takenAt?: Date
}

/** アルコール測定結果 (CoreS3 につないだ FC-1200 から、体温・血圧と同じ経路で受信)。
 * `result:"error"` (吹込不良) のときの value は測定値ではない (Refs ippoan/alc-app-s3#135)。 */
export interface AlcoholReading {
  value: number
  unit: 'mg/L'
  result: 'normal' | 'over' | 'error'
  useCount: number
  measuredAt: Date
}

/**
 * 本人確認の前 (待機画面 / 種別の選択画面) に届いたアルコール測定。
 * 点呼の測定ではない。保存は CoreS3 ハブ側が既に行っている
 * (`hub_measurements` に `session_id: null` で入る) ので、タブレットは
 * 「測りましたよ」と知らせるだけ。紐付けも保存もしない。
 */
export interface StrayAlcoholReading extends AlcoholReading {
  /** 届いた順の通し番号。同じ値が続けて届いても別物として扱うため */
  seq: number
}

/** 通常点呼の段 (NormalMeasurement の状態機械) */
export type NormalMeasurementStep
  = 'nfc' | 'choice' | 'vehicle' | 'medical' | 'measuring' | 'result'

/** BLE Gateway から受信する JSON メッセージ */
export type BleGatewayMessage =
  | { type: 'ready'; device: string; version: string }
  | { type: 'scan'; name: string; address: string; rssi: number }
  | { type: 'found'; device: BleDeviceType }
  | { type: 'connecting'; device: BleDeviceType }
  | { type: 'connected'; device: BleDeviceType }
  | { type: 'disconnected'; device: BleDeviceType }
  | { type: 'temperature'; value: number; unit: 'celsius' }
  | { type: 'blood_pressure'; systolic: number; diastolic: number; pulse?: number; unit: 'mmHg'; measured_at?: number }
  | { type: 'alcohol'; value: number; unit: 'mg/L'; result: 'normal' | 'over' | 'error'; use_count: number }
  | { type: 'error'; message: string }
  | { type: 'heartbeat'; uptime: number; thermo: boolean; bp: boolean }
  | { type: 'reset'; message: string }
  /** BLE 血圧計とのボンド状態 (Refs ippoan/alc-app-s3#249)。変化したときだけ 1 行出る。旧ファームは送らない */
  | { type: 'bp_bond'; bonded: boolean }

// --- 自動点呼 (Tenko) ---

export type TenkoType = 'pre_operation' | 'post_operation' | 'normal'

export type TenkoSessionStatus =
  | 'identity_verified'
  | 'alcohol_testing'
  | 'medical_pending'
  | 'self_declaration_pending'
  | 'safety_judgment_pending'
  | 'daily_inspection_pending'
  | 'carrying_items_pending'
  | 'instruction_pending'
  | 'report_pending'
  /** 遠隔点呼・IT点呼の乗務員の側が終わり、運行管理者の判定を待っている (判定で completed になり記録が書かれる。Refs ippoan/rust-alc-api#680) */
  | 'judgment_pending'
  | 'interrupted'
  | 'completed'
  | 'cancelled'

/**
 * 点呼の段階 (Refs yhonda-ohishi-alc/alc-app#676)。status は変えずに、`interrupted` の 4 つの場合を見分ける。
 * サーバー (alc-measurements-worker) が一覧・1 件取得の `phase` で返す。古いサーバーは返さないので画面で
 * 同じ優先で計算する (`tenkoPhase`)。`interrupted_stage` (中断した段) とは別物
 * - `interrupted`: 中断中 (運行管理者の確認待ち)
 * - `resumed_waiting`: 運行管理者が再開済み・キオスクの続き待ち
 * - `continued`: 子の点呼で続けた親
 * - `interrupt_closed`: 中断で終了
 */
export type TenkoPhase =
  | 'in_progress'
  | 'judgment_pending'
  | 'completed'
  | 'cancelled'
  | 'interrupted'
  | 'resumed_waiting'
  | 'continued'
  | 'interrupt_closed'

/** 点呼スケジュール */
export interface TenkoSchedule {
  id: string
  tenant_id: string
  employee_id: string
  tenko_type: TenkoType
  responsible_manager_name: string
  scheduled_at: string
  instruction: string | null
  /** 予定の車両番号 (点呼の開始でセッションへ写る) */
  vehicle_number?: string | null
  consumed: boolean
  consumed_by_session_id: string | null
  overdue_notified_at: string | null
  /**
   * 予定超過を通知するか (Refs yhonda-ohishi-alc/alc-app#676。既定 true)。false の予定は予定超過の通知にも
   * 期限超過の一覧にも入らない。古いサーバーは返さないので、無ければ true として扱う
   */
  overdue_notify?: boolean
  created_at: string
  updated_at: string
}

export interface CreateTenkoSchedule {
  employee_id: string
  tenko_type: TenkoType
  responsible_manager_name: string
  scheduled_at: string
  instruction?: string
  vehicle_number?: string
  /** 予定超過を通知するか。省略はサーバーの既定 (true) */
  overdue_notify?: boolean
}

export interface UpdateTenkoSchedule {
  responsible_manager_name?: string
  scheduled_at?: string
  instruction?: string
  vehicle_number?: string
  /** 予定超過を通知するか。これだけを送れば消費済みの予定でも印だけを書き換える */
  overdue_notify?: boolean
}

export interface TenkoScheduleFilter {
  employee_id?: string
  tenko_type?: TenkoType
  consumed?: boolean
  date_from?: string
  date_to?: string
  page?: number
  per_page?: number
}

export interface TenkoSchedulesResponse {
  schedules: TenkoSchedule[]
  total: number
  page: number
  per_page: number
}

/** 自己申告 (JSONB) */
export interface SelfDeclaration {
  illness: boolean
  fatigue: boolean
  sleep_deprivation: boolean
  declared_at: string
}

/** 医療差分 */
export interface MedicalDiffs {
  systolic_diff: number | null
  diastolic_diff: number | null
  temperature_diff: number | null
}

/** 安全判定 (JSONB) */
export interface SafetyJudgment {
  status: string
  failed_items: string[]
  judged_at: string
  medical_diffs: MedicalDiffs | null
}

/** 日常点検 (JSONB) */
export interface DailyInspection {
  brakes: string
  tires: string
  lights: string
  steering: string
  wipers: string
  mirrors: string
  horn: string
  seatbelts: string
  inspected_at: string
}

/** 点呼セッション */
/**
 * 自動点呼を遠隔点呼へ切り替える理由の選択肢 (Refs ippoan/alc-app-s3#135)。
 *
 * サーバは `reason` を**必須**で受け、空文字を弾く。自由入力にすると後から集計できず
 * 表記も揺れるので、**画面はこの一覧から選ばせる**。増やすときはここへ足す
 * (サーバ側は文字列として受けるだけなので、追加にサーバの変更は要らない)。
 */
export const TENKO_REMOTE_ESCALATION_REASONS = ['血圧計の故障', '血圧計が繋がっていない', 'その他'] as const

/** 上の選択肢のどれか。`reason` に入れて送る短い語 */
export type TenkoRemoteEscalationReason = typeof TENKO_REMOTE_ESCALATION_REASONS[number]

/**
 * 体温・血圧が平時の範囲外で中断した点呼を、乗務員が「遠隔点呼へ移行」で切り替えるときに送る理由
 * (Refs yhonda-ohishi-alc/alc-app#676)。サーバーが自分で切り替えるときに `remote_escalation_reason` に入れる語と
 * 同じにして、切り替えた後の点呼を体温・血圧の切り替えとして見分けられるようにする
 */
export const TENKO_VITALS_ESCALATION_REASONS = ['血圧が平時の値の許容幅を超えている', '体温が平時の値の許容幅を超えている'] as const

/** 上のどれか */
export type TenkoVitalsEscalationReason = typeof TENKO_VITALS_ESCALATION_REASONS[number]

/** 車両番号の取得元: 電子車検証 / 点呼の予定 / 乗務員の入力 */
export type VehicleNumberSource = 'carins' | 'schedule' | 'manual'

export interface TenkoSession {
  id: string
  tenant_id: string
  employee_id: string
  schedule_id: string | null
  tenko_type: TenkoType
  status: TenkoSessionStatus
  identity_verified_at: string | null
  identity_face_photo_url: string | null
  measurement_id: string | null
  alcohol_result: string | null
  alcohol_value: number | null
  alcohol_tested_at: string | null
  alcohol_face_photo_url: string | null
  temperature: number | null
  systolic: number | null
  diastolic: number | null
  pulse: number | null
  medical_measured_at: string | null
  medical_manual_input: boolean | null
  /** 測定で体温・血圧の段をスキップした (通常点呼の「スキップ」。alc-migrations 229)。古い backend では undefined */
  medical_skipped?: boolean | null
  /**
   * 点呼に結ぶ予定の今日の血圧 (測定台。Refs ippoan/alc-app#987)。業務前で `medical_pending` のときだけ
   * `GET /tenko/sessions/{id}` が返す。`null` = 今日の血圧が無い。古い backend・他の status では undefined。
   * `over` = 平時の値の許容幅を超えている (このまま体温を送ると遠隔点呼へ切り替わる)
   */
  stand_bp?: { systolic: number; diastolic: number; pulse: number | null; measured_at: string; over: boolean } | null
  /**
   * 乗務員の体温の平時の値と許容幅 (Refs ippoan/alc-app#983)。業務前で `medical_pending` のときだけ
   * `GET /tenko/sessions/{id}` が返す。`null` = 平時の値が無い。古い backend・他の status では undefined。
   * 測った体温との差の絶対値が `tolerance` を超えると、サーバーは体温の送信で遠隔点呼へ切り替える
   */
  temperature_baseline?: { baseline: number; tolerance: number } | null
  instruction_confirmed_at: string | null
  /**
   * 遠隔点呼で始めた業務前の点呼の指示事項 (開始のときにサーバーが写した文。Refs ippoan/alc-app#1317)。
   * 予定のある点呼は null (予定の指示事項を使う)。古いサーバーは未定義
   */
  instruction?: string | null
  report_vehicle_road_status: string | null
  report_driver_alternation: string | null
  report_no_report: boolean | null
  /** 業務後の報告の音声の置き場 (運行の状況)。有無だけ見る。中身は report-audio の口で取る */
  report_vehicle_road_audio_url?: string | null
  /** 業務後の報告の音声の置き場 (交替する運転者への通告)。有無だけ見る。中身は report-audio の口で取る */
  report_driver_alternation_audio_url?: string | null
  report_submitted_at: string | null
  location: string | null
  responsible_manager_name: string | null
  cancel_reason: string | null
  interrupted_at: string | null
  /** 中断した段 (続きを始める段の status。表示名は `tenkoStageLabel`)。古いサーバー・記録の無い中断は未定義か null */
  interrupted_stage?: string | null
  resumed_at: string | null
  resume_reason: string | null
  resumed_by_user_id: string | null
  /** 再開の判断を行った運行管理者の氏名 (任意。古い記録は未定義) */
  resumed_by_name?: string | null
  /** 運行管理者が中断のまま終えた日時 (再開せずに終える。古いサーバーは未定義) */
  interrupt_closed_at?: string | null
  /** 中断を終えた運行管理者の user id (席の鍵で終えたときは null。古いサーバーは未定義) */
  interrupt_closed_by_user_id?: string | null
  /** 中断を終えた運行管理者の氏名 (古いサーバーは未定義) */
  interrupt_closed_by_name?: string | null
  /** 中断を終えた理由 (任意。古いサーバーは未定義) */
  interrupt_close_reason?: string | null
  /** 従事できない・中止としたときの代替措置の内容 */
  alternative_measure?: string | null
  /** キオスクで自己再開したときの本人確認の方法 (古い記録・管理者の再開は未定義か null) */
  resume_identity_method?: ResumeIdentityMethod | null
  /** 再開で作った子の点呼の id (中断した親の点呼だけ。古いサーバー・子を作っていない点呼は未定義か null) */
  child_session_id?: string | null
  /** 再開の元になった親の点呼の id (再開で作った子の点呼だけ。古いサーバー・それ以外は未定義か null) */
  parent_session_id?: string | null
  /** 点呼の段階 (サーバーが決める。古いサーバーは未定義。読むときは `tenkoPhase` を通す) */
  phase?: TenkoPhase
  /** 車両番号 (車検証 / 予定 / 入力のどれから得たかは `vehicle_number_source`) */
  vehicle_number?: string | null
  vehicle_number_source?: VehicleNumberSource | null
  self_declaration: SelfDeclaration | null
  safety_judgment: SafetyJudgment | null
  daily_inspection: DailyInspection | null
  carrying_items_checked: CarryingItemsChecked | null
  started_at: string | null
  completed_at: string | null
  created_at: string
  updated_at: string
  /**
   * 運行管理者の判定 ('ok' | 'ng')。null = 未判定 (Refs ippoan/alc-app#315)。
   * `safety_judgment` (サーバが自動計算する安全判定) とは別物 — 混同しないこと。
   * NG でも `status` は変わらない (点呼は完了扱いのまま)。
   */
  manager_judgment: string | null
  /** NG の理由 (任意入力) */
  manager_judgment_reason: string | null
  /** 判定した運行管理者の employee UUID */
  manager_judgment_by: string | null
  /** 電子車検証の管理番号 (Refs ippoan/alc-app-s3#110) */
  carins_cert_no: string | null
  /** 電子車検証の車両 ID */
  carins_vehicle_id: string | null
  /** 車検期限 ("YYYY-MM-DD") */
  carins_expires_on: string | null
  /** `cert_no` / `car_id` / `none` (carins に無い車) / null (番号を受け取っていない) */
  carins_matched_by: string | null
  /**
   * 自動点呼から遠隔点呼へ切り替えた時刻 (Refs ippoan/alc-app-s3#135)。
   * null / 未定義 = 切り替えていない。**サーバ側で埋めるのは別 PR** なので optional。
   */
  escalated_to_remote_at?: string | null
  /** 自動点呼から遠隔点呼へ切り替えた理由 (例: 血圧計の故障、血圧の記録が 10 日分に満たない)。切り替えていなければ null */
  remote_escalation_reason?: string | null
  /** 点呼の方法 (`IT_TENKO_METHOD` なら IT点呼。Refs ippoan/alc-app#387) */
  tenko_method?: string
  /** 測定の端末 (`alarm:<指紋>`)。一覧 (`GET /api/tenko/sessions`) だけが返す。端末の無い記録は null (Refs #793) */
  device_id?: string | null
  /**
   * IT点呼 の判定を、通話で確認して付けたか対面で確認して付けたか。null = まだ確定していない
   * (IT点呼 の記録は、これが付くまで未完了)。IT点呼 でない記録では常に null
   */
  manager_judgment_method?: ManagerJudgmentMethod | null
  /**
   * 運転者の本人確認の方法 (端末が測定の保存で送った値)。null / 未定義 = 記録なし
   * (Refs ippoan/alc-app#387)
   */
  identity_method?: IdentityMethod | null
}

export interface StartTenkoSession {
  schedule_id?: string          // remote mode では省略
  tenko_type?: TenkoType        // schedule なしの場合に使用
  /**
   * 点呼の方法。**始めるときに必ず明示する** (予定の有無から推し量らない。Refs yhonda-ohishi-alc/alc-app#676)。
   * - `自動点呼`: 予定 (`schedule_id`) が要る。無ければサーバーは 409 `schedule_required`。
   *   開発用の端末だけは予定なしでも付けてよく、サーバーがその場で開発用の予定を作る (ippoan/alc-measurements-worker#53)
   * - `遠隔点呼`: 予定を結びつけない (`schedule_id` を付けると 400 `schedule_not_allowed_for_remote`)
   */
  tenko_method?: '自動点呼' | '遠隔点呼'
  employee_id: string
  identity_face_photo_url?: string
  location?: string
  /** 開始の前に行った本人確認の方法 (サーバーが本人確認の記録に残す。自己点検表 ト①) */
  identity_method?: ResumeIdentityMethod
}

export interface SubmitMedicalData {
  temperature?: number
  systolic?: number
  diastolic?: number
  pulse?: number
  medical_measured_at?: string
  medical_manual_input?: boolean
  device_id?: string
}

export interface SubmitSelfDeclaration {
  illness: boolean
  fatigue: boolean
  sleep_deprivation: boolean
}

export interface SubmitDailyInspection {
  brakes: string
  tires: string
  lights: string
  steering: string
  wipers: string
  mirrors: string
  horn: string
  seatbelts: string
}

export interface SubmitOperationReport {
  vehicle_road_status: string
  driver_alternation: string
  vehicle_road_audio_url?: string
  driver_alternation_audio_url?: string
}

export interface CancelTenkoSession {
  reason: string
  /** 代替措置の内容 */
  alternative_measure?: string
}

/** 運行管理者による点呼 OK/NG 判定 (Refs ippoan/alc-app#315)。`judgment` 以外は任意 */
export interface SubmitManagerJudgment {
  judgment: 'ok' | 'ng'
  reason?: string
  /** 従事できないとする判定 (NG) のときの代替措置の内容 */
  alternative_measure?: string
  judged_by_employee_id: string
  /** IT点呼 の記録を確定するときの確認の方法。IT点呼 でない記録には送らない (400 になる) */
  method?: ManagerJudgmentMethod
}

/**
 * 点呼の営業所 (`GET /api/tenko/offices`)。会社は登録した事業者から選ぶ (`company_id`、null なら未設定)。
 * `company_name` は以前の自由入力の会社名で、事業者を選ぶまでの表示に使う (保存では今の値を送り返す)
 */
export interface TenkoOffice {
  id: string
  name: string
  company_id: string | null
  company_name: string | null
  address: string | null
  /** 所属する運行管理者 (兼務あり) */
  manager_ids: string[]
  /** 手で選んだ所属の車両 (車両マスタの id。車両は 1 営業所。車検証の対応より優先する) */
  vehicle_ids: string[]
  /** この営業所に所属する点呼端末 (端末の鍵の登録簿の ID。1 台 1 営業所。キオスクの車両の候補の並びに使う) */
  device_ids: string[]
  /** この営業所に対応づけた車検証の「使用の本拠の位置 + 使用者」の組 (組は 1 営業所) */
  carins_bases: TenkoOfficeCarinsBaseKey[]
}

/** 点呼の事業者 (`GET /api/tenko/companies`)。1 つのテナントに複数。`is_self` は既定の事業者 (1 つまで) */
export interface TenkoCompany {
  id: string
  name: string
  is_self: boolean
  /** この事業者に属する営業所 (営業所の画面で事業者を選ぶ。読むだけ。営業所は 1 つの事業者だけ) */
  office_ids: string[]
}

/**
 * 事業者の作成・置き換えの本文。サーバーは `office_ids` を省くと営業所の振り分けを空で置き換えるので、
 * 置き換えでは今の振り分けをそのまま送る (振り分けは営業所の表で変える)
 */
export type TenkoCompanyInput = Omit<TenkoCompany, 'id' | 'office_ids'> & { office_ids?: string[] }

/** 受委託 (事業者間遠隔点呼)。委託・受託の営業所には、それぞれ事業者が付いている必要がある */
export interface TenkoConsignment {
  id: string
  consignor_office_id: string
  consignee_office_id: string
  /** 許可申請の到達番号 */
  arrive_id: string | null
  /** 空なら申請中 */
  permit_no: string | null
  permit_date: string | null
  valid_from: string | null
  valid_to: string | null
}

export type TenkoConsignmentInput = Omit<TenkoConsignment, 'id'>

/**
 * キオスクの車両番号の候補 (`GET …/vehicle-candidates`)。`linked` は点呼の営業所に紐づいているか、`device_office` は
 * この端末の営業所の車両か。`carins_cert_no` は車検証から出た候補の管理番号 (選んだら `carins_cert_no` で登録する)
 */
export interface VehicleCandidate {
  vehicle_number: string
  carins_cert_no: string | null
  office_name: string | null
  company_name: string | null
  linked: boolean
  device_office: boolean
}

/** 車検証の「使用の本拠の位置 + 使用者の氏名又は名称」の組 */
export interface TenkoOfficeCarinsBaseKey {
  use_base: string
  user_name: string
}

/** 車検証に出てくる組 (対応の選択肢)。`office_id` は今の対応、`vehicle_count` はその組の車両の台数 */
export interface TenkoOfficeCarinsBase extends TenkoOfficeCarinsBaseKey {
  office_id: string | null
  vehicle_count: number
}

/** 車両マスタの車両 (所属の選択肢) */
export interface TenkoOfficeVehicle {
  id: string
  registration_number: string
  display_name: string | null
  office_id: string | null
}

export interface TenkoOfficesResponse {
  offices: TenkoOffice[]
  vehicles: TenkoOfficeVehicle[]
  /** 車検証に出てくる組 (carins の無いテナントは空) */
  carins_bases: TenkoOfficeCarinsBase[]
  /** 事業者の名称 (席の鍵でも同じ名称の営業所を見分けるため。古い worker は返さない) */
  companies?: { id: string, name: string }[]
}

/** 営業所の作成・置き換えの本文 (所属も全部置き換える) */
export type TenkoOfficeInput = Omit<TenkoOffice, 'id'>

/** IT点呼の席で運行管理者を登録したしかた (社員番号 / IC カード・免許証 / 指静脈 / 社員番号 + 顔認証) */
export type SeatManagerMethod = 'code' | 'card' | 'vein' | 'face'

/** 交代の記録に載る社員 */
export interface SeatManagerEmployee {
  id: string
  name: string
  code: string | null
}

/** IT点呼の席の運行管理者の交代 1 件 (`GET /api/tenko/seat-manager-changes`。新しい順) */
export interface SeatManagerChange {
  id: string
  /** 席の端末 id */
  device_id: string
  /** 読む時点で席が所属する営業所 (名称順。未所属は空) */
  offices: { id: string, name: string }[]
  employee: SeatManagerEmployee
  /** 直前の運行管理者 (その席の初めての登録は null) */
  previous_employee: SeatManagerEmployee | null
  method: SeatManagerMethod
  /** dev端末の席の行 */
  dev: boolean
  created_at: string
}

export interface SeatManagerChangesResponse {
  changes: SeatManagerChange[]
}

export interface SeatManagerChangesQuery {
  office_id?: string
  device_id?: string
  /** RFC 3339 (以上) */
  from?: string
  /** RFC 3339 (未満) */
  to?: string
  limit?: number
}

/**
 * 血圧の記録不足で対面点呼に切り替えた点呼の、会った運行管理者の範囲 (`GET …/in-person-scope`)。
 * 車両の所属営業所と運行管理者の所属営業所から判定のときにサーバが決める。
 * `same_office` = 対面点呼 / `other_office` = 別の営業所・グループ企業 (遠隔点呼とみなす。告示 266 第四条2項) /
 * `unknown` = 所属が未設定 (同じ営業所として対面点呼で記録する)
 */
export interface InPersonScope {
  scope: 'same_office' | 'other_office' | 'unknown'
  vehicle_number: string | null
  vehicle_offices: { id: string, name: string, company_name: string | null }[]
  /** 車両の所属の出どころ (`manual` = 手で選んだ所属 / `carins` = 車検証の対応 / null = 未設定) */
  vehicle_source: 'manual' | 'carins' | null
  judge_offices: { id: string, name: string, company_name: string | null }[]
}

export interface InterruptSession {
  reason?: string
}

export interface ResumeSession {
  reason: string
  /** 再開の判断を行った運行管理者の氏名。運行管理者席の鍵からは必須、ログイン中は省略で利用者名 */
  resumed_by_name?: string
  /**
   * 自己再開 (`self-resume`) の前に行った本人確認: 照合で決まった社員と方法 (業務前 十三)。
   * self-resume では必須 (無ければ 400 `identity_required`、点呼の乗務員と違えば 403 `identity_mismatch`)
   */
  identity?: ResumeIdentity
  /** 自己再開の本人確認のとき端末のカメラで撮った顔写真 (サーバーが本人確認の記録に残す。自己点検表 ト①) */
  identity_face_photo_url?: string
}

/** 本人確認の方法: 指静脈 / 顔認証 (デモの端末) */
export type ResumeIdentityMethod = 'vein' | 'face'

export interface ResumeIdentity {
  employee_id: string
  method: ResumeIdentityMethod
}

/** 車両番号の登録 (`PUT /tenko/sessions/{id}/vehicle`)。どちらも無ければ 400 */
export interface UpdateTenkoSessionVehicle {
  /** 電子車検証の管理番号 (一致すれば登録番号が車両番号になる) */
  carins_cert_no?: string
  vehicle_number?: string
  /** 乗務員が入力欄に打った値 (trim)。打ったときだけ。候補・車検証で登録しても点呼の記録に別に残す */
  vehicle_number_typed?: string
}

/** テナントの点呼の設定 (予定超過とみなすまでの分数。1〜1440、既定 60) */
export interface TenkoSettings {
  overdue_minutes: number
  /**
   * 体温・血圧が平時の範囲外のとき、自動で遠隔点呼に切り替えるか (Refs yhonda-ohishi-alc/alc-app#676。既定 false)。
   * false なら点呼は中断し、乗務員が「遠隔点呼へ移行」か「中断」を選ぶ。PUT で省略すると今の値のまま
   */
  vitals_auto_remote?: boolean
  /**
   * 体温・血圧が平時の範囲外のときの動き (Refs yhonda-ohishi-alc/alc-app#676)。応答に無ければ `interrupt` として扱う。
   * - `interrupt`: 中断し、乗務員が「遠隔点呼へ移行」か「中断」を選ぶ (既定。中断ボタンも出す)
   * - `auto_remote`: 自動で遠隔点呼に切り替える (中断ボタンは出さない)
   * - `cancel`: 選ばせずに中断で終える。運行管理者の「再開」も出さない
   */
  vitals_out_of_range_action?: VitalsOutOfRangeAction
  /**
   * ③ 中止 (`cancel`) で自動で中断で終えるときに記録する「従事できないと判断した理由」。
   * 空 (null) ならサーバーの既定文「体温・血圧が平時の値から外れたため自動で中止」(外れた項目名を入れる)。古いサーバーは未定義。
   * PUT では空文字 `""` で既定文へ戻し、null・省略は今の値のまま
   */
  vitals_cancel_reason?: string | null
  /** ③ 中止で自動で中断で終えるときの「代替措置の内容」。空 (null) なら既定文「点呼を中止。必要な場合は新規に点呼を行う」(PUT の扱いは上と同じ) */
  vitals_cancel_alternative_measure?: string | null
  /**
   * 業務後の予定を業務前と一緒に作るときの「予定超過を通知する」の初期値 (Refs yhonda-ohishi-alc/alc-app#676)。
   * null・未定義は true。PUT で省略すると今の値のまま
   */
  post_operation_overdue_notify?: boolean | null
  /**
   * 業務後の予定を業務前と一緒に作るときの時刻の初期値 = 業務前の時刻 + この分数 (1〜1440)。
   * null・未定義は 480 (8 時間)。PUT で省略すると今の値のまま
   */
  post_operation_offset_minutes?: number | null
  /**
   * 遠隔点呼で始める業務前の点呼の指示事項のうち、全員に共通の文 (点呼受付で登録する。Refs ippoan/alc-app#1317)。
   * null は未登録、未定義は古いサーバー。PUT では空文字 `""` で未登録へ戻し、null・省略は今の値のまま
   */
  remote_instruction?: string | null
}

/** 乗務員ごとの指示事項の出し方: 次の 1 回だけ / 開始日から期限の日まで / 削除するまで */
export type EmployeeInstructionMode = 'once' | 'period' | 'until_deleted'

/** 乗務員ごとの指示事項の登録の本文。日付 (日本時間の `YYYY-MM-DD`。両端を含む) は `period` だけ */
export interface EmployeeInstructionInput {
  employee_id: string
  instruction: string
  mode: EmployeeInstructionMode
  starts_on: string | null
  ends_on: string | null
}

/** 遠隔点呼で始める業務前の点呼の、乗務員ごとの指示事項 (Refs ippoan/alc-app#1317)。一覧はこれから出る分だけ */
export interface EmployeeInstruction extends EmployeeInstructionInput {
  id: string
  employee_name: string
  employee_code: string | null
}

/** 登録の今の状態: 有効 / 開始日の前 / 期限切れ / 使用済み (1 回だけ) / 変更した / 削除した */
export type InstructionState = 'active' | 'scheduled' | 'expired' | 'used' | 'changed' | 'deleted'

/** 遠隔点呼の指示事項の登録の履歴 1 行 (登録した文 1 つ。Refs ippoan/alc-app#1317)。全員に共通の文は `employee_name`・`mode` が null */
export interface InstructionHistoryRow {
  id: string
  employee_name: string | null
  employee_code: string | null
  instruction: string
  mode: EmployeeInstructionMode | null
  starts_on: string | null
  ends_on: string | null
  state: InstructionState
  /** 履歴を取り始める前に登録した共通の文は null */
  created_at: string | null
  created_by_name: string | null
  /** 変更・削除・使用した時刻 */
  ended_at: string | null
  ended_by_name: string | null
}

/** 体温・血圧が平時の範囲外のときの動き (`TenkoSettings.vitals_out_of_range_action`) */
export type VitalsOutOfRangeAction = 'interrupt' | 'auto_remote' | 'cancel'

export interface TenkoSessionFilter {
  employee_id?: string
  status?: string
  tenko_type?: TenkoType
  date_from?: string
  date_to?: string
  page?: number
  per_page?: number
  /** 点呼の方法で絞る (`IT_TENKO_METHOD`) */
  tenko_method?: string
  /** true のときだけ意味を持つ: 運行管理者の判定がまだ確定していない記録に絞る */
  judgment_pending?: boolean
  /** 点呼の営業所 (UUID) で絞る (Refs #793) */
  office_id?: string
  /** 測定の端末 (`alarm:<指紋>`) で絞る (Refs #793) */
  device_id?: string
  /** 点呼の段階で絞る (カンマ区切りで複数。古いサーバーは無視するので、画面でも `tenkoPhase` で選り分ける) */
  phase?: string
}

export interface TenkoSessionsResponse {
  sessions: TenkoSession[]
  total: number
  page: number
  per_page: number
}

/** 点呼記録 (不変アーカイブ) */
export interface TenkoRecord {
  id: string
  tenant_id: string
  session_id: string
  employee_id: string
  tenko_type: TenkoType
  status: string
  record_data: unknown
  employee_name: string
  responsible_manager_name: string | null
  tenko_method: string
  location: string | null
  alcohol_result: string | null
  alcohol_value: number | null
  alcohol_has_face_photo: boolean
  temperature: number | null
  systolic: number | null
  diastolic: number | null
  pulse: number | null
  instruction: string | null
  instruction_confirmed_at: string | null
  report_vehicle_road_status: string | null
  report_driver_alternation: string | null
  report_no_report: boolean | null
  started_at: string | null
  completed_at: string | null
  recorded_at: string
  record_hash: string
  self_declaration: SelfDeclaration | null
  safety_judgment: SafetyJudgment | null
  daily_inspection: DailyInspection | null
  interrupted_at: string | null
  resumed_at: string | null
  resume_reason: string | null
}

export interface TenkoRecordFilter {
  employee_id?: string
  tenko_type?: TenkoType
  status?: string
  /** 点呼の方法 (一覧の「区分」) */
  tenko_method?: string
  /** 端末 */
  device_id?: string
  /** 営業所 */
  office_id?: string
  /** true なら指示事項のある記録だけ */
  with_instruction?: boolean
  /** 期間 (点呼の開始日時で比べる) */
  date_from?: string
  date_to?: string
  page?: number
  per_page?: number
  /** CSV だけ: 'ja' で見出し・値を日本語にし BOM を付ける */
  format?: 'ja'
}

/** Webhook 設定 */
export interface WebhookConfig {
  id: string
  tenant_id: string
  event_type: string
  url: string
  enabled: boolean
  created_at: string
  updated_at: string
}

export interface CreateWebhookConfig {
  event_type: string
  url: string
  secret?: string
  enabled?: boolean
}

/** Webhook 配信履歴 */
export interface WebhookDelivery {
  id: string
  tenant_id: string
  config_id: string
  event_type: string
  payload: unknown
  status_code: number | null
  response_body: string | null
  attempt: number
  delivered_at: string | null
  created_at: string
  success: boolean
}

/** 点呼ダッシュボード集計 */
export interface TenkoDashboard {
  pending_schedules: number
  active_sessions: number
  /** 中断したまま終わっていない点呼 */
  interrupted_sessions: number
  /** 今日「中断で終了」した点呼の数 */
  interrupt_closed_today: number
  completed_today: number
  cancelled_today: number
  overdue_schedules: TenkoSchedule[]
}

/** 健康基準値 */
export interface EmployeeHealthBaseline {
  id: string
  tenant_id: string
  employee_id: string
  baseline_systolic: number
  baseline_diastolic: number
  baseline_temperature: number
  systolic_tolerance: number
  diastolic_tolerance: number
  temperature_tolerance: number
  /** 体温の有効時間 (分) */
  measurement_validity_minutes: number
  created_at: string
  updated_at: string
  /** 血圧の有効時間 (分)。null = 当日中 (日本時間。alc-migrations 222)。古い backend では無い */
  bp_validity_minutes?: number | null
}

export interface CreateHealthBaseline {
  employee_id: string
  baseline_systolic?: number
  baseline_diastolic?: number
  baseline_temperature?: number
  systolic_tolerance?: number
  diastolic_tolerance?: number
  temperature_tolerance?: number
  measurement_validity_minutes?: number
  /** 血圧の有効時間 (分)。null・省略 = 当日中 */
  bp_validity_minutes?: number | null
}

export interface UpdateHealthBaseline {
  baseline_systolic?: number
  baseline_diastolic?: number
  baseline_temperature?: number
  systolic_tolerance?: number
  diastolic_tolerance?: number
  temperature_tolerance?: number
  measurement_validity_minutes?: number
  /** 血圧の有効時間 (分)。null = 当日中へ戻す。省略 = 変えない */
  bp_validity_minutes?: number | null
}

/** 機器故障記録 */
export interface EquipmentFailure {
  id: string
  tenant_id: string
  failure_type: string
  description: string
  affected_device: string | null
  detected_at: string
  detected_by: string | null
  resolved_at: string | null
  resolution_notes: string | null
  session_id: string | null
  created_at: string
  updated_at: string
}

/** 故障記録の変更履歴 1 件 (古い順)。`old_row` は変更前の行 */
export interface EquipmentFailureHistory {
  changed_at: string
  old_row: Record<string, unknown>
}

export interface CreateEquipmentFailure {
  failure_type: string
  description: string
  affected_device?: string
  detected_at?: string
  detected_by?: string
  session_id?: string
}

export interface UpdateEquipmentFailure {
  resolution_notes?: string
}

export interface EquipmentFailureFilter {
  failure_type?: string
  resolved?: boolean
  session_id?: string
  date_from?: string
  date_to?: string
  page?: number
  per_page?: number
}

export interface EquipmentFailuresResponse {
  failures: EquipmentFailure[]
  total: number
  page: number
  per_page: number
}

// --- タイムカード ---

export interface TimecardCard {
  id: string
  tenant_id: string
  employee_id: string
  card_id: string
  label?: string
  created_at: string
}

export interface CreateTimecardCard {
  employee_id: string
  card_id: string
  label?: string
}

export interface TimePunch {
  id: string
  tenant_id: string
  employee_id: string
  device_id?: string
  device_name?: string
  employee_name?: string
  punched_at: string
  created_at: string
}

export interface TimePunchWithEmployee {
  punch: TimePunch
  employee_name: string
  today_punches: TimePunch[]
}

export interface TimePunchFilter {
  employee_id?: string
  date_from?: string
  date_to?: string
  page?: number
  per_page?: number
}

/**
 * 打刻一覧の 1 行 (`GET /api/timecard/punches`)。
 *
 * **`TimePunch` (POST /punch の応答) とは別物。** 一覧は
 * `hub_measurements` からの導出で、`time_punches` の行ではない
 * (Refs ippoan/alc-app-s3#134)。同じ interface で兼用すると、
 * 一覧にしか無い `kind` / `card_id` や、一覧では null になる
 * `employee_id` の扱いが混ざる。
 */
export interface TimePunchWithDevice {
  id: string
  tenant_id: string
  /** 未登録カードのタップでは null (行は落とさない) */
  employee_id: string | null
  /** 常に null。端末は device_name を見る */
  device_id: string | null
  /** 打刻端末の device_id (auth-worker 発行の文字列) */
  device_name: string | null
  /** かざしたカードの値。未解決のとき「どのカードか」を出すのに使う */
  card_id: string | null
  /** 'timecard' (打刻) か 'license' (点呼)。**両方が同じ一覧に来る** */
  kind: string
  employee_name: string | null
  /**
   * かざしたカードの種別 (Refs ippoan/rust-alc-api#644)。`'license'` (免許証) /
   * `'felica_idm'` `'nfca_uid'` (その他の IC カード) / `null` (ブラウザ経由の
   * 打刻・種別が記録されていない古い行)。表示の畳み込みは `~/utils/card-kind`
   * に 1 箇所だけ置く。**サーバがこのフィールドをまだ返さない間は `undefined`
   * になりうる** — 型は `string | null` だが、実行時は防御的に扱うこと。
   */
  card_kind: string | null
  /**
   * この打刻と 1 対 1 で結ばれた測定 (点呼) の id (Refs ippoan/alc-app#436)。画面が打刻の時点で
   * 始めていた測定の id を打刻に載せたもの。結ばれていない打刻では null / 欠落。
   * 下の 3 つも同じ — サーバが返さない間・結ばれていない行では null / `undefined`。
   */
  measurement_id?: string | null
  /** 結ばれた測定のアルコール値 (mg/L) */
  alcohol_level?: number | null
  /** 結ばれた測定のアルコール判定 (`'normal'` / `'over'` / `'error'`) */
  result?: string | null
  /** 結ばれた測定が点呼として記録済みか (false なら確定待ち) */
  tenko_recorded?: boolean | null
  /** 結ばれた測定の点呼のセッションの状態 (`completed` / `judgment_pending` / `cancelled` ほか)。セッションが無ければ null */
  tenko_status?: string | null
  /** 点呼の区分 (`通常点呼` / `IT点呼` / `遠隔点呼` / `自動点呼`) */
  tenko_method?: string | null
  /** 点呼の種別 (`pre_operation` / `post_operation`)。返さない backend・結ばれていない行では null / 欠落 */
  tenko_type?: string | null
  /** IT点呼 を運行管理者が通話 (`it`) と対面 (`in_person`) のどちらで確定したか */
  manager_judgment_method?: string | null
  /** 結ばれた測定の状態 (Refs ippoan/alc-app#857)。古い backend・結ばれていない行では null / 欠落 */
  measurement_status?: 'started' | 'completed' | 'interrupted' | null
  /** 結ばれた測定を中断したやめ方 (`cancel` / `left`)。中断でない・古い backend では null / 欠落 */
  measurement_interrupt_reason?: 'cancel' | 'left' | null
  punched_at: string
  /** `punched_at` が端末の時計 (`device`) か受信の時刻 (`received`。画面からの打刻・端末の時計が合う前) か。古い backend は返さない */
  punched_at_source?: 'device' | 'received' | null
  created_at: string
}

export interface TimePunchesResponse {
  punches: TimePunchWithDevice[]
  total: number
  page: number
  per_page: number
}

// --- 車両分類 ---

export interface VehicleCategories {
  car_kinds: string[]
  uses: string[]
  car_shapes: string[]
  private_businesses: string[]
}

// --- 車検証照合 (Refs ippoan/alc-app-s3#110、rust-alc-api の ts-rs 生成物 CarInspectionLookupResponse と同形) ---

/** `POST /api/car-inspections/lookup` の応答。所有者・住所・車台番号は返らない */
export interface CarInspectionLookupResponse {
  /** "YYYY-MM-DD" */
  expires_on: string | null
  /** `cert_no` / `car_id` / `none` */
  matched_by: string
  /** 登録番号 */
  car_no: string | null
}

// --- 日常健康状態 ---

export interface DailyHealthRow {
  employee_id: string
  employee_name: string
  employee_code: string | null
  session_id: string | null
  tenko_type: string | null
  completed_at: string | null
  temperature: number | null
  systolic: number | null
  diastolic: number | null
  pulse: number | null
  medical_measured_at: string | null
  medical_manual_input: boolean | null
  alcohol_result: string | null
  alcohol_value: number | null
  self_declaration: SelfDeclaration | null
  safety_judgment: SafetyJudgment | null
  has_baseline: boolean | null
  baseline_systolic: number | null
  baseline_diastolic: number | null
  baseline_temperature: number | null
  systolic_tolerance: number | null
  diastolic_tolerance: number | null
  temperature_tolerance: number | null
}

export interface DailyHealthSummary {
  total_employees: number
  checked_count: number
  unchecked_count: number
  pass_count: number
  fail_count: number
}

export interface DailyHealthResponse {
  date: string
  employees: DailyHealthRow[]
  summary: DailyHealthSummary
}

// --- Device Registration ---

export type DeviceFlowType = 'qr_temp' | 'qr_permanent' | 'url'
export type DeviceStatus = 'active' | 'disabled'
export type RegistrationStatus = 'pending' | 'approved' | 'rejected' | 'expired'

export interface CallSchedule {
  enabled: boolean
  startHour: number
  startMin: number
  endHour: number
  endMin: number
  days: number[]
}

export interface Device {
  id: string
  tenant_id: string
  device_name: string
  device_type: 'kiosk' | 'android'
  phone_number?: string
  user_id?: string
  status: DeviceStatus
  approved_by?: string
  approved_at?: string
  last_seen_at?: string
  call_enabled: boolean
  call_schedule?: CallSchedule | null
  fcm_token?: string | null
  last_login_employee_id?: string | null
  last_login_employee_name?: string | null
  last_login_employee_role?: string[] | null
  app_version_code?: number | null
  app_version_name?: string | null
  is_device_owner: boolean
  is_dev_device: boolean
  always_on: boolean
  /** 席の警報を受ける携帯か (Refs ippoan/alc-app#1340) */
  seat_alarm_enabled?: boolean
  watchdog_running?: boolean | null
  created_at: string
  updated_at: string
  /** re-pair (再認証) 状態。管理者が開けた時限 window の期限 (Refs rust-alc-api#495) */
  re_pair_authorized_until?: string | null
  last_re_pair_at?: string | null
  re_pair_count: number
  hardware_id?: string | null
}

/** 席の警報・IT点呼の呼び出しを携帯 1 台へ 1 回送った記録 (Refs ippoan/alc-app#1340)。時刻は RFC3339 */
export interface SeatAlarmDelivery {
  id: string
  /** 無ければ警報 (古いサーバー) */
  kind?: 'seat_alarm' | 'call'
  device_id: string
  device_name?: string | null
  seat_id: string
  label?: string | null
  action: 'start' | 'stop'
  sent_at: string
  /** 送れたか。結果が分からなければ null */
  sent_ok?: boolean | null
  /** 携帯に届いた時刻。まだなら null */
  received_at?: string | null
  /** 警報は携帯で「止める」を押した時刻、呼び出しは終わった時刻 */
  stopped_at?: string | null
  /** 呼び出しの結果。まだ分からなければ null (警報はいつも null) */
  result?: 'answered' | 'answered_elsewhere' | 'rejected' | 'missed' | 'gone' | null
}

export interface DeviceSettingsResponse {
  call_enabled: boolean
  call_schedule?: CallSchedule | null
  status: string
  last_login_employee_id?: string | null
  last_login_employee_name?: string | null
  last_login_employee_role?: string[] | null
  always_on: boolean
  /** この端末で Omron 血圧計 (HEM-6231T / HCR-1901T2) を使うか。ニプロの血圧計は対象外。正本はサーバ (Refs ippoan/alc-app-s3#135) */
  bp_enabled: boolean
}

export interface DeviceRegistrationRequest {
  id: string
  registration_code: string
  flow_type: DeviceFlowType
  tenant_id?: string
  phone_number?: string
  device_name: string
  status: RegistrationStatus
  device_id?: string
  expires_at?: string
  is_device_owner?: boolean
  is_dev_device?: boolean
  created_at: string
}

export interface CreateRegistrationResponse {
  registration_code: string
  expires_at: string
}

export interface RegistrationStatusResponse {
  status: RegistrationStatus
  device_id?: string
  tenant_id?: string
  device_name?: string
  /** 承認時に発行される device 保有 token (approved 時のみ、Refs rust-alc-api#388) */
  settings_token?: string
  /** 承認時に発行される kiosk device credential (approved 時のみ、Refs rust-alc-api#480) */
  auth_device_id?: string
  device_secret?: string
}

export interface ClaimRegistrationRequest {
  registration_code: string
  phone_number?: string
  device_name?: string
}

export interface ClaimRegistrationResponse {
  success: boolean
  flow_type: DeviceFlowType
  device_id?: string
  tenant_id?: string
  message?: string
  /** 即時登録フローで発行される device 保有 token (Refs rust-alc-api#388) */
  settings_token?: string
  /** 即時登録フローで発行される kiosk device credential (Refs rust-alc-api#480) */
  auth_device_id?: string
  device_secret?: string
}

export interface CreateTokenResponse {
  registration_code: string
  registration_url: string
}

export interface CreatePermanentQrResponse {
  registration_code: string
}

export interface ApproveDeviceResponse {
  success: boolean
  device_id: string
  tenant_id: string
}

// --- 再認証 (re-pair、Refs rust-alc-api#495) ---

export interface AuthorizeRepairResponse {
  authorized_until: string
}

export interface RePairRequest {
  device_id: string
  hardware_id?: string
  settings_token?: string
}

export interface RePairResponse {
  auth_device_id: string
  device_secret: string
}

// --- 携行品 ---

export interface VehicleCondition {
  id: string
  carrying_item_id: string
  category: string
  value: string
}

export interface VehicleConditionInput {
  category: string
  value: string
}

export interface CarryingItem {
  id: string
  tenant_id: string
  item_name: string
  is_required: boolean
  sort_order: number
  created_at: string
  vehicle_conditions: VehicleCondition[]
}

export interface CreateCarryingItem {
  item_name: string
  is_required?: boolean
  sort_order?: number
  vehicle_conditions?: VehicleConditionInput[]
}

export interface UpdateCarryingItem {
  item_name?: string
  is_required?: boolean
  sort_order?: number
  vehicle_conditions?: VehicleConditionInput[]
}

export interface CarryingItemCheckInput {
  item_id: string
  checked: boolean
}

export interface CarryingItemsChecked {
  items: Array<{
    item_id: string
    item_name: string
    checked: boolean
  }>
  checked_at: string
}

// --- 指導監督の記録 ---

export interface GuidanceRecordAttachment {
  id: string
  record_id: string
  file_name: string
  file_type: string
  file_size: number | null
  storage_url: string
  created_at: string
}

export interface GuidanceRecord {
  id: string
  tenant_id: string
  employee_id: string
  employee_name?: string
  guidance_type: string
  title: string
  content: string
  guided_by: string | null
  guided_at: string
  parent_id: string | null
  depth: number
  children?: GuidanceRecord[]
  attachments?: GuidanceRecordAttachment[]
  created_at: string
  updated_at: string
}

export interface CreateGuidanceRecord {
  employee_id: string
  guidance_type?: string
  title: string
  content?: string
  guided_by?: string
  guided_at?: string
  parent_id?: string | null
}

export interface GuidanceRecordsResponse {
  records: GuidanceRecord[]
  total: number
  page: number
  per_page: number
}

// --- 伝達事項 ---

export interface CommunicationItem {
  id: string
  tenant_id: string
  title: string
  content: string
  priority: string
  target_employee_id: string | null
  target_employee_name?: string | null
  is_active: boolean
  effective_from: string | null
  effective_until: string | null
  created_by: string | null
  created_at: string
  updated_at: string
}

export interface CreateCommunicationItem {
  title: string
  content?: string
  priority?: string
  target_employee_id?: string | null
  effective_from?: string | null
  effective_until?: string | null
  created_by?: string
}

export interface CommunicationItemsResponse {
  items: CommunicationItem[]
  total: number
  page: number
  per_page: number
}

// --- 運転者情報パネル ---

export interface DriverInfo {
  // イ 健康状態
  health_baseline: EmployeeHealthBaseline | null
  recent_measurements: Array<{
    id: string
    temperature: number | null
    systolic: number | null
    diastolic: number | null
    pulse: number | null
    measured_at: string | null
  }>
  // ロ 労働時間
  working_hours: Array<{
    id: string
    driver_id: string
    work_date: string
    start_time: string
    total_work_minutes: number | null
    total_drive_minutes: number | null
    total_rest_minutes: number | null
    late_night_minutes: number
    drive_minutes: number
    cargo_minutes: number
  }>
  // ハ 指導監督の記録
  past_instructions: Array<{
    session_id: string
    instruction: string
    instruction_confirmed_at: string | null
    recorded_at: string
  }>
  // ニ 携行品
  carrying_items: CarryingItem[]
  // ホ 乗務員台帳
  employee: ApiEmployee
  // ヘ 過去の点呼記録
  past_tenko_records: TenkoRecord[]
  // ト 車両整備状況
  recent_daily_inspections: Array<{
    session_id: string
    daily_inspection: DailyInspection
    recorded_at: string
  }>
  equipment_failures: EquipmentFailure[]
}

// --- 労働時間 (dtako) ---

export interface DtakoDriver {
  id: string
  tenant_id: string
  driver_cd: string | null
  driver_name: string
}

export interface DtakoDailyWorkHours {
  id: string
  tenant_id: string
  driver_id: string
  work_date: string
  start_time: string
  total_work_minutes: number | null
  total_drive_minutes: number | null
  total_rest_minutes: number | null
  late_night_minutes: number
  drive_minutes: number
  cargo_minutes: number
  overlap_drive_minutes: number
  overlap_cargo_minutes: number
  overlap_break_minutes: number
  overlap_restraint_minutes: number
  ot_late_night_minutes: number
  total_distance: number | null
  operation_count: number
  unko_nos: string[] | null
  created_at: string
  updated_at: string
}

export interface DtakoDailyHoursResponse {
  items: DtakoDailyWorkHours[]
  total: number
  page: number
  per_page: number
}

// --- Hub measurements (CoreS3 統合ハブ、Refs ippoan/rust-alc-api#592) ---

/** `GET /api/hub/measurements` の 1 行。`payload` は JSONB 素通し (kind 別の型付けは別 issue)。 */
export interface HubMeasurement {
  id: string
  tenant_id: string
  device_id: string
  /** この行を送った hub の接続の ID (`device_id` と同じ値。API が返す間だけ) */
  via_device_id?: string | null
  /**
   * `device_id` (hub の ID) を結び付いた機体の鍵の ID (`alarm:<fp>`) に畳んだ値。
   * 結び付きの無い hub は `device_id` と同じ。API が古い間は無い (= `device_id` を使う)
   */
  machine_id?: string | null
  /** temperature / blood_pressure / alcohol / fc1200_raw */
  kind: string
  payload: unknown
  seq: number
  /** 1 回の点呼を束ねる端末発番の識別子。点呼外の単発計測と旧データでは null */
  session_id?: string | null
  /** 端末計時。時計未同期端末では null */
  recorded_at: string | null
  /** サーバ受信時刻。一覧の並び順・期間絞り込みはこの列が基準 */
  created_at: string
  /** 列 `measurement_id` で結ばれた点呼の区分 (通常点呼 / IT点呼 / 遠隔点呼 / 自動点呼)。結ばれていない・API が古い間は無い */
  tenko_method?: string | null
  /** IT点呼 を運行管理者が通話 (`it`) と対面 (`in_person`) のどちらで確定したか */
  manager_judgment_method?: string | null
  /** 結ばれた点呼の実施場所 (端末の営業所) */
  tenko_location?: string | null
  /** 結ばれた測定の状態 (`started` / `completed` …)。測定に結ばれていない・API が古い間は無い */
  measurement_status?: string | null
  /** 結ばれた点呼の id (運行管理者の画面が行から中断・再開・取消する)。結ばれていない・API が古い間は無い */
  tenko_session_id?: string | null
  /** 結ばれた点呼の状態 (`in_progress` / `interrupted` / `completed` …) */
  tenko_session_status?: string | null
}

/**
 * `GET /api/hub/measurements` のレスポンス。
 * 総件数は返らない (ingest テーブルが伸び続けるため) ので、次ページの有無は
 * `has_more` で判断する。
 */
export interface HubMeasurementsResponse {
  items: HubMeasurement[]
  /** 実際に適用された limit (backend で clamp 済み) */
  limit: number
  offset: number
  has_more: boolean
  /** 同じ絞り込みの全体の件数 (ページを問わない)。API が古い間は無い */
  total?: number
  /** 同じ絞り込みを 1 回の点呼 (session_id) に畳んだ数 */
  total_sessions?: number
}

/**
 * 受理される測定種別 (backend の HUB_MEASUREMENT_KINDS と一致。allowlist 外は 400)。
 * timecard は NFC タイムカード端末の打刻イベント (Refs ippoan/alc-app-s3#134)。
 */
export const HUB_MEASUREMENT_KINDS = ['temperature', 'blood_pressure', 'alcohol', 'license', 'fc1200_raw', 'timecard'] as const

// ============================================================
// Driver master sync (theearth 乗務員マスタ → alc employees、Refs ippoan/alc-app-s3#125)
// ============================================================

/** 1 comp (theearth の会社) 分の同期結果。`status` は relay が DO から受けた HTTP status。 */
export interface DriverMasterSyncCompResult {
  comp_id: string
  status: number
  created?: number | null
  updated?: number | null
  skipped?: Array<{ code: string; reason: string }>
  error?: string
}

/** `POST /api/driver-master/run` (same-origin server route) の応答。 */
export interface DriverMasterSyncResult {
  results: DriverMasterSyncCompResult[]
}

/** `GET /api/dtako/operations-import-status` の会社 1 つ分 (最後の取り込み)。一度も取り込んでいない会社は comp_id 以外が null */
export interface OperationsImportCompStatus {
  comp_id: string
  /** 取り込んだ読取日 (JST の `YYYY-MM-DD`) */
  read_date: string | null
  requested_at: string | null
  started_at: string | null
  finished_at: string | null
  listed: number | null
  skipped: number | null
  uploaded: number | null
  failed: number | null
  error?: string | null
}

/** 点呼簿の「動態を取り直す」(Refs ippoan/alc-app#1214) の、会社ごとの最後の取り直し。まだ一度も無ければ comp_id 以外 null */
export interface VehicleLogBackfillCompStatus {
  comp_id: string
  /** 取り直した日 (JST の `YYYY-MM-DD`) */
  read_date: string | null
  /** 頼んだ車番 (送ったままの数字) */
  vehicle_no: string | null
  requested_at: string | null
  started_at: string | null
  finished_at: string | null
  /** 当たった車 */
  vehicle_cd: string | null
  vehicle_name: string | null
  /** 取り直した点の数 */
  points: number | null
  /** そのうち足した点の数 (無い時刻だけ足す) */
  sent: number | null
  /** `vehicle_not_found` / `vehicle_ambiguous: 候補 …` / その他 */
  error?: string | null
}

// --- ts-rs 自動生成型 (Rust backend → TypeScript) ---
// `cargo test -p alc-core --features ts-export --test export_ts` で再生成
// 段階的に手動型からの移行を進める。まずは Backend prefix 付きで参照可能にする。
export * as Backend from './generated'

/** 携帯への電話の着信 1 件 (`/api/tenko/phone-calls`) */
export interface PhoneCall {
  id: string
  /** auto = 携帯の橋渡し (ESP32) から自動で残った / manual = 手入力 */
  source: 'auto' | 'manual'
  /** 着信した携帯の Bluetooth の MAC */
  phone_mac: string | null
  /** null = 非通知・不明 */
  caller_number: string | null
  caller_name: string | null
  /** 携帯が連絡先から付けてきた名前 (「電話帳に登録」の名前の初期値にだけ使う。行には出さない)。古いサーバーでは欄ごと無い */
  phone_contact_name?: string | null
  memo: string | null
  started_at: string
  answered_at: string | null
  ended_at: string | null
  dev: boolean
  /** 番号から分かった社員 (LINE WORKS のメンバーの番号と、血圧の通知の設定の結び付き)。分からなければ null */
  employee_id: string | null
  employee_name: string | null
  employee_code: string | null
  /** 社員の営業所。古いサーバーの応答には無い */
  employee_department?: string | null
  /** 営業所の略称。付けていなければ null。古いサーバーの応答には無い */
  employee_office?: string | null
  /** 番号が電話帳に在るときの名前。古いサーバーの応答には無い */
  book_name?: string | null
  /** 始業・中間・終業の印。古いサーバーの応答には無い */
  tenko_kinds?: PhoneCallTenkoKind[]
  /** 印は点呼簿が動態から自動で付けた物か (false = 人が付けた)。古いサーバーの応答には無い */
  tenko_auto?: boolean
  /** 点呼簿に載せる日付 `YYYY-MM-DD` (前の日・次の日へ移したとき)。null = 着信の日のまま。古いサーバーの応答には無い */
  sheet_date?: string | null
  /** 点呼簿で手で選んだ車番 (数字)。null = 運行・位置から決まる車のまま。古いサーバーの応答には無い */
  sheet_vehicle?: string | null
  /**
   * 番号が LINE WORKS のメンバーに在ったか (最後に引いた結果): none = 居ない / one = 1 人 / many = 2 人以上が同じ番号。
   * まだ引いていなければ null。古いサーバーの応答には無い
   */
  lineworks_match?: 'none' | 'one' | 'many' | null
  /** 電話の時刻に一番近いデジタコの 1 行 (前後 15 分・7 日以内)。無ければ null。古いサーバーの応答には無い */
  position?: PhoneCallPosition | null
}

/** 着信の時の車両の位置。GPS の無い行では住所・速度が null になる */
export interface PhoneCallPosition {
  at: string
  address: string | null
  /** km/h */
  speed: number | null
  vehicle_name: string | null
}

/** 着信に付ける印 (始業・中間・終業) */
export type PhoneCallTenkoKind = 'pre' | 'mid' | 'post' | 'skip'

/** 電話の前後 1 時間のデジタコの 1 行。GPS の無い行は緯度経度が null */
export interface PhoneCallPoint extends PhoneCallPosition {
  latitude: number | null
  longitude: number | null
  state: string | null
}

/** 電話帳の 1 件 (番号はハイフンなしに揃えてある) */
export interface PhoneBookEntry {
  id: string
  number: string
  name: string
  updated_at: string
}

/** 営業所 (一番星の部門) と、着信履歴に出す略称 */
export interface OfficeShortName {
  source: string
  code: string
  /** 部門の名前が分からなければ null */
  name: string | null
  short_name: string | null
}

/** 在籍の運行管理者と、点呼簿 (Excel) の点呼者の欄に入れる略称 */
export interface ManagerShortName {
  employee_id: string
  name: string
  /** 略称が無ければ null (点呼簿には苗字が入る) */
  short_name: string | null
}

/** 点呼の営業所 (勤務割の営業所の選択肢) */
export interface ManagerRosterOffice {
  id: string
  name: string
  company_name: string | null
}

/** 勤務割のシフトのグループ (営業所ごと。例: 平日 = A〜D、土日 = E・F)。1 日の勤務割は 1 グループのシフトだけ */
export interface ManagerShiftGroup {
  id: string
  office_id: string
  name: string
  sort_order: number
  /** 勤務割の読み出しだけに付く。削除したグループ (勤務割が残っている日だけ返る) */
  deleted?: boolean
}

/** グループの登録・編集の中身 (編集では `office_id` は送らない) */
export interface ManagerShiftGroupInput {
  office_id: string
  name: string
  sort_order?: number
}

/** 運行管理者の勤務割のシフト。`end <= start` なら翌日の `end` まで (夜勤の日またぎ)。時刻は日本時間 `HH:MM` */
export interface ManagerShift {
  id: string
  office_id: string
  /** null = グループなし */
  group_id: string | null
  name: string
  start: string
  end: string
  sort_order: number
  /** 勤務割の読み出しだけに付く。削除したシフト (勤務割が残っている日だけ返る) */
  deleted?: boolean
}

/** シフトの登録・編集の中身 */
export interface ManagerShiftInput {
  office_id: string
  /** null = グループなし */
  group_id: string | null
  name: string
  start: string
  end: string
  sort_order?: number
}

/** 1 日・1 シフトの運行管理者 */
export interface ManagerRosterEntry {
  /** 日本時間 `YYYY-MM-DD` */
  date: string
  shift_id: string
  employee_id: string
  name: string
  short_name: string | null
}

/** 日のグループ (1 営業所 1 日 1 グループ。行が無い日 = グループ未定) */
export interface ManagerRosterDay {
  /** 日本時間 `YYYY-MM-DD` */
  date: string
  group_id: string
}

/** 営業所の、期間の勤務割 (シフトは削除済みも含む) */
export interface ManagerRoster {
  /** 削除済みも含む (日が指す削除済みのグループも返る) */
  groups: ManagerShiftGroup[]
  shifts: ManagerShift[]
  /** 日のグループ。行が無い日はグループ未定 */
  days: ManagerRosterDay[]
  entries: ManagerRosterEntry[]
}

/** 検知器の測定の出どころ: legacy = 旧検知機 / session = 新しい検知器 (点呼の記録) */
export type MeasurementSource = 'legacy' | 'session'

/** 測定の時に乗っていたと見る車両: その日 (日本時間) の、測定に一番近いデジタコの記録 (`at` はその時刻) */
export interface MeasurementVehicle {
  at: string
  vehicle_name: string
}

/** 測定に付いている始業・中間・終業の印。`ref` は session なら点呼の id、legacy なら「社員番号 YYYY/MM/DD HH:MM:SS」 */
export interface MeasurementMark {
  source: MeasurementSource
  ref: string
  employee_code: string | null
  employee_name: string | null
  measured_at: string
  tenko_kinds: PhoneCallTenkoKind[]
  /** 印は点呼簿が動態から自動で付けた物か (false = 人が付けた)。古いサーバーの応答には無い */
  tenko_auto?: boolean
  /** 点呼簿に載せる日付 `YYYY-MM-DD`。null = 測った日のまま。古いサーバーの応答には無い */
  sheet_date?: string | null
  /** 点呼簿で手で選んだ車番 (数字)。印が空でも残る。古いサーバーの応答には無い */
  sheet_vehicle?: string | null
  vehicle: MeasurementVehicle | null
}

/** 点呼簿 (Excel) の振り分けの、営業所ごと・日ごとの最後の実行 */
export interface TenkoSheetRun {
  /** 点呼の営業所 (`tenko_offices`) */
  office_id: string
  /** 点呼簿の日付 `YYYY-MM-DD` */
  sheet_date: string
  ran_at: string
  auto_count: number
  /** 決められずに残った「要確認」の件数 */
  undecided_count: number
  /** 車両が分からず、どの営業所の表にも入らない「要確認」の件数 */
  unknown_count: number
}

/** 携帯の MAC に付けた名前 */
export interface PhoneCallPhone {
  phone_mac: string
  name: string
}

/**
 * 手入力・書き直しの本文 (自動の行は名前・メモ・印・載せる日付だけが書き換わる。印と載せる日付は送らなければ今のまま。
 * 載せる日付は `""` で外す)
 */
export type PhoneCallInput = Pick<PhoneCall, 'started_at'>
  & Partial<Pick<PhoneCall, 'phone_mac' | 'caller_number' | 'caller_name' | 'memo' | 'answered_at' | 'ended_at' | 'tenko_kinds'>>
  & { sheet_date?: string, /** `""` で外す */ sheet_vehicle?: string, /** 自動の印。サーバーは印だけを書き、人が付けた印は変えない */ tenko_auto?: boolean }

/**
 * デジタコの運行 1 件 (alc-dtako-worker の `/api/operations` の 1 行。使う項目だけ)。
 * `driver_id` は employees.id (電話・測定の `employee_id` と同じ)。時刻は UTC
 */
export interface DtakoOperation {
  unko_no: string
  /** 1 = 主乗務員、2 以降は二人乗務の相方 */
  crew_role: number
  driver_id: string | null
  driver_name: string | null
  vehicle_name: string | null
  /** デジタコの車両の CD (補助番号つきの車は車番と違う。例: 佐賀800か3181 は 13181)。古い応答には無い */
  vehicle_cd?: string | null
  departure_at: string | null
  return_at: string | null
  /** 走行距離 (km)。分からなければ null */
  total_distance: number | null
}

/** デジタコの動態 (位置のログ) 1 点のうち、点呼簿で使う項目 (alc-dtako-worker `GET /api/dtako-logs/by-date-range`) */
export interface DtakoVehicleLog {
  VehicleCD: number
  VehicleName: string
  /** `(社員番号)氏名`。カードを入れていなければ空 */
  DriverName?: string | null
  /** 本物の時刻 (`+09:00` のオフセット付き)。運行の壁時計とは違う */
  DataDateTime: string
  /** `運行外` `運転` `停車` `休憩` `休息` 等 */
  AllState: string
  /** 緯度・経度 (度分の整数。`32156675` = 32 度 15.6675 分)。0 は位置なし */
  GPSLatitude: number
  GPSLongitude: number
  /** 住所 (都道府県・市区町村以下) */
  AddressDispP: string | null
  AddressDispC: string | null
  /** km/h。0 は空の文字列 */
  Speed: number | ''
}

/** 全車の現在地 1 台のうち、車の CD を引くのに使う項目 (`GET /api/dtako-logs/current`) */
export interface DtakoCurrentVehicle {
  VehicleCD: number
  VehicleName: string
}
