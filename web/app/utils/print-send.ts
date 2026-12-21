/**
 * 日報・ETC利用明細書の PDF を、拠点カメラ拡張 (alc-cam) の `print_pdf` でプリンターへ送る (Refs ippoan/alc-app#1191)。
 * 通常点呼の画面の表 (`PrintDocsTable.vue`) と管理画面「プリンター」のテスト印刷 (`DevicePrinterManager.vue`) が同じ送り方を使う。
 * 失敗は**止まった段と生の理由と宛先**を 1 行に出す (どこが悪いかを画面で見分けるため)
 */
import { fetchPrintDocPdf, bytesToBase64, type RequestTokenScope } from '~/utils/api'
import { askExtension, extensionSendMessage } from '~/utils/alc-cam-extension'
import {
  PRINT_DOC_JOB_NAMES, PRINT_MESSAGES, printOutcomeText, printReplyOutcome, type PrintDoc, type PrintDocKind, type PrinterSides, type PrintOutcome,
} from '~/utils/print-docs'

/** 拡張の返事を待つ上限 (PDF をプリンターへ送り終えるまで) */
export const PRINT_REPLY_TIMEOUT_MS = 60_000

/** 送り先のプリンターの設定 (端末ごとに保存した値) */
export interface PrintTarget {
  printer: string | null
  sides: PrinterSides
  fit: boolean
}

/** 拡張が見つからない (入っていない・止まっている・この画面から届かない) ときの理由 */
const EXTENSION_ABSENT_REASON = '拠点カメラ拡張が見つかりません (absent)'

/**
 * 送り先を読み、PDF を取って拡張へ送り、結果の 1 行を返す。投げない (失敗は段と理由つきの文言にする)。
 * プリンターが未設定・拡張が無いときは PDF を取らない。PDF は `scope` の鍵で読む
 */
export async function sendPrintDoc(
  getTarget: () => Promise<PrintTarget>,
  doc: Pick<PrintDoc, 'unko_no' | 'registration_number' | 'vehicle_name'>,
  kind: PrintDocKind,
  scope: RequestTokenScope = 'default',
): Promise<{ ok: boolean, text: string }> {
  let target: PrintTarget
  try {
    target = await getTarget()
  }
  catch (e) {
    return { ok: false, text: `失敗 (プリンターの設定の取得): ${(e as Error).message}` }
  }
  const { printer, sides, fit } = target
  if (!printer) return { ok: false, text: PRINT_MESSAGES.noPrinter }
  const outcome = await deliver(printer, sides, fit, doc, kind, scope)
  return { ok: outcome.ok, text: printOutcomeText(printer, outcome) }
}

async function deliver(
  printer: string, sides: PrinterSides, fit: boolean,
  doc: Pick<PrintDoc, 'unko_no' | 'registration_number' | 'vehicle_name'>, kind: PrintDocKind, scope: RequestTokenScope,
): Promise<PrintOutcome> {
  if (!extensionSendMessage()) return { ok: false, stage: 'extension', reason: EXTENSION_ABSENT_REASON }
  let pdf: Uint8Array
  try {
    pdf = await fetchPrintDocPdf(doc.unko_no, kind, scope)
  }
  catch (e) {
    return { ok: false, stage: 'pdf', reason: (e as Error).message }
  }
  const sent = await askExtension({
    type: 'print_pdf',
    printer,
    sides,
    fit,
    pdf_base64: bytesToBase64(pdf),
    job_name: `${PRINT_DOC_JOB_NAMES[kind]} ${doc.registration_number ?? doc.vehicle_name}`,
  }, PRINT_REPLY_TIMEOUT_MS)
  if (sent.kind === 'absent') return { ok: false, stage: 'extension', reason: EXTENSION_ABSENT_REASON }
  if (sent.kind === 'timeout') return { ok: false, stage: 'extension', reason: `${PRINT_REPLY_TIMEOUT_MS / 1000} 秒待っても返事がありません (timeout)` }
  return printReplyOutcome(sent.reply)
}
