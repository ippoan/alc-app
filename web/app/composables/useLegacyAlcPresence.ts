/**
 * このテナントに旧アルコール検知機の PC が在るか (Refs ippoan/alc-app#1114)。「旧検知機」タブを出すかだけに使う
 * (条件は `ManagerDashboard.vue` のタブの定義の所)。
 *
 * 取れるまでは「無い」。取れなかったときは、この PC で前に分かった結果を使う (通信のたびにタブが消えたり出たりしないように)
 */
import { getLegacyAlcSource } from '~/utils/api'

export const LEGACY_ALC_PRESENT_KEY = 'alc-legacy-alc-present'

/** 前に分かった結果を忘れる (端末登録リセット。別のテナントへ登録し直すと無効になる) */
export function clearLegacyAlcPresence(): void {
  localStorage.removeItem(LEGACY_ALC_PRESENT_KEY)
}

export function useLegacyAlcPresence(): Readonly<Ref<boolean>> {
  const present = ref(false)
  async function load() {
    try {
      present.value = (await getLegacyAlcSource()).present
      localStorage.setItem(LEGACY_ALC_PRESENT_KEY, present.value ? '1' : '0')
    }
    catch {
      present.value = localStorage.getItem(LEGACY_ALC_PRESENT_KEY) === '1'
    }
  }
  onMounted(load)
  // 席の鍵が後から取れたら聞き直す
  watch(useManagerDeviceToken().managerJwtRecoveredCount, () => void load())
  return readonly(present)
}
