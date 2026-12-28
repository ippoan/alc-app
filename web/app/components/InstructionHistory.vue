<script setup lang="ts">
/**
 * 遠隔点呼の指示事項の登録の履歴 (運行管理者の画面の「遠隔点呼」タブ。Refs ippoan/alc-app#1317)。
 * 登録した文 1 つにつき 1 行。変更すると前の文が「変更」で終わり、新しい文の行ができる。
 * 運転者に伝えた文と確認した時刻は点呼の記録にある (ここは登録の履歴だけ)。
 */
import type { InstructionHistoryRow, InstructionState } from '~/types'
import { listInstructionHistory, apiErrorMessage } from '~/utils/api'
import { formatJst } from '~/utils/cam-clips'
import { employeeInstructionModeText } from '~/utils/employee-instruction'

const STATES: Record<InstructionState, { label: string, color: string }> = {
  active: { label: '有効', color: 'bg-green-100 text-green-800' },
  scheduled: { label: '開始前', color: 'bg-blue-100 text-blue-800' },
  expired: { label: '期限切れ', color: 'bg-gray-100 text-gray-600' },
  used: { label: '使用済み', color: 'bg-gray-100 text-gray-600' },
  changed: { label: '変更', color: 'bg-amber-100 text-amber-800' },
  deleted: { label: '削除', color: 'bg-red-100 text-red-700' },
}

const rows = ref<InstructionHistoryRow[]>([])
const loading = ref(true)
const error = ref<string | null>(null)

async function reload() {
  loading.value = true
  try {
    rows.value = await listInstructionHistory()
    error.value = null
  } catch (e) {
    error.value = apiErrorMessage(e) ?? (e instanceof Error ? e.message : '登録の履歴の取得エラー')
  } finally {
    loading.value = false
  }
}
defineExpose({ reload })
onMounted(reload)
watch(useManagerDeviceToken().managerJwtRecoveredCount, reload)
</script>

<template>
  <div class="mt-4 border-t pt-3" data-testid="instruction-history">
    <h4 class="text-gray-600">登録の履歴</h4>
    <p class="text-xs text-gray-500">新しい順に 200 件まで。運転者が確認した文と時刻は、点呼の測定詳細にあります。</p>
    <p v-if="error" class="mt-2 text-xs text-red-600" data-testid="instruction-history-error">{{ error }}</p>
    <p v-else-if="rows.length === 0" class="mt-2 text-xs text-gray-500" data-testid="instruction-history-empty">{{ loading ? '読み込み中…' : '履歴はありません' }}</p>
    <div v-else class="mt-2 max-h-96 overflow-auto">
      <table class="min-w-full text-sm">
        <thead class="sticky top-0 bg-white">
          <tr class="border-b text-left text-xs text-gray-500">
            <th class="py-1 pr-3 font-medium">登録</th>
            <th class="py-1 pr-3 font-medium">対象</th>
            <th class="py-1 pr-3 font-medium">指示事項</th>
            <th class="py-1 pr-3 font-medium">出し方</th>
            <th class="py-1 pr-3 font-medium">状態</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in rows" :key="r.id" class="border-b align-top last:border-0" data-testid="instruction-history-row">
            <td class="py-1 pr-3 whitespace-nowrap">{{ r.created_at ? formatJst(r.created_at) : '不明' }}<span class="block text-xs text-gray-500">{{ r.created_by_name ?? '-' }}</span></td>
            <td class="py-1 pr-3 whitespace-nowrap">{{ r.employee_name ?? '全員に共通' }}</td>
            <td class="py-1 pr-3 min-w-48 whitespace-pre-wrap break-words">{{ r.instruction }}</td>
            <td class="py-1 pr-3 whitespace-nowrap">{{ r.mode ? employeeInstructionModeText({ ...r, mode: r.mode }) : '変えるまで' }}</td>
            <td class="py-1 pr-3 whitespace-nowrap">
              <span class="rounded px-1.5 py-0.5 text-xs" :class="STATES[r.state].color">{{ STATES[r.state].label }}</span>
              <span v-if="r.ended_at" class="block text-xs text-gray-500">{{ formatJst(r.ended_at) }}{{ r.ended_by_name ? ` ${r.ended_by_name}` : '' }}</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>
