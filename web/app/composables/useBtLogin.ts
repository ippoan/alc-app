/**
 * 「スマホでログイン」の見張り (`pages/index.vue` に 1 つ置く。Refs ippoan/alc-app#1228)。
 *
 * 有効にしてある PC で運行管理者の画面を開いている間だけ、ペアリング済みの携帯を間隔ごとに呼び出す。
 * - 「机の上」(「机の上に限る」を使わない人は、応答した): auth-worker から短い token を貰い、**この画面の中だけ**にログインを入れる (点呼受付の保つログインと同じ
 *   `enterDeskLogin`)。入口 (`RoleAuthGate`) は LINE WORKS ログインと同じ道 (結び付いた社員が運行管理者か) で通す
 * - 続けて応答が無い: ログアウトし、共有 cookie のログインも残さない。その後も確認は続け、戻ったら自動で入る
 *
 * 「机の上に置いて合わせる」で基準を決めた人 (携帯ごと。`btDeskMin`) では、呼び出しながら電波の強さも測り、場所を 3 つに分ける
 * (`judgeBtPlace`)。入れるのは机の上だけ。入った後、机の上なら無操作でも切らない。机から離れたら、離れたまま
 * PC の操作が 5 分無いときに切る。不在・確かめられないときは、5 秒後の確かめ直しも同じなら 1 回と数え、
 * 続けて `maxMisses` 回で切る。**使わない人の動きは変えない**
 *
 * **token を貰う・取り直すのは、携帯を確かめられたときだけ** (401 の取り直しも。携帯が無いのに延びないように)。
 * 携帯で入っていないとき (ふつうの LINE WORKS ログイン・指静脈など) は、応答が無くても何も切らない
 */
import { decodeJwtPayloadFromToken } from '@ippoan/auth-client'
import { lineworksLoginUrl, saveLineworksAddress } from '~/utils/lineworks-login'
import {
  btDeskMin, endBtSession, fetchBtToken, judgeBtPlace, loadBtSettings, measureBtPhone, probeBtPhone, saveBtSettings,
  type BtLoginSettings, type BtPhone, type BtPlace,
} from '~/utils/bt-login'

/** token の残りがこれより短ければ取り直す */
export const BT_RENEW_BEFORE_MS = 300 * 1000

/** 机から離れたまま、PC の操作がこれだけ無ければログアウトする */
export const BT_AWAY_IDLE_MS = 5 * 60 * 1000
/** 上で切る前に 1 回確かめる (間隔の合間に机へ戻した人を切らないため。1 回の確認は確かめ直しも入れて 30 秒ほど) */
const LAST_LOOK_MS = 35 * 1000
/** 不在・確かめられないとき、数える前に確かめ直すまで */
const LOOK_AGAIN_MS = 5000
/** 401 の取り直しで、直前の確認の結果をそのまま使ってよい新しさ (確認し直すと 1 回 12 秒かかるため) */
const FRESH_MS = 90 * 1000
/** PC の操作 (`useAuth` の無操作の見張りと同じ 4 つ。`plugins/app-update.client.ts` も使う) */
export const ACTIVITY_EVENTS = ['mousedown', 'keydown', 'touchstart', 'scroll'] as const

export const BT_LOGIN_MESSAGES = {
  placeOnDesk: '携帯を机の上に置いてください。置くと自動で入ります',
  away: '携帯が机の上にありません。このまま PC を 5 分操作しないとログアウトします',
  idle: '携帯が机から離れたまま、PC の操作が 5 分無かったためログアウトしました。携帯を机の上に置くと自動で入ります',
  leftDesk: '携帯が応答しなくなったためログアウトしました。携帯を机の上に置くと自動で入ります',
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
/** いま選んである携帯の「机の上」の基準。null = 「机の上に限る」を使わない */
const deskMin = computed(() => btDeskMin(settings.value))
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
    deskMin,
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
    /** いま選んである携帯の「机の上」の基準を決める。null は「机の上に限る」をやめる (どちらも次の確認から効く) */
    saveDeskMin(value: number | null) {
      const { [settings.value.phone!.address]: _, ...others } = settings.value.deskMins
      update({ deskMins: value === null ? others : { ...others, [settings.value.phone!.address]: value } })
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
  let renewing: Promise<boolean> | null = null
  /** 直前の確認の結果 */
  let last: { at: number, place: BtPlace['place'] } | null = null
  /** 机の上でなくなった時刻 (机の上・「机の上に限る」を使わない人では null) */
  let awaySince: number | null = null
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  let lastActivity = 0
  /** ログアウトした理由。次に入るか「スマホで入る」を押すまで、確認のたびの文で上書きしない */
  let reason: string | null = null

  function stop() {
    generation++
    clearTimeout(timer)
    clearTimeout(idleTimer)
    inFlight = renewing = last = awaySince = reason = null
    renewNow = false
    checking.value = false
    expired.value = false
  }

  /** 携帯で入ったログインを切る。共有 cookie のログインへは戻さず、その cookie も消す */
  function drop() {
    keptUntil.value = awaySince = null
    clearTimeout(idleTimer)
    misses = 0
    leaveDeskLogin({ restoreCookie: false })
    void logoutInPlace('phone_login')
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

  /** 携帯の場所を見る。「机の上に限る」を使わない人は、応答したら `desk`、しなければ `gone` */
  async function look(gen: number): Promise<BtPlace> {
    const address = settings.value.phone!.address
    const min = deskMin.value
    if (min === null) {
      const probe = await probeBtPhone(address)
      if (!probe.ok) return { place: 'gone', message: probe.message, absent: probe.absent }
      return { place: probe.reachable ? 'desk' : 'gone', message: null, absent: false }
    }
    const first = judgeBtPlace(await measureBtPhone(address), min)
    // 近くにあるのに応答しないことがあるので、入っている間は確かめ直してから数える
    if (first.place !== 'gone' || first.absent || keptUntil.value === null) return first
    await new Promise(resolve => setTimeout(resolve, LOOK_AGAIN_MS))
    return gen === generation ? judgeBtPlace(await measureBtPhone(address), min) : first
  }

  async function run(gen: number): Promise<boolean> {
    const seen = await look(gen)
    if (gen !== generation) return false
    const hasDesk = deskMin.value !== null
    last = { at: Date.now(), place: seen.place }
    extensionAbsent.value = seen.absent && !entered
    if (keptUntil.value !== null) {
      awaySince = hasDesk && seen.place !== 'desk' ? awaySince ?? Date.now() : null
      watchIdle()
    }
    if (seen.place === 'gone') {
      message.value = reason ?? seen.message ?? BT_LOGIN_MESSAGES.unreachable
      // 拡張が止まった・ペアリングを消したのも「応答なし」に数える (止めれば延びる、にしない)
      if (keptUntil.value !== null && ++misses >= settings.value.maxMisses) {
        const left = hasDesk ? BT_LOGIN_MESSAGES.leftDesk : BT_LOGIN_MESSAGES.left
        drop()
        message.value = seen.message === null ? left : seen.message + BT_LOGIN_MESSAGES.leftSuffix
        if (hasDesk) reason = message.value
      }
      return false
    }
    misses = 0
    if (seen.place === 'near' && keptUntil.value === null) {
      message.value = reason ?? seen.message ?? BT_LOGIN_MESSAGES.placeOnDesk
      return false
    }
    message.value = seen.place === 'near' ? BT_LOGIN_MESSAGES.away : null
    if (keptUntil.value !== null && !renewNow && tokenUntil - Date.now() >= BT_RENEW_BEFORE_MS) return true
    return renew(gen, seen.place === 'desk')
  }

  /** 机から離れている間の無操作を見る。離れた時と最後の操作の遅いほうから 5 分で切る */
  function watchIdle() {
    clearTimeout(idleTimer)
    if (awaySince === null || deskMin.value === null) return
    const left = Math.max(awaySince, lastActivity) + BT_AWAY_IDLE_MS - Date.now()
    if (left <= 0) {
      drop()
      message.value = reason = BT_LOGIN_MESSAGES.idle
      return
    }
    if (left <= LAST_LOOK_MS) void check()
    idleTimer = setTimeout(watchIdle, left > LAST_LOOK_MS ? left - LAST_LOOK_MS : left)
  }

  /**
   * token を貰って入れる (同時には 1 本)。
   * @param mayEnter 入っていなくても入れてよいか (机の上)。false なら、待つ間に切れていたら入れない
   */
  function renew(gen: number, mayEnter: boolean): Promise<boolean> {
    if (renewing) return renewing
    const started = renewOnce(gen, mayEnter).finally(() => { if (renewing === started) renewing = null })
    renewing = started
    return started
  }

  async function renewOnce(gen: number, mayEnter: boolean): Promise<boolean> {
    const got = await fetchBtToken(config.public.authWorkerUrl as string).catch((e: unknown) => {
      // 通信の失敗ではログインを捨てない。次の確認でやり直す
      console.warn('[useBtLogin] token を貰えませんでした', e)
      return null
    })
    if (gen !== generation || (!mayEnter && keptUntil.value === null)) return false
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
    reason = null
    tokenUntil = Date.now() + got.ttlMs
    keptUntil.value = got.sessionExpiresAtMs
    return true
  }

  /**
   * API が 401 のときの取り直し (`useAuth.refreshAccessToken`)。携帯が居なければ延ばさない。
   * 「机の上に限る」を使う人では 1 回の確認が長いので、直前の結果が新しければ確認し直さずに決める
   */
  async function refresh(): Promise<void> {
    let ok: boolean
    if (deskMin.value !== null && last && Date.now() - last.at <= FRESH_MS) {
      ok = last.place !== 'gone' && await renew(generation, false)
    }
    else {
      renewNow = true
      ok = await check()
    }
    if (!ok) throw new Error('セッションがありません (再ログインが必要です)')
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

  const onActivity = () => { lastActivity = Date.now() }

  onMounted(() => {
    for (const event of ACTIVITY_EVENTS) window.addEventListener(event, onActivity, { passive: true })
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
    for (const event of ACTIVITY_EVENTS) window.removeEventListener(event, onActivity)
    leave()
    watcher = null
  })
}
