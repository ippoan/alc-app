/**
 * 「机の上に置いて合わせる」(Refs ippoan/alc-app#1228)。携帯を机の上に置いたまま 4 回測り、「机の上」の基準を決める。
 * 電波の強さは PC と携帯の組で変わるので、決め打ちにしない
 */
import { BT_FIT_NEEDED, BT_FIT_ROUNDS, fitBtDeskMin, isBtMeasuring, isBtProbing, measureBtPhone } from '~/utils/bt-login'
import { BT_SIGNAL_INTERVAL_MS } from '~/composables/useBtSignal'

/** @param onFit 決まった基準 (dBm) を受け取る */
export function useBtDeskFit(phoneAddress: () => string, onFit: (deskMin: number) => void) {
  const running = ref(false)
  /** 測り終えた回数 */
  const rounds = ref(0)
  const error = ref<string | null>(null)
  let timer: ReturnType<typeof setTimeout> | undefined
  /** 止めたら進める (待っていた古い結果を捨てる) */
  let generation = 0
  let medians: number[] = []

  function stop() {
    generation++
    clearTimeout(timer)
    running.value = false
  }

  function start() {
    stop()
    running.value = true
    rounds.value = 0
    error.value = null
    medians = []
    void round(generation)
  }

  async function round(gen: number) {
    const at = Date.now()
    // 見張りが呼び出しだけをしている途中は、電波を取りこぼすので数えずに次へ回す
    if (isBtMeasuring() || !isBtProbing()) {
      const got = await measureBtPhone(phoneAddress())
      if (gen !== generation) return
      if (got.strength) medians.push(got.strength.median)
      if (++rounds.value === BT_FIT_ROUNDS) {
        stop()
        const deskMin = fitBtDeskMin(medians)
        if (deskMin === null) error.value = `${BT_FIT_ROUNDS} 回のうち ${medians.length} 回しか電波を受けられず、合わせられませんでした (${BT_FIT_NEEDED} 回以上要ります)。${got.message ?? '携帯を机の上に置いたまま、もう一度お試しください'}`
        else onFit(deskMin)
        return
      }
    }
    timer = setTimeout(() => { void round(gen) }, Math.max(at + BT_SIGNAL_INTERVAL_MS - Date.now(), 1000))
  }

  onUnmounted(stop)

  return { running: readonly(running), rounds: readonly(rounds), error: readonly(error), start, stop }
}
