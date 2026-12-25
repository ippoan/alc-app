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
 * どれか 1 つのタブが入れ替えると全部のタブが読み直されるので、使っているタブは BroadcastChannel で
 * 合図を送り、受けたタブは入れ替えを待つ (Refs ippoan/alc-app#1228。理由は `~/utils/app-update-gate`)。
 *
 * `$pwa` は `@vite-pwa/nuxt` が `enforce: 'post'` で provide する。plugin の登録順に
 * 依存しないよう `dependsOn` は使わず、**tick のたびに遅延で引く**。PWA が無効な
 * 環境 (dev / テスト) では `$pwa` が生えないので、その場合は何もしない。
 */

import {
  APP_UPDATE_CHANNEL,
  APP_UPDATE_NOTICE_MS,
  APP_UPDATE_OTHER_TAB_MS,
  APP_UPDATE_RELOAD_REASON,
  APP_UPDATE_SIGNAL_THROTTLE_MS,
  APP_UPDATE_TICK_MS,
  createAppUpdateGate,
  isSafeToReload,
  type AppUpdateApplyNowResult,
  type AppUpdateSignal,
} from '~/utils/app-update-gate'
import { ACTIVITY_EVENTS } from '~/composables/useBtLogin'
import { readReloadContext } from '~/composables/useKioskScreen'
import { reloadPage } from '~/utils/page-reload'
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

/** 使用中の合図のチャネル。無い・作れない環境では `null` (合図なしで今までどおり動く)。 */
function openChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null
  try {
    return new BroadcastChannel(APP_UPDATE_CHANNEL)
  }
  catch {
    return null
  }
}

/**
 * 使用中の合図を別のタブと送り合う (Refs ippoan/alc-app#1228)。送るかは自分のタブの材料だけで決める。
 *
 * - 途中の仕事がある (`blocked` / `screen=…`) → 操作が無くても `tick` のたびに送る
 *   (機体の読み取り・応答待ちでは画面の操作が出ない)
 * - 安全の申告が無いだけ (`no-safe`。点呼簿の閲覧など) → 利用者の操作があったときに送る
 * - 安全 → 送らない
 */
function createTabSignal(): { tick: () => void, otherTabInUse: () => boolean } {
  const channel = openChannel()
  if (!channel) return { tick: () => {}, otherTabInUse: () => false }

  let receivedAt = -Infinity
  let sentAt = -Infinity
  let activeAt = -Infinity

  const post = (type: AppUpdateSignal['type']) => channel.postMessage({ type } satisfies AppUpdateSignal)
  const sendInUse = () => {
    sentAt = Date.now()
    post('in-use')
  }
  /** 操作が無くても使用中とみなす (途中の仕事がある) か */
  const isWorking = () => {
    const own = isSafeToReload(readReloadContext())
    return !own.safe && own.reason !== 'no-safe'
  }

  channel.onmessage = (event: MessageEvent) => {
    const type = (event.data as Partial<AppUpdateSignal> | null)?.type
    if (type === 'in-use') receivedAt = Date.now()
    if (type !== 'query' || isSafeToReload(readReloadContext()).safe) return
    if (isWorking() || Date.now() - activeAt <= APP_UPDATE_OTHER_TAB_MS) sendInUse()
  }

  const onActivity = () => {
    activeAt = Date.now()
    if (activeAt - sentAt < APP_UPDATE_SIGNAL_THROTTLE_MS) return
    if (!isSafeToReload(readReloadContext()).safe) sendInUse()
  }
  // scroll は bubble しないので capture で受ける (表の中のスクロールも操作に数える)
  for (const event of ACTIVITY_EVENTS) window.addEventListener(event, onActivity, { passive: true, capture: true })

  // 読み込む前から使っていたタブを知る (読み込み直後の入れ替えで飛ばさないため)
  post('query')

  return {
    tick: () => { if (isWorking()) sendInUse() },
    otherTabInUse: () => Date.now() - receivedAt <= APP_UPDATE_OTHER_TAB_MS,
  }
}

/** 試験は `run` を差し替える (`location.reload` は試験の環境で呼べない) */
export const appReload = { run: reloadPage }

export default defineNuxtPlugin({
  name: 'app-update',
  enforce: 'post',
  setup(nuxtApp) {
    const loadedAt = Date.now()
    const pwaOf = (): PwaLike | undefined =>
      (nuxtApp as unknown as { $pwa?: PwaLike }).$pwa

    const tabSignal = createTabSignal()

    const gate = createAppUpdateGate({
      context: () => ({ ...readReloadContext(), otherTabInUse: tabSignal.otherTabInUse() }),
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
      tabSignal.tick()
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
          /** 管理者の「強制で開き直す」(遠隔命令 `page_reload`)。F5 と同じ。開き直せば最新の版になる (断るかは `~/utils/kiosk-remote`) */
          reloadNow: (): void => {
            const at = new Date().toLocaleTimeString('ja-JP')
            sessionStorage.setItem(RELOAD_REASON_KEY, `remote-reload at ${at}`)
            console.warn(`[RELOAD-DETECT] ${at} remote-reload: requested by admin`)
            void nuxtApp.runWithContext(() => useAlarmDevice().notifyIntentionalReload())
            appReload.run()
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
