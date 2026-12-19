<script setup lang="ts">
/**
 * 運行管理者の画面の「旧検知機」タブ (Refs ippoan/alc-app#1114): 旧アルコール検知機の直近 7 日の記録の表と、
 * この PC を読む側にするフォルダの設定 (拡張 alc-cam が在る PC にだけ出す)。
 * 記録はどこにも保存せず、開いたとき・「更新」のたびに旧検知機の PC の画面に読ませる (`legacy-alc-request.ts`)。
 */
import { getEmployees } from '~/utils/api'
import { formatJst } from '~/utils/cam-clips'
import {
  ALCOHOL_COLUMN, describeSkippedFiles, fillLegacyAlcNames, filterLegacyAlcRows, hasUnnamedLegacyAlcRow, isLegacyAlcoholAlert,
  LEGACY_ALC_COLUMNS, LEGACY_ALC_KINDS, legacyAlcCell, legacyAlcDates, mergeLegacyAlcReplies,
  type LegacyAlcResult,
} from '~/utils/legacy-alc'
import { fetchLegacyAlcReplies } from '~/utils/legacy-alc-request'
import { LEGACY_ALC_DIR_LABELS, saveLegacyAlcDirs, useLegacyAlcDirs, type LegacyAlcSaveResult } from '~/utils/legacy-alc-source'

/** null = まだ 1 度も取れていない */
const table = ref<LegacyAlcResult | null>(null)
const loading = ref(false)
const error = ref('')
const query = ref('')
/** 種別・測定日 (空は全部) */
const kind = ref('')
const date = ref('')
let left = false

/** 社員の一覧 (コード → 氏名)。対面の行には氏名が無いので補う。1 回引けたら使い回す。取れなければ null のまま (表はコードだけで出す) */
const employeeNames = ref<ReadonlyMap<string, string> | null>(null)
const namedRows = computed(() => fillLegacyAlcNames(table.value?.rows ?? [], employeeNames.value ?? new Map()))
const dates = computed(() => legacyAlcDates(namedRows.value))
const rows = computed(() => filterLegacyAlcRows(namedRows.value, { query: query.value, kind: kind.value, date: date.value }))
/** 表が全部ではないことの知らせ */
const notes = computed(() => {
  const t = table.value
  if (!t) return []
  return [
    t.unreadable ? `読めなかった行 ${t.unreadable} 件` : '',
    describeSkippedFiles(t.skipped),
    t.failures?.length ? `読めなかったフォルダがあります (${t.failures.join('、')})` : '',
    t.dropped ? `件数が多いため、古い記録 ${t.dropped} 件を省いています` : '',
  ].filter(Boolean)
})

function failureText(e: unknown): string {
  const status = (e as { status?: number } | null)?.status
  if (status === undefined && e instanceof Error) return e.message
  return `旧検知機の記録を取得できませんでした${status ? ` (${status})` : ''}`
}

/** 氏名の分からない行が残っていれば社員の一覧を引く。表は待たせない */
async function loadNames() {
  if (employeeNames.value || !hasUnnamedLegacyAlcRow(namedRows.value)) return
  try {
    const list = await getEmployees('manager-device')
    employeeNames.value = new Map(list.flatMap(e => (e.code ? [[e.code.trim(), e.name]] : [])))
  }
  catch { /* 氏名が出ないだけ。次の「更新」で引き直す */ }
}

/** 失敗したら、前に取れた表は残してエラーを出す */
async function load() {
  loading.value = true
  error.value = ''
  try {
    const replies = await fetchLegacyAlcReplies(() => left)
    if (!replies) return
    const { result, errors } = mergeLegacyAlcReplies(replies)
    if (result) {
      table.value = result
      // 選んでいた日が 7 日の外へ出たら全部に戻す (空の表のままにしない)
      if (!dates.value.includes(date.value)) date.value = ''
      void loadNames()
    }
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
const dirs = reactive([...useLegacyAlcDirs().value]) as [string, string]
const saving = ref(false)
const saveResult = ref<LegacyAlcSaveResult | null>(null)
const DIR_HINTS = [
  'tdata と tdata_old が入っているフォルダ (点呼の記録)',
  '日付の名前のファイル (例: 20261219.dat や 20261218.datr) が入っているフォルダ (対面を含む測定の記録)。無ければ空のまま',
] as const

async function save() {
  saving.value = true
  saveResult.value = null
  saveResult.value = await saveLegacyAlcDirs([dirs[0], dirs[1]])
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
        <select v-model="kind" aria-label="種別で絞り込む" class="border rounded px-2 py-1 text-sm" data-testid="legacy-alc-kind">
          <option value="">種別: 全部</option>
          <option v-for="k in LEGACY_ALC_KINDS" :key="k" :value="k">{{ k }}</option>
        </select>
        <select v-model="date" aria-label="測定日で絞り込む" class="border rounded px-2 py-1 text-sm" data-testid="legacy-alc-date">
          <option value="">日付: 全部</option>
          <option v-for="d in dates" :key="d" :value="d">{{ d }}</option>
        </select>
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
              <th v-for="c in LEGACY_ALC_COLUMNS" :key="c.index" class="py-1 pr-3">{{ c.label }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(row, i) in rows" :key="i" class="border-t" data-testid="legacy-alc-row">
              <td
                v-for="c in LEGACY_ALC_COLUMNS"
                :key="c.index"
                class="py-2 pr-3"
                :class="c.index === ALCOHOL_COLUMN && isLegacyAlcoholAlert(row) ? 'text-red-600 font-bold' : ''"
              >
                {{ legacyAlcCell(row, c.index) || (c.index === ALCOHOL_COLUMN ? '値なし' : '') }}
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
        フォルダの場所を保存すると、ほかの PC からこの PC の記録を見られるようになります。この PC の画面は開いたままにしてください。両方とも空にして保存すると見られなくなります。
      </p>
      <form class="space-y-3" @submit.prevent="save">
        <label v-for="(label, i) in LEGACY_ALC_DIR_LABELS" :key="label" class="block text-sm">
          <span class="font-medium">{{ label }}</span>
          <span class="block text-xs text-gray-500">{{ DIR_HINTS[i] }}</span>
          <input v-model="dirs[i]" type="text" class="mt-1 w-full border rounded px-2 py-1 text-sm" data-testid="legacy-alc-dir">
        </label>
        <button
          type="submit"
          class="px-3 py-1 rounded bg-blue-600 text-white text-sm disabled:opacity-50"
          :disabled="saving"
          data-testid="legacy-alc-save"
        >
          {{ saving ? '確かめています…' : '保存' }}
        </button>
      </form>
      <div v-if="saveResult" class="text-sm" data-testid="legacy-alc-save-result">
        <p class="text-green-700">
          {{ saveResult.message }}
        </p>
        <p v-for="f in saveResult.folders" :key="f.label" :class="f.ok ? 'text-green-700' : 'text-red-600'" data-testid="legacy-alc-save-folder">
          {{ f.label }}: {{ f.message }}
        </p>
      </div>
    </section>
  </div>
</template>
