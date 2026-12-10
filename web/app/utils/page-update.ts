import type { VeinStudyCheckReply } from '~/utils/api'
import { getVeinStudyCheck, requestPageUpdate } from '~/utils/api'

/**
 * 管理者の「画面を更新」(`page_update`。Refs ippoan/alc-app#813) を 1 台へ出して、返事を文言で返す。
 * 端末の画面の版を新しい版へ読み込み直させる。ファームのタブとテスト着信のタブ (相手の席) が使う
 */

/** 返事を待つ間隔と回数 (合わせて 1 分) */
export const PAGE_UPDATE_POLL_MS = 2_000
export const PAGE_UPDATE_POLL_MAX = 30

/** 端末の返事を「画面を更新」の文言に直す */
export function pageUpdateText(payload: NonNullable<VeinStudyCheckReply['payload']>): string {
  if (payload.ok) return `更新を始めました (${(payload.result as { from_version?: string } | undefined)?.from_version ?? '不明'} から)`
  switch (payload.error) {
    case 'device_busy': return '使用中でした。空いてからもう一度'
    case 'wrong_screen': return 'この画面では更新できません。点呼受付か運行者の画面に切り替えてからもう一度'
    case 'no_update': return '新しい版が見つかりませんでした。少し待ってもう一度'
    case 'not_accepted': return `この端末は受けませんでした (画面 ${payload.app_version ?? '不明'})`
    default: return `画面を更新できませんでした (${payload.error ?? '理由不明'})`
  }
}

/** 1 台へ「画面を更新」を出し、返事 (無ければ「返事がありません」) を文言で返す。投げない */
export async function runPageUpdate(deviceId: string): Promise<string> {
  try {
    const { id } = await requestPageUpdate(deviceId)
    for (let i = 0; i < PAGE_UPDATE_POLL_MAX; i++) {
      await new Promise<void>(resolve => setTimeout(resolve, PAGE_UPDATE_POLL_MS))
      const reply = await getVeinStudyCheck(id)
      if (!reply.pending && reply.payload?.done) return pageUpdateText(reply.payload)
    }
    return '端末から返事がありません (画面が開いていない可能性)'
  }
  catch (e) {
    return e instanceof Error ? e.message : '画面を更新できませんでした'
  }
}
