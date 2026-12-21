<script setup lang="ts">
/**
 * 運行管理者の略称の窓。点呼簿 (`TenkoSheetView`) の「運行管理者の略称」で開く (Refs ippoan/alc-app#1196)。
 *
 * - 在籍の運行管理者ごとに、点呼簿の点呼者の欄に入れる略称を 1 行ずつ保存する (空なら苗字)。全部の PC で共通
 * - 保存したら `changed` を出す。一覧は読み直さない (ほかの行の入力の途中を消さないため)
 */
import type { ManagerShortName } from '~/types'
import { listManagerShortNames, saveManagerShortName } from '~/utils/api'

const emit = defineEmits<{ close: [], changed: [] }>()

/** `draft` は入力中の略称 */
const managers = ref<(ManagerShortName & { draft: string })[]>([])
const loaded = ref(false)
const error = ref<string | null>(null)
const saving = ref(false)

const edited = (o: typeof managers.value[number]) => o.draft.trim() !== (o.short_name ?? '')

async function load() {
  try {
    managers.value = (await listManagerShortNames()).managers.map(m => ({ ...m, draft: m.short_name ?? '' }))
    loaded.value = true
  }
  catch (e) {
    error.value = `運行管理者を読めませんでした: ${(e as Error).message}`
  }
}

async function submit(o: typeof managers.value[number]) {
  // 変わっていない行・保存の途中の Enter は送らない
  if (saving.value || !edited(o)) return
  saving.value = true
  error.value = null
  const name = o.draft.trim()
  try {
    await saveManagerShortName(o.employee_id, name)
    o.short_name = name || null
    emit('changed')
  }
  catch (e) {
    error.value = `保存できませんでした: ${(e as Error).message}`
  }
  saving.value = false
}

function onKeydown(e: KeyboardEvent) {
  // 日本語の変換を取り消す Esc では閉じない
  if (e.key === 'Escape' && !e.isComposing) emit('close')
}
onMounted(() => {
  void load()
  document.addEventListener('keydown', onKeydown)
})
onUnmounted(() => {
  document.removeEventListener('keydown', onKeydown)
})

// 入力の途中で新しい版への読み込み直しをさせない
useKioskScreen().declareReloadBlocked(() => managers.value.some(edited))
</script>

<template>
  <Teleport to="body">
    <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/50" data-testid="manager-short-modal" @click.self="emit('close')">
      <div class="bg-white rounded-2xl shadow-xl w-full max-w-xl mx-4 p-4 space-y-3 max-h-[95vh] overflow-y-auto text-sm">
        <div class="flex items-center justify-between gap-2">
          <h4 class="font-bold">運行管理者の略称</h4>
          <button type="button" class="px-3 py-1 rounded border" data-testid="manager-short-close" @click="emit('close')">閉じる</button>
        </div>
        <p class="text-xs text-gray-500">点呼簿 (Excel) の点呼者の欄に入れます。空にすると苗字が入ります</p>
        <p v-if="error" class="px-3 py-2 rounded text-red-700 bg-red-50" data-testid="manager-short-error">{{ error }}</p>

        <p v-if="managers.length === 0" class="py-4 text-center text-gray-400" data-testid="manager-short-empty">{{ loaded ? '運行管理者がいません' : error ? '' : '読み込み中…' }}</p>
        <ul v-else class="max-h-96 overflow-auto divide-y">
          <li v-for="o in managers" :key="o.employee_id" data-testid="manager-short-row">
            <form class="py-2 flex items-center gap-2" @submit.prevent="submit(o)">
              <label class="flex-1 min-w-0 flex items-center gap-2">
                <span class="flex-1 min-w-0 break-words">{{ o.name }}</span>
                <input v-model="o.draft" maxlength="20" placeholder="苗字" autocomplete="off" :disabled="saving" class="w-40 rounded border px-2 py-1 disabled:bg-gray-100" data-testid="manager-short-name">
              </label>
              <button type="submit" :disabled="saving || !edited(o)" class="px-3 py-1 rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50" data-testid="manager-short-save">保存</button>
            </form>
          </li>
        </ul>
      </div>
    </div>
  </Teleport>
</template>
