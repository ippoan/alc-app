<script setup lang="ts">
/**
 * 健康基準の「未登録 (自動で作る)」(Refs ippoan/alc-app#983 / #676)。基準値の無い在籍者ごとに、過去の測定から
 * 平時の値の候補を作り、運行管理者が確かめて登録する。自動では登録しない。
 */
import type { ApiEmployee, CreateHealthBaseline } from '~/types'
import { createBaseline, getMeasurements } from '~/utils/api'
import { draftBaseline, type BaselineDraft } from '~/utils/health-baseline-draft'

const props = defineProps<{ employees: ApiEmployee[] }>()
const emit = defineEmits<{ registered: [] }>()

/** 一度に取りに行く人数 */
const CONCURRENCY = 4

const drafts = ref<Record<string, BaselineDraft>>({})
const loadingIds = ref<Set<string>>(new Set())
const registeringIds = ref<Set<string>>(new Set())
const doneIds = ref<Set<string>>(new Set())
const error = ref<string | null>(null)
const progress = ref<{ done: number; total: number } | null>(null)

const rows = computed(() => props.employees.filter(e => !doneIds.value.has(e.id)))

function hasCandidate(d: BaselineDraft | undefined): d is BaselineDraft {
  return !!d && (d.systolic != null || d.temperature != null)
}
const candidateRows = computed(() => rows.value.filter(e => hasCandidate(drafts.value[e.id])))

async function loadDraft(employeeId: string) {
  loadingIds.value = new Set(loadingIds.value).add(employeeId)
  try {
    const res = await getMeasurements({ employee_id: employeeId, per_page: 100 }, 'tenko-monitor')
    drafts.value = { ...drafts.value, [employeeId]: draftBaseline(res.measurements, new Date()) }
  } catch (e) {
    error.value = e instanceof Error ? e.message : '記録の取得エラー'
  } finally {
    const next = new Set(loadingIds.value)
    next.delete(employeeId)
    loadingIds.value = next
  }
}

async function loadAll() {
  const queue = rows.value.map(e => e.id)
  progress.value = { done: 0, total: queue.length }
  error.value = null
  const worker = async () => {
    for (let id = queue.shift(); id; id = queue.shift()) {
      await loadDraft(id)
      progress.value = { done: progress.value!.done + 1, total: progress.value!.total }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker))
}

function bodyOf(employeeId: string, d: BaselineDraft): CreateHealthBaseline {
  const body: CreateHealthBaseline = { employee_id: employeeId }
  if (d.systolic != null) {
    body.baseline_systolic = d.systolic
    body.baseline_diastolic = d.diastolic!
  }
  if (d.temperature != null) body.baseline_temperature = d.temperature
  return body
}

async function registerOne(employeeId: string): Promise<boolean> {
  registeringIds.value = new Set(registeringIds.value).add(employeeId)
  try {
    await createBaseline(bodyOf(employeeId, drafts.value[employeeId]!))
    doneIds.value = new Set(doneIds.value).add(employeeId)
    return true
  } catch (e) {
    error.value = e instanceof Error ? e.message : '登録エラー'
    return false
  } finally {
    const next = new Set(registeringIds.value)
    next.delete(employeeId)
    registeringIds.value = next
  }
}

async function handleRegister(employeeId: string) {
  error.value = null
  if (await registerOne(employeeId)) emit('registered')
}

async function handleRegisterAll() {
  const ids = candidateRows.value.map(e => e.id)
  if (!confirm(`${ids.length} 名の平時の値を登録します。よろしいですか`)) return
  error.value = null
  let any = false
  for (const id of ids) {
    if (await registerOne(id)) any = true
  }
  if (any) emit('registered')
}

const isBulkLoading = computed(() => !!progress.value && progress.value.done < progress.value.total)
</script>

<template>
  <div>
    <div class="bg-white rounded-xl p-4 shadow-sm mb-4">
      <div class="flex items-center justify-between flex-wrap gap-2">
        <p class="text-sm text-gray-600">
          平時の値が未登録: <strong class="text-gray-800" data-testid="draft-count">{{ rows.length }}</strong> 名
          <span class="block text-xs text-gray-500 mt-1">過去 90 日の測定から候補を作ります。確かめてから登録してください。</span>
        </p>
        <div class="flex gap-2 items-center">
          <span v-if="progress" class="text-xs text-gray-500" data-testid="draft-progress">{{ progress.done }}/{{ progress.total }}</span>
          <button
            data-testid="draft-load-all"
            :disabled="isBulkLoading || rows.length === 0"
            class="px-3 py-1.5 bg-blue-600 text-white rounded-lg text-sm hover:bg-blue-700 transition-colors disabled:opacity-50"
            @click="loadAll"
          >全員分を作る</button>
          <button
            data-testid="draft-register-all"
            :disabled="candidateRows.length === 0 || registeringIds.size > 0"
            class="px-3 py-1.5 bg-green-600 text-white rounded-lg text-sm hover:bg-green-700 transition-colors disabled:opacity-50"
            @click="handleRegisterAll"
          >表示中の候補をまとめて登録</button>
        </div>
      </div>
    </div>

    <div v-if="error" class="bg-red-50 text-red-700 p-3 rounded-lg mb-4 text-sm" data-testid="draft-error">{{ error }}</div>

    <div v-if="rows.length > 0" class="bg-white rounded-xl shadow-sm overflow-hidden">
      <div class="overflow-x-auto">
        <table class="w-full text-sm">
          <thead class="bg-gray-50 text-gray-600">
            <tr>
              <th class="px-4 py-3 text-left font-medium">乗務員</th>
              <th class="px-4 py-3 text-left font-medium">血圧の候補</th>
              <th class="px-4 py-3 text-left font-medium">体温の候補</th>
              <th class="px-4 py-3 text-center font-medium">操作</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-gray-100">
            <tr v-for="e in rows" :key="e.id" data-testid="draft-row">
              <td class="px-4 py-3 text-gray-700 font-medium">{{ e.name }}</td>
              <template v-if="drafts[e.id]">
                <template v-if="hasCandidate(drafts[e.id])">
                  <td class="px-4 py-3 text-gray-700" data-testid="draft-bp">
                    <template v-if="drafts[e.id]!.systolic != null">
                      {{ drafts[e.id]!.systolic }}/{{ drafts[e.id]!.diastolic }} <span class="text-xs text-gray-400">({{ drafts[e.id]!.bpCount }} 回)</span>
                    </template>
                    <span v-else class="text-xs text-amber-700">血圧は既定値 120/80 で登録されます (記録 {{ drafts[e.id]!.bpCount }} 回)</span>
                  </td>
                  <td class="px-4 py-3 text-gray-700" data-testid="draft-temp">
                    <template v-if="drafts[e.id]!.temperature != null">
                      {{ drafts[e.id]!.temperature!.toFixed(1) }}&#8451; <span class="text-xs text-gray-400">({{ drafts[e.id]!.tempCount }} 回)</span>
                    </template>
                    <span v-else class="text-xs text-amber-700">体温は既定値 36.5&#8451; で登録されます (記録 {{ drafts[e.id]!.tempCount }} 回)</span>
                  </td>
                  <td class="px-4 py-3 text-center">
                    <button
                      data-testid="draft-register"
                      :disabled="registeringIds.has(e.id)"
                      class="px-2 py-1 bg-green-600 text-white rounded text-xs hover:bg-green-700 disabled:opacity-50"
                      @click="handleRegister(e.id)"
                    >{{ registeringIds.has(e.id) ? '登録中...' : 'この値で登録' }}</button>
                  </td>
                </template>
                <td v-else colspan="3" class="px-4 py-3 text-gray-500 text-xs" data-testid="draft-short">
                  記録が足りません (血圧 {{ drafts[e.id]!.bpCount }} 回・体温 {{ drafts[e.id]!.tempCount }} 回)
                </td>
              </template>
              <template v-else>
                <td colspan="2" class="px-4 py-3 text-gray-400 text-xs">-</td>
                <td class="px-4 py-3 text-center">
                  <button
                    data-testid="draft-load"
                    :disabled="loadingIds.has(e.id)"
                    class="px-2 py-1 text-blue-600 hover:bg-blue-50 rounded text-xs disabled:opacity-50"
                    @click="loadDraft(e.id)"
                  >{{ loadingIds.has(e.id) ? '作成中...' : '記録から作る' }}</button>
                </td>
              </template>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
    <div v-else class="text-center py-8 text-gray-500">未登録の乗務員はいません</div>
  </div>
</template>
