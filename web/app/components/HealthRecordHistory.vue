<script setup lang="ts">
/**
 * 健康基準の「過去の記録」(Refs ippoan/alc-app#983)。乗務員を名前で探して選ぶと、血圧・体温の測定を新しい順に出す。
 * 平時の値があれば差を出し、許容幅を超えた差は赤にする。記録 (全部・選んだ行) から平時の値の候補を作って登録し、
 * 登録済みの値はその場で直せる。自動では登録しない。
 */
import type { ApiEmployee, ApiMeasurement, EmployeeHealthBaseline, UpdateHealthBaseline } from '~/types'
import { createBaseline, getMeasurements, updateBaseline } from '~/utils/api'
import { baselineBody, baselineFromSamples, draftBaseline, type BaselineDraft } from '~/utils/health-baseline-draft'
import { diffText, isOverTolerance } from '~/utils/medical-diffs'
import { formatJst } from '~/utils/cam-clips'

const props = defineProps<{ employees: ApiEmployee[]; baselines: EmployeeHealthBaseline[] }>()
const emit = defineEmits<{ registered: [] }>()

const selectedId = ref('')
const records = ref<ApiMeasurement[]>([])
const isLoading = ref(false)
const error = ref<string | null>(null)
const picked = ref<Set<string>>(new Set())

const sortedEmployees = computed(() => [...props.employees].sort((a, b) => a.name.localeCompare(b.name, 'ja')))
const baseline = computed(() => props.baselines.find(b => b.employee_id === selectedId.value) ?? null)

/** 作る・直すで共用する入力欄。値は空欄 ('' / null) を許す */
type Num = number | '' | null
interface BaselineForm {
  mode: 'create' | 'edit'
  systolic: Num
  diastolic: Num
  temperature: Num
  systolic_tolerance: Num
  diastolic_tolerance: Num
  temperature_tolerance: Num
  /** 候補に使った回数 (記録から作ったときだけ) */
  counts: { bp: number; temp: number } | null
}
const form = ref<BaselineForm | null>(null)
const isSaving = ref(false)

watch(selectedId, async (id) => {
  records.value = []
  error.value = null
  form.value = null
  picked.value = new Set()
  if (!id) return
  isLoading.value = true
  try {
    const res = await getMeasurements({ employee_id: id, per_page: 100 }, 'tenko-monitor')
    records.value = res.measurements
      .filter(m => m.systolic != null || m.diastolic != null || m.temperature != null)
      .sort((a, b) => new Date(b.measured_at).getTime() - new Date(a.measured_at).getTime())
  } catch (e) {
    error.value = e instanceof Error ? e.message : '取得エラー'
  } finally {
    isLoading.value = false
  }
})

const num = (v: Num) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

function togglePick(id: string) {
  const next = new Set(picked.value)
  if (!next.delete(id)) next.add(id)
  picked.value = next
}

/** 候補を入力欄に入れる。登録済みなら直す欄 (候補の無い値は今の値のまま) */
function openWithDraft(d: BaselineDraft) {
  const b = baseline.value
  form.value = b
    ? {
        mode: 'edit',
        systolic: d.systolic ?? b.baseline_systolic,
        diastolic: d.diastolic ?? b.baseline_diastolic,
        temperature: d.temperature ?? b.baseline_temperature,
        systolic_tolerance: b.systolic_tolerance,
        diastolic_tolerance: b.diastolic_tolerance,
        temperature_tolerance: b.temperature_tolerance,
        counts: { bp: d.bpCount, temp: d.tempCount },
      }
    : {
        mode: 'create',
        systolic: d.systolic,
        diastolic: d.diastolic,
        temperature: d.temperature,
        systolic_tolerance: null,
        diastolic_tolerance: null,
        temperature_tolerance: null,
        counts: { bp: d.bpCount, temp: d.tempCount },
      }
}

function draftFromAll() {
  openWithDraft(draftBaseline(records.value, new Date(), 1))
}

function draftFromPicked() {
  openWithDraft(baselineFromSamples(records.value.filter(m => picked.value.has(m.id))))
}

function startEdit() {
  const b = baseline.value!
  form.value = {
    mode: 'edit',
    systolic: b.baseline_systolic,
    diastolic: b.baseline_diastolic,
    temperature: b.baseline_temperature,
    systolic_tolerance: b.systolic_tolerance,
    diastolic_tolerance: b.diastolic_tolerance,
    temperature_tolerance: b.temperature_tolerance,
    counts: null,
  }
}

const formValues = computed(() => {
  const f = form.value!
  return { systolic: num(f.systolic), diastolic: num(f.diastolic), temperature: num(f.temperature) }
})
const canSubmit = computed(() => {
  const v = formValues.value
  return !isSaving.value && (v.systolic != null || v.diastolic != null || v.temperature != null)
})
const hasEmpty = computed(() => {
  const v = formValues.value
  return v.systolic == null || v.diastolic == null || v.temperature == null
})

async function submit() {
  const f = form.value!
  isSaving.value = true
  error.value = null
  try {
    if (f.mode === 'create') {
      await createBaseline(baselineBody(selectedId.value, formValues.value))
    } else {
      // 有効時間はこの画面では送らない (= 変えない)。空欄も送らない
      const body: UpdateHealthBaseline = {}
      const put = (k: Exclude<keyof UpdateHealthBaseline, 'bp_validity_minutes'>, v: Num) => {
        const n = num(v)
        if (n != null) body[k] = n
      }
      put('baseline_systolic', f.systolic)
      put('baseline_diastolic', f.diastolic)
      put('baseline_temperature', f.temperature)
      put('systolic_tolerance', f.systolic_tolerance)
      put('diastolic_tolerance', f.diastolic_tolerance)
      put('temperature_tolerance', f.temperature_tolerance)
      await updateBaseline(selectedId.value, body)
    }
    form.value = null
    picked.value = new Set()
    emit('registered')
  } catch (e) {
    error.value = e instanceof Error ? e.message : '保存エラー'
  } finally {
    isSaving.value = false
  }
}

const val = (v: number | null | undefined) => v ?? '-'

/** 差の欄 (基準値が無い・外した血圧は差を出さない) */
function cell(m: ApiMeasurement, key: 'systolic' | 'diastolic' | 'temperature') {
  const b = baseline.value
  if (!b || (key !== 'temperature' && m.bp_excluded_at)) return { text: '', over: false }
  const base = key === 'systolic' ? b.baseline_systolic : key === 'diastolic' ? b.baseline_diastolic : b.baseline_temperature
  const tol = key === 'systolic' ? b.systolic_tolerance : key === 'diastolic' ? b.diastolic_tolerance : b.temperature_tolerance
  return { text: diffText(m[key], base, key === 'temperature' ? 1 : 0), over: isOverTolerance(m[key], base, tol) }
}
</script>

<template>
  <div>
    <div class="bg-white rounded-xl p-4 shadow-sm mb-4">
      <label class="block text-xs text-gray-500 mb-1">乗務員</label>
      <div class="w-full sm:w-80" data-testid="history-employee">
        <EmployeeSearchSelect v-model="selectedId" :employees="sortedEmployees" placeholder="乗務員を選択 (名前・社員番号で検索)" />
      </div>
      <div v-if="baseline" class="mt-3 flex items-center gap-2 flex-wrap">
        <p class="text-sm text-gray-700" data-testid="history-baseline">
          平時の値: 血圧 {{ baseline.baseline_systolic }}/{{ baseline.baseline_diastolic }} (±{{ baseline.systolic_tolerance }}/±{{ baseline.diastolic_tolerance }})・体温 {{ baseline.baseline_temperature.toFixed(1) }}&#8451; (±{{ baseline.temperature_tolerance.toFixed(1) }})
        </p>
        <button
          v-if="!form"
          data-testid="history-edit"
          class="px-2 py-1 text-blue-600 hover:bg-blue-50 rounded text-xs"
          @click="startEdit"
        >変更</button>
      </div>
      <div v-else-if="selectedId" class="mt-3 flex items-center gap-2 flex-wrap">
        <p class="text-sm text-gray-500" data-testid="history-no-baseline">平時の値は未登録です</p>
        <button
          v-if="!isLoading && !form"
          data-testid="history-draft-all"
          class="px-2 py-1 bg-blue-600 text-white rounded text-xs hover:bg-blue-700"
          @click="draftFromAll"
        >記録から作る</button>
      </div>
      <button
        v-if="picked.size > 0"
        data-testid="history-draft-picked"
        class="mt-3 px-2 py-1 bg-blue-600 text-white rounded text-xs hover:bg-blue-700"
        @click="draftFromPicked"
      >選んだ記録から作る ({{ picked.size }} 件)</button>

      <!-- 作る・直す (共用) -->
      <div v-if="form" class="mt-3 border-t border-gray-100 pt-3" data-testid="history-form">
        <p class="text-xs text-gray-500 mb-2">
          {{ form.mode === 'create' ? '平時の値を登録します。値を確かめて、必要なら直してください。' : '平時の値を直します。' }}
          <span v-if="form.counts" data-testid="history-form-counts">(血圧 {{ form.counts.bp }} 回・体温 {{ form.counts.temp }} 回から)</span>
        </p>
        <div class="grid grid-cols-3 gap-2 sm:w-96">
          <label class="text-xs text-gray-500">最高 (mmHg)
            <input v-model.number="form.systolic" data-testid="history-form-systolic" type="number" class="w-full px-2 py-1 border border-gray-300 rounded text-sm text-right">
          </label>
          <label class="text-xs text-gray-500">最低 (mmHg)
            <input v-model.number="form.diastolic" data-testid="history-form-diastolic" type="number" class="w-full px-2 py-1 border border-gray-300 rounded text-sm text-right">
          </label>
          <label class="text-xs text-gray-500">体温 (&#8451;)
            <input v-model.number="form.temperature" data-testid="history-form-temperature" type="number" step="0.1" class="w-full px-2 py-1 border border-gray-300 rounded text-sm text-right">
          </label>
          <template v-if="form.mode === 'edit'">
            <label class="text-xs text-gray-500">最高 ±
              <input v-model.number="form.systolic_tolerance" data-testid="history-form-systolic-tol" type="number" class="w-full px-2 py-1 border border-gray-300 rounded text-sm text-right">
            </label>
            <label class="text-xs text-gray-500">最低 ±
              <input v-model.number="form.diastolic_tolerance" data-testid="history-form-diastolic-tol" type="number" class="w-full px-2 py-1 border border-gray-300 rounded text-sm text-right">
            </label>
            <label class="text-xs text-gray-500">体温 ±
              <input v-model.number="form.temperature_tolerance" data-testid="history-form-temperature-tol" type="number" step="0.1" class="w-full px-2 py-1 border border-gray-300 rounded text-sm text-right">
            </label>
          </template>
        </div>
        <p v-if="form.mode === 'create' && hasEmpty" class="mt-2 text-xs text-amber-700" data-testid="history-form-default">空の欄は既定値で登録されます</p>
        <div class="mt-2 flex gap-2">
          <button
            data-testid="history-form-submit"
            :disabled="!canSubmit"
            class="px-3 py-1.5 bg-green-600 text-white rounded-lg text-sm hover:bg-green-700 disabled:opacity-50"
            @click="submit"
          >{{ isSaving ? '保存中...' : form.mode === 'create' ? '登録' : '保存' }}</button>
          <button data-testid="history-form-cancel" class="px-3 py-1.5 bg-gray-200 text-gray-700 rounded-lg text-sm hover:bg-gray-300" @click="form = null">取消</button>
        </div>
      </div>
    </div>

    <div v-if="error" class="bg-red-50 text-red-700 p-3 rounded-lg mb-4 text-sm">{{ error }}</div>
    <div v-if="isLoading" class="text-center py-8 text-gray-500">読み込み中...</div>
    <div v-else-if="records.length > 0" class="bg-white rounded-xl shadow-sm overflow-hidden">
      <div class="overflow-x-auto">
        <table class="w-full text-sm">
          <thead class="bg-gray-50 text-gray-600">
            <tr>
              <th class="pl-4 py-3 w-8"><span class="sr-only">選ぶ</span></th>
              <th class="px-4 py-3 text-left font-medium">測定日時</th>
              <th class="px-4 py-3 text-right font-medium">最高</th>
              <th class="px-4 py-3 text-right font-medium">最低</th>
              <th class="px-4 py-3 text-right font-medium">脈拍</th>
              <th class="px-4 py-3 text-right font-medium">体温</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-gray-100">
            <tr v-for="m in records" :key="m.id" data-testid="history-row">
              <td class="pl-4 py-3"><input type="checkbox" data-testid="history-pick" :checked="picked.has(m.id)" @change="togglePick(m.id)"></td>
              <td class="px-4 py-3 text-gray-700">{{ formatJst(m.measured_at) }}</td>
              <td v-for="key in (['systolic', 'diastolic'] as const)" :key="key" class="px-4 py-3 text-right" :class="m.bp_excluded_at ? 'text-gray-400' : 'text-gray-700'" :data-testid="`history-${key}`">
                {{ val(m[key]) }}
                <span v-if="cell(m, key).text" class="text-xs ml-0.5" :class="cell(m, key).over ? 'text-red-600 font-bold' : 'text-gray-400'">{{ cell(m, key).text }}</span>
              </td>
              <td class="px-4 py-3 text-right" :class="m.bp_excluded_at ? 'text-gray-400' : 'text-gray-700'">
                {{ val(m.pulse) }}
                <span v-if="m.bp_excluded_at" class="text-xs ml-1 px-1 rounded bg-gray-100" data-testid="history-excluded">外した</span>
              </td>
              <td class="px-4 py-3 text-right text-gray-700" data-testid="history-temperature">
                {{ m.temperature != null ? m.temperature.toFixed(1) : '-' }}
                <span v-if="cell(m, 'temperature').text" class="text-xs ml-0.5" :class="cell(m, 'temperature').over ? 'text-red-600 font-bold' : 'text-gray-400'">{{ cell(m, 'temperature').text }}</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
    <div v-else-if="selectedId && !error" class="text-center py-8 text-gray-500" data-testid="history-empty">血圧・体温の記録がありません</div>
  </div>
</template>
