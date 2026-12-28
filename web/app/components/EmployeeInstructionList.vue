<script setup lang="ts">
/**
 * 点呼受付の「遠隔点呼の指示事項」のうち、乗務員ごとの登録 (Refs ippoan/alc-app#1317)。全員に共通の文と一緒に出る。
 * 出し方は 3 つから選ぶ: 次の 1 回だけ / 期間 (開始日から期限の日まで) / 削除するまで。
 * 一覧はこれから出る分だけ (使い終わった 1 回だけの文と、期限を過ぎた文はサーバーが外す)。
 */
import type { ApiEmployee, EmployeeInstruction, EmployeeInstructionMode } from '~/types'
import { listEmployeeInstructions, saveEmployeeInstruction, deleteEmployeeInstruction, getEmployees, apiErrorMessage } from '~/utils/api'
import { EMPLOYEE_INSTRUCTION_MODES, employeeInstructionModeText } from '~/utils/employee-instruction'
import { jstTodayDate } from '~/utils/jst'

/** 登録・変更・削除したとき (並べた履歴を引き直すため) */
const emit = defineEmits<{ changed: [] }>()

const entries = ref<EmployeeInstruction[]>([])
const employees = ref<ApiEmployee[]>([])
const error = ref<string | null>(null)
const busy = ref(false)
/** 開いている入力欄。`id` があれば変更 */
const form = ref<{ id?: string, employee_id: string, instruction: string, mode: EmployeeInstructionMode, starts_on: string, ends_on: string } | null>(null)
const valid = computed(() => {
  const f = form.value!
  return f.employee_id !== '' && f.instruction.trim() !== ''
    && (f.mode !== 'period' || (f.starts_on !== '' && f.ends_on !== '' && f.starts_on <= f.ends_on))
})

/** 失敗したら理由を出す (成功したら true) */
async function run(work: () => Promise<void>, fallback: string): Promise<boolean> {
  busy.value = true
  error.value = null
  try {
    await work()
    return true
  } catch (e) {
    error.value = apiErrorMessage(e) ?? (e instanceof Error ? e.message : fallback)
    return false
  } finally {
    busy.value = false
  }
}
const load = async () => { entries.value = await listEmployeeInstructions() }
const reload = () => run(load, '乗務員ごとの指示事項の取得エラー')

async function open(entry?: EmployeeInstruction) {
  const today = jstTodayDate()
  form.value = entry
    ? { ...entry, starts_on: entry.starts_on ?? today, ends_on: entry.ends_on ?? today }
    : { employee_id: '', instruction: '', mode: 'once', starts_on: today, ends_on: today }
  if (employees.value.length === 0) {
    await run(async () => { employees.value = await getEmployees('manager-device') }, '乗務員の一覧の取得エラー')
  }
}

async function save() {
  const { id, employee_id, instruction, mode, starts_on, ends_on } = form.value!
  const period = mode === 'period'
  const ok = await run(() => saveEmployeeInstruction({
    employee_id,
    instruction: instruction.trim(),
    mode,
    starts_on: period ? starts_on : null,
    ends_on: period ? ends_on : null,
  }, id), '指示事項の保存エラー')
  if (!ok) return
  form.value = null
  emit('changed')
  await reload()
}

async function remove(entry: EmployeeInstruction) {
  if (!confirm(`${entry.employee_name}さんの指示事項を削除しますか？`)) return
  if (!await run(() => deleteEmployeeInstruction(entry.id), '指示事項の削除エラー')) return
  emit('changed')
  await reload()
}

onMounted(reload)
// 入力の途中で、新しい版への載せ替えに画面を読み直させない (打った文が消える)
useKioskScreen().declareReloadBlocked(() => form.value !== null)
watch(useManagerDeviceToken().managerJwtRecoveredCount, reload)
</script>

<template>
  <div class="mt-4 border-t pt-3" data-testid="employee-instructions">
    <div class="flex items-center gap-2">
      <h4 class="flex-1 text-gray-600">乗務員ごと (共通の文と一緒に出ます)</h4>
      <button v-if="!form" type="button" class="px-3 py-1 rounded border text-gray-600 hover:bg-gray-100" data-testid="employee-instruction-add" @click="open()">追加</button>
    </div>

    <form v-if="form" class="mt-2 space-y-2 rounded-lg bg-gray-50 p-3" data-testid="employee-instruction-form" @submit.prevent="save">
      <EmployeeSearchSelect v-model="form.employee_id" :employees="employees" placeholder="乗務員 (名前・社員番号で検索)" />
      <textarea v-model="form.instruction" rows="2" maxlength="500" aria-label="指示事項" placeholder="指示事項" class="w-full px-2 py-1.5 border border-gray-300 rounded-lg" data-testid="employee-instruction-text" />
      <div class="flex flex-wrap items-center gap-3">
        <label v-for="m in EMPLOYEE_INSTRUCTION_MODES" :key="m.value" class="flex items-center gap-1">
          <input v-model="form.mode" type="radio" name="employee-instruction-mode" :value="m.value" :data-testid="`employee-instruction-mode-${m.value}`">
          {{ m.label }}
        </label>
      </div>
      <div v-if="form.mode === 'period'" class="flex flex-wrap items-center gap-2">
        <input v-model="form.starts_on" type="date" aria-label="開始日" class="px-2 py-1 border border-gray-300 rounded" data-testid="employee-instruction-from">
        <span>から</span>
        <input v-model="form.ends_on" type="date" :min="form.starts_on" aria-label="期限の日" class="px-2 py-1 border border-gray-300 rounded" data-testid="employee-instruction-to">
        <span>まで (期限の日も出ます)</span>
      </div>
      <div class="flex justify-end gap-2">
        <button type="button" class="px-3 py-1 rounded border text-gray-600 hover:bg-gray-100" data-testid="employee-instruction-cancel" @click="form = null">やめる</button>
        <button type="submit" class="px-3 py-1 rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50" :disabled="busy || !valid" data-testid="employee-instruction-save">保存</button>
      </div>
    </form>

    <p v-if="error" class="mt-2 text-xs text-red-600" data-testid="employee-instruction-error">{{ error }}</p>
    <p v-else-if="entries.length === 0 && !busy" class="mt-2 text-xs text-gray-500" data-testid="employee-instruction-empty">登録はありません</p>
    <ul class="mt-2 divide-y">
      <li v-for="e in entries" :key="e.id" class="flex items-start gap-2 py-2" data-testid="employee-instruction-row">
        <div class="min-w-0 flex-1">
          <p class="text-gray-700">{{ e.employee_name }}<span class="ml-2 text-xs text-gray-500">{{ employeeInstructionModeText(e) }}</span></p>
          <p class="whitespace-pre-wrap break-words text-gray-800">{{ e.instruction }}</p>
        </div>
        <button type="button" class="shrink-0 px-2 py-0.5 rounded border text-gray-600 hover:bg-gray-100 disabled:opacity-50" :disabled="busy || form !== null" data-testid="employee-instruction-edit" @click="open(e)">変更</button>
        <button type="button" class="shrink-0 px-2 py-0.5 rounded border text-red-600 hover:bg-red-50 disabled:opacity-50" :disabled="busy || form !== null" data-testid="employee-instruction-delete" @click="remove(e)">削除</button>
      </li>
    </ul>
  </div>
</template>
