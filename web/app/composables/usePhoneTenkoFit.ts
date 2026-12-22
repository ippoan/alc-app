/**
 * 「携帯で点呼」の「机の上に置いて合わせる」(Refs ippoan/alc-app#1237)。登録済みの携帯を机に置き、答え 4 回ぶんの強さから
 * 「机の上」の基準を決める。計算はスマホでログインと同じ `fitBtDeskMin`。
 * 電波・答え・持ち主の検算は、点呼の画面と同じ入れ物 (`usePhoneTenkoRadio`) のものを読む。
 * 近くのほかの携帯を混ぜないよう、一番強い 1 台の分だけを使う
 */
import { BT_FIT_NEEDED, BT_FIT_ROUNDS, fitBtDeskMin } from '~/utils/bt-login'
import { median } from '~/utils/median'
import type { PhoneBurst } from '~/utils/phone-tenko'

/** 携帯が 4 回答えるのを待つ上限 (答えの間隔は長くて 30 秒ほど) */
const LIMIT_MS = 3 * 60_000
/** これだけ聞こえなければ、その回の答えは終わった */
const BURST_END_MS = 3000

/** @param onFit 決まった基準 (dBm) を受け取る */
export function usePhoneTenkoFit(onFit: (deskMin: number) => void) {
  const running = ref(false)
  /** 数え終えた答えの回数 */
  const rounds = ref(0)
  const error = ref<string | null>(null)
  /** 合わせるのに使った携帯の持ち主 */
  const usedName = ref<string | null>(null)
  let timer: ReturnType<typeof setInterval> | undefined
  let startedAt = 0
  /** 合わせ始めた後の答え (入れ物が 40 秒で捨てた後も、ここでは残す) */
  let own = new Set<PhoneBurst>()

  const { bursts, offline, message, hold } = usePhoneTenkoRadio({
    onHeard: (answers) => {
      if (!running.value) return
      for (const { mac } of answers) {
        const burst = bursts.get(mac)!
        // 始める前から続いていた答えは、置く途中の強さが混ざるので使わない
        if (burst.heard[0]!.at >= startedAt) own.add(burst)
      }
    },
    onReset: (reason) => {
      if (!running.value) return
      stop()
      error.value = reason === 'clock' ? 'この PC の時計が変わったため、やめました。もう一度お試しください' : '途中でやめました。もう一度お試しください'
    },
  })
  // 合わせる前の端末では、測っている間だけ電波を出す
  hold(() => running.value)

  function stop() {
    clearInterval(timer)
    running.value = false
  }

  function start() {
    stop()
    own = new Set()
    rounds.value = 0
    error.value = usedName.value = null
    startedAt = Date.now()
    running.value = true
    timer = setInterval(tick, 1000)
  }

  /** 携帯ごとの、終わった答えの中央値。強い順 */
  function finished(): { name: string, medians: number[], level: number }[] {
    const now = Date.now()
    const phones = new Map<string, { name: string, medians: number[] }>()
    for (const { person, heard } of own) {
      if (!person || now - heard.at(-1)!.at < BURST_END_MS) continue
      const row = phones.get(person.handle) ?? { name: person.name, medians: [] }
      row.medians.push(median(heard.map(h => h.rssi))!)
      phones.set(person.handle, row)
    }
    return [...phones.values()].map(p => ({ ...p, level: median(p.medians)! })).sort((a, b) => b.level - a.level)
  }

  function tick() {
    const phones = finished()
    rounds.value = Math.min(phones[0]?.medians.length ?? 0, BT_FIT_ROUNDS)
    const late = Date.now() - startedAt >= LIMIT_MS
    if (rounds.value < BT_FIT_ROUNDS && !late) return
    // 時間が来たら、通りがかりの 1〜2 回だけの携帯は除いて、一番強い 1 台
    const used = phones.find(p => p.medians.length >= BT_FIT_NEEDED)
    const reason = message.value
    const unverified = offline.value
    stop()
    if (used) {
      usedName.value = used.name
      onFit(fitBtDeskMin(used.medians)!)
    }
    else {
      error.value = reason
        ?? (unverified ? '携帯の持ち主を確かめられませんでした。通信と、この端末の登録を確かめてください'
          : `登録済みの携帯の答えが足りず、合わせられませんでした (${rounds.value} 回。${BT_FIT_NEEDED} 回以上要ります)。携帯の登録を確かめ、机の上に置いたまま、もう一度お試しください`)
    }
  }

  onUnmounted(stop)

  return { running: readonly(running), rounds: readonly(rounds), error: readonly(error), usedName: readonly(usedName), message, start, stop }
}
