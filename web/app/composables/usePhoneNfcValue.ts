/**
 * 「携帯をかざして点呼」の値を、読み取り機 (Vein Station) へ渡し続ける (Refs ippoan/alc-app#1250)。
 * 機体は値を持つ間だけ携帯に聞く。値は 1 分ごとに替わるので、替わるたび・機体をつなぎ直すたびに送る。
 * やめるときは送るのをやめるだけ (機体が残り秒で捨てる)。
 *
 * `key` が `seat` (運行管理者席) のときは席の鍵で値を取り、警告デバイス (Echo) にも渡す。携帯に聞ける機体が
 * 2 台つながっていれば警告デバイスを先に使う。
 *
 * ★ `wanted` が false・機体が対応していない (`CAPS` に `HCE` が無い) 間は、値を取りにも行かない
 */
import type { PhoneTenkoKey } from '~/utils/api'
import { hasHceCap } from '~/utils/device-line'
import { phoneNfcValueSeconds } from '~/utils/phone-nfc'
import { createPhoneTenkoValues } from '~/utils/phone-tenko-values'

const TICK_MS = 1000

export function usePhoneNfcValue(wanted: () => boolean, key: PhoneTenkoKey = 'kiosk') {
  const devices = key === 'seat' ? [useAlarmDevice(), useVeinSerial()] : [useVeinSerial()]
  /** 携帯に聞ける機体 (無ければ undefined) */
  const device = () => devices.find(d => hasHceCap(d.deviceInfo.value))
  const values = createPhoneTenkoValues(tick, key)
  let timer: ReturnType<typeof setInterval> | undefined
  let sent: string | null = null

  function tick() {
    // 通信できない間は検算もできないので、値も渡さない
    if (!navigator.onLine) return
    if (values.clockJumped()) {
      // 手元の値の期間は前の時計のもの。取り直す
      values.reset()
      sent = null
    }
    const current = values.current()
    if (!current || sent === current.value) return
    // 送れなかったら (ファームの書き込み中) 次の巡りで試す
    if (device()?.sendHceValue(current.value, phoneNfcValueSeconds(current.until_ms, Date.now()))) sent = current.value
  }

  function stop() {
    clearInterval(timer)
    values.reset()
    sent = null
  }

  // 機体をつなぎ直すと `deviceInfo` が替わる → 前の値は機体に残っていないので、初めから送り直す
  watch(() => (wanted() && device()?.deviceInfo.value) || null, (info) => {
    stop()
    if (!info) return
    timer = setInterval(tick, TICK_MS)
    tick()
  }, { immediate: true })
  onScopeDispose(stop)
}
