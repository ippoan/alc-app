/**
 * 通常点呼の「携帯で点呼」(Refs ippoan/alc-app#1237)。画面を開いている間ビーコンを出して携帯の答えをためておき、
 * ボタンを押したら、サーバーで検算できた人をリストに出す。
 *
 * 進むのは、**選んだ後に検算し直して本人と確かめた**答え (選ぶ 10 秒前より新しいもの) の強さが、机の上の基準以上の
 * ときだけ。リストを出した後に登録が消された人・離れている人・古い答えでは進まない
 */
import type { PhoneTenkoPerson } from '~/utils/api'
import {
  PHONE_FRESH_MS, addPhoneAnswers, deskBursts, phoneLevel, phonePeople, phoneTenkoLogLine, verifyPhoneAnswers,
  type PhoneBurst, type PhonePerson,
} from '~/utils/phone-tenko'
import { recordVeinLine } from '~/utils/vein-line-log'

/** 選んだ後、机の上と分かるまで待つ上限 (答えの間隔は長くて 30 秒ほど) */
export const PHONE_WAIT_MS = 35_000
/** リストを開いたまま誰も触らなければ閉じる (開いている間は、画面を新しい版へ読み直せないため) */
const IDLE_CLOSE_MS = 3 * 60_000

/** `confirm` = 机の上に 2 人以上いるので、名前を 1 回確かめる / `failed` = 時間内に机の上と分からなかった */
export type PhoneTenkoPhase = 'closed' | 'list' | 'confirm' | 'waiting' | 'failed'

/**
 * @param ready 本人確認を待っている間か。別の方法で決まったら false になり、リストを閉じて待ちもやめる
 * @param onPick 本人と確かめた
 */
export function usePhoneTenko(deskMin: number, ready: () => boolean, onPick: (person: PhoneTenkoPerson) => void) {
  const phase = ref<PhoneTenkoPhase>('closed')
  const people = ref<PhonePerson[]>([])
  const chosen = ref<PhonePerson | null>(null)
  const secondsLeft = ref(0)
  /** 検算の通信ができていない */
  const offline = ref(false)

  const bursts = new Map<string, PhoneBurst>()
  let timer: ReturnType<typeof setInterval> | undefined
  /** 選ぶたび・閉じるたびに進める。待っていた古い返事では進まない */
  let generation = 0
  let checking = false
  /** 開く・閉じるたびに進める。前に開いていたときの検算の返事は、名前にも使わない */
  let session = 0
  let openedAt = 0
  let touchedAt = 0
  let chosenAt = 0
  let listMs: number | null = null

  const beacon = usePhoneTenkoBeacon(() => true, answers => addPhoneAnswers(bursts, answers, Date.now()), () => {
    // ためた答えの新しさが分からなくなったので、捨ててやり直してもらう
    bursts.clear()
    close()
  })

  function refresh() {
    people.value = phonePeople(bursts, deskMin, Date.now())
    if (people.value.length && listMs === null) listMs = Date.now() - openedAt
  }

  async function check() {
    if (checking) return
    const gen = generation
    const opened = session
    const target = phase.value === 'waiting' ? chosen.value : null
    const since = chosenAt - PHONE_FRESH_MS
    const onDesk = target ? deskBursts(bursts, target.employee_id, deskMin, since) : []
    // 進む前の答えは、リストに出したときに確かめた分も、もう一度確かめる
    const asking = [...new Set([...onDesk, ...[...bursts.values()].filter(b => b.person === undefined)])]
    if (!asking.length) return
    const levels = new Map(onDesk.map(b => [b, phoneLevel(b, since)!]))
    checking = true
    const got = await verifyPhoneAnswers(asking.map(b => b.answer)).catch(() => null)
    if (opened !== session) return
    checking = false
    offline.value = !got
    if (got) for (const b of asking) b.person = got.get(b.answer.mac) ?? null
    refresh()
    if (gen !== generation) return void check()
    const used = got && target && onDesk.find(b => b.person?.employee_id === target.employee_id)
    if (!used) return
    const person = used.person!
    end('ok', { level: levels.get(used)!, status: used.answer.status })
    onPick(person)
  }

  function tick() {
    const now = Date.now()
    refresh()
    if (phase.value === 'waiting') {
      secondsLeft.value = Math.max(0, Math.ceil((chosenAt + PHONE_WAIT_MS - now) / 1000))
      if (!secondsLeft.value) {
        generation++
        touchedAt = now
        phase.value = 'failed'
        log('timeout')
        return
      }
    }
    else if (now - touchedAt >= IDLE_CLOSE_MS) return close()
    void check()
  }

  function log(result: 'ok' | 'timeout' | 'closed', used: { level: number, status: number } | null = null) {
    const waited = phase.value === 'waiting' || phase.value === 'failed'
    recordVeinLine(phoneTenkoLogLine({ result, listMs, waitMs: waited ? Date.now() - chosenAt : null, used }))
  }

  function end(result: 'ok' | 'closed', used: { level: number, status: number } | null = null) {
    // 時間切れは、そのとき 1 行残してある
    if (phase.value !== 'failed') log(result, used)
    generation++
    session++
    checking = false
    clearInterval(timer)
    phase.value = 'closed'
    people.value = []
    chosen.value = null
    offline.value = false
  }

  function open() {
    if (phase.value !== 'closed' || !ready()) return
    openedAt = touchedAt = Date.now()
    listMs = null
    // 前に開いたときの検算は使わない (その後で登録が消された人を出さない)
    for (const b of bursts.values()) b.person = undefined
    phase.value = 'list'
    timer = setInterval(tick, 1000)
    tick()
  }

  function close() {
    if (phase.value !== 'closed') end('closed')
  }

  function wait() {
    generation++
    chosenAt = Date.now()
    phase.value = 'waiting'
    tick()
  }

  /** リストから選んだ。机の上の人が 2 人以上なら、名前を 1 回確かめる */
  function choose(person: PhonePerson) {
    chosen.value = person
    touchedAt = Date.now()
    if (people.value.filter(p => p.onDesk).length >= 2) phase.value = 'confirm'
    else wait()
  }

  /** 選び直す */
  function back() {
    generation++
    touchedAt = Date.now()
    chosen.value = null
    phase.value = 'list'
  }

  watch(ready, (on) => { if (!on) close() }, { flush: 'sync' })
  onUnmounted(close)

  // リストを開いている間は、新しい版への自動の読み直しを止める
  useKioskScreen().declareReloadBlocked(() => phase.value !== 'closed')

  return {
    phase: readonly(phase), people: readonly(people), chosen: readonly(chosen), secondsLeft: readonly(secondsLeft), offline: readonly(offline),
    beaconMessage: beacon.message, open, close, choose, wait, back,
  }
}
