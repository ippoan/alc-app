<script setup lang="ts">
import type { SeatManagerChange, SeatManagerMethod, TenkoOffice } from '~/types'
import { getTenkoOffices, listSeatManagerChanges } from '~/utils/api'
import { formatJst } from '~/utils/cam-clips'

/**
 * IT点呼の席の運行管理者の交代の記録 (管理者だけ)。受け画面で「この席の運行管理者」を登録するたびに
 * サーバ (alc-tenko-worker) が 1 行残す。営業所 (席が所属する点呼の営業所) と期間 (日本時間の日付) で絞る。
 * 同じ記録は MCP の tenko_seat_manager_changes でも読める。
 */

const METHOD_LABELS: Record<SeatManagerMethod, string> = {
  code: '社員番号',
  card: 'カード',
  vein: '指静脈',
  face: '社員番号 + 顔認証',
}

const offices = ref<TenkoOffice[]>([])
const changes = ref<SeatManagerChange[]>([])
const officeId = ref('')
/** 日本時間の日付 (YYYY-MM-DD)。空は絞らない */
const fromDate = ref('')
const toDate = ref('')
const loading = ref(false)
const error = ref('')

/** 日本時間の日付の 0 時 (`days` 日ずらす) を RFC 3339 で */
function jstDayStart(day: string, days = 0): string {
  const ms = Date.parse(`${day}T00:00:00+09:00`) + days * 24 * 60 * 60 * 1000
  return new Date(ms).toISOString()
}

async function load() {
  loading.value = true
  try {
    changes.value = (await listSeatManagerChanges({
      office_id: officeId.value || undefined,
      from: fromDate.value ? jstDayStart(fromDate.value) : undefined,
      // 終わりの日を含める (サーバは「未満」)
      to: toDate.value ? jstDayStart(toDate.value, 1) : undefined,
    })).changes
    error.value = ''
  }
  catch (e) {
    changes.value = []
    error.value = e instanceof Error && e.message ? e.message : '交代の記録を取得できませんでした'
  }
  finally {
    loading.value = false
  }
}

async function loadOffices() {
  try {
    offices.value = (await getTenkoOffices()).offices
  }
  catch {
    // 営業所が読めなくても記録は出す (絞り込みの選択肢が空になるだけ)
    offices.value = []
  }
}

onMounted(() => Promise.all([loadOffices(), load()]))

function who(e: SeatManagerChange['employee'] | null): string {
  if (!e) return '(なし)'
  return e.code ? `${e.name} (${e.code})` : e.name
}

function officeNames(c: SeatManagerChange): string {
  return c.offices.length ? c.offices.map(o => o.name).join('・') : '未所属'
}
</script>

<template>
  <div class="bg-white rounded-xl p-4 shadow-sm space-y-3" data-testid="seat-manager-changes">
    <div>
      <h3 class="text-base font-semibold text-gray-800">運行管理者の交代の記録 (IT点呼の席)</h3>
      <p class="text-xs text-gray-500">IT点呼の受け画面で運行管理者を登録するたびに残ります。席の営業所は上の「点呼の営業所」の点呼端末で決まります。</p>
    </div>
    <div class="flex flex-wrap items-end gap-2 text-sm">
      <label class="flex flex-col">
        <span class="text-xs text-gray-500">営業所</span>
        <select v-model="officeId" data-testid="seat-office" class="border border-gray-300 rounded px-2 py-1">
          <option value="">すべて</option>
          <option v-for="o in offices" :key="o.id" :value="o.id">{{ o.name }}</option>
        </select>
      </label>
      <label class="flex flex-col">
        <span class="text-xs text-gray-500">開始日</span>
        <input v-model="fromDate" data-testid="seat-from" type="date" class="border border-gray-300 rounded px-2 py-1">
      </label>
      <label class="flex flex-col">
        <span class="text-xs text-gray-500">終了日</span>
        <input v-model="toDate" data-testid="seat-to" type="date" class="border border-gray-300 rounded px-2 py-1">
      </label>
      <button
        data-testid="seat-reload"
        :disabled="loading"
        class="px-3 py-1 rounded bg-blue-600 text-white disabled:opacity-50"
        @click="load"
      >
        表示
      </button>
    </div>
    <p v-if="error" data-testid="seat-error" class="text-sm text-red-600">{{ error }}</p>
    <p v-else-if="!loading && changes.length === 0" data-testid="seat-empty" class="text-sm text-gray-500">記録はありません</p>
    <div v-else class="overflow-x-auto">
      <table class="min-w-full text-sm">
        <thead>
          <tr class="text-left text-gray-500 border-b">
            <th class="py-1 pr-3">日時</th>
            <th class="py-1 pr-3">営業所</th>
            <th class="py-1 pr-3">席</th>
            <th class="py-1 pr-3">交代</th>
            <th class="py-1 pr-3">登録方法</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="c in changes" :key="c.id" data-testid="seat-row" class="border-b last:border-0">
            <td class="py-1 pr-3 whitespace-nowrap">{{ formatJst(c.created_at) }}</td>
            <td class="py-1 pr-3">{{ officeNames(c) }}</td>
            <td class="py-1 pr-3 font-mono text-xs">
              {{ c.device_id }}
              <span v-if="c.dev" class="ml-1 px-1 rounded bg-amber-100 text-amber-800">dev</span>
            </td>
            <td class="py-1 pr-3">{{ who(c.previous_employee) }} → {{ who(c.employee) }}</td>
            <td class="py-1 pr-3">{{ METHOD_LABELS[c.method] ?? c.method }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>
