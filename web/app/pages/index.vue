<script setup lang="ts">
import type { PunchCardKind } from '~/utils/card-kind'
import type { PhoneNfcScreen } from '~/composables/useHubTimecardPunch'
import { initApi, setBpStationJwtGetter } from '~/utils/api'
import { startSeatMatchResend } from '~/utils/face-event-outbox'
import { useStepLog } from '~/utils/page-log'
import { DEV_DEVICE_MARK_EVENT, isDevDevice } from '~/utils/token-selection'
import { parseBtPairQr } from '~/utils/bt-login'
import { parsePhoneTenkoQr, phoneTenkoDeskMin } from '~/utils/phone-tenko'
import { lineworksLoginUrl, loadLineworksAddress, saveLineworksAddress } from '~/utils/lineworks-login'
import { hasLegacyAlcDir, useLegacyAlcDirs } from '~/utils/legacy-alc-source'
import { isPhoneRoom } from '~/utils/it-tenko'
import { LEGACY_IT_TENKO_ROLE, manifestRoleFromSearch, useManifestRoleOverride } from '~/composables/useRoleManifest'
import { BIOMETRIC_REGISTER_ITEMS, DEVICE_SETTINGS_ITEM, FACE_TEST_ITEM, flatMenuItems, IT_SERVER_ITEM, MEDIA_TEST_ITEM, PENDING_ITEMS, TEST_CALL_ITEM, VEIN_LIST_ITEM, VEIN_PROFILE_ITEM, type MenuEntry, type MenuItem } from '~/utils/menu-items'

const config = useRuntimeConfig()
/** staging (alc-staging) か。staging だけ `stagingTenantId` が入っている */
const isStaging = !!config.public.stagingTenantId
const route = useRoute()

// Auth + API init (全タブ共通)
const { user, accessToken, isAuthenticated, deviceTenantId, refreshAccessToken, handleLineworksHash, activateFromRegistration } = useAuth()

// LINE WORKS コールバック処理 (hash fragment からトークン取得)
onMounted(() => { handleLineworksHash() })

// LINE WORKS ログイン (auth-worker 経由)
// 前回入れた値を出しておく (localStorage はブラウザでしか読めないので mount 後)
const lwDomain = ref('')
onMounted(() => { lwDomain.value = loadLineworksAddress() })
function loginWithLineworks() {
  const input = lwDomain.value.trim()
  if (!input) return
  saveLineworksAddress(input)
  window.location.href = lineworksLoginUrl(config.public.authWorkerUrl as string, window.location.origin, input, 'general')
}
/**
 * この画面を測定台として扱うか — **URL の印 (`?station=bp`) と端末の名乗り
 * (`DEVICE bp-station`) の OR** (Refs ippoan/alc-app#368)。判定の実体と、なぜ URL だけで
 * 決めるのをやめたかは `useBpStationMode` の doc にまとめてある。
 *
 * **読み手が 2 つある** (ここと `useBpUiEnabled`) ので、判定は composable 1 本に寄せて
 * ある — 片方だけ直す事故を防ぐため。
 *
 * - `isBpStationUrl` … URL 同期が `station=bp` を書き戻すかだけに使う (下の watch)
 * - `isBpStation` … 測定台の鍵を使うか (名乗りで決着すれば `station` 無しでも true)
 */
const { isBpStationUrl, isBpStation } = useBpStationMode()

// ★ `initApi` より前に上の判定を置く — 測定台の device JWT getter を渡すかどうかが
// これで決まる (`scope: 'bp-station'` の 4 本は点呼と共用なので、**測定台と決着した画面
// だけ**が測定台の鍵を使う。未確定のあいだとキオスクでは getter が無く、従来どおり
// キオスクの鍵へ進む)。

initApi(
  config.public.apiBase as string,
  () => accessToken.value,
  () => deviceTenantId.value,
  () => refreshAccessToken(),
  // キオスク: device credential があれば device JWT を mint して proxy 経由に切替 (#434 3b)。
  // 無ければ null → 従来の X-Tenant-ID 直 fetch に fallback (非破壊)。
  () => useDeviceToken().getDeviceJwt(),
  // 運行管理者席: VoiceS3R の鍵で運行管理者用の device JWT を取る (#337)。
  // 使うのは予定の口 (`scope: 'manager-device'`) だけで、キオスクの点呼は触れない。
  () => useManagerDeviceToken().getManagerJwt(),
  // 血圧測定台: ATOM S3 の鍵で測定台用の device JWT を取る (#353)。
  // **`?station=bp` 付きで開いたときだけ、ここで渡す** — 通常端末に渡すと、点呼と共用の
  // 4 本 (`scope: 'bp-station'`) が ATOM S3 の無い端末で落ちてしまう。名乗りで決着する
  // 画面 (`station` 無しの URL) は決着の数秒後に `setBpStationJwtGetter` で後入れする
  // (下の watch、Refs ippoan/alc-app#368)。既存 URL の経路はここで完結させて変えない
  isBpStationUrl ? bpStationJwtGetter : undefined,
)

// 運行管理者席で送れずに溜めてある、通った顔認証の記録を送り直す (Refs ippoan/alc-app#1324)
startSeatMatchResend({ ...useManagerDeviceToken(), getAdminToken: () => accessToken.value })

/** 測定台の device JWT を取る (`initApi` へ渡す分と後入れする分で同じ 1 本) */
function bpStationJwtGetter(): Promise<string | null> {
  return useBpStationDeviceToken().getBpStationJwt()
}

/**
 * 測定台と決まったら、測定台の鍵を使う口を開く (Refs ippoan/alc-app#368)。
 *
 * `initApi` は**起動時 1 回きり**だが、端末の名乗りの決着は数秒後 (`useSerialArbiter` の
 * probe は 1 秒ごとに最大 8 回・8 秒で打ち切り) なので、`?station=bp` の無い URL では
 * ここから後入れする。`immediate` を付けてあるので `?station=bp` 付きの起動もこの 1 本に
 * 乗る (`initApi` で既に渡してあるので入れ直しても同じもの)。
 *
 * **未確定のあいだとキオスクでは入れない** — `scope: 'bp-station'` の 4 本は点呼と共用で、
 * getter が在るのに JWT が取れなければ `api.ts` は投げる (暗黙のフォールバックを作らない、
 * Refs #337)。未確定で入れると CoreS3 キオスクの点呼 4 本が全部落ちる。
 *
 * 決着したら 1 本取りに行く。署名 (`AUTH SIGNBP`) で決まるボンド状態が画面の
 * 「血圧を使うか」の唯一の材料で、それまで血圧測定の画面は `checking` (待ち) のまま
 * (`useBpUiEnabled`)。取りに行かないと永久に待ち続ける
 */
watch(isBpStation, (station, wasStation) => {
  // 測定台でなくなった (`?station=bp` で開いたが名乗りは Vein Station 等) ら getter を外し、
  // その端末の鍵で送る形に戻す。外さないと居ない ATOM S3 の鍵を求めて保存が落ち続ける
  if (!station) {
    if (wasStation) setBpStationJwtGetter(null)
    return
  }
  setBpStationJwtGetter(bpStationJwtGetter)
  void bpStationJwtGetter()
}, { immediate: true })

// 顔データ同期 (singleton)。運行管理者席・点呼受付の画面で管理者ログインが無いときは、席の鍵で
// 端末にだけある顔を上げる (席の鍵は全員の顔を読めない。Refs #975)
useFaceSync({ seat: () => (activeRole.value === 'manager' || activeRole.value === 'tenko_desk') && !accessToken.value })

// 警告デバイスの見張り (着信購読 + heartbeat)。ロールタブに関わらず始める —
// 運行者タブで使う運行管理者 PC でも繋がるように (Refs #231)。ManagerAlarmBar は表示だけ
useAlarmWatch()
// 携帯の橋渡し (ESP32) の接続・着信・音声。どの画面を開いていても受けられるようここで持ち、受ける画面は PhoneCallReception を置く
usePhoneBridgeRelay()
// USB の環境センサー端末へ管理画面の Wi-Fi を渡す (デバイス設定でオンにした PC だけ動く)
useEnvSensorSerial()
// 携帯への電話の着信を、どの画面を開いていても着信履歴に残す (一覧は点呼受付の PhoneCallHistory)
usePhoneCallRecorder()
// Vein Station の行を recorder へ上げる (診断ログ。Refs ippoan/alc-app-s3#352)
useVeinLogUpload().start()
// Vein がつながったら書き込んだ版を確定する (書き込みの途中の読み込み直しで前の版へ戻らないように)
useVeinOtaConfirmOnConnect().start()
// スピーカーの無い機体 (ESP32-C6) でカードを読んだ音は、画面が鳴らす
useSilentDeviceCardSound().start()
// 指静脈モジュールの照合の厳しさを端末設定に合わせる (Refs ippoan/alc-app-s3#352)
useVeinSecurityLevel().start()

// 拠点 PC のカメラ配信の拡張 (alc-cam) へ cam-host の鍵を渡す。CoreS3 が繋がっている間だけ、
// 拡張に送る口 (chrome.runtime.sendMessage) が在るブラウザでだけ動く
useCamHostToken()
// 旧アルコール検知機のフォルダを設定した PC では、どの役割でも席の購読を張る (Refs ippoan/alc-app#1114)
const legacyAlcDirs = useLegacyAlcDirs()

// Android 横画面検出
const { isAndroidLandscape } = useAndroidLandscape()

// --- 着信通知からの直行モード ---
const incomingCallMode = ref(route.query.mode === 'incoming_call')
const incomingCallRoom = ref<string | null>((route.query.room as string) || null)

// --- ロールタブ ---
type RoleTab = 'driver' | 'manager' | 'admin' | 'general' | 'tenko_desk'
const roleTabOptions: RoleTab[] = ['driver', 'manager', 'admin', 'general', 'tenko_desk']
const activeRole = ref<RoleTab>(
  incomingCallMode.value ? 'manager'
  // 旧「IT点呼」の役割タブ (`?role=it_tenko`) は点呼受付へ一本化した。インストール済みの IT点呼 の PWA
  // (start_url が `?role=it_tenko`) とブックマークは点呼受付で開く
  : route.query.role === LEGACY_IT_TENKO_ROLE ? 'tenko_desk'
  : roleTabOptions.includes(route.query.role as RoleTab)
    ? (route.query.role as RoleTab)
    : 'driver',
)

// PC判定 (汎用管理タブはPCのみ表示)
const isPC = ref(false)
onMounted(() => {
  isPC.value = window.innerWidth >= 1024 && !/Android|iPhone|iPad/i.test(navigator.userAgent)
})

// --- 運行者サブタブ ---
type DriverSubTab = 'normal' | 'tenko' | 'remote' | 'demo' | 'remote_demo' | 'device' | 'bp' | 'dev_records' | 'vein_test' | 'tenko_preview' | 'remote_preview' | 'it' | 'face_register' | 'vein_register' | 'vein_profile' | 'vein_list' | 'vein_pending' | 'face_pending' | 'cam_mine' | 'inspection' | 'card_register' | 'phone_register' | 'media_test' | 'test_call' | 'face_test'
const driverSubTab = ref<DriverSubTab>(
  route.query.tab === 'tenko' ? 'tenko'
  : route.query.tab === 'demo' ? 'demo'
  : route.query.tab === 'remote' ? 'remote'
  : route.query.tab === 'remote_demo' ? 'remote_demo'
  : route.query.tab === 'device' ? 'device'
  : route.query.tab === 'bp' ? 'bp'
  // dev端末の記録 (Refs ippoan/alc-app#387)。**dev の印がある端末でだけ開く** — 印の無い
  // 端末が URL で開いても、メニューに無い画面が出るだけなので通常点呼へ倒す
  : route.query.tab === 'dev_records' && isDevDevice('kiosk') ? 'dev_records'
  // 指静脈の確認 (Refs ippoan/alc-app#436)。dev_records と同じく dev の印がある端末でだけ開く
  : route.query.tab === 'vein_test' && isDevDevice('kiosk') ? 'vein_test'
  // 自動点呼・遠隔点呼の画面確認 (実際の点呼を作らず画面だけ移る)。dev の印がある端末か、staging でだけ開く
  : route.query.tab === 'tenko_preview' && (isDevDevice('kiosk') || isStaging) ? 'tenko_preview'
  : route.query.tab === 'remote_preview' && (isDevDevice('kiosk') || isStaging) ? 'remote_preview'
  // IT点呼 は印に関係なくどの端末でも開ける
  : route.query.tab === 'it' ? 'it'
  // 検知器の点検 (点検用の乗務員でアルコールだけ測る)。どの端末でも開ける
  : route.query.tab === 'inspection' ? 'inspection'
  // IC カードの登録 (免許証と顔で確かめた本人に付ける)。どの端末でも開ける
  : route.query.tab === 'card_register' ? 'card_register'
  : route.query.tab === 'phone_register' ? 'phone_register'
  // 顔の登録 (Refs #975。どの端末でも開ける)
  : route.query.tab === 'face_register' ? 'face_register'
  // 指静脈の登録 (Vein Station がつながっていなければ画面がそう案内する)
  : route.query.tab === 'vein_register' ? 'vein_register'
  // 指静脈の診断 (開発用・本番用どちらの端末でも開く)
  : route.query.tab === 'vein_profile' ? 'vein_profile'
  : route.query.tab === 'vein_list' ? 'vein_list'
  // 未承認の指静脈 (運行管理者がこの端末で指を置いて承認する)
  : route.query.tab === 'vein_pending' ? 'vein_pending'
  // 未承認の顔 (運行管理者がこの端末で指か顔で確かめて承認する。Refs ippoan/alc-app#1033)
  : route.query.tab === 'face_pending' ? 'face_pending'
  // マイク・カメラのテスト (どの端末でも開ける)
  : route.query.tab === 'media_test' ? 'media_test'
  // 席へのテスト発信 (どの端末でも開ける)
  : route.query.tab === 'test_call' ? 'test_call'
  // 顔認証の確認 (どの端末でも開ける)
  : route.query.tab === 'face_test' ? 'face_test'
  : 'normal',
)

// サブタブの表示定義。**縦画面・横画面の両方がここから描く** (以前は 6 か所に直書きで、
// 片方だけ直すと縦横でタブの並びがずれた)。`DriverSubTab` の union と上の `?tab=` の分岐は
// 別に持つ — `key` は union で型検査されるので、ここへ足し忘れ・打ち間違いは tsc が落とす
type SubTabDef = { key: DriverSubTab, label: string }
const BP_TAB: SubTabDef = { key: 'bp', label: '血圧測定' }
const VISIBLE_TABS: readonly SubTabDef[] = [
  { key: 'normal', label: '通常点呼' },
  { key: 'tenko', label: '自動点呼' },
  { key: 'remote', label: '遠隔点呼' },
]
const DEMO_TABS: readonly SubTabDef[] = [
  { key: 'demo', label: '自動点呼デモ' },
  { key: 'remote_demo', label: '遠隔点呼デモ' },
]

// IT点呼 (通常点呼の最後に運行管理者と通話し、判定が付いたら完了)。**どの端末にも**ハンバーガーへ
// 出す (開発用の印は見ない。Refs ippoan/alc-app#387)
const IT_TENKO_TAB: SubTabDef = { key: 'it', label: 'IT点呼' }

// 検知器の点検 (点検用の乗務員 99999 の名義でアルコールだけを測り、実際に検知させる。検知すると既存の
// アルコール検知メールが飛ぶ)。**どの端末にも**ハンバーガーへ出す (開発用の端末でも本番の端末でも同じ)。選んでもハンバーガーに留まる
const INSPECTION_TAB: SubTabDef = { key: 'inspection', label: '点検' }

// IC カードの登録 (免許証 → 顔認証 → カードをかざす)。どの端末にもハンバーガーへ出す。選んでもハンバーガーに留まる
const CARD_REGISTER_TAB: SubTabDef = { key: 'card_register', label: 'ICカードの登録' }
// 携帯の登録 (免許証・社員証・社員番号のどれか → 顔認証 → Chrome から社員アプリへ。携帯をかざして点呼。Refs ippoan/alc-app#1250)
const PHONE_REGISTER_TAB: SubTabDef = { key: 'phone_register', label: '携帯の登録' }

// 指静脈の道具 (登録・診断・未承認の承認) は席の画面と共通の表 (`menu-items.ts`) から、組に分けて出す。
// 血圧計を使わない端末では血圧測定の画面の下の入口を見つけにくいので、どの端末にもハンバーガーに直接出す
// (Vein Station がつながっていなければ各画面がそう案内する)
// この拠点のカメラ (この PC のカメラ配信の拡張が受け持つカメラを、管理者ログインなしで見る)。
// 拡張に担当カメラがある PC にだけ出す。選んでもハンバーガーに留まる
const CAM_MINE_TAB: SubTabDef = { key: 'cam_mine', label: 'この拠点のカメラ' }
const { status: camExtStatus } = useCamExtension()
const hasOwnCamera = computed(() => !!camExtStatus.value?.assigned)

// dev端末 (開発用の鍵。本番環境でのテスト用) の記録を見る項目 (Refs ippoan/alc-app#387)。
// **キオスクの鍵に dev の印がある端末にだけ**ハンバーガーへ足す。選んでもハンバーガーに
// 留まる (可視側へ移るのは下の `bp` だけの規則)。
// 印 (`isDevDevice`) は同期で読める代わりに reactive ではないので、ここに写しを持ち、
// メニューを開くたびに読み直す — 起動後に dev の鍵でトークンが取れた端末でも、開けば出る
const DEV_RECORDS_TAB: SubTabDef = { key: 'dev_records', label: '開発用の記録' }
// 指静脈の確認 (Refs ippoan/alc-app#436): 普段の画面の自動照合と取り合わずに、ファームの試験コマンドを
// 打つ専用タブ。出す条件・印が下りたときの戻し方は「開発用の記録」と同じ
const VEIN_TEST_TAB: SubTabDef = { key: 'vein_test', label: '指静脈の確認' }
// 自動点呼・遠隔点呼の画面確認: 実際の点呼を作らず、段の画面だけを順に見る。出す条件・戻し方は「開発用の記録」と同じ
const TENKO_PREVIEW_TAB: SubTabDef = { key: 'tenko_preview', label: '自動点呼の画面確認' }
const REMOTE_PREVIEW_TAB: SubTabDef = { key: 'remote_preview', label: '遠隔点呼の画面確認' }
const DEV_ONLY_TABS: readonly DriverSubTab[] = ['dev_records', 'vein_test', 'tenko_preview', 'remote_preview']
// 画面確認の 2 つは staging (alc-staging) なら印が無くても出す — 手元のブランチを staging に上げて、
// 開発用の端末を使わずにすぐ見られるように。staging はログインなしでキオスクが開く (`stagingTenantId`)
const PREVIEW_TABS: readonly DriverSubTab[] = ['tenko_preview', 'remote_preview']
const devKioskMark = ref(isDevDevice('kiosk'))
function refreshDevKioskMark() {
  devKioskMark.value = isDevDevice('kiosk')
  // 機体を抜いて印が下りたとき、「開発用の記録」「指静脈の確認」の画面にいたら通常点呼へ戻す
  if (!devKioskMark.value && DEV_ONLY_TABS.includes(driverSubTab.value) && !(isStaging && PREVIEW_TABS.includes(driverSubTab.value))) {
    driverSubTab.value = 'normal'
  }
}
/** 画面から印を外したあと: 項目を消し、行き場の無くなった画面を通常点呼へ戻す */
function onDevMarkCleared() {
  refreshDevKioskMark()
  driverSubTab.value = 'normal'
}
// 印が変わった瞬間 (端末のトークンが取れた / 外した) に写しを読み直す — メニューを開かなくても
// 「開発用の記録」が現れる。印が無い端末ではイベントが 1 度も出ない
onMounted(() => window.addEventListener(DEV_DEVICE_MARK_EVENT, refreshDevKioskMark))
onUnmounted(() => window.removeEventListener(DEV_DEVICE_MARK_EVENT, refreshDevKioskMark))

// 血圧測定の置き場所。**`BloodPressureMeasurement` が中身を出せる状態 (`showBpUi`) と同じ
// 述語**で決める — 出せない端末に可視タブだけ出しても押して空の画面になる。
// 可視タブとハンバーガーは**排他**: 同じ導線が 2 か所に出ないよう、可視側へ出す端末では
// ハンバーガーから外す。出せない端末は従来どおりハンバーガーにだけ残す (導線を消さない)
//
// **例外: 判定待ち (`checking`) のあいだに血圧測定の画面を開いているときだけ可視側へ出す**
// (Refs ippoan/alc-app#376)。`checking` は署名ボンドの probe が決着するまで最大 8 秒続き、
// 測定台は `?station=bp` 無しで開くと必ずここを通る。画面は「血圧測定」なのにタブ行に
// 無く、選択中の印がハンバーガーに付く、という不一致が出ていた。**`bp` だけの規則**:
// 他のメニュー項目 (デモ・設定) は選んでもハンバーガーに留まり、`isMenuTabActive` の点灯が
// 「いまメニュー側に居る」を示す。`unused` / `unavailable` は決着済みで「この端末では出せない」
// が確定しているので、従来どおりハンバーガー側に留める
const { showBpUi, bpUiState } = useBpUiEnabled()
const bpInVisible = computed(() =>
  showBpUi.value || (driverSubTab.value === 'bp' && bpUiState.value === 'checking'),
)
const visibleTabs = computed(() => bpInVisible.value ? [...VISIBLE_TABS, BP_TAB] : VISIBLE_TABS)
// 項目が増えて縦に長くなったので、点呼に使う物とデバイス設定のほかは組に分ける
const menuTabs = computed<MenuEntry<DriverSubTab>[]>(() => {
  const dev = [
    ...(devKioskMark.value ? [DEV_RECORDS_TAB, VEIN_TEST_TAB] : []),
    ...(devKioskMark.value || isStaging ? [TENKO_PREVIEW_TAB, REMOTE_PREVIEW_TAB] : []),
  ]
  return [
    IT_TENKO_TAB,
    ...(bpInVisible.value ? [] : [BP_TAB]),
    ...(hasOwnCamera.value ? [CAM_MINE_TAB] : []),
    { label: '登録', children: [...BIOMETRIC_REGISTER_ITEMS, CARD_REGISTER_TAB, PHONE_REGISTER_TAB] },
    { label: '承認待ち', children: PENDING_ITEMS },
    { label: '確認・テスト', children: [INSPECTION_TAB, MEDIA_TEST_ITEM, TEST_CALL_ITEM, FACE_TEST_ITEM, VEIN_PROFILE_ITEM, VEIN_LIST_ITEM] },
    { label: 'デモ', children: DEMO_TABS },
    ...(dev.length ? [{ label: '開発用', children: dev }] : []),
    DEVICE_SETTINGS_ITEM,
  ]
})
// ハンバーガーのアイコンを点灯するか (= 今選んでいるタブがメニュー側にあるか)。
// 配列から導出するので、可視側へ移った `bp` を選んでもアイコンは点かない
const isMenuTabActive = computed(() => flatMenuItems(menuTabs.value).some(t => t.key === driverSubTab.value))

// URL クエリ同期。`?station=bp` (測定台として起動した印) が元々付いていれば引き継ぐ —
// 落としても測定台の判定自体は変わらないので詰まりはしないが、リロードするたびに
// 測定台の印が消える不安定な挙動になる (Refs ippoan/alc-app#353)。
//
// **書き込むのは `isBpStationUrl` (URL が元々言っていた) ぶんだけ。名乗りでは書かない**
// (Refs ippoan/alc-app#368) — 名乗りで決まった印を URL へ焼き付けると、ATOM S3 を抜いた
// あとにリロードした画面が「測定台として開いた」と名乗り続け、ATOM S3 の無い端末で
// 点呼と共用の 4 本が落ちる。名乗りは毎回 probe し直せるので URL に残す必要も無い
// URL を書き換え、manifest もその役割に合わせる (`useManifestRoleOverride`。ルーターには伝わらないため)
const manifestRoleOverride = useManifestRoleOverride()
function replaceUrl(search: string) {
  window.history.replaceState({}, '', search ? `/?${search}` : '/')
  manifestRoleOverride.value = manifestRoleFromSearch(search)
}

watch(activeRole, (role) => {
  const params = new URLSearchParams()
  if (role !== 'driver') params.set('role', role)
  if (isBpStationUrl) params.set('station', 'bp')
  replaceUrl(params.toString())
})

// 運行者のどの画面 (タブ) を開いているかを `PC STEP tab.<タブ>` で端末ログへ (Refs ippoan/alc-app#813)。
// ルートは `/` のまま ?tab= を履歴置換で変えるだけで router を通らないので、PAGE では拾えない
useStepLog('tab', driverSubTab)

watch(driverSubTab, (tab) => {
  if (activeRole.value !== 'driver') return
  const params = new URLSearchParams()
  if (tab !== 'normal') params.set('tab', tab)
  if (isBpStationUrl) params.set('station', 'bp')
  replaceUrl(params.toString())
})

/** `?tab=` の生値。vue-router は同名クエリが複数あると配列で返すので先頭だけ見る */
const queryTab = computed(() => {
  const t = route.query.tab
  return (Array.isArray(t) ? t[0] : t) ?? undefined
})

/**
 * システム管理者・運行管理者のタブの URL 同期。
 *
 * **`?tab=` は `role` で意味が変わる** — `role=admin` なら管理タブ、`role=manager` なら
 * 運行管理者のタブ (例 `?role=manager&tab=baselines` = 健康基準)、省略時 (= 運行者) なら
 * 運行者サブタブ。書き込みはどれも「いま表示しているロールのぶんだけ」なので、role を
 * 切り替えたときは各 watcher が URL を組み直して相手のぶんを落とす (= そのロールの既定タブに戻る)。
 */
function syncRoleTabToUrl(role: 'admin' | 'manager', defaultTab: string, tab: string) {
  if (activeRole.value !== role) return
  const params = new URLSearchParams()
  params.set('role', role)
  if (tab !== defaultTab) params.set('tab', tab)
  replaceUrl(params.toString())
}
function onAdminTabChange(tab: string) {
  syncRoleTabToUrl('admin', 'employees', tab)
}
function onManagerTabChange(tab: string) {
  syncRoleTabToUrl('manager', 'tenko', tab)
}

const roleLabels: Record<RoleTab, string> = {
  driver: '運行者',
  manager: '運行管理者',
  admin: 'システム管理者',
  general: '汎用管理',
  tenko_desk: '点呼受付',
}

// 汎用管理は PC だけ。点呼受付 (運行管理者側の受け画面) はどの端末にも出す (PC に限らない)
const visibleRoleTabs = computed(() => roleTabOptions.filter(r => r !== 'general' || isPC.value))
// Android 横画面のハンバーガーの「ロール切替」。運行者以外を並べる (汎用管理は今までどおり
// PC でなくても出す)。点呼受付 は最後
const menuRoleTabs: readonly RoleTab[] = ['manager', 'admin', 'general', 'tenko_desk']

// ハンバーガーメニュー (運行者の画面。縦・横のどちらか一方だけ描く)
const menuOpen = ref(false)

// 運行管理者の画面のハンバーガーメニュー (デバイス設定・指静脈の登録を開く。Refs ippoan/alc-app-s3#352)。
// 開いている間は運行管理者の画面 (認証ゲート) の代わりにそれを出す
// 点呼受付 (受ける側) の画面にも同じメニューを出す。そこでは 'dashboard' が点呼受付の画面で、
// 「遠隔点呼の試験」('remote_trial') が足される。「拠点カメラ」('cameras') は両方の画面に出す (席の鍵で見られるカメラの一覧)
// 「未承認の指静脈」('vein_pending') は運行管理者が席の機体で指を置いて承認する (血圧の画面と同じ画面)
type ManagerView = 'dashboard' | 'device' | 'face_register' | 'vein_register' | 'vein_profile' | 'vein_pending' | 'face_pending' | 'remote_trial' | 'cameras' | 'media_test' | 'face_test' | 'it_server' | 'phones'
const managerMenuOpen = ref(false)
const managerView = ref<ManagerView>('dashboard')
// 点呼受付の間だけ、「保つ」を選んだ PC の Google ログインを翌朝まで保つ。復元を試し終えてから画面を出す (一覧が未ログインで読まれないように)
const { ready: deskLoginReady } = useDeskLogin(() => activeRole.value === 'tenko_desk')
// 運行管理者の画面の「スマホでログイン」。入口 (RoleAuthGate) はメニューの画面を開くと外れるので、ここに置く (Refs ippoan/alc-app#1228)
useBtLogin(() => activeRole.value === 'manager')
// 「携帯で点呼」を使う端末 (既定はオフ) では、運行者のどのタブを開いていてもビーコンを出し、携帯の答えをためておく。
// 名前を出して進むのは通常点呼の画面だけ (Refs ippoan/alc-app#1237)
const { settings: phoneTenkoSettings } = usePhoneTenkoSettings()
const { isDemoMode } = useDemoMode()
const phoneTenkoRadio = usePhoneTenkoRadio()
phoneTenkoRadio.hold(() => activeRole.value === 'driver' && !isDemoMode.value && phoneTenkoDeskMin(phoneTenkoSettings.value) !== null)
// 会社・ログインが変わったら、前の会社の人の名前を残さない
watch(() => [user.value?.id, user.value?.tenant_id, deviceTenantId.value].join(), () => phoneTenkoRadio.resetAccount())
// 顔認証の顔データとモデルを先に読んでおく (点呼受付と、運行者の点呼のタブ)。通常点呼で読んだものを遠隔・自動点呼でも使う
useFacePreload(
  () => activeRole.value === 'tenko_desk' && managerView.value === 'dashboard' ? 'seat'
    : activeRole.value === 'driver' && ['normal', 'it', 'tenko', 'remote', 'card_register', 'phone_register'].includes(driverSubTab.value) ? 'kiosk'
      : null,
  () => useKioskScreen().isDeviceBusy.value,
)
/** 席の画面のメニューの項目。指静脈の道具とデバイス設定は運行者の画面と共通の表から */
const seatMenuItems = computed<MenuEntry<ManagerView>[]>(() => [
  { key: 'dashboard', label: seatMenuHomeLabel.value },
  { key: 'cameras', label: '拠点カメラ' },
  { key: 'phones', label: '登録済みの携帯' },
  { label: '登録', children: BIOMETRIC_REGISTER_ITEMS },
  { label: '承認待ち', children: PENDING_ITEMS },
  { label: '確認・テスト', children: [
    ...(activeRole.value === 'tenko_desk' ? [{ key: 'remote_trial' as const, label: '遠隔点呼の試験' }] : []),
    MEDIA_TEST_ITEM,
    FACE_TEST_ITEM,
    VEIN_PROFILE_ITEM,
  ] },
  DEVICE_SETTINGS_ITEM,
  IT_SERVER_ITEM,
])
/** 運行管理者のメニューを出す画面 (運行管理者の画面と点呼受付の画面) */
const showSeatMenu = computed(() => (activeRole.value === 'manager' && !incomingCallMode.value) || activeRole.value === 'tenko_desk')
const seatMenuHomeLabel = computed(() => activeRole.value === 'tenko_desk' ? '点呼受付の画面' : '運行管理者の画面')
// システム管理者・汎用管理の画面のハンバーガー (指静脈の診断だけ。Refs ippoan/alc-app-s3#390)。
// 端末の前にいる人なら誰でも・どの会社でも開ける (開発用の端末の印は見ない)。未ログインの汎用管理の画面にも出す
type OfficeView = 'home' | 'vein_profile'
const officeMenuOpen = ref(false)
const officeView = ref<OfficeView>('home')
const showOfficeMenu = computed(() => activeRole.value === 'admin' || activeRole.value === 'general')
const officeMenuHomeLabel = computed(() => `${roleLabels[activeRole.value]}の画面`)
const officeMenuItems = computed<MenuItem<OfficeView>[]>(() => [
  { key: 'home', label: officeMenuHomeLabel.value },
  VEIN_PROFILE_ITEM,
])
/** メニューから開いた画面を閉じて、その役割の画面に戻す */
function closeMenuViews() {
  managerView.value = 'dashboard'
  managerMenuOpen.value = false
  officeView.value = 'home'
  officeMenuOpen.value = false
}
// 役割を切り替えたら、開いていたメニューの画面は閉じる
watch(activeRole, closeMenuViews)

// WatchdogService ステータス (Android端末のみ)
const { isAndroidApp } = useFingerprint()
const watchdogStatus = ref<string | null>(null)
function refreshWatchdogStatus() {
  if (!isAndroidApp.value) { watchdogStatus.value = null; return }
  try {
    watchdogStatus.value = (window as any).Android?.isCallEnabled?.() ? '稼働中' : '停止中'
  } catch { watchdogStatus.value = null }
}
watch(menuOpen, (open) => {
  if (!open) return
  refreshWatchdogStatus()
  refreshDevKioskMark()
})

// QR を読む (端末の登録と、「スマホでログイン」のペアリング)
const qrRegistering = ref(false)
const qrResult = ref<string | null>(null)

function scanQrForRegistration() {
  menuOpen.value = false
  qrResult.value = null
  qrRegistering.value = true
  try {
    ;(window as any).Android?.scanQrCode?.()
  } catch {
    qrResult.value = 'QRスキャナーを起動できません'
    qrRegistering.value = false
  }
}

/** PC の「スマホでログイン」の QR を読んだときの、ペアリングの様子 (Refs ippoan/alc-app#1228) */
const btPairResult = ref<{ state: string, message: string } | null>(null)
function startBtPair(address: string | null) {
  const android = (window as any).Android
  btPairResult.value = null
  if (!address) btPairResult.value = { state: 'failed', message: 'QR の中身が違います。PC で QR を出し直してください' }
  else if (!android?.pairBluetooth) btPairResult.value = { state: 'failed', message: 'アプリを新しくしてください' }
  else android.pairBluetooth(address)
}
/** アプリからの返事。始められなかったとき・ペアリング済みのときは `bonding` 無しで終わりの状態が来る */
function onBtPairResult(e: Event) {
  const { state, message } = (e as CustomEvent<{ state: string, message: string }>).detail
  btPairResult.value = { state, message: state === 'bonding' ? '携帯の確認を押し、PC の右下の通知も押してください' : message }
}

/** 管理者が出した「携帯で点呼」の QR を読んだときの、この携帯の登録 (Refs ippoan/alc-app#1237) */
const { result: phoneRegisterResult, register: registerPhoneTenko, onResult: onPhoneTenkoResult, close: closePhoneRegister } = usePhoneTenkoRegister()

onMounted(() => {
  if (typeof window !== 'undefined') {
    const onQrScanned = async (e: any) => {
      const value = e.detail?.value
      if (!value) { qrRegistering.value = false; return }
      const pair = parseBtPairQr(value)
      if (pair) {
        qrRegistering.value = false
        startBtPair(pair.address)
        return
      }
      const phone = parsePhoneTenkoQr(value)
      if (phone) {
        qrRegistering.value = false
        void registerPhoneTenko(phone.code)
        return
      }
      try {
        // URLからtokenを抽出 (/device-claim?token=xxx or コード直接)
        let code = value
        try {
          const url = new URL(value)
          code = url.searchParams.get('token') || value
        } catch { /* URLでなければそのまま使う */ }

        const { claimDeviceRegistration } = await import('~/utils/api')
        let phoneNumber: string | undefined
        try { phoneNumber = (window as any).Android?.getPhoneNumber?.() || undefined } catch {}
        const res = await claimDeviceRegistration({
          registration_code: code,
          phone_number: phoneNumber,
        })
        if (res.device_id) {
          // funnel を通して activate する。raw setDeviceId だと settings_token /
          // device credential (auth_device_id/device_secret) を native に渡さず、
          // device JWT が mint できず register-fcm-token 等が 403 になる
          // (アプリ内 QR スキャン経路の credential 取りこぼし、Refs rust-alc-api#480)。
          activateFromRegistration(res)
          qrResult.value = `登録完了: ${res.device_id.slice(0, 8)}...`
        } else {
          qrResult.value = res.message || '登録に失敗しました'
        }
      } catch (err) {
        qrResult.value = err instanceof Error ? err.message : '登録エラー'
      } finally {
        qrRegistering.value = false
      }
    }
    window.addEventListener('qr-scanned', onQrScanned)
    window.addEventListener('bt-pair-result', onBtPairResult)
    window.addEventListener('phone-tenko-result', onPhoneTenkoResult)
    onUnmounted(() => {
      window.removeEventListener('qr-scanned', onQrScanned)
      window.removeEventListener('bt-pair-result', onBtPairResult)
      window.removeEventListener('phone-tenko-result', onPhoneTenkoResult)
    })
  }
})


// 同タブ再クリックで再認証させるためのキー
const managerAuthKey = ref(0)
const adminAuthKey = ref(0)
const deskKey = ref(0)
// reload の直前に警告デバイス / CoreS3 へ grace を送り、再接続までの沈黙で鳴らさない (Refs ippoan/alc-app-s3#192)
const alarmDevice = useAlarmDevice()
function reloadPage() {
  alarmDevice.notifyIntentionalReload()
  window.location.reload()
}

/**
 * IC カードの打刻から アルコールチェックへ進む導線 (Refs ippoan/rust-alc-api#644)。
 *
 * **この端末に USB でつないだ機体が読んだカード**だけ、`useHubTimecardPunch` が持ち主を引き、
 * `startIc` で即測定へ進める (免許証と同じ。Refs ippoan/alc-app#436)。
 * **別の端末の打刻には反応しない** — 打刻の一覧はテナント全体なので、拾うと他の営業所の
 * 端末でかざしたカードでもこの端末に測定の案内が出てしまう。
 *
 * **判定も測定の開始も `NormalMeasurement` の状態機械の外に置く** —
 * `onNfcRead` の「測定中のタップで段が巻き戻らない」ガード
 * (Refs ippoan/alc-app-s3#135) に触らないため。開始だけを `startForEmployee`
 * (打刻を含まない入口) に頼む。
 */
const normalMeasurement = ref<{
  isIdle: boolean
  startForEmployee: (id: string, name: string, punchCardId?: string | null, punchCardKind?: PunchCardKind) => Promise<boolean>
  phoneNfcReady: boolean
  startForPhone: PhoneNfcScreen['start']
  showPhoneNotice: PhoneNfcScreen['notice']
  onHubRead: PhoneNfcScreen['onRead']
} | null>(null)
/**
 * 社員 ID → 表示名。`TodayPunchHistory` が取った一覧を受け取る
 * (2 本目の `getEmployees()` を叩かない)。
 */
const employeeNames = ref<Record<string, string>>({})
/** この端末の「携帯をかざして点呼」(Refs ippoan/alc-app#1250) */
const { active: phoneNfcActive } = usePhoneNfcSetting()
/** IC 打刻と、かざした携帯。機体で読んだカード・携帯は即測定へ (通常点呼のタブが待機中でなければ始めない) */
const { supersede: supersedeHubRead } = useHubTimecardPunch(
  id => employeeNames.value[id] ?? null,
  async (id, name, punchCardId, punchCardKind) => (await normalMeasurement.value?.startForEmployee(id, name, punchCardId, punchCardKind)) ?? false,
  {
    enabled: () => phoneNfcActive.value && !isDemoMode.value,
    ready: () => normalMeasurement.value?.phoneNfcReady === true,
    onRead: () => normalMeasurement.value?.onHubRead(),
    start: async person => (await normalMeasurement.value?.startForPhone(person)) ?? null,
    notice: message => normalMeasurement.value?.showPhoneNotice(message),
  },
  // 登録のためにかざしたカードを打刻にしない
  () => activeRole.value === 'driver' && ['card_register', 'phone_register'].includes(driverSubTab.value),
)
// 値を読み取り機へ渡すのは、通常点呼のタブを開いている間だけ (ほかの画面では、かざしても何も始まらない)
usePhoneNfcValue(() => phoneNfcActive.value && !isDemoMode.value && activeRole.value === 'driver' && driverSubTab.value === 'normal')

/**
 * 役割タブ。いまの役割をもう一度押したら、メニューから開いた画面を閉じてその役割の画面を読み直す。
 * ページごとは読み込み直さない (警告デバイスの接続が切れて鳴るため)。点呼受付は、着信の確認・点呼の途中なら作り直さない
 */
function onRoleTabClick(role: RoleTab) {
  if (activeRole.value === role) {
    if (role === 'tenko_desk' && !useKioskScreen().isDeviceBusy.value) deskKey.value++
    closeMenuViews()
    if (role === 'manager') managerAuthKey.value++
    if (role === 'admin') adminAuthKey.value++
  }
  activeRole.value = role
}
</script>

<template>
  <div class="flex flex-col h-full">
    <!-- 開発用の端末であることの帯 (dev の印がある端末にだけ出る。無ければ DOM ごと出ない) -->
    <DevDeviceBanner />
    <!-- ロールタブ (Android横画面時は非表示→ハンバーガーメニューに移動) -->
    <div v-if="!isAndroidLandscape" class="w-full max-w-lg mx-auto px-4 pt-2 flex flex-wrap items-center gap-2" data-testid="role-tab-row">
      <div class="flex-1 flex gap-1 bg-gray-200 rounded-lg p-1">
        <button
          v-for="role in visibleRoleTabs"
          :key="role"
          class="flex-1 px-3 py-2 rounded-md text-sm font-medium transition-colors"
          :class="activeRole === role
            ? 'bg-white text-gray-800 shadow-sm'
            : 'text-gray-600 hover:text-gray-800'"
          @click="onRoleTabClick(role)"
        >
          {{ roleLabels[role] }}
        </button>
      </div>
      <button
        class="p-2 rounded-md text-gray-400 hover:text-gray-700 hover:bg-gray-200 transition-colors"
        title="ページ更新"
        @click="reloadPage()"
      >
        <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" d="M4 4v5h5M20 20v-5h-5M4.49 15a8 8 0 0013.02 2.13M19.51 9A8 8 0 006.49 6.87" />
        </svg>
      </button>
      <!-- この端末のカメラ配信の拡張 (alc-cam) の状態。ロールタブに関わらず出す。
           拡張が無い PC・カメラの無い PC は更新ボタンの横の小さなアイコン、担当カメラがある PC は次の行に 1 行の要約。
           メンテナンスは端末の鍵では入れないので、拠点 PC の状態と操作はここから -->
      <!-- 点呼受付のログインを保つ操作 (ふつうは使わないので小さく出す) -->
      <TenkoDeskLogin v-if="activeRole === 'tenko_desk'" />
      <CamExtensionStatus />
    </div>

    <PhoneBridgeStatus />

    <!-- 運行者タブ -->
    <template v-if="activeRole === 'driver'">
      <!-- 端末未登録 (device JWT も管理者 JWT も無い) の案内 (Refs #206) -->
      <DeviceUnregisteredBanner />
      <!-- CoreS3 の版が配布中のものと違うときの帯 (Refs ippoan/alc-app#425)。デモのタブでは出さない -->
      <CoreS3DeviceFirmwareNotice v-if="driverSubTab !== 'demo' && driverSubTab !== 'remote_demo'" />
      <!-- Vein Station (station 版・vein 版) の版の帯 (Refs ippoan/alc-app#436)。置き方は CoreS3 の帯と同じ -->
      <VeinStationFirmwareNotice v-if="driverSubTab !== 'demo' && driverSubTab !== 'remote_demo'" />

      <!-- 通常点呼 / 自動点呼 サブタブ + ハンバーガーメニュー (縦画面時のみ) -->
      <div v-if="!isAndroidLandscape" class="w-full max-w-lg mx-auto px-4 mt-2 flex items-center gap-2">
        <div class="flex-1 flex gap-1 bg-blue-100 rounded-lg p-1">
          <button
            v-for="tab in visibleTabs"
            :key="tab.key"
            class="flex-1 whitespace-nowrap px-1 py-2 rounded-md text-xs sm:px-3 sm:text-sm font-medium transition-colors"
            :class="driverSubTab === tab.key
              ? 'bg-white text-blue-800 shadow-sm'
              : 'text-blue-700 hover:text-blue-900'"
            @click="driverSubTab = tab.key"
          >
            {{ tab.label }}
          </button>
        </div>
        <!-- ハンバーガーメニュー -->
        <AppHamburgerMenu
          v-model:open="menuOpen"
          :items="menuTabs"
          :active-key="driverSubTab"
          :highlighted="isMenuTabActive"
          @select="driverSubTab = $event"
        >
          <template #after>
            <!-- QR を読む: 端末の登録・「スマホでログイン」のペアリング・「携帯で点呼」の登録 (Android のみ) -->
            <template v-if="isAndroidApp">
              <div class="border-t my-1" />
              <button
                class="w-full text-left px-4 py-2 text-sm transition-colors text-gray-700 hover:bg-gray-100"
                :disabled="qrRegistering"
                @click="scanQrForRegistration"
              >
                {{ qrRegistering ? 'スキャン中...' : 'QR を読む' }}
                <span class="block text-xs text-gray-500">端末の登録・スマホでログイン・携帯で点呼</span>
              </button>
              <div v-if="qrResult" class="px-4 py-1 text-xs" :class="qrResult.includes('完了') ? 'text-green-600' : 'text-red-500'">
                {{ qrResult }}
              </div>
            </template>
            <div v-if="watchdogStatus" class="border-t my-1" />
            <div v-if="watchdogStatus" class="px-4 py-2 text-xs text-gray-500">
              常時起動:
              <span
                :class="watchdogStatus === '稼働中' ? 'text-green-600 font-medium' : 'text-red-500 font-medium'"
              >{{ watchdogStatus }}</span>
            </div>
          </template>
        </AppHamburgerMenu>
      </div>

      <!-- メインコンテンツラッパー: 横画面=flex-col(タブバー+コンテンツ), 縦画面=contents(透過) -->
      <div :class="isAndroidLandscape ? 'flex flex-col flex-1 min-h-0' : 'contents'">
        <!-- トップタブバー (横画面時のみ) -->
        <div v-if="isAndroidLandscape" class="shrink-0 bg-gray-50 border-b flex items-center px-2 py-1 gap-1">
          <!-- サブタブ -->
          <button
            v-for="tab in visibleTabs"
            :key="tab.key"
            class="px-3 py-1.5 rounded-md text-xs font-medium transition-colors"
            :class="driverSubTab === tab.key
              ? 'bg-blue-100 text-blue-800'
              : 'text-blue-600 hover:text-blue-800 hover:bg-blue-50'"
            @click="driverSubTab = tab.key"
          >
            {{ tab.label }}
          </button>
          <div class="flex-1" />
          <!-- ハンバーガーメニュー -->
          <AppHamburgerMenu
            v-model:open="menuOpen"
            :items="menuTabs"
            :active-key="driverSubTab"
            :highlighted="isMenuTabActive"
            compact
            panel-class="w-52 max-h-[70vh] overflow-y-auto"
            @select="driverSubTab = $event"
          >
            <template #before>
              <!-- ロール切替 -->
              <div class="px-3 py-1 text-xs text-gray-400 font-medium">ロール切替</div>
              <button
                v-for="role in menuRoleTabs"
                :key="role"
                class="w-full text-left px-4 py-2 text-sm transition-colors"
                :class="activeRole === role
                  ? 'bg-gray-100 text-gray-800 font-medium'
                  : 'text-gray-700 hover:bg-gray-100'"
                @click="onRoleTabClick(role); menuOpen = false"
              >
                {{ roleLabels[role] }}
              </button>
              <div class="border-t my-1" />
            </template>
            <!-- その他タブ (items) -->
            <template #after>
              <div class="border-t my-1" />
              <!-- 測定ログ -->
              <div class="px-2">
                <MeasurementLog :sidebar="true" />
              </div>
              <div class="border-t my-1" />
              <!-- QR を読む: 端末の登録・「スマホでログイン」のペアリング・「携帯で点呼」の登録 (Android のみ) -->
              <template v-if="isAndroidApp">
                <button
                  class="w-full text-left px-4 py-2 text-sm transition-colors text-gray-700 hover:bg-gray-100"
                  :disabled="qrRegistering"
                  @click="scanQrForRegistration"
                >
                  {{ qrRegistering ? 'スキャン中...' : 'QR を読む' }}
                  <span class="block text-xs text-gray-500">端末の登録・スマホでログイン・携帯で点呼</span>
                </button>
                <div v-if="qrResult" class="px-4 py-1 text-xs" :class="qrResult.includes('完了') ? 'text-green-600' : 'text-red-500'">
                  {{ qrResult }}
                </div>
              </template>
              <!-- 常時起動ステータス -->
              <div v-if="watchdogStatus" class="px-4 py-2 text-xs text-gray-500">
                常時起動:
                <span
                  :class="watchdogStatus === '稼働中' ? 'text-green-600 font-medium' : 'text-red-500 font-medium'"
                >{{ watchdogStatus }}</span>
              </div>
              <div v-if="watchdogStatus || isAndroidApp" class="border-t my-1" />
              <!-- ページ更新 -->
              <button
                class="w-full text-left px-4 py-2 text-sm text-gray-700 hover:bg-gray-100 transition-colors flex items-center gap-2"
                @click="reloadPage()"
              >
                <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M4 4v5h5M20 20v-5h-5M4.49 15a8 8 0 0013.02 2.13M19.51 9A8 8 0 006.49 6.87" />
                </svg>
                ページ更新
              </button>
            </template>
          </AppHamburgerMenu>
        </div>

        <!-- コンテンツ (1箇所のみ: 横画面=flex子要素, 縦画面=contents透過でルート直下) -->
        <div :class="isAndroidLandscape ? 'flex-1 min-w-0 flex flex-col' : 'contents'">
          <!-- 「本日の打刻履歴」を通常点呼のカードの下に出す (Refs ippoan/alc-app#238)。
               タイムカードタブ廃止後は打刻の口がここだけになるため、PC 限定をやめて
               タブレットでも出す (Refs ippoan/alc-app-s3#135)。
               NormalMeasurement の below-card slot に入れる — 「顔登録」「メンテナンス」の
               リンクより上 (= 画面最下部はリンクのまま) に置かれ、NormalMeasurement 自身が
               持つ flex-1 + overflow-y-auto で一緒にスクロールする。ラッパーの特別な class 分岐は
               不要 (#248 の overflow-y-auto トリックは NormalMeasurement 側に既にあるため) -->
          <NormalMeasurement v-if="driverSubTab === 'normal'" ref="normalMeasurement" :landscape="isAndroidLandscape" :it-selectable="true" class="flex-1 min-h-0" @identify="supersedeHubRead">
            <template #below-card>
              <!-- 縦画面では NormalMeasurement 側の tenko-below-card-area に乗る (縦の余裕が無いときだけ
                   横並び2列、幅は CSS 側で上書きされる)。横画面 (isAndroidLandscape) は既存の3カラム flex
                   の見た目を変えないため mt-4/mx-auto のまま -->
              <TodayPunchHistory
                :class="isAndroidLandscape ? 'w-full max-w-md mx-auto mt-4' : 'w-full max-w-md'"
                @employees="employeeNames = $event"
              />
              <!-- 日報・ETC の印刷 (Refs ippoan/alc-app#1191)。端末が点呼の営業所に所属していなければ何も出さない -->
              <PrintDocsTable :class="isAndroidLandscape ? 'w-full max-w-md mx-auto mt-4' : 'w-full max-w-md'" />
            </template>
          </NormalMeasurement>
          <!-- IT点呼 (Refs ippoan/alc-app#387)。運行者のメニューのハンバーガーから入る (どの端末にも出る)。
               IC カードからの開始 (ref) と打刻履歴 (slot) は通常点呼タブのものなので付けない -->
          <AlcoholInspection v-if="driverSubTab === 'inspection'" class="flex-1 min-h-0 overflow-y-auto" />
          <NormalMeasurement v-if="driverSubTab === 'it'" it-mode :landscape="isAndroidLandscape" class="flex-1 min-h-0" />
          <TenkoKiosk v-if="driverSubTab === 'tenko'" :landscape="isAndroidLandscape" class="flex-1 min-h-0" />
          <TenkoKiosk v-if="driverSubTab === 'remote'" :remote-mode="true" :landscape="isAndroidLandscape" class="flex-1 min-h-0" />
          <TenkoKiosk v-if="driverSubTab === 'remote_demo'" :remote-mode="true" :demo-mode="true" :landscape="isAndroidLandscape" class="flex-1 min-h-0" />
          <TenkoKiosk v-if="driverSubTab === 'demo'" :demo-mode="true" :landscape="isAndroidLandscape" class="flex-1 min-h-0" />
          <TenkoKiosk v-if="driverSubTab === 'tenko_preview'" :preview-mode="true" :landscape="isAndroidLandscape" class="flex-1 min-h-0" />
          <TenkoKiosk v-if="driverSubTab === 'remote_preview'" :remote-mode="true" :preview-mode="true" :landscape="isAndroidLandscape" class="flex-1 min-h-0" />
          <DeviceSettings v-if="driverSubTab === 'device'" class="flex-1 min-h-0" />
          <!-- 血圧測定タブ。血圧だけを測る端末はこのタブを start_url に持つ manifest で
               インストールする (Refs ippoan/alc-app-s3#135) -->
          <BloodPressureMeasurement v-if="driverSubTab === 'bp'" class="flex-1 min-h-0" />
          <!-- IC カードの登録 (免許証と顔で確かめた本人に付ける)。閉じたら通常点呼へ -->
          <div v-if="driverSubTab === 'card_register'" class="flex-1 min-h-0 w-full max-w-lg mx-auto px-4 py-2 overflow-y-auto">
            <IcCardRegistration close-label="通常点呼に戻る" @close="driverSubTab = 'normal'" />
          </div>
          <div v-if="driverSubTab === 'phone_register'" class="flex-1 min-h-0 w-full max-w-lg mx-auto px-4 py-2 overflow-y-auto">
            <IcCardRegistration kind="phone" close-label="通常点呼に戻る" @close="driverSubTab = 'normal'" />
          </div>
          <!-- 顔の登録 (Refs #975)。閉じたら通常点呼へ -->
          <div v-if="driverSubTab === 'face_register'" class="flex-1 min-h-0 w-full max-w-lg mx-auto px-4 py-2 overflow-y-auto">
            <FaceRegistration close-label="通常点呼に戻る" @close="driverSubTab = 'normal'" />
          </div>
          <!-- 指静脈の登録。閉じたら通常点呼へ -->
          <div v-if="driverSubTab === 'vein_register'" class="flex-1 min-h-0 w-full max-w-lg mx-auto px-4 py-2 overflow-y-auto">
            <VeinRegistration close-label="通常点呼に戻る" @close="driverSubTab = 'normal'" />
          </div>
          <!-- 指静脈の診断 (照合・登録が外れる理由と端末の癖)。閉じたら通常点呼へ -->
          <div v-if="driverSubTab === 'vein_profile'" class="flex-1 min-h-0 w-full max-w-2xl mx-auto px-4 py-4 overflow-y-auto">
            <VeinDeviceProfilePanel @close="driverSubTab = 'normal'" />
          </div>
          <!-- この端末の指静脈の一覧 (ID ↔ 乗務員、空き、モジュールの人数)。閉じたら通常点呼へ -->
          <div v-if="driverSubTab === 'vein_list'" class="flex-1 min-h-0 w-full max-w-lg mx-auto px-4 py-4 overflow-y-auto">
            <VeinModuleList @close="driverSubTab = 'normal'" />
          </div>
          <!-- 未承認の指静脈。閉じたら通常点呼へ -->
          <div v-if="driverSubTab === 'vein_pending'" class="flex-1 min-h-0 w-full max-w-lg mx-auto px-4 py-4 overflow-y-auto">
            <VeinPendingApproval close-label="通常点呼に戻る" @close="driverSubTab = 'normal'" />
          </div>
          <!-- 未承認の顔 (運行管理者が指か顔で確かめて承認。Refs ippoan/alc-app#1033)。閉じたら通常点呼へ -->
          <div v-if="driverSubTab === 'face_pending'" class="flex-1 min-h-0 w-full max-w-lg mx-auto px-4 py-4 overflow-y-auto">
            <FacePendingApproval close-label="通常点呼に戻る" @close="driverSubTab = 'normal'" />
          </div>
          <!-- マイク・カメラのテスト (通話と同じ機器を開いて確かめる)。閉じたら通常点呼へ -->
          <div v-if="driverSubTab === 'media_test'" class="flex-1 min-h-0 w-full max-w-lg mx-auto px-4 py-4 overflow-y-auto">
            <MediaDeviceTest close-label="通常点呼に戻る" @close="driverSubTab = 'normal'" />
          </div>
          <!-- 席へのテスト発信 (この端末の鍵・カメラ・マイクで、記録を作らずに席へかける)。閉じたら通常点呼へ -->
          <div v-if="driverSubTab === 'test_call'" class="flex-1 min-h-0 w-full max-w-lg mx-auto px-4 py-4 overflow-y-auto">
            <KioskTestCall close-label="通常点呼に戻る" @close="driverSubTab = 'normal'" />
          </div>
          <!-- 顔認証の確認 (照合だけして一致度と 1 コマごとの値を見る)。閉じたら通常点呼へ -->
          <div v-if="driverSubTab === 'face_test'" class="flex-1 min-h-0 w-full max-w-lg mx-auto px-4 py-4 overflow-y-auto">
            <FaceTestPanel close-label="通常点呼に戻る" @close="driverSubTab = 'normal'" />
          </div>
          <!-- この拠点のカメラ。拡張に担当カメラがある PC のハンバーガーからだけ入る -->
          <KioskCamView v-if="driverSubTab === 'cam_mine'" class="flex-1 min-h-0 overflow-y-auto" />
          <!-- dev端末の記録 (Refs ippoan/alc-app#387)。dev の印がある端末のハンバーガーからだけ入る -->
          <DevDeviceRecords v-if="driverSubTab === 'dev_records'" class="flex-1 min-h-0" @cleared="onDevMarkCleared" />
          <!-- 指静脈の確認 (Refs ippoan/alc-app#436)。自動照合の画面を置かない専用タブ。dev の印がある端末だけ -->
          <VeinTestPanel v-if="driverSubTab === 'vein_test'" class="flex-1 min-h-0" />
        </div>
      </div>

      <!-- 画面共有: タブに関係なく常時フローティング表示 -->
      <ScreenShareSender />
      <FirmwareOtaHost :demo="driverSubTab === 'demo' || driverSubTab === 'remote_demo'" />
      <!-- 測定ログ: フッターバー (縦画面時のみ。横画面時はサイドバー内) -->
      <MeasurementLog v-if="!isAndroidLandscape" />
    </template>

    <!-- 横画面: 管理者/admin → 運行者に戻るバー -->
    <div v-if="isAndroidLandscape && activeRole !== 'driver'"
         class="shrink-0 bg-gray-50 border-b flex items-center px-2 py-1 gap-2">
      <button
        class="px-3 py-1.5 rounded-md text-xs font-medium text-blue-700 hover:bg-blue-50 transition-colors flex items-center gap-1"
        @click="activeRole = 'driver'"
      >
        <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" d="M15 19l-7-7 7-7" />
        </svg>
        運行者に戻る
      </button>
      <span class="text-xs text-gray-500">{{ roleLabels[activeRole] }}</span>
    </div>

    <!-- 運行管理者タブ -->
    <!-- 警告デバイスの heartbeat と着信購読は認証ゲートの外 (タブに入った時点) で動かす。
         RoleAuthGate の :key 再マウントや着信通知モードの分岐に巻き込まれない位置に 1 つだけ置く -->
    <!-- 点呼受付の役割タブでも出す (受け画面の席で、警告デバイスの接続ボタンと状態が見えるように) -->
    <ManagerAlarmBar v-if="activeRole === 'manager' || activeRole === 'tenko_desk'" />
    <!-- 警告デバイスの版が配布中のものと違うときの帯 (Refs ippoan/alc-app#425) -->
    <AlarmDeviceFirmwareNotice v-if="activeRole === 'manager' || activeRole === 'tenko_desk'" />
    <!-- 席の Vein Station (Vein Base) の版の帯。VoiceS3R の無い席では Vein Base が警告デバイスと指静脈を兼ねるので、
         警告デバイスの帯だけでは席の機体の更新が出ない -->
    <VeinStationFirmwareNotice v-if="activeRole === 'manager' || activeRole === 'tenko_desk'" />
    <!-- 開発用の遠隔操作と 1 台指定の更新の受け答え (運行管理者席の鍵。描くものは無い。Refs ippoan/alc-app-s3#352)。
         席の PC が点呼受付の画面にいる間も受ける (合図は recorder に残らず、受け手がいないと消える)。
         2 つの役割の間の切り替えでは式が真のままなので作り直されず、購読は張ったまま続く -->
    <!-- 旧アルコール検知機のフォルダを設定した PC では、ほかの役割でも張ったままにする (Refs ippoan/alc-app#1114) -->
    <ManagerSeatRemoteHost
      v-if="activeRole === 'manager' || activeRole === 'tenko_desk' || hasLegacyAlcDir(legacyAlcDirs)"
      :seat="activeRole === 'manager' || activeRole === 'tenko_desk'"
    />
    <!-- 運行管理者の画面の間は席の Vein Base に体温計へつながせない (キオスクに体温を譲る)。
         それ以外の画面ではつながるたびに体温計を探させる (再読み込みで OFF が残らないように)。描くものは無い -->
    <ManagerSeatThermoPause :pause="activeRole === 'manager' || activeRole === 'tenko_desk'" />
    <!-- ハンバーガーメニュー (デバイス設定。運行者の画面と同じ置き方) -->
    <div v-if="showSeatMenu" class="w-full max-w-lg mx-auto px-4 mt-2 flex justify-end">
      <AppHamburgerMenu
        v-model:open="managerMenuOpen"
        :items="seatMenuItems"
        :active-key="managerView"
        :highlighted="managerView !== 'dashboard'"
        testid-prefix="manager-menu"
        @select="managerView = $event"
      />
    </div>
    <DeviceSettings v-if="showSeatMenu && managerView === 'device'" manager-seat class="flex-1 min-h-0" />
    <!-- 指静脈の登録 (運行者の画面の ≡ と同じ画面)。閉じたら運行管理者の画面へ -->
    <div v-if="showSeatMenu && managerView === 'face_register'" class="flex-1 min-h-0 w-full max-w-lg mx-auto px-4 py-2 overflow-y-auto">
      <FaceRegistration scope="manager-device" :close-label="`${seatMenuHomeLabel}に戻る`" @close="managerView = 'dashboard'" />
    </div>
    <div v-if="showSeatMenu && managerView === 'vein_register'" class="flex-1 min-h-0 w-full max-w-lg mx-auto px-4 py-2 overflow-y-auto">
      <VeinRegistration scope="manager-device" :close-label="`${seatMenuHomeLabel}に戻る`" @close="managerView = 'dashboard'" />
    </div>
    <!-- 指静脈の診断 (運行者の画面の ≡ と同じ画面)。閉じたら運行管理者の画面へ -->
    <div v-if="showSeatMenu && managerView === 'vein_profile'" class="flex-1 min-h-0 w-full max-w-2xl mx-auto px-4 py-4 overflow-y-auto">
      <VeinDeviceProfilePanel scope="manager-device" @close="managerView = 'dashboard'" />
    </div>
    <!-- 未承認の指静脈 (血圧の画面と同じ画面。運行管理者が席の機体で指を置いて承認)。閉じたら運行管理者の画面へ -->
    <div v-if="showSeatMenu && managerView === 'vein_pending'" class="flex-1 min-h-0 w-full max-w-lg mx-auto px-4 py-4 overflow-y-auto">
      <VeinPendingApproval scope="manager-device" :close-label="`${seatMenuHomeLabel}に戻る`" @close="managerView = 'dashboard'" />
    </div>
    <!-- 未承認の顔 (運行管理者が席の機体の指か顔で確かめて承認。Refs ippoan/alc-app#1033)。閉じたら運行管理者の画面へ -->
    <div v-if="showSeatMenu && managerView === 'face_pending'" class="flex-1 min-h-0 w-full max-w-lg mx-auto px-4 py-4 overflow-y-auto">
      <FacePendingApproval scope="manager-device" :close-label="`${seatMenuHomeLabel}に戻る`" @close="managerView = 'dashboard'" />
    </div>
    <!-- 登録済みの携帯の全員分 (席の鍵で見るだけ。Refs ippoan/alc-app#1250)。閉じたら席の画面へ -->
    <div v-if="showSeatMenu && managerView === 'phones'" class="flex-1 min-h-0 w-full max-w-2xl mx-auto px-4 py-4 overflow-y-auto">
      <EmployeePhonesOverview :close-label="`${seatMenuHomeLabel}に戻る`" @close="managerView = 'dashboard'" />
    </div>
    <!-- マイク・カメラのテスト (通話と同じ機器を開いて確かめる)。閉じたら席の画面へ -->
    <div v-if="showSeatMenu && managerView === 'media_test'" class="flex-1 min-h-0 w-full max-w-lg mx-auto px-4 py-4 overflow-y-auto">
      <MediaDeviceTest :close-label="`${seatMenuHomeLabel}に戻る`" @close="managerView = 'dashboard'" />
    </div>
    <!-- 顔認証の確認 (運行者の画面の ≡ と同じ画面。人の特定は席の鍵)。閉じたら席の画面へ -->
    <div v-if="showSeatMenu && managerView === 'face_test'" class="flex-1 min-h-0 w-full max-w-lg mx-auto px-4 py-4 overflow-y-auto">
      <FaceTestPanel scope="manager-device" :close-label="`${seatMenuHomeLabel}に戻る`" @close="managerView = 'dashboard'" />
    </div>
    <!-- IT点呼のソフトの設定ファイル (そのソフトの在る PC で使う)。閉じたら席の画面へ -->
    <div v-if="showSeatMenu && managerView === 'it_server'" class="flex-1 min-h-0 w-full max-w-2xl mx-auto px-4 py-4 overflow-y-auto space-y-3" data-testid="seat-it-server">
      <ItServerConfig />
      <button class="w-full text-sm text-gray-500 hover:text-gray-700 underline" @click="managerView = 'dashboard'">
        {{ seatMenuHomeLabel }}に戻る
      </button>
    </div>
    <!-- 拠点カメラ (席の鍵で見られるカメラの一覧。管理者ログインの無い席の PC でも映るかを確かめる) -->
    <div v-if="showSeatMenu && managerView === 'cameras'" class="flex-1 min-h-0 w-full max-w-5xl mx-auto px-4 py-4 overflow-y-auto space-y-3" data-testid="seat-cameras">
      <div class="rounded-xl bg-gray-800 p-3">
        <TenkoSiteCameras />
      </div>
      <button class="w-full text-sm text-gray-500 hover:text-gray-700 underline" @click="managerView = 'dashboard'">
        {{ seatMenuHomeLabel }}に戻る
      </button>
    </div>
    <!-- 着信通知モード: RoleAuthGate スキップ → 直接 ManagerDashboard 表示 -->
    <!-- 携帯への電話の着信 (部屋が `phone-`) は点呼ではないので、電話を受ける部品だけを出す -->
    <div v-if="activeRole === 'manager' && incomingCallMode && isPhoneRoom(incomingCallRoom ?? '')" class="w-full max-w-lg mx-auto px-4 py-4">
      <PhoneCallReception />
      <p class="text-sm text-gray-500">携帯への電話の着信はここに出ます。出ていなければ、着信は終わっています。</p>
    </div>
    <ManagerDashboard
      v-else-if="activeRole === 'manager' && incomingCallMode"
      initial-tab="remote_tenko"
      :initial-room-id="incomingCallRoom"
      class="flex-1 min-h-0"
    />
    <RoleAuthGate v-else-if="activeRole === 'manager' && managerView === 'dashboard'" :key="managerAuthKey" required-role="manager" class="flex-1 min-h-0">
      <ManagerDashboard :initial-tab="queryTab" @update:tab="onManagerTabChange" />
    </RoleAuthGate>

    <!-- システム管理者・汎用管理の画面のハンバーガー (指静脈の診断)。開いている間は各画面の代わりにそれを出す -->
    <div v-if="showOfficeMenu" class="w-full max-w-lg mx-auto px-4 mt-2 flex justify-end">
      <AppHamburgerMenu
        v-model:open="officeMenuOpen"
        :items="officeMenuItems"
        :active-key="officeView"
        :highlighted="officeView !== 'home'"
        testid-prefix="office-menu"
        @select="officeView = $event"
      />
    </div>
    <div v-if="showOfficeMenu && officeView === 'vein_profile'" class="flex-1 min-h-0 w-full max-w-2xl mx-auto px-4 py-4 overflow-y-auto">
      <VeinDeviceProfilePanel @close="officeView = 'home'" />
    </div>

    <!-- システム管理者タブ -->
    <RoleAuthGate v-if="activeRole === 'admin' && officeView === 'home'" :key="adminAuthKey" required-role="admin" class="flex-1 min-h-0">
      <AdminDashboard :initial-tab="queryTab" @update:tab="onAdminTabChange" />
    </RoleAuthGate>

    <!-- 汎用管理タブ (PCのみ, Google/LINE WORKS認証) -->
    <template v-if="activeRole === 'general' && officeView === 'home'">
      <div v-if="isAuthenticated" class="flex-1 min-h-0">
        <GeneralDashboard />
      </div>
      <div v-else class="flex flex-col items-center justify-center flex-1 p-4">
        <div class="bg-white rounded-2xl p-6 shadow-sm max-w-md w-full text-center space-y-4">
          <h2 class="text-lg font-semibold text-gray-700">汎用管理</h2>
          <p class="text-sm text-gray-500">Google アカウントまたは LINE WORKS でログインしてください。</p>
          <NuxtLink to="/login" class="block px-6 py-3 bg-blue-600 text-white rounded-xl font-medium hover:bg-blue-700 transition-colors">
            Google アカウントでログイン
          </NuxtLink>
          <div class="border-t pt-4">
            <p class="text-xs text-gray-400 mb-2">LINE WORKS</p>
            <div class="flex gap-2">
              <input
                v-model="lwDomain"
                type="text"
                placeholder="ドメインまたはメール"
                class="flex-1 border rounded px-3 py-2 text-sm"
              />
              <button
                class="px-4 py-2 bg-green-600 text-white rounded-xl font-medium hover:bg-green-700 transition-colors disabled:opacity-50"
                :disabled="!lwDomain.trim()"
                @click="loginWithLineworks"
              >
                ログイン
              </button>
            </div>
          </div>
        </div>
      </div>
    </template>

    <!-- 点呼受付: 遠隔点呼と IT点呼 を 1 つの一覧で受ける (運行管理者側の受け画面。Refs ippoan/alc-app#387)。
         どの端末にもタブが出る (開発用の印は見ない)。**RoleAuthGate は通さない** — 判定する運行管理者は
         受け画面が通話・判定の手前で自分で決める。旧「IT点呼」の役割タブはここへ一本化した -->
    <div v-if="activeRole === 'tenko_desk' && managerView === 'dashboard'" class="flex-1 min-h-0 overflow-y-auto px-4 py-4">
      <!-- アプリとして入れるボタンと、旧名「IT点呼」で入っているアプリの入れ直しの案内 -->
      <TenkoDeskInstall />
      <TenkoDeskView v-if="deskLoginReady" :key="deskKey" />
    </div>
    <!-- 遠隔点呼の試験 (点呼受付の画面のハンバーガーから)。相手の営業所の監視カメラと自分のカメラを確かめる -->
    <div v-if="activeRole === 'tenko_desk' && managerView === 'remote_trial'" class="flex-1 min-h-0 overflow-y-auto px-4 py-4">
      <TenkoRemoteTrial @close="managerView = 'dashboard'" />
    </div>

    <!-- PC とのペアリングの様子 (アプリで「スマホでログイン」の QR を読んだとき。QR を読むメニューは閉じている。
         右下に浮いているボタン (app.vue) と重ならないよう画面の上に、いちばん手前に出す) -->
    <div
      v-if="btPairResult"
      data-testid="bt-pair-result"
      class="fixed inset-x-4 top-4 z-[70] mx-auto max-w-lg rounded-xl p-4 text-white shadow-lg flex items-center gap-3"
      :class="btPairResult.state === 'bonded' ? 'bg-green-700' : btPairResult.state === 'bonding' ? 'bg-blue-700' : 'bg-red-700'"
    >
      <p class="flex-1 font-bold">{{ btPairResult.message }}</p>
      <button data-testid="bt-pair-close" class="underline text-sm" @click="btPairResult = null">閉じる</button>
    </div>

    <!-- 「携帯で点呼」の登録の様子 (アプリで登録の QR を読んだとき)。置き方は上と同じ -->
    <div
      v-if="phoneRegisterResult"
      data-testid="phone-register-result"
      class="fixed inset-x-4 top-4 z-[70] mx-auto max-w-lg rounded-xl p-4 text-white shadow-lg flex items-center gap-3"
      :class="{ working: 'bg-blue-700', done: 'bg-green-700', attention: 'bg-amber-700', failed: 'bg-red-700' }[phoneRegisterResult.state]"
    >
      <p class="flex-1 font-bold">{{ phoneRegisterResult.message }}</p>
      <button v-if="phoneRegisterResult.state !== 'working'" data-testid="phone-register-close" class="underline text-sm" @click="closePhoneRegister">閉じる</button>
    </div>

    <!-- 「更新中」の幕。役割に依らず 1 つだけ (運行者の機体にも、席の警告デバイスにも出す) -->
    <FirmwareOtaOverlay />
    <!-- 開発端末の指静脈の端末を配布中のファームへ自動で更新する (役割に依らない。描くものは無い) -->
    <DevFirmwareAutoUpdate />
    <!-- 全端末の指静脈の一覧のキオスク側の受け答え (Refs ippoan/alc-app#436)。役割に依らず 1 つだけ —
         同じブラウザでシステム管理者の一覧を開いている間も、このキオスクの対応表を答えられるように -->
    <VeinFleetHost
      :demo="driverSubTab === 'demo' || driverSubTab === 'remote_demo'"
      :preview="driverSubTab === 'tenko_preview' || driverSubTab === 'remote_preview'"
    />
  </div>
</template>
