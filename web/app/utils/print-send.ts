/**
 * 日報・ETC利用明細書の PDF を、拠点カメラ拡張 (alc-cam) の `print_pdf` でプリンターへ送る (Refs ippoan/alc-app#1191)。
 * 通常点呼の画面の表 (`PrintDocsTable.vue`) と管理画面「プリンター」のテスト印刷 (`DevicePrinterManager.vue`) が同じ送り方を使う。
 */
import { fetchPrintDocPdf, bytesToBase64, type RequestTokenScope } from '~/utils/api'
import { extensionSendMessage, requestExtension } from '~/utils/alc-cam-extension'
import { PRINT_DOC_JOB_NAMES, PRINT_MESSAGES, printReplyMessage, type PrintDoc, type PrintDocKind, type PrinterSides } from '~/utils/print-docs'

/** 拡張の返事を待つ上限 (PDF をプリンターへ送り終えるまで) */
export const PRINT_REPLY_TIMEOUT_MS = 60_000

/** 送り先のプリンターの設定 (端末ごとに保存した値) */
export interface PrintTarget {
  printer: string | null
  sides: PrinterSides
  fit: boolean
}

/**
 * 送り先を読み、PDF を取って拡張へ送り、結果の 1 行を返す。投げない (失敗は理由つきの文言にする)。
 * プリンターが未設定・拡張が無い/古いときは PDF を取らない。PDF は `scope` の鍵で読む
 */
export async function sendPrintDoc(
  getTarget: () => Promise<PrintTarget>,
  doc: Pick<PrintDoc, 'unko_no' | 'registration_number' | 'vehicle_name'>,
  kind: PrintDocKind,
  scope: RequestTokenScope = 'default',
): Promise<{ ok: boolean, text: string }> {
  try {
    const { printer, sides, fit } = await getTarget()
    if (!printer) return { ok: false, text: PRINT_MESSAGES.noPrinter }
    if (!extensionSendMessage()) return { ok: false, text: PRINT_MESSAGES.extensionOld }
    const pdf = await fetchPrintDocPdf(doc.unko_no, kind, scope)
    const reply = await requestExtension({
      type: 'print_pdf',
      printer,
      sides,
      fit,
      pdf_base64: bytesToBase64(pdf),
      job_name: `${PRINT_DOC_JOB_NAMES[kind]} ${doc.registration_number ?? doc.vehicle_name}`,
    }, PRINT_REPLY_TIMEOUT_MS)
    const { ok, message } = printReplyMessage(reply)
    return { ok, text: message }
  }
  catch (e) {
    return { ok: false, text: `印刷できませんでした: ${(e as Error).message}` }
  }
}
