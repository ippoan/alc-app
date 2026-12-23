import { SHARE_KEY_CHANNEL } from '~/utils/share-app'
import { isRemotePointer } from '~/utils/remote-pointer'
import { requestExtension } from '~/utils/alc-cam-extension'

/** ポインタを拡張に渡すときの返事の待ち (返事は使わない。溜めないよう短く) */
const POINTER_REPLY_TIMEOUT_MS = 1000

/**
 * 管理者のマウスを拡張へ渡す alc のウィンドウを 1 つに絞る Web Lock の名前。持っているウィンドウだけが渡し、
 * 閉じたら待っている次のウィンドウが引き継ぐ (click が開いているウィンドウの数だけ押されないように)
 */
export const SHARE_POINTER_LOCK = 'alc-share-pointer-forwarder'

/**
 * この PC の端末の鍵を、運行管理者席 → キオスク → 測定台 の順に取る (画面共有の screen-sys- の部屋に入る鍵)。
 * どれも取れなければ null。画面共有のアプリへの受け渡し (下) と、alc の画面の右下の「画面共有 システム管理者」
 * (`ScreenShareSender to="sysadmin"`) の両方が使う
 */
export async function getShareKey(): Promise<string | null> {
  const getters: Array<() => Promise<string | null>> = [
    () => useManagerDeviceToken().getManagerJwt(),
    () => useDeviceToken().getDeviceJwt(),
    () => useBpStationDeviceToken().getBpStationJwt(),
  ]
  for (const get of getters) {
    try {
      const token = await get()
      if (token) return token
    }
    catch { /* 次の種類を試す */ }
  }
  return null
}

/**
 * alc のウィンドウで共有しているときに届いた管理者のマウスを、画面共有のアプリから届いたときと同じチャネルに流す。
 * Web Lock {@link SHARE_POINTER_LOCK} を持つ alc のウィンドウ (自分のこともある) が拡張へ渡す (click が 2 回押されない)
 */
export function forwardSharePointer(pointer: unknown): void {
  // ホイールは USB でつないだ携帯の共有だけのもの。PC の拡張の取り決めには無い
  if ((pointer as { t?: unknown } | null)?.t === 'wheel') return
  if (typeof BroadcastChannel === 'undefined') return
  const channel = new BroadcastChannel(SHARE_KEY_CHANNEL)
  channel.postMessage({ type: 'pointer', pointer })
  channel.close()
}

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
 * この PC の拡張 alc-cam に `cam_pointer` で渡す (拡張が host に渡し、host がこの PC のカーソルを動かし押す)。拡張が無ければ何も起きない。
 * alc のウィンドウが複数開いていても、渡すのは Web Lock {@link SHARE_POINTER_LOCK} を持つ 1 つだけ (click が 2 回押されない)。
 * Web Lock の無いブラウザでは自分が渡す。
 *
 * `app.vue` が 1 回だけ呼ぶ (画面共有のアプリのドメインでは呼ばない)。呼ぶと止める関数を返す。
 */
export function installShareKeyResponder(): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => {}
  const channel = new BroadcastChannel(SHARE_KEY_CHANNEL)
  // 拡張へ渡す役: Web Lock を取れたら (前の持ち主が閉じたら) 自分。止めるまで持ち続ける
  let forwarder = !navigator.locks
  let stopped = false
  let releaseLock = () => {}
  void navigator.locks?.request(SHARE_POINTER_LOCK, () => new Promise<void>((resolve) => {
    // 止めた後に回ってきたらすぐ返す (次のウィンドウへ)
    if (stopped) return resolve()
    forwarder = true
    releaseLock = resolve
  }))
  channel.onmessage = async (event: MessageEvent) => {
    const data = event.data as { type?: unknown, id?: unknown, pointer?: unknown } | null
    if (data?.type === 'pointer') {
      if (!forwarder || !isRemotePointer(data.pointer)) return
      void requestExtension({ type: 'cam_pointer', viewer_id: 'screen-share', pointer: data.pointer }, POINTER_REPLY_TIMEOUT_MS)
      return
    }
    if (!data || data.type !== 'request' || typeof data.id !== 'string') return
    const token = await getShareKey()
    if (token) channel.postMessage({ type: 'token', id: data.id, token })
  }
  return () => {
    stopped = true
    channel.close()
    releaseLock()
  }
}
