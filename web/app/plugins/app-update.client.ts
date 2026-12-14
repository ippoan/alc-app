/**
 * 本番が flip されたとき、開きっぱなしのキオスクが古い app shell を掴み続けないようにする
 * plugin (Refs ippoan/alc-app#338 の項目 5)。
 *
 * `nuxt.config.ts` の `pwa.registerType: 'prompt'` + `pwa.client.periodicSyncForUpdates`
 * と対。あちらが**検知**を担い (新 SW を waiting にして `$pwa.needRefresh` を立てる)、
 * ここが**いつ適用するか**を決める。判定そのものは `~/utils/app-update-gate` の純ロジックで、
 * 「点呼の最初の画面に居る = リロードで失うものが無い」ときだけ通す。キオスクの載っていない
 * 画面 (運行管理者席など) は、その画面が自分で「安全」と申告したときだけ (Refs #345)。
 *
 * `autoUpdate` に戻してはいけない — あちらの register は新 SW の `activated` で
 * 即 `window.location.reload()` するので、**測定中・入力中でも問答無用で飛ぶ。**
 *
 * `$pwa` は `@vite-pwa/nuxt` が `enforce: 'post'` で provide する。plugin の登録順に
 * 依存しないよう `dependsOn` は使わず、**tick のたびに遅延で引く**。PWA が無効な
 * 環境 (dev / テスト) では `$pwa` が生えないので、その場合は何もしない。
 */

import {
  APP_UPDATE_NOTICE_MS,
  APP_UPDATE_RELOAD_REASON,
  APP_UPDATE_TICK_MS,
  createAppUpdateGate,
  type AppUpdateApplyNowResult,
} from '~/utils/app-update-gate'
import { readReloadContext } from '~/composables/useKioskScreen'
import { RELOAD_REASON_KEY } from '~/utils/reload-reason'

/** 「画面を更新」でその場で新しい版を見に行ったあと、waiting になるのを待つ間隔と上限 (管理画面は 60 秒待つ) */
export const APP_UPDATE_CHECK_POLL_MS = 500
export const APP_UPDATE_CHECK_MAX_MS = 20_000
/**
 * 読み込み直した直後とみなす長さ。この間に新しい Service Worker が waiting になったら、告知を出さずに
 * その場で入れ替える。画面 (app shell) は Service Worker を通さず毎回ネットから取るので、読み込み直した画面は
 * もう新しい版になっている。それでも裏の Service Worker は読み込みのあとに入れ替わるため、そのまま待たせると
 * 新しい版の画面に「新しいバージョンがあります」が後から出ていた
 */
export const APP_UPDATE_FRESH_LOAD_MS = 90_000

/** 告知を出す要素の id (二重挿入の抑止に使う)。 */
const NOTICE_ID = 'app-update-notice'

const NOTICE_STYLE =
  'position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;'
  + 'padding:1.5rem;text-align:center;background:rgba(255,255,255,0.95);color:#111111;'
  + 'font-size:1.25rem;line-height:1.6'

/**
 * `$pwa` のうちここが使う部分だけ。型は @vite-pwa/nuxt 側に依存させない。
 *
 * **`needRefresh` は ref ではなく真偽値そのもの** — @vite-pwa/nuxt は `$pwa` を
 * `reactive({ needRefresh, … })` で provide するので、中の ref は剥がれて見える。
 * `.value` を読むと常に `undefined` になり、新版を 1 度も検知できない
 * (本番のどの端末でも入れ替えが 1 回も走っていなかった。Refs ippoan/alc-app#813)。
 */
interface PwaLike {
  needRefresh: boolean
  updateServiceWorker: (reloadPage?: boolean) => void
}

/** 新版がある旨を画面に出す (無言で飛ばさない)。 */
function renderNotice(message: string): void {
  if (document.getElementById(NOTICE_ID)) return

  const el = document.createElement('div')
  el.id = NOTICE_ID
  el.setAttribute('style', NOTICE_STYLE)
  el.textContent = message
  document.body.appendChild(el)
}

/** 告知を消す (猶予の間に安全でなくなって入れ替えを取り消したとき)。 */
function clearNotice(): void {
  document.getElementById(NOTICE_ID)?.remove()
}

export default defineNuxtPlugin({
  name: 'app-update',
  enforce: 'post',
  setup(nuxtApp) {
    const loadedAt = Date.now()
    const pwaOf = (): PwaLike | undefined =>
      (nuxtApp as unknown as { $pwa?: PwaLike }).$pwa

    const gate = createAppUpdateGate({
      context: readReloadContext,
      noticeMs: APP_UPDATE_NOTICE_MS,
      notice: renderNotice,
      clearNotice,
      beforeApply: () => {
        const at = new Date().toLocaleTimeString('ja-JP')
        sessionStorage.setItem(RELOAD_REASON_KEY, `${APP_UPDATE_RELOAD_REASON} at ${at}`)
        console.warn(`[RELOAD-DETECT] ${at} ${APP_UPDATE_RELOAD_REASON}: applying waiting service worker`)
        // event handler の中では Nuxt の context が無いので明示的に載せる
        // (握っている警告デバイス / CoreS3 を意図的リロードで鳴らさないため)
        void nuxtApp.runWithContext(() => useAlarmDevice().notifyIntentionalReload())
      },
      // `updateServiceWorker()` が skipWaiting を送り、controlling でページがリロードされる
      apply: () => pwaOf()?.updateServiceWorker(),
      schedule: (fn, ms) => { window.setTimeout(fn, ms) },
      now: () => Date.now(),
      // `[RELOAD-DETECT]` の行は appConsoleCapture が signaling の /device-log へ上げる
      warnStuck: (reason) => { console.warn(`[RELOAD-DETECT] pwa-update waiting not-safe ${reason}`) },
    })

    /** 新しい版が waiting になっていれば gate に伝える (SW の update 確認はしない。定期の確認に任せる) */
    const syncUpdateAvailable = () => {
      if (pwaOf()?.needRefresh === true) gate.markUpdateAvailable()
    }

    window.setInterval(() => {
      syncUpdateAvailable()
      // 読み込み直した直後なら、画面はもう新しい版。裏の Service Worker だけを告知なしで入れ替える
      // (入れ替えると 1 回読み込み直る。安全でなければ applyNow は何もせず、いつもの告知の流れに任せる)
      if (Date.now() - loadedAt <= APP_UPDATE_FRESH_LOAD_MS && gate.applyNow(false) === 'applied') {
        console.warn('[RELOAD-DETECT] pwa-update applied right after load (page already fresh)')
        return
      }
      gate.tick()
    }, APP_UPDATE_TICK_MS)

    return {
      provide: {
        /** 管理者の「画面を更新」(遠隔命令 `page_update`) の入口 (Refs ippoan/alc-app#813)。`~/utils/kiosk-remote` が使う */
        appUpdate: {
          applyNow: (dry: boolean): AppUpdateApplyNowResult => {
            syncUpdateAvailable()
            return gate.applyNow(dry)
          },
          /**
           * 定期の確認 (5 分おき) を待たずに、その場で新しい版を見に行く (Refs ippoan/alc-app#813)。
           * 見つかれば新しい Service Worker が waiting になり `$pwa.needRefresh` が立つので、それを最大 20 秒待つ。
           * 立ったら true。Service Worker が無い・見に行けない・時間切れは false
           */
          checkForUpdate: async (): Promise<boolean> => {
            const registration = await navigator.serviceWorker?.getRegistration().catch(() => undefined)
            if (!registration) return false
            try {
              await registration.update()
            }
            catch (e) {
              console.warn('[RELOAD-DETECT] pwa-update check failed', e)
              return false
            }
            for (let waited = 0; pwaOf()?.needRefresh !== true; waited += APP_UPDATE_CHECK_POLL_MS) {
              if (waited >= APP_UPDATE_CHECK_MAX_MS) return false
              await new Promise<void>(resolve => window.setTimeout(resolve, APP_UPDATE_CHECK_POLL_MS))
            }
            return true
          },
        },
      },
    }
  },
})
