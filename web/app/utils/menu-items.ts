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

/** 押すとその場で開く、項目の組 */
export interface MenuGroup<K extends string = string> {
  label: string
  children: readonly MenuItem<K>[]
}

export type MenuEntry<K extends string = string> = MenuItem<K> | MenuGroup<K>

/** 組の中も含めた全部の項目 */
export function flatMenuItems<K extends string>(entries: readonly MenuEntry<K>[]): MenuItem<K>[] {
  return entries.flatMap(e => 'children' in e ? [...e.children] : [e])
}

/** デバイス設定 (どの画面のメニューにも出す) */
export const DEVICE_SETTINGS_ITEM = { key: 'device', label: 'デバイス設定' } as const satisfies MenuItem

/** マイク・カメラのテスト (運転者の画面と席の画面の両方に出す。通話と同じ機器を開いて確かめる) */
export const MEDIA_TEST_ITEM = { key: 'media_test', label: 'マイク・カメラのテスト' } as const satisfies MenuItem

/** 端末から席へのテスト発信 (運転者の画面だけ。どの端末にも出す。点呼の記録は作らない) */
export const TEST_CALL_ITEM = { key: 'test_call', label: 'テスト発信' } as const satisfies MenuItem

/**
 * 顔認証の確認 (Refs ippoan/alc-app#1015)。カード・社員番号で人を決めて照合だけし (保存しない・認証の履歴に載せない)、
 * 一致度と 1 コマごとの値を見る。運転者の画面と席の画面の両方に、どの端末にも出す
 */
export const FACE_TEST_ITEM = { key: 'face_test', label: '顔認証の確認' } as const satisfies MenuItem

/** IT点呼のソフト (`IT_Server`) の設定ファイルの控えと入れ替え。そのソフトの在る PC で使う。席の画面に出す */
export const IT_SERVER_ITEM = { key: 'it_server', label: 'IT点呼の設定ファイル' } as const satisfies MenuItem

/**
 * 指静脈の診断 (旧「個体値の計測」。照合・登録が外れる理由を 1 回ごとに確かめる。Refs ippoan/alc-app-s3#390)。
 * どの画面のハンバーガーにも出す (指静脈の道具の無いシステム管理・汎用管理の画面にもこれだけは出す)。
 * 開発用の「指静脈の確認」(`vein_test`) とは別の画面
 */
export const VEIN_PROFILE_ITEM = { key: 'vein_profile', label: '指静脈の診断' } as const satisfies MenuItem

/** この端末の指静脈の一覧 (ID ↔ 乗務員、空き)。運行者の画面だけ */
export const VEIN_LIST_ITEM = { key: 'vein_list', label: 'この端末の指静脈の一覧' } as const satisfies MenuItem

/**
 * 顔・指静脈の登録 (「登録」の組。Refs #975)。運行者の画面と席の画面の両方に出す。
 * 足すときはここに 1 行足し、各画面でその項目の中身 (開く画面) を置く
 */
export const BIOMETRIC_REGISTER_ITEMS = [
  { key: 'face_register', label: '顔の登録' },
  { key: 'vein_register', label: '指静脈の登録' },
] as const satisfies readonly MenuItem[]

/** 承認待ちの登録 (「承認待ち」の組。Refs #1033)。両方の画面に出す */
export const PENDING_ITEMS = [
  { key: 'vein_pending', label: '未承認の指静脈' },
  { key: 'face_pending', label: '未承認の顔' },
] as const satisfies readonly MenuItem[]
