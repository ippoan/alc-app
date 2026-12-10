import { SHARE_KEY_CHANNEL } from '~/utils/share-app'
import { isRemotePointer } from '~/utils/remote-pointer'
import { requestExtension } from '~/utils/alc-cam-extension'

/** ポインタを拡張に渡すときの返事の待ち (返事は使わない。溜めないよう短く) */
const POINTER_REPLY_TIMEOUT_MS = 1000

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
 * 同じチャネルで、画面共有を見ている管理者のリモートポインタ (`{type:'pointer', pointer}`、`utils/remote-pointer.ts`) も来る。
 * この PC の拡張 alc-cam に `cam_pointer` で渡す (拡張が host に渡し、host が画面に丸を描く)。拡張が無ければ何も起きない。
 * alc のウィンドウが複数開いていればそれぞれが渡す (同じ送り手の同じ位置なので、丸は 1 つのまま)。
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
    const data = event.data as { type?: unknown, id?: unknown, pointer?: unknown } | null
    if (data?.type === 'pointer' && isRemotePointer(data.pointer)) {
      void requestExtension({ type: 'cam_pointer', viewer_id: 'screen-share', pointer: data.pointer }, POINTER_REPLY_TIMEOUT_MS)
      return
    }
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
