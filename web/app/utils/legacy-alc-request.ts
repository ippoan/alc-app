/**
 * 旧アルコール検知機の記録を見る側: 旧検知機の PC に読むよう頼み、返事を待つ (Refs ippoan/alc-app#1114)。
 * 返事は受け取った時点でサーバーから消える。
 */
import { getLegacyAlcReplies, requestLegacyAlcRead } from '~/utils/api'
import type { LegacyAlcReply } from '~/utils/legacy-alc'

export const LEGACY_ALC_POLL_MS = 1_000
export const LEGACY_ALC_WAIT_MS = 40_000
export const LEGACY_ALC_NOT_CONNECTED = '旧検知機の PC とつながりません。その PC で画面が開いているか確かめてください'

/** 頼んで待つ。`isCancelled` が真になったら (タブを離れた) 待つのをやめて null。つながらなければ投げる */
export async function fetchLegacyAlcReplies(isCancelled: () => boolean): Promise<LegacyAlcReply[] | null> {
  const deadline = Date.now() + LEGACY_ALC_WAIT_MS
  let id: string
  try {
    id = (await requestLegacyAlcRead()).id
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
