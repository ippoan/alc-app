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
import { toCsv, saveCsv } from '~/utils/csv'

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
      .filter(hasVitals)
      .sort((a, b) => new Date(b.measured_at).getTime() - new Date(a.measured_at).getTime())
  } catch (e) {
    error.value = e instanceof Error ? e.message : '取得エラー'
  } finally {
    isLoading.value = false
  }
})

/** 血圧か体温のある測定 (アルコールだけの測定は出さない) */
function hasVitals(m: ApiMeasurement) {
  return m.systolic != null || m.diastolic != null || m.temperature != null
}

const num = (v: Num) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

function togglePick(id: string) {
  const next = new Set(picked.value)
  if (!next.delete(id)) next.add(id)
  picked.value = next
}

/**
 * 候補を入力欄に入れる。登録済みなら直す欄 (候補の無い値は今の値のまま)。
 * 許容幅は登録済みでも今の値を写さず、使った記録の最大・最小が収まる幅を入れる (Refs ippoan/alc-app#983)
 */
function openWithDraft(d: BaselineDraft) {
  const b = baseline.value
  form.value = {
    mode: b ? 'edit' : 'create',
    systolic: d.systolic ?? b?.baseline_systolic ?? null,
    diastolic: d.diastolic ?? b?.baseline_diastolic ?? null,
    temperature: d.temperature ?? b?.baseline_temperature ?? null,
    systolic_tolerance: d.systolic_tolerance,
    diastolic_tolerance: d.diastolic_tolerance,
    temperature_tolerance: d.temperature_tolerance,
    counts: { bp: d.bpCount, temp: d.tempCount },
  }
}

/**
 * 候補に使う形にする。点呼に写した測定台の血圧は血圧・脈拍を外す (元の測定台の行で 1 回だけ数える。
 * 点呼のたびに同じ値を数えない — Refs yhonda-ohishi-alc/alc-app#676)。体温はそのまま使う
 */
const forDraft = (ms: ApiMeasurement[]) =>
  ms.map(m => (isCopiedBp(m) ? { ...m, systolic: null, diastolic: null, pulse: null } : m))

function draftFromAll() {
  openWithDraft(draftBaseline(forDraft(records.value), new Date(), 1))
}

function draftFromPicked() {
  openWithDraft(baselineFromSamples(forDraft(records.value.filter(m => picked.value.has(m.id)))))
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
      await createBaseline(baselineBody(selectedId.value, formValues.value, {
        systolic_tolerance: num(f.systolic_tolerance),
        diastolic_tolerance: num(f.diastolic_tolerance),
        temperature_tolerance: num(f.temperature_tolerance),
      }))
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

type VitalKey = 'systolic' | 'diastolic' | 'temperature'
const VITAL_KEYS: VitalKey[] = ['systolic', 'diastolic', 'temperature']
const baseOf = (b: EmployeeHealthBaseline, key: VitalKey) =>
  key === 'systolic' ? b.baseline_systolic : key === 'diastolic' ? b.baseline_diastolic : b.baseline_temperature

/**
 * 点呼に写した測定台の血圧 (事前測定) か (Refs yhonda-ohishi-alc/alc-app#676)。点呼記録 CSV の bp_source と同じ考え方:
 * bp_measured_at があり、その測定の時刻 (medical_measured_at) と違えば写した血圧。画面と CSV で共用
 */
const hasBp = (m: ApiMeasurement) => m.systolic != null || m.diastolic != null
function isCopiedBp(m: ApiMeasurement) {
  if (!m.bp_measured_at || !hasBp(m)) return false
  return !m.medical_measured_at || Date.parse(m.bp_measured_at) !== Date.parse(m.medical_measured_at)
}

/** 血圧の測り方と測定日時 (日本時間)。血圧が無ければ空。画面と CSV で共用 */
function bpSource(m: ApiMeasurement) {
  if (!hasBp(m)) return { method: '', at: '' }
  return isCopiedBp(m)
    ? { method: '測定台で事前測定', at: formatJst(m.bp_measured_at) }
    : { method: 'その場で測定', at: formatJst(m.medical_measured_at ?? m.measured_at) }
}

/** 画面・CSV に出す値 (写した血圧の血圧・脈拍は出さない) */
const shown = (m: ApiMeasurement, key: VitalKey | 'pulse') =>
  key !== 'temperature' && isCopiedBp(m) ? null : m[key]

/** 差の欄 (基準値が無い・外した血圧・写した血圧は差を出さない)。画面と CSV で共用 */
function cellFor(m: ApiMeasurement, b: EmployeeHealthBaseline | null, key: VitalKey) {
  if (!b || (key !== 'temperature' && (m.bp_excluded_at || isCopiedBp(m)))) return { text: '', over: false }
  const base = baseOf(b, key)
  const tol = key === 'systolic' ? b.systolic_tolerance : key === 'diastolic' ? b.diastolic_tolerance : b.temperature_tolerance
  return { text: diffText(m[key], base, key === 'temperature' ? 1 : 0), over: isOverTolerance(m[key], base, tol) }
}
const cell = (m: ApiMeasurement, key: VitalKey) => cellFor(m, baseline.value, key)

// CSV (Refs yhonda-ohishi-alc/alc-app#676。1 行 = 1 測定。測定値・平時の値・差。1 人分と全員分で同じ列)
const CSV_HEADER = ['社員番号', '氏名', '測定日時', '最高血圧', '最高血圧の平時', '最高血圧の差', '最低血圧', '最低血圧の平時', '最低血圧の差', '脈拍', '体温', '体温の平時', '体温の差', '許容幅外', '外した', '血圧の測り方', '血圧の測定日時']
/** 日本時間の今日から days 日前の `YYYY-MM-DD` */
const jstDate = (daysAgo = 0) => formatJst(new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString()).slice(0, 10)

function csvRows(ms: ApiMeasurement[]) {
  const emps = new Map(props.employees.map(e => [e.id, e]))
  const bases = new Map(props.baselines.map(b => [b.employee_id, b]))
  return ms.map((m) => {
    const b = bases.get(m.employee_id) ?? null
    const e = emps.get(m.employee_id)
    const cells = VITAL_KEYS.map(k => cellFor(m, b, k))
    const copied = isCopiedBp(m)
    const src = bpSource(m)
    /** 測定値・平時の値・差 (写した血圧は 3 つとも空) */
    const vital = (i: number) => {
      const k = VITAL_KEYS[i]!
      if (copied && k !== 'temperature') return ['', '', '']
      return [m[k], b ? baseOf(b, k) : '', cells[i]!.text]
    }
    return [
      e?.code, e?.name, formatJst(m.measured_at),
      ...vital(0), ...vital(1), copied ? '' : m.pulse, ...vital(2),
      cells.some(c => c.over) ? 'あり' : '',
      m.bp_excluded_at ? '外した' : '',
      src.method, src.at,
    ]
  })
}

function downloadCsv() {
  const e = props.employees.find(x => x.id === selectedId.value)
  saveCsv(toCsv([CSV_HEADER, ...csvRows(records.value)]), `血圧体温_${e?.code || e?.name}_${jstDate()}.csv`)
}

/** 全員分の CSV (期間は日本時間の日付。ページを進めて全部取る。多すぎたら途中まで) */
const MAX_PAGES = 50
const PER_PAGE = 100
const allFrom = ref(jstDate(30))
const allTo = ref(jstDate())
const allLoading = ref(false)
const allError = ref<string | null>(null)
const allTruncated = ref(false)

async function downloadAllCsv() {
  allLoading.value = true
  allError.value = null
  allTruncated.value = false
  try {
    const ms: ApiMeasurement[] = []
    for (let page = 1; ; page++) {
      const res = await getMeasurements({
        date_from: `${allFrom.value}T00:00:00+09:00`,
        date_to: `${allTo.value}T23:59:59+09:00`,
        page,
        per_page: PER_PAGE,
      }, 'tenko-monitor')
      ms.push(...res.measurements)
      if (res.measurements.length === 0 || page * PER_PAGE >= res.total) break
      if (page >= MAX_PAGES) {
        allTruncated.value = true
        break
      }
    }
    // 運転者ごと (社員番号の順)、その中は古い順
    const codeOf = new Map(props.employees.map(e => [e.id, e.code || e.name]))
    const key = (m: ApiMeasurement) => codeOf.get(m.employee_id) ?? m.employee_id
    const rows = ms.filter(hasVitals).sort((a, b) =>
      key(a).localeCompare(key(b), 'ja', { numeric: true }) || new Date(a.measured_at).getTime() - new Date(b.measured_at).getTime())
    saveCsv(toCsv([CSV_HEADER, ...csvRows(rows)]), `血圧体温_全員_${allFrom.value}_${allTo.value}.csv`)
  } catch (e) {
    allError.value = e instanceof Error ? e.message : '取得エラー'
  } finally {
    allLoading.value = false
  }
}
</script>

<template>
  <div>
    <div class="bg-white rounded-xl p-4 shadow-sm mb-4">
      <label class="block text-xs text-gray-500 mb-1">乗務員</label>
      <div class="flex items-center gap-2 flex-wrap">
        <div class="w-full sm:w-80" data-testid="history-employee">
          <EmployeeSearchSelect v-model="selectedId" :employees="sortedEmployees" placeholder="乗務員を選択 (名前・社員番号で検索)" />
        </div>
        <button
          data-testid="history-csv"
          :disabled="!selectedId || isLoading || records.length === 0"
          class="px-3 py-1.5 border border-gray-300 text-gray-700 rounded-lg text-sm hover:bg-gray-50 transition-colors disabled:opacity-50"
          @click="downloadCsv"
        >この乗務員の CSV</button>
      </div>
      <div class="mt-3 flex items-end gap-2 flex-wrap border-t border-gray-100 pt-3" data-testid="history-all">
        <label class="text-xs text-gray-500">全員分の期間 (開始)
          <input v-model="allFrom" data-testid="history-all-from" type="date" class="block px-2 py-1 border border-gray-300 rounded text-sm">
        </label>
        <label class="text-xs text-gray-500">(終了)
          <input v-model="allTo" data-testid="history-all-to" type="date" class="block px-2 py-1 border border-gray-300 rounded text-sm">
        </label>
        <button
          data-testid="history-all-csv"
          :disabled="allLoading || !allFrom || !allTo || allFrom > allTo"
          class="px-3 py-1.5 border border-gray-300 text-gray-700 rounded-lg text-sm hover:bg-gray-50 transition-colors disabled:opacity-50"
          @click="downloadAllCsv"
        >{{ allLoading ? '取得中...' : '全員分の CSV' }}</button>
        <p v-if="allTruncated" class="text-xs text-red-600" data-testid="history-all-truncated">件数が多いため途中までです</p>
        <p v-if="allError" class="text-xs text-red-600" data-testid="history-all-error">{{ allError }}</p>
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
          <label class="text-xs text-gray-500">最高 ±
            <input v-model.number="form.systolic_tolerance" data-testid="history-form-systolic-tol" type="number" class="w-full px-2 py-1 border border-gray-300 rounded text-sm text-right">
          </label>
          <label class="text-xs text-gray-500">最低 ±
            <input v-model.number="form.diastolic_tolerance" data-testid="history-form-diastolic-tol" type="number" class="w-full px-2 py-1 border border-gray-300 rounded text-sm text-right">
          </label>
          <label class="text-xs text-gray-500">体温 ±
            <input v-model.number="form.temperature_tolerance" data-testid="history-form-temperature-tol" type="number" step="0.1" class="w-full px-2 py-1 border border-gray-300 rounded text-sm text-right">
          </label>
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
              <th class="px-4 py-3 text-left font-medium">血圧の測り方</th>
              <th class="px-4 py-3 text-left font-medium">血圧の測定日時</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-gray-100">
            <tr v-for="m in records" :key="m.id" data-testid="history-row">
              <td class="pl-4 py-3"><input type="checkbox" data-testid="history-pick" :checked="picked.has(m.id)" @change="togglePick(m.id)"></td>
              <td class="px-4 py-3 text-gray-700">{{ formatJst(m.measured_at) }}</td>
              <td v-for="key in (['systolic', 'diastolic'] as const)" :key="key" class="px-4 py-3 text-right" :class="m.bp_excluded_at ? 'text-gray-400' : 'text-gray-700'" :data-testid="`history-${key}`">
                {{ val(shown(m, key)) }}
                <span v-if="cell(m, key).text" class="text-xs ml-0.5" :class="cell(m, key).over ? 'text-red-600 font-bold' : 'text-gray-400'">{{ cell(m, key).text }}</span>
              </td>
              <td class="px-4 py-3 text-right" :class="m.bp_excluded_at ? 'text-gray-400' : 'text-gray-700'">
                {{ val(shown(m, 'pulse')) }}
                <span v-if="m.bp_excluded_at" class="text-xs ml-1 px-1 rounded bg-gray-100" data-testid="history-excluded">外した</span>
              </td>
              <td class="px-4 py-3 text-right text-gray-700" data-testid="history-temperature">
                {{ m.temperature != null ? m.temperature.toFixed(1) : '-' }}
                <span v-if="cell(m, 'temperature').text" class="text-xs ml-0.5" :class="cell(m, 'temperature').over ? 'text-red-600 font-bold' : 'text-gray-400'">{{ cell(m, 'temperature').text }}</span>
              </td>
              <td class="px-4 py-3 text-gray-700 whitespace-nowrap" data-testid="history-bp-method">{{ bpSource(m).method }}</td>
              <td class="px-4 py-3 text-gray-700 whitespace-nowrap" data-testid="history-bp-at">{{ bpSource(m).at }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
    <div v-else-if="selectedId && !error" class="text-center py-8 text-gray-500" data-testid="history-empty">血圧・体温の記録がありません</div>
  </div>
</template>
