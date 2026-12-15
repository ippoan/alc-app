<script setup lang="ts">
/**
 * 運行管理者の確認待ちの中断 (Refs #676)。運行管理者の画面の点呼タブのいちばん上に置く。
 *
 * 中断した点呼のうち、運行管理者がまだ確認していない (再開の理由と氏名を入れて「再開」していない) ものを目立たせて出す。
 * 判定は {@link isUnconfirmedInterrupt}: status が interrupted で、再開の子の点呼を作っておらず (`child_session_id` が無い)、
 * 運行管理者の確認済み ({@link isManagerResumed}: `resumed_by_name` があり本人確認の方法が空) でなく、
 * 運行管理者が中断のまま終えていない (`interrupt_closed_at` が無い) もの。
 * 再開の子の点呼は親の `resumed_by_name` と本人確認の方法を写すので、子がまた中断すると氏名はあっても未確認になる。
 *
 * 0 件なら枠ごと出さない。1 分ごとに引き直し、行の操作が済んだら引き直して親へ `changed` を出す
 * (親は点呼の要約と一覧を引き直す)。送り方は `'tenko-monitor'` (運行管理者席の鍵でも通る口)。
 */
import type { TenkoSession } from '~/types'
import { getEmployees, listTenkoSessions } from '~/utils/api'
import { tenkoMethodLabel, tenkoTypeLabel } from '~/utils/tenko-type'
import { tenkoStatusLabel } from '~/utils/tenko-status'
import { isManagerResumed } from '~/composables/useTenkoKiosk'

/** 引き直しの間隔 */
const REFRESH_MS = 60_000

const emit = defineEmits<{ changed: [] }>()

const sessions = ref<TenkoSession[]>([])
const error = ref<string | null>(null)
const employees = ref<Record<string, { name: string, code: string | null }>>({})

/** 確認待ちの中断か (status が interrupted・再開の子の点呼を作っていない・運行管理者の確認済みでない・中断で終了していない) */
function isUnconfirmedInterrupt(s: TenkoSession): boolean {
  return s.status === 'interrupted' && !s.child_session_id && !isManagerResumed(s) && !s.interrupt_closed_at
}

/** 確認待ち ({@link isUnconfirmedInterrupt})。中断した時刻の古い順 */
const unconfirmed = computed(() => sessions.value
  .filter(isUnconfirmedInterrupt)
  .sort((a, b) => (a.interrupted_at ?? a.created_at).localeCompare(b.interrupted_at ?? b.created_at)))

/** 安全判定の不合格項目の表示名 (体温・血圧・自己申告で中断したとき) */
const FAIL_ITEM_LABELS: Record<string, string> = {
  illness: '疾病',
  fatigue: '疲労',
  sleep_deprivation: '睡眠不足',
  systolic: '収縮期血圧',
  diastolic: '拡張期血圧',
  temperature: '体温',
}

function failedItems(s: TenkoSession): string[] {
  return (s.safety_judgment?.failed_items ?? []).map(item => FAIL_ITEM_LABELS[item] ?? item)
}

function employeeLabel(s: TenkoSession): string {
  const e = employees.value[s.employee_id]
  if (!e) return s.employee_id.slice(0, 8)
  return e.code ? `${e.name} (${e.code})` : e.name
}

/** 日本時間の月日・時分 */
function formatJst(iso: string | null): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('ja-JP', {
    timeZone: 'Asia/Tokyo', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  })
}

async function loadEmployees() {
  try {
    const list = await getEmployees('tenko-monitor')
    employees.value = Object.fromEntries(list.map(e => [e.id, { name: e.name, code: e.code ?? null }]))
  }
  catch {
    // 乗務員の名前が取れなくても中断は出す (id の頭で出る)
  }
}

async function refresh() {
  try {
    sessions.value = (await listTenkoSessions({ status: 'interrupted', per_page: 50 }, 'tenko-monitor')).sessions
    error.value = null
  }
  catch (e) {
    error.value = e instanceof Error ? e.message : '取得エラー'
  }
}

/** 行の操作 (再開・中断で終了・キャンセル) が済んだら引き直し、親にも知らせる */
async function onDone() {
  await refresh()
  emit('changed')
}

function onActionError(message: string) {
  error.value = message
}

let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  loadEmployees()
  refresh()
  timer = setInterval(refresh, REFRESH_MS)
})
onBeforeUnmount(() => clearInterval(timer))

defineExpose({ refresh })
</script>

<template>
  <div v-if="unconfirmed.length > 0" class="rounded-lg border-2 border-orange-500 bg-orange-50 p-3" data-testid="unconfirmed-interrupts">
    <h2 class="font-bold text-red-700 mb-2" data-testid="unconfirmed-interrupts-title">
      運行管理者の確認待ちの中断 ({{ unconfirmed.length }} 件)
    </h2>
    <div v-if="error" class="mb-2 text-sm text-red-700" data-testid="unconfirmed-interrupts-error">{{ error }}</div>
    <ul class="space-y-2">
      <li
        v-for="s in unconfirmed"
        :key="s.id"
        class="rounded border border-orange-300 bg-white p-2 text-sm"
        data-testid="unconfirmed-interrupt-row"
      >
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span class="font-medium" data-testid="unconfirmed-employee">{{ employeeLabel(s) }}</span>
          <span class="text-gray-700" data-testid="unconfirmed-type">{{ tenkoTypeLabel(s.tenko_type) }}</span>
          <span class="text-gray-700" data-testid="unconfirmed-method">{{ tenkoMethodLabel(s.tenko_method, s.manager_judgment_method) }}</span>
          <span class="text-gray-700" data-testid="unconfirmed-at">中断 {{ formatJst(s.interrupted_at) }}</span>
          <!-- どの段で中断したか (サーバーが返さない・古い記録なら出さない) -->
          <span v-if="s.interrupted_stage" class="text-gray-700" data-testid="unconfirmed-stage">中断した段: {{ tenkoStatusLabel(s.interrupted_stage) }}</span>
        </div>
        <div v-if="s.cancel_reason" class="mt-1 text-orange-800" data-testid="unconfirmed-reason">理由: {{ s.cancel_reason }}</div>
        <div v-if="failedItems(s).length > 0" class="mt-1 text-red-700" data-testid="unconfirmed-failed-items">
          不合格項目: {{ failedItems(s).join(', ') }}
        </div>
        <div class="mt-2">
          <TenkoSessionActions :session-id="s.id" :status="s.status" :session="s" @done="onDone" @error="onActionError" />
        </div>
      </li>
    </ul>
  </div>
</template>
