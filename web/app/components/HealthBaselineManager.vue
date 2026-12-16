<script setup lang="ts">
import type { EmployeeHealthBaseline, CreateHealthBaseline, UpdateHealthBaseline, ApiEmployee } from '~/types'
import { listBaselines, createBaseline, updateBaseline, deleteBaseline, getEmployees, getMeasurements } from '~/utils/api'
import type { LatestBp } from '~/utils/health-baseline-draft'
import {
  DEFAULT_TOLERANCES, DRAFT_WINDOW_DAYS, latestBpLabel, latestBpOf, latestBpOutOfBaseline, latestBpWarningTitle,
} from '~/utils/health-baseline-draft'
import { toCsv, saveCsv } from '~/utils/csv'

const baselines = ref<EmployeeHealthBaseline[]>([])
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
function employeeName(id: string) {
  return employeeMap.value[id] || id.slice(0, 8)
}

// 在籍者 (退職日が空)
const activeEmployees = computed(() => employees.value.filter(e => !e.retire_date))

// 未登録従業員 (在籍者のうち基準値の行が無い人)
const unregisteredEmployees = computed(() => {
  const registered = new Set(baselines.value.map(b => b.employee_id))
  return activeEmployees.value.filter(e => !registered.has(e.id))
})

// 小タブ (Refs ippoan/alc-app#983)
type SubTab = 'registered' | 'draft' | 'history'
const subTab = ref<SubTab>('registered')
const subTabs: { key: SubTab; label: string }[] = [
  { key: 'registered', label: '登録済み' },
  { key: 'draft', label: '未登録 (自動で作る)' },
  { key: 'history', label: '過去の記録' },
]

async function fetchData() {
  isLoading.value = true
  error.value = null
  try {
    baselines.value = await listBaselines('tenko-monitor')
    void loadLatestBps(baselines.value.map(b => b.employee_id))
  } catch (e) {
    error.value = e instanceof Error ? e.message : '取得エラー'
  } finally {
    isLoading.value = false
  }
}

/**
 * 最新の血圧 (Refs yhonda-ohishi-alc/alc-app#676)。基準の行の人ごとに直近 {@link DRAFT_WINDOW_DAYS} 日の 1 ページ目
 * (新しい順) を取り、最初の使える血圧を最新とする。null = 最新なし (取れなかったときも)。基準に入らなければ警告するが登録は止めない
 */
const LATEST_BP_CONCURRENCY = 4
const latestBps = ref<Record<string, LatestBp | null>>({})

async function fetchLatestBp(employeeId: string): Promise<LatestBp | null> {
  try {
    const dateFrom = new Date(Date.now() - DRAFT_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString()
    const res = await getMeasurements({ employee_id: employeeId, date_from: dateFrom, per_page: 100 }, 'tenko-monitor')
    return latestBpOf(res.measurements)
  } catch {
    return null
  }
}

async function loadLatestBps(ids: string[]) {
  const queue = [...ids]
  const worker = async () => {
    for (let id = queue.shift(); id; id = queue.shift()) {
      const latest = await fetchLatestBp(id)
      latestBps.value = { ...latestBps.value, [id]: latest }
    }
  }
  await Promise.all(Array.from({ length: LATEST_BP_CONCURRENCY }, worker))
}

/**
 * 血圧の有効時間の選び方 (Refs ippoan/alc-app#676)。当日中 (日本時間。既定) か分。体温の有効時間 (分) とは別。
 * サーバーの `bp_validity_minutes` は null = 当日中、数 = 分
 */
type BpMode = 'same_day' | 'minutes'
const DEFAULT_BP_MINUTES = 30
function bpModeOf(v: number | null | undefined): BpMode {
  return v == null ? 'same_day' : 'minutes'
}
function bpValue(mode: BpMode, minutes: number): number | null {
  return mode === 'same_day' ? null : minutes
}
function bpLabel(v: number | null | undefined): string {
  return v == null ? '当日中' : `${v} 分`
}
const newBpMode = ref<BpMode>('same_day')
const newBpMinutes = ref(DEFAULT_BP_MINUTES)
const editBpMode = ref<BpMode>('same_day')
const editBpMinutes = ref(DEFAULT_BP_MINUTES)

// 新規作成フォーム
const showForm = ref(false)
const isSaving = ref(false)
const newForm = ref<CreateHealthBaseline>({
  employee_id: '',
  baseline_systolic: 120,
  baseline_diastolic: 80,
  baseline_temperature: 36.5,
  ...DEFAULT_TOLERANCES,
  measurement_validity_minutes: 30,
})

function resetForm() {
  newForm.value = {
    employee_id: '',
    baseline_systolic: 120,
    baseline_diastolic: 80,
    baseline_temperature: 36.5,
    ...DEFAULT_TOLERANCES,
    measurement_validity_minutes: 30,
  }
  newBpMode.value = 'same_day'
  newBpMinutes.value = DEFAULT_BP_MINUTES
}

// 新規作成: 乗務員を選んだらその人の最新の血圧を 1 回取る
const newLatestBp = ref<LatestBp | null>(null)
watch(() => newForm.value.employee_id, async (id) => {
  newLatestBp.value = null
  if (!id) return
  const latest = await fetchLatestBp(id)
  if (newForm.value.employee_id === id) newLatestBp.value = latest
})
const newBpWarning = computed(() => latestBpOutOfBaseline(newLatestBp.value, newForm.value))

async function handleCreate() {
  if (!newForm.value.employee_id) return
  isSaving.value = true
  error.value = null
  try {
    await createBaseline({ ...newForm.value, bp_validity_minutes: bpValue(newBpMode.value, newBpMinutes.value) })
    resetForm()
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
const isUpdating = ref(false)
const editForm = ref<UpdateHealthBaseline>({})

function startEdit(b: EmployeeHealthBaseline) {
  editingId.value = b.employee_id
  editForm.value = {
    baseline_systolic: b.baseline_systolic,
    baseline_diastolic: b.baseline_diastolic,
    baseline_temperature: b.baseline_temperature,
    systolic_tolerance: b.systolic_tolerance,
    diastolic_tolerance: b.diastolic_tolerance,
    temperature_tolerance: b.temperature_tolerance,
    measurement_validity_minutes: b.measurement_validity_minutes,
  }
  editBpMode.value = bpModeOf(b.bp_validity_minutes)
  editBpMinutes.value = b.bp_validity_minutes ?? DEFAULT_BP_MINUTES
  deletingId.value = null
}

function cancelEdit() { editingId.value = null }

// 編集中の行は一覧で取った最新の血圧を、入力中の値で判定する
const editLatestBp = computed(() => (editingId.value ? latestBps.value[editingId.value] : null))
const editBpWarning = computed(() => latestBpOutOfBaseline(editLatestBp.value, editForm.value))

/** 一覧の行 (保存済みの値) が最新の血圧で警告か */
function rowBpWarning(b: EmployeeHealthBaseline): boolean {
  return latestBpOutOfBaseline(latestBps.value[b.employee_id], b)
}

async function handleUpdate() {
  if (!editingId.value) return
  isUpdating.value = true
  error.value = null
  try {
    await updateBaseline(editingId.value, { ...editForm.value, bp_validity_minutes: bpValue(editBpMode.value, editBpMinutes.value) })
    editingId.value = null
    await fetchData()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '更新エラー'
  } finally {
    isUpdating.value = false
  }
}

// 削除
const deletingId = ref<string | null>(null)
const isDeleting = ref(false)

async function handleDelete(employeeId: string) {
  isDeleting.value = true
  error.value = null
  try {
    await deleteBaseline(employeeId)
    deletingId.value = null
    await fetchData()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '削除エラー'
  } finally {
    isDeleting.value = false
  }
}

// CSV (Refs yhonda-ohishi-alc/alc-app#676。1 行 = 1 運転者。画面にある基準値と従業員一覧から組み立てる)
const CSV_HEADER = ['社員番号', '氏名', '最高血圧 基準', '最高血圧 許容幅', '最低血圧 基準', '最低血圧 許容幅', '体温 基準', '体温 許容幅', '体温の有効時間 (分)', '血圧の有効時間', '更新日時']
/** 日本時間の `YYYY-MM-DD HH:MM:SS` */
function jstDateTime(iso: string): string {
  return new Date(iso).toLocaleString('sv-SE', { timeZone: 'Asia/Tokyo' })
}
function downloadCsv() {
  const codeMap = Object.fromEntries(employees.value.map(e => [e.id, e.code]))
  const rows = baselines.value.map(b => [
    codeMap[b.employee_id],
    employeeName(b.employee_id),
    b.baseline_systolic, b.systolic_tolerance,
    b.baseline_diastolic, b.diastolic_tolerance,
    b.baseline_temperature, b.temperature_tolerance,
    b.measurement_validity_minutes,
    bpLabel(b.bp_validity_minutes),
    jstDateTime(b.updated_at),
  ])
  saveCsv(toCsv([CSV_HEADER, ...rows]), `健康基準_${jstDateTime(new Date().toISOString()).slice(0, 10)}.csv`)
}

onMounted(() => { loadEmployees(); fetchData() })
</script>

<template>
  <div>
    <!-- 小タブ -->
    <div class="flex gap-1 mb-4 border-b border-gray-200">
      <button
        v-for="t in subTabs"
        :key="t.key"
        :data-testid="`baseline-subtab-${t.key}`"
        class="px-3 py-2 text-sm -mb-px border-b-2 transition-colors"
        :class="subTab === t.key ? 'border-blue-600 text-blue-700 font-medium' : 'border-transparent text-gray-500 hover:text-gray-700'"
        @click="subTab = t.key"
      >{{ t.label }}<template v-if="t.key === 'draft'"> ({{ unregisteredEmployees.length }})</template></button>
    </div>

    <HealthBaselineDraft v-if="subTab === 'draft'" :employees="unregisteredEmployees" @registered="fetchData" />
    <HealthRecordHistory v-else-if="subTab === 'history'" :employees="activeEmployees" :baselines="baselines" @registered="fetchData" />

    <div v-else>
    <!-- ヘッダ -->
    <div class="bg-white rounded-xl p-4 shadow-sm mb-4">
      <div class="flex items-center justify-between">
        <p class="text-sm text-gray-600">
          登録数: <strong class="text-gray-800">{{ baselines.length }}</strong>
        </p>
        <div class="flex gap-2">
          <button
            class="px-3 py-1.5 bg-green-600 text-white rounded-lg text-sm hover:bg-green-700 transition-colors"
            @click="showForm = !showForm; if (showForm) resetForm()"
          >{{ showForm ? '閉じる' : '+ 新規作成' }}</button>
          <button data-testid="baseline-csv" :disabled="baselines.length === 0" class="px-3 py-1.5 border border-gray-300 text-gray-700 rounded-lg text-sm hover:bg-gray-50 transition-colors disabled:opacity-50" @click="downloadCsv">CSV</button>
          <button class="px-3 py-1.5 bg-blue-600 text-white rounded-lg text-sm hover:bg-blue-700 transition-colors" @click="fetchData">更新</button>
        </div>
      </div>
    </div>

    <!-- 新規作成フォーム -->
    <div v-if="showForm" class="bg-white rounded-xl p-4 shadow-sm mb-4">
      <h3 class="text-sm font-medium text-gray-700 mb-3">健康基準値を登録</h3>
      <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div>
          <label class="block text-xs text-gray-500 mb-1">乗務員</label>
          <EmployeeSearchSelect v-model="newForm.employee_id" :employees="unregisteredEmployees" placeholder="乗務員を選択 (名前・社員番号で検索)" />
        </div>
        <div>
          <label class="block text-xs text-gray-500 mb-1">収縮期 (mmHg)</label>
          <input v-model.number="newForm.baseline_systolic" type="number" class="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm">
        </div>
        <div>
          <label class="block text-xs text-gray-500 mb-1">拡張期 (mmHg)</label>
          <input v-model.number="newForm.baseline_diastolic" type="number" class="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm">
        </div>
        <div>
          <label class="block text-xs text-gray-500 mb-1">体温 (&#8451;)</label>
          <input v-model.number="newForm.baseline_temperature" type="number" step="0.1" class="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm">
        </div>
        <div>
          <label class="block text-xs text-gray-500 mb-1">収縮期 tolerance</label>
          <input v-model.number="newForm.systolic_tolerance" type="number" class="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm">
        </div>
        <div>
          <label class="block text-xs text-gray-500 mb-1">拡張期 tolerance</label>
          <input v-model.number="newForm.diastolic_tolerance" type="number" class="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm">
        </div>
        <div>
          <label class="block text-xs text-gray-500 mb-1">体温 tolerance</label>
          <input v-model.number="newForm.temperature_tolerance" type="number" step="0.1" class="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm">
        </div>
        <div>
          <label class="block text-xs text-gray-500 mb-1">体温の有効時間 (分)</label>
          <input v-model.number="newForm.measurement_validity_minutes" type="number" class="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm">
        </div>
        <div>
          <label class="block text-xs text-gray-500 mb-1">血圧の有効時間</label>
          <div class="flex gap-2">
            <select v-model="newBpMode" data-testid="new-bp-mode" class="px-2 py-2 border border-gray-300 rounded-lg text-sm">
              <option value="same_day">当日中</option>
              <option value="minutes">分で決める</option>
            </select>
            <input v-if="newBpMode === 'minutes'" v-model.number="newBpMinutes" data-testid="new-bp-minutes" type="number" min="1" class="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm">
          </div>
        </div>
      </div>
      <p v-if="newBpWarning && newLatestBp" data-testid="new-bp-warning" class="mt-3 px-3 py-2 bg-yellow-50 text-amber-700 rounded-lg text-sm">
        最新の血圧 {{ latestBpLabel(newLatestBp) }} はこの基準に入りません。このまま登録できます
      </p>
      <button
        :disabled="!newForm.employee_id || isSaving"
        class="mt-3 px-4 py-2 bg-green-600 text-white rounded-lg text-sm hover:bg-green-700 transition-colors disabled:opacity-50"
        @click="handleCreate"
      >{{ isSaving ? '登録中...' : '登録' }}</button>
    </div>

    <!-- エラー -->
    <div v-if="error" class="bg-red-50 text-red-700 p-3 rounded-lg mb-4 text-sm">{{ error }}</div>

    <!-- ローディング -->
    <div v-if="isLoading" class="text-center py-8 text-gray-500">読み込み中...</div>

    <!-- テーブル -->
    <div v-else-if="baselines.length > 0" class="bg-white rounded-xl shadow-sm overflow-hidden">
      <div class="overflow-x-auto">
        <table class="w-full text-sm">
          <thead class="bg-gray-50 text-gray-600">
            <tr>
              <th class="px-4 py-3 text-left font-medium">乗務員</th>
              <th class="px-4 py-3 text-right font-medium">収縮期</th>
              <th class="px-4 py-3 text-right font-medium">拡張期</th>
              <th class="px-4 py-3 text-right font-medium">体温</th>
              <th class="px-4 py-3 text-right font-medium">収縮期±</th>
              <th class="px-4 py-3 text-right font-medium">拡張期±</th>
              <th class="px-4 py-3 text-right font-medium">体温±</th>
              <th class="px-4 py-3 text-right font-medium">体温の有効(分)</th>
              <th class="px-4 py-3 text-right font-medium">血圧の有効</th>
              <th class="px-4 py-3 text-right font-medium">最新の血圧</th>
              <th class="px-4 py-3 text-center font-medium">操作</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-gray-100">
            <template v-for="b in baselines" :key="b.id">
            <tr
              data-testid="baseline-row"
              :class="(editingId === b.employee_id ? editBpWarning : rowBpWarning(b)) ? 'bg-yellow-50' : 'hover:bg-gray-50'"
            >
              <!-- 編集モード -->
              <template v-if="editingId === b.employee_id">
                <td class="px-4 py-3 text-gray-700 font-medium">{{ employeeName(b.employee_id) }}</td>
                <td class="px-4 py-3"><input v-model.number="editForm.baseline_systolic" type="number" class="w-full px-2 py-1 border border-gray-300 rounded text-sm text-right"></td>
                <td class="px-4 py-3"><input v-model.number="editForm.baseline_diastolic" type="number" class="w-full px-2 py-1 border border-gray-300 rounded text-sm text-right"></td>
                <td class="px-4 py-3"><input v-model.number="editForm.baseline_temperature" type="number" step="0.1" class="w-full px-2 py-1 border border-gray-300 rounded text-sm text-right"></td>
                <td class="px-4 py-3"><input v-model.number="editForm.systolic_tolerance" type="number" class="w-full px-2 py-1 border border-gray-300 rounded text-sm text-right"></td>
                <td class="px-4 py-3"><input v-model.number="editForm.diastolic_tolerance" type="number" class="w-full px-2 py-1 border border-gray-300 rounded text-sm text-right"></td>
                <td class="px-4 py-3"><input v-model.number="editForm.temperature_tolerance" type="number" step="0.1" class="w-full px-2 py-1 border border-gray-300 rounded text-sm text-right"></td>
                <td class="px-4 py-3"><input v-model.number="editForm.measurement_validity_minutes" type="number" class="w-full px-2 py-1 border border-gray-300 rounded text-sm text-right"></td>
                <td class="px-4 py-3">
                  <div class="flex gap-1">
                    <select v-model="editBpMode" data-testid="edit-bp-mode" class="px-1 py-1 border border-gray-300 rounded text-sm">
                      <option value="same_day">当日中</option>
                      <option value="minutes">分</option>
                    </select>
                    <input v-if="editBpMode === 'minutes'" v-model.number="editBpMinutes" data-testid="edit-bp-minutes" type="number" min="1" class="w-20 px-2 py-1 border border-gray-300 rounded text-sm text-right">
                  </div>
                </td>
                <td class="px-4 py-3 text-right whitespace-nowrap" :class="editBpWarning ? 'text-amber-700 font-medium' : 'text-gray-500'">{{ latestBpLabel(editLatestBp) }}</td>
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
                <td class="px-4 py-3 text-gray-700 font-medium">{{ employeeName(b.employee_id) }}</td>
                <td class="px-4 py-3 text-right text-gray-700">{{ b.baseline_systolic }}</td>
                <td class="px-4 py-3 text-right text-gray-700">{{ b.baseline_diastolic }}</td>
                <td class="px-4 py-3 text-right text-gray-700">{{ b.baseline_temperature.toFixed(1) }}</td>
                <td class="px-4 py-3 text-right text-gray-500">{{ b.systolic_tolerance }}</td>
                <td class="px-4 py-3 text-right text-gray-500">{{ b.diastolic_tolerance }}</td>
                <td class="px-4 py-3 text-right text-gray-500">{{ b.temperature_tolerance.toFixed(1) }}</td>
                <td class="px-4 py-3 text-right text-gray-500">{{ b.measurement_validity_minutes }}</td>
                <td class="px-4 py-3 text-right text-gray-500" data-testid="bp-validity">{{ bpLabel(b.bp_validity_minutes) }}</td>
                <td
                  data-testid="latest-bp"
                  class="px-4 py-3 text-right whitespace-nowrap"
                  :class="rowBpWarning(b) ? 'text-amber-700 font-medium' : 'text-gray-500'"
                  :title="rowBpWarning(b) ? latestBpWarningTitle(latestBps[b.employee_id]!, b) : undefined"
                >{{ latestBpLabel(latestBps[b.employee_id]) }}</td>
                <td class="px-4 py-3 text-center">
                  <div class="flex justify-center gap-1">
                    <button class="px-2 py-1 text-blue-600 hover:bg-blue-50 rounded text-xs" @click="startEdit(b)">編集</button>
                    <button
                      v-if="deletingId === b.employee_id"
                      :disabled="isDeleting"
                      class="px-2 py-1 bg-red-600 text-white rounded text-xs hover:bg-red-700 disabled:opacity-50"
                      @click="handleDelete(b.employee_id)"
                    >{{ isDeleting ? '削除中...' : '本当に削除' }}</button>
                    <button v-else class="px-2 py-1 text-red-600 hover:bg-red-50 rounded text-xs" @click="deletingId = b.employee_id">削除</button>
                  </div>
                </td>
              </template>
            </tr>
            <tr v-if="editingId === b.employee_id && editBpWarning && editLatestBp" class="bg-yellow-50">
              <td colspan="11" data-testid="edit-bp-warning" class="px-4 py-2 text-sm text-amber-700">
                最新の血圧 {{ latestBpLabel(editLatestBp) }} はこの基準に入りません。このまま登録できます
              </td>
            </tr>
            </template>
          </tbody>
        </table>
      </div>
    </div>

    <!-- 空状態 -->
    <div v-else class="text-center py-8 text-gray-500">健康基準値が登録されていません</div>
    </div>
  </div>
</template>
