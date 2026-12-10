import { SHARE_KEY_CHANNEL } from '~/utils/share-app'

/**
 * 画面共有のアプリ (`alc-share.…`) に、この alc のウィンドウの端末の鍵を出す (取り決めは `utils/share-app.ts`)。
 *
 * 画面共有のアプリの iframe (`/share-key.html`) が BroadcastChannel で頼んでくるので、この PC の端末の鍵を
 * 運行管理者席 → キオスク → 測定台 の順に取り、取れたものを返す。どれも取れなければ返事をしない
 * (同じ PC で開いている別の alc のウィンドウが返せるかもしれない。iframe は待ち切ったら「無し」にする)。
 *
 * BroadcastChannel は同じオリジン (alc) のページにしか届かないので、頼んでくるのは alc のページ (中継の iframe) だけ。
 * iframe は返事を画面共有のアプリのオリジンにだけ渡す。鍵はどこにも保存しない。
 *
 * `app.vue` が 1 回だけ呼ぶ (画面共有のアプリのドメインでは呼ばない)。呼ぶと止める関数を返す。
 */
export function installShareKeyResponder(): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => {}
  const getters: Array<() => Promise<string | null>> = [
    () => useManagerDeviceToken().getManagerJwt(),
    () => useDeviceToken().getDeviceJwt(),
    () => useBpStationDeviceToken().getBpStationJwt(),
  ]
  const channel = new BroadcastChannel(SHARE_KEY_CHANNEL)
  channel.onmessage = async (event: MessageEvent) => {
    const data = event.data as { type?: unknown, id?: unknown } | null
    if (!data || data.type !== 'request' || typeof data.id !== 'string') return
    for (const get of getters) {
      let token: string | null = null
      try {
        token = await get()
      }
      catch { /* 次の種類を試す */ }
      if (token) {
        channel.postMessage({ type: 'token', id: data.id, token })
        return
      }
    }
  }
  return () => channel.close()
}
