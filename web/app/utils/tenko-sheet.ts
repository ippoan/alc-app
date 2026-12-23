import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import type { DtakoCurrentVehicle, DtakoOperation, DtakoVehicleLog, PhoneCallPoint, PhoneCallTenkoKind } from '~/types'
import { prefectureOf } from '~/utils/address'
import { jstDateStartIso, jstTodayDate, shiftJstDate } from '~/utils/jst'
import { allowConfigDir, loadHandle, orNullIfAborted, pickConfigDir, saveHandle, type ConfigDir, type PermissionHandle } from '~/utils/it-server-config'
import { isMeasure } from '~/utils/measure-rows'
import { colOf, setXlsxCell, sharedStrings, unescapeXml, xlsxCellText } from '~/utils/tenko-forms'

/**
 * 社内の点呼記録簿 (Excel。1 日 1 シート) を読み、行の車両と電話の車両を照らす (運行管理者の画面の「点呼簿 (Excel)」)。
 *
 * - **元の Excel には書かない。** 時刻を入れるのは写しで、ブラウザのダウンロードに出す。中身はサーバーに送らない
 * - ファイルとフォルダを複数登録でき、場所は IndexedDB に覚える (読み取りの許可だけを求める)
 * - 電話のほかに検知器の測定 (`~/utils/measure-rows`) の時刻も同じ列に入れる。アルコールの値は Excel に入れない
 * - 場所の欄には電話を受けた所の市区町村 (登録した市区町村は都道府県) を、検知器 (旧・新) の測定は「S」を入れ、対面①電話②・検知器使用・酒気帯びの
 *   選択肢には楕円の図形で丸を付ける (文字はそのまま)。点呼者はこの PC の営業所の勤務割から、点呼の時刻に当たる運行管理者の略称 (無ければ苗字)。免許証・車検証・確認事項には ✓ を入れる
 * - 電話・測定は、載せる日付 (`sheetDateOf`。前の日・次の日へ移せる) の点呼簿に入れる
 * - 結び付けは車両の番号だけ: Excel の A 列の先頭の数字 = デジタコの車両名の末尾の数字。社員の名前では結び付けない
 * - 1 冊に何百枚もシートが在るので、読むときは目次と、その日のシートだけを展開する
 */

// ---------------------------------------------------------------- 登録 (ファイル・フォルダ)

const SOURCES_KEY = 'tenko-sheet-sources'
const PICKER_ID = 'tenko-sheet'

export type TenkoSource = (FileSystemFileHandle & PermissionHandle) | ConfigDir

type FilePicker = (o: { id: string, multiple: true, types: { description: string, accept: Record<string, string[]> }[] }) => Promise<TenkoSource[]>

export const loadSources = async () => await loadHandle<TenkoSource[]>(SOURCES_KEY) ?? []
export const saveSources = (sources: readonly TenkoSource[]) => saveHandle([...sources], SOURCES_KEY)

/** Excel のファイルを選ぶ (複数可)。やめたら空 */
export async function pickSheetFiles(): Promise<TenkoSource[]> {
  const { showOpenFilePicker } = window as unknown as { showOpenFilePicker: FilePicker }
  return await orNullIfAborted(() => showOpenFilePicker({
    id: PICKER_ID,
    multiple: true,
    types: [{ description: 'Excel', accept: { 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'] } }],
  })) ?? []
}

/** フォルダを選ぶ (直下の .xlsx を全部読む)。やめたら空 */
export async function pickSheetDir(): Promise<TenkoSource[]> {
  const dir = await pickConfigDir(PICKER_ID, 'read')
  return dir ? [dir] : []
}

async function hasEntry(list: readonly FileSystemHandle[], handle: FileSystemHandle): Promise<boolean> {
  for (const h of list) if (await h.isSameEntry(handle)) return true
  return false
}

/** 登録に足す。同じ物は 2 回足さない */
export async function addSources(now: readonly TenkoSource[], picked: readonly TenkoSource[]): Promise<TenkoSource[]> {
  const out = [...now]
  for (const p of picked) if (!await hasEntry(out, p)) out.push(p)
  return out
}

function reasonOf(e: unknown): string {
  const { name, message } = e as Error
  return name === 'NotFoundError' ? '見つかりません (移動したか、消した物です)' : `開けませんでした (${message})`
}

async function filesOf(source: TenkoSource): Promise<FileSystemFileHandle[]> {
  if (source.kind === 'file') return [source]
  const all: string[] = []
  for await (const name of source.keys()) all.push(name)
  // `~$` で始まるのは、Excel で開いている間だけ在る一時ファイル
  const names = all.filter(name => /\.xlsx$/i.test(name) && !name.startsWith('~$'))
  if (!names.length) throw new Error('フォルダの直下に .xlsx がありません')
  return Promise.all(names.sort((a, b) => a.localeCompare(b, 'ja')).map(n => source.getFileHandle(n)))
}

/**
 * 登録の全部を読み直す。`errors[i]` は i 番目の登録で読めなかった物の理由 (ほかは進める)。`owners[n]` は n 番目の本が入っている登録 (ファイルとフォルダの両方のことがある)。
 * 許可の確認はボタンを押した直後にしか出せないので、押したら最初に呼ぶ。
 */
export async function readSources(sources: readonly TenkoSource[]): Promise<{ books: TenkoBook[], owners: TenkoSource[][], errors: string[][] }> {
  const denied = await Promise.all(sources.map(s =>
    allowConfigDir(s, 'read').then(ok => ok ? null : '読み取りが許可されませんでした', reasonOf)))
  const books: TenkoBook[] = []
  const owners: TenkoSource[][] = []
  const seen: { file: FileSystemFileHandle, owners: TenkoSource[] }[] = []
  const errors: string[][] = []
  for (const [i, source] of sources.entries()) {
    const mine: string[] = []
    errors.push(mine)
    if (denied[i]) {
      mine.push(denied[i])
      continue
    }
    try {
      for (const file of await filesOf(source)) {
        // ファイルとしても、その入ったフォルダとしても登録してあるとき
        const same = seen[(await Promise.all(seen.map(s => s.file.isSameEntry(file)))).indexOf(true)]
        if (same) {
          same.owners.push(source)
          continue
        }
        const mineOf = [source]
        seen.push({ file, owners: mineOf })
        try {
          books.push(openTenkoBook(file.name, new Uint8Array(await (await file.getFile()).arrayBuffer())))
          owners.push(mineOf)
        }
        catch (e) {
          mine.push(source.kind === 'file' ? reasonOf(e) : `${file.name}: ${reasonOf(e)}`)
        }
      }
    }
    catch (e) {
      mine.push(reasonOf(e))
    }
  }
  return { books, owners, errors }
}

// ---------------------------------------------------------------- 県名で書く市区町村 (登録)

const PREFECTURE_PLACES_KEY = 'tenko-sheet-prefecture-places'

export const loadPrefecturePlaces = async () => await loadHandle<string[]>(PREFECTURE_PLACES_KEY) ?? []
export const savePrefecturePlaces = (names: readonly string[]) => saveHandle([...names], PREFECTURE_PLACES_KEY)

/** 登録に足す。前後の空白は除き、空と同じ物は足さない */
export function addPrefecturePlace(now: readonly string[], name: string): string[] {
  const n = name.trim()
  return !n || now.includes(n) ? [...now] : [...now, n]
}

/**
 * 場所の欄に書く名前。ふつうは市区町村。県名で書くと登録した物 (市区町村の頭と一致。都道府県の名前も可) と、
 * 市区町村の分からない住所は都道府県。都道府県の分からない住所・住所が無ければ空
 */
export function placeName(address: string | null | undefined, byPrefecture: readonly string[]): string {
  const p = prefectureOf(address ?? '')
  if (!p) return ''
  const { prefecture, municipality } = p
  return !municipality || byPrefecture.some(n => n === prefecture || municipality.startsWith(n)) ? prefecture : municipality
}

// ---------------------------------------------------------------- 点呼者の自動入力 (この PC の営業所の勤務割)

const MANAGER_KEY = 'tenko-sheet-manager-slots'

/**
 * この PC に覚える点呼者の設定。`on` (「点呼者を入れる」) が外れていれば点呼者の欄は全部空。
 * `offices` は登録 (ファイル・フォルダの名前) ごとに選んだ点呼の営業所 (空 = 選んでいない)。点呼者はその営業所の勤務割 (`~/utils/manager-roster`) から引く。
 * `office_id` は、登録ごとに選ぶ前の「この PC の営業所」。まだ選んでいない登録の点呼者にだけ使う
 */
export interface ManagerSetting { on: boolean, office_id: string, offices: Readonly<Record<string, string>> }

/** 時間帯の表を覚えていた頃の形: 時間帯ごとに「入れる」を覚えていた物 (配列) と、`{ on, slots }` */
type OldSetting = { on: boolean, employee_id?: string }[] | { on: boolean, slots: unknown[] }

/**
 * 覚えた点呼者の設定。時間帯の表を覚えていた頃の物からは「入れる」だけを引き継ぐ (営業所は空):
 * 配列は、人を選んでいた時間帯のどれかに「入れる」があれば `on`。`{ on, slots }` はその `on`
 */
export async function loadManagerSetting(): Promise<ManagerSetting> {
  const saved = await loadHandle<OldSetting | ManagerSetting>(MANAGER_KEY)
  if (Array.isArray(saved)) return { on: saved.some(s => 'employee_id' in s && s.on), office_id: '', offices: {} }
  return { on: saved?.on ?? false, office_id: saved && 'office_id' in saved ? saved.office_id : '', offices: saved && 'offices' in saved ? saved.offices : {} }
}
export const saveManagerSetting = ({ on, office_id, offices }: ManagerSetting) => saveHandle({ on, office_id, offices: { ...offices } }, MANAGER_KEY)

/** 名前の苗字 (空白の前。空白が無ければ全部) */
export const surname = (name: string) => name.trim().split(/\s+/)[0]!

// ---------------------------------------------------------------- Excel を読む

export interface TenkoBook {
  /** ファイル名 */
  name: string
  bytes: Uint8Array
  /** ブックの中の順 */
  sheets: { name: string, path: string }[]
  shared: string[]
}

export interface TenkoSheetRow {
  row: number
  /** A 列の文のまま */
  vehicle: string
  /** 照らす車番 */
  key: string
  driver: string
  status: string
}

export interface TenkoSheet {
  book: TenkoBook
  /** ブックの中の何番目か (0 始まり) */
  index: number
  name: string
  path: string
  company: string
  /** シートに書いてある日付 (A3)。日付でなければ null */
  date: string | null
  rows: TenkoSheetRow[]
}

const WORKBOOK = 'xl/workbook.xml'
const RELS = 'xl/_rels/workbook.xml.rels'
const SHARED = 'xl/sharedStrings.xml'
const CALC_CHAIN = 'xl/calcChain.xml'
const FIRST_ROW = 12

const attr = (tag: string, name: string) => unescapeXml(new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1] ?? '')
const unzipOnly = (bytes: Uint8Array, paths: readonly string[]) => unzipSync(bytes, { filter: f => paths.includes(f.name) })

/** ブックの目次だけを読む (シートは展開しない) */
export function openTenkoBook(name: string, bytes: Uint8Array): TenkoBook {
  const zip = unzipOnly(bytes, [WORKBOOK, RELS, SHARED])
  if (!zip[WORKBOOK] || !zip[RELS]) throw new Error('Excel のブックではありません')
  const targets = new Map([...strFromU8(zip[RELS]).matchAll(/<Relationship\s[^>]*>/g)].map(([r]) => {
    const target = attr(r, 'Target')
    return [attr(r, 'Id'), target.startsWith('/') ? target.slice(1) : `xl/${target}`]
  }))
  return {
    name,
    bytes,
    sheets: [...strFromU8(zip[WORKBOOK]).matchAll(/<sheet\s[^>]*>/g)]
      .map(([s]) => ({ name: attr(s, 'name'), path: targets.get(attr(s, 'r:id')) ?? '' })),
    shared: zip[SHARED] ? sharedStrings(strFromU8(zip[SHARED])) : [],
  }
}

/**
 * `date` (YYYY-MM-DD) のシートの名前の形。`YY.M.D`・`YY.MM.DD`・`YY.MMDD` を受け、前に会社の印、
 * 後ろに別のシートの印 (支店など) が付いてよい。名前は NFKC で揃えて空白を除いてから当てる
 */
function sheetNamePattern(date: string): RegExp {
  const [y, m, d] = date.split('-') as [string, string, string]
  return new RegExp(`^\\D*${y.slice(2)}\\.(0?${Number(m)}\\.0?${Number(d)}|${m}${d})(\\D.*)?$`)
}

/** 車番を照らす形に揃える (全角を半角に、ハイフンを除く)。どちらの側もこの後に数字を取り、先頭の 0 を落とす */
const flat = (s: string) => s.normalize('NFKC').replace(/[-‐-―−ー]/g, '')
const digits = (s: string, re: RegExp) => re.exec(flat(s).trim())?.[0].replace(/^0+(?=\d)/, '') ?? ''
/** Excel の A 列の車番 (先頭の数字)。数字で始まらなければ空 */
export const sheetVehicleKey = (a: string) => digits(a, /^\d+/)
/** デジタコの車両名の車番 (末尾の数字)。数字で終わらなければ空 */
export const dtakoVehicleKey = (name: string) => digits(name, /\d+$/)

/** Excel の日付の通し番号 → YYYY-MM-DD */
function serialDate(v: string): string | null {
  return /^\d{4,5}(\.\d+)?$/.test(v) ? new Date(Date.UTC(1899, 11, 30 + Math.floor(Number(v)))).toISOString().slice(0, 10) : null
}

/** その日のシートを、ブックの中の順に全部読む */
export function readTenkoSheets(book: TenkoBook, date: string): TenkoSheet[] {
  const re = sheetNamePattern(date)
  const hits = book.sheets.map((s, index) => ({ ...s, index })).filter(s => re.test(s.name.normalize('NFKC').replace(/\s/g, '')))
  const zip = unzipOnly(book.bytes, hits.map(s => s.path))
  return hits.filter(s => zip[s.path]).map((s) => {
    const xml = strFromU8(zip[s.path]!)
    const cell = (ref: string) => xlsxCellText(xml, book.shared, ref).trim()
    const rows = [...xml.matchAll(/<row r="(\d+)"/g)].map(m => Number(m[1])).filter(r => r >= FIRST_ROW)
      .map((row) => {
        const vehicle = cell(`A${row}`)
        return { row, vehicle, key: sheetVehicleKey(vehicle), driver: cell(`B${row}`), status: cell(`C${row}`) }
      })
    return { ...s, book, company: cell('A1'), date: serialDate(cell('A3')), rows: rows.filter(r => r.key) }
  })
}

// ---------------------------------------------------------------- 覚えた車番の並び (Excel を読まずに表を出す)

const VEHICLE_ORDER_KEY = 'tenko-sheet-vehicle-order'

/** 登録 1 つ (ファイルかフォルダ) から取り込んだ車番の並び。乗務員・運行状況は覚えない */
export interface VehicleMemory {
  /** 登録の名前 */
  source: string
  /** 取り込んだシートの日付 (YYYY-MM-DD) */
  date: string
  /** Excel の中身も覚えたか (前の版で取り込んだ物は並びだけのことがある) */
  hasExcel: boolean
  /** `keys` は行の順の車番。同じ車番の行が 2 つ以上あっても 1 つ (最初の行の所) */
  sheets: { book: string, company: string, name: string, keys: string[] }[]
}

/** 登録の全部をまとめて 1 つに覚えていた頃の形 */
interface OldVehicleOrder { date: string, excelAt?: string, sheets: VehicleMemory['sheets'] }

export async function loadVehicleMemory(): Promise<VehicleMemory[]> {
  const saved = await loadHandle<VehicleMemory[] | OldVehicleOrder | null>(VEHICLE_ORDER_KEY)
  if (!saved || Array.isArray(saved)) return saved ?? []
  return [...new Set(saved.sheets.map(s => s.book))].map(book =>
    ({ source: book, date: saved.date, hasExcel: !!saved.excelAt, sheets: saved.sheets.filter(s => s.book === book) }))
}

type SavedBook = Pick<TenkoBook, 'name' | 'bytes'>
/** 中身を登録の全部でまとめて置いていた頃の鍵 */
const OLD_BOOKS_KEY = 'tenko-sheet-remembered-books'
const booksKey = (source: string) => `${OLD_BOOKS_KEY}:${source}`

/** 登録 1 つの Excel の中身を置き換える (null なら消す)。まとめて置いていた頃の分からも除く */
async function saveBooks(source: string, books: SavedBook[] | null) {
  await saveHandle(books, booksKey(source))
  const old = await loadHandle<SavedBook[] | null>(OLD_BOOKS_KEY)
  if (old?.some(b => b.name === source)) await saveHandle(old.filter(b => b.name !== source), OLD_BOOKS_KEY)
}

/**
 * 登録 1 つの並びと、その Excel の中身を覚える (ほかの登録の分はそのまま)。
 * 中身は大きいので登録ごとに別の鍵に置き、写しを出すときだけ読む。入り切らなければ失敗し、並びは前のまま
 */
export async function rememberVehicles(now: readonly VehicleMemory[], add: Omit<VehicleMemory, 'hasExcel'>, books: readonly TenkoBook[]): Promise<VehicleMemory[]> {
  const names = new Set(add.sheets.map(s => s.book))
  await saveBooks(add.source, books.filter(b => names.has(b.name)).map(({ name, bytes }) => ({ name, bytes })))
  const next = [...now.filter(m => m.source !== add.source), { ...add, hasExcel: true }]
  await saveHandle(next, VEHICLE_ORDER_KEY)
  return next
}
export async function forgetVehicles(now: readonly VehicleMemory[], source: string): Promise<VehicleMemory[]> {
  const next = now.filter(m => m.source !== source)
  await saveHandle(next, VEHICLE_ORDER_KEY)
  await saveBooks(source, null)
  return next
}
export async function loadRememberedBooks(source: string): Promise<TenkoBook[]> {
  const saved = await loadHandle<SavedBook[] | null>(booksKey(source))
    ?? (await loadHandle<SavedBook[] | null>(OLD_BOOKS_KEY) ?? []).filter(b => b.name === source)
  return saved.map(b => openTenkoBook(b.name, b.bytes))
}

/** シートの車番の並び。シートの名前は、ほかの日にも使うので日付を除く (会社の印・支店などは残す) */
export const vehicleSheetsOf = (sheets: readonly TenkoSheet[]): VehicleMemory['sheets'] =>
  sheets.filter(s => s.rows.length).map(s => ({
    book: s.book.name,
    company: s.company,
    name: s.name.normalize('NFKC').replace(/\s/g, '').replace(/\d+\.[\d.]+/, ''),
    keys: [...new Set(s.rows.map(r => r.key))],
  }))

/** 覚えた並びを、表に出すシートの形にする (ファイルごと)。Excel の写しは作れない (中身が無い) */
export function sheetsOfMemory(memory: VehicleMemory): { book: TenkoBook, sheets: TenkoSheet[] }[] {
  const byBook = new Map<string, { book: TenkoBook, sheets: TenkoSheet[] }>()
  for (const [index, s] of memory.sheets.entries()) {
    const entry = byBook.get(s.book) ?? { book: { name: s.book, bytes: new Uint8Array(), sheets: [], shared: [] }, sheets: [] }
    byBook.set(s.book, entry)
    entry.sheets.push({
      book: entry.book, index, name: s.name, path: '', company: s.company, date: null,
      rows: s.keys.map((key, i) => ({ row: FIRST_ROW + i, vehicle: key, key, driver: '', status: '' })),
    })
  }
  return [...byBook.values()]
}

// ---------------------------------------------------------------- 電話と照らす

/** 着信・測定の時刻 (日本時間の HH:mm) */
export const callTime = (c: Pick<TimedEntry, 'started_at'>) => new Date(Date.parse(c.started_at) + 9 * 60 * 60_000).toISOString().slice(11, 16)

/** 照らすもの (電話・検知器の測定) の、使う欄 */
export interface TimedEntry {
  started_at: string
  /** 検知器の測定なら legacy・session。ほかは電話 */
  source: string
  /** 測定で検知したか (測定だけ) */
  alert?: boolean
  tenko_kinds?: PhoneCallTenkoKind[]
  /** `tenko_kinds` が、動態から自動で付けた印か (`~/utils/tenko-auto-kinds`) */
  tenko_auto?: boolean
  /** 住所は電話だけ */
  position?: { vehicle_name: string | null, address?: string | null } | null
  /** 点呼簿に載せる日付 (前の日・次の日へ移したとき)。無ければ着信・測定の日 */
  sheet_date?: string | null
  /** 手で選んだ車番。在れば、運行・位置より優先する */
  sheet_vehicle?: string | null
  /** 乗務員 (employees.id)。運行のデータの `driver_id` と照らす */
  employee_id?: string | null
}

/**
 * デジタコの運行の時刻 (`departure_at`・`return_at`) を本物の時刻 (ミリ秒) に直す。
 * 中身は日本時間の壁時計で、末尾に Z が付いているだけ (本物の UTC ではない) なので 9 時間引く。
 * 同じ扱い: ohishi-exp/rust-tenko-book-worker `crates/tenko-book/src/book.rs:464`
 */
export const dtakoWallClockMs = (iso: string): number => Date.parse(iso) - 9 * 3600_000

/**
 * 走っていない空の運行 (走行距離が 1 km 未満)。点呼簿の振り分けにも表示にも使わない。
 * カードを読み忘れた日から次に読んだ日までの、乗務員名の無い 0 km の運行が本番に在る (Refs ippoan/alc-app#1214)。
 * 距離が分からない (null) 物は空とみなさない
 */
export const isEmptyOperation = (o: Pick<DtakoOperation, 'total_distance'>) => o.total_distance != null && o.total_distance < 1

/**
 * その乗務員の、着信・測定の時刻 (`started_at`) が出発〜帰着の中に在る運行 (複数なら出発が一番遅い物)。
 * 乗務員・出発・帰着のどれかが分からない物と、空の運行 (`isEmptyOperation`) は当てない
 */
function operationOf(c: TimedEntry, operations: readonly DtakoOperation[]): DtakoOperation | undefined {
  const at = Date.parse(c.started_at)
  return operations
    .filter(o => c.employee_id && o.driver_id === c.employee_id && !isEmptyOperation(o) && o.departure_at && o.return_at
      && dtakoWallClockMs(o.departure_at) <= at && at <= dtakoWallClockMs(o.return_at))
    .sort((a, b) => dtakoWallClockMs(b.departure_at!) - dtakoWallClockMs(a.departure_at!))[0]
}

/** 出発の前・帰着の後の点呼を、その運行の物とみなす時間 */
const AROUND_MS = 2 * 3600_000

/** 位置の無い着信・測定の、出発の前・帰着の後 `AROUND_MS` 以内の、その乗務員の運行 (一番近い物)。日報だけで車が分かる人 (2 マンの 2 人目など) に使う */
function aroundOperationOf(c: TimedEntry, operations: readonly DtakoOperation[]): DtakoOperation | undefined {
  const at = Date.parse(c.started_at)
  const gap = (o: DtakoOperation) => Math.max(dtakoWallClockMs(o.departure_at!) - at, at - dtakoWallClockMs(o.return_at!))
  return operations
    .filter(o => c.employee_id && !c.position?.vehicle_name && o.driver_id === c.employee_id && !isEmptyOperation(o) && o.departure_at && o.return_at && gap(o) <= AROUND_MS)
    .sort((a, b) => gap(a) - gap(b))[0]
}

/** 電話・測定の時の車番: 手で選んだ車番が在ればそれ。無ければ、まず運行の車両、無ければ電話の前後のデジタコの位置の車両、それも無ければ直前・直後の運行の車両。どれも分からなければ空 */
export const vehicleKeyOf = (c: TimedEntry, operations: readonly DtakoOperation[]) =>
  c.sheet_vehicle || dtakoVehicleKey(operationOf(c, operations)?.vehicle_name ?? '') || dtakoVehicleKey(c.position?.vehicle_name ?? '') || dtakoVehicleKey(aroundOperationOf(c, operations)?.vehicle_name ?? '')

/** 終業＋次の始業の「次の運行」を探す範囲 (着信・測定の時刻から) */
const NEXT_OPERATION_MS = 12 * 3600_000

/**
 * その乗務員の、着信・測定の時刻より後に出発する運行のうち、出発が一番早い物 (`NEXT_OPERATION_MS` 以内)。
 * 乗務員・出発が分からない物と、空の運行 (`isEmptyOperation`) は当てない
 */
function nextOperationOf(c: TimedEntry, operations: readonly DtakoOperation[]): DtakoOperation | undefined {
  const at = Date.parse(c.started_at)
  return operations
    .filter(o => c.employee_id && o.driver_id === c.employee_id && !isEmptyOperation(o) && o.departure_at
      && at < dtakoWallClockMs(o.departure_at) && dtakoWallClockMs(o.departure_at) - at <= NEXT_OPERATION_MS)
    .sort((a, b) => dtakoWallClockMs(a.departure_at!) - dtakoWallClockMs(b.departure_at!))[0]
}

const isPostAndPre = (c: TimedEntry) => !!c.tenko_kinds?.includes('post') && !!c.tenko_kinds.includes('pre')

/**
 * 車番ごとの電話・測定 (早い順) と、どの行の車両にも当たらなかった物。
 * 手で選んだ車番 (`sheet_vehicle`) が在れば、その車の行に入れる。無ければ、
 * 行は、まずデジタコの運行のデータ (乗務員と出発〜帰着) の車両で決め、運行が無い・その車両の行が無いときは電話の前後のデジタコの位置の車両で決める。
 * 終業＋次の始業の 1 件は、その乗務員の次の運行 (`nextOperationOf`) が別の車両でその行が在れば、終業だけの写しを今の行に、
 * 始業だけの写しを次の運行の車両の行に入れる (車両を乗り換える前の測定。Refs ippoan/alc-app#1214)。写しの元の 1 件は `byKey` に入らない
 */
export function matchCalls<T extends TimedEntry>(sheets: readonly TenkoSheet[], calls: readonly T[], operations: readonly DtakoOperation[] = []): { byKey: Map<string, T[]>, rest: T[] } {
  const byKey = new Map<string, T[]>(sheets.flatMap(s => s.rows.map(r => [r.key, []])))
  const rest: T[] = []
  for (const c of [...calls].sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at))) {
    const byOperation = byKey.get(dtakoVehicleKey(operationOf(c, operations)?.vehicle_name ?? ''))
    const list = c.sheet_vehicle ? byKey.get(c.sheet_vehicle) ?? rest : byOperation ?? byKey.get(dtakoVehicleKey(c.position?.vehicle_name ?? '')) ?? byKey.get(vehicleKeyOf(c, operations)) ?? rest
    const next = isPostAndPre(c) && list !== rest ? byKey.get(dtakoVehicleKey(nextOperationOf(c, operations)?.vehicle_name ?? '')) : undefined
    if (next && next !== list) {
      list.push({ ...c, tenko_kinds: c.tenko_kinds!.filter(k => k !== 'pre') })
      next.push({ ...c, tenko_kinds: ['pre'] })
    }
    else {
      list.push(c)
    }
  }
  return { byKey, rest }
}

/**
 * 点呼簿の日付 `date` (日本時間の 1 日) に出発〜帰着が少しでも重なる運行を、車番 (`dtakoVehicleKey`) ごとに出発の早い順で返す。
 * 帰着が分からない物は出発の時刻だけで見る。出発が分からない物・車両が分からない物・空の運行 (`isEmptyOperation`) は出さない
 */
export function operationsOfDay(operations: readonly DtakoOperation[], date: string): Map<string, DtakoOperation[]> {
  const start = Date.parse(jstDateStartIso(date))
  const end = Date.parse(jstDateStartIso(shiftJstDate(date, 1)))
  const byKey = new Map<string, DtakoOperation[]>()
  const sorted = operations.filter(o => o.departure_at && !isEmptyOperation(o)).sort((a, b) => dtakoWallClockMs(a.departure_at!) - dtakoWallClockMs(b.departure_at!))
  for (const o of sorted) {
    const from = dtakoWallClockMs(o.departure_at!)
    const to = o.return_at ? dtakoWallClockMs(o.return_at) : from
    const key = dtakoVehicleKey(o.vehicle_name ?? '')
    if (!key || from >= end || to < start) continue
    byKey.set(key, [...byKey.get(key) ?? [], o])
  }
  return byKey
}

// ---------------------------------------------------------------- 動態 (位置のログ)

/** 同じ状態 (`AllState`) が続いた区間。`from`・`to` は本物の時刻 (ISO) */
export interface VehicleStateRun {
  state: string
  from: string
  to: string
}

/** 動態を時刻の早い順に */
const byTime = (logs: readonly DtakoVehicleLog[]) => [...logs].sort((a, b) => Date.parse(a.DataDateTime) - Date.parse(b.DataDateTime))

/**
 * 動態を時刻順に並べ、同じ状態が続く区間にまとめる。区間は最初の点の時刻〜次の別の状態の点の時刻
 * (最後の区間は最後の点の時刻まで)。`DataDateTime` は本物の時刻なので、運行の壁時計のような直しはしない
 */
export function vehicleStateRuns(logs: readonly DtakoVehicleLog[]): VehicleStateRun[] {
  const runs: VehicleStateRun[] = []
  for (const l of byTime(logs)) {
    const last = runs.at(-1)
    if (last) last.to = l.DataDateTime
    if (last?.state !== l.AllState) runs.push({ state: l.AllState, from: l.DataDateTime, to: l.DataDateTime })
  }
  return runs
}

/**
 * 車番の下に出す動態の行の種類: `span` は動態で取れている範囲 (1 行目)、`start`・`end` は運行開始・運行終了の点、
 * `break` は休憩、`rest` は休息 (画面は種類で色を変える)
 */
export type VehicleStateLineKind = 'span' | 'start' | 'end' | 'break' | 'rest'

/** 車番の下に出す動態の 1 行。`span` の `text` は範囲 (`HH:mm〜HH:mm`) だけ (画面が札「動態」を付ける) */
export interface VehicleStateLine {
  text: string
  kind: VehicleStateLineKind
}

const OFF_DUTY = '運行外'
const hhmm = (iso: string) => callTime({ started_at: iso })

/** 動態の状態 → 車番の下の行の種類 (行にしない状態は無い) */
const LINE_KIND: Readonly<Record<string, Exclude<VehicleStateLineKind, 'span'>>> = { 運行開始: 'start', 運行終了: 'end', 休憩: 'break', 休息: 'rest' }
/** 同じ時刻の行の順: 運行終了 → 運行開始 → 休憩・休息 */
const KIND_ORDER: Readonly<Record<Exclude<VehicleStateLineKind, 'span'>, number>> = { end: 0, start: 1, break: 2, rest: 2 }

/**
 * 車番の下に出す動態の行: 1 行目に動態で取れている範囲 (運行外でない最初の点〜最後の点。運行外しか無ければ出さない)、
 * 続けて運行開始・運行終了の点 (同じ状態が続いたら最初の 1 点) と休息・休憩の区間を全部、時刻順に
 * (同じ時刻なら 運行終了 → 運行開始 → 休憩・休息)
 */
export function vehicleStateLines(logs: readonly DtakoVehicleLog[]): VehicleStateLine[] {
  const onDuty = byTime(logs).filter(l => l.AllState !== OFF_DUTY)
  const span: VehicleStateLine[] = onDuty.length
    ? [{ text: `${hhmm(onDuty[0]!.DataDateTime)}〜${hhmm(onDuty.at(-1)!.DataDateTime)}`, kind: 'span' }]
    : []
  const marks = vehicleStateRuns(logs).flatMap((r) => {
    const kind = LINE_KIND[r.state]
    if (!kind) return []
    const text = kind === 'start' || kind === 'end' ? `${r.state} ${hhmm(r.from)}` : `${r.state} ${hhmm(r.from)}〜${hhmm(r.to)}`
    return [{ at: Date.parse(r.from), line: { text, kind } }]
  })
  marks.sort((a, b) => a.at - b.at || KIND_ORDER[a.line.kind] - KIND_ORDER[b.line.kind])
  return [...span, ...marks.map(m => m.line)]
}

/** 動態の乗務員の名前 (乗った順。社員番号は除く) */
export const vehicleDrivers = (logs: readonly DtakoVehicleLog[]): string[] =>
  [...new Set(byTime(logs).map(l => (l.DriverName ?? '').replace(/^\(\d*\)/, '').trim()).filter(Boolean))]

/** 動態の緯度・経度 (度分の整数。`32156675` = 32 度 15.6675 分) を十進度に。0 は位置なし (null)。alc-tenko-worker の `degrees` と同じ */
export function dtakoDegrees(v: number): number | null {
  const deg = Math.trunc(v / 1e6)
  return v ? deg + (v - deg * 1e6) / 1e4 / 60 : null
}

/** 動態を、位置の窓 (`PositionTrack`) の点に (時刻順) */
export const vehicleLogPoints = (logs: readonly DtakoVehicleLog[]): PhoneCallPoint[] => byTime(logs).map(l => ({
  at: l.DataDateTime,
  latitude: dtakoDegrees(l.GPSLatitude),
  longitude: dtakoDegrees(l.GPSLongitude),
  address: `${l.AddressDispP ?? ''}${l.AddressDispC ?? ''}` || null,
  speed: l.Speed === '' ? 0 : l.Speed,
  state: l.AllState || null,
  vehicle_name: l.VehicleName,
}))

/**
 * 点呼簿の行の車番 (`sheetVehicleKey`) の、デジタコの車の CD。
 * その日の運行の `vehicle_cd` が在ればそれ (補助番号つきの車でも正しい)、無ければ全車の現在地で車番が一致する車が 1 台だけのときその CD。
 * どちらでも決まらなければ null (動態は出さない)
 */
export function vehicleCdOf(dayOperations: readonly DtakoOperation[] | undefined, key: string, current: readonly DtakoCurrentVehicle[]): string | null {
  const fromOperation = dayOperations?.find(o => o.vehicle_cd)?.vehicle_cd
  if (fromOperation) return fromOperation
  const hits = current.filter(v => dtakoVehicleKey(v.VehicleName) === key)
  return hits.length === 1 ? String(hits[0]!.VehicleCD) : null
}

/** `items` を `limit` 本ずつ同時に `fn` へ通す (結果は `items` の順) */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const i = next++
      results[i] = await fn(items[i]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

export const callsOfKind = <T extends TimedEntry>(calls: readonly T[], kind: PhoneCallTenkoKind) => calls.filter(c => c.tenko_kinds?.includes(kind))

/** 着信・測定の日 (日本時間 `YYYY-MM-DD`) */
export const entryDate = (c: Pick<TimedEntry, 'started_at'>) => jstTodayDate(new Date(c.started_at))
/** 電話・測定を載せる点呼簿の日付 (移していなければ着信・測定の日) */
export const sheetDateOf = (c: Pick<TimedEntry, 'started_at' | 'sheet_date'>) => c.sheet_date || entryDate(c)

/** 電話・測定の場所の名前 (測定は住所が無いので空) */
export const entryPlace = (c: TimedEntry, byPrefecture: readonly string[]) => isMeasure(c) ? '' : placeName(c.position?.address, byPrefecture)

// ---------------------------------------------------------------- 時刻を入れた写し

/**
 * 点呼ごとの欄 (様式の列)。`checks` は ✓ を入れる欄 (免許証・車検証は始業だけ、確認事項は 3 つとも)。中間には対面①電話②の欄が無い。
 */
interface KindColumns {
  time: string, place: string, method?: string, checks: string[], detector: string, drunk: string
  /** 点呼者 */
  manager: string
  /** 複数あれば 1 つ目 (一番早い物) だけを入れる */
  firstOnly?: boolean
}
const COLUMNS: [PhoneCallTenkoKind, KindColumns][] = [
  ['pre', { time: 'D', place: 'E', method: 'F', checks: ['G', 'H', 'K'], detector: 'I', drunk: 'J', manager: 'L' }],
  ['mid', { time: 'M', place: 'N', checks: ['Q'], detector: 'O', drunk: 'P', manager: 'R', firstOnly: true }],
  ['post', { time: 'S', place: 'T', method: 'U', checks: ['X'], detector: 'V', drunk: 'W', manager: 'Y' }],
]

/** 検知器 (旧・新) の測定の場所の欄 (測定には住所が無い) */
const MEASURE_PLACE = 'S'

/** 丸を付ける選択肢 1 つ (`label` は欄の文の中の字。「1」「2」「有」「無」) */
interface Circle { ref: string, label: string }

/**
 * 1 行・1 つの点呼の欄。時刻・場所 (電話の市区町村・測定の「S」。1 つの点呼に両方が在ることは無い)・✓ は文字で、選択肢は丸で入れる。
 * 対面①電話② は電話があれば 2、測定だけなら 1。免許証・車検証・確認事項は点呼があれば ✓。
 * 検知器使用・酒気帯びは点呼があれば「有」、酒気帯びは測定で検知したときだけ「有」で、ほかは「無」
 * (電話は検知器を使い、検知しなかったとして扱う)
 */
function rowEdits(row: number, cols: KindColumns, list: readonly TimedEntry[], byPrefecture: readonly string[], managerOf: (startedAt: string) => string) {
  const measures = list.filter(c => isMeasure(c))
  const phones = list.filter(c => !isMeasure(c))
  const cells: (readonly [string, string])[] = [
    [`${cols.time}${row}`, list.map(callTime).join('・')],
    [`${cols.place}${row}`, [...new Set(list.map(c => isMeasure(c) ? MEASURE_PLACE : entryPlace(c, byPrefecture)).filter(Boolean))].join('・')],
    ...cols.checks.map(col => [`${col}${row}`, list.length ? '✓' : ''] as const),
    // 点呼者は 1 つ目の点呼の時刻に当たる運行管理者
    [`${cols.manager}${row}`, list.length ? managerOf(list[0]!.started_at) : ''],
  ]
  const circles: Circle[] = []
  const method = phones.length ? '2' : measures.length ? '1' : ''
  if (cols.method && method) circles.push({ ref: `${cols.method}${row}`, label: method })
  if (list.length) {
    circles.push({ ref: `${cols.detector}${row}`, label: '有' })
    circles.push({ ref: `${cols.drunk}${row}`, label: measures.some(c => c.alert) ? '有' : '無' })
  }
  return { cells: cells.filter(([, text]) => text), circles }
}

const EMU_PX = 9525
const EMU_PT = 12700
/** 既定の文字 (游ゴシック 11) の、列の幅 1 の px */
const COLUMN_UNIT_PX = 8
/** 選択肢の欄の文字 (9pt) の全角 1 字の px。半角はその半分 */
const CHOICE_FONT_PX = 12
const charPx = (ch: string) => /[\x20-\x7e]/.test(ch) ? CHOICE_FONT_PX / 2 : CHOICE_FONT_PX

const numAttr = (tag: string | undefined, name: string) => Number(tag && attr(tag, name))
function columnPx(xml: string, col: number): number {
  const tag = [...xml.matchAll(/<col\s[^>]*>/g)].map(m => m[0]).find(t => numAttr(t, 'min') <= col && col <= numAttr(t, 'max'))
  return (numAttr(tag, 'width') || numAttr(/<sheetFormatPr\b[^>]*>/.exec(xml)?.[0], 'defaultColWidth') || 9) * COLUMN_UNIT_PX
}
function rowPx(xml: string, row: number): number {
  const pt = numAttr(new RegExp(`<row r="${row}"[^>]*>`).exec(xml)?.[0], 'ht') || numAttr(/<sheetFormatPr\b[^>]*>/.exec(xml)?.[0], 'defaultRowHeight') || 13.5
  return pt * EMU_PT / EMU_PX
}

/**
 * 選択肢の字に重ねる楕円 (位置は欄の文から測る。中央揃えの文として、字の幅は全角・半角の 2 通りで見積もる)。
 * 欄の文にその字が在ること
 */
function ellipseAnchor(xml: string, text: string, { ref, label }: Circle, id: number): string {
  const at = text.indexOf(label)
  const width = (s: string) => [...s].reduce((n, ch) => n + charPx(ch), 0)
  const col = colOf(ref)
  const row = Number(/\d+$/.exec(ref)![0])
  const [cellW, cellH] = [columnPx(xml, col), rowPx(xml, row)]
  const w = charPx(label) + 6
  const h = Math.min(CHOICE_FONT_PX + 4, cellH)
  const center = cellW / 2 - width(text) / 2 + width(text.slice(0, at)) + charPx(label) / 2
  const x = Math.round(Math.max(0, center - w / 2) * EMU_PX)
  const y = Math.round((cellH - h) / 2 * EMU_PX)
  const [cx, cy] = [Math.round(w * EMU_PX), Math.round(h * EMU_PX)]
  const point = (tag: string, dx: number, dy: number) =>
    `<xdr:${tag}><xdr:col>${col - 1}</xdr:col><xdr:colOff>${x + dx}</xdr:colOff><xdr:row>${row - 1}</xdr:row><xdr:rowOff>${y + dy}</xdr:rowOff></xdr:${tag}>`
  return `<xdr:twoCellAnchor editAs="oneCell">${point('from', 0, 0)}${point('to', cx, cy)}`
    + `<xdr:sp macro="" textlink=""><xdr:nvSpPr><xdr:cNvPr id="${id}" name="丸 ${id}"/><xdr:cNvSpPr/></xdr:nvSpPr>`
    + `<xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom>`
    + '<a:noFill/><a:ln w="9525"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln></xdr:spPr></xdr:sp><xdr:clientData/></xdr:twoCellAnchor>'
}

const DRAWING_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing'
const CONTENT_TYPES = '[Content_Types].xml'
const relsPath = (path: string) => path.replace(/([^/]+)$/, '_rels/$1.rels')
/** シートの rels の Target (シートの置き場からの相対か、/ で始まる絶対) → zip の中の場所 */
function resolvePart(from: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1)
  const parts = from.split('/').slice(0, -1)
  for (const p of target.split('/')) {
    if (p === '..') parts.pop()
    else parts.push(p)
  }
  return parts.join('/')
}

/** シートの図形の置き場。無ければ作る (rels・シートの `<drawing>`・Content_Types も足す) */
function drawingOf(zip: Record<string, Uint8Array>, sheetPath: string): string {
  const rels = relsPath(sheetPath)
  const relsXml = zip[rels] ? strFromU8(zip[rels]) : ''
  const rel = [...relsXml.matchAll(/<Relationship\s[^>]*>/g)].map(m => m[0]).find(r => attr(r, 'Type') === DRAWING_TYPE)
  if (rel) return resolvePart(sheetPath, attr(rel, 'Target'))
  const n = Math.max(0, ...Object.keys(zip).map(k => Number(/^xl\/drawings\/drawing(\d+)\.xml$/.exec(k)?.[1] ?? 0))) + 1
  const path = `xl/drawings/drawing${n}.xml`
  const id = 'rIdTenkoCircles'
  const relTag = `<Relationship Id="${id}" Type="${DRAWING_TYPE}" Target="../drawings/drawing${n}.xml"/>`
  zip[rels] = strToU8(relsXml ? relsXml.replace('</Relationships>', `${relTag}</Relationships>`)
    : `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relTag}</Relationships>`)
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  zip[sheetPath] = strToU8(strFromU8(zip[sheetPath]!)
    .replace(/<worksheet\b[^>]*>/, tag => tag.includes('xmlns:r=') ? tag : tag.replace(/>$/, ` xmlns:r="${R}">`))
    .replace(/<(?:legacyDrawing|legacyDrawingHF|drawingHF|picture|oleObjects|controls|webPublishItems|tableParts|extLst)\b|<\/worksheet>/,
      m => `<drawing r:id="${id}"/>${m}`))
  zip[path] = strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"></xdr:wsDr>')
  zip[CONTENT_TYPES] = strToU8(strFromU8(zip[CONTENT_TYPES]!).replace('</Types>',
    `<Override PartName="/${path}" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/></Types>`))
  return path
}

/** シートの選択肢に丸を重ねる (`xml` は文字を入れた後のシート) */
function addCircles(zip: Record<string, Uint8Array>, sheetPath: string, xml: string, shared: string[], circles: readonly Circle[]) {
  // 欄の文に字が無ければ (手で書き換えてあるなど) 付けない
  const placed = circles.map(c => ({ c, text: xlsxCellText(xml, shared, c.ref) })).filter(p => p.text.includes(p.c.label))
  if (!placed.length) return
  const path = drawingOf(zip, sheetPath)
  const drawing = strFromU8(zip[path]!)
  let id = Math.max(0, ...[...drawing.matchAll(/<xdr:cNvPr\b[^>]*?\sid="(\d+)"/g)].map(m => Number(m[1])))
  const anchors = placed.map(({ c, text }) => ellipseAnchor(xml, text, c, ++id)).join('')
  zip[path] = strToU8(drawing.replace('</xdr:wsDr>', `${anchors}</xdr:wsDr>`))
}

// ---------------------------------------------------------------- 運行ごとの行 (行の挿入)

/**
 * 1 台の電話・測定 (早い順) を運行ごとに分ける。1 つの運行の中は 始業 → 中間 → 終業 の順で、それを崩す印が来たらそこから次の運行。
 * - 終業の後に中間か始業が来た (例: 始業 00:53 → 終業 02:15 → 中間 10:29 は [始業, 終業] と [中間])
 * - 中間か始業が既にあるのに始業が来た (中間 → 始業、始業 → 始業)
 * ただし 2 マン (運行が終わる前に、別の乗務員が始業した) は車両ごとに 1 行のままにし、始業を 2 人分並べる (点呼簿は車両ごと。Refs ippoan/alc-app#1214)。
 * 印の無い物 (と skip) は区切りに使わず、今の運行に入れる。例: 終業 00:56 → 始業 06:28 → 中間 は [終業 00:56] と [始業 06:28, 中間]
 * 終業と始業の両方の印が付いた 1 件 (終業の測定をそのまま次の始業にも使う) は、終業だけの写しでその運行を終え、始業だけの写しで次の運行を始める
 */
export function splitOperations<T extends TimedEntry>(list: readonly T[]): T[][] {
  const groups: T[][] = [[]]
  let ended = false
  let started = false
  /** 今の運行で始業した乗務員 (分からなければ空) */
  let crew: string[] = []
  const next = () => {
    groups.push([])
    ended = false
    started = false
    crew = []
  }
  for (const c of list) {
    const kinds = c.tenko_kinds ?? []
    if (kinds.includes('pre') && kinds.includes('post')) {
      groups.at(-1)!.push({ ...c, tenko_kinds: kinds.filter(k => k !== 'pre') })
      next()
      groups.at(-1)!.push({ ...c, tenko_kinds: ['pre'] })
      started = true
      crew = [c.employee_id ?? '']
      continue
    }
    const pre = kinds.includes('pre')
    const mid = kinds.includes('mid')
    const joins = pre && !!c.employee_id && crew.length > 0 && !crew.includes('') && !crew.includes(c.employee_id)
    if ((ended && (pre || mid)) || (started && pre && !joins)) next()
    if (pre) crew.push(c.employee_id ?? '')
    groups.at(-1)!.push(c)
    if (pre || mid) started = true
    if (kinds.includes('post')) ended = true
  }
  return groups
}

/**
 * 運行ごとの行の 1 つ。`row` はシートの行 (挿入する行なら、すぐ上に挿入する元の行)、`inserted` は挿入する行なら元の行の下の何番目か (1 始まり。元の行は 0)
 */
export interface OperationRow<T> { row: TenkoSheetRow, list: T[], inserted: number }

/**
 * シートの行ごとの電話・測定 (画面と Excel の写しで同じ分け方)。同じ車番の行に、上の行から運行を 1 つずつ入れ、運行の無い行は空。
 * 行より運行が多ければ、その車番の最後の行のすぐ下に行を挿入して 1 つずつ入れる (Excel の写しでは行を挿入し、画面でも別の行に出す)。
 * 並びはシートの行の順で、挿入する行は元の行のすぐ後。終業＋次の始業の 1 件は、印を 1 つに絞った写しで 2 つの行に出る
 */
export function rowOperations<T extends TimedEntry>(rows: readonly TenkoSheetRow[], byKey: ReadonlyMap<string, readonly T[]>): OperationRow<T>[] {
  const byVehicle = new Map<string, TenkoSheetRow[]>()
  for (const r of rows) byVehicle.set(r.key, [...byVehicle.get(r.key) ?? [], r])
  const groups = new Map([...byVehicle.keys()].map(key => [key, splitOperations(byKey.get(key) ?? [])]))
  return rows.flatMap((r) => {
    const same = byVehicle.get(r.key)!
    const mine = groups.get(r.key)!
    const i = same.indexOf(r)
    const extra = i === same.length - 1 ? mine.slice(same.length) : []
    return [{ row: r, list: mine[i] ?? [], inserted: 0 }, ...extra.map((list, n) => ({ row: r, list, inserted: n + 1 }))]
  })
}

/** 写しの 1 行 (`row` は挿入した後の行の番号) と、そこに入れる電話・測定 */
interface PlannedRow { row: number, list: TimedEntry[] }

/** 写しの行に運行を割り当てる (`rowOperations`)。`inserts` は元の行の番号 → その下に挿入する行の数 */
function planRows(sheet: TenkoSheet, byKey: ReadonlyMap<string, TimedEntry[]>): { rows: PlannedRow[], inserts: Map<number, number> } {
  const planned = rowOperations(sheet.rows, byKey)
  const inserts = new Map(planned.filter(p => p.inserted).map(p => [p.row.row, p.inserted]))
  const moved = rowMover(inserts)
  return { rows: planned.map(p => ({ row: moved(p.row.row) + p.inserted, list: p.list })), inserts }
}

/** 挿入した後の行の番号 (1 始まり)。挿入した行より下の行が、その数だけ下がる */
const rowMover = (inserts: ReadonlyMap<number, number>) => (row: number) =>
  row + [...inserts].reduce((n, [after, count]) => after < row ? n + count : n, 0)

/** 番地・範囲の文 (`A70`・`$A$1:$Y$71`・空白区切り) の行を動かす */
const moveRefs = (text: string, move: (row: number) => number) =>
  text.replace(/(\$?[A-Z]{1,3}\$?)(\d+)/g, (_, col: string, row: string) => `${col}${move(Number(row))}`)

const MAX_COLUMN = colOf('Y')

/** シートの行を挿入する。下の行の番地・結合・選択・改ページを動かし、元の行の A〜Y を写す (運行状況は空ける) */
function insertSheetRows(xml: string, inserts: ReadonlyMap<number, number>, move: (row: number) => number): string {
  const [head, data, tail] = xml.split(/(?=<sheetData)|(?<=<\/sheetData>)/) as [string, string, string]
  const outside = (s: string) => s
    .replace(/\s(ref|sqref|activeCell|topLeftCell)="([^"]*)"/g, (_, name: string, v: string) => ` ${name}="${moveRefs(v, move)}"`)
    .replace(/<rowBreaks\b[\s\S]*?<\/rowBreaks>/, breaks => breaks.replace(/(<brk\b[^>]*?\sid=")(\d+)/g, (_, tag: string, row: string) => `${tag}${move(Number(row))}`))
  const rowXml = (row: number) => new RegExp(`<row r="${row}"(?:\\s[^>]*)?(?:/>|>[\\s\\S]*?</row>)`).exec(data)![0]
  const copies = new Map([...inserts].map(([after, count]) => {
    // 運行状況は書式だけを残して空ける
    const source = rowXml(after).replace(/<c r="([A-Z]+)\d+"(?:\s[^>]*?)?(?:\/>|>[\s\S]*?<\/c>)/g, (cell, col: string) =>
      colOf(col) > MAX_COLUMN ? '' : col === 'C' ? `<c r="C0"${[...cell.matchAll(/\ss="\d+"/g)].map(m => m[0]).join('')}/>` : cell)
    return [after, Array.from({ length: count }, (_, i) => source.replace(/(<row r="|<c r="[A-Z]+)\d+/g, `$1${move(after) + i + 1}`)).join('')] as const
  }))
  const moved = data.replace(/<row r="(\d+)"(?:\s[^>]*)?(?:\/>|>[\s\S]*?<\/row>)/g, (row, n: string) =>
    row.replace(/(<row r="|<c r="[A-Z]+)\d+/g, `$1${move(Number(n))}`) + (copies.get(Number(n)) ?? ''))
  return outside(head) + moved + outside(tail)
}

/** 図形の置き場 (drawing・vml) の行を動かす。番号は 0 始まり */
function moveAnchors(xml: string, move: (row: number) => number): string {
  const zero = (row: number) => move(row + 1) - 1
  return xml
    .replace(/(<xdr:row>)(\d+)(<\/xdr:row>)/g, (_, a: string, row: string, b: string) => `${a}${zero(Number(row))}${b}`)
    .replace(/(<x:Row>)(\d+)(<\/x:Row>)/g, (_, a: string, row: string, b: string) => `${a}${zero(Number(row))}${b}`)
    .replace(/(<x:Anchor>)([^<]*)(<\/x:Anchor>)/g, (_, a: string, v: string, b: string) =>
      a + v.split(',').map((n, i) => i === 2 || i === 6 ? n.replace(/\d+/, d => String(zero(Number(d)))) : n).join(',') + b)
}

/** 行を挿入したシートに結ぶ図形・名前 (印刷の範囲)・計算の順の記録を直す */
function moveSheetParts(zip: Record<string, Uint8Array>, sheet: TenkoSheet, move: (row: number) => number) {
  const rels = zip[relsPath(sheet.path)]
  for (const [rel] of rels ? strFromU8(rels).matchAll(/<Relationship\s[^>]*>/g) : []) {
    if (!/\/(?:drawing|vmlDrawing)$/.test(attr(rel, 'Type'))) continue
    const part = resolvePart(sheet.path, attr(rel, 'Target'))
    if (zip[part]) zip[part] = strToU8(moveAnchors(strFromU8(zip[part]), move))
  }
  const name = sheet.name.replace(/'/g, '\'\'')
  zip[WORKBOOK] = strToU8(strFromU8(zip[WORKBOOK]!).replace(/(<definedName\b[^>]*>)([^<]*)(<\/definedName>)/g, (all, open: string, body: string, close: string) =>
    unescapeXml(body).includes(`'${name}'!`) || unescapeXml(body).startsWith(`${name}!`) ? open + moveRefs(body, move) + close : all))
  // 計算の順の記録は番地で持つので、行を動かしたら捨てる (Excel が開くときに作り直す)
  delete zip[CALC_CHAIN]
  zip[RELS] = strToU8(strFromU8(zip[RELS]!).replace(/<Relationship\s[^>]*calcChain[^>]*>/g, ''))
  zip[CONTENT_TYPES] = strToU8(strFromU8(zip[CONTENT_TYPES]!).replace(/<Override\s[^>]*calcChain[^>]*>/g, ''))
}

/**
 * 1 冊の写しに、その日のシート全部の時刻・場所・✓ と選択肢の丸を入れる。1 台の運行が行より多ければ行を挿入する (`planRows`)。入れる欄だけを置き換え (丸は図形を足し)、書式・ほかのセル・
 * 図形・印刷の設定はそのまま残す。開いたときに、入れた最初のシートが出るようにする。入れる物が 1 つも無ければ null。
 * `managerOf` は点呼 (着信・測定の時刻) の点呼者を返す (既定は空 = 点呼者を入れない)
 */
export function fillTenkoBook(
  book: TenkoBook, sheets: readonly TenkoSheet[], byKey: ReadonlyMap<string, TimedEntry[]>, byPrefecture: readonly string[] = [],
  managerOf: (startedAt: string) => string = () => '',
): Uint8Array | null {
  const edits = sheets.map((sheet) => {
    const { rows, inserts } = planRows(sheet, byKey)
    const parts = rows.flatMap(r => COLUMNS.map(([kind, cols]) => {
      const list = callsOfKind(r.list, kind)
      return rowEdits(r.row, cols, cols.firstOnly ? list.slice(0, 1) : list, byPrefecture, managerOf)
    }))
    return { sheet, inserts, cells: parts.flatMap(p => p.cells), circles: parts.flatMap(p => p.circles) }
  }).filter(e => e.cells.length || e.circles.length)
  const first = edits[0]?.sheet
  if (!first) return null
  const zip = unzipSync(book.bytes)
  for (const { sheet, inserts, cells, circles } of edits) {
    let before = strFromU8(zip[sheet.path]!)
    if (inserts.size) {
      const move = rowMover(inserts)
      before = insertSheetRows(before, inserts, move)
      moveSheetParts(zip, sheet, move)
    }
    const xml = cells.reduce((x, [ref, text]) => setXlsxCell(x, ref, text), before)
    zip[sheet.path] = strToU8(xml)
    addCircles(zip, sheet.path, xml, book.shared, circles)
  }
  zip[WORKBOOK] = strToU8(strFromU8(zip[WORKBOOK]!).replace(/<workbookView\b[^>]*?(?=\/?>)/, tag =>
    `${tag.replace(/\sactiveTab="\d+"/, '')} activeTab="${first.index}"`))
  // 選んだままのシートが 2 枚あると、Excel は両方を同時に書き換える状態で開く
  for (const { path } of book.sheets) {
    const xml = zip[path] && strFromU8(zip[path])
    if (!xml) continue
    const off = xml.replace(/(<sheetView\b[^>]*?)\stabSelected="(?:1|true)"/g, '$1')
    const next = path === first.path ? off.replace(/<sheetView\b/, '$& tabSelected="1"') : off
    if (next !== xml) zip[path] = strToU8(next)
  }
  return zipSync(zip, { level: 6 })
}

/** 写しのファイル名 */
export const filledBookName = (book: TenkoBook, date: string) => `${book.name.replace(/\.xlsx$/i, '')}_${date}.xlsx`
