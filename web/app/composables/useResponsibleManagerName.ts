/**
 * 運行管理者の操作 (点呼の再開・中断で終了・血圧を外す) に記録する責任者の氏名 (Refs yhonda-ohishi-alc/alc-app#676)。
 *
 * **決め方** — 毎回確かめ直さなくてよいようにここに書く:
 * ログイン名 (`useAuth().user.name`) → 無ければ生体で確かめた運行管理者 (`useManagerAuth().verifiedManager.name`。
 * 入口 RoleAuthGate の `grantAccess` か、遠隔点呼の通話前の確認 `onManagerVein` で入る) → どちらも無ければ ''。
 * ログイン名も確かめた運行管理者も、書き換えられない表示で入れる。手入力はさせない
 * (ユーザー指摘 2026-12-16「中断が　氏名入力できるのはだめ」)。確かめていない控え (Android に残った前回の id・
 * 端末の last_login) は使わない。どちらも無ければ操作できず「運行管理者の本人確認をしてください」と出す。
 * サーバー (measurements-worker の manager_name) は本文の値を受け付けるので、名前を決めるのは画面だけ。
 */
export function useResponsibleManagerName() {
  const { user } = useAuth()
  const { verifiedManager } = useManagerAuth()
  const name = computed(() => user.value?.name?.trim() || verifiedManager.value?.name?.trim() || '')
  return { name }
}
