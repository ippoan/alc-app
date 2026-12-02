<script setup lang="ts">
// CoreS3 統合ハブ (alc-app-s3) の測定値ビューア (Refs ippoan/rust-alc-api#592)。
// AdminDashboard の「ハブ測定値」タブの中身。
//
// 経路: CoreS3 →(WSS + device JWT)→ cf-alc-recorder →(service binding)→
//       auth-worker /alc-internal-proxy → rust-alc-api `POST /api/hub/measurements`
// で溜まった行を、同じ API の read 側 `GET /api/hub/measurements` から読む。
// admin browser JWT があれば api.ts の request() が same-origin proxy
// (/api/proxy → auth-worker /alc-proxy) 経由にするので、ここは素直に呼ぶだけでよい。
//
// ページは 1 回の点呼単位で区切る (`per_session`。1 行 = 1 点呼に揃える)。点呼は最後の受信が
// 新しい順で、その点呼の測定が全部届く。全体の件数 (測定・点呼) は API の total・total_sessions。
import { getEmployees, getMeasurements, getTenkoOffices, listHubMeasurements, type RequestTokenScope } from '~/utils/api'
import { toCsv, saveCsv } from '~/utils/csv'
import { readAlcohol, alcoholResultLabel, alcoholResultClass, type AlcoholPayload } from '~/utils/alcohol'
import { HUB_MEASUREMENT_KINDS, type ApiEmployee, type ApiMeasurement, type HubMeasurement, type HubMeasurementsResponse, type TenkoOffice } from '~/types'
import { isKeyDeviceId } from '~/utils/device-name'
import { tenkoMethodLabel } from '~/utils/tenko-type'

const PAGE_SIZE = 50

/** 打刻 (NFC タイムカード端末、Refs ippoan/alc-app-s3#134) の kind。
 * 点呼の測定と混ざると 1 行 1 タップの行が延々挟まって読めなくなるので、
 * タブごとにどちらを見るかを決める。 */
const KIND_TIMECARD = 'timecard'

const props = withDefaults(defineProps<{
  /**
   * 表示する範囲。
   * - `tenko`   … 点呼の測定だけ (打刻を除く)
   * - `timecard`… 打刻だけ
   * - `all`     … 両方 (既定。従来の「ハブ測定値」タブ)
   *
   * `timecard` は API の kind 絞り込みに、`tenko` は除く kind (`exclude_kind`) に載せる。
   */
  scope?: 'all' | 'tenko' | 'timecard'
  /**
   * 運行管理者の画面 (点呼タブ)。行に点呼の中断・再開・取消を出し、API は運行管理者席の鍵でも通る口
   * (`'tenko-monitor'`) で送る。システム管理者の画面は false (見るだけ)
   */
  manager?: boolean
}>(), { scope: 'all', manager: false })

/** 行の操作で点呼が変わった (運行管理者の画面の集計を引き直す) */
const emit = defineEmits<{ changed: [] }>()

/** API の送り方。運行管理者の画面は席の鍵でも通す */
const apiScope = computed<RequestTokenScope>(() => (props.manager ? 'tenko-monitor' : 'default'))
/** 行に点呼の操作を出すか (運行管理者の点呼タブだけ) */
const showActions = computed(() => props.manager && props.scope === 'tenko')

/** 種別プルダウンに出す選択肢。範囲外の kind は選ばせない。 */
const kindOptions = computed(() => {
  if (props.scope === 'timecard') return [KIND_TIMECARD]
  if (props.scope === 'tenko') return HUB_MEASUREMENT_KINDS.filter(k => k !== KIND_TIMECARD)
  return [...HUB_MEASUREMENT_KINDS]
})

/** 端末の名前 (機体の鍵のラベル)。ID は表の title に出し、絞り込みの選択肢の中身は鍵の ID */
const { keyNames, nameOf } = useDeviceNames()
/** 絞り込みの選択肢 = 機体の鍵 (失効済みを含む。過去の記録を見るため)。名前が引けない鍵は選択肢にしない */
const deviceOptions = computed(() =>
  keyNames.value
    .filter(k => k.label && isKeyDeviceId(k.device_id))
    .map(k => ({ id: k.device_id, name: nameOf(k.device_id) })),
)

const deviceId = ref('')
/** 点呼の営業所 (所属する機体の鍵の行だけにする) */
const officeId = ref('')
/** 営業所の選択肢。取れなければ空 (絞り込みが出ないだけ) */
const offices = ref<TenkoOffice[]>([])
const kind = ref('')
const from = ref('')
const to = ref('')
const offset = ref(0)

const items = ref<HubMeasurement[]>([])
const hasMore = ref(false)
/** 同じ絞り込みの全体の件数と点呼の数。API が古くて返さない間は null (ページの範囲だけ出す) */
const total = ref<{ items: number, sessions: number } | null>(null)
const isLoading = ref(false)
const error = ref<string | null>(null)
/** payload を展開している行のキー。JSONB は 1 行が長いので既定は畳んでおく。 */
const expanded = ref<Set<string>>(new Set())
/** nfc_id → 乗務員。免許証の測定を「誰の点呼か」に読み替えるためだけに使う。
 * 引けなくても一覧は出す (名前が出ないだけ)。 */
const employeeByNfc = ref<Map<string, ApiEmployee>>(new Map())

/** 1 回の点呼 (同じ session_id) を 1 行に畳んだもの。 */
interface SessionRow {
  key: string
  /** 束ねた測定 (受信が新しい順)。 */
  items: HubMeasurement[]
  /** 行に出す受信日時 / デバイス (束ねた中で一番新しい測定のもの)。
   * ★ template で `items[0]!` と書くと Vue のテンプレート式は TS ではないので
   * 壊れる。畳む側で決めておく。 */
  createdAt: string
  /** hub の接続の ID (生値。JSON を見る人向けに残す) */
  deviceId: string
  /** 機体の鍵に畳んだ ID (`machine_id`)。API が古くて無い間は deviceId。名前を引く・ツールチップに出す側 */
  machineId: string
  /** 免許証の測定。点呼を免許証から始めていなければ null。 */
  license: { nfcId: string, issue: string | null, expiry: string | null } | null
  /** アルコール測定 (吹込不良は result のみで value は信用しない)。 */
  alcohol: AlcoholPayload | null
  /** 体温 (℃)。測っていなければ null。 */
  temperature: number | null
  /** 打刻 (kind=timecard)。かざしたカードの生値と種別。打刻でなければ null。 */
  card: { cardId: string, cardKind: string | null } | null
  /** 点呼の区分 (IT点呼 等)。束ねた測定のどれかが点呼に結ばれていれば入る。無ければ null。 */
  tenkoMethod: string | null
  /** 点呼の実施場所。無ければ null。 */
  tenkoLocation: string | null
  /** 結ばれた測定の状態 (`started` / `completed` …)。測定に結ばれていなければ null。 */
  measurementStatus: string | null
  /** 結ばれた点呼の id と状態 (行の操作に使う)。点呼に結ばれていなければ null。 */
  tenkoSessionId: string | null
  tenkoSessionStatus: string | null
}

/**
 * 点呼まで進まなかった回 (測定は始まったが完了していない) の理由。未完了でなければ null。
 *
 * 点呼の記録は測定の完了の保存で作られるので、測定が `completed` でなく点呼も無い回は、
 * 画面が途中で止まった・離れた・読み込み直された回 (2026-11-13 の実例は体温の後で止まり、
 * 4 分後の読み込み直しで消えた)。ハブにアルコールが届いているかで、どこまで進んだかを分ける。
 */
function incompleteReason(row: SessionRow): string | null {
  if (row.tenkoMethod || !row.measurementStatus || row.measurementStatus === 'completed') return null
  return row.alcohol
    ? 'アルコールは測ったが、画面で点呼が保存されていない'
    : 'アルコールを測る前に止まった'
}

/** 打刻の payload から card_id / card_kind を取り出す (形が違えば null)。 */
function readCard(payload: unknown): SessionRow['card'] {
  if (typeof payload !== 'object' || payload === null) return null
  const p = payload as { card_id?: unknown, card_kind?: unknown }
  if (typeof p.card_id !== 'string' || p.card_id === '') return null
  return {
    cardId: p.card_id,
    cardKind: typeof p.card_kind === 'string' ? p.card_kind : null,
  }
}

/** card_kind の表示名。未知の値はそのまま出す (隠すと診断できない)。 */
function cardKindLabel(k: string | null): string {
  if (k === 'felica_idm') return '交通系IC等'
  if (k === 'license') return '免許証'
  if (k === 'nfca_uid') return 'NFC-A'
  return k ?? 'カード'
}

/** 免許証の payload から nfc_id / 交付 / 有効期限 を取り出す (形が違えば null)。 */
function readLicense(payload: unknown): SessionRow['license'] {
  if (typeof payload !== 'object' || payload === null) return null
  const p = payload as { nfc_id?: unknown, issue?: unknown, expiry?: unknown }
  if (typeof p.nfc_id !== 'string' || p.nfc_id === '') return null
  return {
    nfcId: p.nfc_id,
    issue: typeof p.issue === 'string' ? p.issue : null,
    expiry: typeof p.expiry === 'string' ? p.expiry : null,
  }
}

/** 体温の payload から ℃ を取り出す (形が違えば null)。 */
function readTemperature(payload: unknown): number | null {
  if (typeof payload !== 'object' || payload === null) return null
  const p = payload as { value?: unknown }
  return typeof p.value === 'number' ? p.value : null
}

/** `YYYYMMDD` を `YYYY-MM-DD` にする (読めない形はそのまま返す)。 */
function formatLicenseDate(raw: string | null): string {
  if (!raw) return '—'
  const m = raw.match(/^(\d{4})(\d{2})(\d{2})$/)
  return m ? `${m[1]}-${m[2]}-${m[3]}` : raw
}

/**
 * 同じ点呼を 1 行に畳む。
 *
 * **`session_id` が無い測定は 1 件で 1 行**にする (点呼外の単発計測と、
 * session_id を送っていなかった頃の行)。まとめてしまうと別々の測定が
 * 同じ点呼に見える。並び順は API の `created_at DESC` をそのまま保つ。
 */
function foldSessions(list: HubMeasurement[]): SessionRow[] {
  const rows: SessionRow[] = []
  const byKey = new Map<string, SessionRow>()
  for (const item of list) {
    const key = item.session_id ? `s:${item.session_id}` : `i:${item.id}`
    let row = byKey.get(key)
    if (!row) {
      row = {
        key,
        items: [],
        createdAt: item.created_at,
        deviceId: item.device_id,
        machineId: item.machine_id || item.device_id,
        license: null,
        alcohol: null,
        temperature: null,
        card: null,
        tenkoMethod: null,
        tenkoLocation: null,
        measurementStatus: null,
        tenkoSessionId: null,
        tenkoSessionStatus: null,
      }
      byKey.set(key, row)
      rows.push(row)
    }
    row.items.push(item)
    // 同じ点呼で複数回測っていれば、一番新しいもの (= 先に来る行) を採る。
    if (item.kind === 'license' && !row.license) row.license = readLicense(item.payload)
    if (item.kind === 'alcohol' && !row.alcohol) row.alcohol = readAlcohol(item.payload)
    if (item.kind === 'temperature' && row.temperature === null) row.temperature = readTemperature(item.payload)
    if (item.kind === KIND_TIMECARD && !row.card) row.card = readCard(item.payload)
    // 点呼に結ばれているのは測定 (アルコール・体温など) の行だけ。どれか 1 行に在れば採る
    if (item.tenko_method && !row.tenkoMethod) row.tenkoMethod = tenkoMethodLabel(item.tenko_method, item.manager_judgment_method)
    if (item.tenko_location && !row.tenkoLocation) row.tenkoLocation = item.tenko_location
    if (item.measurement_status && !row.measurementStatus) row.measurementStatus = item.measurement_status
    if (item.tenko_session_id && !row.tenkoSessionId) {
      row.tenkoSessionId = item.tenko_session_id
      row.tenkoSessionStatus = item.tenko_session_status ?? null
    }
  }
  return rows
}

const sessions = computed<SessionRow[]>(() => foldSessions(items.value))

/** `datetime-local` の値 (ローカル時刻、TZ 無し) を API に渡す ISO 文字列にする。 */
function toIso(local: string): string | undefined {
  if (!local) return undefined
  const d = new Date(local)
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString()
}

/** 今の絞り込みで 1 ページ引く。scope=timecard は kind を API 側で固定できる。scope=tenko は
 * 「timecard 以外」= 否定条件で API に無いので取得後に落とす (props の doc 参照) */
async function fetchPage(at: number, limit: number): Promise<HubMeasurementsResponse> {
  const res = await listHubMeasurements({
    device_id: deviceId.value || undefined,
    office_id: officeId.value || undefined,
    kind: kind.value || (props.scope === 'timecard' ? KIND_TIMECARD : undefined),
    exclude_kind: props.scope === 'tenko' ? KIND_TIMECARD : undefined,
    per_session: true,
    from: toIso(from.value),
    to: toIso(to.value),
    limit,
    offset: at,
  }, apiScope.value)
  // API が古くて exclude_kind を効かせない間のために、取得後にも落とす
  return { ...res, items: props.scope === 'tenko' ? res.items.filter(i => i.kind !== KIND_TIMECARD) : res.items }
}

async function load() {
  isLoading.value = true
  error.value = null
  try {
    const res = await fetchPage(offset.value, PAGE_SIZE)
    items.value = res.items
    hasMore.value = res.has_more
    total.value = res.total != null && res.total_sessions != null
      ? { items: res.total, sessions: res.total_sessions }
      : null
    expanded.value = new Set()
  }
  catch (e) {
    error.value = e instanceof Error ? e.message : '測定値の取得に失敗しました'
    items.value = []
    hasMore.value = false
    total.value = null
  }
  finally {
    isLoading.value = false
  }
}

/** 絞り込みを変えたら 1 ページ目から引き直す (offset を残すと空ページが出る)。 */
async function search() {
  offset.value = 0
  await load()
}

async function nextPage() {
  offset.value += PAGE_SIZE
  await load()
}

async function prevPage() {
  offset.value = Math.max(0, offset.value - PAGE_SIZE)
  await load()
}

async function reset() {
  deviceId.value = ''
  officeId.value = ''
  kind.value = ''
  from.value = ''
  to.value = ''
  await search()
}

function toggle(id: string) {
  const next = new Set(expanded.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  expanded.value = next
}

function formatDateTime(iso: string | null): string {
  if (!iso) return '—'
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('ja-JP')
}

function formatPayload(payload: unknown): string {
  return JSON.stringify(payload, null, 2)
}

/** kind の色分け。alcohol だけ目立たせる (点呼で見る値のため)。 */
function kindClass(k: string): string {
  if (k === 'alcohol') return 'bg-amber-100 text-amber-800'
  if (k === 'fc1200_raw') return 'bg-gray-100 text-gray-600'
  if (k === 'license') return 'bg-green-100 text-green-800'
  return 'bg-blue-100 text-blue-800'
}

/** 免許証の nfc_id で引ける乗務員。引けなければ null (= alc に未登録)。 */
function employeeOf(row: SessionRow): ApiEmployee | null {
  return row.license ? (employeeByNfc.value.get(row.license.nfcId) ?? null) : null
}

// --- 測定詳細を開く (点呼タブ → PC 側の測定、Refs #238, ippoan/alc-app-s3#135) ---
// hub_measurements には PC 側の measurements への直接のキーが無いので、
// 「同じ乗務員・近い時刻」で探して当てる (厳密な 1 対 1 の紐づけではない)。

/** 行ごとの取得状態。押した行だけ更新する。 */
const measurementLookup = ref<Map<string, { loading: boolean, error: string | null }>>(new Map())
const selectedMeasurement = ref<ApiMeasurement | null>(null)
const selectedEmployeeName = ref('')

const MEASUREMENT_LOOKUP_WINDOW_MS = 15 * 60 * 1000

function setLookupState(key: string, state: { loading: boolean, error: string | null }) {
  const next = new Map(measurementLookup.value)
  next.set(key, state)
  measurementLookup.value = next
}

async function openMeasurementForRow(row: SessionRow) {
  const employee = employeeOf(row)
  if (!employee) return

  setLookupState(row.key, { loading: true, error: null })
  try {
    const center = new Date(row.createdAt).getTime()
    const res = await getMeasurements({
      employee_id: employee.id,
      date_from: new Date(center - MEASUREMENT_LOOKUP_WINDOW_MS).toISOString(),
      date_to: new Date(center + MEASUREMENT_LOOKUP_WINDOW_MS).toISOString(),
    })
    if (res.measurements.length === 0) {
      setLookupState(row.key, { loading: false, error: 'この点呼に対応する測定が見つかりません' })
      return
    }
    const nearest = res.measurements.reduce((best, m) => {
      const diff = Math.abs(new Date(m.measured_at).getTime() - center)
      const bestDiff = Math.abs(new Date(best.measured_at).getTime() - center)
      return diff < bestDiff ? m : best
    })
    setLookupState(row.key, { loading: false, error: null })
    selectedEmployeeName.value = employee.name
    selectedMeasurement.value = nearest
  }
  catch {
    setLookupState(row.key, { loading: false, error: '測定を取得できませんでした' })
  }
}

// ★ 畳むのは**このページに載っている測定だけ**。点呼がページ境界をまたぐと
// 前後のページに分かれて出る (API は測定単位で offset を切るため)。件数表示に
// 測定と点呼の両方を出して、行数と件数が合わないのを迷わせない。
const pageLabel = computed(() => {
  // offset は点呼の数 (per_session)。API が古くて件数を返さない間は測定単位のままなので従来の出し方
  if (!total.value) return `${offset.value + 1}〜${offset.value + items.value.length} 件目 (${sessions.value.length} 点呼)`
  return `${offset.value + 1}〜${offset.value + sessions.value.length} 点呼目 / 全 ${total.value.sessions} 点呼 (測定 ${total.value.items} 件)`
})

// --- CSV 出力 (今の絞り込みの全ページ。画面と同じく 1 回の点呼を 1 行に畳む) ---

/** 1 回に引く点呼の数 (API の上限) と、引くページ数の上限 (止まらない取得を防ぐ) */
const CSV_PAGE_SIZE = 200
const CSV_MAX_PAGES = 50
const isDownloading = ref(false)

/** CSV の 1 行 (見出しと同じ並び) */
function csvRow(row: SessionRow): (string | number | null)[] {
  const emp = employeeOf(row)
  const alcohol = row.alcohol
  return [
    formatDateTime(row.createdAt),
    nameOf(row.machineId),
    emp?.name ?? (row.license ? '未登録' : ''),
    emp?.code ?? '',
    incompleteReason(row) ? `未完了 (${incompleteReason(row)})` : row.tenkoMethod,
    row.tenkoLocation,
    row.license ? formatLicenseDate(row.license.expiry) : '',
    alcohol?.value != null && alcohol.result !== 'error' ? alcohol.value.toFixed(3) : '',
    alcohol?.result ? alcoholResultLabel(alcohol.result, alcohol.value ?? 0) : '',
    row.temperature !== null ? row.temperature.toFixed(1) : '',
  ]
}

const CSV_HEADER = ['受信日時', '端末', '乗務員', '社員番号', '区分', '実施場所', '免許 有効期限', 'アルコール (mg/L)', '判定', '体温 (℃)']

async function downloadCsv() {
  isDownloading.value = true
  error.value = null
  try {
    const all: HubMeasurement[] = []
    for (let page = 0; page < CSV_MAX_PAGES; page++) {
      const res = await fetchPage(page * CSV_PAGE_SIZE, CSV_PAGE_SIZE)
      all.push(...res.items)
      if (!res.has_more) break
    }
    const stamp = new Date().toISOString().slice(0, 10)
    saveCsv(toCsv([CSV_HEADER, ...foldSessions(all).map(csvRow)]), `点呼_${stamp}.csv`)
  }
  catch (e) {
    error.value = e instanceof Error ? e.message : 'CSV の出力に失敗しました'
  }
  finally {
    isDownloading.value = false
  }
}

/** 営業所の選択肢 (点呼の範囲だけ)。取れなくても一覧は出す */
async function loadOffices() {
  if (props.scope === 'timecard') return
  try {
    offices.value = (await getTenkoOffices(props.manager ? 'tenko-monitor' : 'admin')).offices
  }
  catch {
    offices.value = []
  }
}

/** 行の操作 (中断・再開・取消) が終わったら同じページを引き直す */
async function onActionDone() {
  await load()
  emit('changed')
}

/** 行の操作が失敗したら一覧の上に出す */
function onActionError(message: string) {
  error.value = message
}

/** 乗務員は一覧を 1 回だけ引いて nfc_id で索く。**失敗しても一覧は出す** —
 * 名前が出ないことと測定が読めないことは別なので、ここでエラーにしない。 */
async function loadEmployees() {
  try {
    const list = await getEmployees(apiScope.value)
    const map = new Map<string, ApiEmployee>()
    for (const e of list) {
      if (e.nfc_id) map.set(e.nfc_id, e)
    }
    employeeByNfc.value = map
  }
  catch {
    employeeByNfc.value = new Map()
  }
}

onMounted(() => {
  void loadEmployees()
  void loadOffices()
  void load()
})
</script>

<template>
  <div class="space-y-4">
    <!-- 絞り込み -->
    <div class="bg-white rounded-xl p-4 shadow-sm">
      <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <label class="flex flex-col gap-1">
          <span class="text-sm text-gray-500">端末</span>
          <select
            v-model="deviceId"
            data-testid="hub-device-filter"
            class="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            <option value="">すべて</option>
            <option v-for="o in deviceOptions" :key="o.id" :value="o.id">{{ o.name }}</option>
          </select>
        </label>
        <label v-if="scope !== 'timecard'" class="flex flex-col gap-1">
          <span class="text-sm text-gray-500">営業所</span>
          <select
            v-model="officeId"
            data-testid="hub-office-filter"
            class="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            <option value="">すべて</option>
            <option v-for="o in offices" :key="o.id" :value="o.id">{{ o.company_name ? `${o.company_name} ${o.name}` : o.name }}</option>
          </select>
        </label>
        <label v-if="scope !== 'timecard'" class="flex flex-col gap-1">
          <span class="text-sm text-gray-500">種別</span>
          <select
            v-model="kind"
            class="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            <option value="">すべて</option>
            <option v-for="k in kindOptions" :key="k" :value="k">{{ k }}</option>
          </select>
        </label>
        <label class="flex flex-col gap-1">
          <span class="text-sm text-gray-500">受信日時 (から)</span>
          <input
            v-model="from"
            type="datetime-local"
            class="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
        </label>
        <label class="flex flex-col gap-1">
          <span class="text-sm text-gray-500">受信日時 (まで)</span>
          <input
            v-model="to"
            type="datetime-local"
            class="px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
        </label>
      </div>
      <div class="flex gap-2 mt-4">
        <button
          class="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm hover:bg-blue-700 transition-colors disabled:opacity-50"
          :disabled="isLoading"
          @click="search"
        >
          検索
        </button>
        <button
          class="px-4 py-2 bg-gray-200 text-gray-700 rounded-lg text-sm hover:bg-gray-300 transition-colors disabled:opacity-50"
          :disabled="isLoading"
          @click="reset"
        >
          条件クリア
        </button>
        <button
          data-testid="hub-csv"
          class="px-4 py-2 bg-gray-600 text-white rounded-lg text-sm hover:bg-gray-700 transition-colors disabled:opacity-50"
          :disabled="isLoading || isDownloading"
          @click="downloadCsv"
        >
          {{ isDownloading ? 'ダウンロード中...' : 'CSV出力' }}
        </button>
      </div>
    </div>

    <!-- 一覧 -->
    <div class="bg-white rounded-xl p-4 shadow-sm">
      <div v-if="error" class="text-sm text-red-600 mb-3">{{ error }}</div>

      <div v-if="isLoading" class="text-sm text-gray-500 py-8 text-center">読み込み中...</div>

      <div v-else-if="items.length === 0" class="text-sm text-gray-500 py-8 text-center">
        該当する測定値がありません
      </div>

      <div v-else class="overflow-x-auto">
        <table class="w-full text-sm">
          <thead class="bg-gray-50">
            <tr>
              <th class="px-2 py-2 text-left text-gray-500">受信日時</th>
              <th class="px-2 py-2 text-left text-gray-500">端末</th>
              <th class="px-2 py-2 text-left text-gray-500">乗務員</th>
              <th v-if="scope !== 'timecard'" class="px-2 py-2 text-left text-gray-500">区分</th>
              <th v-if="scope !== 'timecard'" class="px-2 py-2 text-left text-gray-500">実施場所</th>
              <th class="px-2 py-2 text-left text-gray-500">免許 有効期限</th>
              <th class="px-2 py-2 text-left text-gray-500">アルコール</th>
              <th class="px-2 py-2 text-left text-gray-500">体温</th>
              <th v-if="scope !== 'tenko'" class="px-2 py-2 text-left text-gray-500">カード</th>
              <th class="px-2 py-2 text-left text-gray-500">種別</th>
              <th class="px-2 py-2 text-left text-gray-500">内容</th>
              <th v-if="showActions" class="px-2 py-2 text-left text-gray-500">操作</th>
            </tr>
          </thead>
          <tbody>
            <!-- 1 行 = 1 点呼 (同じ session_id)。session_id が無い測定は 1 件で 1 行。 -->
            <template v-for="row in sessions" :key="row.key">
              <tr class="border-t border-gray-100">
                <td class="px-2 py-2 text-gray-700 whitespace-nowrap">{{ formatDateTime(row.createdAt) }}</td>
                <td class="px-2 py-2 text-gray-700" :title="row.machineId" data-testid="hub-device">{{ nameOf(row.machineId) }}</td>
                <td class="px-2 py-2 whitespace-nowrap">
                  <span v-if="!row.license" class="text-gray-400">—</span>
                  <span v-else-if="employeeOf(row)" class="text-gray-700">
                    {{ employeeOf(row)?.name }}
                    <span class="text-gray-400 text-xs">({{ employeeOf(row)?.code || '社員番号なし' }})</span>
                  </span>
                  <span v-else class="px-2 py-0.5 rounded text-xs font-medium bg-red-100 text-red-800">未登録</span>
                </td>
                <td v-if="scope !== 'timecard'" class="px-2 py-2 text-gray-700" data-testid="hub-tenko-method">
                  <template v-if="incompleteReason(row)">
                    <span class="px-2 py-0.5 rounded text-xs font-medium bg-red-100 text-red-800 whitespace-nowrap">未完了</span>
                    <div class="mt-1 text-xs text-red-700" data-testid="hub-tenko-incomplete-reason">{{ incompleteReason(row) }}</div>
                  </template>
                  <span v-else class="whitespace-nowrap">{{ row.tenkoMethod ?? '—' }}</span>
                </td>
                <td v-if="scope !== 'timecard'" class="px-2 py-2 whitespace-nowrap text-gray-700" data-testid="hub-tenko-location">
                  {{ row.tenkoLocation ?? '—' }}
                </td>
                <td class="px-2 py-2 whitespace-nowrap text-gray-700">
                  <template v-if="row.license">
                    {{ formatLicenseDate(row.license.expiry) }}
                    <span class="text-gray-400 text-xs">交付 {{ formatLicenseDate(row.license.issue) }}</span>
                  </template>
                  <span v-else class="text-gray-400">—</span>
                </td>
                <td class="px-2 py-2 whitespace-nowrap">
                  <template v-if="row.alcohol">
                    <!-- 吹込不良 (result="error") の value は 0.000 固定なので測定値として出さない -->
                    <span v-if="row.alcohol.value != null && row.alcohol.result !== 'error'" class="text-gray-700">
                      {{ row.alcohol.value.toFixed(3) }} mg/L
                    </span>
                    <span
                      v-if="row.alcohol.result"
                      class="ml-1 px-2 py-0.5 rounded text-xs font-medium"
                      :class="alcoholResultClass(row.alcohol.result, row.alcohol.value ?? 0)"
                    >{{ alcoholResultLabel(row.alcohol.result, row.alcohol.value ?? 0) }}</span>
                  </template>
                  <span v-else class="text-gray-400">—</span>
                </td>
                <td class="px-2 py-2 whitespace-nowrap text-gray-700">
                  <template v-if="row.temperature !== null">{{ row.temperature.toFixed(1) }} &#8451;</template>
                  <span v-else class="text-gray-400">—</span>
                </td>
                <!-- 打刻 (kind=timecard) の中身。これが無いと「—」だらけの
                     読み取れない行になる (Refs ippoan/alc-app-s3#134) -->
                <td v-if="scope !== 'tenko'" class="px-2 py-2 whitespace-nowrap">
                  <template v-if="row.card">
                    <span class="font-mono text-gray-700">{{ row.card.cardId }}</span>
                    <span class="ml-1 text-gray-400 text-xs">{{ cardKindLabel(row.card.cardKind) }}</span>
                  </template>
                  <span v-else class="text-gray-400">—</span>
                </td>
                <td class="px-2 py-2">
                  <span
                    v-for="item in row.items"
                    :key="item.id"
                    class="px-2 py-0.5 mr-1 rounded text-xs font-medium"
                    :class="kindClass(item.kind)"
                  >{{ item.kind }}</span>
                </td>
                <td class="px-2 py-2">
                  <div class="flex flex-col items-start gap-1">
                    <button class="text-blue-600 hover:underline text-xs" @click="toggle(row.key)">
                      {{ expanded.has(row.key) ? '閉じる' : `JSON を表示 (${row.items.length})` }}
                    </button>
                    <button
                      v-if="employeeOf(row)"
                      class="text-blue-600 hover:underline text-xs disabled:opacity-50 disabled:cursor-not-allowed"
                      :disabled="measurementLookup.get(row.key)?.loading"
                      @click="openMeasurementForRow(row)"
                    >
                      {{ measurementLookup.get(row.key)?.loading ? '検索中…' : '測定詳細' }}
                    </button>
                    <span
                      v-if="measurementLookup.get(row.key)?.error"
                      class="text-xs text-red-600"
                    >{{ measurementLookup.get(row.key)?.error }}</span>
                  </div>
                </td>
                <td v-if="showActions" class="px-2 py-2" data-testid="hub-tenko-actions">
                  <TenkoSessionActions
                    v-if="row.tenkoSessionId && row.tenkoSessionStatus"
                    :session-id="row.tenkoSessionId"
                    :status="row.tenkoSessionStatus"
                    @done="onActionDone"
                    @error="onActionError"
                  />
                  <span v-else class="text-gray-400 text-xs">-</span>
                </td>
              </tr>
              <tr v-if="expanded.has(row.key)" class="bg-gray-50">
                <td :colspan="(scope === 'tenko' ? 10 : scope === 'timecard' ? 9 : 11) + (showActions ? 1 : 0)" class="px-2 py-2">
                  <div v-for="item in row.items" :key="item.id" class="mb-2 last:mb-0">
                    <div class="text-xs text-gray-500">
                      {{ item.kind }} / seq {{ item.seq }} / 端末計時 {{ formatDateTime(item.recorded_at) }}
                    </div>
                    <pre class="text-xs text-gray-700 overflow-x-auto">{{ formatPayload(item.payload) }}</pre>
                  </div>
                </td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>

      <!-- ページャ: 点呼単位 (offset・PAGE_SIZE は点呼の数)。次のページの有無は has_more -->
      <div v-if="items.length > 0" class="flex items-center justify-between mt-4">
        <span class="text-sm text-gray-500">{{ pageLabel }}</span>
        <div class="flex gap-2">
          <button
            class="px-3 py-2 bg-gray-200 text-gray-700 rounded-lg text-sm hover:bg-gray-300 disabled:opacity-50"
            :disabled="offset === 0 || isLoading"
            @click="prevPage"
          >
            前へ
          </button>
          <button
            class="px-3 py-2 bg-gray-200 text-gray-700 rounded-lg text-sm hover:bg-gray-300 disabled:opacity-50"
            :disabled="!hasMore || isLoading"
            @click="nextPage"
          >
            次へ
          </button>
        </div>
      </div>
    </div>

    <!-- 測定詳細 (近い時刻の測定を探して当てる。厳密な 1 対 1 の紐づけではない) -->
    <MeasurementDetail
      v-if="selectedMeasurement"
      :measurement="selectedMeasurement"
      :employee-name="selectedEmployeeName"
      @close="selectedMeasurement = null"
      @updated="selectedMeasurement = $event"
    />
  </div>
</template>
