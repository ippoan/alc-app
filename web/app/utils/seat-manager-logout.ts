/**
 * 管理者が離れた所から、点呼受付の席の「いまの運行管理者」をログアウトさせる (席の「変更」ボタンと同じく、登録を消して未登録に戻す)。
 *
 * - 席の側: 受け画面 (`TenkoItAdminView`) が {@link registerSeatManagerScreen} で口を預け、遠隔の命令
 *   (`utils/kiosk-remote`) が {@link logoutSeatManager} を呼ぶ。受け画面を開いていなければ、保存された登録だけを消す
 * - 管理者の側: {@link runSeatManagerLogout} が命令を出し、返事を文言で返す (「テスト着信・席のログアウト」のタブ)。
 *   押す前に見る「いまの運行管理者」と拡張の版は {@link readSeatManager} が席に聞く
 */
import { getEmployeeById, requestSeatManagerInfo, requestSeatManagerLogout, type VeinStudyCheckReply } from '~/utils/api'
import { awaitKioskReply } from '~/utils/kiosk-reply'
import { IT_TENKO_MANAGER_STORAGE_KEY, clearStoredItTenkoManager } from '~/composables/useItTenkoManager'

/** 受け画面が預ける口 */
export interface SeatManagerScreen {
  /** 点呼・通話・運行管理者の確認の途中か (途中で判定者を消さない) */
  busy: () => boolean
  /** 登録を消して未登録の表示に戻す */
  clear: () => void
}

/** いま開いている受け画面 (無ければ null) */
let screen: SeatManagerScreen | null = null

/** 受け画面の口を預ける。戻り値で取り下げる (後から預けた画面の分は消さない) */
export function registerSeatManagerScreen(s: SeatManagerScreen): () => void {
  screen = s
  return () => { if (screen === s) screen = null }
}

/** この席に登録されている運行管理者 (社員の id)。未登録・読めなければ null */
export function storedSeatManagerId(): string | null {
  try { return localStorage.getItem(IT_TENKO_MANAGER_STORAGE_KEY) || null }
  catch { return null }
}

/** この席の運行管理者をログアウトさせる。使用中なら何もせず `busy`、登録が無ければ `none` */
export function logoutSeatManager(): 'done' | 'none' | 'busy' {
  if (screen?.busy()) return 'busy'
  const had = storedSeatManagerId() !== null
  if (screen) screen.clear()
  else clearStoredItTenkoManager()
  return had ? 'done' : 'none'
}

/** 返事を待つ間隔と回数 (合わせて 30 秒) */
export const SEAT_LOGOUT_POLL_MS = 1_000
export const SEAT_LOGOUT_POLL_MAX = 30

/** 席の返事を文言に直す */
export function seatManagerLogoutText(payload: NonNullable<VeinStudyCheckReply['payload']>): string {
  if (payload.ok) {
    return (payload.result as { cleared?: boolean } | undefined)?.cleared
      ? 'ログアウトしました。相手の席は、運行管理者の登録からやり直しになります'
      : '相手の席に、登録されている運行管理者はいませんでした'
  }
  switch (payload.error) {
    case 'device_busy': return '相手の席は点呼か通話の途中です。終わってからもう一度押してください'
    // この命令を知らない古い画面
    case 'not_accepted': return `相手の席の画面が古いため、ログアウトできません (画面 ${payload.app_version ?? '不明'})。「相手の画面を更新」を先に押してください`
    default: return `ログアウトできませんでした (${payload.error ?? '理由不明'})`
  }
}

/** 1 台の席へログアウトの命令を出し、結果を文言で返す。投げない */
export async function runSeatManagerLogout(deviceId: string): Promise<string> {
  try {
    const { id } = await requestSeatManagerLogout(deviceId)
    const payload = await awaitKioskReply(id, SEAT_LOGOUT_POLL_MS, SEAT_LOGOUT_POLL_MAX)
    return payload ? seatManagerLogoutText(payload) : '相手の席から返事がありません (点呼受付の画面が開いていない可能性)'
  }
  catch (e) {
    if ((e as { status?: number } | null)?.status === 404) return '相手の席につながりません (点呼受付の画面が開いていない可能性)'
    return e instanceof Error ? e.message : 'ログアウトできませんでした'
  }
}

/** 席の「いまの運行管理者」と拡張の版 */
export interface SeatManagerInfo {
  /** 画面に出す文言 (名前。未登録は「なし」、分からなければその理由) */
  manager: string
  /** 席の PC の拠点カメラ拡張の版。null = 拡張が無いか返事が無い、undefined = 席の返事を読めない・版を返さない古い画面 */
  extensionVersion?: string | null
}

/** 1 台の席に、いま登録されている運行管理者と拡張の版を聞く。投げない */
export async function readSeatManager(deviceId: string): Promise<SeatManagerInfo> {
  let extensionVersion: string | null | undefined
  try {
    const { id } = await requestSeatManagerInfo(deviceId)
    const payload = await awaitKioskReply(id, SEAT_LOGOUT_POLL_MS, SEAT_LOGOUT_POLL_MAX)
    if (!payload) return { manager: '分かりません (相手の席から返事がありません)' }
    if (payload.error === 'not_accepted') return { manager: `分かりません (相手の席の画面が古いです ${payload.app_version ?? ''})` }
    if (!payload.ok) return { manager: `分かりません (${payload.error ?? '理由不明'})` }
    const result = payload.result as { employee_id?: string | null, extension_version?: string | null } | undefined
    extensionVersion = result?.extension_version
    if (!result?.employee_id) return { manager: 'なし (未登録)', extensionVersion }
    return { manager: (await getEmployeeById(result.employee_id)).name, extensionVersion }
  }
  catch (e) {
    if ((e as { status?: number } | null)?.status === 404) return { manager: '分かりません (相手の席につながりません)', extensionVersion }
    return { manager: `分かりません (${e instanceof Error ? e.message : '理由不明'})`, extensionVersion }
  }
}
