import { getVeinStudyCheck, requestRemotePrint, type VeinStudyCheckReply } from '~/utils/api'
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

const screenFail = (reason: string) => ({ ok: false, text: printOutcomeText(null, { ok: false, stage: 'screen', reason }) })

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
  try {
    for (let i = 0; i < REMOTE_PRINT_POLL_MAX; i++) {
      await new Promise<void>(resolve => setTimeout(resolve, REMOTE_PRINT_POLL_MS))
      const reply = await getVeinStudyCheck(id)
      if (!reply.pending && reply.payload?.done) return remotePrintText(reply.payload)
    }
  }
  catch (e) {
    return screenFail(`返事を読めませんでした: ${(e as Error).message}`)
  }
  return screenFail('拠点の端末の画面から返事がありません (画面が開いていない・古い可能性)')
}
