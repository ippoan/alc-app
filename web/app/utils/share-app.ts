import type { RemotePointer } from '~/utils/remote-pointer'

/**
 * 画面共有のアプリ (`alc-share.…`) と alc (`alc.…`) の間で、端末の鍵を受け渡す取り決め。
 *
 * 画面共有のアプリは別ドメインなので、alc の端末の鍵 (運行管理者席・キオスク・測定台。多くは機体の署名で取る) を
 * 直接は読めない。次の順で、**その PC で開いている alc のウィンドウ**に鍵を出してもらう:
 *
 * 1. 画面共有のアプリが、見えない iframe で alc の静的ページ `/share-key.html` を開き、postMessage で頼む
 * 2. iframe (alc のオリジン) が BroadcastChannel {@link SHARE_KEY_CHANNEL} で、開いている alc のウィンドウに頼む
 *    (同じサイトなので iframe のストレージ・チャネルは alc のウィンドウと同じ区画)
 * 3. alc のウィンドウ (`useShareKeyResponder`) が鍵を取って返す
 * 4. iframe は **画面共有のアプリのオリジンにだけ** postMessage で返す
 *
 * iframe のページは Nuxt を通らない静的なページにしている — Nuxt のアプリを読み込むと、二重起動の検知のロック
 * (`alc-pwa:<役割>`。iframe も alc のウィンドウと同じ区画) や機体のシリアルに触ってしまう。
 * 静的ページ (`web/public/share-key.js`) はここの値を import できないので、同じ値を直に書いている — 変えるときは両方。
 */

/** alc のウィンドウ同士 (iframe を含む) で鍵を頼む・返すチャネル */
export const SHARE_KEY_CHANNEL = 'alc-share-key'

/** 画面共有のアプリ → iframe の頼み */
export const SHARE_KEY_REQUEST = 'alc-share-key-request'
/** iframe → 画面共有のアプリの返事 (`token` は取れなければ null) */
export const SHARE_KEY_RESPONSE = 'alc-share-key-response'

/** alc のホスト名の先頭のラベルと、画面共有のアプリのホスト名の先頭のラベルの対応 */
function swapHost(hostname: string, toShare: boolean): string {
  const labels = hostname.split('.')
  if (toShare) {
    // localhost (開発) は alc-share.localhost
    if (hostname === 'localhost') return 'alc-share.localhost'
    labels[0] = labels[0]!.replace(/^alc/, 'alc-share')
    return labels.join('.')
  }
  if (hostname === 'alc-share.localhost') return 'localhost'
  labels[0] = labels[0]!.replace(/^alc-share/, 'alc')
  return labels.join('.')
}

/** alc のオリジンから、画面共有のアプリのオリジン (`https://alc.ippoan.org` → `https://alc-share.ippoan.org`) */
export function shareAppOriginFor(alcOrigin: string): string {
  const url = new URL(alcOrigin)
  url.hostname = swapHost(url.hostname, true)
  return url.origin
}

/** 画面共有のアプリのオリジンから、alc のオリジン (`https://alc-share.ippoan.org` → `https://alc.ippoan.org`) */
export function alcOriginFor(shareOrigin: string): string {
  const url = new URL(shareOrigin)
  url.hostname = swapHost(url.hostname, false)
  return url.origin
}

/**
 * 画面共有のアプリ → iframe: 管理者のリモートポインタ (`utils/remote-pointer.ts`) を同じ PC の alc の画面へ。
 * iframe は BroadcastChannel {@link SHARE_KEY_CHANNEL} に `{type:'pointer', pointer}` で流し、alc の画面
 * (`useShareKeyResponder`) が拡張 alc-cam に渡す。返事は無い
 */
export const SHARE_POINTER = 'alc-share-pointer'

/** iframe へポインタを 1 通渡す (alc のオリジンにだけ) */
export function sendSharePointer(frame: Window, alcOrigin: string, pointer: RemotePointer): void {
  frame.postMessage({ type: SHARE_POINTER, pointer }, alcOrigin)
}

/** iframe の返事を待つ時間 (中継の待ち 10 秒より少し長く) */
export const SHARE_KEY_TIMEOUT_MS = 12000

/**
 * 中継の iframe に端末の鍵を頼む。返事は alc のオリジンからの、この頼みの id のものだけ受ける。
 * 取れなければ (返事が null・待ち切り) null
 */
export function requestShareKey(
  frame: Window,
  alcOrigin: string,
  host: Pick<Window, 'addEventListener' | 'removeEventListener' | 'setTimeout' | 'clearTimeout'> = window,
  timeoutMs: number = SHARE_KEY_TIMEOUT_MS,
): Promise<string | null> {
  const id = crypto.randomUUID()
  return new Promise((resolve) => {
    const finish = (token: string | null) => {
      host.removeEventListener('message', onMessage)
      host.clearTimeout(timer)
      resolve(token)
    }
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== alcOrigin) return
      const data = event.data as { type?: unknown, id?: unknown, token?: unknown } | null
      if (!data || data.type !== SHARE_KEY_RESPONSE || data.id !== id) return
      finish(typeof data.token === 'string' && data.token ? data.token : null)
    }
    const timer = host.setTimeout(() => finish(null), timeoutMs)
    host.addEventListener('message', onMessage)
    frame.postMessage({ type: SHARE_KEY_REQUEST, id }, alcOrigin)
  })
}
