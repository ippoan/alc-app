<script setup lang="ts">
import {
  createVeinDeviceExclusion,
  getApprovedVeinTemplates,
  getEmployees,
  getVeinModuleTemplates,
  getVeinTrimCandidates,
  listVeinDeviceExclusions,
  listVeinFleet,
  listVeinRecordTrims,
  type ApiVeinRecordTrim,
  type ApiVeinTrimTemplate,
} from '~/utils/api'
import { MAX_TRIM, REENROLL_MIN, autoSelectBooks, bookLabel, markWithRule, mismatchCountOf, mismatchedWorstFirst, needsReenroll, reenrollListText } from '~/utils/vein-trim-view'
import { sameVeinDevice, veinDeviceLabel } from '~/utils/vein-device-label'
import { executeTrimPlans, planTrimAll, revertAllTrims, type DevicePlan } from '~/utils/vein-trim-all'
import { UNNAMED_DEVICE } from '~/utils/device-name'

/**
 * 指静脈の登録を人ごとに見る (管理者のタブ。Refs ippoan/alc-app#745)。端末を選ばず、承認済みの乗務員 1 人が 1 行。
 * 登録した端末はサーバーの記録 (`GET /api/vein/module-templates` の `registered_device_id`) から取り、本の判定はその端末の
 * 記録 (`pick: 'own'`) で `GET /api/vein/record-trims/candidates` (partner_id なし) を引く。
 * - 合わない本 1〜2 本: 登録した端末の分から抜く候補 (自動で選ぶ)。3 本以上: 登録し直し (自動では選ばない)
 * - 「登録した端末以外から一時除外」: 端末の一覧のうち登録した端末以外の全端末へ一時除外を 1 人 1 クリックで
 */
const { keyLabelOf, nameOf } = useDeviceNames()

/** 並列で取る人数 */
const CONCURRENCY = 4

interface ExcludeState {
  confirming: boolean
  running: boolean
  message: string | null
  errors: string[]
}

interface Row {
  employeeId: string
  name: string
  /** 登録した端末の id (サーバーの記録から。分からなければ null) */
  registered: string | null
  /** 抜いた本を除いた残りの本の判定 (判定・自動選択・合わない本の数はこれで見る) */
  templates: ApiVeinTrimTemplate[]
  /** 登録した端末の記録から抜いた本 (`index`)。抜いていなければ空 */
  removed: number[]
  /** 抜いている記録 (登録した端末の分) */
  trim: ApiVeinRecordTrim | null
  /** 抜いた本も含む全部の本 (表示用) */
  all: ApiVeinTrimTemplate[]
  books: number[]
  checked: boolean
  reenroll: boolean
  trims: ApiVeinRecordTrim[]
  excludedOn: string[]
  error: string | null
  done: boolean
  ex: ExcludeState
}

const rows = ref<Row[]>([])
const fleet = ref<{ id: string, label: string }[]>([])
const loading = ref(false)
const loadError = ref<string | null>(null)
const busy = ref(false)
const message = ref<string | null>(null)
const copyMessage = ref<string | null>(null)

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** 端末の名前: 端末の一覧の名前 → 機体の鍵のラベル → 端末の登録簿の名前 → 短い表記 (「端末の指静脈」のタブと同じ出し方) */
function deviceLabel(id: string | null | undefined): string {
  if (!id) return '不明'
  const hit = fleet.value.find(f => sameVeinDevice(f.id, id))
  if (hit?.label) return hit.label
  const named = nameOf(id)
  return keyLabelOf(id) ?? (named !== UNNAMED_DEVICE ? named : veinDeviceLabel(id))
}

async function load(): Promise<void> {
  loading.value = true
  loadError.value = null
  message.value = null
  planned.value = null
  try {
    const [approved, employees, records, devs, exclusions, trims] = await Promise.all([
      getApprovedVeinTemplates(),
      getEmployees().catch(() => []),
      getVeinModuleTemplates('admin'),
      listVeinFleet().then(r => r.devices).catch(() => []),
      listVeinDeviceExclusions().catch(() => []),
      listVeinRecordTrims().catch(() => []),
    ])
    fleet.value = devs.map(d => ({ id: d.device_id, label: d.label || '' }))
    const names = new Map(employees.map(e => [e.id, e.name]))
    const registered = new Map(records.templates.map(r => [r.employee_id, r.registered_device_id ?? null]))
    const ids = [...new Set(approved.map(a => a.employee_id))]
    const built = new Map<string, Row>()
    const make = (id: string, all: ApiVeinTrimTemplate[], error: string | null): Row => {
      const reg = registered.get(id) ?? null
      const mine = trims.filter(t => t.employee_id === id)
      // 抜いた後の記録で見る: 登録した端末の分の抜いた本を除く (候補の応答は抜く前の記録の判定のため)
      const trim = mine.find(t => sameVeinDevice(t.device_id, reg)) ?? null
      const removed = trim?.removed_indexes ?? []
      const templates = all.filter(t => !removed.includes(t.index))
      const books = removed.length > 0 ? [] : autoSelectBooks(templates)
      return {
        employeeId: id,
        name: names.get(id) || '(名前不明)',
        registered: reg,
        templates,
        removed,
        trim,
        all,
        books,
        checked: books.length > 0,
        reenroll: needsReenroll(templates),
        trims: mine,
        excludedOn: exclusions.filter(x => x.employee_id === id).map(x => x.device_id),
        error,
        done: false,
        ex: { confirming: false, running: false, message: null, errors: [] },
      }
    }
    let next = 0
    async function worker(): Promise<void> {
      while (next < ids.length) {
        const id = ids[next++]!
        const dev = registered.get(id)
        if (!dev) {
          built.set(id, make(id, [], null))
          continue
        }
        try {
          const c = await getVeinTrimCandidates(id, dev, undefined, 'own')
          built.set(id, make(id, c?.templates ?? [], null))
        }
        catch (e) {
          built.set(id, make(id, [], `読み込めませんでした: ${messageOf(e)}`))
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, ids.length) }, worker))
    rows.value = ids.map(id => built.get(id)!)
  }
  catch (e) {
    loadError.value = `一覧を読み込めませんでした: ${messageOf(e)}`
  }
  finally {
    loading.value = false
  }
}

onMounted(load)

function mismatchCount(r: Row): number {
  return mismatchCountOf(r.templates)
}

/** 状態: 問題なし / 本を抜く候補 1〜2 本 / 登録し直し (3 本以上) */
function statusOf(r: Row): string {
  if (!r.registered) return '登録した端末が不明'
  if (r.all.length === 0) return '判定なし'
  if (r.removed.length > 0) return `抜き済み (${r.removed.length} 本)`
  if (r.reenroll) return '登録し直し'
  const n = mismatchCount(r)
  return n === 0 ? '問題なし' : `本を抜く候補 ${n} 本`
}

function toggleBook(r: Row, index: number, on: boolean): void {
  r.books = on ? [...r.books, index] : r.books.filter(i => i !== index)
  r.checked = r.books.length > 0
}

function bookDisabled(r: Row, index: number): boolean {
  return busy.value || (r.books.length >= MAX_TRIM && !r.books.includes(index))
}

function reselect(r: Row): void {
  r.books = mismatchedWorstFirst(r.templates).slice(0, MAX_TRIM).map(t => t.index)
  r.checked = r.books.length > 0
}

const reenrollRows = computed(() => rows.value.filter(r => r.reenroll))

async function copyReenroll(): Promise<void> {
  const text = reenrollListText(reenrollRows.value.map(r => ({ name: r.name, deviceLabel: deviceLabel(r.registered), mismatch: mismatchCount(r), total: r.templates.length })))
  try {
    await navigator.clipboard.writeText(text)
    copyMessage.value = 'コピーしました'
  }
  catch {
    copyMessage.value = 'コピーできませんでした'
  }
}

/** 抜ける状態の人 (登録した端末が分かり、チェック済みで、全部の本は抜かない) */
const targets = computed(() => rows.value.filter(r => r.registered && r.removed.length === 0 && r.checked && r.books.length > 0 && r.books.length < r.templates.length))
const totalBooks = computed(() => targets.value.reduce((n, r) => n + r.books.length, 0))

/** 確認に出す計画 (人ごと・端末ごと) */
const planned = ref<{ employeeId: string, name: string, plans: DevicePlan[] }[] | null>(null)

/** 抜く計画を作って確認を出す。端末ごとに候補を取り、その端末の記録の判定で本を選ぶ (手で選んだ本は登録した端末にだけその番号) */
async function preparePlan(): Promise<void> {
  busy.value = true
  message.value = null
  try {
    const out: { employeeId: string, name: string, plans: DevicePlan[] }[] = []
    for (const r of targets.value) {
      const devs = fleet.value.map(f => ({ id: f.id, label: deviceLabel(f.id) }))
      const plans = await planTrimAll(r.employeeId, devs, {
        manual: { deviceId: r.registered!, books: r.books },
        pickOf: id => sameVeinDevice(id, r.registered) ? 'own' : undefined,
      })
      out.push({ employeeId: r.employeeId, name: r.name, plans })
    }
    planned.value = out
  }
  finally {
    busy.value = false
  }
}

/** 確認のとおりに、人ごと・端末ごとに順に抜く。失敗は端末ごとに行へ出して続け、終わったら読み直す */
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
  for (const r of rows.value) r.error = failed.get(r.employeeId) ?? r.error
  message.value = `${ok} 台の端末で抜きました${failed.size ? `。${failed.size} 人は失敗した端末があります` : ''}`
  busy.value = false
}

/** その人の全端末の抜いた印を 1 回で戻して読み直す */
async function revertTrim(r: Row): Promise<void> {
  if (!r.trim) return
  busy.value = true
  try {
    await revertAllTrims(r.employeeId)
    await load()
  }
  catch (e) {
    r.error = `元に戻せませんでした: ${messageOf(e)}`
  }
  finally {
    busy.value = false
  }
}

/** 登録した端末以外の全端末 */
function othersOf(r: Row): { id: string, label: string }[] {
  return fleet.value.filter(f => !sameVeinDevice(f.id, r.registered)).map(f => ({ id: f.id, label: deviceLabel(f.id) }))
}

/** 登録した端末以外から一時除外する (除外済みは飛ばし、失敗した端末は出して続ける) */
async function excludeOthers(r: Row): Promise<void> {
  const st = r.ex
  st.confirming = false
  st.running = true
  st.message = null
  st.errors = []
  let done = 0
  let skipped = 0
  try {
    const existing = await listVeinDeviceExclusions()
    for (const o of othersOf(r)) {
      if (existing.some(x => x.employee_id === r.employeeId && sameVeinDevice(x.device_id, o.id))) {
        skipped++
        continue
      }
      try {
        await createVeinDeviceExclusion(r.employeeId, o.id)
        r.excludedOn.push(o.id)
        done++
      }
      catch (e) {
        st.errors.push(`${o.label}: ${messageOf(e)}`)
      }
    }
    st.message = `${done} 台から除外しました${skipped ? ` (${skipped} 台は除外済み)` : ''}${st.errors.length ? `。${st.errors.length} 台は失敗しました` : ''}`
  }
  catch (e) {
    st.errors.push(`除外の一覧を読み込めませんでした: ${messageOf(e)}`)
  }
  finally {
    st.running = false
  }
}

function detailLink(r: Row) {
  return { path: '/admin/vein-exclusions', query: { employee_id: r.employeeId, device_id: r.registered ?? '' } }
}
</script>

<template>
  <div class="space-y-3 rounded-lg border border-gray-200 bg-white p-3 text-sm text-gray-800" data-testid="vrl-root">
    <p class="text-xs text-gray-600">
      承認済みの乗務員ごとに、登録した端末の記録の本の判定です。○ は端末の照合と同じ規則で本人の他の本と合う本、× は合わない本、− はまったく似ていない本です。合わない本が 1〜2 本の人は抜く候補を選んであり、{{ REENROLL_MIN }} 本以上の人は登録し直しです
    </p>
    <p v-if="loadError" data-testid="vrl-load-error" class="text-red-600">{{ loadError }}</p>
    <p v-if="loading" class="text-gray-500">読み込み中...</p>

    <div v-if="!loading" data-testid="vrl-reenroll" class="space-y-1 rounded-lg border border-amber-300 bg-amber-50 p-2">
      <p class="font-semibold text-amber-800">登録し直しが要る人 (合わない本が {{ REENROLL_MIN }} 本以上)</p>
      <p v-if="reenrollRows.length === 0" data-testid="vrl-reenroll-none" class="text-xs text-gray-600">ありません</p>
      <template v-else>
        <ul class="text-xs">
          <li v-for="r in reenrollRows" :key="r.employeeId" data-testid="vrl-reenroll-row">{{ r.name }} ・ 合わない本 {{ mismatchCount(r) }}/{{ r.templates.length }} ・ {{ deviceLabel(r.registered) }}</li>
        </ul>
        <button data-testid="vrl-reenroll-copy" class="rounded border border-gray-400 px-2 py-0.5 text-xs" @click="copyReenroll">一覧をコピー</button>
        <span v-if="copyMessage" data-testid="vrl-reenroll-copied" class="ml-2 text-xs text-green-700">{{ copyMessage }}</span>
      </template>
    </div>

    <p v-if="!loading && rows.length === 0 && !loadError" data-testid="vrl-empty" class="text-gray-500">承認済みの登録はありません</p>

    <table v-if="rows.length" class="w-full text-left text-xs">
      <thead class="text-gray-500">
        <tr>
          <th class="py-1 pr-2 font-medium">抜く</th>
          <th class="py-1 pr-2 font-medium">名前</th>
          <th class="py-1 pr-2 font-medium">登録した端末</th>
          <th class="py-1 pr-2 font-medium">各本の判定</th>
          <th class="py-1 pr-2 font-medium">合わない本</th>
          <th class="py-1 pr-2 font-medium">状態</th>
          <th class="py-1 pr-2 font-medium">抜いている本</th>
          <th class="py-1 pr-2 font-medium">除外している端末</th>
          <th class="py-1 font-medium">操作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="r in rows" :key="r.employeeId" data-testid="vrl-row" class="border-t border-gray-100 align-top">
          <td class="py-2 pr-2">
            <input v-model="r.checked" type="checkbox" data-testid="vrl-check" :disabled="busy || !r.registered || r.templates.length === 0 || r.removed.length > 0">
          </td>
          <td class="py-2 pr-2">
            <NuxtLink :to="detailLink(r)" data-testid="vrl-detail" class="text-blue-700 underline">{{ r.name }}</NuxtLink>
            <p v-if="r.error" data-testid="vrl-error" class="text-red-600">{{ r.error }}</p>
          </td>
          <td class="py-2 pr-2" data-testid="vrl-registered">{{ deviceLabel(r.registered) }}</td>
          <td class="py-2 pr-2">
            <template v-for="t in r.all" :key="t.index">
              <span v-if="r.removed.includes(t.index)" data-testid="vrl-book-removed" class="mr-2 whitespace-nowrap text-gray-400">{{ t.index + 1 }} 抜き済み</span>
              <span v-else data-testid="vrl-book" class="mr-2 inline-flex items-center gap-0.5 whitespace-nowrap">
                <input
                  type="checkbox"
                  data-testid="vrl-book-check"
                  :checked="r.books.includes(t.index)"
                  :disabled="bookDisabled(r, t.index) || r.removed.length > 0"
                  @change="toggleBook(r, t.index, ($event.target as HTMLInputElement).checked)"
                >{{ t.index + 1 }}{{ markWithRule(t.self) }}
              </span>
            </template>
            <button v-if="mismatchCount(r) > 0" class="ml-1 text-gray-500 underline" data-testid="vrl-reselect" :disabled="busy" @click="reselect(r)">合わない本を選ぶ</button>
          </td>
          <td class="py-2 pr-2" data-testid="vrl-mismatch">{{ mismatchCount(r) }}</td>
          <td class="py-2 pr-2" data-testid="vrl-status" :class="r.reenroll ? 'font-bold text-amber-700' : ''">{{ statusOf(r) }}</td>
          <td class="py-2 pr-2">
            <span data-testid="vrl-trimmed">{{ r.trims.map(t => t.removed_indexes.map(bookLabel).join(', ')).join(' / ') }}</span>
            <button v-if="r.trim" data-testid="vrl-revert" :disabled="busy" class="ml-1 rounded border border-gray-300 px-2 py-0.5" @click="revertTrim(r)">元に戻す</button>
          </td>
          <td class="py-2 pr-2" data-testid="vrl-excluded">{{ r.excludedOn.map(deviceLabel).join(', ') }}</td>
          <td class="py-2">
            <button
              data-testid="vrl-exclude"
              :disabled="r.ex.running || !r.registered || othersOf(r).length === 0"
              class="rounded border border-red-600 px-2 py-0.5 text-red-700 disabled:opacity-50"
              @click="r.ex.confirming = true"
            >
              登録した端末以外から一時除外
            </button>
            <div v-if="r.ex.confirming" data-testid="vrl-exclude-confirm" class="mt-1 space-y-1 rounded border border-amber-300 bg-white p-2">
              <p>{{ r.name }} を {{ deviceLabel(r.registered) }} 以外の {{ othersOf(r).length }} 台から一時除外します</p>
              <ul class="list-disc pl-4" data-testid="vrl-exclude-devices"><li v-for="o in othersOf(r)" :key="o.id">{{ o.label }}</li></ul>
              <button data-testid="vrl-exclude-ok" class="mr-2 rounded bg-red-600 px-2 py-0.5 text-white" @click="excludeOthers(r)">除外する</button>
              <button data-testid="vrl-exclude-cancel" class="rounded border border-gray-300 px-2 py-0.5" @click="r.ex.confirming = false">やめる</button>
            </div>
            <p v-if="r.ex.message" data-testid="vrl-exclude-message" class="text-green-700">
              {{ r.ex.message }}
              <NuxtLink :to="detailLink(r)" data-testid="vrl-exclude-revert" class="ml-1 text-blue-700 underline">除外を戻す (除外の一覧へ)</NuxtLink>
            </p>
            <p v-for="(err, i) in r.ex.errors" :key="i" data-testid="vrl-exclude-error" class="text-red-600">{{ err }}</p>
          </td>
        </tr>
      </tbody>
    </table>

    <div v-if="rows.length" class="space-y-2">
      <button
        data-testid="vrl-bulk"
        :disabled="busy || loading || targets.length === 0"
        class="rounded-lg bg-red-600 px-4 py-2 text-white hover:bg-red-700 disabled:opacity-50"
        @click="preparePlan"
      >
        選んだ人の本をまとめて抜く
      </button>
      <VeinTrimPlanConfirm v-if="planned" :people="planned" :busy="busy" @ok="bulkTrim" @cancel="planned = null" />
      <p v-if="message" data-testid="vrl-message" class="text-green-700">{{ message }}</p>
    </div>
  </div>
</template>
