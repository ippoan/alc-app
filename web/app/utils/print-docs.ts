/**
 * 通常点呼の画面の「日報・ETC利用明細書の印刷」の表と、端末ごとのプリンターの宛先 (Refs ippoan/alc-app#1191)。
 * 画面 (`PrintDocsTable.vue` / `DevicePrinterManager.vue`) に置かない純粋な部品だけをここに置く。
 */
import type { TenkoOfficesResponse } from '~/types'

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

/**
 * この端末 (`deviceId`) が所属する営業所の車両の登録番号 (揃えた形)。
 * 車両は営業所の `vehicle_ids` (手で選んだ車両) と、車両マスタの `office_id` が営業所を指す車両の両方。
 * 端末がどの営業所にも所属していなければ空
 */
export function officeRegistrationNumbers(res: TenkoOfficesResponse, deviceId: string): Set<string> {
  const offices = res.offices.filter(o => o.device_ids.includes(deviceId))
  const officeIds = new Set(offices.map(o => o.id))
  const vehicleIds = new Set(offices.flatMap(o => o.vehicle_ids))
  const out = new Set<string>()
  for (const v of res.vehicles) {
    if (!vehicleIds.has(v.id) && !(v.office_id && officeIds.has(v.office_id))) continue
    const reg = normalizeRegistrationNumber(v.registration_number)
    if (reg) out.add(reg)
  }
  return out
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
 * 拡張の `print_pdf` の返事を画面の文言にする。`{ ok: true }` は送れた。
 * 返事が無い (拡張が無い・止まっている) と、知らない種類のメッセージへの返事 (`unknown` = 古い拡張) は更新の案内
 */
export function printReplyMessage(reply: unknown): { ok: boolean, message: string } {
  const r = reply as { ok?: unknown, error?: unknown } | null
  if (r?.ok === true) return { ok: true, message: PRINT_MESSAGES.sent }
  if (r === null || typeof r !== 'object' || r.error === 'unknown') return { ok: false, message: PRINT_MESSAGES.extensionOld }
  const error = typeof r.error === 'string' && r.error ? r.error : ''
  return { ok: false, message: `印刷できませんでした: ${PRINT_ERROR_TEXTS[error] ?? (error || '理由が分かりません')}` }
}

