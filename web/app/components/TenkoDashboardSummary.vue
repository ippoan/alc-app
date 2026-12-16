<script setup lang="ts">
import type { TenkoDashboard, TenkoSchedule, TenkoSession, ApiEmployee } from '~/types'
import { getTenkoDashboard, getEmployees, deleteSchedule, cancelTenkoSession, getTenkoSession, apiErrorMessage } from '~/utils/api'
import { tenkoTypeLabel } from '~/utils/tenko-type'
import { tenkoPhase, tenkoSessionStateLabel, isTenkoPhaseCancellable, isTenkoPhaseOpenInterrupt } from '~/utils/tenko-phase'

const dashboard = ref<TenkoDashboard | null>(null)
const isLoading = ref(false)
const error = ref<string | null>(null)
const employeeMap = ref<Record<string, string>>({})

async function loadEmployees() {
  try {
    const list = await getEmployees('tenko-monitor')
    employeeMap.value = Object.fromEntries(list.map(e => [e.id, e.name]))
  } catch {}
}

function employeeName(id: string) {
  return employeeMap.value[id] || id.slice(0, 8)
}

async function refresh() {
  isLoading.value = true
  error.value = null
  try {
    dashboard.value = await getTenkoDashboard('tenko-monitor')
    await loadOverdueSessions(dashboard.value.overdue_schedules)
  } catch (e) {
    error.value = e instanceof Error ? e.message : '取得エラー'
  } finally {
    isLoading.value = false
  }
}

// 期限超過の予定を使っている点呼の今の状態 (Refs #676)。予定の consumed_by_session_id は
// 続きの点呼を作ると続きの点呼を指すので、今生きている点呼の状態が出る。取れなかった点呼は null
const overdueSessions = ref<Record<string, TenkoSession | null>>({})

async function loadOverdueSessions(schedules: TenkoSchedule[]) {
  const ids = schedules.filter(isStarted).map(s => s.consumed_by_session_id!)
  const entries = await Promise.all(ids.map(id =>
    getTenkoSession(id, 'tenko-monitor').then(
      (sess): [string, TenkoSession | null] => [id, sess],
      (): [string, TenkoSession | null] => [id, null],
    )))
  overdueSessions.value = Object.fromEntries(entries)
}

/** 状態の列。中断は段階の名前 (中断中・再開済み・再開して続けた・中断で終了)。取れなかったら — */
function overdueStateLabel(s: TenkoSchedule) {
  if (!isStarted(s)) return '未開始'
  const sess = overdueSessions.value[s.consumed_by_session_id!]
  if (!sess) return '—'
  return tenkoSessionStateLabel(sess)
}

/** 中断のうちまだ終わっていないもの (中断中・再開済み) を目立たせる */
function isOverdueInterrupted(s: TenkoSchedule) {
  if (!isStarted(s)) return false
  const sess = overdueSessions.value[s.consumed_by_session_id!]
  if (!sess) return false
  return isTenkoPhaseOpenInterrupt(tenkoPhase(sess))
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleString('ja-JP', {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit',
  })
}

function overdueMinutes(schedule: TenkoSchedule) {
  const diff = Date.now() - new Date(schedule.scheduled_at).getTime()
  return Math.floor(diff / 60000)
}

// 期限超過の予定を片付ける。まだ始めていない予定は削除 (予定管理の削除と同じ口)、
// 点呼を始めた予定は削除できないので、その点呼を取り消す。どちらも運行管理者席の鍵で送る
const deletingId = ref<string | null>(null)
// 削除・取消の失敗。押した表のすぐ上に出す (一番上の error は取得の失敗用)
const actionError = ref<string | null>(null)

function isStarted(s: TenkoSchedule) {
  return s.consumed && !!s.consumed_by_session_id
}

/**
 * 操作のボタン (削除・取消) を出すか。始めた予定は、その点呼が取消せる段階 (進行中・判定待ち) のときだけ「取消」を出す。
 * 終わった点呼・中断 (中断中・再開済みも) は取消さない — ユーザー決定 2026-12-16 (中断の取消はサーバーも 409 で断る)。
 * 点呼が取れなかった (null) ときは今までどおり「取消」、始めていない予定は「削除」を出す
 */
function canCancelOverdue(s: TenkoSchedule) {
  if (!isStarted(s)) return true
  const sess = overdueSessions.value[s.consumed_by_session_id!]
  if (!sess) return true
  return isTenkoPhaseCancellable(tenkoPhase(sess))
}

async function handleOverdueAction(s: TenkoSchedule) {
  const label = `${employeeName(s.employee_id)} ${tenkoTypeLabel(s.tenko_type)} ${formatDate(s.scheduled_at)}`
  const started = isStarted(s)
  const question = started ? 'この点呼を取り消しますか？' : 'この予定を削除しますか？'
  if (!confirm(`${question}\n${label}`)) return
  deletingId.value = s.id
  actionError.value = null
  try {
    if (started) {
      await cancelTenkoSession(s.consumed_by_session_id!, { reason: '期限超過のため取消' }, 'tenko-monitor')
    } else {
      await deleteSchedule(s.id)
    }
    await refresh()
  } catch (e) {
    actionError.value = apiErrorMessage(e) ?? (e instanceof Error ? e.message : (started ? '取消エラー' : '削除エラー'))
  } finally {
    deletingId.value = null
  }
}

defineExpose({ refresh })

onMounted(() => {
  loadEmployees()
  refresh()
})
</script>

<template>
  <div>
    <!-- エラー -->
    <div v-if="error" class="bg-red-50 text-red-700 p-3 rounded-lg mb-4 text-sm">
      {{ error }}
    </div>

    <!-- ローディング -->
    <div v-if="isLoading && !dashboard" class="text-center py-8 text-gray-500">
      読み込み中...
    </div>

    <template v-if="dashboard">
      <!-- サマリカード -->
      <div class="grid grid-cols-2 lg:grid-cols-6 gap-4 mb-4">
        <div class="bg-white rounded-xl p-4 shadow-sm">
          <p class="text-xs text-gray-500">未消費予定</p>
          <p class="text-2xl font-bold text-blue-600">{{ dashboard.pending_schedules }}</p>
        </div>
        <div class="bg-white rounded-xl p-4 shadow-sm">
          <p class="text-xs text-gray-500">進行中セッション</p>
          <p class="text-2xl font-bold text-yellow-600">{{ dashboard.active_sessions }}</p>
        </div>
        <div class="bg-white rounded-xl p-4 shadow-sm">
          <p class="text-xs text-gray-500">中断中</p>
          <p class="text-2xl font-bold text-orange-500">{{ dashboard.interrupted_sessions }}</p>
        </div>
        <div class="bg-white rounded-xl p-4 shadow-sm">
          <p class="text-xs text-gray-500">本日中断済み</p>
          <p class="text-2xl font-bold text-gray-600" data-testid="tenko-interrupt-closed-today">{{ dashboard.interrupt_closed_today }}</p>
        </div>
        <div class="bg-white rounded-xl p-4 shadow-sm">
          <p class="text-xs text-gray-500">本日完了</p>
          <p class="text-2xl font-bold text-green-600">{{ dashboard.completed_today }}</p>
        </div>
        <div class="bg-white rounded-xl p-4 shadow-sm">
          <p class="text-xs text-gray-500">本日キャンセル</p>
          <p class="text-2xl font-bold text-red-600">{{ dashboard.cancelled_today }}</p>
        </div>
      </div>

      <!-- 期限超過スケジュール -->
      <div v-if="dashboard.overdue_schedules.length > 0" class="bg-red-50 rounded-xl shadow-sm overflow-hidden mb-4">
        <div class="px-4 py-3 border-b border-red-100">
          <h3 class="text-sm font-medium text-red-800">
            期限超過スケジュール ({{ dashboard.overdue_schedules.length }}件)
          </h3>
        </div>
        <div v-if="actionError" data-testid="overdue-error" class="bg-red-100 text-red-700 px-4 py-2 text-sm">
          {{ actionError }}
        </div>
        <div class="overflow-x-auto">
          <table class="w-full text-sm">
            <thead class="bg-red-100/50 text-red-700">
              <tr>
                <th class="px-4 py-2 text-left font-medium">乗務員</th>
                <th class="px-4 py-2 text-left font-medium">種別</th>
                <th class="px-4 py-2 text-left font-medium">予定日時</th>
                <th class="px-4 py-2 text-left font-medium">管理者</th>
                <th class="px-4 py-2 text-left font-medium">状態</th>
                <th class="px-4 py-2 text-right font-medium">超過</th>
                <th class="px-4 py-2" />
              </tr>
            </thead>
            <tbody class="divide-y divide-red-100">
              <tr v-for="s in dashboard.overdue_schedules" :key="s.id">
                <td class="px-4 py-2 text-red-800">{{ employeeName(s.employee_id) }}</td>
                <td class="px-4 py-2 text-red-800">{{ tenkoTypeLabel(s.tenko_type) }}</td>
                <td class="px-4 py-2 text-red-800">{{ formatDate(s.scheduled_at) }}</td>
                <td class="px-4 py-2 text-red-800">{{ s.responsible_manager_name }}</td>
                <td
                  data-testid="overdue-state"
                  class="px-4 py-2"
                  :class="isOverdueInterrupted(s) ? 'text-orange-600 font-medium' : 'text-red-800'"
                >{{ overdueStateLabel(s) }}</td>
                <td class="px-4 py-2 text-right text-red-800 font-medium">{{ overdueMinutes(s) }}分</td>
                <td class="px-4 py-2 text-right">
                  <button
                    v-if="canCancelOverdue(s)"
                    data-testid="overdue-delete"
                    :disabled="deletingId !== null"
                    class="px-2 py-1 text-red-600 hover:bg-red-100 rounded text-xs disabled:opacity-50"
                    @click="handleOverdueAction(s)"
                  >{{ isStarted(s)
                    ? (deletingId === s.id ? '取消中...' : '取消')
                    : (deletingId === s.id ? '削除中...' : '削除') }}</button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- 更新ボタン -->
      <div class="flex justify-end">
        <button
          :disabled="isLoading"
          class="px-3 py-1.5 bg-blue-600 text-white rounded-lg text-sm hover:bg-blue-700 transition-colors disabled:opacity-50"
          @click="refresh"
        >
          {{ isLoading ? '更新中...' : '更新' }}
        </button>
      </div>
    </template>
  </div>
</template>
