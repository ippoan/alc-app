/**
 * 日報・ETC利用明細書の PDF を、拠点カメラ拡張 (alc-cam) の `print_pdf` でプリンターへ送る (Refs ippoan/alc-app#1191)。
 * 通常点呼の画面の表 (`PrintDocsTable.vue`)・管理画面「プリンター」のテスト印刷 (`DevicePrinterManager.vue`)・
 * 遠隔印刷の命令を受けたキオスク (`utils/kiosk-remote.ts` の `print_doc`) が同じ送り方を使う。
 * 失敗は**止まった段と生の理由と宛先**を出す (どこが悪いかを画面で見分けるため)
 */
import { fetchPrintDocPdf, bytesToBase64, type RequestTokenScope } from '~/utils/api'
import { askExtension, extensionSendMessage } from '~/utils/alc-cam-extension'
import {
  PRINT_DOC_JOB_NAMES, PRINT_MESSAGES, printOutcomeText, printReplyOutcome, type PrintDoc, type PrintDocKind, type PrinterProtocol, type PrinterSides, type PrintOutcome,
} from '~/utils/print-docs'

/** 拡張の返事を待つ上限 (PDF をプリンターへ送り終えるまで) */
export const PRINT_REPLY_TIMEOUT_MS = 60_000

/** 送り先のプリンターの設定 (端末ごとに保存した値) */
export interface PrintTarget {
  printer: string | null
  sides: PrinterSides
  fit: boolean
  /** 送り方 (IPP / LPR)。LPR では片面・両面と縮小はプリンターの既定になる */
  protocol: PrinterProtocol
}

/** 刷る書類 (文書名に登録番号、無ければ車両名を使う) */
export type PrintDocRef = Pick<PrintDoc, 'unko_no' | 'registration_number' | 'vehicle_name'>

/** 1 回の印刷の結末と宛先 (設定が読めない・未設定なら宛先は null) */
export interface PrintAttempt {
  target: string | null
  outcome: PrintOutcome
}

/** 拡張が見つからない (入っていない・止まっている・この画面から届かない) ときの理由 */
const EXTENSION_ABSENT_REASON = '拠点カメラ拡張が見つかりません (absent)'

/**
 * 送り先を読み、PDF を取って拡張へ送る。投げない (失敗は段と理由にする)。
 * プリンターが未設定・拡張が無いときは PDF を取らない。PDF は `scope` の鍵で読む
 */
export async function attemptPrintDoc(
  getTarget: () => Promise<PrintTarget>,
  doc: PrintDocRef,
  kind: PrintDocKind,
  scope: RequestTokenScope = 'default',
): Promise<PrintAttempt> {
  let target: PrintTarget
  try {
    target = await getTarget()
  }
  catch (e) {
    return { target: null, outcome: { ok: false, stage: 'setting', reason: (e as Error).message } }
  }
  if (!target.printer) return { target: null, outcome: { ok: false, stage: 'setting', reason: PRINT_MESSAGES.noPrinter } }
  return { target: target.printer, outcome: await deliver({ ...target, printer: target.printer }, doc, kind, scope) }
}

/** {@link attemptPrintDoc} の結果を画面の 1 行にして返す */
export async function sendPrintDoc(
  getTarget: () => Promise<PrintTarget>,
  doc: PrintDocRef,
  kind: PrintDocKind,
  scope: RequestTokenScope = 'default',
): Promise<{ ok: boolean, text: string }> {
  const { target, outcome } = await attemptPrintDoc(getTarget, doc, kind, scope)
  return { ok: outcome.ok, text: printOutcomeText(target, outcome) }
}

async function deliver({ printer, sides, fit, protocol }: PrintTarget & { printer: string }, doc: PrintDocRef, kind: PrintDocKind, scope: RequestTokenScope): Promise<PrintOutcome> {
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
    protocol,
    pdf_base64: bytesToBase64(pdf),
    job_name: `${PRINT_DOC_JOB_NAMES[kind]} ${doc.registration_number ?? doc.vehicle_name}`,
  }, PRINT_REPLY_TIMEOUT_MS)
  if (sent.kind === 'absent') return { ok: false, stage: 'extension', reason: EXTENSION_ABSENT_REASON }
  if (sent.kind === 'timeout') return { ok: false, stage: 'extension', reason: `${PRINT_REPLY_TIMEOUT_MS / 1000} 秒待っても返事がありません (timeout)` }
  return printReplyOutcome(sent.reply)
}
