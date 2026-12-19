/**
 * 旧アルコール検知機の記録 (.dat) を読む純関数と型 (Refs ippoan/alc-app#1114)。
 *
 * 中身は Shift_JIS・CRLF・見出し無し・42 列の CSV (1 日 1 ファイル)。サーバーは生バイトを base64 のまま預かるだけで、
 * 復号と表への組み立てはこの画面でする。確認項目 (12〜31 列目) は意味が確定していないので出さない。
 */
import { base64ToBytes } from '~/utils/vein-module'

/** 旧検知機の PC から読んだファイル 1 本。`data` は生バイトの base64、`date` は `YYYYMMDD` */
export interface LegacyAlcFile {
  folder: 'tdata' | 'tdata_old'
  date: string
  data: string
}

/** サーバーに届いているファイル 1 本 */
export interface LegacyAlcStoredFile extends LegacyAlcFile {
  device_id: string
  uploaded_at: string
}

export interface LegacyAlcRecord {
  /** 行全体 (畳む・表の key に使う) */
  key: string
  measuredAt: string
  employeeCode: string
  name: string
  office: string
  alcohol: string
  /** 業務前 / 業務後 (知らない値はそのまま) */
  timing: string
  judgment: string
  tenkoTime: string
  tenkoManager: string
  instruction: string
}

export interface LegacyAlcTable {
  /** 測定日時の新しい順 */
  records: LegacyAlcRecord[]
  /** 列の数が違う行と、復号できなかったファイルの数 */
  unreadable: number
}

const COLUMNS = 42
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

function toRecord(key: string, cells: string[]): LegacyAlcRecord {
  /** 列の番号は 1 始まり */
  const col = (n: number) => cells[n - 1]!.trim()
  return {
    key,
    measuredAt: `${col(5)} ${col(6)}`.trim(),
    employeeCode: col(1),
    name: col(2),
    office: col(3),
    alcohol: col(4),
    timing: TIMING_LABELS[col(32)] ?? col(32),
    judgment: col(34),
    tenkoTime: col(8),
    tenkoManager: col(11),
    instruction: col(42),
  }
}

/** 日時の文字列を、桁の揃っていない時刻 (`9:05`) でも順に並ぶ形にする */
function sortKey(r: LegacyAlcRecord): string {
  return r.measuredAt.replace(/\d+/g, d => d.padStart(4, '0'))
}

/**
 * 届いているファイルを全部合わせて 1 つの表にする。2 つのフォルダに同じ記録が在ることがあるので、行全体が同じものは 1 件に畳む。
 * 行ごとに読む (囲みの閉じ忘れが次の行に及ばない)
 */
export function buildLegacyAlcTable(files: readonly Pick<LegacyAlcFile, 'data'>[]): LegacyAlcTable {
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
  const records: LegacyAlcRecord[] = []
  for (const line of lines) {
    const cells = splitCsvLine(line)
    if (cells.length === COLUMNS) records.push(toRecord(line, cells))
    else unreadable += 1
  }
  records.sort((a, b) => sortKey(b).localeCompare(sortKey(a)))
  return { records, unreadable }
}

/** アルコール値を赤で出すか: 0 より上、または数値でない (空を含む) */
export function isLegacyAlcoholAlert(value: string): boolean {
  return value === '' || Number.isNaN(Number(value)) || Number(value) > 0
}

const searchText = (s: string) => s.normalize('NFKC').replace(/\s/g, '').toLowerCase()

/** 氏名か社員コードの一部で絞り込む (空白と全角・半角の違いは見ない) */
export function filterLegacyAlcRecords(records: readonly LegacyAlcRecord[], query: string): LegacyAlcRecord[] {
  const q = searchText(query)
  return records.filter(r => searchText(r.name).includes(q) || searchText(r.employeeCode).includes(q))
}

/** 最後に届いた時刻 (サーバーの ISO 時刻)。1 本も無ければ null */
export function lastLegacyAlcUpload(files: readonly LegacyAlcStoredFile[]): string | null {
  return files.map(f => f.uploaded_at).sort().at(-1) ?? null
}
