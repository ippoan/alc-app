/**
 * システム管理者の画面の「本番 / 開発用の記録」の切替の状態 (Refs ippoan/alc-app#983)。
 *
 * システム管理者の画面はログインの鍵 (admin JWT) で送るので、そのままでは本番の記録しか見えない。
 * 開発者が Google でログインしているとき (端末は問わない)、画面で「開発用の記録」を選ぶと、ログインの鍵で送る
 * 要求に {@link DEV_AXIS_HEADER}: `1` を付ける (付ける規則は `api.ts` の 1 か所)。auth-worker は
 * 開発者の Google ログインのときだけそれを見て、開発の軸 (`X-Device-Dev: 1`) で backend へ送る
 * (開発者でなければ黙って無視)。開発用のときの書き込みはサーバーが 403 `dev_axis_read_only` で断る。
 *
 * - 状態はここ 1 か所 (`api.ts` が同期で読む)。画面は `useAdminDevAxis` で写しを持つ
 * - sessionStorage に持つ — 読み直しても同じタブの間は残る。既定は「本番」
 * - 既知の挙動: 開発用の端末では scope `'default'` の要求はもともと端末の開発用の鍵で送られる
 *   (`usesAdminToken` が false)。そのため「本番」を選んでいても、そういう口のタブは開発の行を出すことがある
 * - 画面はログインの種類 (idp) を見られない。開発者のメールが Google 以外のログインで来たときは、
 *   切替が出てもサーバーは本番の記録を返す
 */

/** 付けるヘッダの名前 (値は `'1'` だけ) */
export const DEV_AXIS_HEADER = 'X-Dev-Axis'

/** サーバーが開発用のときの書き込みを断るときの error コード */
export const DEV_AXIS_READ_ONLY_CODE = 'dev_axis_read_only'

/** 403 `dev_axis_read_only` が返ったときの案内 */
export const DEV_AXIS_READ_ONLY_MESSAGE = '開発用の記録を表示している間は変更できません。本番に切り替えてください'

const STORAGE_KEY = 'alc_admin_dev_axis'

function readStored(): boolean {
  try {
    return sessionStorage.getItem(STORAGE_KEY) === '1'
  }
  catch {
    return false
  }
}

let devAxisOn = readStored()

/** 「開発用の記録」が選ばれているか */
export function isAdminDevAxisOn(): boolean {
  return devAxisOn
}

/** 切り替える。保存できなくても、この読み込みの間は memory の値で動く */
export function setAdminDevAxis(on: boolean): void {
  devAxisOn = on
  try {
    if (on) sessionStorage.setItem(STORAGE_KEY, '1')
    else sessionStorage.removeItem(STORAGE_KEY)
  }
  catch {
    // private mode など
  }
}
