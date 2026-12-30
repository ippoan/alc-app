import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { effectScope, ref, readonly, computed, nextTick, defineComponent } from 'vue'
import type { VueWrapper } from '@vue/test-utils'
import { useManifestRoleOverride } from '~/composables/useRoleManifest'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import IndexPage from '~/pages/index.vue'
import NormalMeasurement from '~/components/NormalMeasurement.vue'
import TodayPunchHistory from '~/components/TodayPunchHistory.vue'
import BloodPressureMeasurement from '~/components/BloodPressureMeasurement.vue'
import DeviceUnregisteredBanner from '~/components/DeviceUnregisteredBanner.vue'
import DeviceSettings from '~/components/DeviceSettings.vue'
import ScreenShareSender from '~/components/ScreenShareSender.vue'
import FirmwareOtaHost from '~/components/FirmwareOtaHost.vue'
import CoreS3DeviceFirmwareNotice from '~/components/CoreS3DeviceFirmwareNotice.vue'
import VeinStationFirmwareNotice from '~/components/VeinStationFirmwareNotice.vue'
import MeasurementLog from '~/components/MeasurementLog.vue'
import DevDeviceRecords from '~/components/DevDeviceRecords.vue'
import VeinTestPanel from '~/components/VeinTestPanel.vue'
import VeinRegistration from '~/components/VeinRegistration.vue'
import FaceRegistration from '~/components/FaceRegistration.vue'
import VeinDeviceProfilePanel from '~/components/VeinDeviceProfilePanel.vue'
import VeinPendingApproval from '~/components/VeinPendingApproval.vue'
import FacePendingApproval from '~/components/FacePendingApproval.vue'
import EmployeePhonesOverview from '~/components/EmployeePhonesOverview.vue'
import TenkoRemoteTrial from '~/components/TenkoRemoteTrial.vue'
import TenkoSiteCameras from '~/components/TenkoSiteCameras.vue'
import TenkoDeskLogin from '~/components/TenkoDeskLogin.vue'
import TenkoDeskView from '~/components/TenkoDeskView.vue'
import PhoneCallReception from '~/components/PhoneCallReception.vue'
import RoleAuthGate from '~/components/RoleAuthGate.vue'
import ManagerAlarmBar from '~/components/ManagerAlarmBar.vue'
import AlarmDeviceFirmwareNotice from '~/components/AlarmDeviceFirmwareNotice.vue'
import ManagerSeatRemoteHost from '~/components/ManagerSeatRemoteHost.vue'
import { saveLegacyAlcDirs } from '~/utils/legacy-alc-source'
import FirmwareOtaOverlay from '~/components/FirmwareOtaOverlay.vue'
import VeinFleetHost from '~/components/VeinFleetHost.vue'
import ManagerDashboard from '~/components/ManagerDashboard.vue'
import TenkoKiosk from '~/components/TenkoKiosk.vue'
import KioskCamView from '~/components/KioskCamView.vue'
import KioskTestCall from '~/components/KioskTestCall.vue'
import MediaDeviceTest from '~/components/MediaDeviceTest.vue'
import ItServerConfig from '~/components/ItServerConfig.vue'
import FaceTestPanel from '~/components/FaceTestPanel.vue'
import AppHamburgerMenu from '~/components/AppHamburgerMenu.vue'
import IcCardRegistration from '~/components/IcCardRegistration.vue'
import { flatMenuItems, type MenuEntry } from '~/utils/menu-items'
import { clearDevDeviceMark, isDevDevice, noteDeviceToken, DEV_DEVICE_MARK_EVENT } from '~/utils/token-selection'
import { devDeviceJwt, plainDeviceJwt } from '../helpers/dummy-jwt'

// トップ画面のうち「警告デバイスの見張りをロールタブに関わらず始める」部分だけを見る (Refs #231)。
// useAlarmWatch は本物、その下の singleton (デバイス / 着信購読 / 設定) だけをモックして
// 呼び順を 1 本の配列に記録する。子コンポーネントは ManagerAlarmBar 以外 stub

const calls: string[] = []

const alarmState = {
  isConnected: ref(false),
  deviceState: ref<{ state: 'idle' | 'alarming' | 'muted'; cause: string } | null>(null),
}
mockNuxtImport('useAlarmDevice', () => () => ({
  isSupported: true,
  isConnected: readonly(alarmState.isConnected),
  deviceState: readonly(alarmState.deviceState),
  connect: (delay: number) => { calls.push(`connect(${delay})`) },
  disconnect: async () => { calls.push('disconnect') },
  requestPort: async () => {},
  notifyIntentionalReload: () => {},
}))

const roomsState = {
  isWatching: ref(false),
  activeRooms: ref<string[]>([]),
  joinedRoomId: ref<string | null>(null),
}
mockNuxtImport('useActiveRooms', () => () => ({
  isWatching: readonly(roomsState.isWatching),
  activeRooms: readonly(roomsState.activeRooms),
  joinedRoomId: readonly(roomsState.joinedRoomId),
  start: () => { calls.push('start') },
  stop: () => { calls.push('stop') },
  setJoined: vi.fn(),
  reload: vi.fn(async () => true),
  sendPhoneHistory: vi.fn(),
  onPhoneHistory: () => () => {},
}))

const enabled = ref<boolean | null>(true)
mockNuxtImport('useAlarmDeviceSetting', () => () => ({
  enabled: readonly(enabled),
  setEnabled: (v: boolean) => { enabled.value = v },
}))

// 見張りと関係の無い全タブ共通の初期化は黙らせる。
// sync/isSyncing は下の「実物を繋いだ回帰テスト」で NormalMeasurement (実物) が使う
// 点呼受付のログインを保つ仕組みは、どの画面で働くかと、復元を待つ間の出し分けだけを見る (中身は useDeskLogin.test.ts)
const { deskLogin } = vi.hoisted(() => ({ deskLogin: vi.fn() }))
const deskLoginReady = ref(true)
mockNuxtImport('useDeskLogin', () => (active: () => boolean) => {
  deskLogin(active)
  return { ready: deskLoginReady }
})
// 「スマホでログイン」も、どの画面で働くかだけを見る (中身は useBtLogin.test.ts)
const { btLogin } = vi.hoisted(() => ({ btLogin: vi.fn() }))
mockNuxtImport('useBtLogin', () => btLogin)
mockNuxtImport('useDeskLoginControls', () => () => ({ keptUntil: ref(null), login: vi.fn(), end: vi.fn() }))
// 携帯の橋渡しは、トップ画面が接続を始めることだけを見る (中身は usePhoneBridge*.test.ts)
const { phoneStart } = vi.hoisted(() => ({ phoneStart: vi.fn() }))
mockNuxtImport('usePhoneBridgeSerial', () => () => ({
  enabled: ref(false), bridges: ref([]), start: phoneStart, hangup: vi.fn(), answer: vi.fn(), sendAudio: vi.fn(),
  onAudio: () => () => {}, onCall: () => () => {}, onHistory: () => () => {}, onRead: () => () => {},
}))
// 顔認証の先読みは、どの画面で何を読むかだけを見る (中身は useFacePreload.test.ts)
const { facePreload } = vi.hoisted(() => ({ facePreload: vi.fn((_mode: () => string | null, _busy: () => boolean) => {}) }))
mockNuxtImport('useFacePreload', () => facePreload)
mockNuxtImport('useFaceSync', () => () => ({
  isSyncing: ref(false),
  sync: vi.fn(async () => {}),
}))
// 「携帯で点呼」の入れ物は、どの画面で動かすかだけを見る (中身は usePhoneTenkoRadio.test.ts)
const phoneRadio = vi.hoisted(() => ({ wanted: () => false, resetAccount: vi.fn() }))
mockNuxtImport('usePhoneTenkoRadio', () => () => ({
  bursts: new Map(), nearby: ref([]), offline: ref(false), message: ref(null), forget: vi.fn(), resetAccount: phoneRadio.resetAccount,
  hold: (wanted: () => boolean) => { phoneRadio.wanted = wanted },
}))
const authUser = ref<{ id: string, tenant_id: string } | null>(null)
mockNuxtImport('useAuth', () => () => ({
  user: authUser,
  accessToken: ref(null),
  isAuthenticated: ref(false),
  deviceTenantId: ref(null),
  refreshAccessToken: vi.fn(async () => false),
  handleLineworksHash: vi.fn(),
  activateFromRegistration: vi.fn(),
}))

// --- 以下は NormalMeasurement / NfcStatus を実物のまま繋ぐ
// 回帰テスト用のモック (Refs ippoan/rust-alc-api#644)。他の describe は引き続き
// shallow stub (below-card slot だけを描く手書きの stub) を使うので、実物を要求する
// 依存だけをここでまとめてモックする (NormalMeasurement.test.ts / NfcStatus.test.ts と同じ形)

// index.vue / TodayPunchHistory (自動 stub 経由でも読み込まれる) など他の実物も
// このモジュールを import するので、`importOriginal` で残りの export はそのまま残す
// initApi は**本物をそのまま呼ぶ**が、渡された getter の顔ぶれだけ控える
// (測定台の getter を通常端末に渡していないことを固定する。Refs ippoan/alc-app#353)
const initApiSpy = vi.hoisted(() => vi.fn())
// 測定台の getter を**後から**入れる口 (Refs ippoan/alc-app#368)。名乗りで決着した
// 時点でだけ呼ばれていること / 未確定とキオスクでは呼ばれないことを固定する
const setBpStationJwtGetterSpy = vi.hoisted(() => vi.fn())

const { claimSpy } = vi.hoisted(() => ({ claimSpy: vi.fn(async (_req: unknown) => ({ message: '登録できない (テスト)' })) }))
vi.mock('~/utils/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('~/utils/api')>()
  return {
    ...actual,
    claimDeviceRegistration: claimSpy,
    initApi: (...args: Parameters<typeof actual.initApi>) => {
      initApiSpy(...args)
      return actual.initApi(...args)
    },
    setBpStationJwtGetter: (...args: Parameters<typeof actual.setBpStationJwtGetter>) => {
      setBpStationJwtGetterSpy(...args)
      return actual.setBpStationJwtGetter(...args)
    },
    getEmployeeByNfcId: vi.fn(async () => ({ id: 'emp-1', name: '山田太郎', face_approval_status: 'approved' })),
    getEmployeeByCode: vi.fn(async () => ({ id: 'emp-1', name: '山田太郎', face_approval_status: 'approved' })),
    punchTimecard: vi.fn(async () => {}),
    startMeasurement: vi.fn(async () => ({ id: 'measurement-1' })),
    updateMeasurement: vi.fn(async () => ({})),
    uploadBlowVideo: vi.fn(async () => 'https://example.com/blow.webm'),
    lookupCarInspection: vi.fn(async () => null),
  }
})

// 溜めてある顔認証の送り直しは本体のテスト (face-event-outbox.test.ts) で見る。ここでは initApi の後に始めることだけ
const startSeatMatchResend = vi.hoisted(() => vi.fn())
vi.mock('~/utils/face-event-outbox', async importOriginal => ({
  ...(await importOriginal<typeof import('~/utils/face-event-outbox')>()),
  startSeatMatchResend,
}))

vi.mock('~/utils/face-approval', () => ({
  checkFaceApproval: vi.fn(() => null),
}))

vi.mock('~/utils/video-store', () => ({
  saveVideo: vi.fn(async () => 'video-1'),
  markVideoUploaded: vi.fn(async () => {}),
  getPendingVideos: vi.fn(async () => []),
  cleanupOldVideos: vi.fn(async () => {}),
}))

// WebSerial 分岐は使わない (この回帰テストの関心はタッチ枠のスロット差し替えだけ)
vi.mock('~/utils/webserial', () => ({
  isWebSerialSupported: () => false,
}))

mockNuxtImport('useOfflineSync', () => () => ({
  isOnline: ref(true),
  pending: ref(0),
  isSyncing: ref(false),
  save: vi.fn(),
  syncQueue: vi.fn(),
}))

mockNuxtImport('useCamera', () => () => ({
  stream: ref(null),
  videoRef: ref(null),
  isActive: ref(false),
  start: vi.fn(async () => {}),
  stop: vi.fn(),
}))

mockNuxtImport('useVideoRecorder', () => () => ({
  isRecording: ref(false),
  startRecording: vi.fn(),
  stopRecording: vi.fn(async () => null),
}))

mockNuxtImport('useBleGateway', () => () => ({
  latestTemperature: ref(null),
  latestBloodPressure: ref(null),
}))

mockNuxtImport('useCoreS3Stage', () => () => ({
  syncStep: vi.fn(),
  sendResult: vi.fn(),
  sendMeasurementId: vi.fn(),
}))

// 本人確認前のアルコール測定の通知 (Refs ippoan/rust-alc-api#644、#287)。この回帰テストの
// 関心はタッチ枠だけなので、モーダルが出ない (latest: null) ようにしておく
mockNuxtImport('useStrayAlcohol', () => () => ({
  latest: ref(null),
}))

// NormalMeasurement (onEvent) と NfcStatus (isConnected/requestPort/...) の
// 両方から呼ばれるので、両方の形を 1 つのモックにまとめる
mockNuxtImport('useCoreS3Serial', () => () => ({
  onEvent: vi.fn(() => vi.fn()),
  isConnected: ref(false),
  requestPort: vi.fn(async () => true),
  startupProbe: vi.fn(async () => false),
  isStartupProbing: ref(false),
}))

// 拡張への鍵の受け渡しは本体のテスト (useCamHostToken.test.ts) で見る
mockNuxtImport('useCamHostToken', () => () => {})

// この PC のカメラ配信の拡張の状態 (≡「この拠点のカメラ」を出すか)。既定は担当カメラなし (拡張が無い端末と同じ)
const camExt = { status: ref<{ assigned: { id: string, name: string } | null } | null>(null) }
mockNuxtImport('useCamExtension', () => () => ({ status: camExt.status }))

// IC カードで測定を始める口 (`useHubTimecardPunch` の 2 つ目の引数) を捕まえる。実物はそのまま動かす
// (Refs ippoan/alc-app#436)
const hubPunch = vi.hoisted(() => ({
  startIc: null as null | ((employeeId: string, name: string, punchCardId: string | null) => Promise<boolean>),
  /** 読み取り機へ値を渡すか (`usePhoneNfcValue` の引数) */
  sendsValue: null as null | (() => boolean),
  phone: null as null | import('~/composables/useHubTimecardPunch').PhoneNfcScreen,
  paused: null as null | (() => boolean),
}))
mockNuxtImport('useHubTimecardPunch', original => (...args: Parameters<typeof original>) => {
  hubPunch.startIc = args[1]
  hubPunch.phone = args[2]
  hubPunch.paused = args[3] ?? null
  return original(...args)
})
/** つながっている読み取り機 (Vein Station) の名乗り。ふだんは無し */
const veinInfo = ref<{ caps: string[] } | null>(null)
mockNuxtImport('useVeinSerial', original => (...args: Parameters<typeof original>) => ({ ...original(...args), deviceInfo: veinInfo }))
mockNuxtImport('usePhoneNfcValue', original => (...args: Parameters<typeof original>) => {
  hubPunch.sendsValue = args[0]
  return original(...args)
})

mockNuxtImport('useNfcReader', () => () => ({
  isConnected: ref(false),
  error: ref<string | null>(null),
  readers: ref<string[]>([]),
  bridgeVersion: ref<string | null>(null),
  connect: vi.fn(),
  onRead: vi.fn(),
  onLicenseRead: vi.fn(),
}))

// 端末の名乗りで決着した機種 (Refs ippoan/alc-app#368)。既定は `null` (未確定) —
// 他の describe は URL だけで測定台を判定していた従来どおりの状態で回る
const arbiterState = {
  arbitratedDeviceKind: ref<'bp-station' | 'other' | null>(null),
}
mockNuxtImport('useSerialArbiter', () => () => ({
  isSupported: false,
  isArbitratedPort: () => false,
  arbitratedDeviceKind: readonly(arbiterState.arbitratedDeviceKind),
  register: vi.fn(),
  unregister: vi.fn(async () => {}),
  release: vi.fn(async () => {}),
  request: vi.fn(async () => ''),
  start: vi.fn(),
  requestPort: vi.fn(async () => false),
}))

// 血圧測定を可視タブに出すかの判定 (`useBpUiEnabled`)。実物は BLE gateway / 署名ボンド /
// 端末認証を読むので、ここでは状態だけ差し替える。既定は `unused` (= 従来どおりハンバーガーだけ)。
// `showBpUi` は実物と同じく `bpUiState === 'show'` から導く
const bpUi = { state: ref<'show' | 'unused' | 'checking' | 'unregistered' | 'unavailable'>('unused') }
mockNuxtImport('useBpUiEnabled', () => () => ({
  bpUiState: readonly(bpUi.state),
  showBpUi: computed(() => bpUi.state.value === 'show'),
}))

// 署名ボンドの読み口 (`useSignedBpBond`)。実物は module スコープに「試し終えたら true」を
// 持つので、ここでは差し替える。既定は「まだ試していない」(= 自動点呼を塞がない)
const signedBond = { probed: ref(false), bonded: ref<boolean | null>(null) }
mockNuxtImport('useSignedBpBond', () => () => ({
  signedBpBonded: readonly(signedBond.bonded),
  hasProbedBpBond: readonly(signedBond.probed),
}))

// Android 横画面 (トップのタブバーが縦画面と別の描画になる)。既定は縦
const landscape = { on: ref(false) }
mockNuxtImport('useAndroidLandscape', () => () => ({
  isAndroidLandscape: readonly(landscape.on),
}))

// 測定台の device JWT。実物は ATOM S3 へ `AUTH SIGNBP` を撃つので、呼ばれた回数だけ見る
const bpStationToken = { jwtCalls: 0 }
mockNuxtImport('useBpStationDeviceToken', () => () => ({
  getBpStationJwt: async () => {
    bpStationToken.jwtCalls += 1
    return 'bp-station.jwt'
  },
  lastError: ref<string | null>(null),
  lastFailureStage: ref<string | null>(null),
  lastFailureStatus: ref<number | null>(null),
  backoffUntil: ref(0),
}))

mockNuxtImport('useNfcBridgeUpdate', () => () => ({
  latestVersion: ref<string | null>(null),
  checkLatestVersion: vi.fn(async () => {}),
  isUpdateAvailable: vi.fn(() => false),
}))

mockNuxtImport('useKioskAccess', () => () => ({
  isCheckingKioskAccess: ref(false),
}))

// NormalMeasurement は below-card slot (本日の打刻履歴) を実際に描く必要があるため、
// 自動 shallow stub (named slot を描かない) ではなく手書きの stub に差し替える。
// TodayPunchHistory 側は自動 stub のまま — 「slot の中に出る」ことを DOM の入れ子で確かめる
const NormalMeasurementStub = {
  name: 'NormalMeasurement',
  template: '<div class="normal-measurement-stub"><slot name="below-card" /></div>',
}

function mountIndex(route: string, normalMeasurementStub: unknown = NormalMeasurementStub) {
  return mountSuspended(IndexPage, {
    route,
    shallow: true,
    global: { stubs: { ManagerAlarmBar: false, AppHamburgerMenu: false, ClientOnly: false, NormalMeasurement: normalMeasurementStub } },
  })
}

function roleButton(wrapper: VueWrapper, label: string) {
  const button = wrapper.findAll('button').find(b => b.text() === label)
  if (!button) throw new Error(`role tab not found: ${label}`)
  return button
}

async function clickRole(wrapper: VueWrapper, label: string) {
  await roleButton(wrapper, label).trigger('click')
  await nextTick()
}

/** メニューの項目。閉じている組の中も含め、組の見出しは含めない */
function menuLabels(w: VueWrapper) {
  const panel = w.find('.absolute.right-0')
  const items = flatMenuItems(w.findAllComponents(AppHamburgerMenu).find(m => m.props('open'))!.props('items') as MenuEntry[]).map(i => i.label)
  const others = panel.findAll('button:not([data-menu-group])').map(b => b.text()).filter(t => !items.includes(t))
  return [...others, ...items]
}

async function openMenuGroup(w: VueWrapper, label: string) {
  await w.findAll('[data-menu-group]').find(b => b.text() === label)!.trigger('click')
}

/** メニューの項目を押す。組に入っていれば、先に組を開く */
async function clickMenu(w: VueWrapper, label: string) {
  const button = () => w.find('.absolute.right-0').findAll('button').find(b => b.text() === label)
  if (!button()) {
    const items = w.findAllComponents(AppHamburgerMenu).find(m => m.props('open'))!.props('items') as MenuEntry[]
    const group = items.find(e => 'children' in e && e.children.some(c => c.label === label))!
    await openMenuGroup(w, group.label)
  }
  await button()!.trigger('click')
}

describe('pages/index — 警告デバイスの見張り', () => {
  let wrapper: VueWrapper | null = null

  beforeEach(() => {
    calls.length = 0
    enabled.value = true
    alarmState.isConnected.value = false
    alarmState.deviceState.value = null
    roomsState.isWatching.value = false
    roomsState.activeRooms.value = []
    roomsState.joinedRoomId.value = null
  })

  afterEach(async () => {
    // 「始めたか」は module スコープなので、次のテストへ持ち越さないよう設定 off で止めてから外す
    enabled.value = false
    await nextTick()
    wrapper?.unmount()
    wrapper = null
  })

  it('運行者タブ (?role=driver) で開いても、設定 on なら着信購読 → 接続の順に対で始まる', async () => {
    wrapper = await mountIndex('/?role=driver')
    expect(roleButton(wrapper, '運行者').classes()).toContain('bg-white')
    // 運行管理者タブのバーは出ていない = バーの mount を待たずに始まっている
    expect(wrapper.find('[data-testid="manager-alarm-bar"]').exists()).toBe(false)
    expect(calls).toEqual(['start', 'connect(0)'])
  })

  it('ロールタブを切り替えても切れず、運行管理者タブのバーは二重に始めない。設定 off で対で止まる', async () => {
    wrapper = await mountIndex('/?role=driver')
    expect(calls).toEqual(['start', 'connect(0)'])

    await clickRole(wrapper, '運行管理者')
    expect(wrapper.find('[data-testid="manager-alarm-bar"]').exists()).toBe(true)
    await clickRole(wrapper, 'システム管理者')
    expect(wrapper.find('[data-testid="manager-alarm-bar"]').exists()).toBe(false)
    await clickRole(wrapper, '運行者')
    expect(calls).toEqual(['start', 'connect(0)'])

    enabled.value = false
    await nextTick()
    expect(calls).toEqual(['start', 'connect(0)', 'disconnect', 'stop'])
  })

  it('設定 off の端末では運行者タブでも運行管理者タブでも何も始めない', async () => {
    enabled.value = false
    wrapper = await mountIndex('/?role=driver')
    expect(calls).toEqual([])

    await clickRole(wrapper, '運行管理者')
    expect(calls).toEqual([])
  })

  it('トップ画面を離れて戻っても (再 mount) 止めず、二重に始めない', async () => {
    const first = await mountIndex('/?role=driver')
    first.unmount()
    expect(calls).toEqual(['start', 'connect(0)'])

    wrapper = await mountIndex('/?role=manager')
    expect(calls).toEqual(['start', 'connect(0)'])
  })
})

describe('pages/index — 本日の打刻履歴 (TodayPunchHistory) を通常点呼のカードの下に出す (Refs ippoan/alc-app#238, ippoan/alc-app-s3#135)', () => {
  let wrapper: VueWrapper | null = null
  const originalUserAgent = navigator.userAgent

  afterEach(() => {
    Object.defineProperty(navigator, 'userAgent', { value: originalUserAgent, configurable: true })
    wrapper?.unmount()
    wrapper = null
  })

  it('★ 点呼受付の間だけログインを保ち、復元を試し終えるまで受け画面を出さない', async () => {
    deskLoginReady.value = false
    wrapper = await mountIndex('/?role=tenko_desk')
    const active = deskLogin.mock.lastCall![0] as () => boolean
    expect(active()).toBe(true)
    expect(wrapper.findComponent(TenkoDeskView).exists()).toBe(false)
    deskLoginReady.value = true
    await wrapper.vm.$nextTick()
    expect(wrapper.findComponent(TenkoDeskView).exists()).toBe(true)
    // ログインを保つ操作は、役割タブの右の小さなアイコン (点呼受付だけ)
    const icon = () => wrapper.find('[data-testid="role-tab-row"]').findComponent(TenkoDeskLogin)
    expect(icon().exists()).toBe(true)
    await clickRole(wrapper, '運行者')
    expect(active()).toBe(false)
    expect(icon().exists()).toBe(false)
  })

  it('★ スマホでログインは運行管理者の画面の間だけ働く (点呼受付の保つログインとは同時に動かない。Refs ippoan/alc-app#1228)', async () => {
    wrapper = await mountIndex('/?role=manager')
    const bt = btLogin.mock.lastCall![0] as () => boolean
    const desk = deskLogin.mock.lastCall![0] as () => boolean
    expect([bt(), desk()]).toEqual([true, false])
    await clickRole(wrapper, '点呼受付')
    expect([bt(), desk()]).toEqual([false, true])
    await clickRole(wrapper, '運行者')
    expect([bt(), desk()]).toEqual([false, false])
  })

  it.each([
    ['/?role=driver&tab=normal', 'kiosk'],
    ['/?role=driver&tab=tenko', 'kiosk'],
    ['/?role=driver&tab=remote', 'kiosk'],
    ['/?role=driver&tab=bp&station=bp', null],
    ['/?role=tenko_desk', 'seat'],
    ['/?role=manager', null],
  ])('★ 顔認証の先読み: %s は %s', async (route, expected) => {
    wrapper = await mountIndex(route)
    const [mode, busy] = facePreload.mock.lastCall!
    expect(mode()).toBe(expected)
    expect(busy()).toBe(false)
  })

  it('PC (Android/iPhone/iPad でない UA) では通常点呼の below-card slot に本日の打刻履歴を出す', async () => {
    Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', configurable: true })
    wrapper = await mountIndex('/?role=driver')
    const normalMeasurement = wrapper.find('.normal-measurement-stub')
    expect(normalMeasurement.exists()).toBe(true)
    expect(wrapper.findComponent(TodayPunchHistory).exists()).toBe(true)
    // 「顔登録」「メンテナンス」を画面最下部に保つため below-card slot に入れる設計
    // (Refs ippoan/alc-app#238) — 兄弟ではなく NormalMeasurement (stub) の**中**にあることを確かめる
    expect(normalMeasurement.findComponent(TodayPunchHistory).exists()).toBe(true)
    // #248 のラッパー div はもう無い — NormalMeasurement 自身の class に flex-1 min-h-0 が付く
    // (他の driverSubTab 兄弟 (TenkoKiosk 等) と同じパターンに戻した)
    expect(normalMeasurement.classes()).toContain('flex-1')
    expect(normalMeasurement.classes()).toContain('min-h-0')
  })

  it('タブレット (Android UA) でも本日の打刻履歴を出す — タイムカードタブ廃止で打刻の口がここだけになるため (Refs ippoan/alc-app-s3#135)', async () => {
    Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (Linux; Android 14)', configurable: true })
    wrapper = await mountIndex('/?role=driver')
    expect(wrapper.findComponent(NormalMeasurement).exists()).toBe(true)
    expect(wrapper.findComponent(TodayPunchHistory).exists()).toBe(true)
  })

  it('通常点呼タブ以外 (点呼) では PC でも本日の打刻履歴を出さない', async () => {
    Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', configurable: true })
    wrapper = await mountIndex('/?role=driver&tab=tenko')
    expect(wrapper.findComponent(TodayPunchHistory).exists()).toBe(false)
  })
})

describe('pages/index — 血圧測定タブ (Refs ippoan/alc-app-s3#135)', () => {
  let wrapper: VueWrapper | null = null

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
  })

  /** 血圧端末の manifest。start_url を実物から読み、インストール後の起動を再現する */
  function bpManifest() {
    return JSON.parse(
      readFileSync(resolve(import.meta.dirname!, '../../public/manifest-bp.webmanifest'), 'utf-8'),
    )
  }

  it('(manifest) 血圧端末の manifest で開くと血圧測定タブが出る', async () => {
    wrapper = await mountIndex(bpManifest().start_url)
    expect(wrapper.findComponent(BloodPressureMeasurement).exists()).toBe(true)
    // 通常点呼のカードは出ない — 血圧しか測らない端末
    expect(wrapper.find('.normal-measurement-stub').exists()).toBe(false)
  })

  it('運行者の既定のタブ (?role=driver) では血圧測定タブは出ない', async () => {
    wrapper = await mountIndex('/?role=driver')
    expect(wrapper.findComponent(BloodPressureMeasurement).exists()).toBe(false)
    expect(wrapper.find('.normal-measurement-stub').exists()).toBe(true)
  })

  it('ハンバーガーメニューから血圧測定タブへ移れる', async () => {
    wrapper = await mountIndex('/?role=driver')
    // ハンバーガー (3 本線のアイコン) を開く
    const hamburger = wrapper.findAll('button').find(b => b.html().includes('M4 6h16M4 12h16M4 18h16'))
    expect(hamburger).toBeTruthy()
    await hamburger!.trigger('click')
    await nextTick()

    const item = wrapper.findAll('button').find(b => b.text() === '血圧測定')
    expect(item).toBeTruthy()
    await item!.trigger('click')
    await nextTick()
    expect(wrapper.findComponent(BloodPressureMeasurement).exists()).toBe(true)
  })

  it('通常端末がハンバーガーで血圧測定タブを選んでからリロードしても (?tab=bp のみ、station 無し) 点呼まわりの部品は消えない (Refs ippoan/alc-app#353、裏取りで発覚)', async () => {
    // URL 同期が書く `?tab=bp` はどの端末でも起きる。`station` が無ければ測定台とは判定しない
    wrapper = await mountIndex('/?role=driver&tab=bp')
    expect(wrapper.findAll('button').some(b => b.text() === '運行管理者')).toBe(true)
    expect(wrapper.findAll('button').some(b => b.text() === '通常点呼')).toBe(true)
    expect(wrapper.findAll('button').some(b => b.text() === '自動点呼')).toBe(true)
    expect(wrapper.findAll('button').some(b => b.text() === '遠隔点呼')).toBe(true)
    expect(wrapper.findAll('button').some(b => b.html().includes('M4 6h16M4 12h16M4 18h16'))).toBe(true)
    expect(wrapper.findComponent(DeviceUnregisteredBanner).exists()).toBe(true)
    expect(wrapper.findComponent(ScreenShareSender).exists()).toBe(true)
    expect(wrapper.findComponent(FirmwareOtaHost).exists()).toBe(true)
    expect(wrapper.findComponent(MeasurementLog).exists()).toBe(true)
    // tab=bp のとおり血圧測定タブ自体は出る (通常端末の1タブとして)
    expect(wrapper.findComponent(BloodPressureMeasurement).exists()).toBe(true)
  })

  it('測定台 (?station=bp) のときだけ測定台の device JWT getter を initApi に渡す (Refs ippoan/alc-app#353)', async () => {
    // `scope: 'bp-station'` を付けた 4 本は**点呼と共用**なので、通常端末にこの getter を
    // 渡すと ATOM S3 の無い端末で点呼の口が落ちる。渡すのは測定台として開いた画面だけ
    initApiSpy.mockClear()
    wrapper = await mountIndex('/?role=driver&tab=bp')
    expect(initApiSpy).toHaveBeenCalledTimes(1)
    expect(initApiSpy.mock.calls[0]![6]).toBeUndefined()
    wrapper.unmount()

    initApiSpy.mockClear()
    wrapper = await mountIndex(bpManifest().start_url)
    expect(initApiSpy).toHaveBeenCalledTimes(1)
    expect(typeof initApiSpy.mock.calls[0]![6]).toBe('function')
  })

  it('(manifest) 血圧端末の manifest (?tab=bp&station=bp) で開いても、点呼まわりの部品を出す (Refs ippoan/alc-app#353)', async () => {
    // 詰まったときに人が自力で抜けられるように nav を残す。以前は測定台だけ nav を隠していたが、
    // デバイス設定への道も一緒に消え、「血圧計が見つかりません」で止まると押せるものが何も無かった
    wrapper = await mountIndex(bpManifest().start_url)
    // ロールタブ (運行者/運行管理者/システム管理者/汎用管理)
    expect(wrapper.findAll('button').some(b => b.text() === '運行管理者')).toBe(true)
    // 端末未登録バナー
    expect(wrapper.findComponent(DeviceUnregisteredBanner).exists()).toBe(true)
    // 点呼サブタブ (通常点呼/自動点呼/遠隔点呼)
    expect(wrapper.findAll('button').some(b => b.text() === '通常点呼')).toBe(true)
    expect(wrapper.findAll('button').some(b => b.text() === '自動点呼')).toBe(true)
    expect(wrapper.findAll('button').some(b => b.text() === '遠隔点呼')).toBe(true)
    // ハンバーガーメニュー (3 本線アイコン) — ここからデバイス設定 (USB 許可) へ入れる
    expect(wrapper.findAll('button').some(b => b.html().includes('M4 6h16M4 12h16M4 18h16'))).toBe(true)
    // 画面共有・測定ログ
    expect(wrapper.findComponent(ScreenShareSender).exists()).toBe(true)
    expect(wrapper.findComponent(FirmwareOtaHost).exists()).toBe(true)
    expect(wrapper.findComponent(MeasurementLog).exists()).toBe(true)
    // 血圧測定は start_url の tab=bp のとおり出る。1 つだけ (測定台専用の別描画は無い)
    expect(wrapper.findAllComponents(BloodPressureMeasurement)).toHaveLength(1)
  })

  it('測定台 (?station=bp) でもハンバーガーからデバイス設定へ辿り着ける (行き止まりにならない) (Refs ippoan/alc-app#353)', async () => {
    wrapper = await mountIndex(bpManifest().start_url)
    const hamburger = wrapper.findAll('button').find(b => b.html().includes('M4 6h16M4 12h16M4 18h16'))
    expect(hamburger).toBeTruthy()
    await hamburger!.trigger('click')
    await nextTick()

    const item = wrapper.findAll('button').find(b => b.text() === 'デバイス設定')
    expect(item).toBeTruthy()
    await item!.trigger('click')
    await nextTick()
    expect(wrapper.findComponent(DeviceSettings).exists()).toBe(true)
    // 血圧測定タブは切り替わって消える
    expect(wrapper.findComponent(BloodPressureMeasurement).exists()).toBe(false)
  })
})

describe('pages/index — 血圧測定を可視タブに出す (Refs ippoan/alc-app#373)', () => {
  // 血圧しか測らない端末が、測りに行くたびにハンバーガーを開かされていた。`bpUiState === 'show'`
  // (BloodPressureMeasurement が中身を出せる状態と同じ述語) の端末では可視タブへ、
  // それ以外は従来どおりハンバーガーへ。**2 か所に同じ導線を出さない** (排他)

  let wrapper: VueWrapper | null = null
  const HAMBURGER = 'M4 6h16M4 12h16M4 18h16'

  beforeEach(() => {
    bpUi.state.value = 'unused'
    landscape.on.value = false
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    bpUi.state.value = 'unused'
    landscape.on.value = false
  })

  /** 可視のサブタブ (縦: 青いタブ行 / 横: トップのタブバー) の文言 */
  function visibleTabLabels(w: VueWrapper) {
    const row = w.find(landscape.on.value ? '.border-b.bg-gray-50' : '.bg-blue-100')
    return row.findAll('button').map(b => b.text()).filter(t => ['通常点呼', '自動点呼', '遠隔点呼', '血圧測定'].includes(t))
  }

  function hamburgerButton(w: VueWrapper) {
    const b = w.findAll('button').find(x => x.html().includes(HAMBURGER))
    if (!b) throw new Error('hamburger not found')
    return b
  }

  /** ハンバーガーを開いて、メニュー内のタブ (デモ・設定・血圧) の文言を返す */
  async function menuTabLabels(w: VueWrapper) {
    await hamburgerButton(w).trigger('click')
    await nextTick()
    return menuLabels(w).filter(t => ['自動点呼デモ', '遠隔点呼デモ', 'デバイス設定', '血圧測定'].includes(t))
  }

  describe.each([
    { name: '縦画面', isLandscape: false },
    { name: 'Android 横画面', isLandscape: true },
  ])('$name', ({ isLandscape }) => {
    beforeEach(() => { landscape.on.value = isLandscape })

    it('bpUiState が show なら可視タブに「血圧測定」が出て、ハンバーガーには出ない', async () => {
      bpUi.state.value = 'show'
      wrapper = await mountIndex('/?role=driver')

      expect(visibleTabLabels(wrapper)).toEqual(['通常点呼', '自動点呼', '遠隔点呼', '血圧測定'])
      // 排他: 同じ導線が 2 か所に出ない。デモ・設定は従来どおり残る
      expect(await menuTabLabels(wrapper)).toEqual(['自動点呼デモ', '遠隔点呼デモ', 'デバイス設定'])
    })

    it.each(['unused', 'checking'] as const)('bpUiState が %s なら可視タブには出ず、ハンバーガーにだけ出る', async (state) => {
      bpUi.state.value = state
      wrapper = await mountIndex('/?role=driver')

      expect(visibleTabLabels(wrapper)).toEqual(['通常点呼', '自動点呼', '遠隔点呼'])
      expect(await menuTabLabels(wrapper)).toEqual(['血圧測定', '自動点呼デモ', '遠隔点呼デモ', 'デバイス設定'])
    })

    it('可視の「血圧測定」を選ぶと血圧測定が開き、ハンバーガーのアイコンは点灯しない (選択中に見えない)', async () => {
      bpUi.state.value = 'show'
      wrapper = await mountIndex('/?role=driver')
      const litClass = 'bg-blue-600'
      expect(hamburgerButton(wrapper).classes()).not.toContain(litClass)

      const tab = wrapper.findAll('button').find(b => b.text() === '血圧測定')
      await tab!.trigger('click')
      await nextTick()

      expect(wrapper.findComponent(BloodPressureMeasurement).exists()).toBe(true)
      expect(hamburgerButton(wrapper).classes()).not.toContain(litClass)
    })

    it('ハンバーガー側の血圧測定 (show でない端末) を選ぶと、従来どおりアイコンが点灯する', async () => {
      bpUi.state.value = 'unused'
      wrapper = await mountIndex('/?role=driver')
      await menuTabLabels(wrapper)
      const item = wrapper.find('.absolute.right-0').findAll('button').find(b => b.text() === '血圧測定')
      await item!.trigger('click')
      await nextTick()

      expect(wrapper.findComponent(BloodPressureMeasurement).exists()).toBe(true)
      expect(hamburgerButton(wrapper).classes()).toContain('bg-blue-600')
    })
  })

  it('血圧を選んだまま show でなくなっても、導線はハンバーガーに移るだけで消えない (行き止まりにならない)', async () => {
    bpUi.state.value = 'show'
    wrapper = await mountIndex('/?role=driver&tab=bp')
    expect(visibleTabLabels(wrapper)).toContain('血圧測定')

    bpUi.state.value = 'unavailable'
    await nextTick()

    expect(visibleTabLabels(wrapper)).toEqual(['通常点呼', '自動点呼', '遠隔点呼'])
    expect(await menuTabLabels(wrapper)).toContain('血圧測定')
  })

  // 判定待ち (`checking`) は probe が決着するまで最大 8 秒続く。測定台は `?station=bp` 無しで
  // 開くと必ずここを通り、画面は「血圧測定」なのにタブ行に無く、選択中の印がハンバーガーに付いた
  // (Refs ippoan/alc-app#376)。**`bp` だけの規則** — 他のタブはメニュー側に留まる
  describe('判定待ち (checking) のあいだ (Refs ippoan/alc-app#376)', () => {
    it('血圧測定の画面を開いているなら、可視タブに「血圧測定」が出て、ハンバーガーには出ない', async () => {
      bpUi.state.value = 'checking'
      wrapper = await mountIndex('/?role=driver&tab=bp')

      expect(wrapper.findComponent(BloodPressureMeasurement).exists()).toBe(true)
      expect(visibleTabLabels(wrapper)).toEqual(['通常点呼', '自動点呼', '遠隔点呼', '血圧測定'])
      // 排他: 同じ導線が 2 か所に出ない。選択中の印もハンバーガーには付かない
      expect(hamburgerButton(wrapper).classes()).not.toContain('bg-blue-600')
      expect(await menuTabLabels(wrapper)).toEqual(['自動点呼デモ', '遠隔点呼デモ', 'デバイス設定'])
    })

    it('血圧測定の画面に居なければ、従来どおり可視タブには出ず、ハンバーガーにだけ出る', async () => {
      bpUi.state.value = 'checking'
      wrapper = await mountIndex('/?role=driver')

      expect(wrapper.findComponent(BloodPressureMeasurement).exists()).toBe(false)
      expect(visibleTabLabels(wrapper)).toEqual(['通常点呼', '自動点呼', '遠隔点呼'])
      expect(await menuTabLabels(wrapper)).toEqual(['血圧測定', '自動点呼デモ', '遠隔点呼デモ', 'デバイス設定'])
    })
  })
})

describe('pages/index — 測定台かどうかを端末の名乗りで決める (Refs ippoan/alc-app#368)', () => {
  // 「測定台はこの長い URL で開いてください」を配る運用をやめるのが目的。端末は
  // `DEVICE bp-station` と自分で名乗っているので、ハンバーガーの「血圧測定」から入った
  // 画面 (= `?station=bp` 無し) でも測定台として動く。ここで固定するのは 4 つ:
  //
  //   1. `station` 無しの URL でも、名乗りで決着したら測定台の鍵を使う
  //   2. **未確定のあいだは入れない** (キオスクへ倒れない = 点呼 4 本を落とさない)
  //   3. CoreS3 キオスク (`other`) では入れない
  //   4. `?station=bp` 付きの既存 URL は従来どおり起動時から測定台 (名乗りが other なら外す)

  let wrapper: VueWrapper | null = null

  beforeEach(() => {
    arbiterState.arbitratedDeviceKind.value = null
    bpStationToken.jwtCalls = 0
    initApiSpy.mockClear()
    setBpStationJwtGetterSpy.mockClear()
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    arbiterState.arbitratedDeviceKind.value = null
  })

  it('★ ?station=bp の無い URL (/?role=driver&tab=bp) でも、ATOM S3 が名乗れば測定台の鍵を使う', async () => {
    wrapper = await mountIndex('/?role=driver&tab=bp')
    // 起動時は未確定 — initApi にも渡さず、後入れもしない
    expect(initApiSpy.mock.calls[0]![6]).toBeUndefined()
    expect(setBpStationJwtGetterSpy).not.toHaveBeenCalled()

    // 数秒後、ATOM S3 が `DEVICE bp-station` と名乗って決着する
    arbiterState.arbitratedDeviceKind.value = 'bp-station'
    await nextTick()

    expect(setBpStationJwtGetterSpy).toHaveBeenCalledTimes(1)
    expect(typeof setBpStationJwtGetterSpy.mock.calls[0]![0]).toBe('function')
    // 入れた getter は測定台の device JWT (ATOM S3 の署名) を返すものであること
    await expect(setBpStationJwtGetterSpy.mock.calls[0]![0]()).resolves.toBe('bp-station.jwt')
    // 決着した時点で 1 本取りに行く (ボンド状態が来ないと血圧の画面が checking のまま止まる)
    expect(bpStationToken.jwtCalls).toBeGreaterThan(0)
  })

  it('★ ハンバーガーの「血圧測定」から入った画面 (URL に印が無い) でも測定台になる', async () => {
    wrapper = await mountIndex('/?role=driver')
    const hamburger = wrapper.findAll('button').find(b => b.html().includes('M4 6h16M4 12h16M4 18h16'))
    await hamburger!.trigger('click')
    await nextTick()
    const item = wrapper.findAll('button').find(b => b.text() === '血圧測定')
    await item!.trigger('click')
    await nextTick()
    expect(wrapper.findComponent(BloodPressureMeasurement).exists()).toBe(true)

    arbiterState.arbitratedDeviceKind.value = 'bp-station'
    await nextTick()
    expect(setBpStationJwtGetterSpy).toHaveBeenCalledTimes(1)
  })

  it('★ 未確定のあいだは測定台の getter を入れない (probe する前にキオスク扱いへ倒さない)', async () => {
    wrapper = await mountIndex('/?role=driver&tab=bp')
    await nextTick()

    // getter が入っていない = `scope: 'bp-station'` の 4 本は従来どおりキオスクの鍵へ素通り。
    // 未確定で入れると fail-closed (#337) がそのまま効いて点呼 4 本が全部落ちる
    expect(setBpStationJwtGetterSpy).not.toHaveBeenCalled()
    expect(initApiSpy.mock.calls[0]![6]).toBeUndefined()
    expect(bpStationToken.jwtCalls).toBe(0)
  })

  it('★ CoreS3 キオスク (other と決着) では測定台の getter を入れない (キオスクは不変)', async () => {
    wrapper = await mountIndex('/?role=driver&tab=bp')
    arbiterState.arbitratedDeviceKind.value = 'other'
    await nextTick()

    expect(setBpStationJwtGetterSpy).not.toHaveBeenCalled()
    expect(bpStationToken.jwtCalls).toBe(0)
  })

  it('?station=bp 付きの既存 URL は従来どおり — 名乗りを待たずに起動時から測定台', async () => {
    wrapper = await mountIndex('/?role=driver&tab=bp&station=bp')

    // initApi に渡す経路は変えていない (既存 URL は 1 ミリも変わらない)
    expect(typeof initApiSpy.mock.calls[0]![6]).toBe('function')
    // 名乗りが `null` (未確定) のままでも測定台として起動している
    expect(arbiterState.arbitratedDeviceKind.value).toBeNull()
    expect(setBpStationJwtGetterSpy).toHaveBeenCalledTimes(1)
    expect(bpStationToken.jwtCalls).toBeGreaterThan(0)
  })

  it('★ ?station=bp (「血圧測定」の PWA) でも、名乗りが Vein Station 等 (other) なら測定台の getter を外す', async () => {
    // Vein Station だけ挿した PC で「血圧測定」の PWA を開くと、居ない ATOM S3 の鍵を求めて
    // 保存が no-bp-station で落ち続けていた (2026-10-30 実測)。外せばその端末の鍵で送る
    wrapper = await mountIndex('/?role=driver&tab=bp&station=bp')
    expect(setBpStationJwtGetterSpy).toHaveBeenCalledTimes(1)

    arbiterState.arbitratedDeviceKind.value = 'other'
    await nextTick()

    expect(setBpStationJwtGetterSpy).toHaveBeenCalledTimes(2)
    expect(setBpStationJwtGetterSpy.mock.calls[1]![0]).toBeNull()
  })

  it('★ 名乗りで測定台になっても URL には station=bp を焼き付けない', async () => {
    // 焼き付けると、ATOM S3 を抜いたあとのリロードで「測定台として開いた」と名乗り続け、
    // ATOM S3 の無い端末で点呼と共用の 4 本が落ちる
    const replaceState = vi.spyOn(window.history, 'replaceState').mockImplementation(() => {})
    try {
      wrapper = await mountIndex('/?role=driver')
      arbiterState.arbitratedDeviceKind.value = 'bp-station'
      await nextTick()

      const hamburger = wrapper.findAll('button').find(b => b.html().includes('M4 6h16M4 12h16M4 18h16'))
      await hamburger!.trigger('click')
      await nextTick()
      const item = wrapper.findAll('button').find(b => b.text() === '血圧測定')
      await item!.trigger('click')
      await nextTick()

      expect(replaceState).toHaveBeenCalled()
      for (const call of replaceState.mock.calls) {
        expect(String(call[2])).not.toContain('station')
      }
    }
    finally {
      replaceState.mockRestore()
    }
  })

  it('?station=bp 付きの URL では従来どおり station を引き継ぐ (印が消えない)', async () => {
    const replaceState = vi.spyOn(window.history, 'replaceState').mockImplementation(() => {})
    try {
      wrapper = await mountIndex('/?role=driver&tab=bp&station=bp')
      await clickRole(wrapper, '運行管理者')

      expect(String(replaceState.mock.calls.at(-1)![2])).toContain('station=bp')
    }
    finally {
      replaceState.mockRestore()
    }
  })
})

describe('pages/index — IC カードからアルコールチェックへ (Refs ippoan/rust-alc-api#644)', () => {
  let wrapper: VueWrapper | null = null

  // NormalMeasurement は「待機中か」と「社員を指定して始める入口」を defineExpose する。
  // index はその 2 つだけを使うので、stub も同じ 2 つを expose する
  const startForEmployeeMock = vi.fn(async () => true)
  const NormalMeasurementExposeStub = defineComponent({
    name: 'NormalMeasurement',
    setup(_props, { expose }) {
      expose({ isIdle: true, startForEmployee: startForEmployeeMock })
    },
    template: '<div class="normal-measurement-stub"><slot name="below-card" /></div>',
  })

  beforeEach(() => {
    startForEmployeeMock.mockClear()
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
  })

  it('★★ 機体で読んだ IC カードは、打刻するカードを付けて測定を始める (Refs ippoan/alc-app#436)', async () => {
    wrapper = await mountIndex('/?role=driver', NormalMeasurementExposeStub)

    expect(await hubPunch.startIc!('emp-1', '山田太郎', 'CARD-1', 'felica_idm')).toBe(true)
    expect(startForEmployeeMock).toHaveBeenCalledWith('emp-1', '山田太郎', 'CARD-1', 'felica_idm')

    startForEmployeeMock.mockResolvedValueOnce(false)
    expect(await hubPunch.startIc!('emp-1', '山田太郎', null)).toBe(false)
    expect(startForEmployeeMock).toHaveBeenLastCalledWith('emp-1', '山田太郎', null, undefined)
  })

  it('★ 携帯をかざして点呼: 設定と通常点呼の段を受け口へ渡し、別の入口の合図を返す (Refs ippoan/alc-app#1250)', async () => {
    const started = { punch: vi.fn(), abort: vi.fn() }
    const startForPhone = vi.fn(async () => started)
    const showPhoneNotice = vi.fn()
    const onHubRead = vi.fn()
    wrapper = await mountIndex('/?role=driver', defineComponent({
      name: 'NormalMeasurement',
      emits: ['identify'],
      setup(_props, { expose }) {
        expose({ isIdle: true, startForEmployee: startForEmployeeMock, phoneNfcReady: true, startForPhone, showPhoneNotice, onHubRead })
      },
      template: '<div />',
    }))
    const phone = hubPunch.phone!
    // 携帯に聞ける読み取り機が無ければ、設定がオン (既定) でも検算せず、値も渡さない
    expect(phone.enabled()).toBe(false)
    expect(hubPunch.sendsValue!()).toBe(false)
    veinInfo.value = { caps: ['HCE'] }
    expect(phone.enabled()).toBe(true)
    expect(hubPunch.sendsValue!()).toBe(true)
    expect(phone.ready()).toBe(true)
    phone.onRead()
    expect(onHubRead).toHaveBeenCalledTimes(1)
    const person = { employee_id: 'emp-1', name: '山田太郎', nfc_id: null, handle: 'h1' }
    expect(await phone.start(person)).toBe(started)
    phone.notice('案内')
    expect(showPhoneNotice).toHaveBeenCalledWith('案内')
    wrapper.findComponent({ name: 'NormalMeasurement' }).vm.$emit('identify')
    wrapper.unmount()

    wrapper = await mountIndex('/?role=driver&tab=tenko', NormalMeasurementExposeStub)
    // ほかのタブでは値を渡さない
    expect(hubPunch.sendsValue!()).toBe(false)
    veinInfo.value = null
    const other = hubPunch.phone!
    expect(other.ready()).toBe(false)
    other.onRead()
    other.notice('案内')
    expect(await other.start(person)).toBeNull()
  })

  it('★ 通常点呼のタブが無いとき (点呼) は、IC カードで測定を始められない (false)', async () => {
    wrapper = await mountIndex('/?role=driver&tab=tenko', NormalMeasurementExposeStub)

    expect(await hubPunch.startIc!('emp-1', '山田太郎', 'CARD-1')).toBe(false)
    expect(startForEmployeeMock).not.toHaveBeenCalled()
  })
})

describe('pages/index — 別の端末の打刻には反応しない (他の営業所の端末でボタンが出ていた)', () => {
  let wrapper: VueWrapper | null = null

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
  })

  /**
   * 打刻の一覧はテナント全体なので、そこから案内を出すと他の営業所の端末でかざしたカードでも
   * この端末が反応する。`NormalMeasurement` / `NfcStatus` を実物のまま繋ぎ、一覧が引き直されても
   * タッチ枠は「NFC カードをタッチしてください」のままであることを踏む
   */
  it('★ 打刻の一覧に別の端末の IC 打刻が載っても、タッチ枠に案内のボタンを出さない', async () => {
    wrapper = await mountSuspended(IndexPage, {
      route: '/?role=driver',
      shallow: true,
      global: {
        stubs: {
          ManagerAlarmBar: false,
          AppHamburgerMenu: false,
          ClientOnly: false,
          NormalMeasurement: false,
          NfcStatus: false,
        },
      },
    })

    wrapper.findComponent(TodayPunchHistory).vm.$emit('latest', {
      id: 'punch-1',
      employeeId: 'emp-1',
      name: '山田太郎',
      cardKind: 'other',
      punchedAt: new Date().toISOString(),
    })
    await nextTick()
    await nextTick()

    expect(wrapper.find('[data-testid="ic-punch-alcohol"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('山田太郎')
    expect(wrapper.findComponent({ name: 'NfcStatus' }).text()).toContain('NFC カードをタッチしてください')
  })
})

describe('pages/index — dev端末の記録 (Refs ippoan/alc-app#387)', () => {
  // dev端末 (開発用の鍵) の記録を見る項目は、**キオスクの鍵に dev の印がある端末にだけ**
  // ハンバーガーへ出す。選んでも可視タブ側へは移らない (移るのは血圧タブだけの規則)

  let wrapper: VueWrapper | null = null
  const HAMBURGER = 'M4 6h16M4 12h16M4 18h16'
  const LABEL = '開発用の記録'

  beforeEach(() => {
    bpUi.state.value = 'unused'
    landscape.on.value = false
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    clearDevDeviceMark('kiosk')
    noteDeviceToken('manager-device', null)
    localStorage.clear()
    landscape.on.value = false
  })

  function hamburgerButton(w: VueWrapper) {
    const b = w.findAll('button').find(x => x.html().includes(HAMBURGER))
    if (!b) throw new Error('hamburger not found')
    return b
  }

  /** ハンバーガーを開閉する */
  async function toggleMenu(w: VueWrapper) {
    await hamburgerButton(w).trigger('click')
    await nextTick()
  }

  function visibleTabLabels(w: VueWrapper) {
    const row = w.find(landscape.on.value ? '.border-b.bg-gray-50' : '.bg-blue-100')
    return row.findAll('button').map(b => b.text())
  }

  describe.each([
    { name: '縦画面', isLandscape: false },
    { name: 'Android 横画面', isLandscape: true },
  ])('$name', ({ isLandscape }) => {
    beforeEach(() => { landscape.on.value = isLandscape })

    it('dev の印が無い端末ではメニューに項目が出ない', async () => {
      wrapper = await mountIndex('/?role=driver')
      await toggleMenu(wrapper)
      expect(menuLabels(wrapper)).not.toContain(LABEL)
      expect(menuLabels(wrapper)).toContain('デバイス設定')
    })

    it('dev でない端末のトークンが取れている端末でも出ない', async () => {
      noteDeviceToken('kiosk', plainDeviceJwt())
      wrapper = await mountIndex('/?role=driver')
      await toggleMenu(wrapper)
      expect(menuLabels(wrapper)).not.toContain(LABEL)
    })

    it('★ dev の印がある端末ではメニューに出て、選ぶと開く (可視タブ側へは移らない)', async () => {
      noteDeviceToken('kiosk', devDeviceJwt())
      wrapper = await mountIndex('/?role=driver')
      expect(visibleTabLabels(wrapper)).not.toContain(LABEL)

      await toggleMenu(wrapper)
      await clickMenu(wrapper, LABEL)
      await nextTick()

      expect(wrapper.findComponent(DevDeviceRecords).exists()).toBe(true)
      expect(wrapper.find('.normal-measurement-stub').exists()).toBe(false)
      // 選んだあとも可視タブには出ず、ハンバーガーが点灯する (= メニュー側に居る)
      expect(visibleTabLabels(wrapper)).not.toContain(LABEL)
      expect(hamburgerButton(wrapper).classes()).toContain('bg-blue-600')
    })
  })

  it('見るのはキオスクの鍵の印だけ (運行管理者席の鍵が dev でも出ない)', async () => {
    noteDeviceToken('manager-device', devDeviceJwt())
    wrapper = await mountIndex('/?role=driver')
    await toggleMenu(wrapper)
    expect(menuLabels(wrapper)).not.toContain(LABEL)
  })

  it('起動後に dev の鍵でトークンが取れた端末でも、メニューを開き直せば出る', async () => {
    wrapper = await mountIndex('/?role=driver')
    await toggleMenu(wrapper)
    expect(menuLabels(wrapper)).not.toContain(LABEL)
    await toggleMenu(wrapper) // 閉じる

    noteDeviceToken('kiosk', devDeviceJwt())
    await toggleMenu(wrapper)
    expect(menuLabels(wrapper)).toContain(LABEL)
  })

  it('★ dev の印がある端末は ?tab=dev_records で開ける', async () => {
    noteDeviceToken('kiosk', devDeviceJwt())
    wrapper = await mountIndex('/?role=driver&tab=dev_records')
    expect(wrapper.findComponent(DevDeviceRecords).exists()).toBe(true)
    expect(wrapper.find('.normal-measurement-stub').exists()).toBe(false)
  })

  it('dev の印が無い端末が ?tab=dev_records で開いても通常点呼になる', async () => {
    wrapper = await mountIndex('/?role=driver&tab=dev_records')
    expect(wrapper.findComponent(DevDeviceRecords).exists()).toBe(false)
    expect(wrapper.find('.normal-measurement-stub').exists()).toBe(true)
  })

  it('★ 機体を抜いて印が下りたら、開発用の記録の画面から通常点呼へ戻る', async () => {
    noteDeviceToken('kiosk', devDeviceJwt())
    wrapper = await mountIndex('/?role=driver&tab=dev_records')
    expect(wrapper.findComponent(DevDeviceRecords).exists()).toBe(true)

    // 起動時の点検 (app.vue) は memory の印だけ下ろし、DEV_DEVICE_MARK_EVENT が出る
    noteDeviceToken('kiosk', null)
    await nextTick()

    expect(wrapper.findComponent(DevDeviceRecords).exists()).toBe(false)
    expect(wrapper.find('.normal-measurement-stub').exists()).toBe(true)
  })

  it('画面から印を外すと、項目が消えて通常点呼へ戻る', async () => {
    noteDeviceToken('kiosk', devDeviceJwt())
    wrapper = await mountIndex('/?role=driver&tab=dev_records')

    // DevDeviceRecords は印を消してから cleared を上げる
    clearDevDeviceMark('kiosk')
    wrapper.findComponent(DevDeviceRecords).vm.$emit('cleared')
    await nextTick()

    expect(isDevDevice('kiosk')).toBe(false)
    expect(wrapper.findComponent(DevDeviceRecords).exists()).toBe(false)
    expect(wrapper.find('.normal-measurement-stub').exists()).toBe(true)
    await toggleMenu(wrapper)
    expect(menuLabels(wrapper)).not.toContain(LABEL)
  })
})

describe('pages/index — 指静脈の確認タブ (Refs ippoan/alc-app#436)', () => {
  // 普段の画面の自動照合と取り合わずに試験コマンドを打つ専用タブ。dev の印がある端末だけ。
  // このタブには BloodPressureMeasurement / TenkoKiosk を出さない

  let wrapper: VueWrapper | null = null
  const HAMBURGER = 'M4 6h16M4 12h16M4 18h16'
  const LABEL = '指静脈の確認'

  beforeEach(() => {
    bpUi.state.value = 'unused'
    landscape.on.value = false
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    clearDevDeviceMark('kiosk')
    noteDeviceToken('manager-device', null)
    localStorage.clear()
    landscape.on.value = false
  })

  async function toggleMenu(w: VueWrapper) {
    const b = w.findAll('button').find(x => x.html().includes(HAMBURGER))
    if (!b) throw new Error('hamburger not found')
    await b.trigger('click')
    await nextTick()
  }

  it('dev の印が無い端末ではメニューに出ない', async () => {
    wrapper = await mountIndex('/?role=driver')
    await toggleMenu(wrapper)
    expect(menuLabels(wrapper)).not.toContain(LABEL)
  })

  it('★ dev の印がある端末ではメニューに出て、選ぶとパネルだけが開く (血圧測定・キオスクは出ない)', async () => {
    noteDeviceToken('kiosk', devDeviceJwt())
    wrapper = await mountIndex('/?role=driver')
    await toggleMenu(wrapper)
    const labels = menuLabels(wrapper)
    expect(labels.indexOf('開発用の記録')).toBeLessThan(labels.indexOf(LABEL))
    await clickMenu(wrapper, LABEL)
    await nextTick()

    expect(wrapper.findComponent(VeinTestPanel).exists()).toBe(true)
    expect(wrapper.findComponent(BloodPressureMeasurement).exists()).toBe(false)
    expect(wrapper.findComponent(TenkoKiosk).exists()).toBe(false)
    expect(wrapper.find('.normal-measurement-stub').exists()).toBe(false)
  })

  it('★ dev の印がある端末は ?tab=vein_test で開ける', async () => {
    noteDeviceToken('kiosk', devDeviceJwt())
    wrapper = await mountIndex('/?role=driver&tab=vein_test')
    expect(wrapper.findComponent(VeinTestPanel).exists()).toBe(true)
  })

  it('dev の印が無い端末が ?tab=vein_test で開いても通常点呼になる', async () => {
    wrapper = await mountIndex('/?role=driver&tab=vein_test')
    expect(wrapper.findComponent(VeinTestPanel).exists()).toBe(false)
    expect(wrapper.find('.normal-measurement-stub').exists()).toBe(true)
  })

  it('★ 機体を抜いて印が下りたら、指静脈の確認の画面から通常点呼へ戻る', async () => {
    noteDeviceToken('kiosk', devDeviceJwt())
    wrapper = await mountIndex('/?role=driver&tab=vein_test')
    expect(wrapper.findComponent(VeinTestPanel).exists()).toBe(true)

    noteDeviceToken('kiosk', null)
    await nextTick()

    expect(wrapper.findComponent(VeinTestPanel).exists()).toBe(false)
    expect(wrapper.find('.normal-measurement-stub').exists()).toBe(true)
  })

  it('印が下りても、ほかのタブ (IT点呼) にいるときは動かさない', async () => {
    noteDeviceToken('kiosk', devDeviceJwt())
    wrapper = await mountIndex('/?role=driver&tab=it')
    noteDeviceToken('kiosk', null)
    await nextTick()
    expect(wrapper.find('.normal-measurement-stub[it-mode]').exists()).toBe(true)
  })
})

describe('pages/index — 自動点呼・遠隔点呼の画面確認 (dev の印がある端末だけ)', () => {
  // 実際の点呼を作らず、段の画面だけを順に見る。出す条件・戻し方は「開発用の記録」と同じ
  let wrapper: VueWrapper | null = null
  const HAMBURGER = 'M4 6h16M4 12h16M4 18h16'
  const LABELS = ['自動点呼の画面確認', '遠隔点呼の画面確認']

  beforeEach(() => {
    bpUi.state.value = 'unused'
    landscape.on.value = false
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    clearDevDeviceMark('kiosk')
    localStorage.clear()
  })

  async function toggleMenu(w: VueWrapper) {
    const b = w.findAll('button').find(x => x.html().includes(HAMBURGER))
    if (!b) throw new Error('hamburger not found')
    await b.trigger('click')
    await nextTick()
  }

  function previewKiosk(w: VueWrapper) {
    return w.findAllComponents(TenkoKiosk).find(c => !!c.props('previewMode'))
  }

  it('dev の印が無い端末ではメニューに出ない', async () => {
    wrapper = await mountIndex('/?role=driver')
    await toggleMenu(wrapper)
    for (const l of LABELS) expect(menuLabels(wrapper)).not.toContain(l)
  })

  it('★ dev の印がある端末ではメニューに出て、自動点呼の画面確認を選ぶと画面確認のキオスクが開く', async () => {
    noteDeviceToken('kiosk', devDeviceJwt())
    wrapper = await mountIndex('/?role=driver')
    await toggleMenu(wrapper)
    for (const l of LABELS) expect(menuLabels(wrapper)).toContain(l)
    await clickMenu(wrapper, LABELS[0])
    await nextTick()
    const k = previewKiosk(wrapper)
    expect(k?.props('remoteMode')).toBeFalsy()
  })

  it('★ ?tab=remote_preview で遠隔点呼の画面確認が開く', async () => {
    noteDeviceToken('kiosk', devDeviceJwt())
    wrapper = await mountIndex('/?role=driver&tab=remote_preview')
    expect(previewKiosk(wrapper)?.props('remoteMode')).toBe(true)
  })

  it('★ ?tab=tenko_preview で自動点呼の画面確認が開く', async () => {
    noteDeviceToken('kiosk', devDeviceJwt())
    wrapper = await mountIndex('/?role=driver&tab=tenko_preview')
    expect(previewKiosk(wrapper)?.props('remoteMode')).toBeFalsy()
  })

  it('dev の印が無い端末が ?tab=tenko_preview / remote_preview で開いても通常点呼になる', async () => {
    for (const tab of ['tenko_preview', 'remote_preview']) {
      wrapper = await mountIndex(`/?role=driver&tab=${tab}`)
      expect(previewKiosk(wrapper)).toBeUndefined()
      expect(wrapper.find('.normal-measurement-stub').exists()).toBe(true)
      wrapper.unmount()
      wrapper = null
    }
  })

  it('★ staging では dev の印が無くても画面確認がメニューに出て ?tab= で開き、印が動いても戻されない', async () => {
    const pub = useRuntimeConfig().public as { stagingTenantId: string }
    const before = pub.stagingTenantId
    pub.stagingTenantId = '11111111-1111-1111-1111-111111111111'
    try {
      wrapper = await mountIndex('/?role=driver&tab=remote_preview')
      expect(previewKiosk(wrapper)?.props('remoteMode')).toBe(true)
      await toggleMenu(wrapper)
      for (const l of LABELS) expect(menuLabels(wrapper)).toContain(l)
      expect(menuLabels(wrapper)).not.toContain('開発用の記録')
      // 印のイベントが来ても (印は無いまま) 画面確認に留まる
      noteDeviceToken('kiosk', devDeviceJwt())
      noteDeviceToken('kiosk', null)
      await nextTick()
      expect(previewKiosk(wrapper)).toBeTruthy()
      wrapper.unmount()
      wrapper = await mountIndex('/?role=driver&tab=tenko_preview')
      expect(previewKiosk(wrapper)?.props('remoteMode')).toBeFalsy()
    }
    finally {
      pub.stagingTenantId = before
    }
  })

  it('★ 機体を抜いて印が下りたら、画面確認から通常点呼へ戻る', async () => {
    noteDeviceToken('kiosk', devDeviceJwt())
    wrapper = await mountIndex('/?role=driver&tab=remote_preview')
    expect(previewKiosk(wrapper)).toBeTruthy()
    noteDeviceToken('kiosk', null)
    await nextTick()
    expect(previewKiosk(wrapper)).toBeUndefined()
    expect(wrapper.find('.normal-measurement-stub').exists()).toBe(true)
  })
})

describe('pages/index — 指静脈の登録 (メニュー)', () => {
  // 血圧計を使わない端末では血圧測定がハンバーガーの奥にあり、その下の登録の入口が見つけにくい。
  // ハンバーガーに直接出す (Vein Station がつながっていなければ登録の画面がそう案内する)
  let wrapper: VueWrapper | null = null
  const HAMBURGER = 'M4 6h16M4 12h16M4 18h16'
  const LABEL = '指静脈の登録'

  beforeEach(() => {
    bpUi.state.value = 'unused'
    landscape.on.value = false
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
  })

  async function toggleMenu(w: VueWrapper) {
    const b = w.findAll('button').find(x => x.html().includes(HAMBURGER))
    if (!b) throw new Error('hamburger not found')
    await b.trigger('click')
    await nextTick()
  }

  it('★ メニューに出て、選ぶと登録の画面が開き、閉じると通常点呼へ戻る', async () => {
    wrapper = await mountIndex('/?role=driver')
    await toggleMenu(wrapper)
    await clickMenu(wrapper, LABEL)
    await nextTick()
    expect(wrapper.findComponent(VeinRegistration).exists()).toBe(true)
    expect(wrapper.findComponent(BloodPressureMeasurement).exists()).toBe(false)
    wrapper.findComponent(VeinRegistration).vm.$emit('close')
    await nextTick()
    expect(wrapper.findComponent(VeinRegistration).exists()).toBe(false)
    expect(wrapper.find('.normal-measurement-stub').exists()).toBe(true)
  })

  it('?tab=vein_register で開ける', async () => {
    wrapper = await mountIndex('/?role=driver&tab=vein_register')
    expect(wrapper.findComponent(VeinRegistration).exists()).toBe(true)
  })

  it('★ 顔の登録も指静脈の登録の前に出て (Refs #975)、選ぶと顔の登録の画面が開き、閉じると通常点呼へ戻る', async () => {
    wrapper = await mountIndex('/?role=driver')
    await toggleMenu(wrapper)
    const labels = menuLabels(wrapper)
    expect(labels.indexOf('顔の登録')).toBe(labels.indexOf(LABEL) - 1)
    await clickMenu(wrapper, '顔の登録')
    await nextTick()
    const face = wrapper.findComponent(FaceRegistration)
    expect(face.exists()).toBe(true)
    expect(face.props('scope')).toBeUndefined()
    expect(face.props('closeLabel')).toBe('通常点呼に戻る')
    expect(wrapper.findComponent(VeinRegistration).exists()).toBe(false)
    face.vm.$emit('close')
    await nextTick()
    expect(wrapper.findComponent(FaceRegistration).exists()).toBe(false)
    expect(wrapper.find('.normal-measurement-stub').exists()).toBe(true)
  })

  it('?tab=face_register で開ける', async () => {
    wrapper = await mountIndex('/?role=driver&tab=face_register')
    expect(wrapper.findComponent(FaceRegistration).exists()).toBe(true)
  })

  it('★ 指静脈の診断もメニューに出て (dev の印が無い端末でも)、閉じると通常点呼へ戻る', async () => {
    wrapper = await mountIndex('/?role=driver')
    await toggleMenu(wrapper)
    expect(menuLabels(wrapper)).toContain('指静脈の診断')
    await clickMenu(wrapper, '指静脈の診断')
    await nextTick()
    expect(wrapper.findComponent(VeinDeviceProfilePanel).exists()).toBe(true)
    wrapper.findComponent(VeinDeviceProfilePanel).vm.$emit('close')
    await nextTick()
    expect(wrapper.findComponent(VeinDeviceProfilePanel).exists()).toBe(false)
    expect(wrapper.find('.normal-measurement-stub').exists()).toBe(true)
  })

  it('?tab=vein_profile で開ける', async () => {
    wrapper = await mountIndex('/?role=driver&tab=vein_profile')
    expect(wrapper.findComponent(VeinDeviceProfilePanel).exists()).toBe(true)
  })

  it('この端末の指静脈の一覧をメニューから開き、閉じると通常点呼へ戻る (?tab=vein_list でも開ける)', async () => {
    wrapper = await mountIndex('/?role=driver')
    await toggleMenu(wrapper)
    await clickMenu(wrapper, 'この端末の指静脈の一覧')
    await nextTick()
    const list = wrapper.findComponent({ name: 'VeinModuleList' })
    expect(list.exists()).toBe(true)
    list.vm.$emit('close')
    await nextTick()
    expect(wrapper.findComponent({ name: 'VeinModuleList' }).exists()).toBe(false)
    wrapper.unmount()
    wrapper = await mountIndex('/?role=driver&tab=vein_list')
    expect(wrapper.findComponent({ name: 'VeinModuleList' }).exists()).toBe(true)
  })

  it('★ 未承認の指静脈もメニューに出て (dev の印が無い端末でも)、閉じると通常点呼へ戻る', async () => {
    wrapper = await mountIndex('/?role=driver')
    await toggleMenu(wrapper)
    expect(menuLabels(wrapper)).toContain('未承認の指静脈')
    await clickMenu(wrapper, '未承認の指静脈')
    await nextTick()
    const panel = wrapper.findComponent(VeinPendingApproval)
    expect(panel.exists()).toBe(true)
    expect(panel.props('closeLabel')).toBe('通常点呼に戻る')
    panel.vm.$emit('close')
    await nextTick()
    expect(wrapper.findComponent(VeinPendingApproval).exists()).toBe(false)
    expect(wrapper.find('.normal-measurement-stub').exists()).toBe(true)
  })

  it('?tab=vein_pending で開ける', async () => {
    wrapper = await mountIndex('/?role=driver&tab=vein_pending')
    expect(wrapper.findComponent(VeinPendingApproval).exists()).toBe(true)
  })

  it('★ 未承認の顔もメニューに出て、閉じると通常点呼へ戻る。?tab=face_pending で開ける (Refs ippoan/alc-app#1033)', async () => {
    wrapper = await mountIndex('/?role=driver')
    await toggleMenu(wrapper)
    expect(menuLabels(wrapper)).toContain('未承認の顔')
    await clickMenu(wrapper, '未承認の顔')
    await nextTick()
    const panel = wrapper.findComponent(FacePendingApproval)
    expect(panel.exists()).toBe(true)
    expect(panel.props('closeLabel')).toBe('通常点呼に戻る')
    panel.vm.$emit('close')
    await nextTick()
    expect(wrapper.findComponent(FacePendingApproval).exists()).toBe(false)
    expect(wrapper.find('.normal-measurement-stub').exists()).toBe(true)
    wrapper.unmount()
    wrapper = await mountIndex('/?role=driver&tab=face_pending')
    expect(wrapper.findComponent(FacePendingApproval).exists()).toBe(true)
  })

  it('★ 運行者のハンバーガーからマイク・カメラのテストを開け、閉じると通常点呼に戻る', async () => {
    wrapper = await mountIndex('/?role=driver')
    await toggleMenu(wrapper)
    await clickMenu(wrapper, 'マイク・カメラのテスト')
    await nextTick()
    const panel = wrapper.findComponent(MediaDeviceTest)
    expect(panel.exists()).toBe(true)
    expect(panel.props('closeLabel')).toBe('通常点呼に戻る')
    panel.vm.$emit('close')
    await nextTick()
    expect(wrapper.findComponent(MediaDeviceTest).exists()).toBe(false)
    expect(wrapper.find('.normal-measurement-stub').exists()).toBe(true)
  })

  it('★ 運行者のハンバーガーからテスト発信を開け、閉じると通常点呼に戻る (?tab=test_call でも開ける)', async () => {
    wrapper = await mountIndex('/?role=driver')
    await toggleMenu(wrapper)
    await clickMenu(wrapper, 'テスト発信')
    await nextTick()
    wrapper.findComponent(KioskTestCall).vm.$emit('close')
    await nextTick()
    expect(wrapper.findComponent(KioskTestCall).exists()).toBe(false)
    expect(wrapper.find('.normal-measurement-stub').exists()).toBe(true)
    wrapper.unmount()
    wrapper = await mountIndex('/?role=driver&tab=test_call')
    expect(wrapper.findComponent(KioskTestCall).exists()).toBe(true)
  })

  it('?tab=media_test で開ける', async () => {
    wrapper = await mountIndex('/?role=driver&tab=media_test')
    expect(wrapper.findComponent(MediaDeviceTest).exists()).toBe(true)
  })

  it('★ 運行者のハンバーガーから顔認証の確認を開け、閉じると通常点呼に戻る (Refs ippoan/alc-app#1015)', async () => {
    wrapper = await mountIndex('/?role=driver')
    await toggleMenu(wrapper)
    await clickMenu(wrapper, '顔認証の確認')
    await nextTick()
    const panel = wrapper.findComponent(FaceTestPanel)
    expect(panel.exists()).toBe(true)
    expect(panel.props('closeLabel')).toBe('通常点呼に戻る')
    expect(panel.props('scope')).toBeUndefined()
    panel.vm.$emit('close')
    await nextTick()
    expect(wrapper.findComponent(FaceTestPanel).exists()).toBe(false)
    expect(wrapper.find('.normal-measurement-stub').exists()).toBe(true)
  })

  it('?tab=face_test で開ける', async () => {
    wrapper = await mountIndex('/?role=driver&tab=face_test')
    expect(wrapper.findComponent(FaceTestPanel).exists()).toBe(true)
  })

  it('★ ICカードの登録をメニューから開くと、その間だけカードを打刻にしない。閉じると通常点呼に戻る', async () => {
    wrapper = await mountIndex('/?role=driver')
    expect(hubPunch.paused!()).toBe(false)
    await toggleMenu(wrapper)
    await clickMenu(wrapper, 'ICカードの登録')
    await nextTick()
    const panel = wrapper.findComponent(IcCardRegistration)
    expect(panel.exists()).toBe(true)
    expect(hubPunch.paused!()).toBe(true)
    panel.vm.$emit('close')
    await nextTick()
    expect(wrapper.findComponent(IcCardRegistration).exists()).toBe(false)
    expect(hubPunch.paused!()).toBe(false)
    expect(wrapper.find('.normal-measurement-stub').exists()).toBe(true)
  })

  it('★ 携帯の登録もメニューから開け、その間は免許証・カードを打刻にしない', async () => {
    wrapper = await mountIndex('/?role=driver')
    await toggleMenu(wrapper)
    await clickMenu(wrapper, '携帯の登録')
    await nextTick()
    const panel = wrapper.findComponent(IcCardRegistration)
    expect(panel.props('kind')).toBe('phone')
    expect(hubPunch.paused!()).toBe(true)
    panel.vm.$emit('close')
    await nextTick()
    expect(hubPunch.paused!()).toBe(false)
    expect(wrapper.find('.normal-measurement-stub').exists()).toBe(true)
    wrapper.unmount()
    wrapper = await mountIndex('/?role=driver&tab=phone_register')
    expect(wrapper.findComponent(IcCardRegistration).props('kind')).toBe('phone')
  })

  it('?tab=card_register で開ける', async () => {
    wrapper = await mountIndex('/?role=driver&tab=card_register')
    expect(wrapper.findComponent(IcCardRegistration).exists()).toBe(true)
  })

  it('★ この拠点のカメラは、拡張に担当カメラがある PC のメニューにだけ出て、選ぶと KioskCamView', async () => {
    wrapper = await mountIndex('/?role=driver')
    await toggleMenu(wrapper)
    expect(menuLabels(wrapper)).not.toContain('この拠点のカメラ')
    camExt.status.value = { assigned: { id: 'cam-1', name: '北九州' } }
    await nextTick()
    expect(menuLabels(wrapper)).toContain('この拠点のカメラ')
    await clickMenu(wrapper, 'この拠点のカメラ')
    await nextTick()
    expect(wrapper.findComponent(KioskCamView).exists()).toBe(true)
    camExt.status.value = null
  })
})

describe('pages/index — IT点呼タブ (Refs ippoan/alc-app#387)', () => {
  // IT点呼 は**どの端末にも**ハンバーガーへ出す (開発用の印は見ない)。
  // 「開発用の記録」は今までどおり、キオスクの鍵に dev の印がある端末にだけ出す

  let wrapper: VueWrapper | null = null
  const HAMBURGER = 'M4 6h16M4 12h16M4 18h16'
  const LABEL = 'IT点呼'
  const DEV_RECORDS = '開発用の記録'
  /** 通常点呼タブの NormalMeasurement (it-mode が付いていない方) */
  const NORMAL = '.normal-measurement-stub:not([it-mode])'
  /** IT点呼タブの NormalMeasurement */
  const IT = '.normal-measurement-stub[it-mode]'

  beforeEach(() => {
    bpUi.state.value = 'unused'
    landscape.on.value = false
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    clearDevDeviceMark('kiosk')
    noteDeviceToken('manager-device', null)
    localStorage.clear()
    landscape.on.value = false
  })

  function hamburgerButton(w: VueWrapper) {
    const b = w.findAll('button').find(x => x.html().includes(HAMBURGER))
    if (!b) throw new Error('hamburger not found')
    return b
  }

  async function toggleMenu(w: VueWrapper) {
    await hamburgerButton(w).trigger('click')
    await nextTick()
  }

  function visibleTabLabels(w: VueWrapper) {
    const row = w.find(landscape.on.value ? '.border-b.bg-gray-50' : '.bg-blue-100')
    return row.findAll('button').map(b => b.text())
  }

  describe.each([
    { name: '縦画面', isLandscape: false },
    { name: 'Android 横画面', isLandscape: true },
  ])('$name', ({ isLandscape }) => {
    beforeEach(() => { landscape.on.value = isLandscape })

    it('★ 開発用の印が無い端末でもメニューに出て、選ぶと IT点呼 の画面が開く (可視タブ側へは移らない)', async () => {
      wrapper = await mountIndex('/?role=driver')
      expect(visibleTabLabels(wrapper)).not.toContain(LABEL)
      expect(wrapper.find(NORMAL).exists()).toBe(true)
      expect(wrapper.find(IT).exists()).toBe(false)

      await toggleMenu(wrapper)
      // 今までの 4 項目に IT点呼 が加わる。「開発用の記録」は印が無ければ出ない
      expect(menuLabels(wrapper)).toEqual(expect.arrayContaining(['自動点呼デモ', '遠隔点呼デモ', 'デバイス設定', '血圧測定', LABEL]))
      expect(menuLabels(wrapper)).not.toContain(DEV_RECORDS)
      // 横画面のメニューには同じ名前が 2 つ在る (「ロール切替」の受け画面と、こちらのタブ)。タブは後ろの方
      const item = wrapper.find('.absolute.right-0').findAll('button').filter(b => b.text() === LABEL).at(-1)
      await item!.trigger('click')
      await nextTick()

      expect(wrapper.find(IT).exists()).toBe(true)
      expect(wrapper.find(NORMAL).exists()).toBe(false)
      expect(visibleTabLabels(wrapper)).not.toContain(LABEL)
      expect(hamburgerButton(wrapper).classes()).toContain('bg-blue-600')
    })

    it('dev でない端末のトークンが取れている端末でも出る (開発用の記録は出ない)', async () => {
      noteDeviceToken('kiosk', plainDeviceJwt())
      wrapper = await mountIndex('/?role=driver')
      await toggleMenu(wrapper)
      expect(menuLabels(wrapper)).toContain(LABEL)
      expect(menuLabels(wrapper)).not.toContain(DEV_RECORDS)
    })

    it('★ dev の印がある端末では IT点呼 と「開発用の記録」の両方が、この順で出る', async () => {
      noteDeviceToken('kiosk', devDeviceJwt())
      wrapper = await mountIndex('/?role=driver')
      await toggleMenu(wrapper)
      const labels = menuLabels(wrapper)
      expect(labels).toContain(LABEL)
      expect(labels).toContain(DEV_RECORDS)
      expect(labels.indexOf(LABEL)).toBeLessThan(labels.indexOf(DEV_RECORDS))
    })
  })

  it('★ 開発用の印が無い端末も ?tab=it で開ける', async () => {
    wrapper = await mountIndex('/?role=driver&tab=it')
    expect(wrapper.find(IT).exists()).toBe(true)
    expect(wrapper.find(NORMAL).exists()).toBe(false)
  })

  it('dev の印がある端末も ?tab=it で開ける', async () => {
    noteDeviceToken('kiosk', devDeviceJwt())
    wrapper = await mountIndex('/?role=driver&tab=it')
    expect(wrapper.find(IT).exists()).toBe(true)
    expect(wrapper.find(NORMAL).exists()).toBe(false)
  })

  it('IT点呼 の側には打刻履歴 (below-card slot) を付けない — 通常点呼タブには今までどおり付く', async () => {
    wrapper = await mountIndex('/?role=driver&tab=it')
    expect(wrapper.findComponent(TodayPunchHistory).exists()).toBe(false)
    wrapper.unmount()

    wrapper = await mountIndex('/?role=driver')
    expect(wrapper.find(NORMAL).findComponent(TodayPunchHistory).exists()).toBe(true)
  })

  it('★ IT点呼 を開いているときに印が外れても、IT点呼 のまま (消えるのは「開発用の記録」だけ)', async () => {
    noteDeviceToken('kiosk', devDeviceJwt())
    wrapper = await mountIndex('/?role=driver&tab=it')
    expect(wrapper.find(IT).exists()).toBe(true)

    clearDevDeviceMark('kiosk')
    await toggleMenu(wrapper)
    await nextTick()

    expect(menuLabels(wrapper)).toContain(LABEL)
    expect(menuLabels(wrapper)).not.toContain(DEV_RECORDS)
    expect(wrapper.find(IT).exists()).toBe(true)
    expect(wrapper.find(NORMAL).exists()).toBe(false)
  })

  it('★ 開発用の記録の画面から印を外すと通常点呼へ戻り、メニューには IT点呼 だけが残る', async () => {
    noteDeviceToken('kiosk', devDeviceJwt())
    wrapper = await mountIndex('/?role=driver&tab=dev_records')

    clearDevDeviceMark('kiosk')
    wrapper.findComponent(DevDeviceRecords).vm.$emit('cleared')
    await nextTick()

    expect(wrapper.find(NORMAL).exists()).toBe(true)
    await toggleMenu(wrapper)
    expect(menuLabels(wrapper)).toContain(LABEL)
    expect(menuLabels(wrapper)).not.toContain(DEV_RECORDS)
  })
})

describe('pages/index — 役割タブ「点呼受付」(運行管理者側の受け画面。Refs ippoan/alc-app#387)', () => {
  // 運行管理者側の受け画面 (`TenkoDeskView` = IT点呼 の受け画面 `TenkoItAdminView` + 遠隔点呼) を、画面最上段の
  // 役割タブとして出す。**どの端末にも**出し (開発用の印は見ない)、運行管理者の認証 (RoleAuthGate) は通さない。
  // 旧「IT点呼」の役割タブはここへ一本化した (`?role=it_tenko` は点呼受付で開く)

  let wrapper: VueWrapper | null = null
  const HAMBURGER = 'M4 6h16M4 12h16M4 18h16'
  const LABEL = '点呼受付'
  const NORMAL = '.normal-measurement-stub:not([it-mode])'
  const PC_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'
  const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 14)'
  const originalUserAgent = navigator.userAgent
  const originalInnerWidth = window.innerWidth

  function setDevice(userAgent: string) {
    Object.defineProperty(navigator, 'userAgent', { value: userAgent, configurable: true })
    Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true })
  }

  beforeEach(() => {
    bpUi.state.value = 'unused'
    landscape.on.value = false
    setDevice(PC_UA)
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    for (const kind of ['kiosk', 'manager-device', 'bp-station'] as const) clearDevDeviceMark(kind)
    localStorage.clear()
    landscape.on.value = false
    Object.defineProperty(navigator, 'userAgent', { value: originalUserAgent, configurable: true })
    Object.defineProperty(window, 'innerWidth', { value: originalInnerWidth, configurable: true })
  })

  /** 最上段の役割タブ (`bg-gray-200` の帯) のラベル。縦画面にだけ在る */
  function roleTabLabels(w: VueWrapper) {
    return w.find('.bg-gray-200').findAll('button').map(b => b.text())
  }

  async function openMenu(w: VueWrapper) {
    const b = w.findAll('button').find(x => x.html().includes(HAMBURGER))
    if (!b) throw new Error('hamburger not found')
    await b.trigger('click')
    await nextTick()
  }

  describe('(a) どの端末にも出る', () => {
    it('★ 開発用の印が無い端末でも「汎用管理」の右 (最後) に出る', async () => {
      wrapper = await mountIndex('/?role=driver')
      expect(roleTabLabels(wrapper)).toEqual(['運行者', '運行管理者', 'システム管理者', '汎用管理', LABEL])
    })

    it('★ PC のみ、の制約は掛けない — PC でない端末でも出る (汎用管理は出ない)', async () => {
      setDevice(ANDROID_UA)
      wrapper = await mountIndex('/?role=driver')
      expect(roleTabLabels(wrapper)).toEqual(['運行者', '運行管理者', 'システム管理者', LABEL])
    })

    it.each([
      ['dev でない運行管理者席のトークンが取れている端末', () => noteDeviceToken('manager-device', plainDeviceJwt())],
      ['運行管理者席の鍵に dev の印がある端末', () => noteDeviceToken('manager-device', devDeviceJwt())],
      ['キオスクの鍵に dev の印がある端末', () => noteDeviceToken('kiosk', devDeviceJwt())],
    ])('%s でも並びは同じ', async (_name, arrange) => {
      arrange()
      wrapper = await mountIndex('/?role=driver')
      expect(roleTabLabels(wrapper)).toEqual(['運行者', '運行管理者', 'システム管理者', '汎用管理', LABEL])
    })
  })

  describe('(b) 選ぶと受け画面が RoleAuthGate なしで出る', () => {
    it('★ 印が無い端末でタブを押すと点呼受付 (中に TenkoDeskView) が出る。RoleAuthGate も ManagerDashboard も運行者の画面も出ない', async () => {
      const replaceState = vi.spyOn(window.history, 'replaceState').mockImplementation(() => {})
      try {
        wrapper = await mountIndex('/?role=driver')
        expect(wrapper.findComponent(TenkoDeskView).exists()).toBe(false)

        await clickRole(wrapper, LABEL)

        expect(wrapper.findAllComponents(TenkoDeskView)).toHaveLength(1)
        expect(wrapper.findComponent(RoleAuthGate).exists()).toBe(false)
        expect(wrapper.findComponent(ManagerDashboard).exists()).toBe(false)
        expect(wrapper.find(NORMAL).exists()).toBe(false)
        expect(roleButton(wrapper, LABEL).classes()).toContain('bg-white')
        // URL にも役割が載る (リロードで同じ画面に戻る)
        expect(String(replaceState.mock.calls.at(-1)![2])).toBe('/?role=tenko_desk')
        // manifest も点呼受付を指す (`/` で開いてから押しても「点呼キオスク」として入らない)
        expect(useManifestRoleOverride().value).toBe('tenko_desk')
        await clickRole(wrapper, '運行者')
        expect(String(replaceState.mock.calls.at(-1)![2])).toBe('/')
        expect(useManifestRoleOverride().value).toBe('driver')
      }
      finally {
        replaceState.mockRestore()
      }
    })

    it('警告デバイスのバー (ManagerAlarmBar) は点呼受付の役割タブでも出る', async () => {
      wrapper = await mountIndex('/?role=driver')
      expect(wrapper.findComponent(ManagerAlarmBar).exists()).toBe(false)

      await clickRole(wrapper, LABEL)
      expect(wrapper.findAllComponents(ManagerAlarmBar)).toHaveLength(1)

      await clickRole(wrapper, 'システム管理者')
      expect(wrapper.findComponent(ManagerAlarmBar).exists()).toBe(false)
      expect(wrapper.findComponent(TenkoDeskView).exists()).toBe(false)
    })

    it('★ 警告デバイスの版の帯は、運行管理者と点呼受付の役割タブにだけ 1 つ出る (Refs ippoan/alc-app#425)', async () => {
      wrapper = await mountIndex('/?role=driver')
      expect(wrapper.findComponent(AlarmDeviceFirmwareNotice).exists()).toBe(false)

      await clickRole(wrapper, LABEL)
      expect(wrapper.findAllComponents(AlarmDeviceFirmwareNotice)).toHaveLength(1)

      await clickRole(wrapper, '運行管理者')
      expect(wrapper.findAllComponents(AlarmDeviceFirmwareNotice)).toHaveLength(1)

      await clickRole(wrapper, 'システム管理者')
      expect(wrapper.findComponent(AlarmDeviceFirmwareNotice).exists()).toBe(false)
    })

    it('★ 席の遠隔操作・1 台指定の更新の受け手は、運行管理者・点呼受付の画面に 1 つ在り、その間の切り替えで作り直されない (Refs ippoan/alc-app-s3#352)', async () => {
      wrapper = await mountIndex('/?role=driver')
      expect(wrapper.findComponent(ManagerSeatRemoteHost).exists()).toBe(false)

      await clickRole(wrapper, '運行管理者')
      expect(wrapper.findAllComponents(ManagerSeatRemoteHost)).toHaveLength(1)
      // 同じインスタンスのまま残る = 購読を張り直さない (二重にも切れっぱなしにもならない)
      const uid = wrapper.findComponent(ManagerSeatRemoteHost).vm.$.uid

      for (const role of [LABEL, '運行管理者', LABEL]) {
        await clickRole(wrapper, role)
        expect(wrapper.findAllComponents(ManagerSeatRemoteHost)).toHaveLength(1)
        expect(wrapper.findComponent(ManagerSeatRemoteHost).vm.$.uid).toBe(uid)
      }

      for (const role of ['システム管理者', '汎用管理', '運行者']) {
        await clickRole(wrapper, role)
        expect(wrapper.findComponent(ManagerSeatRemoteHost).exists()).toBe(false)
      }
    })

    it('★ 「更新中」の幕は、どの役割タブでも 1 つだけ在る (運行者の機体にも席の警告デバイスにも出す。Refs ippoan/alc-app#425)', async () => {
      wrapper = await mountIndex('/?role=driver')
      expect(wrapper.findAllComponents(FirmwareOtaOverlay)).toHaveLength(1)
      // 合図の受けと報告は運行者の区画に残る
      expect(wrapper.findAllComponents(FirmwareOtaHost)).toHaveLength(1)

      for (const role of [LABEL, '運行管理者', 'システム管理者']) {
        await clickRole(wrapper, role)
        expect(wrapper.findAllComponents(FirmwareOtaOverlay)).toHaveLength(1)
        expect(wrapper.findComponent(FirmwareOtaHost).exists()).toBe(false)
      }
    })

    it('★ 指静脈の一覧の受け答えは、どの役割タブでも 1 つだけ在る (同じブラウザで管理者の一覧を開いても答えられる。Refs ippoan/alc-app#436)', async () => {
      wrapper = await mountIndex('/?role=driver')
      expect(wrapper.findAllComponents(VeinFleetHost)).toHaveLength(1)
      for (const role of [LABEL, '運行管理者', 'システム管理者']) {
        await clickRole(wrapper, role)
        expect(wrapper.findAllComponents(VeinFleetHost)).toHaveLength(1)
      }
    })

    it.each([
      ['開発用の印が無い端末', () => {}],
      ['dev でない運行管理者席のトークンが取れている端末', () => noteDeviceToken('manager-device', plainDeviceJwt())],
      ['運行管理者席の鍵に dev の印がある端末', () => noteDeviceToken('manager-device', devDeviceJwt())],
    ])('★ %s は ?role=tenko_desk で直接開ける (運行者に倒さない。RoleAuthGate なし)', async (_name, arrange) => {
      arrange()
      wrapper = await mountIndex('/?role=tenko_desk')
      expect(wrapper.findComponent(TenkoDeskView).exists()).toBe(true)
      expect(wrapper.findComponent(RoleAuthGate).exists()).toBe(false)
      expect(wrapper.find(NORMAL).exists()).toBe(false)
      expect(roleButton(wrapper, LABEL).classes()).toContain('bg-white')
    })

    it('★ 旧 ?role=it_tenko (インストール済みの IT点呼 の PWA の start_url) は点呼受付で開く', async () => {
      wrapper = await mountIndex('/?role=it_tenko')
      expect(wrapper.findComponent(TenkoDeskView).exists()).toBe(true)
      expect(wrapper.findComponent(RoleAuthGate).exists()).toBe(false)
      expect(wrapper.find(NORMAL).exists()).toBe(false)
      expect(roleButton(wrapper, LABEL).classes()).toContain('bg-white')
      expect(roleTabLabels(wrapper)).not.toContain('IT点呼')
    })

    it('運行管理者タブは今までどおり RoleAuthGate を通り、そこに受け画面は出ない', async () => {
      wrapper = await mountIndex('/?role=manager')
      expect(wrapper.findComponent(RoleAuthGate).exists()).toBe(true)
      expect(wrapper.findComponent(TenkoDeskView).exists()).toBe(false)
    })

    it('★ 運行管理者タブのハンバーガーからデバイス設定を開け、戻ると RoleAuthGate に戻る (Refs ippoan/alc-app-s3#352)', async () => {
      wrapper = await mountIndex('/?role=manager')
      expect(wrapper.findComponent(DeviceSettings).exists()).toBe(false)
      await wrapper.find('[data-testid="manager-menu-button"]').trigger('click')
      await wrapper.find('[data-testid="manager-menu-device"]').trigger('click')
      await nextTick()
      expect(wrapper.findComponent(DeviceSettings).exists()).toBe(true)
      expect(wrapper.findComponent(RoleAuthGate).exists()).toBe(false)
      expect(wrapper.find('[data-testid="manager-menu-device"]').exists()).toBe(false)

      await wrapper.find('[data-testid="manager-menu-button"]').trigger('click')
      await wrapper.find('[data-testid="manager-menu-dashboard"]').trigger('click')
      await nextTick()
      expect(wrapper.findComponent(DeviceSettings).exists()).toBe(false)
      expect(wrapper.findComponent(RoleAuthGate).exists()).toBe(true)
    })

    it('★ 運行管理者タブのハンバーガーから指静脈の登録を開け、閉じると RoleAuthGate に戻る', async () => {
      wrapper = await mountIndex('/?role=manager')
      await wrapper.find('[data-testid="manager-menu-button"]').trigger('click')
      await openMenuGroup(wrapper, '登録')
      expect(wrapper.find('[data-testid="manager-menu-vein-register"]').text()).toBe('指静脈の登録')
      await wrapper.find('[data-testid="manager-menu-vein-register"]').trigger('click')
      await nextTick()
      expect(wrapper.findComponent(VeinRegistration).exists()).toBe(true)
      expect(wrapper.findComponent(RoleAuthGate).exists()).toBe(false)
      expect(wrapper.findComponent(DeviceSettings).exists()).toBe(false)

      wrapper.findComponent(VeinRegistration).vm.$emit('close')
      await nextTick()
      expect(wrapper.findComponent(VeinRegistration).exists()).toBe(false)
      expect(wrapper.findComponent(RoleAuthGate).exists()).toBe(true)
    })

    it('★ 運行管理者タブのハンバーガーから顔の登録を開け (運行管理者席の鍵。Refs #975)、閉じると RoleAuthGate に戻る', async () => {
      wrapper = await mountIndex('/?role=manager')
      await wrapper.find('[data-testid="manager-menu-button"]').trigger('click')
      await openMenuGroup(wrapper, '登録')
      expect(wrapper.find('[data-testid="manager-menu-face-register"]').text()).toBe('顔の登録')
      await wrapper.find('[data-testid="manager-menu-face-register"]').trigger('click')
      await nextTick()
      const face = wrapper.findComponent(FaceRegistration)
      expect(face.exists()).toBe(true)
      expect(face.props('scope')).toBe('manager-device')
      expect(face.props('closeLabel')).toBe('運行管理者の画面に戻る')
      expect(wrapper.findComponent(RoleAuthGate).exists()).toBe(false)
      face.vm.$emit('close')
      await nextTick()
      expect(wrapper.findComponent(FaceRegistration).exists()).toBe(false)
      expect(wrapper.findComponent(RoleAuthGate).exists()).toBe(true)
    })

    it('★ 運行管理者タブのハンバーガーから指静脈の診断を開け (運行管理者席の鍵)、閉じると RoleAuthGate に戻る', async () => {
      wrapper = await mountIndex('/?role=manager')
      await wrapper.find('[data-testid="manager-menu-button"]').trigger('click')
      await openMenuGroup(wrapper, '確認・テスト')
      expect(wrapper.find('[data-testid="manager-menu-vein-profile"]').text()).toBe('指静脈の診断')
      await wrapper.find('[data-testid="manager-menu-vein-profile"]').trigger('click')
      await nextTick()
      const panel = wrapper.findComponent(VeinDeviceProfilePanel)
      expect(panel.exists()).toBe(true)
      expect(panel.props('scope')).toBe('manager-device')
      expect(wrapper.findComponent(RoleAuthGate).exists()).toBe(false)
      panel.vm.$emit('close')
      await nextTick()
      expect(wrapper.findComponent(VeinDeviceProfilePanel).exists()).toBe(false)
      expect(wrapper.findComponent(RoleAuthGate).exists()).toBe(true)
    })

    it('★ 運行管理者タブのハンバーガーから登録済みの携帯を開け、閉じると RoleAuthGate に戻る (Refs ippoan/alc-app#1250)', async () => {
      wrapper = await mountIndex('/?role=manager')
      await wrapper.find('[data-testid="manager-menu-button"]').trigger('click')
      await wrapper.find('[data-testid="manager-menu-phones"]').trigger('click')
      await nextTick()
      const panel = wrapper.findComponent(EmployeePhonesOverview)
      expect(panel.props('closeLabel')).toBe('運行管理者の画面に戻る')
      expect(wrapper.findComponent(RoleAuthGate).exists()).toBe(false)
      panel.vm.$emit('close')
      await nextTick()
      expect(wrapper.findComponent(RoleAuthGate).exists()).toBe(true)
    })

    it('★ 運行管理者タブのハンバーガーから未承認の顔を開け (運行管理者席の鍵)、閉じると RoleAuthGate に戻る (Refs ippoan/alc-app#1033)', async () => {
      wrapper = await mountIndex('/?role=manager')
      await wrapper.find('[data-testid="manager-menu-button"]').trigger('click')
      await openMenuGroup(wrapper, '承認待ち')
      expect(wrapper.find('[data-testid="manager-menu-face-pending"]').text()).toBe('未承認の顔')
      await wrapper.find('[data-testid="manager-menu-face-pending"]').trigger('click')
      await nextTick()
      const panel = wrapper.findComponent(FacePendingApproval)
      expect(panel.exists()).toBe(true)
      expect(panel.props('scope')).toBe('manager-device')
      expect(panel.props('closeLabel')).toBe('運行管理者の画面に戻る')
      panel.vm.$emit('close')
      await nextTick()
      expect(wrapper.findComponent(FacePendingApproval).exists()).toBe(false)
      expect(wrapper.findComponent(RoleAuthGate).exists()).toBe(true)
    })

    it('★ 運行管理者タブのハンバーガーから未承認の指静脈を開け (運行管理者席の鍵)、閉じると RoleAuthGate に戻る', async () => {
      wrapper = await mountIndex('/?role=manager')
      await wrapper.find('[data-testid="manager-menu-button"]').trigger('click')
      await openMenuGroup(wrapper, '承認待ち')
      expect(wrapper.find('[data-testid="manager-menu-vein-pending"]').text()).toBe('未承認の指静脈')
      await wrapper.find('[data-testid="manager-menu-vein-pending"]').trigger('click')
      await nextTick()
      const panel = wrapper.findComponent(VeinPendingApproval)
      expect(panel.exists()).toBe(true)
      expect(panel.props('scope')).toBe('manager-device')
      expect(panel.props('closeLabel')).toBe('運行管理者の画面に戻る')
      expect(wrapper.findComponent(RoleAuthGate).exists()).toBe(false)
      panel.vm.$emit('close')
      await nextTick()
      expect(wrapper.findComponent(VeinPendingApproval).exists()).toBe(false)
      expect(wrapper.findComponent(RoleAuthGate).exists()).toBe(true)
    })

    it.each([
      ['manager', '運行管理者の画面', RoleAuthGate],
      ['tenko_desk', '点呼受付の画面', TenkoDeskView],
    ] as const)('★ %s の席のハンバーガーから IT点呼の設定ファイルを開け、戻ると%s', async (role, home, homeComponent) => {
      wrapper = await mountIndex(`/?role=${role}`)
      await wrapper.find('[data-testid="manager-menu-button"]').trigger('click')
      await wrapper.find('[data-testid="manager-menu-it-server"]').trigger('click')
      await nextTick()
      const view = wrapper.find('[data-testid="seat-it-server"]')
      expect(view.findComponent(ItServerConfig).exists()).toBe(true)
      expect(wrapper.findComponent(homeComponent).exists()).toBe(false)

      const back = view.findAll('button').find(b => b.text() === `${home}に戻る`)!
      await back.trigger('click')
      expect(wrapper.find('[data-testid="seat-it-server"]').exists()).toBe(false)
      expect(wrapper.findComponent(homeComponent).exists()).toBe(true)
    })

    it.each([
      ['manager', '運行管理者の画面', RoleAuthGate],
      ['tenko_desk', '点呼受付の画面', TenkoDeskView],
    ] as const)('★ %s の席のハンバーガーからマイク・カメラのテストを開け、戻ると%s', async (role, home, homeComponent) => {
      wrapper = await mountIndex(`/?role=${role}`)
      await wrapper.find('[data-testid="manager-menu-button"]').trigger('click')
      await openMenuGroup(wrapper, '確認・テスト')
      expect(wrapper.find('[data-testid="manager-menu-media-test"]').text()).toBe('マイク・カメラのテスト')
      await wrapper.find('[data-testid="manager-menu-media-test"]').trigger('click')
      await nextTick()
      const panel = wrapper.findComponent(MediaDeviceTest)
      expect(panel.exists()).toBe(true)
      expect(panel.props('closeLabel')).toBe(`${home}に戻る`)
      expect(wrapper.findComponent(homeComponent).exists()).toBe(false)

      panel.vm.$emit('close')
      await nextTick()
      expect(wrapper.findComponent(MediaDeviceTest).exists()).toBe(false)
      expect(wrapper.findComponent(homeComponent).exists()).toBe(true)
    })

    it.each([
      ['manager', '運行管理者の画面', RoleAuthGate],
      ['tenko_desk', '点呼受付の画面', TenkoDeskView],
    ] as const)('★ %s の席のハンバーガーから顔認証の確認を開け (席の鍵)、戻ると%s (Refs ippoan/alc-app#1015)', async (role, home, homeComponent) => {
      wrapper = await mountIndex(`/?role=${role}`)
      await wrapper.find('[data-testid="manager-menu-button"]').trigger('click')
      await openMenuGroup(wrapper, '確認・テスト')
      expect(wrapper.find('[data-testid="manager-menu-face-test"]').text()).toBe('顔認証の確認')
      await wrapper.find('[data-testid="manager-menu-face-test"]').trigger('click')
      await nextTick()
      const panel = wrapper.findComponent(FaceTestPanel)
      expect(panel.exists()).toBe(true)
      expect(panel.props('scope')).toBe('manager-device')
      expect(panel.props('closeLabel')).toBe(`${home}に戻る`)
      expect(wrapper.findComponent(homeComponent).exists()).toBe(false)

      panel.vm.$emit('close')
      await nextTick()
      expect(wrapper.findComponent(FaceTestPanel).exists()).toBe(false)
      expect(wrapper.findComponent(homeComponent).exists()).toBe(true)
    })

    it('運行管理者タブのハンバーガーには「遠隔点呼の試験」は出ない', async () => {
      wrapper = await mountIndex('/?role=manager')
      await wrapper.find('[data-testid="manager-menu-button"]').trigger('click')
      expect(wrapper.find('[data-testid="manager-menu-dashboard"]').text()).toBe('運行管理者の画面')
      expect(wrapper.find('[data-testid="manager-menu-remote-trial"]').exists()).toBe(false)
    })

    it('★ 運行管理者のハンバーガーから拠点カメラの一覧を開ける (席の鍵で全部のカメラ)。戻ると運行管理者の画面', async () => {
      wrapper = await mountIndex('/?role=manager')
      await wrapper.find('[data-testid="manager-menu-button"]').trigger('click')
      await wrapper.find('[data-testid="manager-menu-cameras"]').trigger('click')
      await nextTick()
      expect(wrapper.find('[data-testid="seat-cameras"]').exists()).toBe(true)
      expect(wrapper.findComponent(TenkoSiteCameras).props('deviceId')).toBeUndefined()
      expect(wrapper.findComponent(RoleAuthGate).exists()).toBe(false)

      await wrapper.find('[data-testid="seat-cameras"]').findAll('button').find(b => b.text() === '運行管理者の画面に戻る')!.trigger('click')
      await nextTick()
      expect(wrapper.find('[data-testid="seat-cameras"]').exists()).toBe(false)
      expect(wrapper.findComponent(RoleAuthGate).exists()).toBe(true)
    })

    it('★ 点呼受付の画面にも運行管理者のハンバーガーが出て、遠隔点呼の試験を開ける。戻ると点呼受付の画面', async () => {
      wrapper = await mountIndex('/?role=tenko_desk')
      await wrapper.find('[data-testid="manager-menu-button"]').trigger('click')
      expect(wrapper.find('[data-testid="manager-menu-dashboard"]').text()).toBe('点呼受付の画面')
      await openMenuGroup(wrapper, '確認・テスト')
      await wrapper.find('[data-testid="manager-menu-remote-trial"]').trigger('click')
      await nextTick()
      expect(wrapper.findComponent(TenkoRemoteTrial).exists()).toBe(true)
      expect(wrapper.findComponent(TenkoDeskView).exists()).toBe(false)

      wrapper.findComponent(TenkoRemoteTrial).vm.$emit('close')
      await nextTick()
      expect(wrapper.findComponent(TenkoRemoteTrial).exists()).toBe(false)
      expect(wrapper.findComponent(TenkoDeskView).exists()).toBe(true)
    })

    it('★ 点呼受付の画面のハンバーガーからデバイス設定を開ける。役割を切り替えると開いていた画面は閉じる', async () => {
      wrapper = await mountIndex('/?role=tenko_desk')
      await wrapper.find('[data-testid="manager-menu-button"]').trigger('click')
      await wrapper.find('[data-testid="manager-menu-device"]').trigger('click')
      await nextTick()
      expect(wrapper.findComponent(DeviceSettings).exists()).toBe(true)
      expect(wrapper.findComponent(TenkoDeskView).exists()).toBe(false)

      await clickRole(wrapper, '運行管理者')
      expect(wrapper.findComponent(DeviceSettings).exists()).toBe(false)
      expect(wrapper.findComponent(RoleAuthGate).exists()).toBe(true)
    })

    it.each([
      ['tenko_desk', '点呼受付', TenkoDeskView],
      ['manager', '運行管理者', RoleAuthGate],
    ] as const)('★ %s: メニューから開いた画面にいるとき、同じ役割タブをもう一度押すとその役割の画面に戻る', async (role, label, homeComponent) => {
      wrapper = await mountIndex(`/?role=${role}`)
      await wrapper.find('[data-testid="manager-menu-button"]').trigger('click')
      await wrapper.find('[data-testid="manager-menu-device"]').trigger('click')
      await nextTick()
      expect(wrapper.findComponent(homeComponent).exists()).toBe(false)
      await clickRole(wrapper, label)
      expect(wrapper.findComponent(DeviceSettings).exists()).toBe(false)
      expect(wrapper.findComponent(homeComponent).exists()).toBe(true)
    })

    it('★ 点呼受付の画面で「点呼受付」をもう一度押すと画面を読み直す。点呼・着信の確認の途中なら読み直さない', async () => {
      wrapper = await mountIndex('/?role=tenko_desk')
      const uid = () => wrapper.findComponent(TenkoDeskView).vm.$.uid
      const first = uid()
      await clickRole(wrapper, '点呼受付')
      const second = uid()
      expect(second).not.toBe(first)

      const scope = effectScope()
      scope.run(() => useKioskScreen().declareDeviceBusy(() => true))
      await clickRole(wrapper, '点呼受付')
      expect(uid()).toBe(second)
      scope.stop()
    })

    it('点呼受付の画面のハンバーガーから開いた指静脈の登録は「点呼受付の画面に戻る」で閉じる', async () => {
      wrapper = await mountIndex('/?role=tenko_desk')
      await wrapper.find('[data-testid="manager-menu-button"]').trigger('click')
      await openMenuGroup(wrapper, '登録')
      await wrapper.find('[data-testid="manager-menu-vein-register"]').trigger('click')
      await nextTick()
      expect(wrapper.findComponent(VeinRegistration).props('closeLabel')).toBe('点呼受付の画面に戻る')
    })
  })

  describe('(c) Android 横画面のハンバーガーの「ロール切替」', () => {
    beforeEach(() => { landscape.on.value = true })

    it('★ 印が無い端末でも「汎用管理」の次に出て、選ぶと受け画面が開く', async () => {
      wrapper = await mountIndex('/?role=driver')
      await openMenu(wrapper)
      expect(menuLabels(wrapper).slice(0, 4)).toEqual(['運行管理者', 'システム管理者', '汎用管理', LABEL])

      const item = wrapper.find('.absolute.right-0').findAll('button').find(b => b.text() === LABEL)
      await item!.trigger('click')
      await nextTick()

      expect(wrapper.findComponent(TenkoDeskView).exists()).toBe(true)
      expect(wrapper.findComponent(RoleAuthGate).exists()).toBe(false)
      // 横画面の「運行者に戻る」のバーに、いまの役割の名前が出る
      expect(wrapper.text()).toContain('運行者に戻る')
      expect(wrapper.text()).toContain(LABEL)
    })
  })

  describe('(d) 途中で印が変わっても受け画面は閉じない', () => {
    it('★ 受け画面を開いているときに運行管理者席の印が外れても、受け画面のまま (タブも残る)', async () => {
      noteDeviceToken('manager-device', devDeviceJwt())
      wrapper = await mountIndex('/?role=tenko_desk')
      expect(wrapper.findComponent(TenkoDeskView).exists()).toBe(true)

      clearDevDeviceMark('manager-device')
      await nextTick()
      await nextTick()

      expect(wrapper.findComponent(TenkoDeskView).exists()).toBe(true)
      expect(roleTabLabels(wrapper)).toContain(LABEL)
    })

    it('dev でないトークンに替わったときも同じ', async () => {
      noteDeviceToken('manager-device', devDeviceJwt())
      wrapper = await mountIndex('/?role=tenko_desk')

      noteDeviceToken('manager-device', plainDeviceJwt())
      await nextTick()
      await nextTick()

      expect(wrapper.findComponent(TenkoDeskView).exists()).toBe(true)
    })
  })

  it('着信通知からの直行 (?mode=incoming_call) は今までどおり運行管理者タブ — 旧 ?role=it_tenko でも点呼受付へは行かない', async () => {
    wrapper = await mountIndex('/?mode=incoming_call&role=it_tenko&room=r1')
    expect(wrapper.findComponent(ManagerDashboard).exists()).toBe(true)
    expect(wrapper.findComponent(TenkoDeskView).exists()).toBe(false)
  })
})

describe('pages/index — 通常点呼の中で IT点呼 を選べる端末 (Refs ippoan/alc-app#387)', () => {
  // 通常点呼の `NormalMeasurement` には**どの端末でも** `itSelectable` が true で渡る (開発用の印は
  // 見ない)。stub は prop を宣言していないので、渡した値は属性 `it-selectable` に出る

  let wrapper: VueWrapper | null = null
  const NORMAL = '.normal-measurement-stub:not([it-mode])'
  const IT = '.normal-measurement-stub[it-mode]'

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    clearDevDeviceMark('kiosk')
    noteDeviceToken('manager-device', null)
    localStorage.clear()
  })

  it.each([
    ['開発用の印が無い端末', () => {}],
    ['dev でない端末のトークンが取れている端末', () => noteDeviceToken('kiosk', plainDeviceJwt())],
    ['キオスクの鍵に dev の印がある端末', () => noteDeviceToken('kiosk', devDeviceJwt())],
  ])('★ %s: 通常点呼に itSelectable = true が渡る', async (_name, arrange) => {
    arrange()
    wrapper = await mountIndex('/?role=driver')
    expect(wrapper.find(NORMAL).attributes('it-selectable')).toBe('true')
  })

  it('IT点呼タブの側には渡さない', async () => {
    wrapper = await mountIndex('/?role=driver&tab=it')
    expect(wrapper.find(IT).exists()).toBe(true)
    expect(wrapper.find(IT).attributes('it-selectable')).toBeUndefined()
  })

  it('印が外れても true のまま', async () => {
    noteDeviceToken('kiosk', devDeviceJwt())
    wrapper = await mountIndex('/?role=driver')

    clearDevDeviceMark('kiosk')
    await nextTick()
    expect(wrapper.find(NORMAL).attributes('it-selectable')).toBe('true')
  })
})

describe('pages/index — 開発用の端末であることの帯 (Refs ippoan/alc-app#387)', () => {
  // dev の印がある端末にだけ、役割のタブより上に帯を 1 本出す。印が無い端末
  // (= 本番の全端末) では DOM に 1 つも足さない。帯そのものの中身は DevDeviceBanner.test.ts

  let wrapper: VueWrapper | null = null
  const HAMBURGER = 'M4 6h16M4 12h16M4 18h16'
  const BANNER = '[data-testid="dev-device-banner"]'
  const NORMAL = '.normal-measurement-stub:not([it-mode])'
  const IT = '.normal-measurement-stub[it-mode]'

  /** 帯だけ実物にして載せる (ほかは他の describe と同じ shallow) */
  function mountWithBanner(route: string) {
    return mountSuspended(IndexPage, {
      route,
      shallow: true,
      global: {
        stubs: { ManagerAlarmBar: false, AppHamburgerMenu: false, ClientOnly: false, NormalMeasurement: NormalMeasurementStub, DevDeviceBanner: false },
      },
    })
  }

  async function toggleMenu(w: VueWrapper) {
    const b = w.findAll('button').find(x => x.html().includes(HAMBURGER))
    if (!b) throw new Error('hamburger not found')
    await b.trigger('click')
    await nextTick()
  }

  beforeEach(() => {
    bpUi.state.value = 'unused'
    landscape.on.value = false
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    for (const kind of ['kiosk', 'manager-device', 'bp-station'] as const) clearDevDeviceMark(kind)
    localStorage.clear()
    landscape.on.value = false
  })

  describe.each([
    { name: '縦画面', isLandscape: false },
    { name: 'Android 横画面', isLandscape: true },
  ])('$name', ({ isLandscape }) => {
    beforeEach(() => { landscape.on.value = isLandscape })

    it('★ dev の印が無い端末では帯が無い (画面の先頭は今までどおり)', async () => {
      wrapper = await mountWithBanner('/?role=driver')
      expect(wrapper.find(BANNER).exists()).toBe(false)
      expect(wrapper.html()).not.toContain('開発用の端末です')
      expect(wrapper.find(NORMAL).exists()).toBe(true)
    })

    it('dev でない端末のトークンが取れている端末でも帯が無い', async () => {
      noteDeviceToken('kiosk', plainDeviceJwt())
      wrapper = await mountWithBanner('/?role=driver')
      expect(wrapper.find(BANNER).exists()).toBe(false)
    })

    it('★ キオスクの印がある端末では帯が 1 本だけ出る', async () => {
      noteDeviceToken('kiosk', devDeviceJwt())
      wrapper = await mountWithBanner('/?role=driver')
      expect(wrapper.findAll(BANNER)).toHaveLength(1)
      expect(wrapper.find(BANNER).text()).toContain('開発用の端末です')
      expect(wrapper.find(BANNER).text()).toContain('キオスク')
    })
  })

  it('役割のタブより上に出る', async () => {
    noteDeviceToken('kiosk', devDeviceJwt())
    wrapper = await mountWithBanner('/?role=driver')
    const html = wrapper.html()
    expect(html.indexOf('dev-device-banner')).toBeGreaterThan(-1)
    expect(html.indexOf('dev-device-banner')).toBeLessThan(html.indexOf('運行管理者'))
  })

  it('運行管理者のタブを開いていても出る (運行管理者席の印)', async () => {
    noteDeviceToken('manager-device', devDeviceJwt())
    wrapper = await mountWithBanner('/?role=manager')
    expect(wrapper.find(BANNER).text()).toContain('運行管理者席')
  })

  it('mount 後に印が立つと帯が現れる (メニューを開かなくてよい)', async () => {
    wrapper = await mountWithBanner('/?role=driver')
    expect(wrapper.find(BANNER).exists()).toBe(false)

    noteDeviceToken('kiosk', devDeviceJwt())
    await nextTick()

    expect(wrapper.find(BANNER).exists()).toBe(true)
  })

  it('★ mount 後に印が立つと、メニューを開き直さなくても「開発用の記録」が入る (IT点呼 は元から在る)', async () => {
    wrapper = await mountIndex('/?role=driver')
    // メニューは開いたまま (開いた時点の読み直しでは、まだ印が無い)
    await toggleMenu(wrapper)
    expect(menuLabels(wrapper)).toContain('IT点呼')
    expect(menuLabels(wrapper)).not.toContain('開発用の記録')

    noteDeviceToken('kiosk', devDeviceJwt())
    await nextTick()

    expect(menuLabels(wrapper)).toContain('IT点呼')
    expect(menuLabels(wrapper)).toContain('開発用の記録')
  })

  it('★ IT点呼 を開いているときに印が外れても、メニューを開かないまま IT点呼 に留まる', async () => {
    noteDeviceToken('kiosk', devDeviceJwt())
    wrapper = await mountIndex('/?role=driver&tab=it')
    expect(wrapper.find(IT).exists()).toBe(true)

    noteDeviceToken('kiosk', plainDeviceJwt())
    await nextTick()
    await nextTick()

    expect(wrapper.find(IT).exists()).toBe(true)
    expect(wrapper.find(NORMAL).exists()).toBe(false)
  })

  it('unmount で listener を外す (そのあと印が変わっても例外にならない)', async () => {
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    const mounted = await mountIndex('/?role=driver')

    mounted.unmount()

    expect(removeSpy.mock.calls.some(([name]) => name === DEV_DEVICE_MARK_EVENT)).toBe(true)
    expect(() => noteDeviceToken('kiosk', devDeviceJwt())).not.toThrow()
    removeSpy.mockRestore()
  })
})

describe('pages/index — この端末に血圧計が無くても自動点呼は選べる (血圧は測定台で測る)', () => {
  let wrapper: VueWrapper | null = null
  const HAMBURGER = 'M4 6h16M4 12h16M4 18h16'

  beforeEach(() => {
    // 署名の試行が終わって「血圧計は使わない」と確定した端末
    bpUi.state.value = 'unused'
    signedBond.probed.value = true
    signedBond.bonded.value = false
    landscape.on.value = false
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    bpUi.state.value = 'unused'
    signedBond.probed.value = false
    signedBond.bonded.value = null
    landscape.on.value = false
  })

  async function clickMenuItem(w: VueWrapper, label: string) {
    const hamburger = w.findAll('button').find(x => x.html().includes(HAMBURGER))
    if (!hamburger) throw new Error('hamburger not found')
    await hamburger.trigger('click')
    await nextTick()
    await clickMenu(w, label)
    await nextTick()
  }

  function autoKiosks(w: VueWrapper) {
    return w.findAllComponents(TenkoKiosk).filter(c => !c.props('demoMode') && !c.props('remoteMode'))
  }

  it('★ ?tab=tenko で開くと自動点呼がそのまま開き、塞いだ旨の案内は出ない', async () => {
    wrapper = await mountIndex('/?role=driver&tab=tenko')

    expect(autoKiosks(wrapper)).toHaveLength(1)
    expect(wrapper.find('[data-testid="auto-tenko-blocked-note"]').exists()).toBe(false)
  })

  it.each([false, true])('★ 自動点呼のタブは押せる (横画面 %s)', async (isLandscape) => {
    landscape.on.value = isLandscape
    wrapper = await mountIndex('/?role=driver')
    const row = wrapper.find(isLandscape ? '.border-b.bg-gray-50' : '.bg-blue-100')
    const tab = row.findAll('button').find(x => x.text() === '自動点呼')!

    expect(tab.attributes('aria-disabled')).toBeUndefined()
    await tab.trigger('click')
    await nextTick()

    expect(autoKiosks(wrapper)).toHaveLength(1)
  })

  it('自動点呼デモ (メニュー) も開ける', async () => {
    wrapper = await mountIndex('/?role=driver')
    await clickMenuItem(wrapper, '自動点呼デモ')

    expect(wrapper.findAllComponents(TenkoKiosk).some(c => !!c.props('demoMode') && !c.props('remoteMode'))).toBe(true)
  })

  describe('CoreS3 の版の帯 (Refs ippoan/alc-app#425)', () => {
    const noticeOf = () => wrapper!.findAllComponents(CoreS3DeviceFirmwareNotice)

    it('★ 運行者の画面に 1 つだけ置く (props は渡さない。接続・名乗り・始め方は部品が自分で持つ)', async () => {
      bpUi.state.value = 'show'
      wrapper = await mountIndex('/?role=driver')
      expect(noticeOf()).toHaveLength(1)
      expect(noticeOf()[0]!.props()).toEqual({})
    })

    it('デモのタブでは出さず、ほかのタブへ移ると戻る', async () => {
      bpUi.state.value = 'show'
      wrapper = await mountIndex('/?role=driver')
      await clickMenuItem(wrapper, '自動点呼デモ')
      expect(noticeOf()).toHaveLength(0)
      await clickMenuItem(wrapper, '遠隔点呼デモ')
      expect(noticeOf()).toHaveLength(0)
      await clickMenuItem(wrapper, 'デバイス設定')
      expect(noticeOf()).toHaveLength(1)
    })

    it('★ 運行者以外の役割では mount しない (更新の composable を生成しない)', async () => {
      for (const role of ['tenko_desk', 'general']) {
        wrapper = await mountIndex(`/?role=${role}`)
        expect(noticeOf()).toHaveLength(0)
        wrapper.unmount()
      }
      wrapper = null
    })
  })

  describe('Vein Station の版の帯 (Refs ippoan/alc-app#436)', () => {
    const noticeOf = () => wrapper!.findAllComponents(VeinStationFirmwareNotice)

    it('★ 運行者の画面に CoreS3 の帯と並べて 1 つだけ置き、デモのタブでは出さない', async () => {
      bpUi.state.value = 'show'
      wrapper = await mountIndex('/?role=driver')
      expect(noticeOf()).toHaveLength(1)
      expect(noticeOf()[0]!.props()).toEqual({})
      await clickMenuItem(wrapper, '自動点呼デモ')
      expect(noticeOf()).toHaveLength(0)
      await clickMenuItem(wrapper, 'デバイス設定')
      expect(noticeOf()).toHaveLength(1)
    })

    it('運行者と席 (運行管理者・点呼受付) 以外の役割では mount しない', async () => {
      wrapper = await mountIndex('/?role=general')
      expect(noticeOf()).toHaveLength(0)
    })

    it('★ 運行管理者・点呼受付の席にも 1 つだけ出す (席の Vein Base の更新)', async () => {
      for (const role of ['manager', 'tenko_desk']) {
        wrapper?.unmount()
        wrapper = await mountIndex(`/?role=${role}`)
        expect(noticeOf()).toHaveLength(1)
      }
    })
  })

  it('FirmwareOtaHost には「いまのタブがデモか」を渡す (デモの間は CoreS3 の更新を始めない。Refs ippoan/alc-app#403)', async () => {
    bpUi.state.value = 'show'
    wrapper = await mountIndex('/?role=driver')
    const demo = () => !!wrapper!.findComponent(FirmwareOtaHost).props('demo')
    expect(demo()).toBe(false)
    await clickMenuItem(wrapper, '自動点呼デモ')
    expect(demo()).toBe(true)
    await clickMenuItem(wrapper, '遠隔点呼デモ')
    expect(demo()).toBe(true)
    await clickMenuItem(wrapper, 'デバイス設定')
    expect(demo()).toBe(false)
  })
})

describe('pages/index — システム管理者・汎用管理の画面のハンバーガー (指静脈の診断。Refs ippoan/alc-app-s3#390)', () => {
  let wrapper: VueWrapper | null = null
  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
  })

  it.each([
    ['admin', 'システム管理者の画面'],
    ['general', '汎用管理の画面'],
  ] as const)('★ %s の画面のハンバーガーから指静脈の診断を開け、閉じると%sへ戻る', async (role, home) => {
    wrapper = await mountIndex(`/?role=${role}`)
    const homeShown = () => role === 'admin'
      ? wrapper!.findComponent(RoleAuthGate).exists()
      // 汎用管理は未ログイン (この試験の useAuth) なのでログインの案内が出る
      : wrapper!.text().includes('Google アカウントまたは LINE WORKS でログインしてください')
    expect(homeShown()).toBe(true)
    await wrapper.find('[data-testid="office-menu-button"]').trigger('click')
    expect(wrapper.find('[data-testid="office-menu-home"]').text()).toBe(home)
    expect(wrapper.find('[data-testid="office-menu-vein-profile"]').text()).toBe('指静脈の診断')
    await wrapper.find('[data-testid="office-menu-vein-profile"]').trigger('click')
    await nextTick()
    const panel = wrapper.findComponent(VeinDeviceProfilePanel)
    expect(panel.exists()).toBe(true)
    expect(homeShown()).toBe(false)
    panel.vm.$emit('close')
    await nextTick()
    expect(wrapper.findComponent(VeinDeviceProfilePanel).exists()).toBe(false)
    expect(homeShown()).toBe(true)
  })

  it('役割を切り替えると、開いていた診断は閉じて各役割の画面に戻る。運行者・席の画面にはこのメニューを出さない', async () => {
    wrapper = await mountIndex('/?role=admin')
    await wrapper.find('[data-testid="office-menu-button"]').trigger('click')
    await wrapper.find('[data-testid="office-menu-vein-profile"]').trigger('click')
    await nextTick()
    expect(wrapper.findComponent(VeinDeviceProfilePanel).exists()).toBe(true)
    await clickRole(wrapper, '汎用管理')
    expect(wrapper.findComponent(VeinDeviceProfilePanel).exists()).toBe(false)
    expect(wrapper.find('[data-testid="office-menu-button"]').exists()).toBe(true)
    await clickRole(wrapper, '運行管理者')
    expect(wrapper.find('[data-testid="office-menu-button"]').exists()).toBe(false)
  })
})

// 運行管理者の画面のタブを URL で開く (`?role=manager&tab=…`。Refs yhonda-ohishi-alc/alc-app#676)。
// システム管理者の画面 (`?role=admin&tab=…`) と同じ作り: 開くときは `?tab=` を initialTab で渡し、
// タブを替えたら URL を書き換える (既定の点呼は `tab` を書かない)
describe('pages/index — 運行管理者のタブの URL 同期', () => {
  let wrapper: VueWrapper | null = null
  let replaceState: ReturnType<typeof vi.spyOn>

  function mountWithGate(route: string) {
    return mountSuspended(IndexPage, {
      route,
      shallow: true,
      global: {
        stubs: {
          ManagerAlarmBar: false, AppHamburgerMenu: false, ClientOnly: false, NormalMeasurement: NormalMeasurementStub,
          // 認証を通った体で中身 (ManagerDashboard) を描く
          RoleAuthGate: { template: '<div><slot /></div>' },
        },
      },
    })
  }
  const lastUrl = () => String(replaceState.mock.calls.at(-1)?.[2])

  beforeEach(() => {
    replaceState = vi.spyOn(window.history, 'replaceState').mockImplementation(() => {})
  })
  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    replaceState.mockRestore()
  })

  it('★ ?role=manager&tab=baselines で開くと ManagerDashboard に initialTab="baselines" を渡す', async () => {
    wrapper = await mountWithGate('/?role=manager&tab=baselines')
    expect(wrapper.findComponent(ManagerDashboard).props('initialTab')).toBe('baselines')
  })

  it('★ タブを替えると ?role=manager&tab=<key> を書く。既定の点呼に戻すと tab を落とす', async () => {
    wrapper = await mountWithGate('/?role=manager')
    const dashboard = wrapper.findComponent(ManagerDashboard)
    dashboard.vm.$emit('update:tab', 'schedules')
    await nextTick()
    expect(lastUrl()).toBe('/?role=manager&tab=schedules')
    dashboard.vm.$emit('update:tab', 'tenko')
    await nextTick()
    expect(lastUrl()).toBe('/?role=manager')
  })

  it('役割が運行管理者でなくなった後に届いた update:tab では URL を書かない', async () => {
    wrapper = await mountWithGate('/?role=manager')
    const dashboard = wrapper.findComponent(ManagerDashboard)
    await clickRole(wrapper, '運行者')
    const calls = replaceState.mock.calls.length
    dashboard.vm.$emit('update:tab', 'baselines')
    await nextTick()
    expect(replaceState.mock.calls.length).toBe(calls)
  })

  it('着信通知モードは今までどおり遠隔点呼で開き、?tab= は渡さない', async () => {
    wrapper = await mountWithGate('/?mode=incoming_call&room=r1&tab=baselines')
    expect(wrapper.findComponent(ManagerDashboard).props('initialTab')).toBe('remote_tenko')
  })

  it('★ 携帯への電話の着信通知 (部屋が phone-) は、点呼の画面でなく電話を受ける部品を開く', async () => {
    wrapper = await mountWithGate('/?mode=incoming_call&room=phone-a')
    expect(wrapper.findComponent(PhoneCallReception).exists()).toBe(true)
    expect(wrapper.findComponent(ManagerDashboard).exists()).toBe(false)
  })

  it('★ 携帯の橋渡しの接続は、どの役割の画面で開いてもトップ画面が始める', async () => {
    for (const route of ['/', '/?role=admin', '/?role=tenko_desk']) {
      phoneStart.mockClear()
      wrapper = await mountWithGate(route)
      expect(phoneStart).toHaveBeenCalledTimes(1)
      wrapper.unmount()
    }
    wrapper = null
  })
})

describe('pages/index — 拡張 alc-cam の印は更新ボタンの横 (Refs yhonda-ohishi-alc/alc-app#676)', () => {
  // 拡張が無い PC・カメラの無い PC で、アイコン 1 つだけの行が縦の余白を食っていたので、
  // ロールタブ行 (更新ボタンと同じ親) の中へ入れる。部品の中身は CamExtensionStatus.test.ts
  let wrapper: VueWrapper | null = null

  beforeEach(() => {
    landscape.on.value = false
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
  })

  it('★ CamExtensionStatus はロールタブ行の中、更新ボタンの直後にあり、行は折り返せる', async () => {
    wrapper = await mountIndex('/?role=driver')
    const row = wrapper.find('[data-testid="role-tab-row"]')
    expect(row.exists()).toBe(true)
    expect(row.classes()).toContain('flex-wrap')
    const cam = wrapper.findComponent({ name: 'CamExtensionStatus' })
    expect(cam.exists()).toBe(true)
    const reload = row.find('button[title="ページ更新"]')
    expect(reload.exists()).toBe(true)
    expect(cam.element.parentElement).toBe(row.element)
    expect(reload.element.nextElementSibling).toBe(cam.element)
  })
})

describe('pages/index — 旧検知機のフォルダを設定した PC (Refs ippoan/alc-app#1114)', () => {
  afterEach(async () => { await saveLegacyAlcDirs(['', '']) })

  it('★ 設定した直後から、どの役割でも席の購読の部品が 1 つ在り、切り替えても作り直されない', async () => {
    const wrapper = await mountIndex('/?role=driver')
    expect(wrapper.findComponent(ManagerSeatRemoteHost).exists()).toBe(false)
    await saveLegacyAlcDirs(['', 'X:\\sample'])
    await wrapper.vm.$nextTick()
    const host = () => wrapper.findComponent(ManagerSeatRemoteHost)
    expect(host().props('seat')).toBe(false)
    const uid = host().vm.$.uid
    await roleButton(wrapper, '運行管理者').trigger('click')
    await wrapper.vm.$nextTick()
    expect(wrapper.findAllComponents(ManagerSeatRemoteHost)).toHaveLength(1)
    expect(host().props('seat')).toBe(true)
    expect(host().vm.$.uid).toBe(uid)
    await saveLegacyAlcDirs(['', ''])
    await roleButton(wrapper, '運行者').trigger('click')
    await wrapper.vm.$nextTick()
    expect(host().exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('pages/index — 携帯で QR を読んで PC とペアリングする (Refs ippoan/alc-app#1228)', () => {
  let wrapper: VueWrapper | null = null
  const pairBluetooth = vi.fn()
  const ADDRESS = 'AA:BB:CC:00:11:22'
  const URL_ = `https://alc.ippoan.org/bt-pair?a=${ADDRESS}&n=PC`
  const emit = async (type: string, detail: unknown) => {
    window.dispatchEvent(new CustomEvent(type, { detail }))
    await nextTick()
  }
  const banner = () => wrapper!.find('[data-testid="bt-pair-result"]')

  beforeEach(async () => {
    pairBluetooth.mockClear()
    claimSpy.mockClear()
    ;(window as any).Android = { pairBluetooth }
    wrapper = await mountIndex('/?role=driver')
  })
  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    delete (window as any).Android
  })

  it('★ ペアリング用の QR なら橋を 1 回だけ呼び、様子を出す。端末登録はしない', async () => {
    await emit('qr-scanned', { value: URL_ })
    expect(pairBluetooth.mock.calls).toEqual([[ADDRESS]])
    expect(claimSpy).not.toHaveBeenCalled()
    await emit('bt-pair-result', { ok: false, state: 'bonding', message: 'アプリの文言' })
    expect(banner().text()).toContain('携帯の確認を押し、PC の右下の通知も押してください')
    await emit('bt-pair-result', { ok: false, state: 'failed', message: 'できませんでした' })
    expect(banner().text()).toContain('できませんでした')
    expect(banner().classes()).toContain('bg-red-700')
    // もう一度読む: ペアリング済みなら bonding 無しで終わる
    await emit('qr-scanned', { value: URL_ })
    expect(banner().exists()).toBe(false)
    await emit('bt-pair-result', { ok: true, state: 'bonded', message: 'できました' })
    expect(banner().classes()).toContain('bg-green-700')
    await wrapper!.find('[data-testid="bt-pair-close"]').trigger('click')
    expect(banner().exists()).toBe(false)
  })

  it('★ 橋の無い古いアプリ・アドレスの形が違う QR では呼ばず、理由を出す', async () => {
    await emit('qr-scanned', { value: 'https://alc.ippoan.org/bt-pair?a=zz' })
    expect(banner().text()).toContain('QR を出し直してください')
    ;(window as any).Android = {}
    await emit('qr-scanned', { value: URL_ })
    expect(banner().text()).toContain('アプリを新しくしてください')
    expect(pairBluetooth).not.toHaveBeenCalled()
    expect(claimSpy).not.toHaveBeenCalled()
  })

  it('★ 端末登録の QR は今までどおり。画面を離れたら受けない', async () => {
    await emit('qr-scanned', { value: 'https://alc.ippoan.org/device-claim?token=T1' })
    await vi.waitFor(() => expect(claimSpy).toHaveBeenCalledWith(expect.objectContaining({ registration_code: 'T1' })))
    await emit('qr-scanned', { value: 'CODE2' })
    await vi.waitFor(() => expect(claimSpy).toHaveBeenLastCalledWith(expect.objectContaining({ registration_code: 'CODE2' })))
    await emit('qr-scanned', { value: '' })
    expect(pairBluetooth).not.toHaveBeenCalled()
    wrapper!.unmount()
    wrapper = null
    await emit('qr-scanned', { value: 'CODE3' })
    await new Promise(r => setTimeout(r, 20))
    expect(claimSpy).toHaveBeenCalledTimes(2)
  })
})

describe('pages/index — 携帯で QR を読んで「携帯で点呼」に登録する (Refs ippoan/alc-app#1237)', () => {
  let wrapper: VueWrapper | null = null
  const setPhoneTenkoKey = vi.fn()
  const fetchSpy = vi.fn()
  const QR = 'https://alc.ippoan.org/phone-tenko-register?c=CODE'
  const banner = () => wrapper!.find('[data-testid="phone-register-result"]')
  const claims = () => fetchSpy.mock.calls.filter(c => String(c[0]).includes('/api/employee-phones/claim'))
  const emit = async (type: string, detail: unknown) => {
    window.dispatchEvent(new CustomEvent(type, { detail }))
    await nextTick()
  }

  beforeEach(async () => {
    setPhoneTenkoKey.mockClear()
    claimSpy.mockClear()
    fetchSpy.mockReset().mockImplementation(async () => new Response(JSON.stringify({ tenant_id: 'T', phone_id: 'P', key: 'K' }), { status: 200 }))
    vi.stubGlobal('fetch', fetchSpy)
    ;(window as any).Android = { setPhoneTenkoKey, unregisterPhoneTenko: vi.fn(), getPhoneTenkoState: () => '{"registered":false,"message":null}', getDeviceModel: () => 'Model X' }
    wrapper = await mountIndex('/?role=driver')
  })
  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    vi.unstubAllGlobals()
    delete (window as any).Android
  })

  it('★ 登録の QR なら鍵を受け取って橋へ渡し、結果を出す。端末の登録はしない', async () => {
    await emit('qr-scanned', { value: QR })
    expect(banner().classes()).toContain('bg-blue-700')
    await vi.waitFor(() => expect(setPhoneTenkoKey.mock.calls).toEqual([['T', 'P', 'K']]))
    expect(claims().map(c => JSON.parse(c[1].body))).toEqual([{ code: 'CODE', label: 'Model X' }])
    expect(claimSpy).not.toHaveBeenCalled()
    await emit('phone-tenko-result', { action: 'register', ok: true, message: 'この携帯を登録しました' })
    expect(banner().text()).toContain('この携帯を登録しました')
    expect(banner().classes()).toContain('bg-green-700')
    await wrapper!.find('[data-testid="phone-register-close"]').trigger('click')
    expect(banner().exists()).toBe(false)
  })

  it('★ 橋の無い古いアプリでは、コードを使わずに止める', async () => {
    ;(window as any).Android = {}
    await emit('qr-scanned', { value: QR })
    expect(banner().text()).toContain('アプリを新しくしてから')
    expect(claims()).toEqual([])
    expect(claimSpy).not.toHaveBeenCalled()
  })
})

describe('pages/index — 「携帯で点呼」の電波を出す画面 (Refs ippoan/alc-app#1237)', () => {
  let wrapper: VueWrapper | null = null
  const save = (enabled: boolean, deskMin: number | null) => localStorage.setItem('phone-tenko:v1', JSON.stringify({ enabled, deskMin }))
  const vm = () => wrapper!.vm as any
  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    localStorage.removeItem('phone-tenko:v1')
    authUser.value = null
  })

  it.each([['既定', null], ['合わせていない', [true, null]], ['オフ', [false, -55]]] as const)('★ 有効でない端末 (%s) では出さない', async (_n, saved) => {
    if (saved) save(...saved)
    wrapper = await mountIndex('/?role=driver')
    expect(phoneRadio.wanted()).toBe(false)
  })

  it('★ 運行者の画面なら、どのタブへ移っても出し続ける。運行管理者・管理者の画面では出さない', async () => {
    save(true, -55)
    wrapper = await mountIndex('/?role=driver')
    for (const tab of ['normal', 'device', 'it', 'tenko', 'normal']) {
      vm().driverSubTab = tab
      await nextTick()
      expect(phoneRadio.wanted()).toBe(true)
    }
    for (const role of ['manager', 'admin', 'tenko_desk']) {
      vm().activeRole = role
      await nextTick()
      expect(phoneRadio.wanted()).toBe(false)
    }
  })

  it('★ 溜めてある顔認証の送り直しを initApi の後に始める (Refs ippoan/alc-app#1324)', async () => {
    startSeatMatchResend.mockClear()
    initApiSpy.mockClear()
    wrapper = await mountIndex('/?role=manager')
    expect(startSeatMatchResend).toHaveBeenCalledTimes(1)
    expect(initApiSpy.mock.invocationCallOrder[0]!).toBeLessThan(startSeatMatchResend.mock.invocationCallOrder[0]!)
  })

  it('★ デモでは出さない', async () => {
    save(true, -55)
    wrapper = await mountIndex('/?role=driver&demo=1')
    expect(phoneRadio.wanted()).toBe(false)
  })

  it('★ 会社・ログインが変わったら、ためた答えを捨てさせる', async () => {
    wrapper = await mountIndex('/?role=driver')
    phoneRadio.resetAccount.mockClear()
    authUser.value = { id: 'u1', tenant_id: 't1' }
    await nextTick()
    expect(phoneRadio.resetAccount).toHaveBeenCalledTimes(1)
    // 同じ人の token の取り直しでは捨てない
    authUser.value = { id: 'u1', tenant_id: 't1' }
    await nextTick()
    expect(phoneRadio.resetAccount).toHaveBeenCalledTimes(1)
  })
})
