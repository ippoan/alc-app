import type { VeinStudyCheckReply } from '~/utils/api'
import { requestPageReload, requestPageUpdate } from '~/utils/api'
import { awaitKioskReply } from '~/utils/kiosk-reply'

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
    // 版を添えて返す端末 (v0.0.680 から) は、すでに最新で立ち上がっている
    case 'no_update': return payload.app_version ? `すでに最新の版です (${payload.app_version})` : '新しい版が見つかりませんでした。少し待ってもう一度'
    case 'not_accepted': return `この端末は受けませんでした (画面 ${payload.app_version ?? '不明'})`
    default: return `画面を更新できませんでした (${payload.error ?? '理由不明'})`
  }
}

/** 「更新を始めました」から、新しい版で立ち上がったかを問い直すまでの間と回数 */
export const PAGE_UPDATE_CONFIRM_DELAY_MS = 8_000
export const PAGE_UPDATE_CONFIRM_TRIES = 4

type Payload = NonNullable<VeinStudyCheckReply['payload']>

/** 1 台へ「画面を更新」を出し、返事の payload を待つ (来なければ null) */
async function askPageUpdate(deviceId: string): Promise<Payload | null> {
  const { id } = await requestPageUpdate(deviceId)
  return awaitKioskReply(id, PAGE_UPDATE_POLL_MS, PAGE_UPDATE_POLL_MAX)
}

/**
 * 1 台へ「画面を更新」を出し、結果を文言で返す。投げない。
 * 端末は「始めました」と返したあとすぐ読み込み直すので、完了の返事は来ない。そこで少し待ってから同じ命令で問い直し、
 * 「新しい版は無い」(no_update) と返ってきたら新しい版で立ち上がったとみなして「更新が終わりました」にする
 * (2026-12-10 ユーザー指摘「画面に更新完了が出ないのが問題」)。途中の文言は `onProgress` で渡す
 */
export async function runPageUpdate(deviceId: string, onProgress?: (message: string) => void): Promise<string> {
  try {
    const first = await askPageUpdate(deviceId)
    if (!first) return '端末から返事がありません (画面が開いていない可能性)'
    if (!first.ok) return pageUpdateText(first)
    const started = pageUpdateText(first)
    for (let i = 0; i < PAGE_UPDATE_CONFIRM_TRIES; i++) {
      onProgress?.(`${started}。新しい版で立ち上がるのを待っています…`)
      await new Promise<void>(resolve => setTimeout(resolve, PAGE_UPDATE_CONFIRM_DELAY_MS))
      const again = await askPageUpdate(deviceId)
      if (again && !again.ok && again.error === 'no_update') {
        return `更新が終わりました (${again.app_version ?? '新しい版'})`
      }
    }
    return `${started}。終わったかは確かめられませんでした`
  }
  catch (e) {
    return e instanceof Error ? e.message : '画面を更新できませんでした'
  }
}

/** 1 台へ「強制で開き直す」(F5 と同じ) を出し、結果を文言で返す。投げない */
export async function runPageReload(deviceId: string): Promise<string> {
  try {
    const { id } = await requestPageReload(deviceId)
    const payload = await awaitKioskReply(id, PAGE_UPDATE_POLL_MS, PAGE_UPDATE_POLL_MAX)
    if (!payload) return '端末から返事がありません (画面が開いていない可能性)'
    if (payload.ok) return '開き直しています。少し待つと、左の版が新しくなります'
    if (payload.error === 'device_busy') return '点呼・測定・通話か、機体の更新の途中です。終わってからもう一度'
    return pageUpdateText(payload)
  }
  catch (e) {
    return e instanceof Error ? e.message : '画面を開き直せませんでした'
  }
}
