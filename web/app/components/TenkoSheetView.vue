<script setup lang="ts">
/**
 * 点呼記録簿の Excel の行の順に、電話と検知器の測定の始業・中間・終業を並べる (運行管理者の画面の「点呼簿 (Excel)」)。
 *
 * - Excel のファイル・フォルダを複数登録する (この PC のブラウザが覚える)。元の Excel には書かず、どこへも送らない
 * - 「照合」は登録の全部を読み直して表を出す。「照合してダウンロード」は、さらに時刻を入れた写しをファイルごとに出す
 * - 登録ごとの「照合」は、全部を読んで照らすのは同じで、表と動態をその登録の分だけにする (`only`。当たらなかった物の一覧を正しく保つため)。
 *   表の上のタブで、読み直さずに出す登録を切り替える (まだ読んでいない車の動態だけを読む)。「グラフを消す」は帯グラフを全部の行から消し、この PC が覚える
 * - 登録の行の「<M/D> を取り込む」は、その Excel のその日のシートから車番の並び (同じ車番の行は 1 つに) と Excel の中身を覚える (この PC のブラウザ)。
 *   覚えた登録は「照合」でも Excel を読まずにその並びで表を出し、「照合してダウンロード」は覚えた中身から写しを作る。覚えていない登録は Excel を読む。
 *   覚えた分は許可が要らないので、画面を開いたときと取り込んだ直後は、押さなくても出す。登録を外すと、覚えた物も消す
 * - 行と電話・測定は車両の番号で結び付ける (社員の名前は参考)。当たらなかった物は下の一覧に残す (`~/utils/tenko-sheet`)
 * - 測定 (`useMeasureRows`) は照合してから読む。旧検知機の PC は、照合を押すたびに読むだけで、待たない。つながらなくても、印の付いた測定は
 *   サーバーから分かるので Excel に入る。アルコールの値は画面に出すだけで、Excel には入れない
 * - 登録ごとに点呼の営業所を選ぶ (この PC に覚える)。点呼者の勤務割と、実行の記録に使う
 * - 「点呼者を入れる」にチェックがあると、点呼者の欄に、その登録の営業所の勤務割 (「勤務割」の窓 `ManagerRoster`。サーバーに置き全部の PC で共通) から、
 *   点呼の時刻に当たるシフトの運行管理者の略称 (無ければ苗字) を入れる (`managerOnDuty`)。「入れる」もこの PC に覚える。
 *   勤務割は照合した電話・測定の日付の前の日から最後の日までを読む。読めなければ点呼者は空で Excel を出す
 * - 場所の欄には電話を受けた所の市区町村を入れる (検知器の測定は Excel にだけ「S」)。県名で書く市区町村は、この PC のブラウザに登録する。
 *   表の電話の場所を押すと、電話の前後の位置の地図 (`PhoneCallPositions`。電話に一番近い記録が目立つ) を開く
 * - 始業・中間・終業の欄の電話・測定にも印の切り替えを出し、照合した後に外せる (印を消すと「印なし」へ移る)。
 *   印の無い物は、その車番の行の全部の「印なし」に出す (同じ車番の行が 2 つ以上あっても、どの行の運行に付けるか行を見て選べるように)
 * - 印の付いた電話・測定は「前の日へ」「次の日へ」で載せる点呼簿の日付を移せる (サーバーに残る。「戻す」で着信・測定の日へ)。
 *   移した物も拾うため、電話と測定は前後 1 日を足して読み、載せる日付 (`sheetDateOf`) で絞る
 * - 電話と測定は 60 秒ごとに読み直す。日付を変えたときは、読んである Excel からその日のシートを出す
 * - 行は、まずデジタコの運行のデータ (乗務員と出発〜帰着。`listOperations`) の車両で決め、無ければ電話の前後のデジタコの位置で決める (`matchCalls`)。
 *   運行は照合したときと日付を変えたときに、読取日で点呼簿の日付の前の日〜14 日後 (今日まで) を読む (60 秒ごとには読まない)。
 *   表の行の車番の下に、その日に重なる、その車両の運行 (乗務員と出発〜帰着) を出す。
 *   終業＋次の始業の 1 件は、その乗務員の次の運行が別の車両なら、次の始業をその車両の行に出す (ボタンには元の 1 件を渡す)
 * - 「<M/D> に読んだ運行を取り込む」は、その読取日 (JST) にカードを読んだ運行を今すぐ取り込ませ、終わったら運行だけ読み直す
 *   (Excel は読み直さない)。運行は毎日 1:00 に前の日の分しか入らないため (Refs #1214)
 * - 1 台の運行 (`splitOperations`) が行より多ければ、Excel の写しと同じ分け方 (`rowOperations`) で、その車番の最後の行の下に Excel で挿入する行を出す
 *   (1 つの行に、始業が終業より遅い組み合わせを並べない)
 * - 車番の下 (運行の下) に、その日の動態 (位置のログ。約 10 分ごとに入る) を出す: 動態で取れている範囲と、休息 (目立たせる)・休憩の区間。
 *   運行は帰着してカードを読むまで無いが、動態はその日のうちに在るため。照合したときと日付を変えたときに読む。
 *   前に読んだ分はブラウザから先に出し、足された分だけを読んで継ぎ足す (`~/utils/vehicle-log-cache`)。
 *   車の CD はその日の運行の CD、無ければ全車の現在地で車番が 1 台だけ一致した車。読めなかった車は出さない。挿入する行には出さない (Refs #1214)
 *   横の「その日の動態を見る」で、読んだ動態をそのまま地図と表の窓 (`VehicleDayTrack`) に出す
 * - 車ごとに、その日の電話・測定の時刻と動態・日報を 0〜24 時の帯グラフ (`TenkoDayTimeline`) で行の下に出す。
 *   「前の日のグラフ」「次の日のグラフ」を押した行だけ、その行の乗務員の前後の日の帯 (`TenkoNeighborDay`) を上下に足す
 * - 「自動で振り分ける」が入っていると、人が印を付けていない電話・旧検知機の測定に、前後の日も含めた動態から始業・中間・終業を付け (`~/utils/tenko-auto-kinds`)、
 *   自動の印 (`tenko_auto`) としてサーバーに残す。人が付けた印とは見た目を分け、押すと人の印になる。今日の動態は 5 分ごとに読み足して付け直す。
 *   決められなかった電話・旧検知機の測定は振り分けず、「印なし」で目立たせる
 * - 今日の点呼簿を出すと、過去 3 日 (その端が土日祝なら、休みの前の平日まで。5 日まで) の、印の無い電話・旧検知機の測定の件数を日ごとに出す (残りの無い日も「残りなし」と出す)。
 *   過去の日の印は、件数を押してその日を開くまで付けない
 * - 振り分けるたびに、出している表の営業所ごとに、その日の実行の時刻と件数をサーバーに残す (`saveTenkoSheetRun`)。その日が終わった後に実行していない過去の日は「未実行」と出す。
 *   13 時の LINE WORKS の知らせ (alc-tenko-worker の `sheet_runs`) も、この記録を見る
 * - 車両の分からない人 (2 マンの 2 人目など) は、その人の日報が出てから、その車の行に入る。
 *   同じ日に 2 台以上に乗った人の物は、「3882 へ」で手で別の車の行へ移せる (サーバーに残る。`TenkoSheetVehicleMove`)。
 *   他営業所 (車が Excel に無い) の電話・測定も同じように振り分け、表のタブの「他」を選んだときだけ出す。日ごとの件数には数えない
 * - 着信履歴と同じく、電話・測定を押して選び、↑↓ で前後へ、S・D・F で印を付けて次へ、A で位置の地図を開ける。
 *   何も選んでいないときの ↓ は画面のスクロールで、電話・測定が画面に入ったら、そこから選び始める。一番上で ↑ を押すとスクロールに戻る
 */
import type { DtakoOperation, DtakoVehicleLog, ManagerRoster, ManagerRosterOffice, PhoneCall, PhoneCallTenkoKind, TenkoSheetRun } from '~/types'
import { getManagerRoster, listCurrentVehicles, listManagerShifts, listOperations, listPhoneCalls, listTenkoSheetRuns, savePhoneCall, saveTenkoSheetRun } from '~/utils/api'
import { managerOnDuty, mergeRosters, rosterChunks } from '~/utils/manager-roster'
import { alcoholText, isMeasure, type MeasureRow } from '~/utils/measure-rows'
import { callName } from '~/utils/phone-call-nth'
import { canPickConfigDir } from '~/utils/it-server-config'
import { jstDateStartIso, jstMonthDay, jstTodayDate, shiftJstDate } from '~/utils/jst'
import { isJpDayOff } from '~/utils/jp-holiday'
import { importErrorMessage, importOperations } from '~/utils/operations-import'
import { backfillErrorMessage, backfillNote, backfillVehicleLog } from '~/utils/vehicle-log-backfill'
import { loadVehicleDay } from '~/utils/vehicle-log-cache'
import { saveBytes } from '~/utils/tenko-forms'
import { autoTenkoKinds } from '~/utils/tenko-auto-kinds'
import { carsOfDay, isOtherOffice, ownDepartments } from '~/utils/tenko-crew'
import { neighborStrips } from '~/utils/tenko-timeline'
import { KIND_KEYS, MOVE_KEYS, scrollToRow } from '~/utils/tenko-mark-keys'
import {
  addPrefecturePlace, addSources, loadManagerSetting, saveManagerSetting, type ManagerSetting, callTime, callsOfKind, entryDate, rowOperations, entryPlace, fillTenkoBook, sheetDateOf, filledBookName, loadPrefecturePlaces, loadSources, matchCalls, operationsOfDay, dtakoWallClockMs, vehicleCdOf, vehicleKeyOf, vehicleDrivers, mapLimit, vehicleStateLines, type VehicleStateLine, type VehicleStateLineKind,
  loadVehicleMemory, rememberVehicles, forgetVehicles, loadRememberedBooks, sheetsOfMemory, vehicleSheetsOf, type VehicleMemory,
  pickSheetDir, pickSheetFiles, readSources, readTenkoSheets, savePrefecturePlaces, saveSources, type TenkoBook, type TenkoSheet, type TenkoSource,
} from '~/utils/tenko-sheet'

/** 1 日分が欠けないよう、サーバーの上限まで引く */
const LIMIT = 1000
const RELOAD_MS = 60_000
const LOGS_RELOAD_MS = 5 * 60_000
/** デジタコの位置 (= 車両) が電話に付くのは、この日数まで */
const POSITION_DAYS = 7
/** 車の分からない自動の印を外す日数 (`POSITION_DAYS` より短く) */
const CLEAR_DAYS = 5
/** 運行は読取日 (帰着の日) で引くので、点呼簿の日付からこの日数後まで読む */
const OPERATION_DAYS = 14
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
  if (only.value && !next.includes(only.value)) showOnly(null)
}
const add = (pick: () => Promise<TenkoSource[]>) => run('登録しています…', async () => setSources(await addSources(sources.value, await pick())))
const remove = (i: number) => run('外しています…', async () => {
  if (memoryOf(sources.value[i]!)) await forget(sources.value[i]!)
  await setSources(sources.value.filter((_, n) => n !== i))
  sourceErrors.value = sourceErrors.value.filter((_, n) => n !== i)
})

// --- 車番の並びを覚える ---

/** 登録ごとの、覚えた車番の並び */
const memories = shallowRef<VehicleMemory[]>([])
const memoryOf = (s: TenkoSource) => memories.value.find(m => m.source === s.name)
const vehicleCount = (m: VehicleMemory) => new Set(m.sheets.flatMap(s => s.keys)).size
/** 登録 1 つの Excel の、点呼簿の日付のシートから覚え、覚えた並びで表を出す。読めなければ、前に覚えた物を残す */
const importVehicles = async (source: TenkoSource) => {
  await run('取り込んでいます…', async () => {
    const day = date.value
    // 覚えた物は登録の名前で結び付ける
    if (sources.value.filter(s => s.name === source.name).length > 1) throw new Error(`「${source.name}」という名前の登録が 2 つあるので、取り込めません。片方を外してください`)
    const read = await readSources([source])
    sourceErrors.value = sources.value.map((s, i) => s === source ? read.errors[0]! : sourceErrors.value[i] ?? [])
    if (read.errors[0]!.length) throw new Error(`「${source.name}」を読めないので、取り込んでいません`)
    const sheets = vehicleSheetsOf(read.books.flatMap(b => readTenkoSheets(b, day)))
    if (!sheets.length) throw new Error(`「${source.name}」に ${jstMonthDay(day)} の車番が無いので、取り込んでいません`)
    memories.value = await rememberVehicles(memories.value, { source: source.name, date: day, sheets }, read.books)
  })
  if (!error.value) await check({ memoryOnly: true })
}
/** 忘れる。その並びで出している表も消す */
async function forget(source: TenkoSource) {
  memories.value = await forgetVehicles(memories.value, source.name)
  if (!shownMemories.value.some(m => m.source === source.name)) return
  shownMemories.value = shownMemories.value.filter(m => m.source !== source.name)
  if (only.value === source) only.value = null
  if (!shownMemories.value.length && !books.value!.length) books.value = null
}

// --- 県名で書く市区町村 ---

const prefecturePlaces = ref<string[]>([])
const newPlace = ref('')
async function setPrefecturePlaces(next: string[]) {
  await savePrefecturePlaces(next)
  prefecturePlaces.value = next
}
const addPlace = () => run('登録しています…', async () => {
  await setPrefecturePlaces(addPrefecturePlace(prefecturePlaces.value, newPlace.value))
  newPlace.value = ''
})
const removePlace = (name: string) => run('外しています…', () => setPrefecturePlaces(prefecturePlaces.value.filter(n => n !== name)))

// --- 点呼者の自動入力 ---

const managerSetting = ref<ManagerSetting>({ on: false, office_id: '', offices: {} })
/** 選べる点呼の営業所 */
const offices = ref<ManagerRosterOffice[]>([])
const officesError = ref(false)
const showShortNames = ref(false)
const showRoster = ref(false)
const officeLabel = (o: ManagerRosterOffice) => o.company_name ? `${o.name} (${o.company_name})` : o.name
const saveSetting = (change: Partial<ManagerSetting>) => run('保存しています…', async () => {
  const next = { ...managerSetting.value, ...change }
  await saveManagerSetting(next)
  managerSetting.value = next
})
/** 登録に選んだ営業所 (選んでいなければ空) */
const officeOf = (s: TenkoSource | undefined) => managerSetting.value.offices[s?.name ?? ''] ?? ''
/** 点呼者を引く営業所。まだ選んでいない登録では、前に選んだ「この PC の営業所」 */
const managerOfficeOf = (s: TenkoSource | undefined) => managerSetting.value.offices[s?.name ?? ''] ?? managerSetting.value.office_id
const setOffice = (s: TenkoSource, id: string) => saveSetting({ offices: { ...managerSetting.value.offices, [s.name]: id } })
async function loadOffices() {
  try {
    offices.value = (await listManagerShifts()).offices
    officesError.value = false
  }
  catch {
    offices.value = []
    officesError.value = true
  }
}
/** 勤務割を読めなかった (最後に出したとき) */
const rosterError = ref(false)
/** 電話・測定の日付の前の日から最後の日までの勤務割 (62 日ずつ分けて読む) */
async function loadRoster(officeId: string, dates: readonly string[]): Promise<ManagerRoster> {
  const sorted = [...dates].sort()
  const parts = await Promise.all(rosterChunks(shiftJstDate(sorted[0]!, -1), sorted.at(-1)!).map(([from, to]) => getManagerRoster(officeId, from, to)))
  return mergeRosters(parts)
}
/** 営業所ごとの、点呼者を返す関数 (`officeIds` の分)。入れないとき・勤務割を読めなかった営業所は入らない (点呼者は空) */
async function managersOf(officeIds: readonly string[]): Promise<Map<string, (startedAt: string) => string>> {
  rosterError.value = false
  const dates = [...matched.value.byKey.values()].flat().map(entryDate)
  const managers = new Map<string, (startedAt: string) => string>()
  if (!managerSetting.value.on || !dates.length) return managers
  await Promise.all([...new Set(officeIds)].filter(Boolean).map(async (id) => {
    try {
      const roster = await loadRoster(id, dates)
      managers.set(id, startedAt => managerOnDuty(roster, startedAt))
    }
    catch {
      rosterError.value = true
    }
  }))
  return managers
}

// --- 電話 ---

const date = ref(jstTodayDate())
const BACKLOG_DAYS = 3
/** 測定の印を一度に読めるのは 8 日 (前の 1 日と次の日を足す) なので、これより前へは伸ばさない */
const MAX_BACKLOG_DAYS = 5
/** 振り残しを数える一番古い日: 3 日前。土日祝なら、休みの前の平日まで伸ばす */
function backlogStart(today: string) {
  let n = BACKLOG_DAYS
  while (n < MAX_BACKLOG_DAYS && isJpDayOff(shiftJstDate(today, -n))) n++
  return shiftJstDate(today, -n)
}
/** 読む範囲。前の日・次の日へ移した電話・測定も拾うため、前後 1 日を足す。今日なら、振り残しを数える日も読む */
const readRange = (day: string) => ({ from: jstDateStartIso(shiftJstDate(day === jstTodayDate() ? backlogStart(day) : day, -1)), to: jstDateStartIso(shiftJstDate(day, 2)) })
const calls = ref<PhoneCall[]>([])
const callsError = ref('')
/** `calls` がどの日の点呼簿のために読んだ物か */
const callsDate = ref('')
let seq = 0
let latest: Promise<boolean>
/** その日の電話を読む。読めたか。途中で新しく読み始めたら、そちらの結果を待つ */
function loadCalls(): Promise<boolean> {
  return latest = (async () => {
    const mine = ++seq
    const day = date.value
    try {
      const res = await listPhoneCalls(LIMIT, readRange(day))
      if (mine !== seq) return latest
      calls.value = res.calls
      callsDate.value = day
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

// --- デジタコの運行 ---

const operations = ref<DtakoOperation[]>([])
/** 運行を読めなかった (最後に読んだとき) */
const operationsError = ref(false)
let operationSeq = 0
/** その日の点呼簿に掛かる運行を読む (読取日で前の日〜14 日後。今日より先は読まない)。読めなければ空のまま */
async function loadOperations() {
  const mine = ++operationSeq
  const day = date.value
  const today = jstTodayDate()
  const to = shiftJstDate(day, OPERATION_DAYS)
  try {
    const list = await listOperations(shiftJstDate(day, -1), to < today ? to : today)
    if (mine !== operationSeq) return
    operations.value = list
    operationsError.value = false
  }
  catch {
    if (mine !== operationSeq) return
    operations.value = []
    operationsError.value = true
  }
}

// --- デジタコの動態 ---

/** 車番ごとの、読んだ動態と車番の下に出す行 (読めなかった車・CD が決まらない車・出す行が無い車は無い) */
/** 車番の下の動態の行の色: 運行開始・運行終了は青、休息は紫の太字 */
const STATE_LINE_CLASS: Readonly<Record<VehicleStateLineKind, string>> = {
  span: 'text-gray-500', break: 'text-gray-500', start: 'text-blue-700 font-medium', end: 'text-blue-700 font-medium', rest: 'text-purple-700 font-medium',
}
const vehicleStates = shallowRef(new Map<string, { logs: DtakoVehicleLog[], lines: VehicleStateLine[] }>())
/** 車番ごとの、動態を読む車の CD (決まった車だけ)。「動態を取り直す」で送る */
const vehicleCds = shallowRef(new Map<string, string>())
/** 動態の窓を開いている車の動態 */
const dayTrack = shallowRef<DtakoVehicleLog[] | null>(null)
let vehicleStateSeq = 0
/** 動態を読み終えた車番 */
let vehicleLoaded = new Set<string>()
/** 出している点呼簿の行の車ごとに、その日の動態を読む。運行 (`loadOperations`) を読んだ後に呼ぶ。`more` なら、読み終えた車はそのままにして残りだけ。`force` なら、ブラウザに置いた分を使わずに全部読み直す */
function loadVehicleStates(options: { more?: boolean, force?: boolean } = {}): Promise<void> {
  return latestStates = readVehicleStates(options)
}
let latestStates: Promise<void>
/** 途中で新しく読み始めたら、そちらを待つ */
async function readVehicleStates({ more = false, force = false }: { more?: boolean, force?: boolean }) {
  const mine = ++vehicleStateSeq
  const day = date.value
  if (!more) {
    vehicleStates.value = new Map()
    vehicleCds.value = new Map()
    vehicleLoaded = new Set()
    sideSeq++
    sideLogs.value = null
  }
  const keys = [...new Set([...shownDays.value.flatMap(d => d.sheets).flatMap(s => s.rows.map(r => r.key)), ...otherKeys.value])].filter(key => !vehicleLoaded.has(key))
  const ops = dayOperations.value
  const current = keys.some(k => !vehicleCdOf(ops.get(k), k, [])) ? await listCurrentVehicles().catch(() => []) : []
  const cds = new Map(keys.flatMap((key) => {
    const cd = vehicleCdOf(ops.get(key), key, current)
    return cd ? [[key, cd] as const] : []
  }))
  const show = (logsByCd: ReadonlyMap<string, DtakoVehicleLog[]>) => {
    if (mine !== vehicleStateSeq) return
    vehicleCds.value = new Map([...vehicleCds.value, ...cds])
    vehicleStates.value = new Map([...vehicleStates.value, ...[...cds].flatMap(([key, cd]) => {
      const logs = logsByCd.get(cd) ?? []
      const lines = vehicleStateLines(logs)
      return lines.length ? [[key, { logs, lines }] as const] : []
    })])
  }
  show(await loadVehicleDay(day, [...new Set(cds.values())], show, force))
  if (mine !== vehicleStateSeq) return latestStates
  for (const key of keys) vehicleLoaded.add(key)
  if (autoOn.value) await loadSideLogs()
}

// --- 自動の振り分け ---

/** 自動で振り分けるか (この PC のブラウザが覚える。初めは入り) */
const AUTO_KEY = 'tenko-sheet-auto-kinds'
const autoOn = ref(true)
/** 車番ごとの、点呼簿の日付の前の日と次の日の動態 (日をまたぐ運行・休息を見るため)。読み終えるまで null (振り分けない) */
const sideLogs = shallowRef<Map<string, DtakoVehicleLog[]> | null>(null)
let sideSeq = 0
async function loadSideLogs() {
  const mine = ++sideSeq
  const cds = vehicleCds.value
  const days = [-1, 1].map(step => shiftJstDate(date.value, step)).filter(day => day <= jstTodayDate())
  const read = await Promise.all(days.map(day => loadVehicleDay(day, [...new Set(cds.values())])))
  if (mine === sideSeq) sideLogs.value = new Map([...cds].map(([key, cd]) => [key, read.flatMap(logs => logs.get(cd) ?? [])]))
}
function setAuto(on: boolean) {
  autoOn.value = on
  localStorage.setItem(AUTO_KEY, on ? '1' : '0')
  if (on && books.value) void loadVehicleStates({ more: true })
}
/** 今日の動態の、足された分を読む (出している車だけ) */
async function refreshLogs() {
  const day = date.value
  if (!autoOn.value || !sideLogs.value || day !== jstTodayDate()) return
  const cds = vehicleCds.value
  const read = await loadVehicleDay(day, [...new Set(cds.values())])
  if (day !== date.value) return
  vehicleStates.value = new Map([...vehicleStates.value, ...[...cds].flatMap(([key, cd]) => {
    const logs = read.get(cd) ?? []
    const lines = vehicleStateLines(logs)
    return lines.length ? [[key, { logs, lines }] as const] : []
  })])
}

/** 動態を全部読み直している */
const reloadingLogs = ref(false)
async function reloadAllLogs() {
  reloadingLogs.value = true
  await loadVehicleStates({ force: true })
  reloadingLogs.value = false
}

// --- 動態を取り直す ---

/** 取り直している `<日付> <車番>` */
const backfilling = shallowRef(new Set<string>())
/** 車番ごとの、取り直しの結果・失敗の 1 行と色 (今の日付の分だけ) */
const backfillNotes = shallowRef(new Map<string, { text: string, tone: 'ok' | 'warn' | 'error' }>())
const backfillingOf = (key: string) => backfilling.value.has(`${date.value} ${key}`)
function setBackfillNote(key: string, note: { text: string, tone: 'ok' | 'warn' | 'error' } | null) {
  const next = new Map(backfillNotes.value)
  if (note) next.set(key, note)
  else next.delete(key)
  backfillNotes.value = next
}
/** 車番 `key` の 1 台だけ、動態を読み直す (読めなければ前のまま) */
async function reloadVehicleState(key: string, cd: string, day: string) {
  const logs = (await loadVehicleDay(day, [cd])).get(cd)
  if (!logs || day !== date.value) return
  const lines = vehicleStateLines(logs)
  const next = new Map(vehicleStates.value)
  if (lines.length) next.set(key, { logs, lines })
  else next.delete(key)
  vehicleStates.value = next
  vehicleCds.value = new Map(vehicleCds.value).set(key, cd)
}
/**
 * 車番 `key` の車の、点呼簿の日のデジタコの動態を取り直させる (10 分おきの間に抜けた始業・終業の点を足す)。
 * 送る車番は動態を読んだ車の CD、決まっていなければ Excel の車番。終わったら、その車の動態と電話を読み直す
 * (電話の位置は動態から引くので、足した点で振り分けが変わる)
 */
async function backfillVehicle(key: string) {
  const day = date.value
  const id = `${day} ${key}`
  const vehicleNo = vehicleCds.value.get(key) ?? key
  backfilling.value = new Set(backfilling.value).add(id)
  setBackfillNote(key, null)
  try {
    const list = await backfillVehicleLog(day, vehicleNo, () => leftView)
    if (!list || day !== date.value) return
    const note = backfillNote(list, vehicleNo)
    await Promise.all([note.vehicleCd && reloadVehicleState(key, note.vehicleCd, day), loadCalls()])
    if (day === date.value) setBackfillNote(key, note)
  }
  catch (e) {
    if (day === date.value) setBackfillNote(key, { text: backfillErrorMessage(e), tone: 'error' })
  }
  finally {
    const next = new Set(backfilling.value)
    next.delete(id)
    backfilling.value = next
  }
}

// --- 運行を取り込む ---

/** 取り込む読取日。点呼簿の日付に付いて動く (今日より先なら今日) */
const clampToday = (day: string) => {
  const today = jstTodayDate()
  return day > today ? today : day
}
const importDate = ref(clampToday(date.value))
/** 欄を消したときは今の日付のまま、先の日は今日にする (値が変わらないと欄が描き直されないので、欄にも書き戻す) */
function setImportDate(input: HTMLInputElement) {
  importDate.value = clampToday(input.value || importDate.value)
  input.value = importDate.value
}
/** 取り込みの最中 */
const importing = ref(false)
/** 取り込みの結果・失敗の 1 行と色 */
const importNote = ref<{ text: string, tone: 'ok' | 'warn' | 'error' } | null>(null)
let leftView = false
async function importOperationsOfDay() {
  const readDate = importDate.value
  importing.value = true
  importNote.value = null
  try {
    const summary = await importOperations(readDate, () => leftView)
    if (!summary) return
    await loadOperations()
    const failed = summary.failed + summary.failedComps
    importNote.value = {
      text: `${callTime({ started_at: summary.finishedAt })} に ${summary.uploaded} 件取り込みました (失敗 ${summary.failed} 件)${summary.failedComps ? '。取り込めなかった会社があります' : ''}`,
      tone: failed ? 'warn' : 'ok',
    }
  }
  catch (e) {
    importNote.value = { text: importErrorMessage(e), tone: 'error' }
  }
  finally {
    importing.value = false
  }
}

// --- 検知器の測定 ---

const measuresOn = ref(false)
const measures = useMeasureRows(measuresOn, () => readRange(date.value))
const { rows: measureRows, error: measureError, legacyError, legacyLoading, legacyPartial } = measures
/** 測定を読む。印を読めたか。初めの 1 回は、出したことで旧検知機も読まれる */
function readMeasures(): Promise<boolean> {
  const first = !measuresOn.value
  measuresOn.value = true
  return first ? measures.refresh() : measures.update()
}

// --- 照合 ---

/** 読んである Excel。まだ照合していなければ null */
const books = shallowRef<TenkoBook[] | null>(null)
/** `books` の順の、その本が入っている登録 */
const bookOwners = shallowRef<TenkoSource[][]>([])
/** この登録の表だけを出す。null なら全部 */
const only = shallowRef<TenkoSource | null>(null)
/** 今の表のうち、覚えた並びで出している登録の分 (`books` には入らない) */
const shownMemories = shallowRef<VehicleMemory[]>([])
interface Day { book: TenkoBook, sheets: TenkoSheet[], owners: TenkoSource[], remembered: boolean, error: string }
/** 登録の順 */
const days = computed(() => {
  const list: Day[] = [
    ...shownMemories.value.flatMap(m => sheetsOfMemory(m).map(d => ({ ...d, owners: sources.value.filter(s => s.name === m.source), remembered: true, error: '' }))),
    ...(books.value ?? []).map((book, n): Day => {
      const day = { book, owners: bookOwners.value[n]!, remembered: false }
      try {
        return { ...day, sheets: readTenkoSheets(book, date.value), error: '' }
      }
      catch (e) {
        return { ...day, sheets: [], error: `シートを開けませんでした (${(e as Error).message})` }
      }
    }),
  ]
  const at = (d: Day) => sources.value.findIndex(s => d.owners.includes(s))
  return list.sort((a, b) => at(a) - at(b))
})
const shownDays = computed(() => days.value.filter(d => !only.value || d.owners.includes(only.value)))
/** タブに出す登録 (表のある物) */
const tabs = computed(() => sources.value.filter(s => days.value.some(d => d.owners.includes(s))))
/** 表の代わりに、他営業所の電話・測定を出しているか */
const showOthers = ref(false)
/** 読み直さずに、出す登録を切り替える (null なら全部) */
function showOnly(source: TenkoSource | null) {
  showOthers.value = false
  only.value = source
  void loadVehicleStates({ more: true })
}
/** その日の点呼簿に載せる電話・測定 (サーバーに在る印のまま) */
const saved = computed(() => [...calls.value, ...measureRows.value].filter(c => sheetDateOf(c) === date.value))
const matchEntries = <T extends PhoneCall | MeasureRow>(list: T[]) => matchCalls(days.value.flatMap(d => d.sheets), list, operations.value)
/** 表に行が 1 つでもあるか */
const shownRows = computed(() => days.value.some(d => d.sheets.length))
/** 表に無い車の番号 (他営業所など)。自動で振り分けるときだけ、その車の動態も読む */
const otherKeys = computed(() => autoOn.value && shownRows.value ? new Set(matchEntries(saved.value).rest.map(c => vehicleKeyOf(c, operations.value)).filter(Boolean)) : new Set<string>())
// 電話・測定が後から届いたとき。最初の読み込み (`sideLogs` が null の間) は、そちらに任せる
watch(() => [...otherKeys.value].sort().join(), () => {
  if (sideLogs.value && [...otherKeys.value].some(key => !vehicleLoaded.has(key))) void loadVehicleStates({ more: true })
})
/** 自動で付ける印と、付けなかった理由。動態を読み終えるまでは空 */
const autoResults = computed(() => {
  const side = autoOn.value ? sideLogs.value : null
  if (!side) return []
  const { byKey, rest } = matchEntries(saved.value)
  const groups = new Map(byKey)
  // 表に無い車の物も、車ごとに同じように振り分ける
  for (const c of rest) {
    const key = vehicleKeyOf(c, operations.value)
    if (key) groups.set(key, [...groups.get(key) ?? [], c])
  }
  // 車が分からないのに付いている自動の印は外す。位置は 7 日で引けなくなるので、新しい物だけ
  const recent = Date.now() - CLEAR_DAYS * 24 * 60 * 60_000
  const lost = operationsError.value ? [] : rest.filter(c => c.tenko_auto && !vehicleKeyOf(c, operations.value) && Date.parse(c.started_at) > recent)
  const cleared = { kinds: new Map(lost.map(c => [c.id, null])), reasons: new Map<string, string>() }
  return [cleared, ...[...groups].flatMap(([key, list]) => {
    // どちらかしか読めていない車は、間違えて決めないよう振り分けない
    const [around, day] = [side.get(key), vehicleStates.value.get(key)]
    return around && day ? [autoTenkoKinds(list, [...around, ...day.logs])] : []
  })]
})
/** 自動で付ける印 (id → 印。null は付けない) */
const autoKinds = computed(() => new Map(autoResults.value.flatMap(r => [...r.kinds])))
const autoReasons = computed(() => new Map(autoResults.value.flatMap(r => [...r.reasons])))
const reasonOf = (c: PhoneCall | MeasureRow) => autoReasons.value.get(c.id) ?? '車の動きを読めていません'
/** `saved` に自動の印を付けた物 (サーバーに残るのを待たずに出す) */
const entries = computed(() => saved.value.map((c) => {
  const kind = autoKinds.value.get(c.id)
  return kind === undefined ? c : { ...c, tenko_kinds: kind ? [kind] : [], tenko_auto: !!kind }
}))
const matched = computed(() => matchEntries(entries.value))
/** この点呼簿の営業所。読んである日を全部使って決める */
const own = computed(() => ownDepartments(matchEntries([...calls.value, ...measureRows.value]), operations.value))
/** 表の車両に当たらなかった物を、他営業所の物と、ほかに分ける (表が 1 つも無ければ分けない) */
const others = computed(() => shownRows.value ? matched.value.rest.filter(c => isOtherOffice(c, own.value, operations.value)) : [])
const rest = computed(() => matched.value.rest.filter(c => !others.value.includes(c)))
/** 出している表の車番 */
const shownKeys = computed(() => new Set(shownDays.value.flatMap(d => d.sheets).flatMap(s => s.rows.map(r => r.key))))
/** 車番 `keys` の行に在る、`test` に当たる物の件数 */
const countIn = (keys: Iterable<string>, test: (c: PhoneCall | MeasureRow) => boolean) => [...keys].reduce((n, key) => n + matched.value.byKey.get(key)!.filter(test).length, 0)
const isAuto = (c: PhoneCall | MeasureRow) => !!c.tenko_auto
const autoCount = computed(() => countIn(shownKeys.value, isAuto))
/** 自動で決められなかった電話・旧検知機の測定。行の車両に当たらない測定は、事務員などの物なので数えない */
const isUndecided = (c: PhoneCall | MeasureRow) => autoOn.value && !!sideLogs.value && !c.tenko_kinds?.length && c.source !== 'session'
const isRestUndecided = (c: PhoneCall | MeasureRow) => isUndecided(c) && (!isMeasure(c) || !!c.position)
const othersCount = computed(() => others.value.filter(isRestUndecided).length)
/** 車両が分からず、一番下の一覧に出ている「要確認」の件数 */
const restCount = computed(() => rest.value.filter(isRestUndecided).length)
/** 「要確認」と付いた物の全部 (出している表と一番下の一覧。「他」は含めず、そのタブに出す) */
const undecidedCount = computed(() => countIn(shownKeys.value, isUndecided) + restCount.value)

/**
 * この PC が最後に送った自動の印 (id → 印)。同じ印は 1 回しか送らない: 動態の新しさが違う PC が 2 台で開いていても、互いに書き換え続けない
 */
const sentAuto = new Map<string, PhoneCallTenkoKind | null>()
const autoError = ref('')
/** サーバーの印と違う自動の印を残す */
watch(autoKinds, async (kinds) => {
  const changed = saved.value.flatMap((c) => {
    const kind = kinds.get(c.id)
    if (kind === undefined || kind === (c.tenko_kinds![0] ?? null) || sentAuto.get(c.id) === kind) return []
    sentAuto.set(c.id, kind)
    return [{ c, kind }]
  })
  if (!changed.length) return
  autoError.value = ''
  await mapLimit(changed, 4, async ({ c, kind }) => {
    const tenko_kinds = kind ? [kind] : []
    try {
      if (isMeasure(c)) await measures.saveKinds(c, tenko_kinds, { tenko_auto: true })
      else await savePhoneCall({ started_at: c.started_at, tenko_kinds, tenko_auto: true }, c.id)
    }
    catch (e) {
      // 次に電話・測定を読み直したときに、もう一度送る
      sentAuto.delete(c.id)
      autoError.value = `自動の印を保存できませんでした: ${(e as Error).message}`
    }
  })
})
/** 人が印を変えた後: 読み直す。外した物には、また自動の印が付く */
function onKindSaved(c: PhoneCall | MeasureRow) {
  sentAuto.delete(c.id)
  if (!isMeasure(c)) void loadCalls()
}

// --- 過去の日の振り残し ---

/** 印の無い電話・旧検知機の測定の件数 (「要確認」と同じ物): 車番ごとと、車両の分からない物 */
interface Backlog { byKey: Map<string, number>, rest: number }
/** 過去の日ごとの件数 (全部の表の分)。過去の日を出している間は、その日だけを数え直す */
const backlogs = shallowRef(new Map<string, Backlog>())
watch([calls, matched], () => {
  // 日付を変えて、電話をまだ読んでいない間は数えない
  if (callsDate.value !== date.value) return
  const today = jstTodayDate()
  const next = new Map(date.value === today ? [] : backlogs.value)
  const left = (list: readonly (PhoneCall | MeasureRow)[]) => list.filter(c => c.tenko_kinds?.length === 0 && c.source !== 'session').length
  const count = ({ byKey, rest }: ReturnType<typeof matchEntries>): Backlog => ({
    byKey: new Map([...byKey].map(([key, list]) => [key, left(list)])),
    rest: left(rest.filter(c => !isMeasure(c) && !isOtherOffice(c, own.value, operations.value))),
  })
  if (date.value === today) {
    const all = [...calls.value, ...measureRows.value]
    for (let day = backlogStart(today); day < today; day = shiftJstDate(day, 1)) next.set(day, count(matchEntries(all.filter(c => sheetDateOf(c) === day))))
  }
  // その日のシートが無ければ、車が 1 台も無いので数えられない
  else if (next.has(date.value) && days.value.some(d => d.sheets.length)) {
    next.set(date.value, count(matched.value))
  }
  backlogs.value = next
})
/** 過去の日ごとの、出している表の件数 (古い順)。出している日のシートが無くて車が分からなければ、全部の表の件数 */
const backlog = computed(() => new Map([...backlogs.value].map(([day, b]) => [day, [...shownKeys.value.size ? shownKeys.value : b.byKey.keys()].reduce((n, key) => n + (b.byKey.get(key) ?? 0), b.rest)])))
// --- 実行の記録 ---

/** `<営業所> <日>` ごとの最後の実行。読めていなければ null (「未実行」とは言わない) */
const runs = shallowRef<ReadonlyMap<string, TenkoSheetRun> | null>(null)
const runKey = (r: Pick<TenkoSheetRun, 'office_id' | 'sheet_date'>) => `${r.office_id} ${r.sheet_date}`
async function loadRuns() {
  const today = jstTodayDate()
  const list = await listTenkoSheetRuns(backlogStart(today), today).catch(() => null)
  if (list) runs.value = new Map(list.map(r => [runKey(r), r]))
}
/** 表があるのに営業所を選んでいない登録の名前。選ぶまで、振り分けても実行の記録が残らない */
const noOfficeNames = computed(() => tabs.value.filter(s => !officeOf(s)).map(s => s.name))
/** 出している表の営業所 → 車番。同じ営業所の別の登録を出していないときは、一部だけなので入れない */
const shownOffices = computed(() => {
  const map = new Map<string, Set<string>>()
  const officeOfDay = (d: Day) => d.owners.map(officeOf).find(Boolean) ?? ''
  const hidden = new Set(days.value.filter(d => d.sheets.length && !shownDays.value.includes(d)).map(officeOfDay))
  for (const d of shownDays.value) {
    const id = officeOfDay(d)
    if (!id || !d.sheets.length || hidden.has(id)) continue
    map.set(id, new Set([...map.get(id) ?? [], ...d.sheets.flatMap(s => s.rows.map(r => r.key))]))
  }
  return map
})
/** 過去の `day` を、その日が終わった後に振り分けていない営業所があるか (当日の実行だけでは、その後の電話が残る) */
function isNotRun(day: string) {
  const end = Date.parse(jstDateStartIso(shiftJstDate(day, 1)))
  return !!runs.value && [...shownOffices.value.keys()].some((office_id) => {
    const run = runs.value!.get(runKey({ office_id, sheet_date: day }))
    return !run || Date.parse(run.ran_at) < end
  })
}
/** 実行の時刻 `12/22 08:40` (営業所が 2 つ以上なら古い方)。実行していない営業所があれば空 */
function ranAt(day: string) {
  const list = [...shownOffices.value.keys()].map(office_id => runs.value?.get(runKey({ office_id, sheet_date: day }))?.ran_at ?? '').sort()
  return list[0] ? `${jstMonthDay(jstTodayDate(new Date(list[0])))} ${callTime({ started_at: list[0] })}` : ''
}
/** 営業所ごとの、最後に残した実行 (同じ中身は残し直さない) */
const recorded = new Map<string, string>()
/** 振り分け終えたら、出している表の営業所ごとに残す。件数が変わったときと、日が変わったときも残す。`again` なら同じ中身でも残す */
async function recordRuns(again = false) {
  const today = jstTodayDate()
  const sheet_date = date.value
  // 全部を読み終えるまで・読めなかったときは、実行したことにしない (旧検知機は、つながらない PC でも残せるよう、読めなくてもよい)
  if (!autoOn.value || !sideLogs.value || callsDate.value !== sheet_date || sheet_date > today || callsError.value || measureError.value || legacyLoading.value) return
  const list = [...shownOffices.value].filter(([, keys]) => [...keys].every(key => vehicleLoaded.has(key)))
    .map(([office_id, keys]) => ({ office_id, sheet_date, auto_count: countIn(keys, isAuto), undecided_count: countIn(keys, isUndecided), unknown_count: restCount.value }))
  await Promise.all(list.map(async (run) => {
    const key = JSON.stringify([today, run])
    if (key === recorded.get(run.office_id) && !again) return
    recorded.set(run.office_id, key)
    try {
      await saveTenkoSheetRun(run)
      // 一覧を読めていないのに 1 日分だけ入れると、ほかの日が「未実行」に見える
      if (runs.value) runs.value = new Map([...runs.value, [runKey(run), { ...run, ran_at: new Date().toISOString() }]])
      else void loadRuns()
    }
    catch {
      // 次に数え直したときに、もう一度残す
      recorded.delete(run.office_id)
    }
  }))
}
watch([entries, sideLogs, legacyLoading, shownOffices], () => void recordRuns(), { flush: 'post' })

/** 残っているか、まだ実行していない日があるか */
const hasNotRun = computed(() => [...backlog.value.keys()].some(isNotRun))
const hasBacklog = computed(() => [...backlog.value.values()].some(Boolean) || hasNotRun.value)
/** 電話か検知器の記録を読めていない (残りが無いとは言い切れない) */
const backlogUnsure = computed(() => legacyLoading.value || !!(legacyError.value || measureError.value || callsError.value))
const backlogTitle = computed(() => hasNotRun.value ? 'まだ振り分けを実行していない日があります' : hasBacklog.value ? 'まだ振り分けていない電話・旧検知があります'
  : backlogUnsure.value ? '電話か検知器の記録を読めていないので、残りはまだ分かりません' : '過去の日の振り分けは終わっています')
/** 日付を変えた後の読み込み */
let dayLoaded: Promise<unknown> = Promise.resolve()
/** 振り分けの結果の 1 行 */
const sortNote = ref('')
/** その日を開いて、自動で振り分ける。出している日なら、もう一度振り分ける */
async function openBacklog(day: string) {
  // 残りの無い日は見るだけなので、切ってある自動は入れない
  if ((backlog.value.get(day) || isNotRun(day)) && !autoOn.value) setAuto(true)
  if (day === date.value) return sortAgain()
  date.value = day
  await nextTick()
  await dayLoaded
  if (day === date.value) await showSorted()
}
/** 結果を出し、残った「要確認」の 1 件目を選んで、見える所まで動かす。`note` は前との違い */
async function showSorted(note = '') {
  // 件数はボタンに出している
  sortNote.value = note
  const first = () => selectable.value.find(({ key, id }) => matched.value.byKey.get(key)!.some(c => c.id === id && isUndecided(c)))
  showOthers.value = false
  await nextTick()
  const target = first()
  if (target) {
    selected.value = target
    tableBox.value!.focus({ preventScroll: true })
    await moveSelection(0)
  }
  // 残りが一番下の一覧だけなら、開いてそこへ動く
  else if (restCount.value) {
    restBox.value!.open = true
    restBox.value!.querySelector('[data-testid="sheet-undecided"]')!.scrollIntoView({ block: 'center' })
  }
}
const restBox = ref<HTMLDetailsElement | null>(null)
/** 電話・測定・運行・動態を全部読み直して、もう一度振り分ける (人が付けた印は変えない) */
async function sortAgain() {
  const day = date.value
  /** 印の付き方 (前後で同じかを見る) */
  const state = () => entries.value.map(c => `${c.id} ${c.tenko_kinds}`).sort().join()
  const [before, count] = [state(), undecidedCount.value]
  sentAuto.clear()
  sortNote.value = ''
  reloadingLogs.value = true
  await Promise.all([loadCalls(), measures.refresh(), loadOperations()])
  await loadVehicleStates({ force: true })
  reloadingLogs.value = false
  if (day !== date.value) return
  void recordRuns(true)
  await showSorted(state() === before ? '変わりませんでした' : `振り分け直しました (要確認は ${count} 件でした)`)
}

/** 載せる点呼簿の日付を移す (着信・測定の日へ戻すときは外す)。印は今のまま (測定は印と一緒に残すので、自動の印は人の印になる) */
async function moveSheet(c: PhoneCall | MeasureRow, to: string) {
  const sheet_date = to === entryDate(c) ? '' : to
  error.value = ''
  try {
    if (isMeasure(c)) {
      await measures.saveKinds(c, c.tenko_kinds ?? [], { sheet_date })
    }
    else {
      const { id, started_at, phone_mac, caller_number, caller_name, memo, answered_at, ended_at } = c
      await savePhoneCall({ started_at, phone_mac, caller_number, caller_name, memo, answered_at, ended_at, sheet_date }, id)
      await loadCalls()
    }
  }
  catch (e) {
    error.value = `点呼簿の日付を移せませんでした: ${(e as Error).message}`
  }
}

// --- 別の車の行へ手で移す ---

/** その日に、人が乗った車 */
const cars = computed(() => carsOfDay(new Map([...vehicleStates.value].map(([key, v]) => [key, v.logs])), dayOperations.value))
/** `c` を移せる車番: その人がその日に乗った、表に行の在る車のうち、今の行 `key` でない物 */
const otherCarsOf = (c: PhoneCall | MeasureRow, key: string) =>
  [...new Set([...cars.value.byCode.get(c.employee_code ?? '') ?? [], ...cars.value.byId.get(c.employee_id ?? '') ?? []])].filter(k => k !== key && matched.value.byKey.has(k))
/** 手で移す前の車番 */
const carBefore = (c: PhoneCall | MeasureRow) => vehicleKeyOf({ ...c, sheet_vehicle: null }, operations.value)
/** 別の車 `to` の行へ移す (空なら戻す)。人の印は残し、自動の印は移した先の車の動きで付け直す */
async function moveVehicle(c: PhoneCall | MeasureRow, to: string) {
  error.value = ''
  sentAuto.delete(c.id)
  try {
    if (isMeasure(c)) {
      await measures.saveKinds(c, c.tenko_auto ? [] : c.tenko_kinds ?? [], { sheet_vehicle: to })
    }
    else {
      const { id, started_at, phone_mac, caller_number, caller_name, memo, answered_at, ended_at } = c
      await savePhoneCall({ started_at, phone_mac, caller_number, caller_name, memo, answered_at, ended_at, sheet_vehicle: to }, id)
      await loadCalls()
    }
  }
  catch (e) {
    error.value = `車番を変えられませんでした: ${(e as Error).message}`
  }
}

/** 出した写し。`bytes` が無ければ、出さなかった理由が `note` に在る */
const outputs = shallowRef<{ name: string, bytes: Uint8Array | null, note: string }[]>([])

/**
 * 覚えた登録は覚えた物から、ほかは Excel を読んで照らす。`memoryOnly` なら覚えた登録だけ (ブラウザが許可の確認を出せない、押した直後でないとき)。
 * `source` はその登録の表だけを出す。`readSources` は、押した直後 (ほかの待ちの前) に呼ぶ。許可の確認をブラウザがその間しか出さないため
 */
const check = ({ download = false, source = null, memoryOnly = false }: { download?: boolean, source?: TenkoSource | null, memoryOnly?: boolean } = {}) => run('読み込んでいます…', async () => {
  outputs.value = []
  const usable = (s: TenkoSource) => download ? memoryOf(s)?.hasExcel : memoryOf(s)
  const kept = sources.value.filter(usable)
  const files = memoryOnly ? [] : sources.value.filter(s => !usable(s))
  const [read, keptBooks, gotCalls, gotMarks] = await Promise.all([
    readSources(files), Promise.all(download ? kept.map(s => loadRememberedBooks(s.name)) : []), loadCalls(), readMeasures(), loadOperations(), loadRuns(),
  ])
  shownMemories.value = download ? [] : kept.map(s => memoryOf(s)!)
  books.value = [...keptBooks.flat(), ...read.books]
  bookOwners.value = [...keptBooks.flatMap((list, i) => list.map(() => [kept[i]!])), ...read.owners]
  only.value = source
  showOthers.value = false
  sourceErrors.value = sources.value.map(s => read.errors[files.indexOf(s)] ?? [])
  const states = loadVehicleStates()
  if (!download) return
  if (!gotCalls) throw new Error('電話の着信を読めなかったので、Excel は出していません')
  if (!gotMarks) throw new Error('検知器の測定の印を読めなかったので、Excel は出していません')
  busy.value = '作っています…'
  // 自動の印は動態で決まる
  if (autoOn.value) await states
  const managers = await managersOf(days.value.map(d => managerOfficeOf(d.owners[0])))
  for (const { book, sheets, owners, error } of days.value) {
    // 展開と圧縮の間は画面が止まるので、先に「作っています…」を描かせる
    await new Promise(resolve => setTimeout(resolve, 50))
    const bytes = fillTenkoBook(book, sheets, matched.value.byKey, prefecturePlaces.value, managers.get(managerOfficeOf(owners[0])))
    const name = bytes ? filledBookName(book, date.value) : book.name
    const note = bytes ? '' : error || (sheets.length ? '入れる時刻がありません' : 'この日のシートがありません')
    if (bytes) saveBytes(bytes, name, 'xlsx')
    outputs.value = [...outputs.value, { name, bytes, note }]
  }
})

const reload = () => {
  if (!books.value) return
  return Promise.all([loadCalls(), measures.refresh()])
}
/** 日付の欄を消したとき (空) は、今の日付のままにする */
const setDate = (v: string) => { date.value = v || date.value }
watch(date, (day) => {
  importDate.value = clampToday(day)
  calls.value = []
  callsDate.value = ''
  operations.value = []
  vehicleStates.value = new Map()
  vehicleCds.value = new Map()
  sideSeq++
  sideLogs.value = null
  backfillNotes.value = new Map()
  dayTrack.value = null
  openNeighbors.value = new Set()
  sortNote.value = ''
  dayLoaded = Promise.all([books.value && loadOperations().then(() => loadVehicleStates()), reload()])
})
watch([usePhoneCallChanges(), useManagerDeviceToken().managerJwtRecoveredCount], reload)

let timer: ReturnType<typeof setInterval> | undefined
let logsTimer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  timer = setInterval(reload, RELOAD_MS)
  logsTimer = setInterval(refreshLogs, LOGS_RELOAD_MS)
  autoOn.value = localStorage.getItem(AUTO_KEY) !== '0'
  graphHidden.value = localStorage.getItem(GRAPH_HIDDEN_KEY) === '1'
  supported.value = canPickConfigDir()
  if (supported.value) {
    void run('登録を読んでいます…', async () => {
      [sources.value, prefecturePlaces.value, managerSetting.value, memories.value] = await Promise.all([loadSources(), loadPrefecturePlaces(), loadManagerSetting(), loadVehicleMemory(), loadOffices()])
    }).then(() => {
      if (sources.value.some(memoryOf) && !leftView) void check({ memoryOnly: true })
    })
  }
})
onUnmounted(() => {
  clearInterval(timer)
  clearInterval(logsTimer)
  leftView = true
})

// --- 表示 ---

/** シートごとの、表の行 (Excel と同じ分け方。行より運行が多ければ、Excel で挿入する行も出す) */
const rowLists = computed(() => new Map(days.value.flatMap(d => d.sheets).map(s => [s, rowOperations(s.rows, matched.value.byKey)])))
const byId = computed(() => new Map(entries.value.map(c => [c.id, c])))
/**
 * 表に出す行。帯グラフを出す車は、続く同じ車番の行 (挿入する行など) をまとめ、グラフを最後の行の下に 1 つ出す。
 * 車番の欄は、先頭の行からグラフまでぶち抜く (`span`)。2 行目からは車番の欄が無い (`span` = 0)
 */
const tableRows = computed(() => new Map([...rowLists.value].map(([s, rows]) => {
  let lead = 0
  return [s, rows.map((x, i) => {
    if (x.row.key !== rows[lead]!.row.key) lead = i
    const graph = hasTimeline(s, rows[lead]!.row, rows[lead]!.inserted)
    const after = rows.slice(lead).findIndex(y => y.row.key !== x.row.key)
    const count = after < 0 ? rows.length - lead : after
    return { ...x, span: !graph ? 1 : i === lead ? count + 1 : 0, graph: graph && i === lead + count - 1, last: !graph || i === lead + count - 1 }
  })]
})))
/** その行の、印の欄に出す電話・測定。終業＋次の始業は欄だけ絞った写しなので、ボタンには元の 1 件 (印は全部) を渡す */
const marksOf = (list: (PhoneCall | MeasureRow)[], kind: PhoneCallTenkoKind) =>
  callsOfKind(list, kind).map(c => byId.value.get(c.id)!)
/** その車番の印なし。同じ車番の行が 2 つ以上あれば、どの行にも全部を出す (印を付けた物だけが運行の分け方で 1 つの行に入る) */
const unmarkedOf = (key: string) => unmarked(matched.value.byKey.get(key)!)
/** 「他」を出しているか (無くなったら表に戻る) と、表の下に出す一覧 */
const othersShown = computed(() => showOthers.value && others.value.length > 0)
const restShown = computed(() => othersShown.value ? others.value : rest.value)
const placeOf = (c: PhoneCall | MeasureRow) => entryPlace(c, prefecturePlaces.value)
/** 位置の地図を開いている電話 */
const positionsOf = ref<PhoneCall | null>(null)
/** 印なし (「×」= 点呼簿に登録しない だけの物も、外せるよう薄くして出す) */
const unmarked = (list: (PhoneCall | MeasureRow)[]) => list.filter(c => !c.tenko_kinds?.some(k => k !== 'skip'))
/** 自動で決められなかった物の色 */
const UNDECIDED_TEXT = 'px-1 font-bold text-red-700'
const UNDECIDED_CLASS = `${UNDECIDED_TEXT} bg-yellow-200 ring-1 ring-yellow-500`
/** 選んでいる物の色。Tailwind の CSS では黄が青より後ろにあって勝つので、`UNDECIDED_CLASS` と同時に付けない */
const SELECTED_CLASS = 'bg-blue-100 ring-2 ring-blue-400'
const isSkipped = (c: PhoneCall | MeasureRow) => !!c.tenko_kinds?.includes('skip')
/** 車番ごとの、点呼簿の日付に重なる運行 */
const dayOperations = computed(() => operationsOfDay(operations.value, date.value))
/** 運行の出発・帰着の時刻 (デジタコの壁時計を本物の時刻に直してから)。点呼簿の日付と違う日なら日付も付ける */
function operationTime(wallClock: string) {
  const at = new Date(dtakoWallClockMs(wallClock)).toISOString()
  const day = jstTodayDate(new Date(at))
  return day === date.value ? callTime({ started_at: at }) : `${jstMonthDay(day)} ${callTime({ started_at: at })}`
}
/** 行に出す運行 1 件: `乗務員 出発〜帰着` (乗務員が分からなければ時刻だけ、帰着が無ければ `〜` まで) */
const operationLabel = (o: DtakoOperation) =>
  [o.driver_name, `${operationTime(o.departure_at!)}〜${o.return_at ? operationTime(o.return_at) : ''}`].filter(Boolean).join(' ')
/** 同じ車番の行が 2 つ以上あるとき、動態はその車番の最初の (元の) 行の下にだけ出す (挿入する行には出さない) */
const isFirstRowOf = (s: TenkoSheet, r: TenkoSheet['rows'][number]) => s.rows.find(x => x.key === r.key) === r
/** 2 つ目からの運行の行の札 */
const insertedLabel = (inserted: number, remembered: boolean) => inserted && !remembered ? '次の運行 (Excel では行を足して入れます)' : '次の運行'
/** 帯グラフを全部の行から消しているか (この PC のブラウザが覚える) */
const GRAPH_HIDDEN_KEY = 'tenko-sheet-graph-hidden'
const graphHidden = ref(false)
function toggleGraph() {
  graphHidden.value = !graphHidden.value
  localStorage.setItem(GRAPH_HIDDEN_KEY, graphHidden.value ? '1' : '0')
}
/** 1 日の帯グラフを下に出す行 (動態と同じく車ごとに 1 つ。出す物が何も無い車には出さない) */
const hasTimeline = (s: TenkoSheet, r: TenkoSheet['rows'][number], inserted: number) =>
  !graphHidden.value && !inserted && isFirstRowOf(s, r) && (matched.value.byKey.get(r.key)!.length > 0 || vehicleStates.value.has(r.key) || dayOperations.value.has(r.key))

// --- 前の日・次の日の帯グラフ (押した行だけ) ---

/** 開いている `<車番> <-1 か 1>` */
const openNeighbors = ref(new Set<string>())
const NEIGHBORS = [{ step: -1, label: '前の日' }, { step: 1, label: '次の日' }] as const
const isNeighborOpen = (key: string, step: number) => openNeighbors.value.has(`${key} ${step}`)
function toggleNeighbor(key: string, step: number) {
  const id = `${key} ${step}`
  if (!openNeighbors.value.delete(id)) openNeighbors.value.add(id)
}
/** その行の乗務員 (その日の電話・測定と運行から) の、前後の日の帯。電話・測定と運行は前後の日も読んである */
function neighborsOf(key: string, step: number) {
  const people = new Set([...matched.value.byKey.get(key)!.map(c => c.employee_id), ...(dayOperations.value.get(key) ?? []).map(o => o.driver_id)].flatMap(id => id ?? []))
  return neighborStrips(key, shiftJstDate(date.value, step), people, [...calls.value, ...measureRows.value], operations.value)
}
/** 前後の日の、車番 `key` の車の動態。車の CD が決まらなければ空 */
async function loadNeighborLogs(key: string, day: string): Promise<DtakoVehicleLog[]> {
  const cd = vehicleCds.value.get(key) ?? vehicleCdOf(operationsOfDay(operations.value, day).get(key), key, await listCurrentVehicles().catch(() => []))
  if (!cd) return []
  const logs = (await loadVehicleDay(day, [cd])).get(cd)
  if (!logs) throw new Error('動態を読めませんでした')
  return logs
}

// --- 電話・測定を選んで、キーで印を付ける・位置の地図を開く ---

/** 選べる電話・測定。表の車の順、車の中は時刻の順 (印を付けて欄が移っても順は変わらない)。2 台の行に出る 1 件は、車ごとに選べる */
const selectable = computed(() => [...new Set(shownDays.value.flatMap(d => d.sheets).flatMap(s => s.rows.map(r => r.key)))].flatMap(key =>
  [...matched.value.byKey.get(key)!].sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at)).map(c => ({ key, id: c.id }))))
const selected = ref<{ key: string, id: string } | null>(null)
const isSelected = (key: string, id: string) => selected.value?.key === key && selected.value.id === id
const tableBox = ref<HTMLElement | null>(null)
const kindButtons = ref<(ComponentPublicInstance<{ call: PhoneCall | MeasureRow }> & { press: (kind: PhoneCallTenkoKind) => boolean })[]>([])

function selectEntry(key: string, id: string, e: MouseEvent) {
  selected.value = { key, id }
  // 行の中のボタンは保存の途中に押せなくなって focus を失うので、表へ移す。キーで押したボタン (detail = 0) からは奪わない
  if (e.detail > 0 || !(e.target as Element).closest('button')) tableBox.value!.focus({ preventScroll: true })
}

/** 選択を前・次へ動かし、その車の帯グラフごと見える所までスクロールする (両方は入らなければ、選んだ電話・測定を優先する) */
async function moveSelection(step: number) {
  const list = selectable.value
  if (!list.length) return
  const index = list.findIndex(x => isSelected(x.key, x.id))
  selected.value = list[Math.min(Math.max(index + step, 0), list.length - 1)]!
  await nextTick()
  const entry = tableBox.value!.querySelector<HTMLElement>('[data-selected="true"]')!
  const graph = entry.closest('tbody')!.querySelector<HTMLElement>(`[data-timeline-of="${selected.value.key}"]`)
  if (graph) scrollToRow(graph)
  scrollToRow(entry)
}

function onTableKeydown(e: KeyboardEvent) {
  if (e.ctrlKey || e.altKey || e.metaKey) return
  // 窓を開いた後も focus は表に残りうる (位置の窓を A で閉じるのは、窓の側)
  if (positionsOf.value || dayTrack.value) return
  const step = MOVE_KEYS[e.code]
  const kind = KIND_KEYS[e.code]
  // 一番上で ↑: 選ぶのをやめて、画面のスクロールに戻す
  if (step === -1 && !e.shiftKey && selected.value && isSelected(selectable.value[0]?.key ?? '', selectable.value[0]?.id ?? '')) {
    selected.value = null
    tableBox.value!.blur()
    return
  }
  // Shift + ↑↓ は文字の選択に使う
  if (step && !e.shiftKey) {
    e.preventDefault()
    void moveSelection(step)
  }
  else if (kind && !e.repeat) {
    // 保存は待たない。前の保存がまだの物には付けられないので、選択も動かさない
    if (kindButtons.value.find(b => b.$props.call.id === selected.value?.id)?.press(kind)) void moveSelection(1)
  }
  else if (e.code === 'KeyA' && !e.repeat) {
    const call = byId.value.get(selected.value?.id ?? '')
    if (!call?.position || isMeasure(call)) return
    // 同じ 1 回の A を、開いた窓に閉じる合図と取らせない
    e.preventDefault()
    positionsOf.value = call
  }
}

const root = ref<HTMLElement | null>(null)
/** 全体が画面に入っている、一番上の電話・測定 */
const firstInView = () => selectable.value.find(({ key, id }) => {
  const rect = tableBox.value!.querySelector(`[data-entry="${key} ${id}"]`)!.getBoundingClientRect()
  return rect.height > 0 && rect.top >= 0 && rect.bottom <= window.innerHeight
})
/** 表の外での ↓: 電話・測定が画面に入るまではスクロールのまま、入ったらそこから選び始める */
function onPageKeydown(e: KeyboardEvent) {
  const target = e.target as HTMLElement
  if (e.code !== 'ArrowDown' || e.defaultPrevented || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || !tableBox.value) return
  if (positionsOf.value || dayTrack.value || showRoster.value || showShortNames.value) return
  // 欄の ↓ と、ほかの部品・窓の中の ↓ は取らない。表の中は `onTableKeydown`
  if (target !== document.body && (!root.value!.contains(target) || tableBox.value.contains(target) || target.closest('input, select, textarea'))) return
  const entry = firstInView()
  if (!entry) return
  e.preventDefault()
  selected.value = entry
  tableBox.value.focus({ preventScroll: true })
  void moveSelection(0)
}
onMounted(() => document.addEventListener('keydown', onPageKeydown))
onUnmounted(() => document.removeEventListener('keydown', onPageKeydown))

/** 位置の窓を閉じ、続けてキーで選べるように focus を表へ戻す */
function closePositions() {
  positionsOf.value = null
  tableBox.value?.focus({ preventScroll: true })
}

const noPosition = computed(() => date.value < shiftJstDate(jstTodayDate(), -POSITION_DAYS))

// 読み込み・作成の途中で新しい版への読み込み直しをさせない
useKioskScreen().declareReloadBlocked(() => busy.value !== '')
</script>

<template>
  <section ref="root" class="space-y-4" data-testid="tenko-sheet">
    <div class="bg-white rounded-2xl shadow-sm border p-4 space-y-3 text-sm">
      <h2 class="font-medium text-gray-600">点呼簿 (Excel)</h2>
      <p v-if="!supported" class="text-red-600" data-testid="sheet-unsupported">このブラウザでは使えません。PC の Chrome か Edge で開いてください</p>
      <template v-else>
        <p class="text-xs text-gray-500">点呼記録簿の Excel を読み取るだけです。元のファイルには書かず、どこへも送りません。登録はこの PC のブラウザが覚えます。</p>
        <ul v-if="sources.length" class="divide-y rounded border">
          <li v-for="(s, i) in sources" :key="i" class="px-3 py-2 flex items-start justify-between gap-2" data-testid="sheet-source">
            <div>
              <span class="mr-2 text-xs rounded bg-gray-100 px-1.5 text-gray-500">{{ s.kind === 'file' ? 'ファイル' : 'フォルダ' }}</span>{{ s.name }}
              <span v-if="memoryOf(s)" class="ml-2 whitespace-nowrap rounded bg-green-100 px-1.5 text-xs text-green-800" data-testid="sheet-source-memory">記憶済み {{ vehicleCount(memoryOf(s)!) }} 台 ({{ jstMonthDay(memoryOf(s)!.date) }})</span>
              <span v-else class="ml-2 whitespace-nowrap rounded bg-gray-100 px-1.5 text-xs text-gray-500" data-testid="sheet-source-memory">未記憶</span>
              <label class="mt-1 flex items-center gap-1 text-xs text-gray-600">営業所
                <select :value="officeOf(s)" class="rounded border px-1 py-0.5" :class="{ 'border-red-500': !officeOf(s) }" :disabled="!!busy" data-testid="sheet-source-office" @change="setOffice(s, ($event.target as HTMLSelectElement).value)">
                  <option value="">(選んでください)</option>
                  <option v-if="officeOf(s) && !offices.some(o => o.id === officeOf(s))" :value="officeOf(s)">(一覧にない営業所)</option>
                  <option v-for="o in offices" :key="o.id" :value="o.id">{{ officeLabel(o) }}</option>
                </select>
                <span v-if="!officeOf(s)" class="text-red-600" data-testid="sheet-source-no-office">選ぶと、点呼者と実行の記録が、この営業所の物になります</span>
              </label>
              <p v-for="e in sourceErrors[i]" :key="e" class="text-xs text-red-700" data-testid="sheet-source-error">{{ e }}</p>
            </div>
            <div class="flex shrink-0 gap-1">
              <!-- 「NEW」は 1 行目だけに付ける -->
              <TipsBox title="取り込む" :since="i ? undefined : '2026-12-22'" align="right">
                <button class="px-2 py-0.5 rounded border text-xs whitespace-nowrap hover:bg-gray-50 disabled:opacity-50" :disabled="!!busy" data-testid="sheet-vehicles-import" @click="importVehicles(s)">{{ jstMonthDay(date) }} を取り込む</button>
                <template #tips>
                  <p>このファイルの {{ jstMonthDay(date) }} のシートを、この PC に記憶します。日付は、下で選んでいる点呼簿の日付です。</p>
                  <ul>
                    <li>次からは、この画面を開くだけで点呼の表が出ます。車は Excel と同じ順で、同じ車番の 2 行は 1 行になります。</li>
                    <li>ダウンロードも、ファイルを開かずにできます。</li>
                    <li>元の Excel を直したら、もう一度取り込んでください。</li>
                  </ul>
                </template>
              </TipsBox>
              <button v-if="memoryOf(s)" class="px-2 py-0.5 rounded border text-xs whitespace-nowrap hover:bg-gray-50 disabled:opacity-50" :disabled="!!busy" data-testid="sheet-vehicles-forget" @click="run('消しています…', () => forget(s))">記憶を消す</button>
              <button class="px-2 py-0.5 rounded border border-blue-600 text-xs text-blue-700 whitespace-nowrap hover:bg-blue-50 disabled:opacity-50" :disabled="!!busy" :title="`${s.name} の表だけを出します`" data-testid="sheet-check-one" @click="check({ source: s })">照合</button>
              <button class="px-2 py-0.5 rounded border text-xs whitespace-nowrap hover:bg-gray-50 disabled:opacity-50" :disabled="!!busy" data-testid="sheet-remove" @click="remove(i)">外す</button>
            </div>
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
          <button class="px-4 py-1.5 rounded border border-blue-600 text-blue-700 hover:bg-blue-50 disabled:opacity-50" :disabled="!!busy || !sources.length" data-testid="sheet-check" @click="check()">照合</button>
          <span class="inline-flex items-center gap-1">
            <input :value="importDate" type="date" class="rounded border px-2 py-1" :max="jstTodayDate()" :disabled="importing" data-testid="sheet-operations-import-date" @change="setImportDate($event.target as HTMLInputElement)">
            <button class="px-3 py-1.5 rounded border hover:bg-gray-50 disabled:opacity-50" :disabled="importing" data-testid="sheet-operations-import" @click="importOperationsOfDay">{{ jstMonthDay(importDate) }} に読んだ運行を取り込む</button>
          </span>
          <label class="flex items-center gap-1"><input type="checkbox" :checked="managerSetting.on" :disabled="!!busy" data-testid="sheet-manager-on" @change="saveSetting({ on: ($event.target as HTMLInputElement).checked })">点呼者を入れる</label>
          <label class="flex items-center gap-1" title="電話と旧検知機の測定に、車の動きから始業・中間・終業を付けます"><input type="checkbox" :checked="autoOn" :disabled="!!busy" data-testid="sheet-auto" @change="setAuto(($event.target as HTMLInputElement).checked)">自動で振り分ける</label>
          <button type="button" class="px-2 py-0.5 rounded border text-xs hover:bg-gray-50" data-testid="sheet-manager-roster-open" @click="showRoster = true">勤務割</button>
          <button type="button" class="px-2 py-0.5 rounded border text-xs hover:bg-gray-50" data-testid="sheet-manager-short-open" @click="showShortNames = true">運行管理者の略称</button>
          <button class="px-4 py-1.5 rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50" :disabled="!!busy || !sources.length" data-testid="sheet-download" @click="check({ download: true })">照合してダウンロード</button>
          <span v-if="busy" class="text-gray-500" data-testid="sheet-busy">{{ busy }}</span>
        </div>
        <p class="text-xs text-gray-500">ファイルが 2 つ以上あると、ブラウザが複数のダウンロードの許可を聞くことがあります。「許可」を押してください。</p>
        <div class="border-t pt-3 space-y-2" data-testid="sheet-managers">
          <p class="text-xs text-gray-500">「点呼者を入れる」にチェックがあると、点呼者の欄に、ファイルごとに選んだ営業所の勤務割から、点呼の時刻に当たるシフトの運行管理者の略称が入ります。略称が無い人は苗字が入ります。勤務割が無い時刻は空です。</p>
          <p v-if="officesError" class="text-xs text-red-600" data-testid="sheet-offices-error">営業所の一覧を読めませんでした</p>
          <p v-if="rosterError" class="text-xs text-red-600" data-testid="sheet-roster-error">勤務割を読めませんでした (点呼者は空で出しました)</p>
        </div>
        <ManagerRoster v-if="showRoster" :office-id="managerOfficeOf(only ?? sources[0])" @close="showRoster = false; loadOffices()" />
        <ManagerShortNames v-if="showShortNames" @close="showShortNames = false" />
        <div class="border-t pt-3 space-y-2" data-testid="sheet-prefecture-places">
          <p class="text-xs text-gray-500">場所の欄には、電話を受けた所の市区町村が入ります。ここに足した市区町村 (都道府県の名前も可) は、県名で入ります。</p>
          <div class="flex flex-wrap items-center gap-2">
            <span v-for="name in prefecturePlaces" :key="name" class="inline-flex items-center gap-1 rounded border px-2 py-0.5" data-testid="sheet-prefecture-place">
              {{ name }}
              <button class="text-xs text-gray-500 hover:text-red-600 disabled:opacity-50" :disabled="!!busy" :aria-label="`${name} を外す`" data-testid="sheet-prefecture-remove" @click="removePlace(name)">×</button>
            </span>
            <form class="flex items-center gap-1" @submit.prevent="addPlace">
              <input v-model="newPlace" class="rounded border px-2 py-0.5 w-40" placeholder="例: 大阪市・兵庫県" :disabled="!!busy" data-testid="sheet-prefecture-input">
              <button type="submit" class="px-2 py-0.5 rounded border text-xs hover:bg-gray-50 disabled:opacity-50" :disabled="!!busy || !newPlace.trim()" data-testid="sheet-prefecture-add">県名で書く</button>
            </form>
          </div>
        </div>
      </template>
      <div class="text-sm space-y-0.5" data-testid="sheet-operations-import-notes">
        <p v-if="importing" class="text-gray-600" data-testid="sheet-operations-importing">運行を取り込んでいます (数分かかります)</p>
        <p v-if="importNote" :class="{ ok: 'text-gray-700', warn: 'text-amber-700', error: 'text-red-700' }[importNote.tone]" data-testid="sheet-operations-import-result">{{ importNote.text }}</p>
        <p class="text-xs text-gray-500" data-testid="sheet-operations-import-hint">帰着が日付をまたいだ運行は、次の日に読んでいることがあります</p>
      </div>
      <p v-if="error" class="text-red-700" data-testid="sheet-error">{{ error }}</p>
      <p v-if="callsError" class="text-red-700" data-testid="sheet-calls-error">{{ callsError }}</p>
      <template v-if="books">
        <p v-if="measureError" class="text-red-700" data-testid="sheet-measures-error">{{ measureError }}</p>
        <p v-if="legacyLoading" class="text-xs text-gray-500" data-testid="sheet-legacy-loading">旧検知機の記録を読み込んでいます…</p>
        <p v-if="legacyError" class="text-xs text-amber-700" data-testid="sheet-legacy-error">旧検知機の、印の無い測定は出ていないことがあります (印の付いた測定は Excel に入ります): {{ legacyError }}</p>
        <p v-if="legacyPartial" class="text-xs text-amber-700" data-testid="sheet-legacy-partial">旧検知機の記録の一部を読めていません。「旧検知機」のタブで確かめてください</p>
      </template>
      <ul v-if="outputs.length" class="space-y-1 rounded bg-gray-50 p-3" data-testid="sheet-outputs">
        <li v-for="(o, i) in outputs" :key="i" data-testid="sheet-output">
          {{ o.name }}
          <button v-if="o.bytes" class="ml-2 text-blue-700 underline" data-testid="sheet-output-again" @click="saveBytes(o.bytes, o.name, 'xlsx')">もう一度ダウンロード</button>
          <span v-else class="ml-2 text-amber-700">出していません: {{ o.note }}</span>
        </li>
      </ul>
    </div>

    <template v-if="books">
      <p v-if="noOfficeNames.length" class="rounded-lg bg-red-50 p-3 text-sm font-bold text-red-700 ring-2 ring-red-500" data-testid="sheet-no-office">
        営業所が選ばれていない点呼簿があります: {{ noOfficeNames.join('、') }}<br>
        選ぶまで、振り分けても「実行した」と記録されません。上のファイルの一覧で営業所を選んでください
      </p>
      <div v-if="backlog.size" class="flex flex-wrap items-center gap-2 rounded-lg p-3 text-sm ring-1" :class="hasBacklog ? 'bg-yellow-100 ring-yellow-500' : backlogUnsure ? 'bg-gray-50 ring-gray-300' : 'bg-green-50 ring-green-300'" data-testid="sheet-backlog">
        <b :class="hasBacklog ? 'text-red-700' : backlogUnsure ? 'text-gray-600' : 'text-green-800'" data-testid="sheet-backlog-title">{{ backlogTitle }}</b>
        <button
          v-for="[day, n] in backlog" :key="day" type="button" class="rounded border px-2 py-0.5 disabled:opacity-50" :class="day === date ? 'border-blue-600 bg-blue-600 text-white' : n || isNotRun(day) ? 'border-yellow-600 bg-white hover:bg-yellow-50' : 'border-gray-300 bg-white text-gray-600 hover:bg-gray-50'"
          :disabled="!!busy || reloadingLogs" :title="n ? 'この日の点呼簿を開いて、自動で振り分けます' : 'この日の点呼簿を開きます'" data-testid="sheet-backlog-day" @click="openBacklog(day)"
        >{{ jstMonthDay(day) }} <template v-if="n"><b>{{ n }} 件</b>{{ day === date ? 'をもう一度振り分ける' : 'を振り分ける' }}</template><template v-else>{{ backlogUnsure ? '0 件' : '残りなし' }}</template><span v-if="isNotRun(day)" class="ml-1 rounded bg-red-600 px-1 text-[10px] text-white" title="その日が終わってから、まだ振り分けていません" data-testid="sheet-not-run">未実行</span><span v-else-if="ranAt(day)" class="ml-1 text-[10px] opacity-80" data-testid="sheet-ran-at">{{ ranAt(day) }} 実行</span></button>
        <span v-if="hasBacklog" class="text-xs text-gray-600">残った物は、手で印を付けるか「×」を押してください</span>
      </div>
      <div class="flex flex-wrap items-center gap-1 text-sm">
        <template v-if="only || tabs.length > 1 || others.length">
          <button
            v-for="t in [null, ...tabs]" :key="t ? tabs.indexOf(t) : 'all'" type="button" class="rounded border px-3 py-1 disabled:opacity-50"
            :class="only === t && !othersShown ? 'border-blue-600 bg-blue-600 text-white' : 'bg-white hover:bg-gray-50'" :aria-pressed="only === t && !othersShown" :disabled="!!busy" data-testid="sheet-tab" @click="showOnly(t)"
          >{{ t ? t.name.replace(/\.xlsx$/i, '') : '全部' }}</button>
          <button
            v-if="others.length" type="button" class="rounded border px-3 py-1 disabled:opacity-50" :class="othersShown ? 'border-blue-600 bg-blue-600 text-white' : 'bg-white hover:bg-gray-50'"
            :aria-pressed="othersShown" :disabled="!!busy" title="他営業所の電話・測定だけを出します" data-testid="sheet-others-tab" @click="showOthers = true"
          >他 ({{ others.length }}){{ othersCount ? ` 要確認 ${othersCount} 件` : '' }}</button>
        </template>
        <!-- 入・切は間違えて押さないよう、上の設定に置く -->
        <span class="ml-auto text-gray-700" role="status" data-testid="sheet-sort-note">{{ !autoOn ? '自動の振り分けは切れています (上の設定)' : sortNote }}</span>
        <span v-if="autoOn && ranAt(date)" class="text-xs text-gray-500" data-testid="sheet-last-run">最後の実行 {{ ranAt(date) }}</span>
        <TipsBox v-if="autoOn" title="自動で振り分ける" since="2026-12-23" align="right">
          <button type="button" class="rounded border border-blue-600 bg-white px-3 py-1 text-blue-700 hover:bg-blue-50 disabled:opacity-50" :disabled="!!busy || reloadingLogs" data-testid="sheet-auto-again" @click="sortAgain">{{ reloadingLogs ? '読み直しています…' : `もう一度振り分ける (自動 ${autoCount} 件・要確認 ${undecidedCount} 件)` }}</button>
          <template #tips>
            <p>押すと、車の動きを読み直して付け直します。手で付けた印は変えません。</p>
            <p>手で印を付けていない電話と旧検知機の測定に、車の動きから印を付けて保存します。ダウンロードする Excel に、手で付けた印と同じように時刻・場所などが入ります。</p>
            <ul>
              <li><b>始業</b>: 休息・運行外から、運転を始める前</li>
              <li><b>中間</b>: 運転・積み・降しの間と、その途中の停車・休憩 (電話だけ)。検知器で始業を取った後、出発前にかけた電話も中間です</li>
              <li><b>終業</b>: 運行が終わって、休息・運行外に入る前と後</li>
              <li>始業と終業は、1 つの運行に 1 人 1 つだけ付けます (2 マンは 2 人とも)。</li>
              <li>自動の印は<b>点線と「自動」</b>、手で付けた印は<b>青の塗りつぶし</b>です。自動の印を押すと、手で付けた印になります。</li>
              <li>点呼でない電話は「×」を押すと外れます。</li>
              <li>決められなかった物は振り分けず、「印なし」に<b>黄色の「要確認」</b>で出します。車両と結び付かない旧検知機の測定 (事務員など) は対象外です。</li>
            </ul>
          </template>
        </TipsBox>
        <button type="button" class="rounded border bg-white px-3 py-1 hover:bg-gray-50 disabled:opacity-50" :disabled="!!busy || reloadingLogs" title="この PC に置いた動態を使わずに、この日の全部の車の動態をサーバーから読み直します" data-testid="sheet-logs-reload" @click="reloadAllLogs">{{ reloadingLogs ? '動態を読み直しています…' : '動態を全部読み直す' }}</button>
        <button type="button" class="rounded border bg-white px-3 py-1 hover:bg-gray-50" data-testid="sheet-graph-toggle" @click="toggleGraph">{{ graphHidden ? 'グラフを出す' : 'グラフを消す' }}</button>
      </div>
      <p v-if="autoError" class="text-sm text-red-700" data-testid="sheet-auto-error">{{ autoError }}</p>
      <p v-if="operationsError" class="text-sm text-amber-700" data-testid="sheet-operations-error">運行を読めなかったので、デジタコの位置で振っています。</p>
      <p v-if="noPosition" class="text-sm text-amber-700" data-testid="sheet-no-position">{{ POSITION_DAYS }} 日より前の電話と測定は車両が分からないので、表に入らず下の一覧に出ます。</p>
      <div v-show="!othersShown" ref="tableBox" class="space-y-4 outline-none" tabindex="0" data-testid="sheet-tables" @keydown="onTableKeydown">
      <template v-for="(d, n) in shownDays" :key="n">
        <p v-if="!d.sheets.length" class="text-sm text-gray-500" data-testid="sheet-none">{{ d.book.name }}: {{ d.error || 'この日のシートがありません' }}</p>
        <div v-for="s in d.sheets" :key="s.index" class="bg-white rounded-2xl shadow-sm border overflow-hidden" data-testid="sheet-table">
          <h3 class="px-4 py-3 bg-gray-50 border-b text-sm font-medium text-gray-700" data-testid="sheet-heading">
            {{ s.company }} <span class="ml-1 text-gray-500">{{ s.name }}</span> <span class="ml-1 text-xs text-gray-400">{{ d.book.name }}</span>
            <span v-if="s.date && s.date !== date" class="ml-2 text-xs text-amber-700" data-testid="sheet-other-date">シートの日付は {{ jstMonthDay(s.date) }}</span>
          </h3>
          <TenkoTimelineLegend v-if="!graphHidden" class="px-4 pt-2" />
          <p class="px-4 pt-1 text-xs text-gray-500" data-testid="sheet-key-hint">電話・測定を押して選ぶと、キーで動かせます: ↑↓ 前後へ / S 始業 / D 中間 / F 終業 / A 地図</p>
          <div class="overflow-x-auto">
            <table class="w-full text-sm">
              <thead>
                <tr class="border-b text-left text-gray-400 whitespace-nowrap">
                  <th class="py-2 px-2 font-medium">車番</th>
                  <th class="py-2 px-2 font-medium">乗務員 (参考)</th>
                  <th class="py-2 px-2 font-medium">運行状況</th>
                  <th v-for="k in KINDS" :key="k.key" class="py-2 px-2 font-medium">{{ k.label }}</th>
                  <th class="py-2 px-2 font-medium">印なし</th>
                </tr>
              </thead>
              <tbody>
                <template v-for="{ row: r, list, inserted, span, graph, last } in tableRows.get(s)" :key="`${r.row}-${inserted}`">
                <tr class="align-top" :class="{ 'bg-amber-50/50': inserted, 'border-b border-gray-100': last && !graph }" :data-inserted="!!inserted" data-testid="sheet-row">
                  <td v-if="span" class="py-2 px-2" :rowspan="span">
                    <div class="whitespace-pre-line">{{ r.vehicle }}</div>
                    <!-- 1 つの行に始業が終業より遅い組み合わせを並べないよう、余った運行は Excel と同じく行を足して出す -->
                    <div v-if="inserted" class="text-xs text-amber-700 whitespace-nowrap" data-testid="sheet-row-inserted">{{ insertedLabel(inserted, d.remembered) }}</div>
                    <!-- 日報 (運行) と動態は札で見分ける。動態のまとまりは左の縦線の中に -->
                    <div v-for="o in inserted ? [] : dayOperations.get(r.key)" :key="`${o.unko_no}-${o.crew_role}`" class="text-xs text-gray-500 whitespace-nowrap" data-testid="sheet-row-operation">
                      <span class="rounded border px-1 text-[10px] text-gray-600" data-testid="sheet-row-operation-badge">日報</span> {{ operationLabel(o) }}
                    </div>
                    <div v-if="!inserted && isFirstRowOf(s, r)" class="mt-1.5 border-l-2 border-gray-300 pl-2" data-testid="sheet-row-vehicle-state-group">
                      <template v-if="vehicleStates.get(r.key)">
                        <div v-for="name in vehicleDrivers(vehicleStates.get(r.key)!.logs)" :key="name" class="text-xs text-gray-700 whitespace-nowrap" title="デジタコの動態の乗務員" data-testid="sheet-row-vehicle-driver">{{ name }}</div>
                        <div v-for="(v, i) in vehicleStates.get(r.key)!.lines" :key="i" class="text-xs whitespace-nowrap" :class="STATE_LINE_CLASS[v.kind]" data-testid="sheet-row-vehicle-state">
                          <span v-if="v.kind === 'span'" class="rounded border px-1 text-[10px] text-gray-600" data-testid="sheet-row-vehicle-state-badge">動態</span> {{ v.text }}
                        </div>
                        <button type="button" class="text-xs text-blue-700 underline whitespace-nowrap" data-testid="sheet-row-day-track" @click="dayTrack = vehicleStates.get(r.key)!.logs">
                          その日の動態を見る
                        </button>
                      </template>
                      <!-- 動態は 10 分おきなので、始業・終業の点が抜けることがある。運行・動態の無い車にも出す -->
                      <button type="button" class="block text-xs text-blue-700 underline whitespace-nowrap disabled:text-gray-400 disabled:no-underline" :disabled="backfillingOf(r.key)" title="10 分おきの間に抜けた始業・終業の時刻を取り直します" data-testid="sheet-row-vehicle-log-backfill" @click="backfillVehicle(r.key)">
                        {{ backfillingOf(r.key) ? '取り直しています' : '動態を取り直す' }}
                      </button>
                      <div v-if="backfillNotes.get(r.key)" class="text-xs" :class="{ ok: 'text-gray-700', warn: 'text-amber-700', error: 'text-red-700' }[backfillNotes.get(r.key)!.tone]" data-testid="sheet-row-vehicle-log-backfill-result">
                        {{ backfillNotes.get(r.key)!.text }}
                      </div>
                    </div>
                  </td>
                  <td class="py-2 px-2 whitespace-pre-line">
                    <div v-if="!span" class="text-xs text-amber-700 whitespace-nowrap" data-testid="sheet-row-inserted">{{ insertedLabel(inserted, d.remembered) }}</div>{{ r.driver }}
                  </td>
                  <td class="py-2 px-2 whitespace-pre-line">{{ inserted ? '' : r.status }}</td>
                  <!-- 横にスクロールさせない: 時刻と名前の下の行にボタンを回し、欄の中で折り返す -->
                  <td v-for="k in KINDS" :key="k.key" class="py-2 px-2">
                    <div v-for="c in marksOf(list, k.key)" :key="c.id" class="mb-1 space-y-0.5 rounded" :class="isSelected(r.key, c.id) && SELECTED_CLASS" :data-entry="`${r.key} ${c.id}`" :data-selected="isSelected(r.key, c.id)" data-testid="sheet-marked" @click="selectEntry(r.key, c.id, $event)">
                      <div>{{ callTime(c) }}<span class="ml-1 text-xs text-gray-400">{{ callName(c) }}</span><button v-if="placeOf(c)" type="button" class="ml-1 text-xs text-blue-700 underline" title="電話の前後の位置を地図で見る" data-testid="sheet-place" @click="positionsOf = c as PhoneCall">{{ placeOf(c) }}</button><MeasureSource v-if="isMeasure(c)" class="ml-1" :source="c.source" /></div>
                      <div class="flex flex-wrap items-center gap-1">
                      <!-- 照合した後も、印を消して外す・付け替えられる -->
                      <PhoneCallTenkoKinds ref="kindButtons" :call="c" :shown-as="k.key" :save="measures.saveKinds" @saved="onKindSaved(c)" />
                      <span class="flex items-center gap-1 text-xs" data-testid="sheet-move">
                        <template v-if="c.sheet_date">
                          <span class="text-amber-700" data-testid="sheet-moved">{{ jstMonthDay(entryDate(c)) }} から</span>
                          <button class="rounded border px-1.5 py-0.5 hover:bg-gray-50" data-testid="sheet-move-back" @click="moveSheet(c, entryDate(c))">戻す</button>
                        </template>
                        <template v-else>
                          <button class="rounded border px-1.5 py-0.5 hover:bg-gray-50" title="前の日の点呼簿に載せる" data-testid="sheet-move-prev" @click="moveSheet(c, shiftJstDate(date, -1))">前の日へ</button>
                          <button class="rounded border px-1.5 py-0.5 hover:bg-gray-50" title="次の日の点呼簿に載せる" data-testid="sheet-move-next" @click="moveSheet(c, shiftJstDate(date, 1))">次の日へ</button>
                        </template>
                      </span>
                      <TenkoSheetVehicleMove :cars="otherCarsOf(c, r.key)" :moved="!!c.sheet_vehicle" :from="carBefore(c)" @move="moveVehicle(c, $event)" />
                      </div>
                    </div>
                  </td>
                  <td class="py-2 px-2">
                    <div v-for="c in unmarkedOf(r.key)" :key="c.id" class="flex flex-wrap items-center gap-x-2 rounded text-xs" :class="[isSkipped(c) ? 'text-gray-400' : isUndecided(c) ? (isSelected(r.key, c.id) ? UNDECIDED_TEXT : UNDECIDED_CLASS) : 'text-amber-700', isSelected(r.key, c.id) && SELECTED_CLASS]" :data-skipped="isSkipped(c)" :data-entry="`${r.key} ${c.id}`" :data-selected="isSelected(r.key, c.id)" data-testid="sheet-unmarked" @click="selectEntry(r.key, c.id, $event)">
                      <span v-if="isUndecided(c)" class="rounded bg-red-600 px-1 text-[10px] text-white" data-testid="sheet-undecided">要確認</span>{{ callTime(c) }} {{ callName(c) }}<button v-if="placeOf(c)" type="button" class="text-blue-700 underline" title="電話の前後の位置を地図で見る" data-testid="sheet-unmarked-place" @click="positionsOf = c as PhoneCall">{{ placeOf(c) }}</button><template v-if="isMeasure(c)"><MeasureSource :source="c.source" /><span :class="c.alert ? 'font-bold text-red-600' : 'text-gray-600'" title="アルコール値" data-testid="sheet-alcohol">{{ alcoholText(c) }}</span></template>
                      <PhoneCallTenkoKinds ref="kindButtons" :call="c" :save="measures.saveKinds" @saved="onKindSaved(c)" />
                      <TenkoSheetVehicleMove :cars="otherCarsOf(c, r.key)" :moved="!!c.sheet_vehicle" :from="carBefore(c)" @move="moveVehicle(c, $event)" />
                      <span v-if="isUndecided(c)" class="basis-full text-[11px] font-normal text-gray-700" data-testid="sheet-undecided-why">{{ reasonOf(c) }}</span>
                    </div>
                  </td>
                </tr>
                <!-- 車番の欄はここまでぶち抜きなので、動態の文字の右の空きに帯が入る -->
                <tr v-if="graph" class="border-b border-gray-100 align-top" :data-timeline-of="r.key" data-testid="sheet-row-timeline">
                  <td colspan="6">
                    <TenkoNeighborDay v-if="isNeighborOpen(r.key, -1)" :day="shiftJstDate(date, -1)" :strips="neighborsOf(r.key, -1)" :load-logs="loadNeighborLogs" />
                    <p v-if="isNeighborOpen(r.key, -1) || isNeighborOpen(r.key, 1)" class="px-2 pt-1 text-xs text-gray-600" data-testid="sheet-timeline-day"><b>{{ jstMonthDay(date) }}</b> {{ r.key }}</p>
                    <TenkoDayTimeline :date="date" :selected="selected?.key === r.key ? selected.id : undefined" :entries="matched.byKey.get(r.key)!" :logs="vehicleStates.get(r.key)?.logs ?? []" :operations="dayOperations.get(r.key) ?? []" />
                    <TenkoNeighborDay v-if="isNeighborOpen(r.key, 1)" :day="shiftJstDate(date, 1)" :strips="neighborsOf(r.key, 1)" :load-logs="loadNeighborLogs" />
                    <div class="flex gap-1 px-2 pb-2 text-xs">
                      <button
                        v-for="n in NEIGHBORS" :key="n.step" type="button" class="rounded border px-1.5 py-0.5 disabled:opacity-40"
                        :class="isNeighborOpen(r.key, n.step) ? 'border-blue-600 bg-blue-600 text-white' : 'hover:bg-gray-50'" :aria-pressed="isNeighborOpen(r.key, n.step)"
                        :disabled="shiftJstDate(date, n.step) > jstTodayDate()" :title="`この乗務員の${n.label}の帯を${isNeighborOpen(r.key, n.step) ? '閉じます' : '並べて出します'}`" data-testid="sheet-neighbor" @click="toggleNeighbor(r.key, n.step)"
                      >{{ n.label }}のグラフ</button>
                    </div>
                  </td>
                </tr>
                </template>
              </tbody>
            </table>
          </div>
        </div>
      </template>
      </div>

      <details v-if="restShown.length" ref="restBox" :key="String(othersShown)" :open="othersShown" class="bg-white rounded-2xl shadow-sm border p-4 text-sm" :data-testid="othersShown ? 'sheet-others' : 'sheet-rest'">
        <summary v-if="othersShown" class="text-gray-600">他営業所の電話・測定 {{ restShown.length }} 件 (車が Excel に無い物。Excel には入りません)</summary>
        <summary v-else class="cursor-pointer text-gray-600">どの行の車両にも当たらなかった電話・測定 {{ restShown.length }} 件<span v-if="restCount" class="ml-2 rounded bg-red-600 px-1 text-xs text-white" data-testid="sheet-rest-undecided">要確認 {{ restCount }} 件</span></summary>
        <ul class="mt-2 divide-y">
          <li v-for="c in restShown" :key="c.id" class="py-1 flex flex-wrap items-center gap-x-3" :class="isRestUndecided(c) && UNDECIDED_CLASS" data-testid="sheet-rest-row">
              <span v-if="isRestUndecided(c)" class="rounded bg-red-600 px-1 text-[10px] text-white" data-testid="sheet-undecided">要確認</span>
            <span>{{ callTime(c) }}</span><span>{{ callName(c) }}</span>
            <span class="text-xs text-gray-500">{{ c.position?.vehicle_name || '車両が分かりません' }}</span>
            <template v-if="isMeasure(c)"><MeasureSource :source="c.source" /><span class="text-xs" :class="c.alert ? 'font-bold text-red-600' : 'text-gray-600'" title="アルコール値" data-testid="sheet-alcohol">{{ alcoholText(c) }}</span></template>
            <PhoneCallTenkoKinds :call="c" :save="measures.saveKinds" @saved="onKindSaved(c)" />
            <span v-if="isRestUndecided(c)" class="basis-full text-[11px] font-normal text-gray-700" data-testid="sheet-rest-why">{{ vehicleKeyOf(c, operations) ? reasonOf(c) : '車両が分かりません。日報が出ると、その車に振り分けます' }}</span>
          </li>
        </ul>
      </details>
    </template>
    <PhoneCallPositions v-if="positionsOf" :call="positionsOf" @close="closePositions" />
    <VehicleDayTrack v-if="dayTrack" :date="date" :logs="dayTrack" @close="dayTrack = null" />
  </section>
</template>
