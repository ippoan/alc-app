/**
 * 「携帯で点呼」の「机の上に置いて合わせる」(Refs ippoan/alc-app#1237)。登録済みの携帯を机に置き、答え 4 回ぶんの強さから
 * 「机の上」の基準を決める。計算はスマホでログインと同じ `fitBtDeskMin`。
 * 近くのほかの人の携帯を混ぜないよう、答えはサーバーで本人を確かめ、一番強い人の分だけを使う
 */
import { BT_FIT_NEEDED, BT_FIT_ROUNDS, fitBtDeskMin } from '~/utils/bt-login'
import { median } from '~/utils/median'
import { verifyPhoneAnswers, type PhoneAnswer } from '~/utils/phone-tenko'

/** 携帯が 4 回答えるのを待つ上限 (答えの間隔は長くて 30 秒ほど) */
const LIMIT_MS = 3 * 60_000
/** これだけ聞こえなければ、その回の答えは終わった */
const BURST_END_MS = 3000
const VERIFY_EVERY_MS = 3000

type Burst = { answer: PhoneAnswer, rssi: number[], lastMs: number, /** 持ち主。まだ確かめていなければ undefined、登録の無い携帯は null */ person?: { id: string, name: string } | null }

/** @param onFit 決まった基準 (dBm) を受け取る */
export function usePhoneTenkoFit(onFit: (deskMin: number) => void) {
  const running = ref(false)
  /** 数え終えた答えの回数 */
  const rounds = ref(0)
  const error = ref<string | null>(null)
  /** 合わせるのに使った携帯の持ち主 */
  const usedName = ref<string | null>(null)
  let timer: ReturnType<typeof setInterval> | undefined
  let generation = 0
  let startedAt = 0
  let bursts = new Map<string, Burst>()
  let verifying = false
  let verifyAt = 0
  let verifyFailed = false

  const beacon = usePhoneTenkoBeacon(() => running.value, (answers) => {
    for (const a of answers) {
      const burst = bursts.get(a.mac) ?? { answer: a, rssi: [], lastMs: 0 }
      burst.rssi.push(a.rssi)
      burst.lastMs = Math.max(burst.lastMs, a.last_ms)
      bursts.set(a.mac, burst)
    }
  }, () => {
    if (!running.value) return
    stop()
    error.value = 'この PC の時計が変わったため、やめました。もう一度お試しください'
  })

  function stop() {
    generation++
    clearInterval(timer)
    running.value = false
  }

  function start() {
    stop()
    bursts = new Map()
    verifying = verifyFailed = false
    rounds.value = verifyAt = 0
    error.value = usedName.value = null
    startedAt = Date.now()
    running.value = true
    timer = setInterval(tick, 1000)
  }

  async function verify(gen: number) {
    const waiting = [...bursts.values()].filter(b => b.person === undefined)
    if (!waiting.length || verifying || Date.now() < verifyAt) return
    verifying = true
    verifyAt = Date.now() + VERIFY_EVERY_MS
    const people = await verifyPhoneAnswers(waiting.map(b => b.answer)).catch(() => null)
    if (gen !== generation) return
    verifying = false
    verifyFailed = !people
    // 確かめられなかったときは次の回でもう一度
    if (!people) return
    for (const b of waiting) {
      const found = people.get(b.answer.mac)
      b.person = found ? { id: found.employee_id, name: found.name } : null
    }
  }

  /** 人ごとの、終わった答えの中央値。強い順 */
  function finished(): { name: string, medians: number[], level: number }[] {
    const now = Date.now()
    const people = new Map<string, { name: string, medians: number[] }>()
    for (const { person, rssi, lastMs } of bursts.values()) {
      if (!person || now - lastMs < BURST_END_MS) continue
      const row = people.get(person.id) ?? { name: person.name, medians: [] }
      row.medians.push(median(rssi)!)
      people.set(person.id, row)
    }
    return [...people.values()].map(p => ({ ...p, level: median(p.medians)! })).sort((a, b) => b.level - a.level)
  }

  function tick() {
    void verify(generation)
    const people = finished()
    rounds.value = Math.min(people[0]?.medians.length ?? 0, BT_FIT_ROUNDS)
    const late = Date.now() - startedAt >= LIMIT_MS
    if (rounds.value < BT_FIT_ROUNDS && !late) return
    // 時間が来たら、通りがかりの 1〜2 回だけの人は除いて、一番強い人
    const used = people.find(p => p.medians.length >= BT_FIT_NEEDED)
    const reason = beacon.message.value
    stop()
    if (used) {
      usedName.value = used.name
      onFit(fitBtDeskMin(used.medians)!)
    }
    else {
      error.value = reason
        ?? (verifyFailed ? '携帯の持ち主を確かめられませんでした。通信と、この端末の登録を確かめてください'
          : `登録済みの携帯の答えが足りず、合わせられませんでした (${rounds.value} 回。${BT_FIT_NEEDED} 回以上要ります)。携帯の登録を確かめ、机の上に置いたまま、もう一度お試しください`)
    }
  }

  onUnmounted(stop)

  return { running: readonly(running), rounds: readonly(rounds), error: readonly(error), usedName: readonly(usedName), message: beacon.message, start, stop }
}
