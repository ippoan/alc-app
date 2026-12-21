/**
 * 点呼受付の画面でだけ、ログイン (Google / LINE WORKS) を翌朝 4 時まで保つ (`pages/index.vue` に 1 つ置く)。
 *
 * 点呼受付から「保つ」を選んでログインした PC では、access JWT (1 時間) を裏で取り直し、無操作 5 分の
 * 自動ログアウトでもこの画面のログインは残す。**保つのは点呼受付を開いている間だけ** — ほかの役割タブへ
 * 移ったら手放し、今までどおりの共有 cookie のログインに戻る (他のアプリのログインも延ばさない)。
 */
import { lineworksLoginUrl, saveLineworksAddress } from '~/utils/lineworks-login'
import { deskSeatId, endDeskSession, fetchDeskToken, hasDeskLoginFlag, setDeskLoginFlag } from '~/utils/desk-session'

/** 切れる前に取り直す余裕 */
const REFRESH_BEFORE_MS = 10 * 60 * 1000
/** 通信の失敗からやり直すまで */
export const DESK_LOGIN_RETRY_MS = 60 * 1000

/** 保っているログインが切れる時刻 (ms epoch)。保っていなければ null */
const keptUntil = ref<number | null>(null)

/** 画面の部品 (`TenkoDeskLogin`) 用: 状態と操作 */
export function useDeskLoginControls() {
  const config = useRuntimeConfig()
  const { loginWithGoogleRedirect, leaveDeskLogin } = useAuth()
  return {
    keptUntil: readonly(keptUntil),
    login() {
      setDeskLoginFlag(true)
      loginWithGoogleRedirect('/?role=tenko_desk', { keepDesk: true })
    },
    /** `address` は会社のドメインかメール (前回の値は運行管理者・汎用管理の入口と共有) */
    loginWithLineworks(address: string) {
      saveLineworksAddress(address)
      setDeskLoginFlag(true)
      window.location.href = lineworksLoginUrl(config.public.authWorkerUrl as string, window.location.origin, address, 'tenko_desk', null, 'tenko_desk')
    },
    /** 保つのをやめる */
    end() {
      endDeskSession(config.public.authWorkerUrl as string)
      keptUntil.value = deskSeatId.value = null
      leaveDeskLogin()
    },
  }
}

/** @returns `ready` = 点呼受付を出してよい (保っているログインの復元を試し終えた。保っていない PC ではすぐ true) */
export function useDeskLogin(active: () => boolean) {
  const config = useRuntimeConfig()
  const { enterDeskLogin, leaveDeskLogin } = useAuth()
  const ready = ref(!(active() && hasDeskLoginFlag()))
  let timer: ReturnType<typeof setTimeout> | undefined
  let inFlight: Promise<boolean> | null = null
  /** 離れたら進める (待っていた古い取り直しを捨てる) */
  let generation = 0

  function schedule(ms: number) {
    clearTimeout(timer)
    timer = setTimeout(() => { void renew() }, ms)
  }

  function renew(): Promise<boolean> {
    if (inFlight) return inFlight
    const started = run().finally(() => { if (inFlight === started) inFlight = null })
    inFlight = started
    return started
  }

  async function run(): Promise<boolean> {
    const gen = generation
    try {
      const got = await fetchDeskToken(config.public.authWorkerUrl as string)
      if (gen !== generation) return false
      if (!got) {
        // 朝になって切れた・終えられた
        setDeskLoginFlag(false)
        keptUntil.value = deskSeatId.value = null
        leaveDeskLogin()
        return false
      }
      enterDeskLogin(got.token, refresh)
      keptUntil.value = got.sessionExpiresAtMs
      deskSeatId.value = got.seatId
      // 朝の期限ちょうどにも確かめて、切れたらログインの案内に戻す
      const untilEnd = Math.max(got.sessionExpiresAtMs - Date.now(), 0) + 1000
      schedule(Math.min(got.ttlMs - REFRESH_BEFORE_MS, untilEnd))
      return true
    }
    catch (e) {
      // 通信の失敗ではログインを捨てない
      console.warn('[useDeskLogin] 取り直しに失敗', e)
      if (gen === generation) schedule(DESK_LOGIN_RETRY_MS)
      return false
    }
  }

  /** API が 401 のときの取り直し (`useAuth.refreshAccessToken`) */
  async function refresh(): Promise<void> {
    if (!await renew()) throw new Error('セッションがありません (再ログインが必要です)')
  }

  function leave() {
    generation++
    clearTimeout(timer)
    inFlight = null
    keptUntil.value = deskSeatId.value = null
    leaveDeskLogin()
  }

  onMounted(() => {
    watch(active, async (on, was) => {
      if (was) leave()
      if (on && hasDeskLoginFlag()) {
        ready.value = false
        await renew()
      }
      ready.value = true
    }, { immediate: true })
  })
  onUnmounted(leave)

  return { ready: readonly(ready) }
}
