import { loadPhoneTenkoSettings, savePhoneTenkoSettings, type PhoneTenkoSettings } from '~/utils/phone-tenko'

/** シングルトン: 設定の画面で変えたら、動いている入れ物 (`usePhoneTenkoRadio`) にすぐ効くように 1 つだけ持つ */
const settings = ref<PhoneTenkoSettings>({ enabled: false, deskMin: null })

/** この端末の「携帯で点呼」の設定 (Refs ippoan/alc-app#1237)。画面を開くたびに、保存してある値を読み直す */
export function usePhoneTenkoSettings() {
  settings.value = loadPhoneTenkoSettings()
  function save(next: Partial<PhoneTenkoSettings>) {
    settings.value = { ...settings.value, ...next }
    savePhoneTenkoSettings(settings.value)
  }
  return { settings: readonly(settings), save }
}
