/**
 * 運行管理者席が止まった・直ったことを、席の購読 (`useTimecardWatch`) で recorder へ知らせる (Refs ippoan/alc-app#1340)。
 * recorder は選んだ携帯の警報を鳴らす・止める (`cf-alc-recorder/src/seat-alarm.ts`)。
 *
 * 機械が止まった席は鍵を取り直せず HTTP では知らせられないので、張ってある購読で送る。定期の送信も送り直しもしない。
 *
 * - **止まった**: 席の警告 (`useSeatWarning`) が出たとき。つながっていなければ送らない (次につながるときには席は直っている)
 * - **直った**: 席の鍵が取れたと分かったときだけ。**警告が消えただけでは送らない** — 鍵の失効の警告は、機械を抜いても
 *   いったん消える
 *   - 警告が消えて、鍵が取れたとき
 *   - 鍵が失敗の後に取れたとき (`managerJwtRecoveredCount`)
 *   - 購読がつながったとき、いつも (つなぐには鍵が要る。止まっている間に画面を開き直した席もこれで止まる)
 *   - 席の人が警告デバイスを「使わない」にしたとき (自分で見張りをやめた)
 *
 * 同じ合図を重ねて送っても、鳴らし直しにはならない (受け側が見分ける)
 */
import type { Ref } from 'vue'

export function useSeatAlarmReport(watcher: {
  isConnected: Readonly<Ref<boolean>>
  send: (message: Record<string, unknown>) => void
}): void {
  const { warning } = useSeatWarning()
  const { enabled } = useAlarmDeviceSetting()
  const { getManagerJwt, managerJwtRecoveredCount } = useManagerDeviceToken()

  const report = (active: boolean) => watcher.send({ type: 'seat_alarm', active })

  watch(warning, async (now, before) => {
    if (now !== null) {
      if (before === null) report(true)
      return
    }
    // 「使わない」にして消えた分は下で送る
    if (enabled.value === false) return
    const jwt = await getManagerJwt().catch(() => null)
    // 待っている間にまた止まっていたら送らない
    if (jwt !== null && warning.value === null) report(false)
  })
  watch(managerJwtRecoveredCount, () => report(false))
  watch(watcher.isConnected, (connected) => {
    if (connected) report(false)
  })
  watch(enabled, (use) => {
    if (use === false) report(false)
  })
}
