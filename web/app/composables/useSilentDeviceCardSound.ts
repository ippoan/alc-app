/**
 * スピーカーの無い機体 (ESP32-C6 の Vein Station) でカードを読んだとき、機体の代わりに画面が鳴らす。
 *
 * - `EVT TIMECARD` (IC カード・運転免許証。1 回のタッチで 1 行) → 読めた音
 * - `EVT NFC_MULTI_CARD` (2 枚重なり。機体は読まずに捨てる) → 断った音
 *
 * 免許証は `EVT NFC_LICENSE` も同じタッチで出るので、二重に鳴らさないよう `TIMECARD` だけを見る。
 * スピーカーのある機体は自分で鳴らすので、ここでは鳴らさない。
 */
import { playCardNg, playCardOk } from '~/utils/chime'
import { isSilentDevice } from '~/utils/device-line'

let started = false

export function useSilentDeviceCardSound() {
  const vein = useVeinSerial()

  /** 起動から 1 回だけ配線する (画面をまたいで 1 本) */
  function start(): void {
    if (started || !import.meta.client) return
    started = true
    vein.onEvent((name) => {
      if (!isSilentDevice(vein.deviceInfo.value)) return
      if (name === 'TIMECARD') playCardOk()
      else if (name === 'NFC_MULTI_CARD') playCardNg()
    })
  }

  return { start }
}
