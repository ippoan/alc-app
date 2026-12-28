<script setup lang="ts">
/**
 * 点呼 1 件の記録の項目 (Refs yhonda-ohishi-alc/alc-app#676)。運行管理者の点呼の一覧の詳細
 * (`TenkoSessionMonitor`) と、測定一覧の「測定詳細」・行の展開 (`HubMeasurementsViewer`) の両方で使う。
 *
 * 車両番号・健康状態 (体温・血圧・脈拍・自己申告・日常点検。無くても枠を出す)・安全判定・指示事項・遠隔点呼への切り替え・運行管理者の判定・
 * 中断と再開・取消/中止の理由・代替措置を出す。指示事項は点呼のセッションに無いので、
 * 点呼の記録から引く ({@link findTenkoRecordForSession})。
 * 業務後の運行報告は `withReport` のときだけ出す。音声で報告した項目は文字の代わりに再生の部品 (`TenkoReportAudio`)
 */
import type { TenkoSession } from '~/types'
import { findTenkoRecordForSession, type RequestTokenScope } from '~/utils/api'
import { medicalDiffRows as toMedicalDiffRows } from '~/utils/medical-diffs'
import { isTenkoAborted, tenkoStageLabel } from '~/utils/tenko-status'
import { jstTodayDate } from '~/utils/jst'
import { formatVehicleNumber } from '~/utils/vehicle-number'

const props = withDefaults(defineProps<{
  session: TenkoSession
  /** 記録の取得に使う鍵 */
  scope?: RequestTokenScope
  /** 判定した運行管理者の氏名 (`manager_judgment_by` を呼び出し側の社員一覧で引いたもの) */
  judgedByName?: string | null
  /** 業務後の運行報告 (2 項目。音声で報告した項目は再生の部品) も出すか */
  withReport?: boolean
}>(), { scope: 'tenko-monitor', judgedByName: null, withReport: false })

const DAILY_INSPECTION_KEYS = ['brakes', 'tires', 'lights', 'steering', 'wipers', 'mirrors', 'horn', 'seatbelts'] as const

/** 運行報告の音声の置き場 (点呼の一覧の応答に在る) */
const reportAudio = computed(() => {
  const s = props.session
  return { vehicleRoad: !!s.report_vehicle_road_audio_url, driverAlternation: !!s.report_driver_alternation_audio_url }
})

/** 点呼の日付 (日本時間の YYYY-MM-DD)。運行報告の音声を保存するファイル名に入れる */
const tenkoDate = computed(() => jstTodayDate(new Date(props.session.started_at ?? props.session.created_at)))

const medicalDiffRows = computed(() => toMedicalDiffRows(props.session.safety_judgment?.medical_diffs))

/** 指示事項 (点呼の記録の `instruction`。記録がまだ無い遠隔点呼は点呼に写した文)。取得中 / 取れなかった / 値 (無ければ null) */
const instruction = ref<{ loading: boolean, error: boolean, text: string | null }>({ loading: true, error: false, text: null })
let gen = 0

async function loadInstruction() {
  const mine = ++gen
  instruction.value = { loading: true, error: false, text: null }
  try {
    const record = await findTenkoRecordForSession(props.session, props.scope)
    if (mine !== gen) return
    instruction.value = { loading: false, error: false, text: record?.instruction || props.session.instruction || null }
  }
  catch {
    if (mine !== gen) return
    instruction.value = { loading: false, error: true, text: null }
  }
}

watch(() => props.session.id, () => { void loadInstruction() }, { immediate: true })

function formatDate(iso: string | null | undefined) {
  if (!iso) return '-'
  return new Date(iso).toLocaleString('ja-JP', {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit',
  })
}

/** 車両番号の取得元の表示名 */
function vehicleSourceLabel(src: string | null | undefined): string {
  if (src === 'carins') return '車検証'
  if (src === 'schedule') return '予定'
  if (src === 'manual') return '入力'
  return ''
}

function selfDeclarationLabel(key: string) {
  const map: Record<string, string> = { illness: '疾病', fatigue: '疲労', sleep_deprivation: '睡眠不足' }
  return map[key] || key
}

function inspectionLabel(key: string) {
  const map: Record<string, string> = {
    brakes: 'ブレーキ', tires: 'タイヤ', lights: 'ライト', steering: 'ステアリング',
    wipers: 'ワイパー', mirrors: 'ミラー', horn: 'ホーン', seatbelts: 'シートベルト',
  }
  return map[key]!
}

const selfDeclarationItems = computed(() => {
  const d = props.session.self_declaration
  return d ? { illness: d.illness, fatigue: d.fatigue, sleep_deprivation: d.sleep_deprivation } : null
})

/** 業務後点呼は自己申告・日常点検の段が無い */
const isPostOperation = computed(() => props.session.tenko_type === 'post_operation')

const temperatureText = computed(() => {
  const t = props.session.temperature
  return t == null ? '未測定' : `${t.toFixed(1)}℃`
})
const bloodPressureText = computed(() => {
  const { systolic, diastolic } = props.session
  return systolic == null || diastolic == null ? '未測定' : `${systolic}/${diastolic} mmHg`
})
/**
 * 血圧の測り方。業務前の自動点呼は測定台で事前に測った血圧を点呼に写す (`bp_measured_at` = その時刻、
 * `medical_measured_at` = 体温の時刻)。`bp_measured_at` は生成型に無いので狭く読む。
 * 欄が無い (古い backend) ときは見分けられないので何も出さない
 */
const bpSourceText = computed<{ text: string, prior: boolean } | null>(() => {
  const s = props.session as TenkoSession & { bp_measured_at?: string | null }
  if (s.systolic == null || s.diastolic == null || s.bp_measured_at === undefined) return null
  if (s.bp_measured_at && s.bp_measured_at !== s.medical_measured_at) {
    const at = new Date(s.bp_measured_at).toLocaleString('ja-JP', {
      timeZone: 'Asia/Tokyo', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    })
    return { text: `測定台で事前測定 ${at}`, prior: true }
  }
  return { text: '点呼時に測定', prior: false }
})
const pulseText = computed(() => {
  const p = props.session.pulse
  return p == null ? '未測定' : `${p} 回/分`
})

/** 取消・中止の見出し。取消でなければ null */
const cancelHeading = computed(() => {
  const s = props.session
  if (s.status !== 'cancelled' || !s.cancel_reason) return null
  return isTenkoAborted(s.status, s.cancel_reason) ? '中止の理由' : '取消の理由'
})
</script>

<template>
  <div class="space-y-4 text-sm">
    <!-- 車両番号 -->
    <div v-if="session.vehicle_number" data-testid="detail-vehicle-number">
      <span class="text-gray-500">車両番号:</span> {{ formatVehicleNumber(session.vehicle_number) }}
      <span v-if="vehicleSourceLabel(session.vehicle_number_source)" class="text-xs text-gray-500">({{ vehicleSourceLabel(session.vehicle_number_source) }})</span>
    </div>

    <!-- 健康状態 (体温・血圧・脈拍・自己申告・日常点検)。値が無くても枠は必ず出し、無いものは未測定・未申告・未実施と出す -->
    <div class="bg-gray-50 rounded-lg p-3 space-y-2" data-testid="detail-health">
      <h4 class="font-medium text-gray-700">健康状態</h4>
      <div class="grid grid-cols-3 gap-2" data-testid="detail-medical">
        <div><span class="text-gray-500">体温:</span> {{ temperatureText }}</div>
        <div>
          <span class="text-gray-500">血圧:</span> {{ bloodPressureText }}
          <span v-if="bpSourceText" class="text-xs" :class="bpSourceText.prior ? 'text-indigo-600' : 'text-gray-500'" data-testid="detail-bp-source">{{ bpSourceText.text }}</span>
        </div>
        <div><span class="text-gray-500">脈拍:</span> {{ pulseText }}</div>
      </div>
      <div v-if="session.medical_measured_at" data-testid="detail-medical-measured-at">
        <span class="text-gray-500">測定時刻:</span> {{ formatDate(session.medical_measured_at) }}
        <span v-if="session.medical_manual_input" class="text-xs text-gray-500">(手入力)</span>
      </div>

      <!-- 自己申告 -->
      <div data-testid="detail-self-declaration">
        <span class="text-gray-500">自己申告:</span>
        <span v-if="isPostOperation" class="text-gray-500">(業務後点呼は対象外)</span>
        <span v-else-if="!selfDeclarationItems">未申告</span>
        <div v-else class="flex gap-3 mt-1">
          <span v-for="(val, key) in selfDeclarationItems" :key="key"
            class="inline-block px-2 py-1 rounded-full text-xs font-medium"
            :class="val ? 'bg-red-100 text-red-800' : 'bg-green-100 text-green-800'">
            {{ selfDeclarationLabel(key as string) }}: {{ val ? 'あり' : 'なし' }}
          </span>
        </div>
      </div>

      <!-- 日常点検 -->
      <div data-testid="detail-daily-inspection">
        <span class="text-gray-500">日常点検:</span>
        <span v-if="isPostOperation" class="text-gray-500">(業務後点呼は対象外)</span>
        <span v-else-if="!session.daily_inspection">未実施</span>
        <div v-else class="flex flex-wrap gap-2 mt-1">
          <span v-for="key in DAILY_INSPECTION_KEYS" :key="key"
            class="inline-block px-2 py-1 rounded-full text-xs font-medium"
            :class="session.daily_inspection[key] === 'ok' ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'">
            {{ inspectionLabel(key) }}: {{ session.daily_inspection[key] === 'ok' ? 'OK' : 'NG' }}
          </span>
        </div>
      </div>
    </div>

    <!-- 安全判定 -->
    <div v-if="session.safety_judgment" class="bg-gray-50 rounded-lg p-3" data-testid="detail-safety-judgment">
      <h4 class="font-medium text-gray-700 mb-1">安全判定</h4>
      <div>
        <span class="inline-block px-2 py-1 rounded-full text-xs font-medium"
          :class="session.safety_judgment.status === 'pass' ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'">
          {{ session.safety_judgment.status === 'pass' ? '合格' : '不合格' }}
        </span>
        <span v-if="session.safety_judgment.failed_items.length > 0" class="ml-2 text-red-700">
          不合格項目: {{ session.safety_judgment.failed_items.map(selfDeclarationLabel).join(', ') }}
        </span>
      </div>
      <!-- 通常の値 (基準値) との差 (業務前 二十三 ヌ)。測っていない・基準値が無い項目は出さない -->
      <div v-if="medicalDiffRows.length > 0" data-testid="medical-diffs" class="mt-2 grid grid-cols-3 gap-2">
        <div v-for="row in medicalDiffRows" :key="row.label">
          <span class="text-gray-500">{{ row.label }}:</span> {{ row.text }}
        </div>
      </div>
    </div>

    <!-- 指示事項 (点呼の記録から引く) -->
    <div class="bg-gray-50 rounded-lg p-3" data-testid="detail-instruction">
      <h4 class="font-medium text-gray-700 mb-1">指示事項</h4>
      <p v-if="instruction.loading" class="text-gray-400">読み込み中…</p>
      <p v-else-if="instruction.error" class="text-red-600 text-xs">指示事項: 取得できませんでした</p>
      <div v-else class="whitespace-pre-wrap">{{ instruction.text ?? 'なし' }}</div>
      <div v-if="session.instruction_confirmed_at" class="mt-1"><span class="text-gray-500">確認日時:</span> {{ formatDate(session.instruction_confirmed_at) }}</div>
    </div>

    <!-- 遠隔点呼への切り替え -->
    <div v-if="session.escalated_to_remote_at" class="bg-gray-50 rounded-lg p-3" data-testid="detail-escalation">
      <h4 class="font-medium text-gray-700 mb-1">遠隔点呼への切り替え</h4>
      <div><span class="text-gray-500">切り替え日時:</span> {{ formatDate(session.escalated_to_remote_at) }}</div>
      <div v-if="session.remote_escalation_reason"><span class="text-gray-500">理由:</span> {{ session.remote_escalation_reason }}</div>
    </div>

    <!-- 運行管理者の判定 -->
    <div v-if="session.manager_judgment" class="bg-gray-50 rounded-lg p-3" data-testid="detail-manager-judgment">
      <h4 class="font-medium text-gray-700 mb-1">運行管理者の判定</h4>
      <div>
        <span class="inline-block px-2 py-1 rounded-full text-xs font-medium"
          :class="session.manager_judgment === 'ok' ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'">
          {{ session.manager_judgment === 'ok' ? 'OK' : 'NG' }}
        </span>
        <span v-if="judgedByName" class="ml-2">{{ judgedByName }}</span>
      </div>
      <div v-if="session.manager_judgment_reason"><span class="text-gray-500">理由:</span> {{ session.manager_judgment_reason }}</div>
    </div>

    <!-- 運行報告 -->
    <div v-if="withReport && session.report_submitted_at" class="bg-gray-50 rounded-lg p-3" data-testid="detail-report">
      <h4 class="font-medium text-gray-700 mb-1">運行報告</h4>
      <div v-if="session.report_no_report" class="text-gray-500">特記事項なし</div>
      <div v-else class="space-y-1">
        <!-- 音声で報告した項目は「音声報告あり」の文字の代わりに再生ボタン -->
        <div v-if="session.report_vehicle_road_status || reportAudio.vehicleRoad" data-testid="report-vehicle-road">
          <span class="text-gray-500">車両/道路:</span>
          <TenkoReportAudio v-if="reportAudio.vehicleRoad" :key="`ra-v-${session.id}`" :session-id="session.id" kind="vehicle_road" :has-audio="true" :scope="scope" :tenko-date="tenkoDate" />
          <template v-else>{{ session.report_vehicle_road_status }}</template>
        </div>
        <div v-if="session.report_driver_alternation || reportAudio.driverAlternation" data-testid="report-driver-alternation">
          <span class="text-gray-500">交替運転:</span>
          <TenkoReportAudio v-if="reportAudio.driverAlternation" :key="`ra-d-${session.id}`" :session-id="session.id" kind="driver_alternation" :has-audio="true" :scope="scope" :tenko-date="tenkoDate" />
          <template v-else>{{ session.report_driver_alternation }}</template>
        </div>
      </div>
    </div>

    <!-- 中断/再開情報 -->
    <div v-if="session.interrupted_at" class="bg-orange-50 rounded-lg p-3" data-testid="detail-interrupted">
      <h4 class="font-medium text-orange-700 mb-1">中断情報</h4>
      <div><span class="text-gray-500">中断日時:</span> {{ formatDate(session.interrupted_at) }}</div>
      <div v-if="session.interrupted_stage" data-testid="detail-interrupted-stage"><span class="text-gray-500">中断した段:</span> {{ tenkoStageLabel(session.interrupted_stage) }}</div>
      <div v-if="session.cancel_reason && !cancelHeading"><span class="text-gray-500">理由:</span> {{ session.cancel_reason }}</div>
      <div v-if="session.resumed_at"><span class="text-gray-500">再開日時:</span> {{ formatDate(session.resumed_at) }}</div>
      <div v-if="session.resume_reason"><span class="text-gray-500">再開理由:</span> {{ session.resume_reason }}</div>
      <div v-if="session.resumed_by_name" data-testid="detail-resumed-by"><span class="text-gray-500">再開の判断を行った運行管理者:</span> {{ session.resumed_by_name }}</div>
      <!-- 運行管理者が再開せずに中断のまま終えた (Refs yhonda-ohishi-alc/alc-app#676) -->
      <div v-if="session.interrupt_closed_at" data-testid="detail-interrupt-closed">
        <div><span class="text-gray-500">中断の終了日時:</span> {{ formatDate(session.interrupt_closed_at) }}</div>
        <div v-if="session.interrupt_closed_by_name"><span class="text-gray-500">中断を終えた運行管理者:</span> {{ session.interrupt_closed_by_name }}</div>
        <div v-if="session.interrupt_close_reason"><span class="text-gray-500">終了の理由:</span> {{ session.interrupt_close_reason }}</div>
      </div>
    </div>

    <!-- 取消・中止の理由 -->
    <div v-if="cancelHeading" class="bg-red-50 rounded-lg p-3" data-testid="detail-cancel-reason">
      <h4 class="font-medium text-red-700 mb-1">{{ cancelHeading }}</h4>
      <div>{{ session.cancel_reason }}</div>
    </div>

    <!-- 代替措置 (従事できない・中止としたとき) -->
    <div v-if="session.alternative_measure" class="bg-gray-50 rounded-lg p-3" data-testid="detail-alternative">
      <h4 class="font-medium text-gray-700 mb-1">代替措置の内容</h4>
      <div class="whitespace-pre-wrap">{{ session.alternative_measure }}</div>
    </div>
  </div>
</template>
