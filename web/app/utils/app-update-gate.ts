/**
 * 本番が flip された (= 新しい Service Worker が waiting になった) ときに、
 * **いつ新版へ入れ替えるか**だけを決める純ロジック。
 *
 * ## なぜ要るか (Refs #338 の項目 5)
 *
 * キオスクは 24 時間タブを開いたまま運用されるので、deploy と必ず衝突する。
 * ところが `registerType: 'autoUpdate'` のままだと次の二択にしかならなかった:
 *
 * - **気づかない** — `@vite-pwa/nuxt` が `registration.update()` を呼ぶのは
 *   `client.periodicSyncForUpdates > 0` のときだけ。既定は `0` なので定期チェックが
 *   1 度も走らず、ナビゲーションしないタブは flip を永久に知らない。
 *   古い app shell を掴み続け、遅延ロードする chunk が 404 になる。
 * - **気づいた瞬間に壊れる** — `autoUpdate` の register は
 *   `wb.addEventListener('activated', … window.location.reload())` なので、
 *   新 SW が activate した瞬間に**問答無用でリロードする**。測定中・入力中でも飛ぶ。
 *
 * そこで `nuxt.config.ts` 側を `registerType: 'prompt'` + `periodicSyncForUpdates` に変え、
 * 「**検知はするが、適用するのはここが許したとき**」という形に分ける。
 *
 * ## いつ許すか — 「点呼の最初の画面に居るとき」だけ
 *
 * 無操作時間のしきい値では判定しない。無操作は**点呼の途中でも起こる**
 * (乗務員が席を外す / 血圧計の再ペアリングで手間取る / 運行管理者の応答待ち) ので、
 * そこでリロードすると走っている点呼が飛ぶ。
 *
 * 代わりに {@link KIOSK_FIRST_STEP} — **まだ何も始まっていない画面** — に居ることを条件にする。
 * この瞬間はリロードで失うものが構造的に無い。
 *
 * ## キオスクが載っていない画面 — 申告した画面だけ (Refs #345)
 *
 * 運行管理者席は遠隔点呼の呼び出しを待って**画面を開いたまま待機する**ので、キオスクと
 * まったく同じ形で古い app shell を掴み続ける。「人が開いて操作するのでナビゲーションが
 * 起きる」という前提は成り立たない。
 *
 * かといって「キオスクが載っていなければ安全」にすると**逆に倒れすぎる** — 編集中・
 * 保存中のシステム管理画面まで問答無用でリロードしてしまい、ここが避けたはずの事故を
 * 別の画面で再現する。なので **opt-in**: 画面が
 * {@link ~/composables/useKioskScreen.useKioskScreen} の口で「いま失うものが無い」と
 * 申告したときだけ安全とし、「いまは困る」が 1 件でもあれば止める (キオスクが載っている
 * ときも同じ)。**誰も申告しなければ従来どおり安全ではない** (fail-closed)。
 *
 * ## 告知の後にもう一度確かめる (Refs ippoan/alc-app#813)
 *
 * 安全と判定した瞬間に告知を出し、{@link APP_UPDATE_NOTICE_MS} 後に入れ替える。その猶予の間に
 * 免許証・指静脈など機体からの読み取りで点呼が始まることがある (画面は告知で覆われていても
 * 機体の読み取りは通る)。運行管理者席なら着信が来る。なので**猶予が明けたらもう一度
 * {@link isSafeToReload} を見て**、まだ安全なときだけ入れ替える。安全でなくなっていたら
 * 告知を消して待ちに戻り、次に安全になったときにまた告知から始める。
 *
 * ## 別のタブが使用中なら待つ (Refs ippoan/alc-app#1228)
 *
 * Service Worker は origin で 1 つなので、どれか 1 つのタブが入れ替えると**開いている全部のタブが
 * 読み直される**。触っているタブ (点呼簿など) の判定はそこでは通らない。なので使っているタブが
 * {@link APP_UPDATE_CHANNEL} で合図を送り、受けたタブは {@link APP_UPDATE_OTHER_TAB_MS} の間入れ替えない。
 * 合図を送るかは**自分のタブの材料だけ**で決める (`otherTabInUse` を含めると、安全なタブどうしが止め合う)。
 *
 * DOM / Nuxt に触る wiring は `~/plugins/app-update.client.ts` 側。ここは副作用を
 * すべて {@link AppUpdateGateDeps} で受け取る純ロジックに保つ。
 */

/** 「まだ何も始まっていない画面」= `useTenkoKiosk` の `step` の初期値 (NFC 待ち)。 */
export const KIOSK_FIRST_STEP = 'nfc'

/** 新版が出ていないかを見に行く間隔 (ms)。 */
export const APP_UPDATE_TICK_MS = 30 * 1000

/** 告知を出してから実際に入れ替えるまでの猶予 (ms)。無言で飛ばさないための間。 */
export const APP_UPDATE_NOTICE_MS = 4 * 1000

/** 入れ替えの直前に画面へ出す文言。**次に何が起きるかまで書く** (Refs #329)。 */
export const APP_UPDATE_NOTICE_MESSAGE = '新しいバージョンがあります。読み込み直します'

/** リロード理由の記録に使う種別 (`[RELOAD-DETECT]` のログに出る)。 */
export const APP_UPDATE_RELOAD_REASON = 'pwa-update'

/** 使用中の合図を送り合う BroadcastChannel の名前。中身は合図の種類 ({@link AppUpdateSignal}) だけ。 */
export const APP_UPDATE_CHANNEL = 'alc-app-update'

/** `in-use` = このタブは使用中 / `query` = 使用中のタブは居るか (読み込み直後に 1 回聞く) */
export interface AppUpdateSignal {
  type: 'in-use' | 'query'
}

/** 別のタブから使用中の合図を受けてから、入れ替えを待つ長さ (ms)。 */
export const APP_UPDATE_OTHER_TAB_MS = 5 * 60 * 1000

/** 操作のたびに送る合図の間引き (ms)。 */
export const APP_UPDATE_SIGNAL_THROTTLE_MS = 10 * 1000

/** キオスク画面の現在地。載っていなければ `null` で表す。 */
export interface KioskScreen {
  /** `useTenkoKiosk` の `step`。 */
  step: string
  /**
   * 最初の画面に見えても手が離せない状態か。
   *
   * - 読み込み中 (`isLoading`) — NFC の照会などが飛ぶ
   *
   * **「最初の画面に見える状態」の定義が後から動いても誤認しない**よう明示的に持つ。
   */
  busy: boolean
}

/**
 * 新版があるのに入れ替えられない状態がこれだけ続いたら、理由を 1 回だけログに出す (ms)。
 * 何日も古い版のまま動いていた端末で、どの条件が止めていたのかを後から読めるようにする
 * (Refs ippoan/alc-app#813)。
 */
export const APP_UPDATE_STUCK_WARN_MS = 30 * 60 * 1000

/** {@link isSafeToReload} が見る材料をひとまとめにしたもの。 */
export interface ReloadContext {
  /** いま載っているキオスク画面。載っていなければ `null`。 */
  screen: KioskScreen | null
  /** 「いまリロードして失うものが無い」と申告している component の数 (Refs #345)。 */
  safe: number
  /** 「いまリロードされると困る」と申告している component の数 (Refs #345)。 */
  blocked: number
  /** 同じ PC の別のタブが使用中か。plugin だけが足す (無ければ使用中でない扱い)。 */
  otherTabInUse?: boolean
}

/**
 * {@link isSafeToReload} の答え。安全でないときは**どの条件で止めたか**を持つ
 * (`blocked` / `screen=<step>` (+ ` busy`) / `no-safe` / `other-tab`)。理由はログにだけ使う。
 */
export type ReloadVerdict = { safe: true } | { safe: false, reason: string }

/**
 * いまリロードして失うものが無いか。
 *
 * - キオスクが載っている → 「最初の画面かつ手が離せる」ときだけ
 * - 載っていない → **安全の申告が 1 件以上**あるときだけ
 *   (誰も申告していない画面は従来どおり対象外)
 * - **どちらでも、拒否が 1 件でもあれば止める** — 拒否はキオスクの外からも立つ
 *   (待機中のキオスクの端末が画面共有をしている、など。Refs ippoan/alc-app#387)
 * - 自分のタブが安全でも、**別のタブが使用中なら止める**。最後に見る
 *   (先に見ると `no-safe` が隠れ、`applyNow` の `unsupported_screen` が `not_safe` に変わる)
 */
export function isSafeToReload(context: ReloadContext): ReloadVerdict {
  const own = ownVerdict(context)
  return own.safe && context.otherTabInUse ? { safe: false, reason: 'other-tab' } : own
}

/** 自分のタブの材料だけの判定。 */
function ownVerdict(context: ReloadContext): ReloadVerdict {
  if (context.blocked > 0) return { safe: false, reason: 'blocked' }
  const screen = context.screen
  if (screen !== null) {
    if (screen.step === KIOSK_FIRST_STEP && !screen.busy) return { safe: true }
    return { safe: false, reason: `screen=${screen.step}${screen.busy ? ' busy' : ''}` }
  }
  return context.safe > 0 ? { safe: true } : { safe: false, reason: 'no-safe' }
}

export interface AppUpdateGateDeps {
  /** いまの判定材料 (キオスクの現在地と、画面からの申告数)。 */
  context: () => ReloadContext
  /** 告知から入れ替えまでの猶予 (ms)。既定は {@link APP_UPDATE_NOTICE_MS}。 */
  noticeMs: number
  /** 新版がある旨を画面に出す。 */
  notice: (message: string) => void
  /** 告知を消す。猶予の間に安全でなくなって入れ替えを取り消したときに呼ぶ。 */
  clearNotice: () => void
  /** 入れ替え (= リロード) の直前にやること。grace 送信とリロード理由の記録。 */
  beforeApply: () => void
  /** 待機中の Service Worker を実際に有効化する (これがページをリロードする)。 */
  apply: () => void
  /** `noticeMs` 後に呼び出す予約。 */
  schedule: (fn: () => void, ms: number) => void
  /** いまの時刻 (ms)。入れ替えられない状態が続いた長さを測る。 */
  now: () => number
  /**
   * 新版があるのに {@link APP_UPDATE_STUCK_WARN_MS} 以上入れ替えられないときに、
   * 止めている理由を渡して **1 回だけ**呼ぶ。
   */
  warnStuck: (reason: string) => void
}

/** {@link AppUpdateGate.tick} の判定結果。ログとテストのために返す。 */
export type AppUpdateTickResult =
  /** 新版はまだ無い。 */
  | 'no-update'
  /** 新版はあるが、いま飛ばすと失うものがある (点呼の途中 / 誰も安全と申告していない画面)。 */
  | 'not-safe'
  /** 告知を出して、猶予後の確かめ直しを予約した。 */
  | 'applying'
  /** 既に予約済み (告知の猶予中)。 */
  | 'already-applying'

/**
 * {@link AppUpdateGate.applyNow} の答え。`no_update` = waiting の新しい版が無い /
 * `not_safe` = いま入れ替えると失うものがある / `unsupported_screen` = 入れ替えを許す画面でない
 * (どの画面も「安全」を申告していない。{@link isSafeToReload} の `no-safe`) / `ready` = 入れ替えられる (判定だけのとき) / `applied` = 入れ替えた
 */
export type AppUpdateApplyNowResult = 'no_update' | 'not_safe' | 'unsupported_screen' | 'ready' | 'applied'

export interface AppUpdateGate {
  /** 新しい Service Worker が waiting になった。 */
  markUpdateAvailable: () => void
  /** 条件が揃っていれば告知 → 猶予後の確かめ直しを予約する。 */
  tick: () => AppUpdateTickResult
  /**
   * 管理者が「画面を更新」を押したときの入口 (Refs ippoan/alc-app#813)。判定は {@link tick} と同じ
   * (新版があり、かつ {@link isSafeToReload} が許す) だが、**告知と猶予を飛ばして**その場で 1 回だけ入れ替える
   * (明示的に押した操作なので)。`dry` なら判定だけして入れ替えない (返事を送り終えてから入れ替えるため)
   */
  applyNow: (dry: boolean) => AppUpdateApplyNowResult
}

/**
 * 「新版があり、かつ {@link isSafeToReload} が許す」ときだけ入れ替えるゲートを作る。
 *
 * 安全なら告知を出し、{@link AppUpdateGateDeps.noticeMs} 後に**もう一度確かめる**。
 * そのときも安全なら入れ替え、安全でなくなっていれば (猶予の間に点呼が始まった・着信が来た)
 * 告知を消して `applying` から待ちに戻る。新版ありの状態は保つので、次の tick で安全に
 * なればまた告知から始まる。
 */
export function createAppUpdateGate(deps: AppUpdateGateDeps): AppUpdateGate {
  let updateAvailable = false
  let applying = false
  /** 新版を初めて「入れ替えられない」と判定した時刻。新版が出るまでは `null`。 */
  let notSafeSince: number | null = null
  let warnedStuck = false

  return {
    markUpdateAvailable: () => {
      updateAvailable = true
    },

    tick: () => {
      if (applying) return 'already-applying'
      if (!updateAvailable) return 'no-update'
      const verdict = isSafeToReload(deps.context())
      if (!verdict.safe) {
        // 新版が出てから初めて入れ替えられないと判定した時刻を測る起点
        // (告知の後に取り消して戻ってきた場合も、最初の起点のまま数える)
        const now = deps.now()
        notSafeSince ??= now
        if (!warnedStuck && now - notSafeSince >= APP_UPDATE_STUCK_WARN_MS) {
          warnedStuck = true
          deps.warnStuck(verdict.reason)
        }
        return 'not-safe'
      }

      applying = true
      deps.notice(APP_UPDATE_NOTICE_MESSAGE)
      deps.schedule(() => {
        // 猶予の間に機体の読み取りで点呼が始まる・着信が来ることがあるので、もう一度見る
        if (!isSafeToReload(deps.context()).safe) {
          deps.clearNotice()
          applying = false
          return
        }
        deps.beforeApply()
        deps.apply()
      }, deps.noticeMs)
      return 'applying'
    },

    applyNow: (dry) => {
      if (!updateAvailable) return 'no_update'
      const verdict = isSafeToReload(deps.context())
      // 誰も「安全」を申告していない画面 (運行管理者の点呼タブ・管理者の画面など) は、空いていても入れ替えない。
      // 使用中 (点呼の途中・入力の途中) と分けて返し、管理画面に「画面が違う」と出させる
      if (!verdict.safe) return verdict.reason === 'no-safe' ? 'unsupported_screen' : 'not_safe'
      if (dry) return 'ready'
      // 以後の tick が告知を重ねないように
      applying = true
      deps.beforeApply()
      deps.apply()
      return 'applied'
    },
  }
}
