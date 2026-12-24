/**
 * 通常点呼の「携帯で点呼」の流れ (Refs ippoan/alc-app#1237)。答えをためて持ち主を確かめるのは `usePhoneTenkoRadio`。
 *
 * 流れは 1 本: 名前を選ぶ → 机の上ならすぐ確かめて進む、でなければ机に置くのを待つ。
 * - `idle`: **机の上にある人の名前だけ**を自動で出す
 * - `list` (「探す」): 近くの人を全員出す。★ 机の上でない人の名前を出すのはここだけ
 * - `waiting`: 選んだ人が机に置くのを待つ (最長 35 秒)。そばを通っただけでは進まない。ほかの段で弱くなった人もここに入る
 * - `confirm`: ほかにも机の上の人 (選んだ人より強い人を含む) が居るとき、名前を 1 回確かめる
 * - `checking`: 登録が消されていないかをサーバーで確かめ直す。通れば進む
 *
 * ★ 名前を消すときの余裕 (`onDesk`) は表示だけ。進んでよいかは、必ず「いちばん新しい答えが基準以上」(`strong`) で見る
 */
import type { PhoneTenkoPerson } from '~/utils/api'
import { phoneFirstNameLogLine, phonePressLogLine, phoneWaitLogLine, verifyPhoneAnswers, waitedPhone, type NearbyPhone, type PhonePress, type PhonePressResult } from '~/utils/phone-tenko'
import { recordVeinLine } from '~/utils/vein-line-log'

/** 選んだ人が机に置くのを待つ上限 (答えの間隔は長くて 30 秒ほど) */
export const PHONE_WAIT_MS = 35_000
/** 触らないまま離れた人のために戻すまで (開いている間は、画面を新しい版へ読み直せない) */
const LIST_MS = 60_000
const CONFIRM_MS = 30_000

export const PHONE_GONE_MESSAGE = '携帯を確かめられませんでした。もう一度置いてください'
export const PHONE_OFFLINE_MESSAGE = '通信できないため、携帯を確かめられません'

export type PhoneTenkoPhase = 'idle' | 'list' | 'waiting' | 'confirm' | 'checking'

/**
 * @param ready 本人確認を待っている間か。別の方法で決まったら false になる
 * @param onPick 本人と確かめた
 */
export function usePhoneTenko(deskMin: number, ready: () => boolean, onPick: (person: PhoneTenkoPerson) => void) {
  const { bursts, nearby, offline, message, forget } = usePhoneTenkoRadio({ onHeard: watchWait, onReset: cancel })
  const phase = ref<PhoneTenkoPhase>('idle')
  const chosen = ref<PhoneTenkoPerson | null>(null)
  const secondsLeft = ref(0)
  /** 選んだのに進めなかった理由 */
  const notice = ref<string | null>(null)

  const onDesk = computed(() => nearby.value.filter(p => p.onDesk).map(p => p.person))
  /** いま名前を出してよい人 */
  const people = computed(() => phase.value === 'list' ? nearby.value.map(p => p.person) : onDesk.value)

  const openedAt = Date.now()
  /** 机の上の人 → 最初に電波を受けてから (画面を開く前なら、開いてから) 名前が出るまで (ms) */
  const nameMs = new Map<string, number>()
  let named = false
  let from: PhonePress['from'] = 'desk'
  let press: PhonePress | null = null
  /** 選ぶたび・やめるたびに進める。待っていた古い返事では進まない */
  let generation = 0
  /** いまの段に入った時刻 */
  let since = 0

  const find = (id: string): NearbyPhone | undefined => nearby.value.find(p => p.person.employee_id === id)
  /** 選んだ人の携帯が、いま机の上と言い切れるか (進む判定) */
  function strong(): NearbyPhone | undefined {
    const phone = find(chosen.value!.employee_id)
    return phone && phone.level >= deskMin ? phone : undefined
  }

  function enter(next: PhoneTenkoPhase) {
    generation++
    since = Date.now()
    phase.value = next
  }

  function noteWait(result: 'ok' | 'timeout' | 'closed') {
    recordVeinLine(phoneWaitLogLine(result, Date.now() - since, waitedPhone(bursts, chosen.value!.employee_id, deskMin, since).max))
  }

  function notePress(result: PhonePressResult) {
    if (press) recordVeinLine(phonePressLogLine(result, press))
    press = null
  }

  /** 最初の画面に戻る */
  function finish(result: PhonePressResult, why: string | null = null) {
    notePress(result)
    enter('idle')
    chosen.value = null
    notice.value = why
  }

  /** やめて最初の画面に戻る (閉じる・別の方法の照会や手入力が始まった) */
  function cancel() {
    if (phase.value === 'idle') return
    if (phase.value === 'waiting') noteWait('closed')
    finish('closed')
  }

  /** 「探す」 */
  function openList() {
    if (phase.value !== 'idle') return
    notice.value = null
    enter('list')
  }

  /** 選び直す: 「探す」から来た人は一覧へ、置いて出た名前から来た人は最初の画面へ */
  function back() {
    const list = from === 'find'
    cancel()
    if (list) openList()
  }

  function choose(person: PhoneTenkoPerson) {
    if (phase.value !== 'idle' && phase.value !== 'list') return
    notice.value = null
    from = phase.value === 'list' ? 'find' : 'desk'
    chosen.value = person
    if (strong()) proceed()
    else wait()
  }

  /** 机に置くのを待つ。進む途中で弱くなっていたら、そこまでの 1 回はログに残す */
  function wait() {
    notePress('weak')
    enter('waiting')
    secondsLeft.value = PHONE_WAIT_MS / 1000
  }

  /** 机の上と分かった。まぎらわしい人が居るときだけ、名前を 1 回確かめる */
  function proceed() {
    const { person, lastMs, level } = strong()!
    press = { from, nameMs: from === 'desk' ? nameMs.get(person.employee_id)! : null, ageMs: Date.now() - lastMs, level, status: person.status }
    // 選んだ人は基準以上なので、それより強い人も必ず机の上に数えられている
    if (onDesk.value.some(p => p.employee_id !== person.employee_id)) enter('confirm')
    else void start()
  }

  /** 選んだ人のいちばん新しい答えを検算し直し、通れば進む */
  async function start() {
    const id = chosen.value!.employee_id
    const phone = strong()
    if (!phone) return wait()
    enter('checking')
    const gen = generation
    const got = await verifyPhoneAnswers([phone.burst.answer]).catch(() => null)
    if (gen !== generation) return
    if (!got) return finish('offline', `${PHONE_OFFLINE_MESSAGE}。もう一度お試しください`)
    const person = got.get(phone.burst.answer.mac)
    if (person?.employee_id !== id) {
      press!.status = undefined
      forget(id)
      return finish('gone', PHONE_GONE_MESSAGE)
    }
    // 通信の間に弱くなった
    if (!strong()) return wait()
    finish('ok')
    onPick(person)
  }

  /** 待っている人が机に置いたか */
  function watchWait() {
    if (phase.value !== 'waiting' || !waitedPhone(bursts, chosen.value!.employee_id, deskMin, since).steady) return
    // 標本はそろっても、いちばん新しい強さがもう弱ければ待ち続ける
    if (!strong()) return
    noteWait('ok')
    proceed()
  }

  const timer = setInterval(() => {
    const elapsed = Date.now() - since
    if (phase.value === 'list' && elapsed >= LIST_MS) cancel()
    if (phase.value === 'confirm') {
      if (!strong()) wait()
      else if (elapsed >= CONFIRM_MS) cancel()
    }
    if (phase.value === 'waiting') {
      secondsLeft.value = Math.max(0, Math.ceil((PHONE_WAIT_MS - elapsed) / 1000))
      if (secondsLeft.value) return
      noteWait('timeout')
      finish('closed', PHONE_GONE_MESSAGE)
    }
  }, 1000)

  watch(onDesk, (now) => {
    for (const id of nameMs.keys()) if (!now.some(p => p.employee_id === id)) nameMs.delete(id)
    for (const { employee_id } of now) {
      if (!nameMs.has(employee_id)) nameMs.set(employee_id, Date.now() - Math.max(find(employee_id)!.burst.heard[0]!.at, openedAt))
    }
  }, { immediate: true, flush: 'sync' })
  watch(() => ready() && onDesk.value.length > 0, (shown) => {
    if (!shown || named) return
    named = true
    recordVeinLine(phoneFirstNameLogLine(Date.now() - openedAt))
  }, { immediate: true, flush: 'sync' })
  watch(ready, () => {
    cancel()
    notice.value = null
  }, { flush: 'sync' })
  onUnmounted(() => {
    clearInterval(timer)
    cancel()
    if (!named) recordVeinLine(phoneFirstNameLogLine(null))
  })

  // 新しい版への自動の読み直しを止めるのは、触っている間だけ (置きっぱなしの携帯の名前では止めない)
  useKioskScreen().declareReloadBlocked(() => phase.value !== 'idle')

  return {
    phase: readonly(phase), people, chosen: readonly(chosen), secondsLeft: readonly(secondsLeft), notice: readonly(notice), offline,
    beaconMessage: message, openList, choose, start, back, cancel,
  }
}
