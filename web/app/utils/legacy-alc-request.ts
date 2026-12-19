/**
 * 旧アルコール検知機の記録を見る側: 旧検知機の PC に読むよう頼み、返事を待つ (Refs ippoan/alc-app#1114)。
 * 返事は受け取った時点でサーバーから消える。
 */
import { getLegacyAlcReplies, requestLegacyAlcRead } from '~/utils/api'
import type { LegacyAlcReply } from '~/utils/legacy-alc'

export const LEGACY_ALC_POLL_MS = 1_000
export const LEGACY_ALC_WAIT_MS = 40_000
export const LEGACY_ALC_NOT_CONNECTED = '旧検知機の PC とつながりません。その PC で画面が開いているか確かめてください'

/** この画面が出した依頼の番号 */
const ownIds = new Set<string>()
/** 番号がまだ返っていない依頼 (終われば解ける。失敗しても解ける) */
let requesting: Promise<unknown> = Promise.resolve()

/**
 * この画面が出した依頼か。旧検知機の PC は自分の記録を直接読むので、自分の依頼には答えない (二重に読まない)。
 * 合図は依頼の番号が返るより先に届くことがあるため、出している途中の依頼が終わるのを待ってから見る
 */
export async function isOwnLegacyAlcRequest(id: string): Promise<boolean> {
  await requesting
  return ownIds.has(id)
}

/** 頼んで待つ。`isCancelled` が真になったら (タブを離れた) 待つのをやめて null。つながらなければ投げる */
export async function fetchLegacyAlcReplies(isCancelled: () => boolean): Promise<LegacyAlcReply[] | null> {
  const deadline = Date.now() + LEGACY_ALC_WAIT_MS
  let id: string
  try {
    const request = requestLegacyAlcRead().then((r) => {
      ownIds.add(r.id)
      return r.id
    })
    requesting = request.catch(() => {})
    id = await request
  }
  catch (e) {
    // 購読している画面が 1 つも無い
    if ((e as { status?: number }).status === 404) throw new Error(LEGACY_ALC_NOT_CONNECTED)
    throw e
  }
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, LEGACY_ALC_POLL_MS))
    if (isCancelled()) return null
    const r = await getLegacyAlcReplies(id)
    if (r.replies) return r.replies
  }
  throw new Error(LEGACY_ALC_NOT_CONNECTED)
}
