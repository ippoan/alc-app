/**
 * signaling (cf-alc-signaling) の部屋と部屋の一覧に付ける鍵を選ぶ (開発用の印の無い端末の分)。
 *
 * signaling は鍵の無い接続を断り、鍵のテナント (会社) が同じ部屋だけを見せる。登録済みの端末の鍵か、
 * ログイン済みの人の鍵のどちらかがあればよい。取れなければ null (呼び手は繋がない)。
 *
 * 開発用の印がある端末は別 (`devSignalingToken`)。端末の鍵だけを使い、ほかの鍵へ落とさない。
 */
import { jwtExpMs } from '~/utils/token-selection'

/** 鍵が取れず、通話サーバーに繋がなかったときの文言 */
export const SIGNALING_TOKEN_UNAVAILABLE_MESSAGE
  = 'この端末の鍵を確認できないため、通話サーバーに接続しませんでした。'
    + '登録済みの端末が USB でつながっているか、ログインしているかを確認してください'

/** 期限がこれより近い鍵は使わない (ms) */
const EXPIRY_MARGIN_MS = 30_000

export function useSignalingToken() {
  const { accessToken, refreshAccessToken } = useAuth()
  const { isBpStation } = useBpStationMode()

  /** ログイン済みの人の鍵 (同期)。ログインしていない・期限切れなら null */
  function loginToken(): string | null {
    const token = accessToken.value
    if (!token) return null
    const exp = jwtExpMs(token)
    return exp !== null && exp - EXPIRY_MARGIN_MS <= Date.now() ? null : token
  }

  async function firstOf(getters: (() => Promise<string | null>)[]): Promise<string | null> {
    for (const get of getters) {
      try {
        const token = await get()
        if (token) return token
      }
      catch { /* 次の鍵を試す */ }
    }
    return null
  }

  const kiosk = () => useDeviceToken().getDeviceJwt()
  const manager = () => useManagerDeviceToken().getManagerJwt()
  const bpStation = () => useBpStationDeviceToken().getBpStationJwt()
  const login = async () => loginToken()
  /** 期限切れのログインを更新する (ログインしていなければ何もしない) */
  const refreshed = async () => {
    if (!accessToken.value) return null
    await refreshAccessToken()
    return loginToken()
  }

  /**
   * - `admin` (受ける側・一覧を見る側): ログイン → 運行管理者席の鍵 → キオスクの鍵
   * - `device` (かける側): 端末の鍵 → ログイン。端末の鍵を先にするのは、受ける側がその端末の拠点カメラを引くため。
   *   測定台の鍵は測定台でだけ試す (ほかの端末で測定台の機器を探しに行かない)
   */
  function getSignalingToken(role: 'device' | 'admin'): Promise<string | null> {
    return firstOf(role === 'admin'
      ? [login, manager, kiosk, refreshed]
      : [...(isBpStation.value ? [bpStation] : []), kiosk, manager, login, refreshed])
  }

  return { loginToken, getSignalingToken }
}
