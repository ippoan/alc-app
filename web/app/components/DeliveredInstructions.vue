<script setup lang="ts">
/**
 * 運転者に伝えた指示事項の一覧 (運行管理者の画面の「指示事項」タブ。Refs ippoan/alc-app#1317)。
 * 点呼の記録のうち指示事項のあるものを新しい順に出す。遠隔点呼のほか、予定の指示事項が残る自動点呼なども含む
 */
import type { ApiEmployee, TenkoRecord } from '~/types'
import { listTenkoRecords, getEmployees, apiErrorMessage } from '~/utils/api'
import { formatJst } from '~/utils/cam-clips'
import { jstTodayDate } from '~/utils/jst'
import { tenkoTypeLabel } from '~/utils/tenko-type'

const PER_PAGE = 50
const DAY_MS = 24 * 60 * 60 * 1000

/** 日本時間の日付 (両端を含む)。最初は今日までの 30 日 */
const from = ref(jstTodayDate(new Date(Date.now() - 29 * DAY_MS)))
const to = ref(jstTodayDate())
const employeeId = ref('')
const employees = ref<ApiEmployee[]>([])

const rows = ref<TenkoRecord[]>([])
const total = ref(0)
const loading = ref(false)
const error = ref<string | null>(null)
let page = 0
let gen = 0

/** `next` なら続きを足す。でなければ今の条件で引き直す (前の条件の遅れた応答は捨てる) */
async function load(next = false) {
  const mine = ++gen
  loading.value = true
  const want = next ? page + 1 : 1
  try {
    const got = await listTenkoRecords({
      with_instruction: true,
      employee_id: employeeId.value,
      date_from: from.value && `${from.value}T00:00:00+09:00`,
      date_to: to.value && `${to.value}T23:59:59+09:00`,
      page: want,
      per_page: PER_PAGE,
    }, 'tenko-monitor')
    if (mine !== gen) return
    rows.value = next ? [...rows.value, ...got.records] : got.records
    total.value = got.total
    page = want
    error.value = null
  } catch (e) {
    if (mine !== gen) return
    error.value = apiErrorMessage(e) ?? (e instanceof Error ? e.message : '伝えた指示事項の取得エラー')
  } finally {
    if (mine === gen) loading.value = false
  }
}

async function loadEmployees() {
  try {
    employees.value = await getEmployees('manager-device')
  } catch {
    // 一覧が無くても記録は出す (乗務員で絞れないだけ)
    employees.value = []
  }
}

function reloadAll() {
  void load()
  void loadEmployees()
}
onMounted(reloadAll)
watch([from, to, employeeId], () => void load())
watch(useManagerDeviceToken().managerJwtRecoveredCount, reloadAll)
</script>

<template>
  <div class="mx-auto max-w-4xl rounded-xl border border-gray-200 bg-white p-4 text-sm" data-testid="delivered-instructions">
    <h3 class="font-medium text-gray-700">運転者に伝えた指示事項</h3>
    <p class="mt-1 text-xs text-gray-500">点呼の記録に残った文です。自動点呼などで、予定に登録した指示事項も出ます。</p>
    <div class="mt-2 flex flex-wrap items-center gap-2">
      <input v-model="from" type="date" aria-label="開始日" class="rounded border border-gray-300 px-2 py-1" data-testid="delivered-from">
      <span>〜</span>
      <input v-model="to" type="date" aria-label="終了日" class="rounded border border-gray-300 px-2 py-1" data-testid="delivered-to">
      <EmployeeSearchSelect v-model="employeeId" class="min-w-64" :employees="employees" />
    </div>
    <p v-if="error" class="mt-2 text-xs text-red-600" data-testid="delivered-error">{{ error }}</p>
    <p v-else-if="rows.length === 0" class="mt-2 text-xs text-gray-500" data-testid="delivered-empty">{{ loading ? '読み込み中…' : 'この条件の記録はありません' }}</p>
    <template v-if="rows.length > 0">
      <div class="mt-2 overflow-x-auto">
        <table class="min-w-full text-sm">
          <thead>
            <tr class="border-b text-left text-xs text-gray-500">
              <th class="py-1 pr-3 font-medium">点呼</th>
              <th class="py-1 pr-3 font-medium">乗務員</th>
              <th class="py-1 pr-3 font-medium">種別</th>
              <th class="py-1 pr-3 font-medium">指示事項</th>
              <th class="py-1 pr-3 font-medium">運転者の確認</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in rows" :key="r.id" class="border-b align-top last:border-0" data-testid="delivered-row">
              <td class="py-1 pr-3 whitespace-nowrap">{{ formatJst(r.started_at ?? r.recorded_at) }}</td>
              <td class="py-1 pr-3 whitespace-nowrap">{{ r.employee_name }}</td>
              <td class="py-1 pr-3 whitespace-nowrap">{{ r.tenko_method }}<span class="block text-xs text-gray-500">{{ tenkoTypeLabel(r.tenko_type) }}</span></td>
              <td class="py-1 pr-3 min-w-48 whitespace-pre-wrap break-words">{{ r.instruction }}</td>
              <td class="py-1 pr-3 whitespace-nowrap" :class="r.instruction_confirmed_at ? '' : 'text-gray-400'">{{ r.instruction_confirmed_at ? formatJst(r.instruction_confirmed_at) : '未確認' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="mt-2 flex items-center justify-between text-xs text-gray-500">
        <span data-testid="delivered-count">{{ total }} 件中 {{ rows.length }} 件</span>
        <button v-if="rows.length < total" type="button" class="rounded border px-3 py-1 hover:bg-gray-100 disabled:opacity-50" :disabled="loading" data-testid="delivered-more" @click="load(true)">続きを出す</button>
      </div>
    </template>
  </div>
</template>
