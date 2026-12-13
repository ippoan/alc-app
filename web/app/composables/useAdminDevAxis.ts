import { canEditDevAlertMail } from '~/utils/alert-mail-developers'
import { isAdminDevAxisOn, setAdminDevAxis } from '~/utils/admin-dev-axis'
import { DEV_DEVICE_MARK_EVENT, isDevDevice } from '~/utils/token-selection'

/**
 * システム管理者の画面の「本番 / 開発用の記録」の切替 (Refs ippoan/alc-app#983)。
 *
 * - 出す条件 (`available`): 開発用の端末 (キオスクか運行管理者席の印) **かつ** 開発者のログイン
 *   (`canEditDevAlertMail`)。条件を満たさなくなったら「本番」に戻す
 * - 状態の本体は `~/utils/admin-dev-axis` (`api.ts` が同期で読む)。ここは画面用の写し
 * - 端末の印は reactive でないので `DevDeviceBanner.vue` と同じく `DEV_DEVICE_MARK_EVENT` で読み直す
 */
export function useAdminDevAxis() {
  const { user } = useAuth()

  function readDevDevice(): boolean {
    return isDevDevice('kiosk') || isDevDevice('manager-device')
  }
  const devDevice = ref(readDevDevice())
  function refreshDevDevice() {
    devDevice.value = readDevDevice()
  }

  const devAxis = useState('admin-dev-axis', () => isAdminDevAxisOn())
  const available = computed(() => devDevice.value && canEditDevAlertMail(user.value?.email))

  /** 切り替える。出す条件を満たさないときは「本番」にしかならない */
  function setDevAxis(on: boolean) {
    const next = on && available.value
    setAdminDevAxis(next)
    devAxis.value = next
  }

  watch(available, (ok) => {
    if (!ok && devAxis.value) setDevAxis(false)
  }, { immediate: true })

  onMounted(() => {
    refreshDevDevice()
    window.addEventListener(DEV_DEVICE_MARK_EVENT, refreshDevDevice)
  })
  onUnmounted(() => window.removeEventListener(DEV_DEVICE_MARK_EVENT, refreshDevDevice))

  return { available, devAxis, setDevAxis }
}
