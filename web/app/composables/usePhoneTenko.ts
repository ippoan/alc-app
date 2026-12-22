/**
 * 通常点呼の「携帯で点呼」(Refs ippoan/alc-app#1237)。画面を開いている間ビーコンを出し、**机の上にある携帯の持ち主の
 * 名前だけ**を自動で出す。本人が名前を押したら、登録が消されていないかをもう一度サーバーで確かめて進む。
 *
 * 机の上 = いちばん新しい答えが 40 秒以内で、強さが基準以上。携帯を取った後も、長くて 40 秒は名前が残る (ユーザー了承済み)。
 * 検算は、受けた答え 1 回につき 1 回だけ (と、押したとき)。離れているうちに持ち主を確かめておくので、机に置いて強くなった
 * 時点で、通信を待たずに名前が出る。★ 机の上にない人の名前は、この関数の外 (画面・ログ) に出さない
 */
import type { PhoneTenkoPerson } from '~/utils/api'
import {
  addPhoneAnswers, lastHeard, phoneFirstAnswerLogLine, phoneLevel, phonePressLogLine, phonesOnDesk, unverifiedAnswers, verifyPhoneAnswers,
  type PhoneBurst, type PhonePress,
} from '~/utils/phone-tenko'
import { recordVeinLine } from '~/utils/vein-line-log'

/** 検算の通信に失敗したとき、次に試すまで */
const RETRY_MS = 5000
/** 「〇〇さんで始めますか」を出したまま離れた人のために戻すまで (出している間は、画面を新しい版へ読み直せない) */
const CONFIRM_MS = 30_000

export const PHONE_GONE_MESSAGE = '携帯を確かめられませんでした。もう一度置いてください'
export const PHONE_OFFLINE_MESSAGE = '通信できないため、携帯を確かめられません'

/** `confirm` = 机の上に 2 人以上いるので、名前を 1 回確かめる / `checking` = 押した人を確かめている */
export type PhoneTenkoPhase = 'names' | 'confirm' | 'checking'

/**
 * @param ready 本人確認を待っている間か。別の方法で決まったら false になる
 * @param onPick 本人と確かめた
 */
export function usePhoneTenko(deskMin: number, ready: () => boolean, onPick: (person: PhoneTenkoPerson) => void) {
  const phase = ref<PhoneTenkoPhase>('names')
  /** 机の上にある人。出した順のまま並べ替えない (押す直前に名前が入れ替わらないように) */
  const people = ref<PhoneTenkoPerson[]>([])
  const chosen = ref<PhoneTenkoPerson | null>(null)
  /** 押したのに進めなかった理由 */
  const notice = ref<string | null>(null)
  /** 名前を出すための検算の通信ができていない */
  const offline = ref(false)

  const bursts = new Map<string, PhoneBurst>()
  /** 人 → 最初に電波を受けてから名前が出るまで (ms) */
  const nameMs = new Map<string, number>()
  let verifying = false
  let retryAt = 0
  /** 押すたび・やめるたびに進める。待っていた古い返事では進まない */
  let generation = 0
  let confirmAt = 0
  let press: PhonePress | null = null

  const openedAt = performance.now()
  let answered = false

  const beacon = usePhoneTenkoBeacon(() => true, (answers) => {
    if (!answered) recordVeinLine(phoneFirstAnswerLogLine(performance.now() - openedAt))
    answered = true
    addPhoneAnswers(bursts, answers, Date.now())
    refresh()
    void verify()
  }, () => {
    // PC の時計が変わり、ためた答えの新しさが分からなくなった
    bursts.clear()
    cancel()
    refresh()
  })

  function refresh() {
    const now = Date.now()
    const found = phonesOnDesk(bursts, deskMin, now)
    for (const id of nameMs.keys()) if (!found.has(id)) nameMs.delete(id)
    for (const [id, { burst }] of found) if (!nameMs.has(id)) nameMs.set(id, now - burst.heard[0]!.at)
    const kept = people.value.filter(p => found.has(p.employee_id))
    people.value = [...kept, ...[...found.values()].map(f => f.person).filter(p => !kept.some(k => k.employee_id === p.employee_id))]
    return found
  }

  /** まだ確かめていない答えの持ち主を、まとめて確かめる */
  async function verify() {
    const now = Date.now()
    if (verifying || !ready() || now < retryAt) return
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

  function finish(result: 'ok' | 'gone' | 'offline' | 'closed') {
    if (press) recordVeinLine(phonePressLogLine(result, press))
    press = null
    generation++
    phase.value = 'names'
    chosen.value = null
  }

  /** やめて名前の一覧に戻る (選び直す・別の方法の照会や手入力が始まった) */
  function cancel() {
    if (phase.value !== 'names') finish('closed')
  }

  function gone() {
    finish('gone')
    notice.value = PHONE_GONE_MESSAGE
  }

  /** 名前を押した。机の上に 2 人以上なら、名前を 1 回確かめる */
  function choose(person: PhoneTenkoPerson) {
    if (phase.value !== 'names') return
    notice.value = null
    const burst = refresh().get(person.employee_id)?.burst
    if (!burst) return gone()
    press = { nameMs: nameMs.get(person.employee_id)!, ageMs: Date.now() - lastHeard(burst), level: phoneLevel(burst), status: burst.answer.status }
    chosen.value = person
    if (people.value.length < 2) return start()
    confirmAt = Date.now()
    phase.value = 'confirm'
  }

  /** 選んだ人の、いちばん新しい答えを検算し直し、通れば進む */
  async function start() {
    const id = chosen.value!.employee_id
    const burst = refresh().get(id)?.burst
    if (!burst) return gone()
    const gen = ++generation
    phase.value = 'checking'
    const got = await verifyPhoneAnswers([burst.answer]).catch(() => null)
    if (gen !== generation) return
    if (!got) {
      finish('offline')
      notice.value = `${PHONE_OFFLINE_MESSAGE}。もう一度名前を押してください`
      return
    }
    const person = got.get(burst.answer.mac)
    if (person?.employee_id !== id) {
      // 登録が消された。前に確かめた答えでも、もう名前を出さない
      for (const b of bursts.values()) if (b.person?.employee_id === id) b.person = null
      refresh()
      return gone()
    }
    finish('ok')
    onPick(person)
  }

  const timer = setInterval(() => {
    const found = refresh()
    if (phase.value === 'confirm') {
      if (!found.has(chosen.value!.employee_id)) gone()
      else if (Date.now() - confirmAt >= CONFIRM_MS) cancel()
    }
    void verify()
  }, 1000)

  watch(ready, (on) => {
    cancel()
    notice.value = null
    if (on) void verify()
  }, { flush: 'sync' })
  onUnmounted(() => {
    clearInterval(timer)
    cancel()
    if (!answered) recordVeinLine(phoneFirstAnswerLogLine(null))
  })

  // 新しい版への自動の読み直しを止めるのは、押した後だけ (置きっぱなしの携帯の名前では止めない)
  useKioskScreen().declareReloadBlocked(() => phase.value !== 'names')

  return {
    phase: readonly(phase), people: readonly(people), chosen: readonly(chosen), notice: readonly(notice), offline: readonly(offline),
    beaconMessage: beacon.message, choose, start, cancel,
  }
}
