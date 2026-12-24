import { hasHceCap } from '~/utils/device-line'
import { loadPhoneNfcEnabled, savePhoneNfcEnabled } from '~/utils/phone-nfc'

/** 設定の画面で変えたら、点呼の画面と値を送る側にすぐ効くように 1 つだけ持つ */
const enabled = ref(false)

/** この端末の「携帯をかざして点呼」の設定 (Refs ippoan/alc-app#1250)。画面を開くたびに、保存してある値を読み直す */
export function usePhoneNfcSetting() {
  enabled.value = loadPhoneNfcEnabled()
  const { deviceInfo } = useVeinSerial()
  /** 使うか: 設定がオンで、携帯に聞ける読み取り機がつながっている。ほかの端末のカードの扱いは変えない */
  const active = computed(() => enabled.value && hasHceCap(deviceInfo.value))
  function setEnabled(v: boolean) {
    enabled.value = v
    savePhoneNfcEnabled(v)
  }
  return { enabled: readonly(enabled), active, setEnabled }
}
