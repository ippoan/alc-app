/**
 * ハンバーガーメニュー (`AppHamburgerMenu`) の項目の表。
 *
 * 運行者の画面と運行管理者・点呼受付の席の画面の両方に出す項目はここに 1 回だけ書き、各画面はここから選んで並べる
 * (以前は画面ごとに直書きで、「未承認の指静脈」が片方の画面にだけ入る漏れが起きた)。
 * どの画面に出すかは各画面のコードで決める (利用者が切り替える設定は持たない)。
 */

export interface MenuItem<K extends string = string> {
  key: K
  label: string
}

/** デバイス設定 (どの画面のメニューにも出す) */
export const DEVICE_SETTINGS_ITEM = { key: 'device', label: 'デバイス設定' } as const satisfies MenuItem

/** マイク・カメラのテスト (運転者の画面と席の画面の両方に出す。通話と同じ機器を開いて確かめる) */
export const MEDIA_TEST_ITEM = { key: 'media_test', label: 'マイク・カメラのテスト' } as const satisfies MenuItem

/**
 * 指静脈の道具 (登録・個体値の計測・未承認の承認)。運行者の画面と席の画面の両方に、この順で出す。
 * 足すときはここに 1 行足し、各画面でその項目の中身 (開く画面) を置く
 */
export const VEIN_TOOL_ITEMS = [
  { key: 'vein_register', label: '指静脈の登録' },
  { key: 'vein_profile', label: '指静脈の個体値の計測' },
  { key: 'vein_pending', label: '未承認の指静脈' },
] as const satisfies readonly MenuItem[]

export type VeinToolKey = typeof VEIN_TOOL_ITEMS[number]['key']
