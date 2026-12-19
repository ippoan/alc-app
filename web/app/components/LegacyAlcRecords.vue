<script setup lang="ts">
/**
 * 運行管理者の画面の「旧検知機」タブ (Refs ippoan/alc-app#1114): 旧アルコール検知機の直近 7 日の記録の表と、
 * この PC を読む側にするフォルダの設定 (拡張 alc-cam が在る PC にだけ出す)。
 * 記録はどこにも保存せず、開いたとき・「更新」のたびに旧検知機の PC の画面に読ませる (`legacy-alc-request.ts`)。
 */
import { formatJst } from '~/utils/cam-clips'
import {
  ALCOHOL_COLUMN, describeSkippedFiles, filterLegacyAlcRows, isLegacyAlcoholAlert, LEGACY_ALC_HEADERS, mergeLegacyAlcReplies,
  type LegacyAlcResult,
} from '~/utils/legacy-alc'
import { fetchLegacyAlcReplies } from '~/utils/legacy-alc-request'
import { saveLegacyAlcDir, useLegacyAlcDir } from '~/utils/legacy-alc-source'

/** null = まだ 1 度も取れていない */
const table = ref<LegacyAlcResult | null>(null)
const loading = ref(false)
const error = ref('')
const query = ref('')
let left = false

const rows = computed(() => filterLegacyAlcRows(table.value?.rows ?? [], query.value))
/** 表が全部ではないことの知らせ */
const notes = computed(() => {
  const t = table.value
  if (!t) return []
  return [
    t.unreadable ? `読めなかった行 ${t.unreadable} 件` : '',
    describeSkippedFiles(t.skipped),
    t.dropped ? `件数が多いため、古い記録 ${t.dropped} 件を省いています` : '',
  ].filter(Boolean)
})

function failureText(e: unknown): string {
  const status = (e as { status?: number } | null)?.status
  if (status === undefined && e instanceof Error) return e.message
  return `旧検知機の記録を取得できませんでした${status ? ` (${status})` : ''}`
}

/** 失敗したら、前に取れた表は残してエラーを出す */
async function load() {
  loading.value = true
  error.value = ''
  try {
    const replies = await fetchLegacyAlcReplies(() => left)
    if (!replies) return
    const { result, errors } = mergeLegacyAlcReplies(replies)
    if (result) table.value = result
    if (errors.length) error.value = `旧検知機の PC で記録を読めませんでした: ${errors.join('、')}`
  }
  catch (e) {
    error.value = failureText(e)
  }
  finally {
    loading.value = false
  }
}
onMounted(load)
onUnmounted(() => { left = true })

// --- この PC の旧検知機のフォルダ ---
const { found } = useCamExtension()
/** 1 度見つかったら出したままにする (返事が 1 回遅れただけで入力中の欄を消さない) */
const hasExtension = ref(false)
watch(found, (f) => {
  if (f) hasExtension.value = true
})
const dir = ref(useLegacyAlcDir().value ?? '')
const saving = ref(false)
const saveResult = ref<{ ok: boolean, message: string } | null>(null)

async function save() {
  saving.value = true
  saveResult.value = null
  saveResult.value = await saveLegacyAlcDir(dir.value)
  saving.value = false
}
</script>

<template>
  <div class="space-y-4" data-testid="legacy-alc">
    <section class="bg-white rounded-xl p-4 shadow-sm space-y-3">
      <div class="flex flex-wrap items-center gap-3">
        <h2 class="font-bold text-sm">
          旧検知機の記録 (直近 7 日)
        </h2>
        <input
          v-model="query"
          type="search"
          placeholder="氏名・社員コード"
          aria-label="氏名・社員コードで絞り込む"
          class="border rounded px-2 py-1 text-sm"
          data-testid="legacy-alc-query"
        >
        <button
          type="button"
          class="px-3 py-1 rounded bg-blue-600 text-white text-sm disabled:opacity-50"
          :disabled="loading"
          data-testid="legacy-alc-reload"
          @click="load"
        >
          {{ loading ? '読み込み中…' : '更新' }}
        </button>
        <span v-if="table" class="text-xs text-gray-500" data-testid="legacy-alc-read-at">読み取った時刻: {{ formatJst(table.read_at) }}</span>
      </div>

      <p v-if="loading" class="text-sm text-gray-500" data-testid="legacy-alc-loading">
        旧検知機の PC から読み込んでいます
      </p>
      <p v-if="error" class="text-sm text-red-600" data-testid="legacy-alc-error">
        {{ error }}
      </p>
      <p v-for="note in notes" :key="note" class="text-sm text-amber-700" data-testid="legacy-alc-note">
        {{ note }}
      </p>

      <div v-if="rows.length" class="overflow-x-auto">
        <table class="w-full text-sm whitespace-nowrap">
          <thead>
            <tr class="text-left text-gray-500">
              <th v-for="h in LEGACY_ALC_HEADERS" :key="h" class="py-1 pr-3">{{ h }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(row, i) in rows" :key="i" class="border-t" data-testid="legacy-alc-row">
              <td
                v-for="(value, c) in row"
                :key="c"
                class="py-2 pr-3"
                :class="c === ALCOHOL_COLUMN && isLegacyAlcoholAlert(value) ? 'text-red-600 font-bold' : ''"
              >
                {{ c === ALCOHOL_COLUMN ? value || '値なし' : value }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else-if="table" class="text-sm text-gray-500" data-testid="legacy-alc-empty">
        {{ table.rows.length ? 'あてはまる記録はありません' : '直近 7 日の記録はありません' }}
      </p>
    </section>

    <section v-if="hasExtension" class="bg-white rounded-xl p-4 shadow-sm space-y-2" data-testid="legacy-alc-setup">
      <h2 class="font-bold text-sm">
        この PC の旧検知機のフォルダ
      </h2>
      <p class="text-xs text-gray-500">
        tdata と tdata_old が入っている、1 つ上のフォルダの場所を入れてください。保存すると、ほかの PC からこの PC の記録を見られるようになります。この PC の画面は開いたままにしてください。空にして保存すると見られなくなります。
      </p>
      <form class="flex flex-wrap items-center gap-2" @submit.prevent="save">
        <input
          v-model="dir"
          type="text"
          aria-label="旧検知機のフォルダの場所"
          class="border rounded px-2 py-1 text-sm flex-1 min-w-60"
          data-testid="legacy-alc-dir"
        >
        <button
          type="submit"
          class="px-3 py-1 rounded bg-blue-600 text-white text-sm disabled:opacity-50"
          :disabled="saving"
          data-testid="legacy-alc-save"
        >
          {{ saving ? '確かめています…' : '保存' }}
        </button>
      </form>
      <p
        v-if="saveResult"
        class="text-sm"
        :class="saveResult.ok ? 'text-green-700' : 'text-red-600'"
        data-testid="legacy-alc-save-result"
      >
        {{ saveResult.message }}
      </p>
    </section>
  </div>
</template>
