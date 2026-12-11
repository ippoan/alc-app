<script setup lang="ts">
import {
  addVeinGenerationNote,
  approveVeinGeneration,
  createVeinDeviceExclusion,
  createVeinGenerationTrim,
  getApprovedVeinTemplates,
  getEmployees,
  getPendingVeinTemplates,
  getVeinBaseTrimCandidates,
  getVeinGenerationNotes,
  getVeinGenerations,
  getVeinServedDevices,
  listVeinDeviceExclusions,
  listVeinFleet,
  retractVeinGenerationNote,
  revertVeinGenerationTrim,
  revokeVeinGeneration,
  rollbackVeinGeneration,
  type ApiVeinGeneration,
  type ApiVeinGenerationNote,
  type ApiVeinServedDevice,
  type ApiVeinTrimTemplate,
  type VeinFleetDevice,
} from '~/utils/api'
import { MIN_REMAIN, REENROLL_MIN, autoSelectBooks, baseTrimErrorText, bookLabel, judgedRecordText, markWithRule, maxRemovable, mismatchCountOf, mismatchedWorstFirst, needsReenroll, reenrollListText, formatJst, removedSummary, servedRecordText, servedSyncText } from '~/utils/vein-trim-view'
import { onSpotText } from '~/utils/vein-device-matrix'
import { approvalText, genLabel, nativeMarkOf, isNewerThanServing, latestNoteText, pendingOf, servingOf } from '~/utils/vein-generations'
import { sameVeinDevice, veinDeviceLabel } from '~/utils/vein-device-label'
import { UNNAMED_DEVICE } from '~/utils/device-name'

/**
 * 指静脈の登録を人ごとに見る (管理者のタブ。Refs ippoan/alc-app#745)。端末を選ばず、指静脈の記録がある乗務員 1 人が 1 行。
 * 記録は世代で持つ: 登録するたびにその人の新しい世代 (g1, g2…) ができ、端末ごとに、その端末で登録した承認済みの一番新しい世代 (無ければ全体の承認済みの最新) を配る
 * (端末ごとの記録は無い)。新しい世代が承認待ちの間は、登録した端末だけがそれを使い、承認すると、この世代を配る端末が切り替わる。
 * 行には「今の世代」(配っている世代・登録した端末・承認の方法) と「承認待ち」の世代を出し、「世代」を開くと世代の一覧
 * (`GET /api/vein/templates/{id}/generations`) で 承認 / 取り消し / 承認し直し / 1 つ前に戻す / 備考を書く・取り下げ ができる。
 * 本の判定は、今配っている世代の記録で見る (`GET /api/vein/templates/{id}/base-trim`)。「外す」は世代に印を付けるのでその世代を配る端末に効く
 * (`POST /api/vein/generations/{id}/trim`。外す前に戻すのは `.../trim/revert`)
 * - 合わない本 1〜2 本: 外す候補 (自動で選ぶ)。3 本以上: 登録し直し (自動では選ばない)
 * - 抜けるのは最大 2 本・残り 4 本以上 (元の本が 4 本以下なら画面では抜けない。5 本なら 1 本まで)
 * - 「登録した端末以外から一時除外」: 端末の一覧のうち今の世代を登録した端末以外の全端末へ一時除外を 1 人 1 クリックで
 * - 「端末」の欄 (開閉): その人の世代を各端末へ何として配っているか (`GET /api/vein/templates/{id}/served-devices`) と、
 *   端末が最後に書き直したと報告した版・時刻 (済み / 未 (古い版) / 報告なし)。
 *   端末ごとの配信は読み込み時に全員分を取り (判定と同じ並列)、上部の「人 × 端末」の表 (`VeinDeviceMatrix`) と共有する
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

interface Row {
  employeeId: string
  name: string
  /** 世代の一覧 (新しい順。取り消しも) */
  gens: ApiVeinGeneration[]
  /** 世代 id → 備考 (取り下げ済みも。古い順) */
  notes: Record<string, ApiVeinGenerationNote[]>
  /** いま全体の最新として配っている世代 (承認済みの一番新しい)。無ければ null */
  serving: ApiVeinGeneration | null
  /** 今の世代を登録した端末の id (分からなければ null) */
  registered: string | null
  /** 判定している世代の id (本の判定に使った世代。印を付ける・戻す相手。判定が無ければ null) */
  judgedId: string | null
  /** 判定している世代の番号 (分からなければ null) */
  judgedGeneration: number | null
  /** 抜いた本を除いた残りの本の判定 (判定・自動選択・合わない本の数はこれで見る) */
  templates: ApiVeinTrimTemplate[]
  /** 抜いている本 (元の記録の中の位置)。無ければ空 */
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

/** 世代の一覧を開いている人 (読み直しても開いたまま) */
const openIds = ref(new Set<string>())

async function load(): Promise<void> {
  loading.value = true
  loadError.value = null
  message.value = null
  confirming.value = false
  try {
    const [approved, pending, employees, devs, exclusions] = await Promise.all([
      getApprovedVeinTemplates(),
      getPendingVeinTemplates().catch(() => []),
      getEmployees().catch(() => []),
      listVeinFleet().then(r => r.devices).catch(() => []),
      listVeinDeviceExclusions().catch(() => []),
    ])
    fleetDevices.value = devs
    fleet.value = devs.map(d => ({ id: d.device_id, label: d.label || '' }))
    const names = new Map(employees.map(e => [e.id, e.name]))
    // 承認済みの人と、承認待ちの世代だけの人 (初めての登録)
    const ids = [...new Set([...approved, ...pending].map(a => a.employee_id))]
    const built = new Map<string, Row>()
    const make = (id: string, gens: ApiVeinGeneration[], c: Awaited<ReturnType<typeof getVeinBaseTrimCandidates>>, error: string | null): Row => {
      const serving = servingOf(gens)
      const all = c?.templates ?? []
      const removed = c?.base_trim?.removed_indexes ?? []
      // 抜いた後の記録で見る: 抜いている本を除く (応答の templates は元の記録の全本)
      const templates = all.filter(t => !removed.includes(t.index))
      // 抜いている人は自動選択しない。選ぶのは「新しく抜く本」だけ (抜き済みはチェックの対象にしない)
      const books = removed.length > 0 ? [] : autoSelectBooks(templates).slice(0, maxRemovable(all.length))
      return {
        employeeId: id,
        name: names.get(id) || '(名前不明)',
        gens,
        notes: {},
        serving,
        registered: serving?.registered_device_id ?? null,
        judgedId: c?.generation_id ?? null,
        judgedGeneration: c?.generation ?? null,
        templates,
        removed,
        trimmedAt: c?.base_trim?.trimmed_at || null,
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
          const [gens, c] = await Promise.all([getVeinGenerations(id), getVeinBaseTrimCandidates(id)])
          built.set(id, make(id, gens, c, null))
        }
        catch (e) {
          built.set(id, make(id, [], null, `読み込めませんでした: ${messageOf(e)}`))
        }
        // 端末ごとの配信と備考も同じ並列で取る (上部の人 × 端末の表と、「端末」の欄が同じデータを使う)
        await fetchServed(built.get(id)!)
        await fetchNotes(built.get(id)!)
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, ids.length) }, worker))
    // 世代が無い人 (旧形式の登録だけ) は出さない。読み込めなかった人は理由を出すので残す
    rows.value = ids.map(id => built.get(id)!).filter(r => r.gens.length > 0 || r.error)
  }
  catch (e) {
    loadError.value = `一覧を読み込めませんでした: ${messageOf(e)}`
  }
  finally {
    loading.value = false
  }
}

onMounted(load)

/** 備考のある世代の備考を取る (取れなくても一覧は出す。件数は世代の一覧が持っている) */
async function fetchNotes(r: Row): Promise<void> {
  for (const g of r.gens.filter(x => x.note_count > 0)) {
    r.notes[g.id] = await getVeinGenerationNotes(g.id).catch(() => [])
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
  if (!canTrim(r)) return `元の枚が ${r.all.length} 枚のため画面では外せません (登録し直し)`
  const n = mismatchCount(r)
  return n === 0 ? '問題なし' : `枚を外す候補 ${n} 枚`
}

/** 抜ける本の数の上限 (元の本が 4 本以下なら 0 = 画面では抜けない) */
function maxOf(r: Row): number {
  return maxRemovable(r.all.length)
}

function canTrim(r: Row): boolean {
  return r.judgedId !== null && maxOf(r) > 0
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
const confirming = ref(false)

/**
 * 選んだ人を順に抜く。判定している世代に印を付ける (その世代を配る端末へ次の同期で配られる)。
 * 失敗した人は行に出して続け、終わったら読み直す。サーバーの断り (4 枚未満など) と 409 の読み直しの案内は行に出す
 */
async function bulkTrim(): Promise<void> {
  confirming.value = false
  busy.value = true
  message.value = null
  const failed = new Map<string, string>()
  let ok = 0
  for (const r of targets.value) {
    try {
      // 抜く前の記録から組み直すので、追加で抜くときは「抜き済み + 新しく選んだ本」を送る
      await createVeinGenerationTrim(r.judgedId!, [...r.removed, ...r.books].sort((a, b) => a - b))
      ok++
    }
    catch (e) {
      failed.set(r.employeeId, `外せませんでした: ${baseTrimErrorText(e)}`)
    }
  }
  await load()
  for (const r of rows.value) r.error = failed.get(r.employeeId) ?? r.error
  message.value = `${ok} 人の記録から枚を外しました${failed.size ? `。${failed.size} 人は失敗しました` : ''}`
  busy.value = false
}

/** 抜いた本を元に戻して読み直す (判定している世代の印を戻す) */
async function revertTrim(r: Row): Promise<void> {
  r.revertConfirm = false
  if (r.removed.length === 0) return
  busy.value = true
  try {
    await revertVeinGenerationTrim(r.judgedId!)
    await load()
  }
  catch (e) {
    r.error = `元に戻せませんでした: ${baseTrimErrorText(e)}`
  }
  finally {
    busy.value = false
  }
}

/**
 * 世代の操作 (承認・取り消し・戻す・備考) を 1 つ実行して読み直す。失敗はその人の行に出す (読み直さない)。
 * 読み直すと一覧が組み直されるので、終わりの案内は読み直したあとに出す
 */
async function runGeneration(r: Row, action: () => Promise<unknown>, done: string): Promise<void> {
  busy.value = true
  message.value = null
  r.error = null
  try {
    await action()
  }
  catch (e) {
    r.error = baseTrimErrorText(e)
    busy.value = false
    return
  }
  await load()
  message.value = done
  busy.value = false
}

function approveGeneration(r: Row, g: ApiVeinGeneration): Promise<void> {
  return runGeneration(r, () => approveVeinGeneration(g.id), `${r.name} さんの ${genLabel(g.generation)} を承認しました。この世代を配る端末が次の同期で切り替わります`)
}

function revokeGeneration(r: Row, g: ApiVeinGeneration, allowEmpty: boolean): Promise<void> {
  return runGeneration(r, () => revokeVeinGeneration(g.id, allowEmpty), `${r.name} さんの ${genLabel(g.generation)} を取り消しました`)
}

function rollbackGeneration(r: Row): Promise<void> {
  return runGeneration(r, () => rollbackVeinGeneration(r.employeeId), `${r.name} さんを 1 つ前の世代に戻しました`)
}

function addNote(r: Row, g: ApiVeinGeneration, body: string, tags: string[]): Promise<void> {
  return runGeneration(r, () => addVeinGenerationNote(g.id, body, tags), `${r.name} さんの ${genLabel(g.generation)} に備考を残しました`)
}

function retractNote(r: Row, n: ApiVeinGenerationNote): Promise<void> {
  return runGeneration(r, () => retractVeinGenerationNote(n.id), `${r.name} さんの備考を取り下げました`)
}

/** 世代の一覧を開閉する */
function togglePanel(r: Row): void {
  const next = new Set(openIds.value)
  if (!next.delete(r.employeeId)) next.add(r.employeeId)
  openIds.value = next
}

/** 承認待ちの世代 (人ごと。上部の一覧に出す) */
const pendingList = computed(() => rows.value.flatMap(r => pendingOf(r.gens).map(g => ({ r, g }))))

/** 今の世代を登録した端末以外の全端末 */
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
  serving: r.serving?.generation ?? null,
  gens: r.gens,
})))

/** 端末 d の、この人の N (その場で撮った記録) の判定 (端末の報告の native の印 → 報告 hash と世代の hash の順) */
function nativeOf(d: ApiVeinServedDevice, r: Row) {
  const fleetDev = fleetDevices.value.find(f => sameVeinDevice(f.device_id, d.device_id))
  return nativeMarkOf(d, r.gens, fleetDev?.entries.find(e => e.employee_id === r.employeeId))
}

/** 端末の欄の書き直しの表記。食い違っている N は世代つき、そろっている N は頭に N */
function syncTextOf(d: ApiVeinServedDevice, r: Row): string {
  const n = nativeOf(d, r)
  if (n.generation !== null) return onSpotText(n.generation)
  return n.native ? `N ${servedSyncText(d)}` : servedSyncText(d)
}

function detailLink(r: Row) {
  return { path: '/admin/vein-exclusions', query: { employee_id: r.employeeId, device_id: r.registered ?? '' } }
}
</script>

<template>
  <div class="space-y-3 rounded-lg border border-gray-200 bg-white p-3 text-sm text-gray-800" data-testid="vrl-root">
    <p class="text-xs text-gray-600">
      乗務員ごとに、今配っている世代 (承認済みの一番新しい世代。端末ごとに、その端末で登録した世代 (無ければ全体の最新) を使います) の枚の判定です。登録するたびに新しい世代ができ、承認されるまでは登録した端末だけがその世代を使います。「外す」は世代に印を付けるのでその世代を配る端末に効きます。○ は端末の照合と同じ規則で本人の他の枚と合う枚、× は合わない枚、− はまったく似ていない枚です。合わない枚が 1〜2 枚の人は外す候補を選んであり、{{ REENROLL_MIN }} 枚以上の人は登録し直しです
    </p>
    <p v-if="loadError" data-testid="vrl-load-error" class="text-red-600">{{ loadError }}</p>
    <p v-if="loading" class="text-gray-500">読み込み中...</p>

    <VeinDeviceMatrix v-if="!loading" :devices="fleetDevices" :people="matrixPeople" :device-label="deviceLabel" />

    <div v-if="!loading" data-testid="vrl-pending" class="space-y-1 rounded-lg border border-blue-300 bg-blue-50 p-2">
      <p class="font-semibold text-blue-800">承認待ちの世代 ({{ pendingList.length }})</p>
      <p v-if="pendingList.length === 0" data-testid="vrl-pending-none" class="text-xs text-gray-600">ありません</p>
      <ul v-else class="space-y-1 text-xs">
        <li v-for="p in pendingList" :key="p.g.id" data-testid="vrl-pending-row">
          <strong>{{ p.r.name }}</strong> ・ {{ genLabel(p.g.generation) }} ({{ deviceLabel(p.g.registered_device_id) }}、{{ formatJst(p.g.created_at) }} 登録)
          <span class="block text-gray-600" data-testid="vrl-pending-note">
            {{ p.r.serving ? `今は ${genLabel(p.r.serving.generation)}` : '今は承認済みの世代なし' }} →
            {{ isNewerThanServing(p.g, p.r.serving) ? `承認すると、この世代を配る端末が ${genLabel(p.g.generation)} になります` : '最新の承認済みより古いので、承認しても配られません' }}
          </span>
          <span v-if="latestNoteText(p.r.notes[p.g.id])" data-testid="vrl-pending-memo" class="block text-gray-600">備考 {{ p.g.note_count }} 件: {{ latestNoteText(p.r.notes[p.g.id]) }}</span>
          <button data-testid="vrl-pending-approve" :disabled="busy" class="mr-2 rounded bg-emerald-600 px-2 py-0.5 text-white disabled:opacity-50" @click="approveGeneration(p.r, p.g)">承認する</button>
          <button data-testid="vrl-pending-open" class="rounded border border-gray-300 px-2 py-0.5" @click="togglePanel(p.r)">世代の一覧を開く (取り消し・備考)</button>
        </li>
      </ul>
    </div>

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

    <p v-if="!loading && rows.length === 0 && !loadError" data-testid="vrl-empty" class="text-gray-500">指静脈の登録はありません</p>

    <table v-if="rows.length" class="w-full text-left text-xs">
      <thead class="text-gray-500">
        <tr>
          <th class="py-1 pr-2 font-medium">外す</th>
          <th class="py-1 pr-2 font-medium">名前</th>
          <th class="py-1 pr-2 font-medium">今の世代</th>
          <th class="py-1 pr-2 font-medium">承認待ち</th>
          <th class="py-1 pr-2 font-medium">各枚の判定</th>
          <th class="py-1 pr-2 font-medium">合わない枚</th>
          <th class="py-1 pr-2 font-medium">状態</th>
          <th class="py-1 pr-2 font-medium">外している枚</th>
          <th class="py-1 pr-2 font-medium">除外している端末</th>
          <th class="py-1 pr-2 font-medium">端末</th>
          <th class="py-1 pr-2 font-medium">世代</th>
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
            <td class="py-2 pr-2">
              <template v-if="r.serving">
                <span data-testid="vrl-serving" class="font-bold">{{ genLabel(r.serving.generation) }}</span>
                <span class="block text-gray-500" data-testid="vrl-registered">{{ deviceLabel(r.registered) }}</span>
                <span v-if="approvalText(r.serving)" class="block text-gray-500" data-testid="vrl-serving-approval">{{ approvalText(r.serving) }}</span>
              </template>
              <span v-else data-testid="vrl-serving-none" class="text-gray-500">承認済みの世代なし</span>
            </td>
            <td class="py-2 pr-2" data-testid="vrl-pending-cell">
              <span v-for="g in pendingOf(r.gens)" :key="g.id" class="block" data-testid="vrl-pending-gen">{{ genLabel(g.generation) }} ({{ deviceLabel(g.registered_device_id) }})<template v-if="!isNewerThanServing(g, r.serving)"> 配られません</template></span>
            </td>
            <td class="py-2 pr-2">
              <span data-testid="vrl-source" class="mb-0.5 block text-gray-500">{{ judgedRecordText(r.judgedGeneration) }}</span>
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
              <span v-if="canTrim(r)" data-testid="vrl-trim-note" class="block text-gray-500">外すと {{ judgedRecordText(r.judgedGeneration) }} に印が付き、その世代を配る端末に効きます</span>
              <button v-if="mismatchCount(r) > 0" class="ml-1 text-gray-500 underline" data-testid="vrl-reselect" :disabled="busy" @click="reselect(r)">合わない枚を選ぶ</button>
            </td>
            <td class="py-2 pr-2" data-testid="vrl-mismatch">{{ mismatchCount(r) }}</td>
            <td class="py-2 pr-2" data-testid="vrl-status" :class="r.reenroll ? 'font-bold text-amber-700' : ''">{{ statusOf(r) }}</td>
            <td class="py-2 pr-2">
              <template v-if="r.removed.length > 0">
                <span data-testid="vrl-trimmed">{{ removedSummary(r.removed) }}</span>
                <span class="block text-xs text-gray-500" data-testid="vrl-trimmed-at">{{ formatJst(r.trimmedAt) }} に外しました</span>
                <button data-testid="vrl-revert" :disabled="busy" class="mt-1 rounded border border-gray-300 px-2 py-0.5" @click="r.revertConfirm = true">外す前の {{ r.all.length }} 枚に戻す</button>
                <div v-if="r.revertConfirm" data-testid="vrl-revert-confirm" class="mt-1 space-y-1 rounded border border-amber-300 bg-amber-50 p-2">
                  <p>{{ r.name }} さんの {{ judgedRecordText(r.judgedGeneration) }} を外す前の {{ r.all.length }} 枚に戻します。全部の端末に次の同期で配られます</p>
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
            <td class="py-2 pr-2">
              <button data-testid="vrl-gens-toggle" :aria-expanded="openIds.has(r.employeeId)" class="rounded border border-gray-300 px-2 py-0.5" @click="togglePanel(r)">
                {{ openIds.has(r.employeeId) ? '閉じる' : `開く (${r.gens.length})` }}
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
          <tr v-if="openIds.has(r.employeeId)" data-testid="vrl-gens-row" class="bg-gray-50">
            <td colspan="13" class="px-2 py-2">
              <VeinGenerationPanel
                :name="r.name"
                :generations="r.gens"
                :notes="r.notes"
                :device-label="deviceLabel"
                :busy="busy"
                @approve="approveGeneration(r, $event)"
                @revoke="(g, allowEmpty) => revokeGeneration(r, g, allowEmpty)"
                @rollback="rollbackGeneration(r)"
                @add-note="(g, body, tags) => addNote(r, g, body, tags)"
                @retract-note="retractNote(r, $event)"
              />
            </td>
          </tr>
          <tr v-if="r.dev.open" data-testid="vrl-devices-row" class="bg-gray-50">
            <td colspan="13" class="px-2 py-2">
              <p v-if="r.dev.loading" data-testid="vrl-devices-loading" class="text-gray-500">読み込み中...</p>
              <p v-if="r.dev.error" data-testid="vrl-devices-error" class="text-red-600">{{ r.dev.error }}</p>
              <p v-if="r.dev.devices && r.dev.devices.length === 0" data-testid="vrl-devices-none" class="text-gray-500">端末がありません</p>
              <table v-if="r.dev.devices && r.dev.devices.length > 0" class="w-full text-left text-xs">
                <thead class="text-gray-500">
                  <tr>
                    <th class="py-1 pr-2 font-medium">端末名</th>
                    <th class="py-1 pr-2 font-medium">配っている世代</th>
                    <th class="py-1 pr-2 font-medium">端末の書き直し</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="d in r.dev.devices" :key="d.device_id" data-testid="vrl-device" class="border-t border-gray-200 align-top" :class="d.generation_state === 'pending_own' ? 'bg-amber-50' : ''">
                    <td class="py-1 pr-2" data-testid="vrl-device-name">{{ deviceLabel(d.device_id) }}</td>
                    <td class="py-1 pr-2">
                      <span data-testid="vrl-device-record">{{ servedRecordText(d) }}</span>
                      <span v-if="d.generation_state === 'pending_own'" data-testid="vrl-device-warning" class="block font-bold text-amber-700">この端末だけ承認待ちの世代を使っています (承認すると全端末が切り替わります)</span>
                    </td>
                    <td class="py-1 pr-2" data-testid="vrl-device-sync" :class="nativeOf(d, r).generation !== null ? 'text-blue-700' : d.sync.state === 'synced' ? 'text-green-700' : d.sync.state === 'stale' ? 'text-amber-700' : 'text-gray-500'">{{ syncTextOf(d, r) }}</td>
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
        <p>{{ targets.length }} 人・合計 {{ totalBooks }} 枚を、今配っている世代から抜きます (その世代を配る端末に効きます)。よろしいですか</p>
        <div class="flex gap-2">
          <button data-testid="vrl-confirm-ok" class="rounded-lg bg-red-600 px-3 py-1 text-white" @click="bulkTrim">外す</button>
          <button data-testid="vrl-confirm-cancel" class="rounded-lg border border-gray-300 px-3 py-1" @click="confirming = false">やめる</button>
        </div>
      </div>
      <p v-if="message" data-testid="vrl-message" class="text-green-700">{{ message }}</p>
    </div>
  </div>
</template>
