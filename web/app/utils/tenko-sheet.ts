import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import type { PhoneCallTenkoKind } from '~/types'
import { allowConfigDir, loadHandle, orNullIfAborted, pickConfigDir, saveHandle, type ConfigDir, type PermissionHandle } from '~/utils/it-server-config'
import { setXlsxCell, sharedStrings, unescapeXml, xlsxCellText } from '~/utils/tenko-forms'

/**
 * 社内の点呼記録簿 (Excel。1 日 1 シート) を読み、行の車両と電話の車両を照らす (運行管理者の画面の「点呼簿 (Excel)」)。
 *
 * - **元の Excel には書かない。** 時刻を入れるのは写しで、ブラウザのダウンロードに出す。中身はサーバーに送らない
 * - ファイルとフォルダを複数登録でき、場所は IndexedDB に覚える (読み取りの許可だけを求める)
 * - 電話のほかに検知器の測定 (`~/utils/measure-rows`) の時刻も同じ列に入れる。アルコールの値は Excel に入れない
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
 * 登録の全部を読み直す。`errors[i]` は i 番目の登録で読めなかった物の理由 (ほかは進める)。
 * 許可の確認はボタンを押した直後にしか出せないので、押したら最初に呼ぶ。
 */
export async function readSources(sources: readonly TenkoSource[]): Promise<{ books: TenkoBook[], errors: string[][] }> {
  const denied = await Promise.all(sources.map(s =>
    allowConfigDir(s, 'read').then(ok => ok ? null : '読み取りが許可されませんでした', reasonOf)))
  const books: TenkoBook[] = []
  const seen: FileSystemFileHandle[] = []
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
        if (await hasEntry(seen, file)) continue
        seen.push(file)
        try {
          books.push(openTenkoBook(file.name, new Uint8Array(await (await file.getFile()).arrayBuffer())))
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
  return { books, errors }
}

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

// ---------------------------------------------------------------- 電話と照らす

/** 着信・測定の時刻 (日本時間の HH:mm) */
export const callTime = (c: Pick<TimedEntry, 'started_at'>) => new Date(Date.parse(c.started_at) + 9 * 60 * 60_000).toISOString().slice(11, 16)

/** 照らすもの (電話・検知器の測定) の、使う欄 */
export interface TimedEntry {
  started_at: string
  tenko_kinds?: PhoneCallTenkoKind[]
  position?: { vehicle_name: string | null } | null
}

/** 車番ごとの電話・測定 (早い順) と、どの行の車両にも当たらなかった物 */
export function matchCalls<T extends TimedEntry>(sheets: readonly TenkoSheet[], calls: readonly T[]): { byKey: Map<string, T[]>, rest: T[] } {
  const byKey = new Map<string, T[]>(sheets.flatMap(s => s.rows.map(r => [r.key, []])))
  const rest: T[] = []
  for (const c of [...calls].sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at))) {
    (byKey.get(dtakoVehicleKey(c.position?.vehicle_name ?? '')) ?? rest).push(c)
  }
  return { byKey, rest }
}

export const callsOfKind = <T extends TimedEntry>(calls: readonly T[], kind: PhoneCallTenkoKind) => calls.filter(c => c.tenko_kinds?.includes(kind))

// ---------------------------------------------------------------- 時刻を入れた写し

/** 時刻を入れる列 */
const TIME_COLUMNS: [PhoneCallTenkoKind, string][] = [['pre', 'D'], ['mid', 'M'], ['post', 'S']]

/**
 * 1 冊の写しに、その日のシート全部の時刻を入れる。時刻の付いた欄だけを置き換え、書式・ほかのセル・図形・印刷の設定は
 * そのまま残す。開いたときに、時刻を入れた最初のシートが出るようにする。入れる時刻が 1 つも無ければ null
 */
export function fillTenkoBook(book: TenkoBook, sheets: readonly TenkoSheet[], byKey: ReadonlyMap<string, TimedEntry[]>): Uint8Array | null {
  const edits = sheets.map(s => ({
    sheet: s,
    cells: s.rows.flatMap(r => TIME_COLUMNS.map(([kind, col]) =>
      [`${col}${r.row}`, callsOfKind(byKey.get(r.key) ?? [], kind).map(callTime).join('・')] as const)).filter(([, text]) => text),
  })).filter(e => e.cells.length)
  const first = edits[0]?.sheet
  if (!first) return null
  const zip = unzipSync(book.bytes)
  for (const { sheet, cells } of edits) {
    zip[sheet.path] = strToU8(cells.reduce((xml, [ref, text]) => setXlsxCell(xml, ref, text), strFromU8(zip[sheet.path]!)))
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
