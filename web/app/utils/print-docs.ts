/**
 * 通常点呼の画面の「日報・ETC利用明細書の印刷」の表と、端末ごとのプリンターの宛先 (Refs ippoan/alc-app#1191)。
 * 画面 (`PrintDocsTable.vue` / `DevicePrinterManager.vue`) に置かない純粋な部品だけをここに置く。
 */
/** PDF の種類 (日報 / ETC利用明細書)。alc-dtako-worker の保存の key と同じ綴り */
export type PrintDocKind = 'daily' | 'etc'

/** `GET /api/dtako/print-docs/recent` の 1 行 (read_at の新しい順) */
export interface PrintDoc {
  unko_no: string
  read_at: string
  vehicle_cd: string
  vehicle_name: string
  registration_number: string | null
  branch_cd: string
  kinds: PrintDocKind[]
}

/** ボタンの文言 (表の列の見出しと同じ) */
export const PRINT_DOC_LABELS: Record<PrintDocKind, string> = { daily: '日報', etc: 'ETC' }

/** 印刷の文書名 (プリンターの待ち行列に出る) */
export const PRINT_DOC_JOB_NAMES: Record<PrintDocKind, string> = { daily: '日報', etc: 'ETC利用明細書' }

/**
 * 登録番号を照合用に揃える (照合は揃えた形の完全一致だけ。一連番号だけの一致はしない)。
 * 全角の英数を半角に (NFKC)・空白 (全角を含む) を落とす・分類番号の前後の区切り (`・` `-` 等) を落とす。
 * 例: `長崎 100 か 3728`・`長崎１００か３７２８`・`長崎・100・か3728` は同じになる
 */
export function normalizeRegistrationNumber(value: string): string {
  return value.normalize('NFKC').replace(/[\s・\-‐‑–—.]+/g, '')
}

/** 表示の期間の選択肢 (時間)。先頭が既定 */
export const PRINT_DOCS_RANGE_HOURS = [1, 3, 6, 12, 24, 48] as const
/** 選んだ期間を覚える localStorage のキー */
export const PRINT_DOCS_RANGE_KEY = 'print-docs-range-hours'

/** 覚えた期間 (選択肢に無い・読めない値は既定の 1 時間) */
export function parseRangeHours(value: string | null): number {
  const n = Number(value)
  return (PRINT_DOCS_RANGE_HOURS as readonly number[]).includes(n) ? n : PRINT_DOCS_RANGE_HOURS[0]
}

/** 自動印刷で刷った (諦めたものも含む) 運行の書類を覚える localStorage のキー。値は `{ "<unko_no>/<kind>": 覚えた時刻 (ms) }` */
export const PRINT_DOCS_AUTO_PRINTED_KEY = 'print-docs-auto-printed'
/** 覚えを残す期間 (これより古い覚えは読むときに捨てる) */
const AUTO_PRINTED_KEEP_MS = 2 * 24 * 60 * 60_000
/** 自動で刷る運行の読取からの上限 (表の期間とは別。新しい端末で古い運行をまとめて刷らないため) */
export const AUTO_PRINT_WITHIN_MS = 60 * 60_000

/** 運行の書類 1 つの鍵 (`<unko_no>/<kind>`) */
export function printDocKey(unkoNo: string, kind: PrintDocKind): string {
  return `${unkoNo}/${kind}`
}

/** 覚えを読む (2 日より古いもの・読めない値は捨てる) */
export function loadAutoPrinted(now = Date.now()): Record<string, number> {
  let raw: unknown
  try {
    raw = JSON.parse(localStorage.getItem(PRINT_DOCS_AUTO_PRINTED_KEY) ?? '{}')
  }
  catch {
    raw = {}
  }
  const out: Record<string, number> = {}
  if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v === 'number' && now - v < AUTO_PRINTED_KEEP_MS) out[k] = v
    }
  }
  return out
}

/** 1 つ覚える (古い覚えはこのときに捨てる) */
export function rememberAutoPrinted(key: string, now = Date.now()): void {
  const map = loadAutoPrinted(now)
  map[key] = now
  localStorage.setItem(PRINT_DOCS_AUTO_PRINTED_KEY, JSON.stringify(map))
}

/** 一覧のうち、登録番号が営業所の車両と一致する行だけ (並びは保つ) */
export function filterPrintDocs(docs: readonly PrintDoc[], registrations: ReadonlySet<string>): PrintDoc[] {
  return docs.filter(d => d.registration_number !== null && registrations.has(normalizeRegistrationNumber(d.registration_number)))
}

/** 先頭に 0 を付けない 0〜255 の 10 進 */
const OCTET = /^(0|[1-9][0-9]{0,2})$/

/**
 * プリンターの宛先を正規形 `a.b.c.d:631` にする。合わなければ null。
 * **規則は auth-worker の保存時・拡張・host と同じ**: IPv4 のプライベート範囲 (10/8・172.16/12・192.168/16) の
 * `a.b.c.d` か `a.b.c.d:631`。port は 631 だけ (省略時 631)。ホスト名は不可。前後の空白は落とす
 */
export function normalizePrinterAddress(value: string): string | null {
  const m = /^([0-9.]+)(?::([0-9]+))?$/.exec(value.trim())
  if (!m || (m[2] !== undefined && m[2] !== '631')) return null
  const parts = m[1]!.split('.')
  if (parts.length !== 4 || !parts.every(p => OCTET.test(p) && Number(p) <= 255)) return null
  const [a, b] = parts.map(Number) as [number, number]
  const isPrivate = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
  return isPrivate ? `${parts.join('.')}:631` : null
}

/** 片面・両面 (IPP の `sides` と同じ綴り。auth-worker・拡張と同じ 3 値) */
export const PRINTER_SIDES = ['one-sided', 'two-sided-long-edge', 'two-sided-short-edge'] as const
export type PrinterSides = typeof PRINTER_SIDES[number]

/** 管理画面の選択肢の文言 */
export const PRINTER_SIDES_LABELS: Record<PrinterSides, string> = {
  'one-sided': '片面',
  'two-sided-long-edge': '両面 (長辺とじ)',
  'two-sided-short-edge': '両面 (短辺とじ)',
}

/** 応答の値を 3 値に揃える。無い・知らない値は片面 */
export function toPrinterSides(value: unknown): PrinterSides {
  return PRINTER_SIDES.find(s => s === value) ?? 'one-sided'
}

/**
 * プリンターへの送り方 (auth-worker の `printer_protocol`・拡張 `print_pdf` の `protocol` と同じ 2 値)。
 * LPR は Canon の PDF ダイレクトプリント向け (IPP で送ると #861 で刷れない機種がある)
 */
export const PRINTER_PROTOCOLS = ['ipp', 'lpr'] as const
export type PrinterProtocol = typeof PRINTER_PROTOCOLS[number]

/** 管理画面の選択肢の文言 */
export const PRINTER_PROTOCOL_LABELS: Record<PrinterProtocol, string> = {
  ipp: 'IPP',
  lpr: 'LPR (Canon のダイレクトプリント向け)',
}

/** LPR を選んだ行に出す注意 */
export const LPR_NOTE = 'LPR では片面・両面と縮小は送れません (プリンターの既定)'

/** 応答の値を 2 値に揃える。無い・知らない値は IPP */
export function toPrinterProtocol(value: unknown): PrinterProtocol {
  return PRINTER_PROTOCOLS.find(s => s === value) ?? 'ipp'
}

/** 入力欄の宛先が保存できない形のときの文言 */
export const INVALID_PRINTER_MESSAGE = 'プリンターの IP アドレスは、社内の LAN のアドレス (例: 192.168.1.20) で入力してください'

/** 印刷の結果の文言 */
export const PRINT_MESSAGES = {
  sent: '印刷を送りました',
  noPrinter: 'この端末のプリンターが未設定です',
  extensionOld: '拠点カメラ拡張を更新してください',
} as const

/** 拡張の `print_pdf` が返す語の言い換え。ここに無い文字列 (host・プリンターからの文言) はそのまま出す */
const PRINT_ERROR_TEXTS: Record<string, string> = {
  invalid_printer: 'この端末のプリンターの IP アドレスが正しくありません。管理者に連絡してください',
  invalid_pdf: '印刷する書類を読めませんでした',
  invalid_job_name: '印刷する書類を読めませんでした',
  origin: 'この画面からは印刷できません',
}

/**
 * 印刷が止まった段: プリンターの設定 (読めない・未設定) / PDF の取得 (サーバー) / 拡張 (無い・古い・返事が無い) /
 * プリンター (拡張の返事の error) / 拠点の画面 (遠隔印刷で、命令を受ける拠点の端末の画面が開いていない・古い)
 */
export type PrintStage = 'setting' | 'pdf' | 'extension' | 'printer' | 'screen'
export const PRINT_STAGE_LABELS: Record<PrintStage, string> = {
  setting: 'プリンターの設定',
  pdf: 'PDF の取得',
  extension: '拡張',
  printer: 'プリンター',
  screen: '拠点の画面',
}

/**
 * 印刷の結末。失敗は段と生の理由 (英語のままのことがある)。
 * 成功の `format` は拡張が送った形式 (alc-cam 0.5.25 から。`application/pdf` か `application/octet-stream (自動判別)`。古い拡張は無い)
 */
export type PrintOutcome = { ok: true, format?: string } | { ok: false, stage: PrintStage, reason: string }

/** 拡張の返事の `format` を拾う (空でない文字列だけ)。無ければ空のオブジェクト */
export function pickPrintFormat(value: unknown): { format?: string } {
  return typeof value === 'string' && value ? { format: value } : {}
}

/**
 * 成功の文の括弧 (宛先・送った形式)。どちらも無ければ空文字。
 * 例: ` (192.168.1.20:631・形式: application/pdf)`
 */
export function printSentDetail(printer: string | null, format?: string): string {
  const parts = [printer, format ? `形式: ${format}` : null].filter(Boolean)
  return parts.length ? ` (${parts.join('・')})` : ''
}

/**
 * 拡張の `print_pdf` の返事を結末にする。`{ ok: true }` は送れた (`format` があれば送った形式として載せる)。
 * 知らない種類のメッセージへの返事 (`unknown`)・形の違う返事は古い拡張 (段は拡張)。それ以外の error は段をプリンターにし、
 * 言い換えのある語は言い換えに生の語を添え、無い文字列 (host・プリンターからの文言) はそのまま出す
 */
export function printReplyOutcome(reply: unknown): PrintOutcome {
  const r = reply as { ok?: unknown, error?: unknown, format?: unknown } | null
  if (r?.ok === true) return { ok: true, ...pickPrintFormat(r.format) }
  if (r === null || typeof r !== 'object' || r.error === 'unknown') {
    return { ok: false, stage: 'extension', reason: `${PRINT_MESSAGES.extensionOld} (${r === null || typeof r !== 'object' ? 'bad reply' : 'unknown'})` }
  }
  const error = typeof r.error === 'string' && r.error ? r.error : ''
  const text = PRINT_ERROR_TEXTS[error]
  return { ok: false, stage: 'printer', reason: text ? `${text} (${error})` : (error || '理由が分かりません') }
}

/**
 * 結末を画面の 1 行にする。宛先 (`a.b.c.d:631`) が分かっていれば添える (設定が読めない・拠点の画面の段では無い)。
 * 成功で送った形式が分かっていれば宛先の後に添える (現地で PDF かプリンター任せかを見分けるため)。
 * 例: `印刷を送りました (192.168.1.20:631・形式: application/pdf)` / `失敗 (プリンター 192.168.1.20:631): Connection refused`
 */
export function printOutcomeText(printer: string | null, outcome: PrintOutcome): string {
  if (outcome.ok) return `${PRINT_MESSAGES.sent}${printSentDetail(printer, outcome.format)}`
  return `失敗 (${PRINT_STAGE_LABELS[outcome.stage]}${printer ? ` ${printer}` : ''}): ${outcome.reason}`
}

