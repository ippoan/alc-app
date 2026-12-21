/**
 * 「スマホでログイン」の見張り (`pages/index.vue` に 1 つ置く。Refs ippoan/alc-app#1228)。
 *
 * 有効にしてある PC で運行管理者の画面を開いている間だけ、ペアリング済みの携帯を間隔ごとに呼び出す。
 * - 応答した: auth-worker から短い token を貰い、**この画面の中だけ**にログインを入れる (点呼受付の保つログインと同じ
 *   `enterDeskLogin`)。入口 (`RoleAuthGate`) は LINE WORKS ログインと同じ道 (結び付いた社員が運行管理者か) で通す
 * - 続けて応答が無い: ログアウトし、共有 cookie のログインも残さない。その後も呼び出しは続け、戻ったら自動で入る
 *
 * **token を貰う・取り直す前には必ず呼び出しを通す** (401 の取り直しも。携帯が無いのに延びないように)。
 * 携帯で入っていないとき (ふつうの LINE WORKS ログイン・指静脈など) は、応答が無くても何も切らない
 */
import { decodeJwtPayloadFromToken } from '@ippoan/auth-client'
import { lineworksLoginUrl, saveLineworksAddress } from '~/utils/lineworks-login'
import { endBtSession, fetchBtToken, loadBtSettings, probeBtPhone, saveBtSettings, type BtLoginSettings, type BtPhone } from '~/utils/bt-login'

/** token の残りがこれより短ければ取り直す */
export const BT_RENEW_BEFORE_MS = 300 * 1000

export const BT_LOGIN_MESSAGES = {
  unreachable: '携帯が応答しませんでした。Bluetooth が入っているか、近くにあるかを確かめてください',
  left: '携帯が応答しなくなったためログアウトしました。携帯が戻ると自動で入ります',
  /** 失敗の理由 (拡張・host の文言) の後ろに付ける */
  leftSuffix: '。携帯を確かめられないためログアウトしました',
  server: 'ログインのサーバーに繋がりませんでした。少し待ってもう一度お試しください',
  none: 'スマホでのログインの期限が切れました。LINE WORKS で 1 回ログインすると、また使えます',
  unavailable: 'スマホでのログインはまだ使えません',
  otherPerson: 'ほかの方法で入っているため、スマホでのログインは止めています',
} as const

const settings = ref<BtLoginSettings>(loadBtSettings())
/** 携帯で入っているとき、覚えたログインが切れる時刻 (ms epoch)。入っていなければ null */
const keptUntil = ref<number | null>(null)
/** 画面を開いた直後・「スマホで入る」を押した後の確認中 (間隔ごとの確認では立てない) */
const checking = ref(false)
const message = ref<string | null>(null)
/** 最後の呼び出しで拡張が居なかった (入口に何も出さない)。この画面で携帯で入ったことがあれば、理由を見せるため立てない */
const extensionAbsent = ref(false)
let entered = false
/** 覚えたログインが無い・切れた。設定は残し、LINE WORKS ログインを 1 回求める (`keep=bt_phone` で覚え直す) */
const expired = ref(false)
/** 手動でログアウトした。「スマホで入る」を押すか、ページを開き直すまで自動では入らない */
let paused = false
/** 入口 (`RoleAuthGate`) がもう誰かを通している */
let gatePassed = false
/** 動いている見張り (`useBtLogin`) */
let watcher: { start: () => Promise<void>, stop: () => void, logout: () => void } | null = null

/** 画面の部品 (`RoleAuthGate`・`BtLoginTab`) 用: 状態と操作 */
export function useBtLoginControls() {
  const config = useRuntimeConfig()
  const { leaveDeskLogin } = useAuth()
  function update(next: Partial<BtLoginSettings>) {
    settings.value = { ...settings.value, ...next }
    saveBtSettings(settings.value)
  }
  return {
    settings: readonly(settings),
    keptUntil: readonly(keptUntil),
    checking: readonly(checking),
    message: readonly(message),
    extensionAbsent: readonly(extensionAbsent),
    expired: readonly(expired),
    /** 「スマホで入る」 */
    async resume() {
      paused = false
      await watcher?.start()
    },
    /** 手動のログアウト。携帯が近くに在っても、自動では入り直さない */
    pause() {
      paused = true
      watcher?.logout()
    },
    setGatePassed(passed: boolean) {
      gatePassed = passed
    },
    /** 確認の間隔・失敗の回数を変える (次の確認から効く) */
    saveNumbers(numbers: Pick<BtLoginSettings, 'intervalSec' | 'maxMisses'>) {
      update(numbers)
    },
    /** この携帯で有効にする: 記憶 cookie を貰う LINE WORKS ログインへ 1 回行く (`address` は会社のドメインかメール) */
    enable(phone: BtPhone, address: string) {
      update({ phone })
      saveLineworksAddress(address)
      window.location.href = lineworksLoginUrl(config.public.authWorkerUrl as string, window.location.origin, address, 'manager', 'ble_presence', 'bt_phone')
    },
    /** この PC でやめる */
    disable() {
      watcher?.stop()
      endBtSession(config.public.authWorkerUrl as string)
      update({ phone: null })
      message.value = null
      if (keptUntil.value === null) return
      keptUntil.value = null
      leaveDeskLogin()
    },
  }
}

/** @param active 運行管理者の画面を開いているか */
export function useBtLogin(active: () => boolean) {
  const config = useRuntimeConfig()
  const { user, enterDeskLogin, leaveDeskLogin, logoutInPlace } = useAuth()
  let timer: ReturnType<typeof setTimeout> | undefined
  let inFlight: Promise<boolean> | null = null
  /** 離れた・止めたら進める (待っていた古い返事を捨てる) */
  let generation = 0
  let tokenUntil = 0
  let misses = 0
  /** 残りがあっても取り直す (API が 401 を返した) */
  let renewNow = false

  function stop() {
    generation++
    clearTimeout(timer)
    inFlight = null
    renewNow = false
    checking.value = false
    expired.value = false
  }

  /** 携帯で入ったログインを切る。共有 cookie のログインへは戻さず、その cookie も消す */
  function drop() {
    keptUntil.value = null
    misses = 0
    leaveDeskLogin({ restoreCookie: false })
    void logoutInPlace()
  }

  /** 1 回確かめる (同時には 1 本)。携帯が応答し、有効な token が入っていれば true */
  function check(): Promise<boolean> {
    if (inFlight) return inFlight
    clearTimeout(timer)
    const gen = generation
    const started = run(gen).finally(() => {
      if (gen !== generation) return
      inFlight = null
      renewNow = false
      timer = setTimeout(() => { void check() }, settings.value.intervalSec * 1000)
    })
    inFlight = started
    return started
  }

  async function run(gen: number): Promise<boolean> {
    const probe = await probeBtPhone(settings.value.phone!.address)
    if (gen !== generation) return false
    extensionAbsent.value = !probe.ok && probe.absent && !entered
    if (!probe.ok || !probe.reachable) {
      message.value = probe.ok ? BT_LOGIN_MESSAGES.unreachable : probe.message
      // 拡張が止まった・ペアリングを消したのも「応答なし」に数える (止めれば延びる、にしない)
      if (keptUntil.value !== null && ++misses >= settings.value.maxMisses) {
        drop()
        message.value = probe.ok ? BT_LOGIN_MESSAGES.left : probe.message + BT_LOGIN_MESSAGES.leftSuffix
      }
      return false
    }
    misses = 0
    message.value = null
    if (keptUntil.value !== null && !renewNow && tokenUntil - Date.now() >= BT_RENEW_BEFORE_MS) return true

    const got = await fetchBtToken(config.public.authWorkerUrl as string).catch((e: unknown) => {
      // 通信の失敗ではログインを捨てない。次の確認でやり直す
      console.warn('[useBtLogin] token を貰えませんでした', e)
      return null
    })
    if (gen !== generation) return false
    if (!got) {
      message.value = BT_LOGIN_MESSAGES.server
      return false
    }
    if (got.kind !== 'ok') {
      stop()
      expired.value = got.kind === 'none'
      if (keptUntil.value !== null) drop()
      message.value = BT_LOGIN_MESSAGES[got.kind]
      return false
    }
    // 携帯の持ち主と別の人が入口を通った後に、その人の画面のログインを持ち主のものに替えない
    if (gatePassed && user.value?.id !== decodeJwtPayloadFromToken(got.token)?.sub) {
      message.value = BT_LOGIN_MESSAGES.otherPerson
      return false
    }
    enterDeskLogin(got.token, refresh)
    entered = true
    tokenUntil = Date.now() + got.ttlMs
    keptUntil.value = got.sessionExpiresAtMs
    return true
  }

  /** API が 401 のときの取り直し (`useAuth.refreshAccessToken`)。携帯が応答しなければ延ばさない */
  async function refresh(): Promise<void> {
    renewNow = true
    if (!await check()) throw new Error('セッションがありません (再ログインが必要です)')
  }

  async function start() {
    stop()
    if (!settings.value.phone) return
    const gen = generation
    checking.value = true
    await check()
    if (gen === generation) checking.value = false
  }

  /** 運行管理者の画面を離れた: 手放して、ふつうのログイン (共有 cookie) に戻す */
  function leave() {
    stop()
    misses = 0
    message.value = null
    if (keptUntil.value === null) return
    keptUntil.value = null
    leaveDeskLogin()
  }

  onMounted(() => {
    settings.value = loadBtSettings()
    entered = false
    watcher = {
      start,
      stop,
      logout() {
        stop()
        message.value = null
        if (keptUntil.value !== null) drop()
      },
    }
    watch(active, (on, was) => {
      if (was) leave()
      if (on && !paused) void start()
    }, { immediate: true })
  })
  onUnmounted(() => {
    leave()
    watcher = null
  })
}
