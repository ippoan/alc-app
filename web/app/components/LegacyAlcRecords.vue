<script setup lang="ts">
/**
 * 運行管理者の画面の「旧検知機」タブ (Refs ippoan/alc-app#1114): 旧アルコール検知機の直近 7 日の記録の表と、
 * この PC を送る側にするフォルダの設定 (拡張 alc-cam が在る PC にだけ出す)。送るのは `useLegacyAlcSync`。
 */
import { listLegacyAlcFiles } from '~/utils/api'
import { errorText, formatJst } from '~/utils/cam-clips'
import { buildLegacyAlcTable, filterLegacyAlcRecords, isLegacyAlcoholAlert, lastLegacyAlcUpload, type LegacyAlcStoredFile } from '~/utils/legacy-alc'
import { loadLegacyAlcDir, useLegacyAlcSync } from '~/composables/useLegacyAlcSync'

/** null = まだ 1 度も取れていない */
const files = ref<LegacyAlcStoredFile[] | null>(null)
const loading = ref(false)
const error = ref('')
const query = ref('')

const table = computed(() => buildLegacyAlcTable(files.value ?? []))
const rows = computed(() => filterLegacyAlcRecords(table.value.records, query.value))
const lastUpload = computed(() => lastLegacyAlcUpload(files.value ?? []))

/** 取り直しに失敗したら、前に取れた表は残してエラーを出す */
async function load() {
  loading.value = true
  try {
    files.value = (await listLegacyAlcFiles()).files
    error.value = ''
  }
  catch (e) {
    error.value = errorText(e, '旧検知機の記録を取得できませんでした')
  }
  finally {
    loading.value = false
  }
}
onMounted(load)

// --- この PC の旧検知機のフォルダ ---
const { found } = useCamExtension()
/** 1 度見つかったら出したままにする (返事が 1 回遅れただけで入力中の欄を消さない) */
const hasExtension = ref(false)
watch(found, (f) => {
  if (f) hasExtension.value = true
})
const { saveDir } = useLegacyAlcSync()
const dir = ref(loadLegacyAlcDir())
const saving = ref(false)
const saveResult = ref<{ ok: boolean, message: string } | null>(null)

async function save() {
  saving.value = true
  saveResult.value = null
  saveResult.value = await saveDir(dir.value)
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
        <span v-if="lastUpload" class="text-xs text-gray-500" data-testid="legacy-alc-last">最後に届いた時刻: {{ formatJst(lastUpload) }}</span>
      </div>

      <p v-if="error" class="text-sm text-red-600" data-testid="legacy-alc-error">
        {{ error }}
      </p>
      <p v-if="table.unreadable" class="text-sm text-amber-700" data-testid="legacy-alc-unreadable">
        読めなかった行 {{ table.unreadable }} 件
      </p>

      <div v-if="rows.length" class="overflow-x-auto">
        <table class="w-full text-sm whitespace-nowrap">
          <thead>
            <tr class="text-left text-gray-500">
              <th class="py-1 pr-3">測定日時</th>
              <th class="py-1 pr-3">社員コード</th>
              <th class="py-1 pr-3">氏名</th>
              <th class="py-1 pr-3">営業所</th>
              <th class="py-1 pr-3">業務前/後</th>
              <th class="py-1 pr-3">アルコール値</th>
              <th class="py-1 pr-3">判定</th>
              <th class="py-1 pr-3">点呼時刻</th>
              <th class="py-1 pr-3">点呼者</th>
              <th class="py-1">指示事項</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in rows" :key="r.key" class="border-t" data-testid="legacy-alc-row">
              <td class="py-2 pr-3">{{ r.measuredAt }}</td>
              <td class="py-2 pr-3">{{ r.employeeCode }}</td>
              <td class="py-2 pr-3">{{ r.name }}</td>
              <td class="py-2 pr-3">{{ r.office }}</td>
              <td class="py-2 pr-3">{{ r.timing }}</td>
              <td
                class="py-2 pr-3"
                :class="isLegacyAlcoholAlert(r.alcohol) ? 'text-red-600 font-bold' : ''"
                data-testid="legacy-alc-value"
              >
                {{ r.alcohol || '値なし' }}
              </td>
              <td class="py-2 pr-3">{{ r.judgment }}</td>
              <td class="py-2 pr-3">{{ r.tenkoTime }}</td>
              <td class="py-2 pr-3">{{ r.tenkoManager }}</td>
              <td class="py-2 whitespace-normal">{{ r.instruction }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else-if="files" class="text-sm text-gray-500" data-testid="legacy-alc-empty">
        {{ table.records.length ? 'あてはまる記録はありません' : 'まだ届いていません' }}
      </p>
    </section>

    <section v-if="hasExtension" class="bg-white rounded-xl p-4 shadow-sm space-y-2" data-testid="legacy-alc-setup">
      <h2 class="font-bold text-sm">
        この PC の旧検知機のフォルダ
      </h2>
      <p class="text-xs text-gray-500">
        tdata と tdata_old が入っている、1 つ上のフォルダの場所を保存すると、この PC を開いている間、記録を自動で送ります。空にして保存すると送信を止めます。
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
