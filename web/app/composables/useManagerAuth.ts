/**
 * 運行管理者の席の「この席の運行管理者」。
 *
 * - `authenticatedManagerId` … 端末に控えた運行管理者の id。生体で確かめたときのほか、確かめていない控え
 *   (Android に残った前回の id = `loadFromDevice`、端末の設定の last_login) でも入る。
 * - `verifiedManager` … **この画面で生体 (指静脈・顔・Android の指紋) で確かめた運行管理者** (id と氏名)。
 *   入れるのは 2 か所だけ: 入口 (RoleAuthGate の `grantAccess`) と、遠隔点呼の通話前の確認
 *   (TenkoRemoteAdminView の `onManagerVein`)。確かめていない控えでは入れない。
 *   運行管理者席はログインしていなくても、この人が点呼の操作 (再開・中断で終了) の責任者になる
 *   (TenkoSessionActions が氏名に使う。Refs yhonda-ohishi-alc/alc-app#676)。
 *   `setManagerId` で別の id (または null) に変わったら消す (別人の名前で記録しないため)。
 */
export function useManagerAuth() {
  const authenticatedManagerId = useState<string | null>('manager-auth-id', () => null)
  const verifiedManager = useState<{ id: string, name: string } | null>('manager-auth-verified', () => null)

  function setManagerId(id: string | null) {
    console.log('[useManagerAuth] setManagerId:', id, '→', authenticatedManagerId.value)
    authenticatedManagerId.value = id
    if (verifiedManager.value && verifiedManager.value.id !== id) verifiedManager.value = null
    // Android SharedPreferences に永続化（null時はメモリのみクリア、デバイスには残す）
    if (id) {
      try { (window as any).Android?.setManagerId?.(id) } catch { /* SSR or no bridge */ }
    }
  }

  return {
    authenticatedManagerId,
    verifiedManager,
    setManagerId,
    /** 生体 (指静脈・顔) で確かめた運行管理者を控える (id も端末に控える)。確かめていない控えからは呼ばない */
    setVerifiedManager: (manager: { id: string, name: string }) => {
      setManagerId(manager.id)
      verifiedManager.value = { id: manager.id, name: manager.name }
    },
    /** 通話応答時に Android SharedPreferences から復元 (確かめていない控え。`verifiedManager` は入れない) */
    loadFromDevice: () => {
      try {
        const id = (window as any).Android?.getManagerId?.()
        if (id) {
          authenticatedManagerId.value = id
          if (verifiedManager.value && verifiedManager.value.id !== id) verifiedManager.value = null
          console.log('[useManagerAuth] loadFromDevice:', id)
        }
      }
      catch { /* SSR or no bridge */ }
    },
  }
}
