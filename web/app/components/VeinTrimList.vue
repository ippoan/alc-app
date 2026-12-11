<script setup lang="ts">
import {
  getVeinTrimCandidates,
  type ApiVeinActiveTrim,
  type ApiVeinTrimTemplate,
} from '~/utils/api'
import { executeTrimPlans, planTrimAll, revertAllTrims, type DevicePlan } from '~/utils/vein-trim-all'
import { MAX_TRIM, REENROLL_MIN, autoSelectBooks, bookLabel, markWithRule, mismatchCountOf, mismatchedWorstFirst, needsReenroll, reenrollListText } from '~/utils/vein-trim-view'

/**
 * 端末 1 台の「記録の本の確認」の一覧 (Refs ippoan/alc-app#745)。管理者のタブ「端末の指静脈」の端末ごとの枠から開く。
 * 承認済みの乗務員ごとに、その端末へ配っている記録の本の判定 (○ 規則 / × / −) を並べ、合わない本 (× と −) を悪い順に
 * 最大 2 本ずつ自動で選んで、選んだ人の本をまとめて抜く。合わない本が無い人は選ばない。
 * 判定は GET /api/vein/record-trims/candidates (partner_id なし)、抜く・戻すは 1 人用の表 (`/admin/vein-exclusions`) と同じ API
 */
const props = defineProps<{
  deviceId: string
  /** 端末の名前 (登録し直しの一覧に出す。無ければ端末の id) */
  deviceLabel?: string
  /** 端末の一覧 (全端末)。「抜く」はこの全端末に、端末ごとの記録の判定で効かせる。無ければこの端末だけ */
  allDevices?: { id: string, label: string }[]
  /** 承認済みの乗務員 (id と名前) */
  people: { employeeId: string, name: string }[]
}>()

/** 並列で取る人数 */
const CONCURRENCY = 4

interface Row {
  employeeId: string
  name: string
  templates: ApiVeinTrimTemplate[]
  activeTrim: ApiVeinActiveTrim | null
  /** 抜く本 (`index`、最大 MAX_TRIM) */
  books: number[]
  /** 登録し直しが要る人 (合わない本が 3 本以上) か */
  reenroll: boolean
  /** この人の本を抜く対象にするか */
  checked: boolean
  error: string | null
  done: boolean
}

const rows = ref<Row[]>([])
const loading = ref(false)
const loadError = ref<string | null>(null)
const busy = ref(false)
const message = ref<string | null>(null)

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** 1 人分の行を作る。合わない本が無い人は選ばない */
function makeRow(employeeId: string, name: string, templates: ApiVeinTrimTemplate[], activeTrim: ApiVeinActiveTrim | null): Row {
  const books = autoSelectBooks(templates)
  return { employeeId, name, templates, activeTrim, books, reenroll: needsReenroll(templates), checked: books.length > 0, error: null, done: false }
}

async function load(): Promise<void> {
  const target = props.deviceId
  loading.value = true
  loadError.value = null
  message.value = null
  planned.value = null
  try {
    const names = new Map(props.people.map(p => [p.employeeId, p.name]))
    const ids = [...names.keys()]
    const built: Row[] = []
    let next = 0
    async function worker(): Promise<void> {
      while (next < ids.length) {
        const id = ids[next++]!
        const name = names.get(id) || '(名前不明)'
        try {
          const c = await getVeinTrimCandidates(id, target, undefined)
          if (c) built.push(makeRow(id, name, c.templates, c.active_trim))
        }
        catch (e) {
          built.push({ ...makeRow(id, name, [], null), error: `読み込めませんでした: ${messageOf(e)}` })
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, ids.length) }, worker))
    if (target !== props.deviceId) return
    rows.value = ids.map(id => built.find(r => r.employeeId === id)).filter((r): r is Row => !!r)
  }
  catch (e) {
    loadError.value = `一覧を読み込めませんでした: ${messageOf(e)}`
  }
  finally {
    loading.value = false
  }
}

onMounted(load)

/** 本ごとのチェック。最大 2 本・全部は抜けない */
function toggleBook(row: Row, index: number, on: boolean): void {
  row.books = on ? [...row.books, index] : row.books.filter(i => i !== index)
  row.checked = row.books.length > 0
}

function bookDisabled(row: Row, index: number): boolean {
  return busy.value || (row.books.length >= MAX_TRIM && !row.books.includes(index))
}

/** 抜ける状態の人 (チェック済みで、全部の本は抜かない) */
const targets = computed(() => rows.value.filter(r => r.checked && r.books.length > 0 && r.books.length < r.templates.length))

function mismatchCount(row: Row): number {
  return mismatchCountOf(row.templates)
}

/** 合わない本を悪い順に最大 2 本に選び直す */
function reselect(row: Row): void {
  row.books = mismatchedWorstFirst(row.templates).slice(0, MAX_TRIM).map(t => t.index)
  row.checked = row.books.length > 0
}

/** 確認に出す計画 (人ごと・端末ごと) */
const planned = ref<{ employeeId: string, name: string, plans: DevicePlan[] }[] | null>(null)

/** 抜く計画を作って確認を出す (端末ごとに候補を取り、その端末の記録の判定で本を選ぶ。手で選んだ本はこの端末にだけその番号) */
async function preparePlan(): Promise<void> {
  busy.value = true
  message.value = null
  try {
    const devs = props.allDevices?.length ? props.allDevices : [{ id: props.deviceId, label: props.deviceLabel || props.deviceId }]
    const out: { employeeId: string, name: string, plans: DevicePlan[] }[] = []
    for (const r of targets.value) {
      out.push({ employeeId: r.employeeId, name: r.name, plans: await planTrimAll(r.employeeId, devs, { manual: { deviceId: props.deviceId, books: r.books } }) })
    }
    planned.value = out
  }
  finally {
    busy.value = false
  }
}

/** 確認のとおりに端末ごとに順に抜く。失敗は端末ごとに行へ出して続け、終わったら読み直す */
async function bulkTrim(): Promise<void> {
  const people = planned.value ?? []
  planned.value = null
  busy.value = true
  message.value = null
  let ok = 0
  const failed = new Map<string, string>()
  for (const p of people) {
    ok += await executeTrimPlans(p.employeeId, p.plans)
    const errs = p.plans.filter(d => d.error).map(d => `${d.label}: ${d.error}`)
    if (errs.length) failed.set(p.employeeId, errs.join(' / '))
  }
  await load()
  for (const r of rows.value) {
    const err = failed.get(r.employeeId)
    if (err) r.error = err
  }
  message.value = `${ok} 台の端末で抜きました${failed.size ? `。${failed.size} 人は失敗した端末があります` : ''}`
  busy.value = false
}

async function revert(row: Row): Promise<void> {
  if (!row.activeTrim) return
  busy.value = true
  try {
    await revertAllTrims(row.employeeId)
    await load()
  }
  catch (e) {
    row.error = `元に戻せませんでした: ${messageOf(e)}`
  }
  finally {
    busy.value = false
  }
}

/** 登録し直しが要る人 */
const reenrollRows = computed(() => rows.value.filter(r => r.reenroll))
const copyMessage = ref<string | null>(null)

/** 登録し直しが要る人の一覧をクリップボードへ (現場に送る) */
async function copyReenroll(): Promise<void> {
  const label = props.deviceLabel || props.deviceId
  const text = reenrollListText(reenrollRows.value.map(r => ({ name: r.name, deviceLabel: label, mismatch: mismatchCount(r), total: r.templates.length })))
  try {
    await navigator.clipboard.writeText(text)
    copyMessage.value = 'コピーしました'
  }
  catch {
    copyMessage.value = 'コピーできませんでした'
  }
}

function detailLink(row: Row) {
  return { path: '/admin/vein-exclusions', query: { employee_id: row.employeeId, device_id: props.deviceId } }
}
</script>

<template>
  <div class="mb-3 space-y-3 rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm text-gray-800" data-testid="vtl-root">
      <p data-testid="vtl-explain" class="text-xs text-gray-600">
        ○ は端末の照合と同じ規則で本人の他の本と合う本、× は合わない本、− はまったく似ていない本です。合わない本がある人は、悪い順に最大 {{ MAX_TRIM }} 本を抜く候補として選んであります
      </p>
      <p v-if="loadError" data-testid="vtl-load-error" class="text-red-600">{{ loadError }}</p>
      <p v-if="loading" class="text-gray-500">読み込み中...</p>
      <p v-else-if="rows.length === 0 && !loadError" data-testid="vtl-empty" class="text-gray-500">この端末に配っている承認済みの記録はありません</p>

      <div v-if="!loading" data-testid="vtl-reenroll" class="space-y-1 rounded-lg border border-amber-300 bg-amber-50 p-2">
        <p class="font-semibold text-amber-800">登録し直しが要る人 (合わない本が {{ REENROLL_MIN }} 本以上)</p>
        <p v-if="reenrollRows.length === 0" data-testid="vtl-reenroll-none" class="text-xs text-gray-600">ありません</p>
        <template v-else>
          <ul class="text-xs">
            <li v-for="r in reenrollRows" :key="r.employeeId" data-testid="vtl-reenroll-row">{{ r.name }} ・ 合わない本 {{ mismatchCount(r) }}/{{ r.templates.length }} ・ {{ props.deviceLabel || props.deviceId }}</li>
          </ul>
          <button data-testid="vtl-reenroll-copy" class="rounded border border-gray-400 px-2 py-0.5 text-xs" @click="copyReenroll">一覧をコピー</button>
          <span v-if="copyMessage" data-testid="vtl-reenroll-copied" class="ml-2 text-xs text-green-700">{{ copyMessage }}</span>
        </template>
      </div>

      <table v-if="rows.length" class="w-full text-left">
        <thead class="text-gray-500">
          <tr>
            <th class="py-1 pr-2 font-medium">抜く</th>
            <th class="py-1 pr-2 font-medium">名前</th>
            <th class="py-1 pr-2 font-medium">各本の判定</th>
            <th class="py-1 pr-2 font-medium">合わない本</th>
            <th class="py-1 font-medium">抜いている記録</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in rows" :key="r.employeeId" data-testid="vtl-row" class="border-t border-gray-100 align-top">
            <td class="py-2 pr-2">
              <input v-model="r.checked" type="checkbox" data-testid="vtl-check" :disabled="busy || mismatchCount(r) === 0 && r.books.length === 0">
            </td>
            <td class="py-2 pr-2">
              <NuxtLink :to="detailLink(r)" data-testid="vtl-detail" class="text-blue-700 underline">{{ r.name }}</NuxtLink>
              <span v-if="r.reenroll" data-testid="vtl-reenroll-mark" class="ml-1 rounded bg-amber-100 px-1 text-xs text-amber-800">登録し直し</span>
              <p v-if="r.error" data-testid="vtl-error" class="text-xs text-red-600">{{ r.error }}</p>
              <p v-else-if="r.done" class="text-xs text-green-700">抜きました</p>
            </td>
            <td class="py-2 pr-2">
              <span v-for="t in r.templates" :key="t.index" data-testid="vtl-book" class="mr-2 inline-flex items-center gap-0.5 whitespace-nowrap text-xs">
                <input
                  type="checkbox"
                  data-testid="vtl-book-check"
                  :checked="r.books.includes(t.index)"
                  :disabled="bookDisabled(r, t.index)"
                  @change="toggleBook(r, t.index, ($event.target as HTMLInputElement).checked)"
                >{{ t.index + 1 }}{{ markWithRule(t.self) }}
              </span>
              <button v-if="mismatchCount(r) > 0" class="ml-1 text-xs text-gray-500 underline" data-testid="vtl-reselect" :disabled="busy" @click="reselect(r)">合わない本を選ぶ</button>
            </td>
            <td class="py-2 pr-2" data-testid="vtl-mismatch">{{ mismatchCount(r) }}</td>
            <td class="py-2">
              <template v-if="r.activeTrim">
                <span data-testid="vtl-active" class="text-xs">{{ r.activeTrim.removed_indexes.map(bookLabel).join(', ') }}</span>
                <button data-testid="vtl-revert" :disabled="busy" class="ml-1 rounded border border-gray-300 px-2 py-0.5 text-xs" @click="revert(r)">元に戻す</button>
              </template>
            </td>
          </tr>
        </tbody>
      </table>

      <div v-if="rows.length" class="space-y-2">
        <button
          data-testid="vtl-bulk"
          :disabled="busy || loading || targets.length === 0"
          class="rounded-lg bg-red-600 px-4 py-2 text-white hover:bg-red-700 disabled:opacity-50"
          @click="preparePlan"
        >
          選んだ人の本をまとめて抜く
        </button>
        <VeinTrimPlanConfirm v-if="planned" :people="planned" :busy="busy" @ok="bulkTrim" @cancel="planned = null" />
        <p v-if="message" data-testid="vtl-message" class="text-green-700">{{ message }}</p>
      </div>
  </div>
</template>
