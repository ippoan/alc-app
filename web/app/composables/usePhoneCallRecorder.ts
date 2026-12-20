/**
 * 携帯への電話の着信を、サーバーの着信履歴 (`/api/tenko/phone-calls`) に自動で残す。トップ画面 (`pages/index.vue`) で 1 回だけ呼ぶ。
 *
 * 着信ごとに、鳴り始め・番号・出た・終わったのたびに同じ id で送る (サーバーは空いている欄だけを埋めるので、送り直しても壊れない)。
 * 携帯とつながるたびに携帯の中の履歴も送り、この画面が動いていなかった間・送れなかった着信をサーバーが足す。
 */
import { putPhoneCall, sendPhoneHistory } from '~/utils/api'
import type { PhoneCallRecord } from '~/composables/usePhoneBridgeSerial'

/** 送れなかったときにやり直す間隔と回数。これで届かない分は、次に携帯とつながったときの履歴で埋まる */
export const PHONE_RECORD_RETRY_MS = 10_000
const RETRY_MAX = 6

/** 履歴が増えた・変わった回数 (一覧が読み直す合図。アプリ全体で 1 つ) */
const changes = ref(0)
export function usePhoneCallChanges() {
  return readonly(changes)
}

export function usePhoneCallRecorder(): void {
  const serial = usePhoneBridgeSerial()
  let stopped = false

  async function send(what: string, fn: () => Promise<unknown>): Promise<void> {
    for (let i = 0; i < RETRY_MAX && !stopped; i++) {
      try {
        await fn()
        changes.value += 1
        return
      }
      catch (e) {
        // 消した着信への送り直しは 404 で断られる。やり直さない
        const status = (e as { status?: number } | null)?.status
        console.warn(`[PHONE] 着信履歴を送れませんでした (${what}) status=${status ?? '-'}`)
        if (status === 404 || status === 400) return
        await new Promise(resolve => setTimeout(resolve, PHONE_RECORD_RETRY_MS))
      }
    }
  }

  const { onCall, onHistory } = serial
  const offCall = onCall(({ id, ...call }: PhoneCallRecord) => void send('call', () => putPhoneCall(id, call)))
  const offHistory = onHistory((mac, items) => void send('history', () => sendPhoneHistory(mac, items)))
  onUnmounted(() => {
    stopped = true
    offCall()
    offHistory()
  })
}
