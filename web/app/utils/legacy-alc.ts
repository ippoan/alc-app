/**
 * 旧アルコール検知機の記録 (.dat) を表にする純関数と、見る側・読む側で共通の形 (Refs ippoan/alc-app#1114)。
 *
 * 中身は Shift_JIS・CRLF・見出し無しの CSV (1 日 1 ファイル) で、行の形は 2 つ。どちらのフォルダにどちらが在ってもよいよう、
 * 列の数で見分ける:
 * - **42 列** … IT点呼 の記録 (氏名・営業所・点呼の項目がある)。1 回の測定に点呼が 2 行付くことがある
 * - **10 列** … 対面の測定の記録 (コード・アルコール値・日時・写真名だけ)
 *
 * コード 99999999 は毎週の点検の測定で、どちらの形でも「点検」として出す。
 *
 * 旧検知機の PC の画面が復号から並べ替えまでして (`legacy-alc-source.ts`)、表に出す列だけを見る側へ返す。
 * 生データ・写真名・確認項目 (42 列の 12〜31 列目) は外へ出さない。
 */
import { base64ToBytes } from '~/utils/vein-module'

/** 旧検知機の PC への命令の op (server route `server/utils/legacy-alc-relay.ts` と同じ値) */
export const LEGACY_ALC_READ_OP = 'legacy_alc_read'

/**
 * 表の列 (出す順)。`index` は行 ({@link LegacyAlcRow}) の中の位置。**行の並びは変えず、足すときは末尾に足す** —
 * 読む側と見る側の画面の版が違っても、今ある列がずれないように
 */
export const LEGACY_ALC_COLUMNS = [
  { label: '測定日時', index: 0 },
  { label: '種別', index: 10 },
  { label: '社員コード', index: 1 },
  { label: '氏名', index: 2 },
  { label: 'アルコール値', index: 5 },
  { label: '営業所', index: 3 },
  { label: '業務前/後', index: 4 },
  { label: '判定', index: 6 },
  { label: '点呼時刻', index: 7 },
  { label: '点呼者', index: 8 },
  { label: '指示事項', index: 9 },
] as const
const CODE_COLUMN = 1
const NAME_COLUMN = 2
export const ALCOHOL_COLUMN = 5
const KIND_COLUMN = 10

const KIND_TENKO = 'IT点呼'
const KIND_FACE_TO_FACE = '対面'
const KIND_INSPECTION = '点検'
/** 種別 (絞り込みの並び) */
export const LEGACY_ALC_KINDS = [KIND_TENKO, KIND_FACE_TO_FACE, KIND_INSPECTION] as const

/** 毎週の点検の測定に使うコード。人ではないので氏名は出さない */
const INSPECTION_CODE = '99999999'

/** 表の 1 行 (位置は {@link LEGACY_ALC_COLUMNS} の `index`)。返事の上限に収めるため列の名前は付けない */
export type LegacyAlcRow = string[]

/** 行の 1 マス。種別の無い行は、42 列だけを読む古い画面が返したもの */
export function legacyAlcCell(row: LegacyAlcRow, index: number): string {
  return row[index] ?? (index === KIND_COLUMN ? kindOf(row[CODE_COLUMN], KIND_TENKO) : '')
}

const kindOf = (code: string | undefined, kind: string) => (code === INSPECTION_CODE ? KIND_INSPECTION : kind)

/** 毎週の点検の測定か (人の測定ではない) */
export const isLegacyInspection = (row: LegacyAlcRow) => legacyAlcCell(row, KIND_COLUMN) === KIND_INSPECTION

/** 旧検知機の PC 1 台の返事。`done: false` は「読み始めた」 */
export type LegacyAlcReply =
  | { done: false }
  | { done: true, ok: true, result: LegacyAlcResult }
  | { done: true, ok: false, reason: string }

export interface LegacyAlcResult {
  /** 測定日時の新しい順 */
  rows: LegacyAlcRow[]
  /** 列の数が違う行と、復号できなかったファイルの数 */
  unreadable: number
  /** 在ったが読めなかったファイルの理由 (1 本に 1 つ) */
  skipped: string[]
  /** 読めなかったフォルダの理由 (ほかのフォルダは読めた)。古い画面の返事には無い */
  failures?: string[]
  /** 返事の上限に収めるために落とした古い行の数 */
  dropped: number
  /** 読んだ時刻 (ISO) */
  read_at: string
}

const TENKO_COLUMNS = 42
const MEASURE_COLUMNS = 10
const TIMING_LABELS: Record<string, string> = { 前: '業務前', 後: '業務後' }

/** 1 行を列に分ける。`""` の囲みの中のカンマは区切りにしない (囲みの中の `""` は `"` 1 つ) */
export function splitCsvLine(line: string): string[] {
  const cells: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!
    if (quoted && ch === '"' && line[i + 1] === '"') {
      cell += '"'
      i++
    }
    else if (ch === '"' && (quoted || cell === '')) {
      quoted = !quoted
    }
    else if (ch === ',' && !quoted) {
      cells.push(cell)
      cell = ''
    }
    else {
      cell += ch
    }
  }
  return [...cells, cell]
}

/** アルコール値を小数 3 桁にそろえる (`.062` → `0.062`)。桁が落ちる値・数値でない値は丸めない (0 に見せない) */
export function formatAlcohol(value: string): string {
  const n = Number(value)
  if (value === '' || !Number.isFinite(n)) return value
  const fixed = n.toFixed(3)
  return Number(fixed) === n ? fixed : String(n)
}

interface ParsedLine {
  row: LegacyAlcRow
  /** 同じ測定かの照合にだけ使う (返事に載せない)。無ければ空 */
  photo: string
}

/** 写真名 (フォルダの部分と大文字小文字の違いは見ない) */
const photoKey = (cell: string) => cell.trim().replace(/^.*[\\/]/, '').toLowerCase()

function parseTenko(cells: string[]): ParsedLine {
  /** 列の番号は 1 始まり */
  const col = (n: number) => cells[n - 1]!.trim()
  return {
    photo: photoKey(col(9)),
    row: [
      `${col(5)} ${col(6)}`.trim(), col(1), col(1) === INSPECTION_CODE ? '' : col(2), col(3), TIMING_LABELS[col(32)] ?? col(32),
      formatAlcohol(col(4)), col(34), col(8), col(11), col(42), kindOf(col(1), KIND_TENKO),
    ],
  }
}

const EXCEL_EPOCH_MS = Date.UTC(1899, 11, 30)
const DAY_SECONDS = 86400

/** 10 列の行。日付は Excel のシリアル値、時刻は 1 日に対する割合。日時かコードが読めなければ null */
function parseMeasure(cells: string[]): ParsedLine | null {
  const [code, alcohol, day, time, photo] = cells.map(c => c.trim()) as [string, string, string, string, string]
  const serial = Number(day)
  const fraction = Number(time)
  if (!code || !time || !Number.isInteger(serial) || serial <= 0 || !(fraction >= 0 && fraction < 1)) return null
  const seconds = Math.min(Math.round(fraction * DAY_SECONDS), DAY_SECONDS - 1)
  const at = new Date(EXCEL_EPOCH_MS + (serial * DAY_SECONDS + seconds) * 1000).toISOString()
  return {
    photo: photoKey(photo),
    row: [`${at.slice(0, 10).replaceAll('-', '/')} ${at.slice(11, 19)}`, code, '', '', '', formatAlcohol(alcohol), '', '', '', '', kindOf(code, KIND_FACE_TO_FACE)],
  }
}

/** 測定日時の新しい順に並べる (桁の揃っていない時刻 `9:05` でも順に並ぶ) */
function sortNewestFirst(rows: LegacyAlcRow[]): LegacyAlcRow[] {
  const key = (r: LegacyAlcRow) => r[0]!.replace(/\d+/g, d => d.padStart(4, '0'))
  return rows.sort((a, b) => key(b).localeCompare(key(a)))
}

/**
 * ファイル (生バイトの base64) を全部合わせて 1 つの表にする。行ごとに読む (囲みの閉じ忘れが次の行に及ばない)。
 *
 * - 同じ記録が別のファイルにも在ることがあるので、行全体が同じものは 1 件に畳む
 * - 同じ測定が 42 列と 10 列の両方に在れば (写真名が同じ)、項目の多い 42 列だけを出す。**42 列どうしは写真名が同じでも
 *   まとめない** (1 回の測定に付いた別々の点呼)。写真名の無い行は照合できないので残す
 */
export function buildLegacyAlcTable(files: readonly { data: string }[]): { rows: LegacyAlcRow[], unreadable: number } {
  const lines = new Set<string>()
  let unreadable = 0
  for (const file of files) {
    try {
      const text = new TextDecoder('shift_jis').decode(base64ToBytes(file.data))
      for (const line of text.split(/\r?\n/)) {
        if (line.trim()) lines.add(line)
      }
    }
    catch {
      unreadable += 1
    }
  }
  const tenko: ParsedLine[] = []
  const measures: ParsedLine[] = []
  for (const line of lines) {
    const cells = splitCsvLine(line)
    const isTenko = cells.length === TENKO_COLUMNS
    const parsed = isTenko ? parseTenko(cells) : cells.length === MEASURE_COLUMNS ? parseMeasure(cells) : null
    if (!parsed) unreadable += 1
    else (isTenko ? tenko : measures).push(parsed)
  }
  const tenkoPhotos = new Set(tenko.map(t => t.photo).filter(Boolean))
  const rows = [...tenko, ...measures.filter(m => !tenkoPhotos.has(m.photo))].map(p => p.row)
  return { rows: sortNewestFirst(rows), unreadable }
}

/**
 * 氏名の無い行 (対面) に氏名を補う。同じコードの IT点呼 の記録の氏名が先、無ければ `names` (社員の一覧。コード → 氏名)。
 * どちらにも無ければ空のまま。点検の行には補わない
 */
export function fillLegacyAlcNames(rows: readonly LegacyAlcRow[], names: ReadonlyMap<string, string>): LegacyAlcRow[] {
  const known = new Map<string, string>()
  for (const r of rows) {
    // 新しい順に並んでいるので、最初に見つかった (一番新しい) 氏名を使う
    if (r[NAME_COLUMN] && !known.has(r[CODE_COLUMN]!)) known.set(r[CODE_COLUMN]!, r[NAME_COLUMN])
  }
  return rows.map((r) => {
    if (r[CODE_COLUMN] === INSPECTION_CODE) return r
    const name = r[NAME_COLUMN] || known.get(r[CODE_COLUMN]!) || names.get(r[CODE_COLUMN]!)
    return name ? r.map((cell, i) => (i === NAME_COLUMN ? name : cell)) : r
  })
}

/** 氏名の無い人の行が残っているか (社員の一覧を引く必要があるか) */
export function hasUnnamedLegacyAlcRow(rows: readonly LegacyAlcRow[]): boolean {
  return rows.some(r => !r[NAME_COLUMN] && r[CODE_COLUMN] !== INSPECTION_CODE)
}

/** JSON にした長さが `maxLength` に収まる所まで、新しい行から残す (古い行から落とす) */
export function fitLegacyAlcRows(rows: LegacyAlcRow[], maxLength: number): { rows: LegacyAlcRow[], dropped: number } {
  let length = 2
  let kept = 0
  for (const row of rows) {
    length += JSON.stringify(row).length + 1
    if (length > maxLength) break
    kept += 1
  }
  return { rows: rows.slice(0, kept), dropped: rows.length - kept }
}

/**
 * 返事を 1 つの表に合わせる (旧検知機の PC が 2 台以上のとき)。別の返事に在る全く同じ行は足さない (同じ PC の 2 つの画面が
 * 答えることがある)。`errors` は読めなかった PC の理由
 */
export function mergeLegacyAlcReplies(replies: readonly LegacyAlcReply[]): { result: LegacyAlcResult | null, errors: string[] } {
  const results: LegacyAlcResult[] = []
  const errors: string[] = []
  for (const r of replies) {
    if (!r.done) continue
    if (r.ok) results.push(r.result)
    else errors.push(r.reason)
  }
  if (!results.length) return { result: null, errors }
  return {
    result: {
      rows: sortNewestFirst(withoutRepeatedRows(results.map(r => r.rows))),
      unreadable: results.reduce((n, r) => n + r.unreadable, 0),
      skipped: results.flatMap(r => r.skipped),
      failures: results.flatMap(r => r.failures ?? []),
      dropped: results.reduce((n, r) => n + r.dropped, 0),
      // 2 台以上なら古いほう (それより新しい記録は、まだ読めていない PC がある)
      read_at: results.map(r => r.read_at).sort()[0]!,
    },
    errors,
  }
}

/** 前の表に在る行を除いて並べる。1 つの表の中の同じ行はそのまま (表に出さない列が違う別々の記録) */
function withoutRepeatedRows(tables: readonly LegacyAlcRow[][]): LegacyAlcRow[] {
  const seen = new Set<string>()
  return tables.flatMap((rows) => {
    const fresh = rows.filter(r => !seen.has(JSON.stringify(r)))
    for (const r of rows) seen.add(JSON.stringify(r))
    return fresh
  })
}

/** 読めなかったファイルの文言。無ければ空 */
export function describeSkippedFiles(reasons: readonly string[]): string {
  return reasons.length ? `読めなかったファイルが ${reasons.length} 本あります (${[...new Set(reasons)].join('、')})` : ''
}

/** アルコール値を赤で出すか: 0 より上、または数値でない (空を含む)。点検はわざと検知させるので、数値でないときだけ */
export function isLegacyAlcoholAlert(row: LegacyAlcRow): boolean {
  const value = row[ALCOHOL_COLUMN]!
  if (value === '' || Number.isNaN(Number(value))) return true
  return Number(value) > 0 && row[CODE_COLUMN] !== INSPECTION_CODE
}

const searchText = (s: string) => s.normalize('NFKC').replace(/\s/g, '').toLowerCase()

/** 測定日 (`YYYY/MM/DD`) */
const dateOf = (row: LegacyAlcRow) => row[0]!.split(' ')[0]!

/** 表に在る測定日 (新しい順のまま) */
export function legacyAlcDates(rows: readonly LegacyAlcRow[]): string[] {
  return [...new Set(rows.map(dateOf))]
}

/** 氏名か社員コードの一部 (空白と全角・半角の違いは見ない)・種別・測定日で絞り込む。空の条件は見ない */
export function filterLegacyAlcRows(rows: readonly LegacyAlcRow[], by: { query: string, kind: string, date: string }): LegacyAlcRow[] {
  const q = searchText(by.query)
  return rows.filter(r => (!by.kind || legacyAlcCell(r, KIND_COLUMN) === by.kind)
    && (!by.date || dateOf(r) === by.date)
    && matchesPerson(r, q))
}

function matchesPerson(r: LegacyAlcRow, q: string): boolean {
  return searchText(r[NAME_COLUMN]!).includes(q) || searchText(r[CODE_COLUMN]!).includes(q)
}
