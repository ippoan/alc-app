<script setup lang="ts">
/**
 * 点呼記録簿の Excel の行の順に、電話の始業・中間・終業を並べる (運行管理者の画面の「点呼簿 (Excel)」)。
 *
 * - Excel のファイル・フォルダを複数登録する (この PC のブラウザが覚える)。元の Excel には書かず、どこへも送らない
 * - 「照合」は登録の全部を読み直して表を出す。「照合してダウンロード」は、さらに時刻を入れた写しをファイルごとに出す
 * - 行と電話は車両の番号で結び付ける (社員の名前は参考)。当たらなかった電話は下の一覧に残す (`~/utils/tenko-sheet`)
 * - 電話は 60 秒ごとに読み直す。日付を変えたときは、読んである Excel からその日のシートを出す
 */
import type { PhoneCall, PhoneCallTenkoKind } from '~/types'
import { listPhoneCalls } from '~/utils/api'
import { canPickConfigDir } from '~/utils/it-server-config'
import { jstDateStartIso, jstMonthDay, jstTodayDate, shiftJstDate } from '~/utils/jst'
import { saveBytes } from '~/utils/tenko-forms'
import {
  addSources, callTime, callsOfKind, fillTenkoBook, filledBookName, loadSources, matchCalls, pickSheetDir, pickSheetFiles,
  readSources, readTenkoSheets, saveSources, type TenkoBook, type TenkoSheet, type TenkoSource,
} from '~/utils/tenko-sheet'

/** 1 日分が欠けないよう、サーバーの上限まで引く */
const LIMIT = 1000
const RELOAD_MS = 60_000
/** デジタコの位置 (= 車両) が電話に付くのは、この日数まで */
const POSITION_DAYS = 7
const KINDS: { key: PhoneCallTenkoKind, label: string }[] = [{ key: 'pre', label: '始業' }, { key: 'mid', label: '中間' }, { key: 'post', label: '終業' }]

const supported = ref(true)
/** している最中の事。空なら何もしていない */
const busy = ref('')
const error = ref('')

async function run(what: string, f: () => Promise<void>) {
  busy.value = what
  error.value = ''
  try {
    await f()
  }
  catch (e) {
    error.value = (e as Error).message
  }
  busy.value = ''
}

// --- 登録 ---

const sources = shallowRef<TenkoSource[]>([])
/** 登録ごとの、読めなかった理由 (最後に照合したとき) */
const sourceErrors = ref<string[][]>([])

async function setSources(next: TenkoSource[]) {
  await saveSources(next)
  sources.value = next
}
const add = (pick: () => Promise<TenkoSource[]>) => run('登録しています…', async () => setSources(await addSources(sources.value, await pick())))
const remove = (i: number) => run('外しています…', async () => {
  await setSources(sources.value.filter((_, n) => n !== i))
  sourceErrors.value = sourceErrors.value.filter((_, n) => n !== i)
})

// --- 電話 ---

const date = ref(jstTodayDate())
const calls = ref<PhoneCall[]>([])
const callsError = ref('')
let seq = 0
let latest: Promise<boolean>
/** その日の電話を読む。読めたか。途中で新しく読み始めたら、そちらの結果を待つ */
function loadCalls(): Promise<boolean> {
  return latest = (async () => {
    const mine = ++seq
    const day = date.value
    try {
      const res = await listPhoneCalls(LIMIT, { from: jstDateStartIso(day), to: jstDateStartIso(shiftJstDate(day, 1)) })
      if (mine !== seq) return latest
      calls.value = res.calls
      callsError.value = ''
      return true
    }
    catch (e) {
      if (mine !== seq) return latest
      callsError.value = `電話の着信を読めませんでした: ${(e as Error).message}`
      return false
    }
  })()
}

// --- 照合 ---

/** 読んである Excel。まだ照合していなければ null */
const books = shallowRef<TenkoBook[] | null>(null)
const days = computed(() => (books.value ?? []).map((book): { book: TenkoBook, sheets: TenkoSheet[], error: string } => {
  try {
    return { book, sheets: readTenkoSheets(book, date.value), error: '' }
  }
  catch (e) {
    return { book, sheets: [], error: `シートを開けませんでした (${(e as Error).message})` }
  }
}))
const matched = computed(() => matchCalls(days.value.flatMap(d => d.sheets), calls.value))

/** 出した写し。`bytes` が無ければ、出さなかった理由が `note` に在る */
const outputs = shallowRef<{ name: string, bytes: Uint8Array | null, note: string }[]>([])

/** `readSources` は、押した直後 (ほかの待ちの前) に呼ぶ。許可の確認をブラウザがその間しか出さないため */
const check = (download: boolean) => run('読み込んでいます…', async () => {
  outputs.value = []
  const [read, gotCalls] = await Promise.all([readSources(sources.value), loadCalls()])
  books.value = read.books
  sourceErrors.value = read.errors
  if (!download) return
  if (!gotCalls) throw new Error('電話の着信を読めなかったので、Excel は出していません')
  busy.value = '作っています…'
  for (const { book, sheets, error } of days.value) {
    // 展開と圧縮の間は画面が止まるので、先に「作っています…」を描かせる
    await new Promise(resolve => setTimeout(resolve, 50))
    const bytes = fillTenkoBook(book, sheets, matched.value.byKey)
    const name = bytes ? filledBookName(book, date.value) : book.name
    const note = bytes ? '' : error || (sheets.length ? '入れる時刻がありません' : 'この日のシートがありません')
    if (bytes) saveBytes(bytes, name, 'xlsx')
    outputs.value = [...outputs.value, { name, bytes, note }]
  }
})

const reload = () => {
  if (books.value) void loadCalls()
}
/** 日付の欄を消したとき (空) は、今の日付のままにする */
const setDate = (v: string) => { date.value = v || date.value }
watch(date, () => {
  calls.value = []
  reload()
})
watch([usePhoneCallChanges(), useManagerDeviceToken().managerJwtRecoveredCount], reload)

let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  timer = setInterval(reload, RELOAD_MS)
  supported.value = canPickConfigDir()
  if (supported.value) void run('登録を読んでいます…', async () => { sources.value = await loadSources() })
})
onUnmounted(() => clearInterval(timer))

// --- 表示 ---

const callName = (c: PhoneCall) => c.employee_name || c.caller_name || c.book_name || c.caller_number || '番号なし'
const callsOf = (key: string) => matched.value.byKey.get(key)!
const unmarked = (list: PhoneCall[]) => list.filter(c => !c.tenko_kinds?.length)
const noPosition = computed(() => date.value < shiftJstDate(jstTodayDate(), -POSITION_DAYS))

// 読み込み・作成の途中で新しい版への読み込み直しをさせない
useKioskScreen().declareReloadBlocked(() => busy.value !== '')
</script>

<template>
  <section class="space-y-4" data-testid="tenko-sheet">
    <div class="bg-white rounded-2xl shadow-sm border p-4 space-y-3 text-sm">
      <h2 class="font-medium text-gray-600">点呼簿 (Excel)</h2>
      <p v-if="!supported" class="text-red-600" data-testid="sheet-unsupported">このブラウザでは使えません。PC の Chrome か Edge で開いてください</p>
      <template v-else>
        <p class="text-xs text-gray-500">点呼記録簿の Excel を読み取るだけです。元のファイルには書かず、どこへも送りません。登録はこの PC のブラウザが覚えます。</p>
        <ul v-if="sources.length" class="divide-y rounded border">
          <li v-for="(s, i) in sources" :key="i" class="px-3 py-2 flex items-start justify-between gap-2" data-testid="sheet-source">
            <div>
              <span class="mr-2 text-xs rounded bg-gray-100 px-1.5 text-gray-500">{{ s.kind === 'file' ? 'ファイル' : 'フォルダ' }}</span>{{ s.name }}
              <p v-for="e in sourceErrors[i]" :key="e" class="text-xs text-red-700" data-testid="sheet-source-error">{{ e }}</p>
            </div>
            <button class="px-2 py-0.5 rounded border text-xs whitespace-nowrap hover:bg-gray-50 disabled:opacity-50" :disabled="!!busy" data-testid="sheet-remove" @click="remove(i)">外す</button>
          </li>
        </ul>
        <div class="flex flex-wrap gap-2">
          <button class="px-3 py-1 rounded border hover:bg-gray-50 disabled:opacity-50" :disabled="!!busy" data-testid="sheet-add-file" @click="add(pickSheetFiles)">ファイルを足す</button>
          <button class="px-3 py-1 rounded border hover:bg-gray-50 disabled:opacity-50" :disabled="!!busy" data-testid="sheet-add-dir" @click="add(pickSheetDir)">フォルダを足す</button>
        </div>
        <div class="flex flex-wrap items-center gap-2 border-t pt-3">
          <button class="px-2 py-1 rounded border hover:bg-gray-50 disabled:opacity-50" :disabled="!!busy" data-testid="sheet-prev" @click="date = shiftJstDate(date, -1)">前の日</button>
          <input :value="date" type="date" class="rounded border px-2 py-1" :disabled="!!busy" data-testid="sheet-date" @change="setDate(($event.target as HTMLInputElement).value)">
          <button class="px-2 py-1 rounded border hover:bg-gray-50 disabled:opacity-50" :disabled="!!busy" data-testid="sheet-next" @click="date = shiftJstDate(date, 1)">次の日</button>
          <button class="px-4 py-1.5 rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50" :disabled="!!busy || !sources.length" data-testid="sheet-download" @click="check(true)">照合してダウンロード</button>
          <button class="px-4 py-1.5 rounded border border-blue-600 text-blue-700 hover:bg-blue-50 disabled:opacity-50" :disabled="!!busy || !sources.length" data-testid="sheet-check" @click="check(false)">照合</button>
          <span v-if="busy" class="text-gray-500" data-testid="sheet-busy">{{ busy }}</span>
        </div>
        <p class="text-xs text-gray-500">ファイルが 2 つ以上あると、ブラウザが複数のダウンロードの許可を聞くことがあります。「許可」を押してください。</p>
      </template>
      <p v-if="error" class="text-red-700" data-testid="sheet-error">{{ error }}</p>
      <p v-if="callsError" class="text-red-700" data-testid="sheet-calls-error">{{ callsError }}</p>
      <ul v-if="outputs.length" class="space-y-1 rounded bg-gray-50 p-3" data-testid="sheet-outputs">
        <li v-for="(o, i) in outputs" :key="i" data-testid="sheet-output">
          {{ o.name }}
          <button v-if="o.bytes" class="ml-2 text-blue-700 underline" data-testid="sheet-output-again" @click="saveBytes(o.bytes, o.name, 'xlsx')">もう一度ダウンロード</button>
          <span v-else class="ml-2 text-amber-700">出していません: {{ o.note }}</span>
        </li>
      </ul>
    </div>

    <template v-if="books">
      <p v-if="noPosition" class="text-sm text-amber-700" data-testid="sheet-no-position">{{ POSITION_DAYS }} 日より前の電話は車両が分からないので、表に入らず下の一覧に出ます。</p>
      <template v-for="(d, n) in days" :key="n">
        <p v-if="!d.sheets.length" class="text-sm text-gray-500" data-testid="sheet-none">{{ d.book.name }}: {{ d.error || 'この日のシートがありません' }}</p>
        <div v-for="s in d.sheets" :key="s.index" class="bg-white rounded-2xl shadow-sm border overflow-hidden" data-testid="sheet-table">
          <h3 class="px-4 py-3 bg-gray-50 border-b text-sm font-medium text-gray-700" data-testid="sheet-heading">
            {{ s.company }} <span class="ml-1 text-gray-500">{{ s.name }}</span> <span class="ml-1 text-xs text-gray-400">{{ d.book.name }}</span>
            <span v-if="s.date && s.date !== date" class="ml-2 text-xs text-amber-700" data-testid="sheet-other-date">シートの日付は {{ jstMonthDay(s.date) }}</span>
          </h3>
          <div class="overflow-x-auto">
            <table class="w-full text-sm">
              <thead>
                <tr class="border-b text-left text-gray-400 whitespace-nowrap">
                  <th class="py-2 px-3 font-medium">車番</th>
                  <th class="py-2 px-3 font-medium">乗務員 (参考)</th>
                  <th class="py-2 px-3 font-medium">運行状況</th>
                  <th v-for="k in KINDS" :key="k.key" class="py-2 px-3 font-medium">{{ k.label }}</th>
                  <th class="py-2 px-3 font-medium">印なしの電話</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="r in s.rows" :key="r.row" class="border-b border-gray-100 align-top" data-testid="sheet-row">
                  <td class="py-2 px-3 whitespace-pre-line">{{ r.vehicle }}</td>
                  <td class="py-2 px-3 whitespace-pre-line">{{ r.driver }}</td>
                  <td class="py-2 px-3 whitespace-pre-line">{{ r.status }}</td>
                  <td v-for="k in KINDS" :key="k.key" class="py-2 px-3 whitespace-nowrap">
                    <p v-for="c in callsOfKind(callsOf(r.key), k.key)" :key="c.id">{{ callTime(c) }}<span class="ml-1 text-xs text-gray-400">{{ callName(c) }}</span></p>
                  </td>
                  <td class="py-2 px-3">
                    <div v-for="c in unmarked(callsOf(r.key))" :key="c.id" class="flex flex-wrap items-center gap-x-2 text-xs text-amber-700" data-testid="sheet-unmarked">
                      {{ callTime(c) }} {{ callName(c) }}<PhoneCallTenkoKinds :call="c" @saved="loadCalls" />
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </template>

      <details v-if="matched.rest.length" class="bg-white rounded-2xl shadow-sm border p-4 text-sm" data-testid="sheet-rest">
        <summary class="cursor-pointer text-gray-600">どの行の車両にも当たらなかった電話 {{ matched.rest.length }} 件</summary>
        <ul class="mt-2 divide-y">
          <li v-for="c in matched.rest" :key="c.id" class="py-1 flex flex-wrap items-center gap-x-3" data-testid="sheet-rest-row">
            <span>{{ callTime(c) }}</span><span>{{ callName(c) }}</span>
            <span class="text-xs text-gray-500">{{ c.position?.vehicle_name || '車両が分かりません' }}</span>
            <PhoneCallTenkoKinds :call="c" @saved="loadCalls" />
          </li>
        </ul>
      </details>
    </template>
  </section>
</template>
