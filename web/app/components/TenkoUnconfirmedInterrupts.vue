<script setup lang="ts">
/**
 * 運行管理者の確認待ちの中断 (Refs #676)。運行管理者の画面の点呼タブのいちばん上に置く。
 *
 * 中断した点呼のうち、運行管理者がまだ確認していない (再開の理由と氏名を入れて「再開」していない) ものを目立たせて出す。
 * 判定は点呼の段階 (`tenkoPhase`) が「中断中」(`interrupted`) のもの: 中断で終了・子で続けた・運行管理者が再開済みは出さない。
 * 再開の子の点呼は親の `resumed_by_name` と本人確認の方法を写すので、子がまた中断すると氏名はあっても未確認 (中断中) になる。
 * 一覧は段階で絞って引く (`phase=interrupted`。終わった中断がたまって古い確認待ちが落ちないように)。古いサーバーは絞らないので画面でも選る。
 *
 * 0 件なら枠ごと出さない。1 分ごとに引き直し、行の操作が済んだら引き直して親へ `changed` を出す
 * (親は点呼の要約と一覧を引き直す)。送り方は `'tenko-monitor'` (運行管理者席の鍵でも通る口)。
 */
import type { TenkoSession } from '~/types'
import { getEmployees, listTenkoSessions } from '~/utils/api'
import { tenkoMethodLabel, tenkoTypeLabel } from '~/utils/tenko-type'
import { tenkoStageLabel } from '~/utils/tenko-status'
import { tenkoPhase, isTenkoPhaseAwaitingManager } from '~/utils/tenko-phase'
import { failedItemLabels } from '~/utils/safety-judgment'

/** 引き直しの間隔 */
const REFRESH_MS = 60_000

const emit = defineEmits<{ changed: [] }>()

const sessions = ref<TenkoSession[]>([])
const error = ref<string | null>(null)
const employees = ref<Record<string, { name: string, code: string | null }>>({})

/** 確認待ちの中断か (段階が中断中) */
function isUnconfirmedInterrupt(s: TenkoSession): boolean {
  return isTenkoPhaseAwaitingManager(tenkoPhase(s))
}

/** 確認待ち ({@link isUnconfirmedInterrupt})。中断した時刻の古い順 */
const unconfirmed = computed(() => sessions.value
  .filter(isUnconfirmedInterrupt)
  .sort((a, b) => (a.interrupted_at ?? a.created_at).localeCompare(b.interrupted_at ?? b.created_at)))

function failedItems(s: TenkoSession): string[] {
  return failedItemLabels(s.safety_judgment)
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
    sessions.value = (await listTenkoSessions({ status: 'interrupted', phase: 'interrupted', per_page: 50 }, 'tenko-monitor')).sessions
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
          <span v-if="s.interrupted_stage" class="text-gray-700" data-testid="unconfirmed-stage">中断した段: {{ tenkoStageLabel(s.interrupted_stage) }}</span>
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
