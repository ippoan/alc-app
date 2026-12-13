import { isDeveloperGoogleLogin } from '~/utils/alert-mail-developers'
import { isAdminDevAxisOn, setAdminDevAxis } from '~/utils/admin-dev-axis'

/**
 * システム管理者の画面の「本番 / 開発用の記録」の切替 (Refs ippoan/alc-app#983)。
 * 運行管理者の画面でも使う (部品 `DevAxisToggle`。状態は両方の画面で 1 つ)。
 *
 * - 出す条件 (`available`): 開発者の **Google の** ログイン (`isDeveloperGoogleLogin`) だけ。
 *   開発用の端末かどうかは見ない (本番の端末でも出る)。サーバー (auth-worker の alc-proxy) が
 *   開発の軸を開けるのは開発者の Google ログインだけなので、それに合わせる (LINE WORKS の
 *   ログインで出すと、押しても黙って本番の記録が出る)。条件を満たさなくなったら「本番」に戻す
 * - 状態の本体は `~/utils/admin-dev-axis` (`api.ts` が同期で読む)。ここは画面用の写し
 */
export function useAdminDevAxis() {
  const { user } = useAuth()

  const devAxis = useState('admin-dev-axis', () => isAdminDevAxisOn())
  const available = computed(() => isDeveloperGoogleLogin(user.value?.email))

  /** 切り替える。出す条件を満たさないときは「本番」にしかならない */
  function setDevAxis(on: boolean) {
    const next = on && available.value
    setAdminDevAxis(next)
    devAxis.value = next
  }

  watch(available, (ok) => {
    if (!ok && devAxis.value) setDevAxis(false)
  }, { immediate: true })

  return { available, devAxis, setDevAxis }
}
