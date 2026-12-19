/**
 * 旧アルコール検知機の記録 (.dat) を表にする純関数と、見る側・読む側で共通の形 (Refs ippoan/alc-app#1114)。
 *
 * 中身は Shift_JIS・CRLF・見出し無し・42 列の CSV (1 日 1 ファイル)。旧検知機の PC の画面が復号から並べ替えまでして
 * (`legacy-alc-source.ts`)、表に出す列だけを見る側へ返す。生データ・写真名・確認項目 (12〜31 列目) は外へ出さない。
 */
import { base64ToBytes } from '~/utils/vein-module'

/** 旧検知機の PC への命令の op (server route `server/utils/legacy-alc-relay.ts` と同じ値) */
export const LEGACY_ALC_READ_OP = 'legacy_alc_read'

/** 表の見出し。行 ({@link LegacyAlcRow}) の値もこの順 */
export const LEGACY_ALC_HEADERS = [
  '測定日時', '社員コード', '氏名', '営業所', '業務前/後', 'アルコール値', '判定', '点呼時刻', '点呼者', '指示事項',
] as const
export const CODE_COLUMN = 1
export const NAME_COLUMN = 2
export const ALCOHOL_COLUMN = 5

/** 表の 1 行 ({@link LEGACY_ALC_HEADERS} の順)。返事の上限に収めるため列の名前は付けない */
export type LegacyAlcRow = string[]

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
  /** 返事の上限に収めるために落とした古い行の数 */
  dropped: number
  /** 読んだ時刻 (ISO) */
  read_at: string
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

function toRow(cells: string[]): LegacyAlcRow {
  /** 列の番号は 1 始まり */
  const col = (n: number) => cells[n - 1]!.trim()
  return [
    `${col(5)} ${col(6)}`.trim(), col(1), col(2), col(3), TIMING_LABELS[col(32)] ?? col(32),
    col(4), col(34), col(8), col(11), col(42),
  ]
}

/** 測定日時の新しい順に並べる (桁の揃っていない時刻 `9:05` でも順に並ぶ) */
function sortNewestFirst(rows: LegacyAlcRow[]): LegacyAlcRow[] {
  const key = (r: LegacyAlcRow) => r[0]!.replace(/\d+/g, d => d.padStart(4, '0'))
  return rows.sort((a, b) => key(b).localeCompare(key(a)))
}

/**
 * ファイル (生バイトの base64) を全部合わせて 1 つの表にする。2 つのフォルダに同じ記録が在ることがあるので、
 * 行全体が同じものは 1 件に畳む。行ごとに読む (囲みの閉じ忘れが次の行に及ばない)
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
  const rows: LegacyAlcRow[] = []
  for (const line of lines) {
    const cells = splitCsvLine(line)
    if (cells.length === COLUMNS) rows.push(toRow(cells))
    else unreadable += 1
  }
  return { rows: sortNewestFirst(rows), unreadable }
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

/** 返事を 1 つの表に合わせる (旧検知機の PC が 2 台以上のとき)。`errors` は読めなかった PC の理由 */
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
      rows: sortNewestFirst(results.flatMap(r => r.rows)),
      unreadable: results.reduce((n, r) => n + r.unreadable, 0),
      skipped: results.flatMap(r => r.skipped),
      dropped: results.reduce((n, r) => n + r.dropped, 0),
      // 2 台以上なら古いほう (それより新しい記録は、まだ読めていない PC がある)
      read_at: results.map(r => r.read_at).sort()[0]!,
    },
    errors,
  }
}

/** 読めなかったファイルの文言。無ければ空 */
export function describeSkippedFiles(reasons: readonly string[]): string {
  return reasons.length ? `読めなかったファイルが ${reasons.length} 本あります (${[...new Set(reasons)].join('、')})` : ''
}

/** アルコール値を赤で出すか: 0 より上、または数値でない (空を含む) */
export function isLegacyAlcoholAlert(value: string): boolean {
  return value === '' || Number.isNaN(Number(value)) || Number(value) > 0
}

const searchText = (s: string) => s.normalize('NFKC').replace(/\s/g, '').toLowerCase()

/** 氏名か社員コードの一部で絞り込む (空白と全角・半角の違いは見ない) */
export function filterLegacyAlcRows(rows: readonly LegacyAlcRow[], query: string): LegacyAlcRow[] {
  const q = searchText(query)
  return rows.filter(r => searchText(r[NAME_COLUMN]!).includes(q) || searchText(r[CODE_COLUMN]!).includes(q))
}
