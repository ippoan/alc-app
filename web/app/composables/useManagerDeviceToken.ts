/**
 * 運行管理者席の警告デバイス (VoiceS3R) の鍵で、**運行管理者用**の短命 device JWT を取る
 * (Refs ippoan/alc-app#337、サーバ側は ippoan/auth-worker#573)。
 *
 * ## なぜ要るか
 *
 * 運行管理者タブは **NFC/社員番号 + 顔認証**で入る設計で、**admin browser JWT を持たない**
 * (`RoleAuthGate.vue` 冒頭:「Google ログイン単独では通過不可」「Google ログインリンクは
 * admin タブ専用 — manager タブでは表示しないこと (バイパス防止)」)。そのため予定管理の
 * API は端末の鍵の経路 (`/device-data-proxy`) を通るが、そこに載っていたのは
 * **キオスクの鍵 (`device-kiosk`)** で、その許可表 (`KIOSK_ROUTES`) に平の
 * `GET /api/tenko/schedules` が無いため 403 になっていた。
 *
 * **キオスクの鍵に予定 CRUD を与えるのは誤り** (端末の鍵が盗まれたら予定が触れてしまう)。
 * 正しくは**運行管理者席の鍵に専用の用途と role を立てる** — それが auth-worker#573:
 *
 * ```
 * GET  /device/alarm-nonce?usage=tenko-manager        → { nonce }
 * POST /device/alarm-token {nonce,pubkey,sig,usage}   → { access_token, expires_in }  (900s)
 * ```
 *
 * - **`usage` は nonce 側 (query) と token 側 (body) の両方に要る** (片方だけだと 401)。
 * - **署名対象は従来どおり** (`AUTH SIGN <nonce>` への ed25519 署名)。**firmware は無変更**。
 * - 出る JWT の role は `device-tenko-manager` で、`/device-data-proxy` で通せるのは
 *   **予定の口だけ**。**`usage` 省略時は従来どおり `kiosk`** に解決するので、
 *   **既存の CoreS3 (キオスク) 経路は 1 文字も変わらない**。
 *
 * ## 署名を頼む相手 — VoiceS3R は既に `AUTH SIGN` に答える
 *
 * #214 の旧管理者ログイン (#353-8 で廃止) がまさに VoiceS3R で署名させている経路で、
 * `utils/alarm-sign.ts` の共有署名関数は **#234-2 で送り先が引数化済み**、
 * かつ**既定値が `useAlarmDevice().request` (= VoiceS3R)**。だからここは既定値のまま使う
 * — **新しいシリアル経路も firmware 変更も要らない**。
 *
 * `useDeviceToken.ts` 冒頭の「警告デバイス (VoiceS3R) は…認証には使わない (Refs #234)」は
 * 「**キオスクの短命 JWT** の署名相手を VoiceS3R ではなく CoreS3 にする」という決定であって、
 * 「VoiceS3R が署名できない」ではない (#214 は今も VoiceS3R で署名している)。ここは
 * **別の用途 (`tenko-manager`) の別のトークン**なので抵触しない。
 *
 * ## VoiceS3R の無い席は Vein Base に頼む
 *
 * Vein Base (`useVeinSerial`。alc-app のほかの所では Vein Station と呼ぶ機体) も共通の console で
 * `AUTH SIGN` に答える。VoiceS3R が繋がっていれば今までどおり VoiceS3R、繋がっていなければ Vein に
 * 署名させる (どちらで頼むかは 1 回の取得の初めに決める)。Vein の鍵を運行管理者席として使うには、
 * `/device/setup` で用途「運行管理者席」で登録しておく (1 つの鍵は 1 つの用途だけなので、その Vein は
 * キオスクの鍵には使えない)。Vein のポートはキオスクの鍵の署名 (`useDeviceToken`) と共有で、
 * 同時に 1 件しか応答を待てないため、空くまで待ってから送る (`requestWhenFree`)。
 *
 * ## キオスクとは完全に別勘定
 *
 * cache・single-flight・抑止 (backoff)・失敗理由は**すべてこのモジュールに閉じる**。
 * `useDeviceToken.ts` は 1 文字も触らない — キオスクの点呼 (`useTenkoKiosk.ts`) が
 * 運行管理者トークンを掴むことは構造上ありえない (`api.ts` の `scope` も参照)。
 * storage には一切書かない (VoiceS3R を抜けば期限切れとともに消える)。
 */
import { ref, readonly, watch } from 'vue'
import { signAlarmDeviceNonce } from '~/utils/alarm-sign'
import { requestWhenFree } from '~/utils/serial-request-when-free'
import { withTimeout, AUTH_WORKER_FETCH_TIMEOUT_MS } from '~/utils/fetch-timeout'
import { noteDeviceToken } from '~/utils/token-selection'

/** auth-worker#573 が運行管理者席の鍵に割り当てた用途。nonce (query) と token (body) の両方で使う。 */
export const MANAGER_KEY_USAGE = 'tenko-manager'

/** `expires_in` 欠落時の fallback TTL (秒。auth-worker#573 の 900s と同値) */
const DEFAULT_TTL_SECONDS = 900
/** 期限ギリギリの token を返さないための手前マージン (ms) */
const REFRESH_BEFORE_MS = 60_000
/** 失敗してから、これだけ再試行しない (ms)。`useDeviceToken` の CoreS3 抑止と同じ長さ */
const BACKOFF_MS = 60_000
/** Vein のポートがほかの要求 (キオスクの鍵の署名、最大 10 秒) の応答待ちのとき、呼び直す間隔と待つ上限 (ms) */
const VEIN_BUSY_RETRY_MS = 300
const VEIN_BUSY_WAIT_MS = 12_000

/**
 * どの段で落ちたか (`useDeviceToken.DeviceTokenFailureStage` と同じ流儀)。
 * - `no-alarm-device`: VoiceS3R も Vein Base も USB で繋がっていない (署名を頼む相手が居ない)
 * - `nonce`: `/device/alarm-nonce?usage=...` の取得
 * - `sign`: VoiceS3R (無ければ Vein Base) への署名要求 (`AUTH SIGN`)
 * - `token-exchange`: `/device/alarm-token` の交換 (**鍵が用途「運行管理者席」で未登録なら 401 でここ**)
 */
export type ManagerTokenFailureStage = 'no-alarm-device' | 'nonce' | 'sign' | 'token-exchange'

// --- module スコープ (運行管理者席の PC に 1 つ。キオスクの cache とは別物) ---
const cachedJwt = ref<string | null>(null)
let cachedExpMs = 0
// このトークンが dev端末のものかを、送るトークンの選択 (`~/utils/token-selection`) が**同期で**
// 読めるようにする (Refs ippoan/alc-app#387)。cache の書き換え・破棄のすべてに追従する。
// 取得の経路・タイミングは変えない (見ているだけ)
watch(cachedJwt, token => noteDeviceToken('manager-device', token), { flush: 'sync' })
/**
 * 警告デバイスの切断による期限 (ms epoch)。入っていなければ null (Refs ippoan/alc-app#387)。
 *
 * USB が切れてから一定の時間が過ぎたら、手元のトークンを使うのをやめる (`useAlarmWatch` が入れ、
 * 繋がり直したら外す)。**期限 (`cachedExpMs`) を切り詰めるだけで、`cachedJwt` は捨てない** —
 * 捨てると開発用の印が落ち (上の watch)、送る側が席の鍵ではない別の経路を選んでしまう。
 * 期限が過ぎた後は自然な期限切れと同じ道を通る (取り直し → USB が無ければ `no-alarm-device` で null)。
 */
let disconnectDeadlineMs: number | null = null
/** 切断による期限が入っていれば、cache の期限を「その時刻ちょうどで使えなくなる」所まで切り詰める */
function clampToDisconnectDeadline(): void {
  if (disconnectDeadlineMs === null) return
  cachedExpMs = Math.min(cachedExpMs, disconnectDeadlineMs + REFRESH_BEFORE_MS)
}
let inFlight: Promise<string | null> | null = null
const backoffUntil = ref(0)
const lastError = ref<string | null>(null)
const lastFailureStage = ref<ManagerTokenFailureStage | null>(null)
const lastFailureStatus = ref<number | null>(null)
/**
 * 直近に終わった取得が失敗だったか。`lastFailureStage` は取得を始めた時点で消えるので、
 * 取り直しの最中も「まだ失敗のまま」と読めるように別に持つ ({@link useManagerDeviceToken} の `isKeyLapsed`)
 */
let lastMintFailed = false
/**
 * トークンが**失敗の後に取れた**回数 (Refs ippoan/alc-app#387)。席の鍵で読む画面が、取れなかった
 * ときの表示を読み直す合図に watch する (`TenkoItAdminView` / `TenkoScheduleManager`)。
 *
 * 増えるのは「直前の結果が失敗 (警告デバイスが未接続だった回を含む) で、今回 取れた」ときだけ。
 * 失敗を挟まない取り直し (期限切れ)・cache から返した回・失敗では増えない — 成功のたびに増やすと、
 * 画面自身の要求や約 14 分ごとの取り直しでも読み直しが走ってしまう。
 * 出すのは回数だけ (トークンの値・期限は出さない)。
 */
const managerJwtRecoveredCount = ref(0)

/**
 * 失敗を 1 行だけコンソールに出す。**出すのは段と HTTP status だけ** —
 * token・nonce・署名・pubkey は先頭数文字でも出さない (`useDeviceToken` の
 * `warnCoreS3Failure` と同じ方針)。
 */
function warnFailure(stage: ManagerTokenFailureStage, status: number | null): void {
  console.warn(`[useManagerDeviceToken] 運行管理者トークンの取得に失敗 stage=${stage} status=${status ?? '-'}`)
}

export function useManagerDeviceToken() {
  const config = useRuntimeConfig()
  // nuxt.config が既定値を持つので fallback は置かない (旧管理者ログイン #353-8 で廃止、と同じ流儀)
  const authWorkerUrl = (config.public.authWorkerUrl as string).replace(/\/$/, '')
  const alarm = useAlarmDevice()
  const vein = useVeinSerial()

  /** Vein に 1 行送って応答を待つ。ポートが応答待ちで弾かれたときだけ、空くまで呼び直す */
  function veinRequest(line: string, matchPrefix: string, timeoutMs: number): Promise<string> {
    return requestWhenFree(
      () => vein.request(line, matchPrefix, timeoutMs),
      { intervalMs: VEIN_BUSY_RETRY_MS, deadline: Date.now() + VEIN_BUSY_WAIT_MS },
    )
  }

  /**
   * 実際に 1 本取りに行く。失敗したら null を返し、`BACKOFF_MS` の間は再試行しない
   * (呼び出し側 = `api.ts` は **キオスクの鍵へ落とさず**、理由を載せたエラーを投げる)。
   */
  async function mint(nowMs: number): Promise<string | null> {
    if (nowMs < backoffUntil.value) return null

    // ★ ここでは**抑止 (backoff) を立てない** — 「まだ挿していない」だけのことがあり、
    // 挿した直後の 1 回目で通ってほしいため (`useDeviceToken` の `no-core-s3` と同じ扱い)。
    // 署名を頼む相手: VoiceS3R が繋がっていれば VoiceS3R、無ければ Vein Base
    const signWithVein = !alarm.isConnected.value
    if (signWithVein && !vein.isConnected.value) {
      lastError.value = 'VoiceS3R も Vein Base も USB で繋がっていません'
      lastFailureStage.value = 'no-alarm-device'
      lastFailureStatus.value = null
      lastMintFailed = true
      warnFailure('no-alarm-device', null)
      return null
    }

    // 直前の結果が失敗だったか (下で消す前に読む)
    const recovering = lastFailureStage.value !== null
    lastError.value = null
    lastFailureStage.value = null
    lastFailureStatus.value = null
    // throw した時点の値がそのまま失敗の段になる
    let stage: ManagerTokenFailureStage = 'nonce'
    let status: number | null = null
    try {
      // ★ usage は query にも body にも要る (片方だけだと auth-worker が 401)
      // auth-worker への HTTP にも上限を載せる (Refs #338 / #340。キオスク経路と同値)
      const nonceRes = await fetch(
        `${authWorkerUrl}/device/alarm-nonce?usage=${MANAGER_KEY_USAGE}`,
        withTimeout({}, AUTH_WORKER_FETCH_TIMEOUT_MS),
      )
      if (!nonceRes.ok) {
        status = nonceRes.status
        throw new Error(`alarm-nonce http ${nonceRes.status}`)
      }
      const nonceData = (await nonceRes.json()) as { nonce?: string }
      if (!nonceData.nonce) throw new Error('alarm-nonce: nonce 欠落')

      stage = 'sign'
      // 送り先は既定値 = 警告デバイス (VoiceS3R)、無ければ Vein Base。署名対象は従来どおり nonce そのもの
      const signed = signWithVein
        ? await signAlarmDeviceNonce(nonceData.nonce, veinRequest)
        : await signAlarmDeviceNonce(nonceData.nonce)
      if (!signed) throw new Error('AUTH SIG の parse に失敗')

      stage = 'token-exchange'
      const tokenRes = await fetch(`${authWorkerUrl}/device/alarm-token`, withTimeout({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nonce: nonceData.nonce,
          pubkey: signed.pubkey,
          sig: signed.sig,
          usage: MANAGER_KEY_USAGE,
        }),
      }, AUTH_WORKER_FETCH_TIMEOUT_MS))
      if (!tokenRes.ok) {
        status = tokenRes.status
        // 鍵が用途「運行管理者席」で未登録ならここに 401 で来る (`/device/setup` の登録待ち)
        throw new Error(`alarm-token http ${tokenRes.status}`)
      }
      const tokenData = (await tokenRes.json()) as { access_token?: string, expires_in?: number }
      if (!tokenData.access_token) throw new Error('alarm-token: access_token 欠落')

      const ttl = typeof tokenData.expires_in === 'number' ? tokenData.expires_in : DEFAULT_TTL_SECONDS
      cachedJwt.value = tokenData.access_token
      lastMintFailed = false
      cachedExpMs = nowMs + ttl * 1000
      // 切断をまたいで返ってきたトークンが、切断による期限より長い期限を書き戻さないように
      clampToDisconnectDeadline()
      // cache への代入より後 (開発用の印が先に立ってから、読み直す側へ知らせる)
      if (recovering) managerJwtRecoveredCount.value += 1
      return cachedJwt.value
    }
    catch (e) {
      lastError.value = e instanceof Error ? e.message : String(e)
      lastFailureStage.value = stage
      lastFailureStatus.value = status
      lastMintFailed = true
      backoffUntil.value = nowMs + BACKOFF_MS
      warnFailure(stage, status)
      return null
    }
  }

  /**
   * 運行管理者用 device JWT を返す (cache → VoiceS3R か Vein Base の署名)。取れなければ null。
   * 同時呼び出しは 1 本にまとめる (画面が予定一覧と乗務員一覧を同時に読むため)。
   */
  async function getManagerJwt(): Promise<string | null> {
    const nowMs = Date.now()
    if (cachedJwt.value && cachedExpMs - REFRESH_BEFORE_MS > nowMs) return cachedJwt.value

    if (!inFlight) {
      inFlight = mint(nowMs).finally(() => { inFlight = null })
    }
    return inFlight
  }

  /**
   * 運行管理者用 device JWT を先に取っておく (警告デバイスか Vein Base が繋がったときに `useAlarmWatch` が呼ぶ。
   * Refs ippoan/alc-app#387)。開発用の印は鍵のトークンを 1 度取ったときに立つが、Google ログイン
   * 済みの席は管理者のトークンで足りてしまい、取りに行く引き金が他に無い。
   *
   * **例外は外へ出さない。** 繋がった直後は警告デバイスの準備が間に合わずに失敗することがある。
   * 失敗の抑止を残すと後続の本物の要求まで null になるので、取れなかったときは抑止の期限を
   * 先取りの前の値へ戻す。
   *
   * 返すのは取れたかどうかだけ (`useAlarmWatch` が、取れなかった接続で 1 回だけ試し直すのに読む)。
   */
  async function prefetchManagerJwt(): Promise<boolean> {
    const before = backoffUntil.value
    try {
      if (await getManagerJwt() !== null) return true
      backoffUntil.value = before
    }
    catch { /* 先取りは best effort */ }
    return false
  }

  /**
   * 切断による期限を入れる (`deadlineMs` = その時刻を過ぎたら手元のトークンを使わない)。
   * トークンそのものと開発用の印には触らない。
   */
  function setDisconnectDeadline(deadlineMs: number): void {
    disconnectDeadlineMs = deadlineMs
    clampToDisconnectDeadline()
  }

  /**
   * 切断による期限を外す (警告デバイスが繋がり直したとき)。切り詰めた cache の期限は戻さない
   * — 足りなくなれば次の要求が取り直す。
   */
  function clearDisconnectDeadline(): void {
    disconnectDeadlineMs = null
  }

  /**
   * 席の鍵のトークンが切れていて、取り直しも失敗したままか (Refs ippoan/alc-app#1324)。
   * 一度も取れていない席 (未登録など) と、切れただけで誰も取り直していない席では false
   */
  function isKeyLapsed(): boolean {
    return lastMintFailed && cachedJwt.value !== null && Date.now() >= cachedExpMs
  }

  return {
    getManagerJwt,
    prefetchManagerJwt,
    isKeyLapsed,
    setDisconnectDeadline,
    clearDisconnectDeadline,
    /** 直近の失敗理由。成功 / 未試行なら null */
    lastError: readonly(lastError),
    /** 直近の失敗がどの段で起きたか。成功 / 未試行なら null */
    lastFailureStage: readonly(lastFailureStage),
    /** 直近の失敗の HTTP status。HTTP を伴わない失敗 / 成功 / 未試行なら null */
    lastFailureStatus: readonly(lastFailureStatus),
    /** 再試行を抑止している期限 (ms epoch)。0 なら抑止していない */
    backoffUntil: readonly(backoffUntil),
    /** トークンが失敗の後に取れた回数 (回数だけ。読み直しの合図) */
    managerJwtRecoveredCount: readonly(managerJwtRecoveredCount),
  }
}
