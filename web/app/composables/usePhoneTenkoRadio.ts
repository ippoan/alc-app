/**
 * 「携帯で点呼」の入れ物: ビーコン・拡張への接続・ためた携帯の答え・持ち主の検算。**画面全体で 1 つだけ持つ**
 * (Refs ippoan/alc-app#1237)。画面 (`usePhoneTenko`・`usePhoneTenkoFit`) は読むだけ。
 *
 * 通常点呼の部品の中で持っていたころは、タブを移る・一瞬オフラインになるたびに電波が止まって答えが空になり、
 * 戻ってから名前が出るまで、携帯の次の答え (長くて 30 秒ほど) を待っていた。
 *
 * - 使う人 (`hold`) が居る間だけ動く。1 人も居なければ、値も取らず、拡張にもつながず、検算もしない
 * - 検算は、強さや点呼の段に関係なく、受けた答え 1 回につき 1 回だけ。オフラインの間は待つ
 * - 答えと名前はどこにも保存しない (ページの読み直しで消えてよい)
 */
import {
  addPhoneAnswers, nearbyPeople, phoneFirstAnswerLogLine, phoneResetLogLine, phoneTenkoDeskMin, trackPhones, unverifiedAnswers, verifyPhoneAnswers,
  type NearbyPhone, type PhoneAnswer, type PhoneBurst, type PhoneResetReason,
} from '~/utils/phone-tenko'
import { recordVeinLine } from '~/utils/vein-line-log'

/** 検算の通信に失敗したとき、次に試すまで */
const RETRY_MS = 5000

type Listener = {
  /** 答えを受けた (ためた後) */
  onHeard?: (answers: readonly PhoneAnswer[]) => void
  /** ためた答えを捨てた */
  onReset?: (reason: PhoneResetReason) => void
}

const holders = reactive(new Set<object>())
const listeners = new Set<Listener>()
const bursts = new Map<string, PhoneBurst>()
let phones = new Map<string, NearbyPhone>()
/** 近くの人。見つかった順のまま並べ替えない (押す直前に名前が入れ替わらないように)。★ 机の上でない人も入っている */
const nearby = shallowRef<NearbyPhone[]>([])
/** 検算の通信ができていない */
const offline = ref(false)
let verifying = false
let retryAt = 0
let beacon: ReturnType<typeof usePhoneTenkoBeacon> | undefined
/** この端末の「机の上」の基準。合わせる前は、誰も机の上と見ない */
let deskMin = () => Infinity

function refresh() {
  phones = trackPhones(phones, bursts, deskMin(), Date.now())
  const people = new Map(nearbyPeople(phones).map(p => [p.person.employee_id, p]))
  const kept = nearby.value.flatMap(({ person: { employee_id } }) => {
    const now = people.get(employee_id)
    people.delete(employee_id)
    return now ? [now] : []
  })
  nearby.value = [...kept, ...people.values()]
}

/** まだ確かめていない答えの持ち主を、まとめて確かめる */
async function verify() {
  const now = Date.now()
  if (verifying || now < retryAt || !navigator.onLine) return
  const asking = unverifiedAnswers(bursts, now)
  if (!asking.length) return
  verifying = true
  const got = await verifyPhoneAnswers(asking.map(b => b.answer)).catch(() => null)
  verifying = false
  offline.value = !got
  if (!got) {
    retryAt = Date.now() + RETRY_MS
    return
  }
  for (const b of asking) b.person = got.get(b.answer.mac) ?? null
  refresh()
  void verify()
}

function reset(reason: PhoneResetReason) {
  if (bursts.size) recordVeinLine(phoneResetLogLine(reason, bursts.size))
  bursts.clear()
  retryAt = 0
  offline.value = false
  refresh()
  for (const l of listeners) l.onReset?.(reason)
}

function createBeacon() {
  const { settings } = usePhoneTenkoSettings()
  deskMin = () => phoneTenkoDeskMin(settings.value) ?? Infinity
  const held = () => holders.size > 0
  /** 電波を出し始めた時刻。最初の答えを受けたら null に戻す */
  let startedAt: number | null = null
  const noteFirstAnswer = (ms: number | null) => {
    startedAt = null
    recordVeinLine(phoneFirstAnswerLogLine(ms))
  }
  const created = usePhoneTenkoBeacon(held, (answers) => {
    if (startedAt !== null) noteFirstAnswer(performance.now() - startedAt)
    addPhoneAnswers(bursts, answers, Date.now())
    refresh()
    for (const l of listeners) l.onHeard?.(answers)
    void verify()
  }, () => reset('clock'))
  watch(created.on, (on) => {
    if (on) startedAt = performance.now()
    // 1 度も答えを受けずに止まった
    else if (startedAt !== null) noteFirstAnswer(null)
  }, { flush: 'sync' })
  let timer: ReturnType<typeof setInterval> | undefined
  watch(held, (on) => {
    clearInterval(timer)
    if (!on) return reset('stop')
    timer = setInterval(() => {
      refresh()
      void verify()
    }, 1000)
  })
  return created
}

/** @param listener 画面を離れたら外れる */
export function usePhoneTenkoRadio(listener?: Listener) {
  // どの画面が最初に使っても、その画面を離れて止まらないように、部品の外で動かす
  beacon ??= effectScope(true).run(createBeacon)!
  const { message, restart } = beacon
  if (listener) {
    listeners.add(listener)
    onScopeDispose(() => { listeners.delete(listener) })
  }

  /** `wanted` が真の間、動かしてもらう。画面を離れたら外れる */
  function hold(wanted: () => boolean) {
    const token = {}
    watch(wanted, (on) => {
      if (on) holders.add(token)
      else holders.delete(token)
    }, { immediate: true, flush: 'sync' })
    onScopeDispose(() => { holders.delete(token) })
  }

  /** 会社・ログインが変わった: 前の会社の答えを捨て、値から取り直す */
  function resetAccount() {
    reset('account')
    restart()
  }

  /** 登録が消された人: 前に確かめた答えでも、もう名前を出さない */
  function forget(employeeId: string) {
    for (const b of bursts.values()) if (b.person?.employee_id === employeeId) b.person = null
    refresh()
  }

  return { bursts: bursts as ReadonlyMap<string, PhoneBurst>, nearby: shallowReadonly(nearby), offline: readonly(offline), message, hold, resetAccount, forget }
}
