import { requestPrinterInfo, requestRemotePrint, type VeinStudyCheckReply } from '~/utils/api'
import { awaitKioskReply } from '~/utils/kiosk-reply'
import { PRINT_STAGE_LABELS, pickPrintFormat, printOutcomeText, type PrintDoc, type PrintDocKind, type PrintStage } from '~/utils/print-docs'

/**
 * 管理画面「プリンター」の「拠点 PC で刷る」(Refs ippoan/alc-app#1191): 1 台の点呼端末へ `print_doc` を出し、
 * 返事を待って結果の 1 行にする。端末はその端末の保存済みのプリンターで刷り、段・宛先・理由を返す。
 * 届かない (画面が開いていない・古い・返事が無い) ときは段を「拠点の画面」にする
 */

/** 返事を待つ間隔と回数 (合わせて 90 秒。拡張がプリンターへ送り終えるまでの上限 60 秒より長く) */
export const REMOTE_PRINT_POLL_MS = 2_000
export const REMOTE_PRINT_POLL_MAX = 45

type Payload = NonNullable<VeinStudyCheckReply['payload']>

const screenFail = (reason: string) => ({ ok: false as const, text: printOutcomeText(null, { ok: false, stage: 'screen', reason }) })

/** 端末の返事を結果の 1 行にする */
export function remotePrintText(payload: Payload): { ok: boolean, text: string } {
  if (payload.error === 'not_accepted') return screenFail(`拠点の端末の画面が古く、受けませんでした (画面 ${payload.app_version ?? '不明'})。画面を更新してください`)
  if (payload.error) return screenFail(`拠点の端末が受けませんでした (${payload.error})`)
  const target = payload.target ?? null
  if (payload.ok) return { ok: true, text: printOutcomeText(target, { ok: true, ...pickPrintFormat(payload.format) }) }
  const stage: PrintStage = payload.stage && Object.hasOwn(PRINT_STAGE_LABELS, payload.stage) ? payload.stage as PrintStage : 'screen'
  return { ok: false, text: printOutcomeText(target, { ok: false, stage, reason: payload.reason || '理由が分かりません' }) }
}

/** 1 台へ「拠点 PC で刷る」を出し、結果を 1 行で返す。投げない */
export async function runRemotePrint(deviceId: string, doc: Pick<PrintDoc, 'unko_no' | 'registration_number' | 'vehicle_name'>, kind: PrintDocKind): Promise<{ ok: boolean, text: string }> {
  let id: string
  try {
    id = (await requestRemotePrint(deviceId, doc.unko_no, kind, doc.registration_number ?? doc.vehicle_name)).id
  }
  catch (e) {
    // 購読 0 本 (どの画面も開いていない) は recorder の 404
    if ((e as { status?: number }).status === 404) return screenFail('拠点の端末の画面が開いていません')
    return screenFail(`命令を送れませんでした: ${(e as Error).message}`)
  }
  let payload: Payload | null
  try {
    payload = await awaitKioskReply(id, REMOTE_PRINT_POLL_MS, REMOTE_PRINT_POLL_MAX)
  }
  catch (e) {
    return screenFail(`返事を読めませんでした: ${(e as Error).message}`)
  }
  return payload ? remotePrintText(payload) : screenFail('拠点の端末の画面から返事がありません (画面が開いていない・古い可能性)')
}

/** 「機種を調べる」の返事を待つ回数 (2 秒おき。合わせて 30 秒。端末が拡張の返事を待つ上限 20 秒より長く) */
export const PRINTER_INFO_POLL_MAX = 15

/** 「機種を調べる」の結果。分かったときは機種名 (プリンターが名乗らなければ null) と受ける形式 */
export type PrinterInfoResult = { ok: true, model: string | null, formats: string[] } | { ok: false, text: string }

/**
 * 1 台の点呼端末へ「保存済みのプリンターの機種を調べて」(`printer_info`) を出し、結果を返す。投げない。
 * 古い画面は命令を受けない (断るか黙って捨てる) ので、時間内に返事が無ければ「調べられません」にする
 */
export async function runPrinterInfo(deviceId: string): Promise<PrinterInfoResult> {
  let id: string
  try {
    id = (await requestPrinterInfo(deviceId)).id
  }
  catch (e) {
    if ((e as { status?: number }).status === 404) return screenFail('拠点の端末の画面が開いていません')
    return screenFail(`命令を送れませんでした: ${(e as Error).message}`)
  }
  let payload: Payload | null
  try {
    payload = await awaitKioskReply(id, REMOTE_PRINT_POLL_MS, PRINTER_INFO_POLL_MAX)
  }
  catch (e) {
    return screenFail(`返事を読めませんでした: ${(e as Error).message}`)
  }
  if (!payload) return screenFail('拠点の端末の画面から返事がありません。画面が古いと調べられません')
  if (!payload.ok) return { ok: false, text: remotePrintText(payload).text }
  const model = typeof payload.model === 'string' && payload.model ? payload.model : null
  const formats = Array.isArray(payload.formats) ? payload.formats.filter((f): f is string => typeof f === 'string') : []
  return { ok: true, model, formats }
}
