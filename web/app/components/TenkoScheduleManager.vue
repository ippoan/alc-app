<script setup lang="ts">
import type { TenkoSchedule, TenkoScheduleFilter, CreateTenkoSchedule, ApiEmployee, TenkoType } from '~/types'
import { MANAGER_DEVICE_AUTH_FAILED_MESSAGE, listSchedules, createSchedule, batchCreateSchedules, updateSchedule, deleteSchedule, getEmployees, getTenkoSettings } from '~/utils/api'
import { tenkoTypeLabel } from '~/utils/tenko-type'

const schedules = ref<TenkoSchedule[]>([])
const total = ref(0)
const page = ref(1)
const perPage = 20
const isLoading = ref(false)
const error = ref<string | null>(null)

// 従業員マップ
const employees = ref<ApiEmployee[]>([])
const employeeMap = ref<Record<string, string>>({})
async function loadEmployees() {
  try {
    const list = await getEmployees('tenko-monitor')
    employees.value = list
    employeeMap.value = Object.fromEntries(list.map(e => [e.id, e.name]))
  } catch {}
}
/**
 * 予定の「管理者名」の候補 = 役割に運行管理者 (manager) か管理者 (admin) を持つ社員の氏名 (重複は 1 つ)。
 * 自由入力だと表記がぶれて、点呼の記録の責任者 (業務前 二十 イ) が揃わないので選ばせる
 */
const managerNames = computed(() => [...new Set(
  employees.value
    .filter(e => e.role?.some(r => r === 'manager' || r === 'admin'))
    .map(e => e.name),
)])
/** 選択肢。今の値が候補に無い (退職・役割の変更・昔の自由入力) ときは、それも残して選べるようにする */
function managerOptions(current: string): string[] {
  return current && !managerNames.value.includes(current) ? [current, ...managerNames.value] : managerNames.value
}

function employeeName(id: string) {
  return employeeMap.value[id] || id.slice(0, 8)
}

// フィルタ
const filterEmployeeId = ref('')
const filterTenkoType = ref<'' | TenkoType>('')
const filterConsumed = ref<'' | 'true' | 'false'>('')
const filterDateFrom = ref('')
const filterDateTo = ref('')

async function fetchData() {
  isLoading.value = true
  error.value = null
  try {
    const filter: TenkoScheduleFilter = { page: page.value, per_page: perPage }
    if (filterEmployeeId.value) filter.employee_id = filterEmployeeId.value
    if (filterTenkoType.value) filter.tenko_type = filterTenkoType.value
    if (filterConsumed.value) filter.consumed = filterConsumed.value === 'true'
    if (filterDateFrom.value) filter.date_from = filterDateFrom.value
    if (filterDateTo.value) filter.date_to = filterDateTo.value
    const res = await listSchedules(filter)
    schedules.value = res.schedules
    total.value = res.total
  } catch (e) {
    error.value = e instanceof Error ? e.message : '取得エラー'
  } finally {
    isLoading.value = false
  }
}

function applyFilter() { page.value = 1; fetchData() }
function changePage(p: number) { page.value = p; fetchData() }
const totalPages = computed(() => Math.ceil(total.value / perPage))

// 新規作成
const showForm = ref(false)
const isSaving = ref(false)
interface NewRow {
  employee_id: string
  tenko_type: TenkoType
  scheduled_at: string
  responsible_manager_name: string
  instruction: string
  vehicle_number: string
  /** 業務前の行で、業務後の予定も一緒に作るか (初期はオフ — ユーザー決定 2026-12-16。Refs #676) */
  with_post: boolean
  /** 業務後の予定日時を手で入れたときの値。null の間は業務前の日時 + 企業設定の分数に追従する */
  post_scheduled_at: string | null
  /** 業務後の予定の指示事項を手で入れたときの値 (空も可)。null の間は業務前の指示事項をそのまま使う */
  post_instruction: string | null
}
const newRows = ref<NewRow[]>([])
const formError = ref<string | null>(null)

function addRow() {
  newRows.value.push({ employee_id: '', tenko_type: 'pre_operation', scheduled_at: '', responsible_manager_name: '', instruction: '', vehicle_number: '', with_post: false, post_scheduled_at: null, post_instruction: null })
}

/**
 * 業務前の予定と一緒に作る業務後の予定の初期値 (企業設定。Refs yhonda-ohishi-alc/alc-app#676)。
 * 自動点呼は予定のある運転者しか受けられないので、業務前を入れるときに業務後も入れておく。
 * 設定が読めない・欄が無いときは 8 時間後・予定超過を通知する
 */
const POST_OFFSET_DEFAULT_MINUTES = 480
const postOffsetMinutes = ref(POST_OFFSET_DEFAULT_MINUTES)
const postOverdueNotify = ref(true)
async function loadPostDefaults() {
  try {
    const settings = await getTenkoSettings()
    postOffsetMinutes.value = settings.post_operation_offset_minutes ?? POST_OFFSET_DEFAULT_MINUTES
    postOverdueNotify.value = settings.post_operation_overdue_notify ?? true
  } catch {
    postOffsetMinutes.value = POST_OFFSET_DEFAULT_MINUTES
    postOverdueNotify.value = true
  }
}

/** `datetime-local` の値 (端末の時刻) に分を足して同じ形で返す */
function addMinutesLocal(value: string, minutes: number): string {
  const d = new Date(new Date(value).getTime() + minutes * 60_000)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}

/** 業務後の予定を一緒に作る行か */
function hasPost(r: NewRow) {
  return r.tenko_type === 'pre_operation' && r.with_post
}

/** 行の業務後の予定日時 (手で入れていなければ業務前の日時 + 企業設定の分数。業務前が空なら空) */
function postTimeOf(r: NewRow): string {
  if (r.post_scheduled_at !== null) return r.post_scheduled_at
  return r.scheduled_at ? addMinutesLocal(r.scheduled_at, postOffsetMinutes.value) : ''
}

function setPostTime(r: NewRow, value: string) {
  r.post_scheduled_at = value
}

/** 行の業務後の予定の指示事項 (手で入れていなければ業務前の指示事項。任意なので空でもよい) */
function postInstructionOf(r: NewRow): string {
  return r.post_instruction ?? r.instruction
}

function setPostInstruction(r: NewRow, value: string) {
  r.post_instruction = value
}

/** 業務後の予定日時が空・業務前より前の行 (作らずにエラーにする) */
function badPostTimeRows(rows: NewRow[]) {
  return rows.filter((r) => {
    if (!hasPost(r)) return false
    const post = postTimeOf(r)
    return !post || new Date(post).getTime() < new Date(r.scheduled_at).getTime()
  })
}
const POST_TIME_ERROR = '業務後の予定日時は業務前の予定日時より後にしてください'

function removeRow(i: number) {
  newRows.value.splice(i, 1)
}

// 業務前は指示事項が必須 (rust-alc-api の validate_schedule() と揃える)
function instructionLabel(type: TenkoType) {
  return type === 'pre_operation' ? '指示事項 (必須)' : '指示事項 (任意)'
}

function missingInstructionRows(rows: NewRow[]) {
  return rows.filter(r => r.tenko_type === 'pre_operation' && !r.instruction.trim())
}

/** 行に欠けている必須の欄の名前 (空なら登録できる行) */
function missingFields(r: NewRow): string[] {
  const missing: string[] = []
  if (!r.employee_id) missing.push('乗務員')
  if (!r.scheduled_at) missing.push('予定日時')
  if (!r.responsible_manager_name) missing.push('管理者')
  return missing
}
const validRows = computed(() => newRows.value.filter(r => missingFields(r).length === 0))
/** 欄が欠けていて登録しない行 (確認の段で行番号と理由を見せる。黙って捨てない) */
const skippedRows = computed(() => newRows.value
  .map((r, i) => ({ no: i + 1, missing: missingFields(r) }))
  .filter(x => x.missing.length > 0))

const hasMissingRequiredInstruction = computed(() =>
  validRows.value.length > 0 && missingInstructionRows(validRows.value).length > 0)

/** 登録する予定 (業務前の行で「業務後の予定も作る」なら、直後に業務後の予定を足す) */
interface PlannedSchedule {
  employee_id: string
  tenko_type: TenkoType
  scheduled_at: string
  responsible_manager_name: string
  instruction: string
  vehicle_number: string
  overdue_notify?: boolean
}
const plannedSchedules = computed<PlannedSchedule[]>(() => validRows.value.flatMap((r) => {
  const base: PlannedSchedule = {
    employee_id: r.employee_id,
    tenko_type: r.tenko_type,
    scheduled_at: r.scheduled_at,
    responsible_manager_name: r.responsible_manager_name,
    instruction: r.instruction,
    vehicle_number: r.vehicle_number,
  }
  if (!hasPost(r)) return [base]
  // 業務後: 同じ乗務員・責任者・車番。指示事項は業務後の欄の値 (初期値は業務前の指示事項・空なら送らない)。予定超過の通知は企業設定の初期値
  return [base, { ...base, tenko_type: 'post_operation', scheduled_at: postTimeOf(r), instruction: postInstructionOf(r).trim(), overdue_notify: postOverdueNotify.value }]
}))

/** 送る前の検査。問題があれば文言を出して false */
function checkRows(): boolean {
  formError.value = null
  if (missingInstructionRows(validRows.value).length > 0) {
    formError.value = '業務前は指示事項の入力が必須です'
    return false
  }
  if (badPostTimeRows(validRows.value).length > 0) {
    formError.value = POST_TIME_ERROR
    return false
  }
  return true
}

/**
 * 登録の前に、登録する予定 (日時・乗務員・責任者・指示事項) を一覧で確かめる段
 * (一括登録は登録前に確認できること — 10月 FAQ。Refs #721)
 */
const confirming = ref(false)
function openConfirm() {
  formError.value = null
  if (validRows.value.length === 0) return
  if (!checkRows()) return
  confirming.value = true
}
// フォームを閉じたら確認の段も畳む (次に開いたときは入力から)
watch(showForm, (open) => { if (!open) confirming.value = false })

async function handleCreate() {
  formError.value = null
  if (validRows.value.length === 0) return
  if (!checkRows()) return
  isSaving.value = true
  error.value = null
  try {
    const data: CreateTenkoSchedule[] = plannedSchedules.value.map((r) => {
      const d: CreateTenkoSchedule = {
        employee_id: r.employee_id,
        tenko_type: r.tenko_type,
        scheduled_at: new Date(r.scheduled_at).toISOString(),
        responsible_manager_name: r.responsible_manager_name,
        instruction: r.instruction || undefined,
        vehicle_number: r.vehicle_number.trim() || undefined,
      }
      if (r.overdue_notify !== undefined) d.overdue_notify = r.overdue_notify
      return d
    })
    if (data.length === 1) {
      await createSchedule(data[0]!)
    } else {
      await batchCreateSchedules(data)
    }
    newRows.value = []
    confirming.value = false
    showForm.value = false
    await fetchData()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '作成エラー'
  } finally {
    isSaving.value = false
  }
}

// 編集
const editingId = ref<string | null>(null)
const editManager = ref('')
const editScheduledAt = ref('')
const editInstruction = ref('')
const editVehicleNumber = ref('')
const isUpdating = ref(false)

// 予定フォームを開いている / 保存中は、リロードで入力が消えるので新版への載せ替えを止める
// (Refs #345)。運行管理者タブの中で TenkoRemoteAdminView の「安全」より拒否が優先される。
useKioskScreen().declareReloadBlocked(
  () => showForm.value || editingId.value !== null || isSaving.value || isUpdating.value,
)

function startEdit(s: TenkoSchedule) {
  editingId.value = s.id
  editManager.value = s.responsible_manager_name
  editScheduledAt.value = s.scheduled_at.slice(0, 16)
  editInstruction.value = s.instruction || ''
  editVehicleNumber.value = s.vehicle_number || ''
  deletingId.value = null
}

function cancelEdit() { editingId.value = null }

async function handleUpdate() {
  if (!editingId.value || !editManager.value.trim()) return
  isUpdating.value = true
  error.value = null
  try {
    await updateSchedule(editingId.value, {
      responsible_manager_name: editManager.value.trim(),
      scheduled_at: new Date(editScheduledAt.value).toISOString(),
      instruction: editInstruction.value.trim() || undefined,
      vehicle_number: editVehicleNumber.value.trim() || undefined,
    })
    editingId.value = null
    await fetchData()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '更新エラー'
  } finally {
    isUpdating.value = false
  }
}

// 予定超過の通知の切り替え (予定ごと。消費済みの予定も切り替えられる。Refs #676)
const togglingNotifyId = ref<string | null>(null)
async function toggleOverdueNotify(s: TenkoSchedule, el: HTMLInputElement) {
  const value = el.checked
  togglingNotifyId.value = s.id
  error.value = null
  try {
    // 印だけを送る (ほかの欄は今のまま)
    await updateSchedule(s.id, { overdue_notify: value })
    s.overdue_notify = value
  } catch (e) {
    // 書けなかったらチェックを元に戻す
    el.checked = !value
    error.value = e instanceof Error ? e.message : '更新エラー'
  } finally {
    togglingNotifyId.value = null
  }
}

// 削除
const deletingId = ref<string | null>(null)
const isDeleting = ref(false)

async function handleDelete(id: string) {
  isDeleting.value = true
  error.value = null
  try {
    await deleteSchedule(id)
    deletingId.value = null
    await fetchData()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '削除エラー'
  } finally {
    isDeleting.value = false
  }
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleString('ja-JP', {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit',
  })
}

/**
 * 指示事項の候補 = これまでの予定で使った指示事項 (重複なし・新しい予定の順)。選ぶか、その場で打ち込む
 * (`<datalist>`)。打ち込んだものは保存した予定に入るので、次から候補に出る。取れなければ候補なしで入力だけ。
 * 読むのは入力を始めるとき (作成のフォームを開く・編集を始める) で、一覧の読み込みとは分ける
 */
const INSTRUCTION_HISTORY_SIZE = 200
const instructionOptions = ref<string[]>([])
async function loadInstructionOptions() {
  try {
    const res = await listSchedules({ page: 1, per_page: INSTRUCTION_HISTORY_SIZE })
    instructionOptions.value = [...new Set(
      res.schedules.map(s => s.instruction?.trim()).filter((t): t is string => !!t),
    )]
  } catch {
    instructionOptions.value = []
  }
}

onMounted(() => { loadEmployees(); fetchData() })
// 候補は入力を始めるとき (作成のフォームを開いた・編集を始めた) に読む。一覧の読み込みとは分ける
watch(() => showForm.value || editingId.value !== null, (open) => { if (open) loadInstructionOptions() })
// 業務後の予定の初期値は作成のフォームを開くときに読む (設定を変えた直後でも新しい値で作る)
watch(showForm, (open) => { if (open) loadPostDefaults() })

// 席の端末を確認できなかった後に、確認できた (警告デバイスを後から繋いだ・繋ぎ直した):
// その失敗の表示が出たままなら一覧を読み直す。`fetchData` は表を「読み込み中」に差し替えて
// `error` を消すので、ほかのエラー (保存・削除の失敗) が出ているとき・正常に出ているとき・
// 入力や保存・削除の最中には割り込ませない
const { managerJwtRecoveredCount } = useManagerDeviceToken()
watch(managerJwtRecoveredCount, () => {
  if (error.value !== MANAGER_DEVICE_AUTH_FAILED_MESSAGE) return
  if (showForm.value || editingId.value !== null || isSaving.value || isUpdating.value || isDeleting.value) return
  fetchData()
})
</script>

<template>
  <div>
    <!-- 点呼の企業設定 (予定超過の分数・体温・血圧が範囲外のときの動き)。右上の設定マーク (⚙) で開閉し、最初は閉じている (Refs #676) -->
    <TenkoSettingsToggle class="mb-4" />

    <!-- フィルタ -->
    <div class="bg-white rounded-xl p-4 shadow-sm mb-4">
      <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        <EmployeeSearchSelect v-model="filterEmployeeId" :employees="employees" />
        <select v-model="filterTenkoType" class="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
          <option value="">全種別</option>
          <option value="pre_operation">{{ tenkoTypeLabel('pre_operation') }}</option>
          <option value="post_operation">{{ tenkoTypeLabel('post_operation') }}</option>
        </select>
        <select v-model="filterConsumed" class="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
          <option value="">全状態</option>
          <option value="false">未消費</option>
          <option value="true">消費済</option>
        </select>
        <input v-model="filterDateFrom" type="date" class="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
        <input v-model="filterDateTo" type="date" class="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
      </div>
      <div class="flex gap-2 mt-3">
        <button class="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm hover:bg-blue-700 transition-colors" @click="applyFilter">検索</button>
        <button class="px-3 py-2 bg-green-600 text-white rounded-lg text-sm hover:bg-green-700 transition-colors" @click="showForm = !showForm; if (showForm && newRows.length === 0) addRow()">
          {{ showForm ? '閉じる' : '+ 新規作成' }}
        </button>
      </div>
    </div>

    <!-- 新規作成フォーム -->
    <div v-if="showForm" class="bg-white rounded-xl p-4 shadow-sm mb-4">
      <h3 class="text-sm font-medium text-gray-700 mb-3">スケジュール作成</h3>
      <!-- 登録前の確認 (Refs #721) -->
      <div v-if="confirming" data-testid="schedule-confirm">
        <p class="text-sm text-gray-700 mb-2">次の {{ plannedSchedules.length }} 件を登録します。日時・乗務員・責任者・指示事項を確かめてください。</p>
        <div class="overflow-x-auto">
          <table class="w-full text-sm mb-3">
            <thead class="bg-gray-50 text-gray-600">
              <tr>
                <th class="px-3 py-2 text-left font-medium">予定日時</th>
                <th class="px-3 py-2 text-left font-medium">乗務員</th>
                <th class="px-3 py-2 text-center font-medium">種別</th>
                <th class="px-3 py-2 text-left font-medium">責任者</th>
                <th class="px-3 py-2 text-left font-medium">指示事項</th>
                <th class="px-3 py-2 text-left font-medium">車両番号</th>
                <th class="px-3 py-2 text-center font-medium">予定超過の通知</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-gray-100">
              <tr v-for="(r, i) in plannedSchedules" :key="i" data-testid="schedule-confirm-row">
                <td class="px-3 py-2 text-gray-700">{{ formatDate(r.scheduled_at) }}</td>
                <td class="px-3 py-2 text-gray-700">{{ employeeName(r.employee_id) }}</td>
                <td class="px-3 py-2 text-center text-gray-700">{{ tenkoTypeLabel(r.tenko_type) }}</td>
                <td class="px-3 py-2 text-gray-700">{{ r.responsible_manager_name }}</td>
                <td class="px-3 py-2 text-gray-700">{{ r.instruction.trim() || '-' }}</td>
                <td class="px-3 py-2 text-gray-700">{{ r.vehicle_number.trim() || '-' }}</td>
                <td class="px-3 py-2 text-center text-gray-700">{{ r.overdue_notify === false ? 'しない' : 'する' }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-if="skippedRows.length > 0" data-testid="schedule-confirm-skipped" class="bg-amber-50 text-amber-800 text-xs rounded-lg px-3 py-2 mb-3">
          <p class="font-medium">次の行は欄が欠けているので登録しません。</p>
          <p v-for="x in skippedRows" :key="x.no">{{ x.no }} 行目: {{ x.missing.join('・') }}が未入力</p>
        </div>
        <div class="flex gap-2">
          <button
            :disabled="isSaving"
            data-testid="schedule-confirm-submit"
            class="px-4 py-1.5 bg-green-600 text-white rounded-lg text-sm hover:bg-green-700 transition-colors disabled:opacity-50"
            @click="handleCreate"
          >
            {{ isSaving ? '登録中...' : `この内容で登録 (${plannedSchedules.length} 件)` }}
          </button>
          <button
            :disabled="isSaving"
            data-testid="schedule-confirm-back"
            class="px-3 py-1.5 border border-gray-300 rounded-lg text-sm hover:bg-gray-50 disabled:opacity-50"
            @click="confirming = false"
          >戻って直す</button>
        </div>
      </div>
      <template v-else>
      <div v-for="(row, i) in newRows" :key="i" class="grid grid-cols-1 sm:grid-cols-7 gap-2 mb-2">
        <EmployeeSearchSelect v-model="row.employee_id" :employees="employees" placeholder="乗務員を選択 (名前・社員番号で検索)" />
        <select v-model="row.tenko_type" class="px-2 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
          <option value="pre_operation">{{ tenkoTypeLabel('pre_operation') }}</option>
          <option value="post_operation">{{ tenkoTypeLabel('post_operation') }}</option>
        </select>
        <input v-model="row.scheduled_at" type="datetime-local" class="px-2 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
        <select v-model="row.responsible_manager_name" data-testid="new-manager-select" class="px-2 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
          <option value="" disabled>管理者を選択</option>
          <option v-for="name in managerOptions(row.responsible_manager_name)" :key="name" :value="name">{{ name }}</option>
        </select>
        <input v-model="row.instruction" type="text" list="instruction-options" data-testid="new-instruction" :placeholder="instructionLabel(row.tenko_type)" class="px-2 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
        <input v-model="row.vehicle_number" type="text" placeholder="車両番号 (任意)" class="px-2 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
        <button class="px-2 py-2 text-red-600 hover:bg-red-50 rounded-lg text-sm" @click="removeRow(i)">削除</button>
        <!-- 業務前の行: 業務後の予定も一緒に作る (同じ乗務員・責任者・車番。指示事項は業務前のものが初期値で、書き換え・空も可。Refs #676) -->
        <div v-if="row.tenko_type === 'pre_operation'" class="sm:col-span-7 flex flex-wrap items-center gap-2 pl-1 pb-1 text-sm text-gray-700" data-testid="new-post-row">
          <label class="flex items-center gap-1">
            <input v-model="row.with_post" type="checkbox" data-testid="new-with-post">
            業務後の予定も作る
          </label>
          <template v-if="row.with_post">
            <span class="text-gray-500">業務後の予定日時</span>
            <input
              :value="postTimeOf(row)"
              type="datetime-local"
              data-testid="new-post-scheduled-at"
              class="px-2 py-1 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              @input="setPostTime(row, ($event.target as HTMLInputElement).value)"
            >
            <span class="text-gray-500">業務後の指示事項 (任意)</span>
            <input
              :value="postInstructionOf(row)"
              type="text"
              list="instruction-options"
              data-testid="new-post-instruction"
              placeholder="業務後の指示事項 (任意)"
              class="px-2 py-1 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              @input="setPostInstruction(row, ($event.target as HTMLInputElement).value)"
            >
          </template>
        </div>
      </div>
      <div class="flex gap-2 mt-2">
        <button class="px-3 py-1.5 border border-gray-300 rounded-lg text-sm hover:bg-gray-50" @click="addRow">+ 行追加</button>
        <button
          :disabled="validRows.length === 0 || hasMissingRequiredInstruction"
          data-testid="schedule-confirm-open"
          class="px-4 py-1.5 bg-green-600 text-white rounded-lg text-sm hover:bg-green-700 transition-colors disabled:opacity-50"
          @click="openConfirm"
        >
          確認へ
        </button>
      </div>
      <p v-if="formError" class="text-red-600 text-xs mt-2" data-testid="schedule-form-error">{{ formError }}</p>
      </template>
      <!-- 指示事項の候補 (作成と編集の欄で共有) -->
      <datalist id="instruction-options" data-testid="instruction-options">
        <option v-for="t in instructionOptions" :key="t" :value="t" />
      </datalist>
    </div>

    <!-- エラー -->
    <div v-if="error" class="bg-red-50 text-red-700 p-3 rounded-lg mb-4 text-sm">{{ error }}</div>

    <!-- ローディング -->
    <div v-if="isLoading" class="text-center py-8 text-gray-500">読み込み中...</div>

    <!-- テーブル -->
    <div v-else-if="schedules.length > 0" class="bg-white rounded-xl shadow-sm overflow-hidden">
      <div class="overflow-x-auto">
        <table class="w-full text-sm">
          <thead class="bg-gray-50 text-gray-600">
            <tr>
              <th class="px-4 py-3 text-left font-medium">乗務員</th>
              <th class="px-4 py-3 text-center font-medium">種別</th>
              <th class="px-4 py-3 text-left font-medium">予定日時</th>
              <th class="px-4 py-3 text-left font-medium">管理者</th>
              <th class="px-4 py-3 text-left font-medium">指示</th>
              <th class="px-4 py-3 text-left font-medium">車両番号</th>
              <th class="px-4 py-3 text-center font-medium">状態</th>
              <th class="px-4 py-3 text-center font-medium">予定超過を通知</th>
              <th class="px-4 py-3 text-center font-medium">操作</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-gray-100">
            <tr v-for="s in schedules" :key="s.id" class="hover:bg-gray-50">
              <!-- 編集モード -->
              <template v-if="editingId === s.id">
                <td class="px-4 py-3 text-gray-700">{{ employeeName(s.employee_id) }}</td>
                <td class="px-4 py-3 text-center text-gray-700">{{ tenkoTypeLabel(s.tenko_type) }}</td>
                <td class="px-4 py-3">
                  <input v-model="editScheduledAt" type="datetime-local" class="w-full px-2 py-1 border border-gray-300 rounded text-sm">
                </td>
                <td class="px-4 py-3">
                  <select v-model="editManager" data-testid="edit-manager-select" class="w-full px-2 py-1 border border-gray-300 rounded text-sm">
                    <option v-for="name in managerOptions(editManager)" :key="name" :value="name">{{ name }}</option>
                  </select>
                </td>
                <td class="px-4 py-3">
                  <input v-model="editInstruction" type="text" list="instruction-options" data-testid="edit-instruction" class="w-full px-2 py-1 border border-gray-300 rounded text-sm">
                </td>
                <td class="px-4 py-3">
                  <input v-model="editVehicleNumber" type="text" data-testid="edit-vehicle-number" class="w-full px-2 py-1 border border-gray-300 rounded text-sm">
                </td>
                <td class="px-4 py-3 text-center">
                  <span class="inline-block px-2 py-1 rounded-full text-xs font-medium bg-gray-100 text-gray-600">未消費</span>
                </td>
                <td class="px-4 py-3 text-center text-gray-500">{{ s.overdue_notify === false ? 'しない' : 'する' }}</td>
                <td class="px-4 py-3 text-center">
                  <div class="flex justify-center gap-1">
                    <button :disabled="isUpdating" class="px-2 py-1 bg-blue-600 text-white rounded text-xs hover:bg-blue-700 disabled:opacity-50" @click="handleUpdate">
                      {{ isUpdating ? '保存中...' : '保存' }}
                    </button>
                    <button class="px-2 py-1 bg-gray-200 text-gray-700 rounded text-xs hover:bg-gray-300" @click="cancelEdit">取消</button>
                  </div>
                </td>
              </template>

              <!-- 通常表示 -->
              <template v-else>
                <td class="px-4 py-3 text-gray-700">{{ employeeName(s.employee_id) }}</td>
                <td class="px-4 py-3 text-center">
                  <span
                    class="inline-block px-2 py-1 rounded-full text-xs font-medium"
                    :class="s.tenko_type === 'pre_operation' ? 'bg-blue-100 text-blue-800' : 'bg-purple-100 text-purple-800'"
                  >{{ tenkoTypeLabel(s.tenko_type) }}</span>
                </td>
                <td class="px-4 py-3 text-gray-700">{{ formatDate(s.scheduled_at) }}</td>
                <td class="px-4 py-3 text-gray-700">{{ s.responsible_manager_name }}</td>
                <td class="px-4 py-3 text-gray-500 truncate max-w-[200px]">{{ s.instruction || '-' }}</td>
                <td class="px-4 py-3 text-gray-700" data-testid="schedule-vehicle-number">{{ s.vehicle_number || '-' }}</td>
                <td class="px-4 py-3 text-center">
                  <span
                    class="inline-block px-2 py-1 rounded-full text-xs font-medium"
                    :class="s.consumed ? 'bg-green-100 text-green-800' : 'bg-gray-100 text-gray-600'"
                  >{{ s.consumed ? '消費済' : '未消費' }}</span>
                </td>
                <td class="px-4 py-3 text-center">
                  <input
                    type="checkbox"
                    :checked="s.overdue_notify !== false"
                    :disabled="togglingNotifyId === s.id"
                    data-testid="schedule-overdue-notify"
                    aria-label="予定超過を通知"
                    @change="toggleOverdueNotify(s, $event.target as HTMLInputElement)"
                  >
                </td>
                <td class="px-4 py-3 text-center">
                  <div v-if="!s.consumed" class="flex justify-center gap-1">
                    <button class="px-2 py-1 text-blue-600 hover:bg-blue-50 rounded text-xs" @click="startEdit(s)">編集</button>
                    <button
                      v-if="deletingId === s.id"
                      :disabled="isDeleting"
                      class="px-2 py-1 bg-red-600 text-white rounded text-xs hover:bg-red-700 disabled:opacity-50"
                      @click="handleDelete(s.id)"
                    >{{ isDeleting ? '削除中...' : '本当に削除' }}</button>
                    <button v-else class="px-2 py-1 text-red-600 hover:bg-red-50 rounded text-xs" @click="deletingId = s.id">削除</button>
                  </div>
                  <span v-else class="text-gray-400 text-xs">-</span>
                </td>
              </template>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- ページネーション -->
      <div v-if="totalPages > 1" class="flex items-center justify-between px-4 py-3 border-t border-gray-100">
        <p class="text-sm text-gray-500">全 {{ total }} 件中 {{ (page - 1) * perPage + 1 }}-{{ Math.min(page * perPage, total) }} 件</p>
        <div class="flex gap-1">
          <button :disabled="page <= 1" class="px-3 py-1 text-sm rounded border border-gray-300 disabled:opacity-50 hover:bg-gray-50" @click="changePage(page - 1)">前</button>
          <button :disabled="page >= totalPages" class="px-3 py-1 text-sm rounded border border-gray-300 disabled:opacity-50 hover:bg-gray-50" @click="changePage(page + 1)">次</button>
        </div>
      </div>
    </div>

    <!-- 空状態 -->
    <div v-else class="text-center py-8 text-gray-500">スケジュールがありません</div>
  </div>
</template>
