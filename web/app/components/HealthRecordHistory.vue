<script setup lang="ts">
/**
 * 健康基準の「過去の記録」(Refs ippoan/alc-app#983)。乗務員を選ぶと、血圧・体温の測定を新しい順に出す。
 * 平時の値があれば差を出し、許容幅を超えた差は赤にする。
 */
import type { ApiEmployee, ApiMeasurement, EmployeeHealthBaseline } from '~/types'
import { getMeasurements } from '~/utils/api'
import { diffText, isOverTolerance } from '~/utils/medical-diffs'
import { formatJst } from '~/utils/cam-clips'

const props = defineProps<{ employees: ApiEmployee[]; baselines: EmployeeHealthBaseline[] }>()

const selectedId = ref('')
const records = ref<ApiMeasurement[]>([])
const isLoading = ref(false)
const error = ref<string | null>(null)

const sortedEmployees = computed(() => [...props.employees].sort((a, b) => a.name.localeCompare(b.name, 'ja')))
const baseline = computed(() => props.baselines.find(b => b.employee_id === selectedId.value) ?? null)

watch(selectedId, async (id) => {
  records.value = []
  error.value = null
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
      <select v-model="selectedId" data-testid="history-employee" class="w-full sm:w-80 px-3 py-2 border border-gray-300 rounded-lg text-sm">
        <option value="">乗務員を選択</option>
        <option v-for="e in sortedEmployees" :key="e.id" :value="e.id">{{ e.name }}</option>
      </select>
      <p v-if="baseline" class="mt-3 text-sm text-gray-700" data-testid="history-baseline">
        平時の値: 血圧 {{ baseline.baseline_systolic }}/{{ baseline.baseline_diastolic }} (±{{ baseline.systolic_tolerance }}/±{{ baseline.diastolic_tolerance }})・体温 {{ baseline.baseline_temperature.toFixed(1) }}&#8451; (±{{ baseline.temperature_tolerance.toFixed(1) }})
      </p>
      <p v-else-if="selectedId" class="mt-3 text-sm text-gray-500" data-testid="history-no-baseline">平時の値は未登録です</p>
    </div>

    <div v-if="error" class="bg-red-50 text-red-700 p-3 rounded-lg mb-4 text-sm">{{ error }}</div>
    <div v-if="isLoading" class="text-center py-8 text-gray-500">読み込み中...</div>
    <div v-else-if="records.length > 0" class="bg-white rounded-xl shadow-sm overflow-hidden">
      <div class="overflow-x-auto">
        <table class="w-full text-sm">
          <thead class="bg-gray-50 text-gray-600">
            <tr>
              <th class="px-4 py-3 text-left font-medium">測定日時</th>
              <th class="px-4 py-3 text-right font-medium">最高</th>
              <th class="px-4 py-3 text-right font-medium">最低</th>
              <th class="px-4 py-3 text-right font-medium">脈拍</th>
              <th class="px-4 py-3 text-right font-medium">体温</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-gray-100">
            <tr v-for="m in records" :key="m.id" data-testid="history-row">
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
