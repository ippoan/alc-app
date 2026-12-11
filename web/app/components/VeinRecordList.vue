<script setup lang="ts">
import {
  createVeinDeviceExclusion,
  getApprovedVeinTemplates,
  getEmployees,
  getVeinModuleTemplates,
  createVeinBaseTrim,
  getVeinBaseTrimCandidates,
  listVeinDeviceExclusions,
  getVeinServedDevices,
  getVeinTrimCandidates,
  createVeinRecordTrim,
  revertVeinRecordTrim,
  listVeinFleet,
  revertVeinBaseTrim,
  type ApiVeinServedDevice,
  type ApiVeinTrimTemplate,
  type VeinFleetDevice,
} from '~/utils/api'
import { MIN_REMAIN, REENROLL_MIN, autoSelectBooks, baseTrimErrorText, bookLabel, deviceRecordOf, judgedRecordText, markWithRule, maxRemovable, mismatchCountOf, mismatchedWorstFirst, needsReenroll, reenrollListText, formatJst, removedSummary, servedRecordText, servedSyncText, servedWarning } from '~/utils/vein-trim-view'
import { sameVeinDevice, veinDeviceLabel } from '~/utils/vein-device-label'
import { UNNAMED_DEVICE } from '~/utils/device-name'

/**
 * 指静脈の登録を人ごとに見る (管理者のタブ。Refs ippoan/alc-app#745)。端末を選ばず、承認済みの乗務員 1 人が 1 行。
 * 登録した端末はサーバーの記録 (`GET /api/vein/module-templates` の `registered_device_id`) から取る (一時除外の「登録した端末以外」に使う)。
 * 本の判定は、その人の登録した端末で実際に使っている記録で見る。その端末に端末ごとの記録 (`own` / `other` / `trimmed`) があれば
 * `GET /api/vein/record-trims/candidates`、無ければ基の記録 (`GET /api/vein/templates/{id}/base-trim`)。どちらかは行の印に出す。
 * 「抜く」は判定している記録に対して行う: 基の記録の行は基の記録を書き換える (`POST .../base-trim`。全端末に効く)、
 * 端末の記録の行はその端末の印 (`POST /api/vein/record-trims`。その端末と、その記録を引き継いでいる端末に効く)
 * - 合わない本 1〜2 本: 基の記録から抜く候補 (自動で選ぶ)。3 本以上: 登録し直し (自動では選ばない)
 * - 抜けるのは最大 2 本・残り 4 本以上 (元の本が 4 本以下なら画面では抜けない。5 本なら 1 本まで)
 * - 「登録した端末以外から一時除外」: 端末の一覧のうち登録した端末以外の全端末へ一時除外を 1 人 1 クリックで
 * - 「端末」の欄 (開閉): その人の記録を各端末へ何として配っているか (`GET /api/vein/templates/{id}/served-devices`) と、
 *   端末が最後に書き直したと報告した版・時刻 (済み / 未 (古い版) / 報告なし)。基の外しが効いていない端末は注意を出す。
 *   端末ごとの配信は読み込み時に全員分を取り (基の判定と同じ並列)、上部の「人 × 端末」の表 (`VeinDeviceMatrix`) と共有する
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

/** 「端末」の欄 (開いたときに 1 人分を取る) */
interface DevState {
  open: boolean
  loading: boolean
  error: string | null
  devices: ApiVeinServedDevice[] | null
}

/** 端末の記録を判定している行の印 (基の記録の行は null) */
interface DeviceSource {
  updatedAt: string | null
  /** その端末で効いている印 (`record-trims`) の id。印が無い (端末の記録のまま・引き継ぎ元の印) なら null */
  trimId: string | null
  /** 引き継ぎ元の端末の印で外してある記録か (戻すのは引き継ぎ元の端末の行) */
  fromSource: boolean
}

interface Row {
  employeeId: string
  name: string
  /** 登録した端末の id (サーバーの記録から。分からなければ null) */
  registered: string | null
  /** 抜いた本を除いた残りの本の判定 (判定・自動選択・合わない本の数はこれで見る) */
  templates: ApiVeinTrimTemplate[]
  /** 判定している記録が端末の記録のとき、その印 (基の記録なら null。基を書き換える操作は null の行だけ) */
  device: DeviceSource | null
  /** 抜いている本 (元の記録の中の位置。基の記録の行は基から抜いた本、端末の記録の行は端末の記録から外してある本)。無ければ空 */
  removed: number[]
  /** 外した時刻 (外していなければ null) */
  trimmedAt: string | null
  /** 「外す前に戻す」の確認を出しているか */
  revertConfirm: boolean
  /** 抜いた本も含む元の記録の全部の本 (表示と選び直し用) */
  all: ApiVeinTrimTemplate[]
  /** 抜くと選んだ本 (元の記録の位置)。抜いていれば、最初はその本 */
  books: number[]
  checked: boolean
  reenroll: boolean
  excludedOn: string[]
  error: string | null
  done: boolean
  ex: ExcludeState
  dev: DevState
}

const rows = ref<Row[]>([])
const fleet = ref<{ id: string, label: string }[]>([])
const fleetDevices = ref<VeinFleetDevice[]>([])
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
  confirming.value = false
  try {
    const [approved, employees, records, devs, exclusions] = await Promise.all([
      getApprovedVeinTemplates(),
      getEmployees().catch(() => []),
      getVeinModuleTemplates('admin'),
      listVeinFleet().then(r => r.devices).catch(() => []),
      listVeinDeviceExclusions().catch(() => []),
    ])
    fleetDevices.value = devs
    fleet.value = devs.map(d => ({ id: d.device_id, label: d.label || '' }))
    const names = new Map(employees.map(e => [e.id, e.name]))
    const registered = new Map(records.templates.map(r => [r.employee_id, r.registered_device_id ?? null]))
    const ids = [...new Set(approved.map(a => a.employee_id))]
    const built = new Map<string, Row>()
    const make = (id: string, all: ApiVeinTrimTemplate[], removed: number[], trimmedAt: string | null, error: string | null): Row => {
      const reg = registered.get(id) ?? null
      // 抜いた後の記録で見る: 基の記録から抜いている本を除く (応答の templates は元の記録の全本)
      const templates = all.filter(t => !removed.includes(t.index))
      // 抜いている人は自動選択しない。選ぶのは「新しく抜く本」だけ (抜き済みはチェックの対象にしない)
      const books = removed.length > 0 ? [] : autoSelectBooks(templates).slice(0, maxRemovable(all.length))
      return {
        employeeId: id,
        name: names.get(id) || '(名前不明)',
        registered: reg,
        device: null,
        templates,
        removed,
        trimmedAt,
        revertConfirm: false,
        all,
        books,
        checked: books.length > 0,
        reenroll: needsReenroll(templates),
        excludedOn: exclusions.filter(x => x.employee_id === id).map(x => x.device_id),
        error,
        done: false,
        ex: { confirming: false, running: false, message: null, errors: [] },
        dev: { open: false, loading: false, error: null, devices: null },
      }
    }
    let next = 0
    async function worker(): Promise<void> {
      while (next < ids.length) {
        const id = ids[next++]!
        try {
          const c = await getVeinBaseTrimCandidates(id)
          built.set(id, make(id, c?.templates ?? [], c?.base_trim?.removed_indexes ?? [], c?.base_trim?.trimmed_at ?? null, null))
        }
        catch (e) {
          built.set(id, make(id, [], [], null, `読み込めませんでした: ${messageOf(e)}`))
        }
        // 端末ごとの配信も同じ並列で取る (上部の人 × 端末の表と、「端末」の欄が同じデータを使う)
        await fetchServed(built.get(id)!)
        await applyDeviceRecord(built.get(id)!)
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

/**
 * 登録した端末に端末の記録があれば、その記録の枚で判定し直す (無ければ基の記録のまま)。
 * 取れなかったとき・記録が無い (404) ときは基の記録の判定のままにして、取れなかった理由を行に出す
 */
async function applyDeviceRecord(r: Row): Promise<void> {
  const d = deviceRecordOf(r.dev.devices, r.registered)
  if (!d || !r.registered) return
  try {
    const c = await getVeinTrimCandidates(r.employeeId, r.registered)
    if (!c) return
    // 外してある枚: その端末の印 (応答の templates は印を付ける前の全枚)。無ければ引き継ぎ元の印で外してある枚
    const fromSource = !c.active_trim && d.source_trimmed === true
    const removed = c.active_trim?.removed_indexes ?? (fromSource ? d.removed_indexes : [])
    r.device = { updatedAt: d.updated_at, trimId: c.active_trim?.id ?? null, fromSource }
    r.all = c.templates
    r.removed = removed
    r.trimmedAt = c.active_trim?.created_at ?? null
    r.templates = c.templates.filter(t => !removed.includes(t.index))
    r.books = removed.length > 0 ? [] : autoSelectBooks(r.templates).slice(0, maxRemovable(r.all.length))
    r.checked = r.books.length > 0
    r.reenroll = needsReenroll(r.templates)
  }
  catch (e) {
    r.error = `端末の記録を読み込めませんでした (基の記録で判定しています): ${messageOf(e)}`
  }
}

function mismatchCount(r: Row): number {
  return mismatchCountOf(r.templates)
}

/** 状態: 問題なし / 本を抜く候補 1〜2 本 / 登録し直し (3 本以上) */
function statusOf(r: Row): string {
  if (r.all.length === 0) return '判定なし'
  if (r.removed.length > 0) return `${r.removed.length} 枚外し済み`
  if (r.reenroll) return '登録し直し'
  if (r.device) return mismatchCount(r) === 0 ? '問題なし' : `合わない枚 ${mismatchCount(r)} 枚`
  if (!canTrim(r)) return `元の枚が ${r.all.length} 枚のため画面では外せません (登録し直し)`
  const n = mismatchCount(r)
  return n === 0 ? '問題なし' : `枚を外す候補 ${n} 枚`
}

/** 抜ける本の数の上限 (元の本が 4 本以下なら 0 = 画面では抜けない) */
function maxOf(r: Row): number {
  return maxRemovable(r.all.length)
}

function canTrim(r: Row): boolean {
  return maxOf(r) > 0
}

function toggleBook(r: Row, index: number, on: boolean): void {
  r.books = on ? [...r.books, index] : r.books.filter(i => i !== index)
  r.checked = r.books.length > 0
}

/** あと何本抜けるか (抜き済みを含めた合計で上限を見る) */
function roomOf(r: Row): number {
  return Math.max(0, maxOf(r) - r.removed.length)
}

function bookDisabled(r: Row, index: number): boolean {
  return busy.value || !canTrim(r) || (r.books.length >= roomOf(r) && !r.books.includes(index))
}

/** 上限に達していて押せない理由 (抜き済みがあり、もう抜けない) */
function limitNote(r: Row): string | null {
  return r.removed.length > 0 && canTrim(r) && roomOf(r) === 0 ? `既に ${r.removed.length} 枚外しています` : null
}

function reselect(r: Row): void {
  r.books = mismatchedWorstFirst(r.templates).slice(0, roomOf(r)).map(t => t.index)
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

/** 抜ける状態の人 (チェック済みで、上限の本数以内。抜いている人は選び直したとき) */
const targets = computed(() => rows.value.filter(r => r.checked && canTrim(r) && r.books.length > 0 && r.removed.length + r.books.length <= maxOf(r)))
const totalBooks = computed(() => targets.value.reduce((n, r) => n + r.books.length, 0))
/** 抜く人のうち、端末の記録の行 (端末の印にする人) */
const deviceTargets = computed(() => targets.value.filter(r => r.device).length)
const confirming = ref(false)

/**
 * 選んだ人を順に抜く。基の記録の行は基の記録から (全端末に効く)、端末の記録の行はその端末の印として (その端末と引き継いでいる端末に効く)。
 * 失敗した人は行に出して続け、終わったら読み直す。サーバーの断り (4 枚未満など) と 409 の読み直しの案内は行に出す
 */
async function bulkTrim(): Promise<void> {
  confirming.value = false
  busy.value = true
  message.value = null
  const failed = new Map<string, string>()
  let baseOk = 0
  let deviceOk = 0
  for (const r of targets.value) {
    try {
      // どちらも抜く前の記録から組み直すので、追加で抜くときは「抜き済み + 新しく選んだ本」を送る
      const indexes = [...r.removed, ...r.books].sort((a, b) => a - b)
      if (r.device && r.registered) {
        await createVeinRecordTrim(r.employeeId, r.registered, indexes)
        deviceOk++
      }
      else {
        await createVeinBaseTrim(r.employeeId, indexes)
        baseOk++
      }
    }
    catch (e) {
      failed.set(r.employeeId, `外せませんでした: ${baseTrimErrorText(e)}`)
    }
  }
  await load()
  for (const r of rows.value) r.error = failed.get(r.employeeId) ?? r.error
  const done = [
    ...(baseOk > 0 || deviceOk === 0 ? [`${baseOk} 人の基の記録から枚を外しました`] : []),
    ...(deviceOk > 0 ? [`${deviceOk} 人の端末の記録から枚を外しました`] : []),
  ].join('。')
  message.value = `${done}${failed.size ? `。${failed.size} 人は失敗しました` : ''}`
  busy.value = false
}

/** 抜いた本を元に戻して読み直す。基の記録の行は基の記録を、端末の記録の行はその端末の印を戻す */
async function revertTrim(r: Row): Promise<void> {
  r.revertConfirm = false
  if (r.removed.length === 0) return
  busy.value = true
  try {
    if (r.device) await revertVeinRecordTrim(r.device.trimId!)
    else await revertVeinBaseTrim(r.employeeId)
    await load()
  }
  catch (e) {
    r.error = `元に戻せませんでした: ${baseTrimErrorText(e)}`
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

/** 1 人分の端末ごとの配信を取る。端末の一覧はサーバーが知らない端末も出すために渡す。取れた結果は表と「端末」の欄の両方が使う */
async function fetchServed(r: Row): Promise<void> {
  r.dev.loading = true
  r.dev.error = null
  try {
    const got = await getVeinServedDevices(r.employeeId, fleet.value.map(f => f.id))
    r.dev.devices = got?.devices ?? []
  }
  catch (e) {
    r.dev.error = `端末ごとの配信を読み込めませんでした: ${messageOf(e)}`
  }
  finally {
    r.dev.loading = false
  }
}

/** 「端末」の欄を開閉する。読み込み時に取った配信を使う (取れていないとき・「読み直す」のときだけ取り直す) */
async function toggleDevices(r: Row, force = false): Promise<void> {
  if (!force) r.dev.open = !r.dev.open
  if (!r.dev.open || r.dev.loading) return
  if (force || !r.dev.devices) await fetchServed(r)
}

/** 人 × 端末の表に渡す人 (承認済みの人。端末ごとの配信が取れていなければ null) */
const matrixPeople = computed(() => rows.value.map(r => ({
  employeeId: r.employeeId,
  name: r.name,
  served: r.dev.devices,
  error: r.dev.error,
})))

function detailLink(r: Row) {
  return { path: '/admin/vein-exclusions', query: { employee_id: r.employeeId, device_id: r.registered ?? '' } }
}
</script>

<template>
  <div class="space-y-3 rounded-lg border border-gray-200 bg-white p-3 text-sm text-gray-800" data-testid="vrl-root">
    <p class="text-xs text-gray-600">
      承認済みの乗務員ごとに、登録した端末で使っている記録の枚の判定です (端末の記録があればそれ、無ければ基の記録。どちらかは各行に出します。「外す」は基の記録の行だけで、基の記録から外すので全端末に効きます)。○ は端末の照合と同じ規則で本人の他の枚と合う枚、× は合わない枚、− はまったく似ていない枚です。合わない枚が 1〜2 枚の人は外す候補を選んであり、{{ REENROLL_MIN }} 枚以上の人は登録し直しです
    </p>
    <p v-if="loadError" data-testid="vrl-load-error" class="text-red-600">{{ loadError }}</p>
    <p v-if="loading" class="text-gray-500">読み込み中...</p>

    <VeinDeviceMatrix v-if="!loading" :devices="fleetDevices" :people="matrixPeople" :device-label="deviceLabel" />

    <div v-if="!loading" data-testid="vrl-reenroll" class="space-y-1 rounded-lg border border-amber-300 bg-amber-50 p-2">
      <p class="font-semibold text-amber-800">登録し直しが要る人 (合わない枚が {{ REENROLL_MIN }} 枚以上)</p>
      <p v-if="reenrollRows.length === 0" data-testid="vrl-reenroll-none" class="text-xs text-gray-600">ありません</p>
      <template v-else>
        <ul class="text-xs">
          <li v-for="r in reenrollRows" :key="r.employeeId" data-testid="vrl-reenroll-row">{{ r.name }} ・ 合わない枚 {{ mismatchCount(r) }}/{{ r.templates.length }} ・ {{ deviceLabel(r.registered) }}</li>
        </ul>
        <button data-testid="vrl-reenroll-copy" class="rounded border border-gray-400 px-2 py-0.5 text-xs" @click="copyReenroll">一覧をコピー</button>
        <span v-if="copyMessage" data-testid="vrl-reenroll-copied" class="ml-2 text-xs text-green-700">{{ copyMessage }}</span>
      </template>
    </div>

    <p v-if="!loading && rows.length === 0 && !loadError" data-testid="vrl-empty" class="text-gray-500">承認済みの登録はありません</p>

    <table v-if="rows.length" class="w-full text-left text-xs">
      <thead class="text-gray-500">
        <tr>
          <th class="py-1 pr-2 font-medium">外す</th>
          <th class="py-1 pr-2 font-medium">名前</th>
          <th class="py-1 pr-2 font-medium">登録した端末</th>
          <th class="py-1 pr-2 font-medium">各枚の判定</th>
          <th class="py-1 pr-2 font-medium">合わない枚</th>
          <th class="py-1 pr-2 font-medium">状態</th>
          <th class="py-1 pr-2 font-medium">外している枚</th>
          <th class="py-1 pr-2 font-medium">除外している端末</th>
          <th class="py-1 pr-2 font-medium">端末</th>
          <th class="py-1 font-medium">操作</th>
        </tr>
      </thead>
      <tbody>
        <template v-for="r in rows" :key="r.employeeId">
          <tr data-testid="vrl-row" class="border-t border-gray-100 align-top">
            <td class="py-2 pr-2">
              <input v-model="r.checked" type="checkbox" data-testid="vrl-check" :disabled="busy || !canTrim(r)">
            </td>
            <td class="py-2 pr-2">
              <NuxtLink :to="detailLink(r)" data-testid="vrl-detail" class="text-blue-700 underline">{{ r.name }}</NuxtLink>
              <p v-if="r.error" data-testid="vrl-error" class="text-red-600">{{ r.error }}</p>
            </td>
            <td class="py-2 pr-2" data-testid="vrl-registered">{{ deviceLabel(r.registered) }}</td>
            <td class="py-2 pr-2">
              <span data-testid="vrl-source" class="mb-0.5 block text-gray-500">{{ judgedRecordText(r.device) }}</span>
              <template v-for="t in r.all" :key="t.index">
                <span v-if="r.removed.includes(t.index)" data-testid="vrl-book-removed" class="mr-2 whitespace-nowrap text-gray-400">{{ t.index + 1 }}{{ markWithRule(t.self) }} 外し済み</span>
                <span v-else data-testid="vrl-book" class="mr-2 inline-flex items-center gap-0.5 whitespace-nowrap">
                  <input
                    type="checkbox"
                    data-testid="vrl-book-check"
                    :checked="r.books.includes(t.index)"
                    :disabled="bookDisabled(r, t.index)"
                    @change="toggleBook(r, t.index, ($event.target as HTMLInputElement).checked)"
                  >{{ t.index + 1 }}{{ markWithRule(t.self) }}
                </span>
              </template>
              <span v-if="limitNote(r)" data-testid="vrl-limit" class="text-amber-700">{{ limitNote(r) }}</span>
              <span v-if="r.device" data-testid="vrl-device-note" class="block text-gray-500">外すのは端末の記録です (この端末と、この記録を引き継いでいる端末に効きます。基の記録は変わりません)</span>
              <button v-if="mismatchCount(r) > 0" class="ml-1 text-gray-500 underline" data-testid="vrl-reselect" :disabled="busy" @click="reselect(r)">合わない枚を選ぶ</button>
            </td>
            <td class="py-2 pr-2" data-testid="vrl-mismatch">{{ mismatchCount(r) }}</td>
            <td class="py-2 pr-2" data-testid="vrl-status" :class="r.reenroll ? 'font-bold text-amber-700' : ''">{{ statusOf(r) }}</td>
            <td class="py-2 pr-2">
              <template v-if="r.removed.length > 0">
                <span data-testid="vrl-trimmed">{{ removedSummary(r.removed) }}</span>
                <span v-if="r.device?.fromSource" class="block text-xs text-gray-500" data-testid="vrl-trimmed-source">引き継ぎ元の端末の印で外してあります (戻すのは引き継ぎ元の端末の行)</span>
                <span v-else class="block text-xs text-gray-500" data-testid="vrl-trimmed-at">{{ formatJst(r.trimmedAt) }} に外しました</span>
                <button v-if="!r.device?.fromSource" data-testid="vrl-revert" :disabled="busy" class="mt-1 rounded border border-gray-300 px-2 py-0.5" @click="r.revertConfirm = true">外す前の {{ r.all.length }} 枚に戻す</button>
                <div v-if="r.revertConfirm" data-testid="vrl-revert-confirm" class="mt-1 space-y-1 rounded border border-amber-300 bg-amber-50 p-2">
                  <p v-if="r.device">{{ r.name }} さんの端末の記録を外す前の {{ r.all.length }} 枚に戻します。この端末と、この記録を引き継いでいる端末に次の同期で配られます</p>
                  <p v-else>{{ r.name }} さんの記録を外す前の {{ r.all.length }} 枚に戻します。全部の端末に次の同期で配られます</p>
                  <button data-testid="vrl-revert-ok" :disabled="busy" class="mr-2 rounded bg-red-600 px-2 py-0.5 text-white" @click="revertTrim(r)">戻す</button>
                  <button data-testid="vrl-revert-cancel" class="rounded border border-gray-300 px-2 py-0.5" @click="r.revertConfirm = false">やめる</button>
                </div>
              </template>
            </td>
            <td class="py-2 pr-2" data-testid="vrl-excluded">{{ r.excludedOn.map(deviceLabel).join(', ') }}</td>
            <td class="py-2 pr-2">
              <button data-testid="vrl-devices-toggle" :aria-expanded="r.dev.open" class="rounded border border-gray-300 px-2 py-0.5" @click="toggleDevices(r)">
                {{ r.dev.open ? '閉じる' : '開く' }}
              </button>
            </td>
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
          <tr v-if="r.dev.open" data-testid="vrl-devices-row" class="bg-gray-50">
            <td colspan="10" class="px-2 py-2">
              <p v-if="r.dev.loading" data-testid="vrl-devices-loading" class="text-gray-500">読み込み中...</p>
              <p v-if="r.dev.error" data-testid="vrl-devices-error" class="text-red-600">{{ r.dev.error }}</p>
              <p v-if="r.dev.devices && r.dev.devices.length === 0" data-testid="vrl-devices-none" class="text-gray-500">端末がありません</p>
              <table v-if="r.dev.devices && r.dev.devices.length > 0" class="w-full text-left text-xs">
                <thead class="text-gray-500">
                  <tr>
                    <th class="py-1 pr-2 font-medium">端末名</th>
                    <th class="py-1 pr-2 font-medium">配っている記録</th>
                    <th class="py-1 pr-2 font-medium">端末の書き直し</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="d in r.dev.devices" :key="d.device_id" data-testid="vrl-device" class="border-t border-gray-200 align-top" :class="servedWarning(d) ? 'bg-amber-50' : ''">
                    <td class="py-1 pr-2" data-testid="vrl-device-name">{{ deviceLabel(d.device_id) }}</td>
                    <td class="py-1 pr-2">
                      <span data-testid="vrl-device-record">{{ servedRecordText(d, deviceLabel) }}</span>
                      <span v-if="servedWarning(d)" data-testid="vrl-device-warning" class="block font-bold text-amber-700">{{ servedWarning(d) }}</span>
                    </td>
                    <td class="py-1 pr-2" data-testid="vrl-device-sync" :class="d.sync.state === 'synced' ? 'text-green-700' : d.sync.state === 'stale' ? 'text-amber-700' : 'text-gray-500'">{{ servedSyncText(d) }}</td>
                  </tr>
                </tbody>
              </table>
              <button v-if="!r.dev.loading" data-testid="vrl-devices-reload" class="mt-1 text-gray-500 underline" @click="toggleDevices(r, true)">読み直す</button>
            </td>
          </tr>
        </template>
      </tbody>
    </table>

    <div v-if="rows.length" class="space-y-2">
      <button
        data-testid="vrl-bulk"
        :disabled="busy || loading || targets.length === 0"
        class="rounded-lg bg-red-600 px-4 py-2 text-white hover:bg-red-700 disabled:opacity-50"
        @click="confirming = true"
      >
        選んだ人の枚をまとめて外す
      </button>
      <div v-if="confirming" data-testid="vrl-confirm" class="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3">
        <p v-if="deviceTargets === 0">{{ targets.length }} 人・合計 {{ totalBooks }} 枚を、基の記録から抜きます (全端末に効きます)。よろしいですか</p>
        <p v-else>{{ targets.length }} 人・合計 {{ totalBooks }} 枚を抜きます。うち {{ deviceTargets }} 人は端末の記録から (その端末と引き継いでいる端末に効きます)、{{ targets.length - deviceTargets }} 人は基の記録から (全端末に効きます)。よろしいですか</p>
        <div class="flex gap-2">
          <button data-testid="vrl-confirm-ok" class="rounded-lg bg-red-600 px-3 py-1 text-white" @click="bulkTrim">外す</button>
          <button data-testid="vrl-confirm-cancel" class="rounded-lg border border-gray-300 px-3 py-1" @click="confirming = false">やめる</button>
        </div>
      </div>
      <p v-if="message" data-testid="vrl-message" class="text-green-700">{{ message }}</p>
    </div>
  </div>
</template>
