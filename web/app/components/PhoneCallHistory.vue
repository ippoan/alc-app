<script setup lang="ts">
/**
 * 携帯への電話の着信履歴の表 (点呼受付と運行管理者の画面)。携帯の橋渡し (ESP32) から自動で残った分と、手入力の分を並べる (初めは新しい順)。
 *
 * - 手入力で足せる。どの行も名前とメモを書ける (自動の行は、番号・時刻・結果は変えられない)
 * - 1 行ずつ「除外」にできる (「点呼」の列の「×」と同じ印。消さずに取り消し線で出し、「未登録」に数えない。もう一度押すと戻る。2026-12-23 ユーザー決定)
 * - 相手は名前を 1 つ出し、マウスを載せると番号が出る (名前が無ければ番号)。社員 (印「L」) → 人が書いた名前 → 電話帳 (印「電」) の順
 * - 社員の決まっていない番号には、LINE WORKS に在るかを名前の下に出す。直し方はマウスを載せると出る
 * - LINE WORKS に 1 人だけ在る番号は、行の「社員と結び付ける」で、その場で社員を選べる (`PhoneCallLinkModal`)
 * - 名前 (名前が無ければ番号) を押すと、その人の着信だけに絞る。もう一度押すか「すべて表示」で戻る
 * - 「未登録」を押すと、社員でも電話帳でもない番号の着信だけに絞る (名前の絞り込みとは同時に掛けない。この PC には覚えない)
 * - 見出しの携帯の名前のボタンで、その携帯の着信を出す・隠すを切り替える (ほかの絞り込みと一緒に掛かる。測定と携帯の無い手入力の着信はいつも出す。
 *   この PC には覚えない)
 * - 見出しの「着信時刻」「相手・メモ」を押すと並べ替える。人の並びでは同じ人が続く
 * - 着信時刻の月日の右に、その人のその日の何回目の着信かを出す (`PhoneCallNth`)
 * - 「今すぐ取得」で、携帯の中の履歴を読ませる (携帯の橋渡しをつないだ PC でなくてもよい。`usePhoneHistoryRead`)
 * - 社員でない番号は、行からそのまま電話帳 (`PhoneBookModal`) に登録できる
 * - 社員の営業所は、略称 (`OfficeShortNames` で付ける) が在ればそれを出し、マウスを載せると元の名前が出る
 * - 始業・中間・終業の印を、「点呼」の列のボタンで付けられる (`PhoneCallTenkoKinds`)
 * - 行を押して選ぶと、↑↓ で選択が動き、S・D・F で始業・中間・終業の印を付けて次の行へ移り、A で位置の窓を開け閉めする (表の中に focus が在るときだけ)
 * - 電話に一番近いデジタコの記録 (約 10 分おき) の住所と速度を、記録の時刻を添えて出す。押すと前後 1 時間の地図と表 (`PhoneCallPositions`)
 * - 携帯 (MAC アドレス) には、「携帯」の列を押して名前を付けられる
 * - 「検知器」を押すと、検知器の測定 (旧検知機と新しい検知器) を時刻の順に混ぜて出す (`useMeasureRows`。この PC が覚える)。
 *   印・絞り込み・並べ替えは着信と同じ。編集・除外・何回目かは着信だけ
 */
import type { ComponentPublicInstance } from 'vue'
import type { PhoneCall, PhoneCallPhone, PhoneCallTenkoKind } from '~/types'
import { dayLineClass } from '~/utils/day-line'
import { jstMonthDay } from '~/utils/jst'
import { phoneReadText } from '~/utils/phone-bridge-frame'
import { isMeasure, type MeasureRow } from '~/utils/measure-rows'
import { callName, callerKey, nthCallsOfDay, sortByCaller } from '~/utils/phone-call-nth'
import { KIND_KEYS, MOVE_KEYS, scrollToRow } from '~/utils/tenko-mark-keys'
import { MANAGER_DEVICE_AUTH_FAILED_MESSAGE, cleanPhoneNumber, listPhoneCalls, relinkPhoneCalls, savePhoneCall, setPhoneName } from '~/utils/api'

const { scrollClass = 'max-h-96' } = defineProps<{
  /** 表の高さの決め方 (Tailwind のクラス)。点呼受付では隣の点呼履歴と枠の高さをそろえるために渡す */
  scrollClass?: string
}>()

const LIMIT = 200
/** ほかの席・別の PC で残った分を拾う間隔 */
const RELOAD_MS = 60_000
/** 終わりの知らせが無いまま、これだけたったら結果は「不明」にする */
const RINGING_MAX_MS = 3 * 60_000

/** デジタコは 10 分おきに届く。これより古ければ止まっているかもしれない */
const DTAKO_STALE_MS = 60 * 60_000

const calls = ref<PhoneCall[]>([])
/** 着信の id → その人のその日の何回目か */
const nth = computed(() => nthCallsOfDay(calls.value, LIMIT))
const phones = ref<PhoneCallPhone[]>([])
/** デジタコの一番新しい記録の時刻と、読んだ時に古すぎたか */
const dtako = ref<{ at: string, stale: boolean } | null>(null)
const loaded = ref(false)
const error = ref<string | null>(null)
/** 席の鍵もログインも無い PC。直し方は同じ画面の上の欄に出るので、ここでは警告しない (2026-12-20 ユーザー指示) */
const noKey = ref(false)
const collapsed = ref(false)

const { isReading, message: readMessage, phones: registered, log: readLog, read } = usePhoneHistoryRead()

/** どれかの携帯を最後に読めた時刻 */
const lastRead = computed(() => registered.value.reduce<string | null>((max, p) => p.code === 0 && p.at && (!max || p.at > max) ? p.at : max, null))
const logOpen = ref(false)

/** 番号から社員の名前を引き直す (「血圧の通知」で社員と LINE WORKS を結び付けた後など) */
const relinking = ref(false)
const relinkMessage = ref<string | null>(null)
async function relink() {
  relinking.value = true
  try {
    const { linked } = await relinkPhoneCalls()
    relinkMessage.value = linked ? `${linked} 件の名前を更新しました` : '新しく付いた名前はありません'
    await load()
  }
  catch (e) {
    relinkMessage.value = `名前を取り直せませんでした: ${(e as Error).message}`
  }
  relinking.value = false
}

let seq = 0
async function load() {
  const mine = ++seq
  try {
    const res = await listPhoneCalls(LIMIT)
    if (mine !== seq) return
    calls.value = res.calls
    phones.value = res.phones
    const at = res.dtako_updated_at
    dtako.value = at ? { at, stale: Date.now() - Date.parse(at) > DTAKO_STALE_MS } : null
    loaded.value = true
    error.value = null
    noKey.value = false
  }
  catch (e) {
    if (mine !== seq) return
    noKey.value = (e as Error).message === MANAGER_DEVICE_AUTH_FAILED_MESSAGE
    error.value = noKey.value ? null : `着信履歴を読めませんでした: ${(e as Error).message}`
  }
}

// --- 検知器の測定 ---

const MEASURES_KEY = 'alc-phone-history-measures'
/** 検知器の測定を混ぜるか */
const measuresOn = ref(localStorage.getItem(MEASURES_KEY) === '1')
const HOUR_MS = 60 * 60_000
/** 測定を混ぜるのは、一番古い着信から今まで (7 日まで。着信が無ければ 7 日)。終わりは時計のずれの分だけ先にする */
const measures = useMeasureRows(measuresOn, () => {
  const now = Date.now()
  const week = now - 7 * 24 * HOUR_MS
  const oldest = calls.value.at(-1)
  return { from: new Date(oldest ? Math.max(Date.parse(oldest.started_at), week) : week).toISOString(), to: new Date(now + HOUR_MS).toISOString() }
})
const { rows: measureRows, error: measureError, legacyError, legacyLoading, legacyPartial } = measures

function toggleMeasures() {
  measuresOn.value = !measuresOn.value
  localStorage.setItem(MEASURES_KEY, measuresOn.value ? '1' : '0')
  void measures.refresh()
}

async function loadAll() {
  await load()
  await measures.refresh()
}

let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  void loadAll()
  timer = setInterval(() => void loadAll(), RELOAD_MS)
})
onUnmounted(() => {
  seq++
  clearInterval(timer)
})
// この PC で着信が残ったとき・席の鍵が取れるようになったときは、待たずに読み直す
watch([usePhoneCallChanges(), useManagerDeviceToken().managerJwtRecoveredCount], () => void loadAll())

// --- 表示 ---

const JST_MS = 9 * 60 * 60_000
/** ISO → 日時の欄の値 (日本時間の `YYYY-MM-DDTHH:mm`) */
const toInput = (iso: string) => new Date(Date.parse(iso) + JST_MS).toISOString().slice(0, 16)
const fromInput = (v: string) => new Date(`${v}:00+09:00`).toISOString()
/** 着信時刻 (日本時間の `M/D HH:mm:ss`) */
function timeText(iso: string): string {
  const [date, time] = new Date(Date.parse(iso) + JST_MS).toISOString().split('T') as [string, string]
  return `${jstMonthDay(date)} ${time.slice(0, 8)}`
}

function phoneName(mac: string | null): string {
  return mac ? phones.value.find(p => p.phone_mac === mac)?.name ?? mac : ''
}

function resultText(c: PhoneCall): string {
  if (c.answered_at) return '出た'
  if (c.ended_at) return '不在'
  return c.source === 'auto' && Date.now() - Date.parse(c.started_at) < RINGING_MAX_MS ? '着信中' : '不明'
}

const LINEWORKS_MATCH = {
  none: { text: 'LINE WORKS に無い番号', title: undefined },
  one: { text: 'LINE WORKS にあり (社員と未結び付け)', title: '「社員と結び付ける」で社員を選ぶと、名前が付きます' },
  many: { text: 'LINE WORKS で 2 人以上が同じ番号', title: 'LINE WORKS の番号を 1 人だけに直すと、社員と結び付けられます' },
}
/** 社員の決まっていない番号が、LINE WORKS に在るか。まだ引いていない着信では出さない */
const lineworksMatch = (c: PhoneCall) => !c.employee_id && c.caller_number && c.lineworks_match ? LINEWORKS_MATCH[c.lineworks_match] : undefined
/** その場で社員と結び付けられる番号か (LINE WORKS に 1 人だけ在る) */
const linkable = (c: PhoneCall) => lineworksMatch(c) === LINEWORKS_MATCH.one
/** 位置の無い着信で、3 行分のうち LINE WORKS の表示とボタンに使わなかった行 */
const blankLines = (c: PhoneCall) => Array(3 - Number(!!lineworksMatch(c)) - Number(linkable(c))).fill(' ').join('\n')

/** 名前がどこから来たかの印 (「L」「電」) */
const MARK = 'mr-1 rounded bg-gray-100 px-1 text-xs text-gray-500'

/** 携帯の色 (結果の「不在」の赤と「開発用」の黄は使わない) */
const PHONE_COLORS = [
  'bg-blue-100 text-blue-800', 'bg-green-100 text-green-800', 'bg-purple-100 text-purple-800', 'bg-orange-100 text-orange-800',
  'bg-teal-100 text-teal-800', 'bg-pink-100 text-pink-800', 'bg-indigo-100 text-indigo-800', 'bg-lime-100 text-lime-800',
]
/** 出てくる携帯を MAC の順に並べた番目で決める (どの PC でも同じ色。8 台を超えたら同じ色が出る) */
const colored = computed(() => [...new Set([
  ...phones.value.map(p => p.phone_mac), ...calls.value.flatMap(c => c.phone_mac ?? []), ...registered.value.map(p => p.mac),
])].sort())
const phoneColor = (mac: string) => PHONE_COLORS[colored.value.indexOf(mac) % PHONE_COLORS.length]

// --- 人で絞る・並べ替える ---

/** 名前を押した着信の id。人の見分けでなく id を持つ (読み直しで番号に社員が結び付いても、同じ人を指し続ける) */
const onlyId = ref<string | null>(null)
/** 着信と、混ぜている測定 (新しい順。同じ時刻なら着信が上) */
const all = computed<(PhoneCall | MeasureRow)[]>(() => measureRows.value.length
  ? [...calls.value, ...measureRows.value].sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at))
  : calls.value)
/** 絞っている人の着信。押した着信が消えた・番号が無くなったときは絞っていない */
const only = computed(() => all.value.find(c => c.id === onlyId.value && callerKey(c)))
/** 除外した (点呼簿に登録しない) 着信か */
const isExcluded = (c: PhoneCall | MeasureRow) => !!c.tenko_kinds?.includes('skip')
/** 社員でも電話帳でもない番号の着信か (行に「電話帳に登録」が出る着信)。除外した物は数えない */
const isUnregistered = (c: PhoneCall): c is PhoneCall & { caller_number: string } => !!c.caller_number && !c.employee_id && !c.book_name && !isExcluded(c)
const unregistered = computed(() => calls.value.filter(isUnregistered))
/** 未登録の着信だけに絞っているか */
const unregisteredOnly = ref(false)
const sort = ref<{ by: 'time' | 'caller', descending: boolean }>({ by: 'time', descending: true })
/** 隠している携帯 (MAC) */
const hiddenPhones = ref<string[]>([])
const togglePhone = (mac: string) => rearrange(() => {
  hiddenPhones.value = hiddenPhones.value.includes(mac) ? hiddenPhones.value.filter(m => m !== mac) : [...hiddenPhones.value, mac]
})
/** 隠した携帯の着信でないか (測定と携帯の無い着信は出す) */
const onShownPhone = (c: PhoneCall | MeasureRow) => isMeasure(c) || !c.phone_mac || !hiddenPhones.value.includes(c.phone_mac)
/** 表に出す行 (`all` は新しい順) */
const shown = computed(() => {
  const key = only.value && callerKey(only.value)
  const list = (unregisteredOnly.value ? unregistered.value : key ? all.value.filter(c => callerKey(c) === key) : all.value).filter(onShownPhone)
  if (sort.value.by === 'caller') return sortByCaller(list, sort.value.descending)
  return sort.value.descending ? list : [...list].reverse()
})

/** 絞る・戻す・並べ替える。行が動いた後に、選んでいる行が見える所までスクロールする */
async function rearrange(change: () => void) {
  change()
  await nextTick()
  scrollToSelected()
}

/** 名前を押せるようにする属性。番号の無い着信は誰か分からないので、押せない文字のまま */
function nameButton(c: PhoneCall) {
  if (!callerKey(c)) return {}
  return {
    'type': 'button',
    'class': 'text-left hover:underline',
    'data-testid': 'phone-history-only',
    'onClick': () => filterBy(c),
  }
}

/** 絞っていなければその人に絞り、絞っていれば戻す。未登録の絞り込みは解く */
function filterBy(c: PhoneCall | MeasureRow) {
  void rearrange(() => {
    onlyId.value = only.value ? null : c.id
    unregisteredOnly.value = false
  })
}

/** 未登録の着信だけに絞る・戻す。人の絞り込みは解く */
function toggleUnregistered() {
  void rearrange(() => {
    unregisteredOnly.value = !unregisteredOnly.value
    onlyId.value = null
  })
}

function showAll() {
  tableBox.value!.focus({ preventScroll: true })
  void rearrange(() => { onlyId.value = null })
}

/** 同じ見出しなら向きを変える。ほかの並びから移ったときは、時刻は新しい順・人は昇順から */
function sortBy(by: 'time' | 'caller') {
  const descending = sort.value.by === by ? !sort.value.descending : by === 'time'
  void rearrange(() => { sort.value = { by, descending } })
}
const ariaSort = (by: 'time' | 'caller') => sort.value.by !== by ? undefined : sort.value.descending ? 'descending' : 'ascending'
const COLUMNS = [{ by: 'time', label: '着信時刻' }, { by: 'caller', label: '相手・メモ' }] as const

// --- 手入力・書き直し ---

/** 編集中の行 (`row` が null なら新しい手入力) */
const form = ref<{ row: PhoneCall | null, at: string, number: string, name: string, phone: string, result: 'answered' | 'missed' | 'unknown', memo: string } | null>(null)
const saving = ref(false)
const formError = ref<string | null>(null)
/** 自動の行は名前とメモだけ */
const factsLocked = computed(() => form.value?.row?.source === 'auto')
/** 名前の付いた携帯と、履歴に出てくる携帯 */
const knownPhones = computed(() => [...new Set([...phones.value.map(p => p.phone_mac), ...calls.value.flatMap(c => c.phone_mac ?? [])])])

function openForm(row: PhoneCall | null) {
  formError.value = null
  form.value = {
    row,
    at: toInput(row?.started_at ?? new Date().toISOString()),
    number: row?.caller_number ?? '',
    name: row?.caller_name ?? '',
    phone: row?.phone_mac ?? '',
    result: !row ? 'answered' : row.answered_at ? 'answered' : row.ended_at ? 'missed' : 'unknown',
    memo: row?.memo ?? '',
  }
}

async function submit() {
  const f = form.value!
  saving.value = true
  formError.value = null
  try {
    const number = cleanPhoneNumber(f.number)
    const at = fromInput(f.at)
    await savePhoneCall({
      started_at: at,
      phone_mac: f.phone || null,
      caller_number: number || null,
      caller_name: f.name || null,
      memo: f.memo || null,
      // 手入力では出た時刻・終わりの時刻は聞かない (結果だけを残す)
      answered_at: f.result === 'answered' ? at : null,
      ended_at: f.result === 'missed' ? at : null,
    }, f.row?.id)
    form.value = null
    await load()
  }
  catch (e) {
    formError.value = `保存できませんでした: ${(e as Error).message}`
  }
  saving.value = false
}

async function run(what: string, fn: () => Promise<void>) {
  try {
    await fn()
    await load()
  }
  catch (e) {
    error.value = `${what}: ${(e as Error).message}`
  }
}

/** 除外する・戻す */
function toggleExcluded(c: PhoneCall) {
  const { id, started_at, phone_mac, caller_number, caller_name, memo, answered_at, ended_at } = c
  const tenko_kinds: PhoneCallTenkoKind[] = isExcluded(c) ? [] : ['skip']
  void run('除外を保存できませんでした', () => savePhoneCall({ started_at, phone_mac, caller_number, caller_name, memo, answered_at, ended_at, tenko_kinds }, id))
}

/** 除外した行: 時刻・相手・結果を薄くして取り消し線 (中のボタンには線が引き継がれないので、中の物にも付ける) */
const EXCLUDED_CLASS = '[&>td:nth-child(-n+2)]:opacity-50 [&>td:nth-child(-n+2)]:line-through [&>td:nth-child(-n+2)_*]:line-through [&>td:nth-child(4)]:opacity-50 [&>td:nth-child(4)]:line-through'

/** 名前を付けている携帯 (表の「携帯」の列を押すと開く) */
const naming = ref<{ mac: string, name: string } | null>(null)
function openNaming(mac: string) {
  naming.value = { mac, name: phones.value.find(p => p.phone_mac === mac)?.name ?? '' }
}
function submitNaming() {
  const { mac, name } = naming.value!
  naming.value = null
  void run('携帯の名前を保存できませんでした', () => setPhoneName(mac, name.trim()))
}

// --- 電話に近い時刻の位置 ---

/** 前後 1 時間の位置を開いている着信 */
const positionsOf = ref<PhoneCall | null>(null)

// --- 電話帳 ---

/** 開いている電話帳。番号を持っていれば、その番号を入れた登録の欄から始める */
const book = ref<{ initial?: { number: string, name: string } } | null>(null)

// --- LINE WORKS の人と社員の結び付け ---

/** 結び付けの窓を開いている着信 */
const linking = ref<PhoneCall | null>(null)
function onLinked() {
  linking.value = null
  void load()
}

// --- 営業所の略称 ---

const officesOpen = ref(false)

// --- 行を選んで、キーで印を付ける・位置の窓を開く ---

/** 印を持つサーバーの応答か (古いサーバーでは選ばせない) */
const markable = computed(() => all.value.some(c => c.tenko_kinds))
/** 選んだ着信の id (読み直しで行がずれても、同じ着信を指す) */
const selected = ref<string | null>(null)
const tableBox = ref<HTMLElement | null>(null)
const kindButtons = ref<(ComponentPublicInstance<{ call: PhoneCall | MeasureRow }> & { press: (kind: PhoneCallTenkoKind) => boolean })[]>([])

function selectRow(c: PhoneCall | MeasureRow, e: MouseEvent) {
  if (!markable.value) return
  selected.value = c.id
  // 行の中のボタンは保存の途中に押せなくなって focus を失うので、表へ移す。キーで押したボタン (detail = 0) からは奪わない
  if (e.detail > 0 || !(e.target as Element).closest('button')) tableBox.value!.focus({ preventScroll: true })
}

/** 選択を前・次の行へ動かし、見える所までスクロールする */
function moveSelection(step: number) {
  const index = shown.value.findIndex(c => c.id === selected.value)
  selected.value = shown.value[Math.min(Math.max(index + step, 0), shown.value.length - 1)]!.id
  scrollToSelected()
}

/** 選んでいる行が表に在れば、見える所までスクロールする。先に表の枠の中を (見出しの下に隠れない所まで)、枠ごと画面の外なら続けて画面を動かす */
function scrollToSelected() {
  const index = shown.value.findIndex(c => c.id === selected.value)
  if (index < 0) return
  const box = tableBox.value!
  const row = box.querySelectorAll<HTMLElement>('tbody tr')[index]!
  const top = row.offsetTop - box.querySelector('thead')!.offsetHeight
  const bottom = row.offsetTop + row.offsetHeight - box.clientHeight
  box.scrollTop = Math.min(Math.max(box.scrollTop, bottom), top)
  scrollToRow(row)
}

function onTableKeydown(e: KeyboardEvent) {
  if (!markable.value || e.ctrlKey || e.altKey || e.metaKey) return
  // 欄・窓を開いた後も focus は表に残りうる (位置の窓を A で閉じるのは、窓の側)
  if (form.value || naming.value || positionsOf.value || book.value || linking.value || officesOpen.value) return
  const step = MOVE_KEYS[e.code]
  const kind = KIND_KEYS[e.code]
  // Shift + ↑↓ は文字の選択に使う
  if (step && !e.shiftKey) {
    e.preventDefault()
    moveSelection(step)
  }
  else if (kind && !e.repeat) {
    // 保存は待たない。前の保存がまだの行では付けられないので、選択も動かさない
    if (kindButtons.value.find(b => b.$props.call.id === selected.value)?.press(kind)) moveSelection(1)
  }
  else if (e.code === 'KeyA' && !e.repeat) {
    const call = shown.value.find(c => c.id === selected.value)
    if (!call?.position || isMeasure(call)) return
    // 同じ 1 回の A を、開いた窓に閉じる合図と取らせない
    e.preventDefault()
    positionsOf.value = call
  }
}

/** 位置の窓を閉じ、続けてキーで選べるように focus を表へ戻す */
function closePositions() {
  positionsOf.value = null
  tableBox.value?.focus({ preventScroll: true })
}

// 入力の途中で新しい版への読み込み直しをさせない
useKioskScreen().declareReloadBlocked(() => form.value !== null || naming.value !== null)
</script>

<template>
  <div class="bg-white rounded-2xl shadow-sm border overflow-hidden" :data-collapsed="collapsed" data-testid="phone-history">
    <div class="px-4 py-3 bg-gray-50 flex items-center justify-between gap-2" :class="{ 'border-b': !collapsed }">
      <h2 class="shrink-0 text-sm font-medium text-gray-600">電話の着信履歴</h2>
      <div class="flex flex-wrap justify-end gap-2 text-xs">
        <template v-if="!collapsed && !form">
          <button class="px-2 py-1 rounded border" :class="measuresOn ? 'border-blue-600 bg-blue-600 text-white' : 'hover:bg-gray-100'" :aria-pressed="measuresOn" title="検知器の測定を、着信と一緒に時刻の順に出します" data-testid="phone-measures-toggle" @click="toggleMeasures">検知器</button>
          <button class="px-2 py-1 rounded border" :class="unregisteredOnly ? 'border-blue-600 bg-blue-600 text-white' : 'hover:bg-gray-100'" :aria-pressed="unregisteredOnly" title="社員でも電話帳でもない番号の着信だけを出します" data-testid="phone-unregistered-toggle" @click="toggleUnregistered">未登録 ({{ unregistered.length }})</button>
          <button
            v-for="mac in knownPhones"
            :key="mac"
            class="px-2 py-1 rounded border font-medium"
            :class="hiddenPhones.includes(mac) ? 'bg-white text-gray-400 line-through' : phoneColor(mac)"
            :aria-pressed="!hiddenPhones.includes(mac)"
            title="この携帯の着信を出す・隠す"
            data-testid="phone-filter-phone"
            @click="togglePhone(mac)"
          >{{ phoneName(mac) }}</button>
          <button v-if="measuresOn" class="px-2 py-1 rounded border hover:bg-gray-100 disabled:opacity-50" :disabled="legacyLoading" data-testid="phone-measures-update" @click="measures.update()">{{ legacyLoading ? '旧検知機を読み込み中…' : '検知器を更新' }}</button>
          <button class="px-2 py-1 rounded border hover:bg-gray-100" data-testid="phone-book-open" @click="book = {}">電話帳</button>
          <button class="px-2 py-1 rounded border hover:bg-gray-100" data-testid="office-short-open" @click="officesOpen = true">営業所の略称</button>
          <button class="px-2 py-1 rounded border hover:bg-gray-100 disabled:opacity-50" :disabled="relinking" data-testid="phone-relink" @click="relink">{{ relinking ? '取り直し中…' : '名前を取り直す' }}</button>
          <button class="px-2 py-1 rounded border border-blue-600 text-blue-700 hover:bg-blue-50 disabled:opacity-50" :disabled="isReading" data-testid="phone-read" @click="read(null)">{{ isReading ? '取得中…' : '今すぐ取得' }}</button>
        </template>
        <button v-if="!collapsed && !form" class="px-2 py-1 rounded bg-blue-600 text-white hover:bg-blue-700" data-testid="phone-history-add" @click="openForm(null)">手入力で追加</button>
        <button class="px-2 py-1 rounded text-gray-500 hover:bg-gray-200" data-testid="phone-history-toggle" @click="collapsed = !collapsed">{{ collapsed ? '開く' : '最小化' }}</button>
      </div>
    </div>

    <template v-if="!collapsed">
      <p v-if="dtako" class="px-4 py-2 border-b text-xs" :class="dtako.stale ? 'text-red-600 font-medium' : 'text-gray-500'" data-testid="phone-dtako-updated">デジタコ更新 {{ timeText(dtako.at).slice(0, -3) }} (10 分おき){{ dtako.stale ? ' 止まっているかもしれません' : '' }}</p>
      <!-- 橋渡し (ATOM) に登録してある携帯。つないだ PC でなくても、1 台ずつ取得して結果を見られる -->
      <ul v-if="registered.length" class="px-4 py-2 border-b space-y-1 text-xs" data-testid="phone-registered">
        <li class="flex items-center justify-between gap-2 text-gray-500">
          <span data-testid="phone-last-read">最終更新 {{ lastRead ? timeText(lastRead) : '—' }} (5 分おきに自動で取得)</span>
          <button class="px-2 py-0.5 rounded border hover:bg-gray-50" :aria-expanded="logOpen" data-testid="phone-log-toggle" @click="logOpen = !logOpen">取得の記録{{ logOpen ? 'を閉じる' : '' }}</button>
        </li>
        <li v-for="p in registered" :key="p.mac" class="flex flex-wrap items-center gap-2" data-testid="phone-registered-row">
          <button class="px-2 py-0.5 rounded border border-blue-600 text-blue-700 hover:bg-blue-50 disabled:opacity-50" :disabled="isReading" data-testid="phone-registered-read" @click="read(p.mac)">取得</button>
          <button class="rounded px-1.5 py-0.5 font-medium hover:underline" :class="phoneColor(p.mac)" title="押すと携帯の名前を変えられます" data-testid="phone-registered-name" @click="openNaming(p.mac)">{{ phoneName(p.mac) }}</button>
          <span class="text-gray-500">{{ p.code === null ? 'まだ取得していません' : phoneReadText(p.code, p.count) }}{{ p.at ? ` (${timeText(p.at)})` : '' }}</span>
        </li>
      </ul>
      <div v-if="logOpen && registered.length" class="max-h-48 shrink-0 overflow-auto border-b bg-gray-50 px-4 py-2 text-xs text-gray-600" data-testid="phone-log">
        <p v-if="readLog.length === 0">まだ記録がありません</p>
        <p v-for="l in readLog" :key="`${l.at} ${l.mac}`" data-testid="phone-log-row">
          {{ l.at ? timeText(l.at) : '—' }} {{ l.auto ? '自動' : '手動' }} {{ phoneName(l.mac) }}: {{ phoneReadText(l.code ?? 1, l.count) }}{{ l.added ? `、新しく ${l.added} 件` : '' }}
        </p>
      </div>
      <p v-if="relinkMessage" class="px-4 py-2 text-xs text-gray-600 border-b" data-testid="phone-relink-message">{{ relinkMessage }}</p>
      <p v-if="readMessage" class="px-4 py-2 text-xs text-gray-600 border-b" data-testid="phone-read-message">{{ readMessage }}</p>
      <p v-if="error" class="px-4 py-2 text-sm text-red-700 bg-red-50" data-testid="phone-history-error">{{ error }}</p>
      <template v-if="measuresOn">
        <p v-if="measureError" class="px-4 py-2 text-sm text-red-700 bg-red-50" data-testid="phone-measures-error">{{ measureError }}</p>
        <p v-if="legacyError" class="px-4 py-2 border-b text-xs text-amber-700" data-testid="phone-measures-legacy-error">旧検知機の、印の無い測定は出ていないことがあります: {{ legacyError }}</p>
        <p v-if="legacyPartial" class="px-4 py-2 border-b text-xs text-amber-700" data-testid="phone-measures-partial">旧検知機の記録の一部を読めていません。運行管理者の画面の「旧検知機」のタブで確かめてください</p>
      </template>

      <form v-if="form" class="p-4 border-b bg-blue-50 space-y-2 text-sm" data-testid="phone-history-form" @submit.prevent="submit">
        <p v-if="factsLocked" class="text-xs text-gray-500">自動で残った着信です。名前とメモを書けます</p>
        <p v-if="factsLocked" data-testid="phone-form-number-text">電話番号 <span class="font-mono">{{ form.number || '番号なし' }}</span></p>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <template v-if="!factsLocked">
            <label>日時<input v-model="form.at" type="datetime-local" required class="mt-1 w-full rounded border px-2 py-1" data-testid="phone-form-at"></label>
            <label>電話番号<input v-model="form.number" type="tel" autocomplete="off" placeholder="空なら非通知・不明" class="mt-1 w-full rounded border px-2 py-1" data-testid="phone-form-number"></label>
            <label>結果
              <select v-model="form.result" class="mt-1 w-full rounded border px-2 py-1" data-testid="phone-form-result">
                <option value="answered">出た</option>
                <option value="missed">不在</option>
                <option value="unknown">不明</option>
              </select>
            </label>
            <label>着信した携帯
              <select v-model="form.phone" class="mt-1 w-full rounded border px-2 py-1" data-testid="phone-form-phone">
                <option value="">指定しない</option>
                <option v-for="mac in knownPhones" :key="mac" :value="mac">{{ phoneName(mac) }}</option>
              </select>
            </label>
          </template>
          <label>相手の名前<input v-model="form.name" maxlength="100" autocomplete="off" class="mt-1 w-full rounded border px-2 py-1" data-testid="phone-form-name"></label>
        </div>
        <label class="block">メモ<textarea v-model="form.memo" maxlength="2000" rows="2" class="mt-1 w-full rounded border px-2 py-1" data-testid="phone-form-memo" /></label>
        <p v-if="formError" class="text-red-700" data-testid="phone-form-error">{{ formError }}</p>
        <div class="flex gap-2">
          <button type="submit" :disabled="saving" class="px-4 py-1.5 rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50">保存</button>
          <button type="button" class="px-4 py-1.5 rounded bg-gray-200 hover:bg-gray-300" data-testid="phone-form-cancel" @click="form = null">やめる</button>
        </div>
      </form>

      <form v-if="naming" class="px-4 py-3 border-b bg-blue-50 flex flex-wrap items-end gap-2 text-sm" data-testid="phone-naming" @submit.prevent="submitNaming">
        <label class="flex-1 min-w-48">この携帯の名前 <span class="font-mono text-xs text-gray-400">{{ naming.mac }}</span>
          <input v-model="naming.name" maxlength="100" placeholder="例: 本社の携帯" autocomplete="off" class="mt-1 w-full rounded border px-2 py-1" data-testid="phone-name">
        </label>
        <button type="submit" class="px-4 py-1.5 rounded bg-blue-600 text-white hover:bg-blue-700">保存</button>
        <button type="button" class="px-4 py-1.5 rounded bg-gray-200 hover:bg-gray-300" data-testid="phone-naming-cancel" @click="naming = null">やめる</button>
      </form>

      <p v-if="markable" class="px-4 py-1 border-b text-xs text-gray-500" data-testid="phone-history-keys">行を押して選び、↑↓ で移動。A 地図・S 始業・D 中間・F 終業 (印を付けると次の行へ)</p>
      <p v-if="only" class="px-4 py-1 border-b bg-blue-50 text-xs text-gray-700" data-testid="phone-history-filter">
        {{ callName(only) }} の{{ measuresOn ? '着信と測定' : '着信' }}だけ ({{ shown.length }} 件)
        <button type="button" class="ml-2 rounded border bg-white px-2 py-0.5 hover:bg-gray-100" data-testid="phone-history-show-all" @click="showAll">すべて表示</button>
      </p>
      <p v-if="all.length === 0" class="px-4 py-6 text-center text-sm text-gray-400" data-testid="phone-history-empty">{{ loaded ? '着信はまだありません' : error ? '' : noKey ? 'この PC では表示できません' : '読み込み中…' }}</p>
      <p v-else-if="shown.length === 0" class="px-4 py-6 text-center text-sm text-gray-400" data-testid="phone-history-unregistered-empty">{{ unregisteredOnly ? '未登録の着信はありません' : '選んだ携帯の着信はありません' }}</p>
      <div v-else ref="tableBox" class="overflow-auto -outline-offset-2" :class="scrollClass" :tabindex="markable ? 0 : undefined" data-testid="phone-history-scroll" @keydown="onTableKeydown">
        <!-- 枠の幅に収める (横にスクロールさせない): 列の余白を詰め、印とボタンは行の高さ (4 行分) の中で縦に積む -->
        <table class="w-full text-sm whitespace-nowrap">
          <thead class="sticky top-0 bg-white">
            <tr class="border-b text-left text-gray-400">
              <!-- ▲▼ は列の幅を広げないように、文字の右の余白へはみ出させる -->
              <th v-for="{ by, label } in COLUMNS" :key="by" class="py-2 px-1.5 font-medium" :aria-sort="ariaSort(by)">
                <button type="button" class="relative hover:underline" :data-testid="`phone-history-sort-${by}`" @click="sortBy(by)">{{ label }}<span v-if="sort.by === by" class="absolute left-full top-1/2 -translate-y-1/2 text-[0.625rem]" aria-hidden="true">{{ sort.descending ? '▼' : '▲' }}</span></button>
              </th>
              <th class="py-2 px-1.5 font-medium">点呼</th>
              <th class="py-2 px-1.5 font-medium">結果</th>
              <th class="py-2 px-1.5 font-medium">携帯</th>
              <th class="py-2 px-1.5" />
            </tr>
          </thead>
          <tbody>
            <tr v-for="(c, row) in shown" :key="c.id" class="border-b border-gray-100 align-middle" :class="[sort.by === 'time' && dayLineClass(c.started_at, shown[row - 1]?.started_at), { 'bg-blue-100': c.id === selected }, isExcluded(c) && EXCLUDED_CLASS]" :data-excluded="isExcluded(c)" :aria-current="c.id === selected || undefined" data-testid="phone-history-row" @click="selectRow(c, $event)">
              <td class="py-2 px-1.5 text-gray-700 border-l-4" :class="c.id === selected ? 'border-l-blue-600' : 'border-l-transparent'" data-testid="phone-history-time"><!-- 月日 (右端に何回目かの印) と時刻の 2 行。w-0 min-w-full: 印で列を広げない --><span v-for="(t, i) in timeText(c.started_at).split(' ')" :key="t" class="flex items-center justify-between" :class="{ 'w-0 min-w-full': i === 0 }">{{ t }}<PhoneCallNth v-if="i === 0" :nth="nth.get(c.id)" /></span></td>
              <PhoneHistoryMeasure v-if="isMeasure(c)" :row="c" @only="filterBy(c)">
                <PhoneCallTenkoKinds ref="kindButtons" :call="c" :save="measures.saveKinds" />
              </PhoneHistoryMeasure>
              <template v-else>
                <td class="py-2 px-1.5 whitespace-normal min-w-32">
                  <!-- 行の高さをそろえる: 名前・住所・場所の名前・時刻と速度の 4 行分。高くなるのはメモと 2 つ目の名前の分だけ -->
                  <!-- 営業所は列の右端にそろえる。幅が足りなければ、名前でなく営業所を切る (2 文字分は残す) -->
                  <p v-if="c.employee_name" class="flex items-baseline text-gray-800" :title="c.caller_number ?? undefined" data-testid="phone-history-employee">
                    <span class="whitespace-nowrap"><span :class="MARK" title="LINE WORKS の番号から">L</span><component :is="callerKey(c) ? 'button' : 'span'" v-bind="nameButton(c)">{{ c.employee_name }}</component><span v-if="c.employee_code" class="ml-1 text-xs text-gray-500">({{ c.employee_code }})</span></span>
                    <span v-if="c.employee_office || c.employee_department" class="ml-auto grid min-w-[1.625rem] grid-cols-1 pl-0.5 text-right text-xs text-gray-500" :title="c.employee_department || c.employee_office || undefined" data-testid="phone-history-department"><span class="truncate">{{ c.employee_office || c.employee_department }}</span></span>
                  </p>
                  <p v-else-if="c.caller_name" class="text-gray-800" :title="c.caller_number ?? undefined" data-testid="phone-history-caller"><component :is="callerKey(c) ? 'button' : 'span'" v-bind="nameButton(c)">{{ c.caller_name }}</component></p>
                  <p v-else-if="c.book_name" class="flex items-baseline text-gray-800" :title="c.caller_number ?? undefined" data-testid="phone-history-book"><span :class="MARK" title="電話帳">電</span><component :is="callerKey(c) ? 'button' : 'span'" v-bind="nameButton(c)">{{ c.book_name }}</component></p>
                  <p v-else class="font-mono text-gray-900" data-testid="phone-history-number"><component :is="callerKey(c) ? 'button' : 'span'" v-bind="nameButton(c)">{{ c.caller_number ?? '番号なし' }}</component></p>
                  <p v-if="c.employee_name && c.caller_name" class="text-xs text-gray-500">{{ c.caller_name }}</p>
                  <p v-else-if="c.caller_name && c.book_name" class="text-xs text-gray-500" data-testid="phone-history-book"><span :class="MARK" title="電話帳">電</span>{{ c.book_name }}</p>
                  <p v-if="c.memo" class="text-xs text-gray-500 whitespace-pre-wrap break-words">{{ c.memo }}</p>
                  <!-- 電話の瞬間の位置ではないので、記録の時刻 (元が分まで) を必ず添え、約 10 分おきの記録であることを title と窓の中に書く。
                       ボタンは列の幅いっぱいだが、押せるのは文字の上 (w-fit の箱) だけにして、空いた所は行の選択に残す -->
                  <button v-if="c.position" type="button" class="pointer-events-none [&_.w-fit]:pointer-events-auto block min-w-full text-left text-xs text-blue-700 hover:underline" title="電話に一番近いデジタコの記録 (約 10 分おき) です。押すと電話の前後 1 時間の記録を見られます" data-testid="phone-history-position" @click="positionsOf = c">
                    <AddressLines :address="c.position.address || '位置なし'" fixed-lines />
                    <span class="block w-fit whitespace-nowrap">{{ toInput(c.position.at).slice(11) }} <SpeedBadge :speed="c.position.speed" /></span>
                  </button>
                  <!-- 位置の無い着信でも、同じ text-xs の 3 行分を空ける。社員でない番号では、その中に LINE WORKS に在るかと、結び付けのボタンを出す (w-0 min-w-full: 列を広げない) -->
                  <div v-else class="text-xs" data-testid="phone-history-no-position">
                    <p v-if="lineworksMatch(c)" class="w-0 min-w-full truncate text-gray-500" :title="lineworksMatch(c)!.title" data-testid="phone-history-lineworks">{{ lineworksMatch(c)!.text }}</p>
                    <p v-if="linkable(c)" class="w-fit"><button type="button" class="text-blue-700 hover:underline" data-testid="phone-history-link" @click="linking = c">社員と結び付ける</button></p>
                    <p class="whitespace-pre" aria-hidden="true">{{ blankLines(c) }}</p>
                  </div>
                </td>
                <td class="py-2 px-1.5 whitespace-normal">
                  <PhoneCallTenkoKinds ref="kindButtons" :call="c" @saved="load" />
                </td>
                <td class="py-2 px-1.5" :class="resultText(c) === '不在' ? 'text-red-600 font-medium' : 'text-gray-700'">
                  {{ resultText(c) }}
                  <span v-if="c.source === 'manual'" class="block w-fit text-xs rounded bg-gray-100 px-1.5 text-gray-500">手入力</span>
                  <span v-if="c.dev" class="block w-fit text-xs rounded bg-amber-100 px-1.5 text-amber-700">開発用</span>
                </td>
                <td class="py-2 px-1.5 text-xs">
                  <button v-if="c.phone_mac" class="w-max max-w-24 whitespace-normal break-words text-left rounded px-1.5 py-0.5 font-medium hover:underline" :class="phoneColor(c.phone_mac)" title="押すと携帯の名前を変えられます" data-testid="phone-history-phone" @click="openNaming(c.phone_mac)">{{ phoneName(c.phone_mac) }}</button>
                </td>
                <td class="py-2 px-1.5 text-right text-xs">
                  <button v-if="isUnregistered(c)" class="mb-1 ml-auto block px-2 py-1 rounded border hover:bg-gray-50" data-testid="phone-history-book-add" @click="book = { initial: { number: c.caller_number, name: c.caller_name || c.phone_contact_name || '' } }">電話帳に登録</button>
                  <button class="px-2 py-1 rounded border hover:bg-gray-50" data-testid="phone-history-edit" @click="openForm(c)">編集</button>
                  <button class="ml-1 px-2 py-1 rounded border hover:bg-gray-50" :title="isExcluded(c) ? '除外をやめて、普通の着信に戻します' : '点呼と関係の無い着信にします。消さずに取り消し線で残り、「未登録」に数えません'" data-testid="phone-history-exclude" @click="toggleExcluded(c)">{{ isExcluded(c) ? '戻す' : '除外' }}</button>
                </td>
              </template>
            </tr>
          </tbody>
        </table>
      </div>

    </template>
    <PhoneCallPositions v-if="positionsOf" :call="positionsOf" @close="closePositions" />
    <PhoneBookModal v-if="book" :initial="book.initial" @changed="load" @close="book = null" />
    <PhoneCallLinkModal v-if="linking" :call="linking" @linked="onLinked" @close="linking = null" />
    <OfficeShortNames v-if="officesOpen" @changed="load(); measures.loadPeople()" @close="officesOpen = false" />
  </div>
</template>
