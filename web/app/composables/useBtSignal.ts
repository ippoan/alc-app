/**
 * 「スマホでログイン」のタブで、携帯の電波の強さを続けて測る (Refs ippoan/alc-app#1228)。
 * ここは見るだけで、判定は `useBtLogin` がする (「机の上に限る」を使う人だけ)。
 *
 * 携帯は PC の呼び出し (Classic) で起きて 8 秒間だけ電波 (BLE) を出すので、待ちながら呼び出す (`measureBtSignal`)。
 * ログインの見張りが電波も測っている途中なら、その結果を使う (`measureBtSignal`)。呼び出しだけをしている途中なら、
 * その回は測らない (携帯はもう起きていて、電波を取りこぼすため)
 */
import { btSignalTarget, fetchBtLocal, isBtMeasuring, isBtProbing, measureBtSignal, type BtSignal } from '~/utils/bt-login'

/** 測りはじめから次の測りはじめまで */
export const BT_SIGNAL_INTERVAL_MS = 15_000
/** 1 回が長引いたときも、次までにこれだけは空ける */
const MIN_GAP_MS = 1000
export const BT_SIGNAL_MAX_ROWS = 40

export type BtSignalRow = BtSignal & { id: number, at: number, place: string }

/** @param phoneAddress 有効にしてある携帯 */
export function useBtSignal(phoneAddress: () => string) {
  const running = ref(false)
  /** 測りはじめられなかった理由 */
  const error = ref<string | null>(null)
  /** 新しい順 */
  const rows = ref<BtSignalRow[]>([])
  /** 場所のメモ。次に測る行から付く */
  const place = ref('')
  let timer: ReturnType<typeof setTimeout> | undefined
  /** 止めたら進める (待っていた古い結果を捨てる) */
  let generation = 0
  let lastId = 0

  function stop() {
    generation++
    clearTimeout(timer)
    running.value = false
  }

  async function start() {
    stop()
    const gen = generation
    running.value = true
    error.value = null
    const local = await fetchBtLocal()
    if (gen !== generation) return
    if (!local.ok) {
      stop()
      error.value = local.message
      return
    }
    const target = await btSignalTarget(local.address)
    if (gen === generation) void round(gen, target)
  }

  async function round(gen: number, target: string) {
    const at = Date.now()
    if (isBtMeasuring() || !isBtProbing()) {
      const label = place.value.trim()
      const got = await measureBtSignal(phoneAddress(), target)
      if (gen !== generation) return
      rows.value = [{ ...got, id: ++lastId, at, place: label }, ...rows.value].slice(0, BT_SIGNAL_MAX_ROWS)
    }
    timer = setTimeout(() => { void round(gen, target) }, Math.max(at + BT_SIGNAL_INTERVAL_MS - Date.now(), MIN_GAP_MS))
  }

  onUnmounted(stop)

  return { running: readonly(running), error: readonly(error), rows: readonly(rows), place, start, stop }
}
