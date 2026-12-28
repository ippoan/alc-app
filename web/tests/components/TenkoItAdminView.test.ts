import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import TenkoItAdminView from '~/components/TenkoItAdminView.vue'
import TenkoManagerJudgmentPanel from '~/components/TenkoManagerJudgmentPanel.vue'
import { IT_TENKO_POLL_INTERVAL_MS } from '~/composables/useItTenkoCall'
import { MANAGER_DEVICE_AUTH_FAILED_MESSAGE, recordSeatManagerChange } from '~/utils/api'
import ItTenkoManagerCodeEntry from '~/components/ItTenkoManagerCodeEntry.vue'
import { devDeviceJwt } from '../helpers/dummy-jwt'
import { noteDeviceToken } from '~/utils/token-selection'
import { logoutSeatManager } from '~/utils/seat-manager-logout'
import { readReloadContext, resetReloadContext } from '~/composables/useKioskScreen'

// 運行管理者側の IT点呼 の受け画面 (Refs ippoan/alc-app#387)。
// 遠隔点呼とは別物: 運行管理者を席に登録 (社員番号だけ・顔認証なし) → 通話 → 判定。
// 判定者は「この席に登録された運行管理者」(useItTenkoManager。localStorage に id だけ) で、
// 運行管理者タブ・遠隔点呼が共有する ID (useManagerAuth) は引き継がない・書き込まない。
// 着信は `it-` で始まる部屋だけ、通話が成立しなかった分は「未完了の IT点呼」の一覧から確定する。

// --- API のモック ---

const getEmployeeByCodeMock = vi.fn()
const getEmployeeByIdMock = vi.fn()
const getEmployeesMock = vi.fn()
const getTenkoSessionMock = vi.fn()
const listTenkoSessionsMock = vi.fn()
const getMeasurementMock = vi.fn()
const lookupEmployeeByCardMock = vi.fn()

vi.mock('~/utils/api', async importOriginal => ({
  // 席の鍵が取れないときに `request()` が投げる文言。実物の定数をそのまま使う
  MANAGER_DEVICE_AUTH_FAILED_MESSAGE: (await importOriginal<typeof import('~/utils/api')>()).MANAGER_DEVICE_AUTH_FAILED_MESSAGE,
  getEmployeeByCode: (...args: unknown[]) => getEmployeeByCodeMock(...args),
  getEmployeeById: (...args: unknown[]) => getEmployeeByIdMock(...args),
  verifyPhoneTenkoAnswers: phoneVerify,
  getPhoneTenkoValues: vi.fn(),
  getEmployees: (...args: unknown[]) => getEmployeesMock(...args),
  getTenkoSession: (...args: unknown[]) => getTenkoSessionMock(...args),
  listTenkoSessions: (...args: unknown[]) => listTenkoSessionsMock(...args),
  getMeasurement: (...args: unknown[]) => getMeasurementMock(...args),
  lookupEmployeeByCard: (...args: unknown[]) => lookupEmployeeByCardMock(...args),
  submitManagerJudgment: vi.fn(),
  getDriverInfo: vi.fn(async () => null),
  recordSeatManagerChange: vi.fn(async () => ({ changed: true })),
}))

// --- composable のモック ---

const activeRoomsRef = ref<string[]>([])
// 着信として数える部屋 (実物は activeRooms から判定済みの部屋を除いた一覧)。本体のボタンの応答だけが読む
const callingRoomsRef = ref<string[]>([])
const startWatchingMock = vi.fn()
const stopWatchingMock = vi.fn()
const setJoinedMock = vi.fn()
const reloadRoomsMock = vi.fn(async () => true)
mockNuxtImport('useActiveRooms', () => () => ({
  activeRooms: activeRoomsRef,
  callingRooms: callingRoomsRef,
  start: startWatchingMock,
  stop: stopWatchingMock,
  setJoined: setJoinedMock,
  reload: reloadRoomsMock,
}))

const phoneVerify = vi.hoisted(() => vi.fn())
/** 形だけ正しい携帯の答え (`EVT PHONE`) */
const PHONE_ANSWER = 'ab'.repeat(25)
// 警告デバイス本体のボタンの押下の回数 (実物はシリアルの行から数える module の ref)
const buttonPressCountRef = ref(0)
// 警告デバイスが NFC で読んだカード (実物はシリアルの行から作る module の ref)
const cardReadRef = ref<{ seq: number, lookupId: string } | null>(null)
// 警告デバイスが繋がっているか (画面共有の部品を出すのは繋がっている席だけ)
const alarmConnectedRef = ref(false)
mockNuxtImport('useAlarmDevice', () => () => ({
  buttonPressCount: buttonPressCountRef,
  cardRead: cardReadRef,
  isConnected: alarmConnectedRef,
  phoneRead: ref(null), deviceInfo: ref(null), sendHceValue: () => false,
}))

// 席の鍵のトークンが、失敗の後に取れた回数 (実物は useManagerDeviceToken が数える module の ref)
const recoveredCountRef = ref(0)
mockNuxtImport('useManagerDeviceToken', () => () => ({ managerJwtRecoveredCount: recoveredCountRef }))

// 警告デバイスが切れて 2 分たったままか (実物は useAlarmWatch が数える module の ref)
const seatExpiredRef = ref(false)
// 点呼受付のログインを保っているか (実物は useDeskLogin)。既定は保っていない
const keptUntilRef = ref<number | null>(null)
mockNuxtImport('useDeskLoginControls', () => () => ({ keptUntil: keptUntilRef }))
mockNuxtImport('useSeatDisconnectGrace', () => () => ({ remainingSeconds: ref(null), expired: seatExpiredRef }))

// 通話の録画 (中身は useCallRecording.test.ts。Refs ippoan/alc-app#870)
const callRecStart = vi.fn()
const callRecStop = vi.fn(async () => {})
const callRecLevels = ref<{ mic: number | null, remote: number | null } | null>(null)
mockNuxtImport('useCallRecording', () => () => ({ start: callRecStart, stop: callRecStop, levels: callRecLevels }))

const remoteStreamRef = ref<MediaStream | null>(null)
const connectMock = vi.fn(async (..._args: unknown[]) => {})
const startStreamingMock = vi.fn(async () => {})
const disconnectMock = vi.fn()
mockNuxtImport('useWebRtc', () => (role: string) => {
  webRtcRoles.push(role)
  return {
    isConnected: ref(false),
    isPeerConnected: ref(false),
    remoteStream: remoteStreamRef,
    error: ref(null),
    connect: connectMock,
    startStreaming: startStreamingMock,
    disconnect: disconnectMock,
  }
})
const webRtcRoles: string[] = []

const cameraStartMock = vi.fn(async () => {})
const cameraStopMock = vi.fn()
mockNuxtImport('useCamera', () => () => ({
  stream: ref(null),
  videoRef: ref(null),
  isActive: ref(false),
  start: cameraStartMock,
  stop: cameraStopMock,
}))

// 指静脈の照合 (手順は useVeinEmployeeIdentify.test.ts の領分)。部品が渡した設定を控え、特定した人を渡すのはテストが行う。
// 作られた回数を数える = 本番の席で「同期も自動照合も走らない」ことの確認
type VeinOpts = Parameters<typeof import('~/composables/useVeinEmployeeIdentify').useVeinEmployeeIdentify>[0]
const veinInstances: VeinOpts[] = []
const veinState = { ready: ref(true), busy: ref(false), again: ref(false), error: ref<string | null>(null), reRegister: ref<string | null>(null) }
const veinIdentifyMock = vi.fn(async () => {})
const veinSyncMock = vi.fn()
mockNuxtImport('useVeinEmployeeIdentify', () => (opts: VeinOpts) => {
  veinInstances.push(opts)
  return { ...veinState, identify: veinIdentifyMock, sync: veinSyncMock }
})

// 指静脈の機体の音声の案内。ほかの口は実物のまま
const veinSayMock = vi.fn(async (_x: string) => {})
mockNuxtImport('useVeinSerial', original => () => ({ ...original(), say: veinSayMock }))

// USB でつないだ機体 (席の Vein Base) の行。画面が登録した受け口を控え、行はテストが流す
type HubEventHandler = (name: string, args: string[], source: string) => void
let hubCardHandler: HubEventHandler | null = null
const hubOffMock = vi.fn(() => { hubCardHandler = null })
mockNuxtImport('useUsbHub', () => () => ({
  nfc: { onEvent: (cb: HubEventHandler) => { hubCardHandler = cb; return hubOffMock } },
}))

// 席の運行管理者 (useItTenkoManager) と共有の ID (useManagerAuth) は実物を使う

const MANAGER_KEY = 'alc_it_tenko_manager_id'
const MANAGER = { id: 'mgr-1', name: '運行 管理', role: ['manager'] }

// --- データ ---

const flush = () => new Promise(resolve => setTimeout(resolve, 0))

function makeSession(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id, tenant_id: 't-1', employee_id: 'emp-1', tenko_type: 'normal', status: 'completed',
    tenko_method: 'IT点呼',
    alcohol_result: 'normal', alcohol_value: 0, temperature: 36.5, systolic: 120, diastolic: 80,
    started_at: '2026-09-30T23:00:00Z', created_at: '2026-09-30T22:59:00Z',
    manager_judgment: null, manager_judgment_reason: null, manager_judgment_by: null,
    manager_judgment_method: null,
    ...overrides,
  }
}

// 席の運行管理者 mgr-1 も一覧にいる (顔は未登録 = 「通話する」で顔を確かめずに開く。顔の確認は専用の節)
const EMPLOYEES = [
  { id: 'emp-1', name: '山田 太郎', role: ['driver'] },
  { id: 'emp-2', name: '佐藤 花子', role: ['driver'] },
  { ...MANAGER },
]

type Wrapper = Awaited<ReturnType<typeof mountView>>

async function mountView(extraStubs: Record<string, unknown> = {}) {
  const wrapper = await mountSuspended(TenkoItAdminView, {
    global: {
      stubs: {
        ...extraStubs,
        TenkoVideoCall: { props: ['audioLevels'], template: '<div data-testid="video-call" :data-levels="JSON.stringify(audioLevels)"><slot name="below-pip" /></div>' },
        TenkoDriverInfoPanel: { props: ['scope'], template: '<div data-testid="driver-info" :data-scope="scope" />' },
        // 画面共有を見る部品 (中身は ScreenShareAdminView.test.ts)。ここは出すか・渡す値・排他だけを見る
        ScreenShareAdminView: {
          props: ['disabled'],
          emits: ['update:viewing'],
          template: '<div data-testid="screen-share-view" :data-disabled="String(disabled)" />',
        },
      },
    },
  })
  await flush()
  await wrapper.vm.$nextTick()
  return wrapper
}

const incoming = (w: Wrapper) => w.find('[data-testid="it-incoming"]')
const pendingRows = (w: Wrapper) => w.findAll('[data-testid="it-pending-row"]')
const idModal = (w: Wrapper) => w.find('[data-testid="it-manager-id"]')
const card = (w: Wrapper) => w.find('[data-testid="it-manager-card"]')
const changeButton = (w: Wrapper) => card(w).findAll('button').find(b => b.text() === '変更')!
const panel = (w: Wrapper) => w.findComponent(TenkoManagerJudgmentPanel)

async function click(el: { trigger: (e: string) => Promise<unknown> }, w: Wrapper) {
  await el.trigger('click')
  await flush()
  await w.vm.$nextTick()
}

/** 社員番号のキーパッドで打つ (先に「全部消す」。数字以外は打てないので飛ばす) */
async function typeCode(root: { find: (sel: string) => { trigger: (e: string) => Promise<unknown> } }, code: string) {
  await root.find('[data-key="clear"]').trigger('click')
  for (const c of code.replace(/\D/g, '')) await root.find(`[data-key="${c}"]`).trigger('click')
}

async function submitManagerCode(w: Wrapper, code: string) {
  await typeCode(idModal(w), code)
  await click(idModal(w).findAll('button').find(b => b.text() === '次へ')!, w)
}

async function registerOnCard(w: Wrapper, code: string) {
  await typeCode(card(w), code)
  await click(card(w).findAll('button').find(b => b.text() === '登録')!, w)
}

beforeEach(() => {
  vi.clearAllMocks()
  veinInstances.length = 0
  veinSayMock.mockImplementation(async () => {})
  // 既定: 指静脈の機体はつながっていない (入口は描かれない)。指静脈の節で true にする
  veinState.ready.value = false
  veinState.busy.value = false
  veinState.again.value = false
  veinState.error.value = null
  noteDeviceToken('manager-device', null)
  webRtcRoles.length = 0
  activeRoomsRef.value = []
  callingRoomsRef.value = []
  cardReadRef.value = null
  seatExpiredRef.value = false
  alarmConnectedRef.value = false
  recoveredCountRef.value = 0
  // 既定: この席には運行管理者 mgr-1 が登録済み
  localStorage.clear()
  localStorage.setItem(MANAGER_KEY, 'mgr-1')
  getEmployeeByIdMock.mockResolvedValue(MANAGER)
  useManagerAuth().authenticatedManagerId.value = null
  connectMock.mockImplementation(async () => {})
  reloadRoomsMock.mockImplementation(async () => true)
  getEmployeesMock.mockResolvedValue(EMPLOYEES)
  listTenkoSessionsMock.mockResolvedValue({ sessions: [], total: 0, page: 1, per_page: 50 })
  getTenkoSessionMock.mockImplementation(async (id: string) => makeSession(id))
  // マイクは断られたことにする (映像だけで続ける経路。MediaStream を組まずに済む)
  Object.defineProperty(navigator, 'mediaDevices', {
    value: { getUserMedia: vi.fn(async () => { throw new Error('denied') }) },
    configurable: true,
  })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('TenkoItAdminView — 一覧', () => {
  it('部屋の監視は mount で 1 回始め、unmount で 1 回だけ止める (参照カウントを余分に減らさない)', async () => {
    const w = await mountView()
    expect(startWatchingMock).toHaveBeenCalledTimes(1)
    expect(stopWatchingMock).not.toHaveBeenCalled()
    w.unmount()
    expect(startWatchingMock).toHaveBeenCalledTimes(1)
    expect(stopWatchingMock).toHaveBeenCalledTimes(1)
  })

  it('着信の一覧には it- で始まる部屋だけが出る', async () => {
    activeRoomsRef.value = ['session-9', 'it-session-1', 'screen-abc', 'it-']
    const w = await mountView()
    const buttons = incoming(w).findAll('button')
    expect(buttons).toHaveLength(1)
    expect(buttons[0]!.text()).toBe('通話する')
    expect(incoming(w).text()).toContain('it-session-1')
    expect(incoming(w).text()).not.toContain('session-9')
    expect(incoming(w).text()).not.toContain('screen-abc')
    expect(incoming(w).text()).toContain('(1件)')
    w.unmount()
  })

  it('着信が無ければその旨を出す', async () => {
    activeRoomsRef.value = ['session-9']
    const w = await mountView()
    expect(incoming(w).findAll('button')).toHaveLength(0)
    expect(incoming(w).text()).toContain('通話を待っている IT点呼 はありません')
    w.unmount()
  })

  it('未完了の一覧は IT点呼 + 判定未確定の filter と、席の鍵の口 (manager-device) で引く', async () => {
    const w = await mountView()
    expect(listTenkoSessionsMock).toHaveBeenCalledWith(
      { tenko_method: 'IT点呼', judgment_pending: true, per_page: 50 },
      'manager-device',
    )
    expect(getEmployeesMock).toHaveBeenCalledWith('manager-device')
    expect(w.text()).toContain('未完了の IT点呼 はありません')
    w.unmount()
  })

  it('未完了の行: 乗務員名を出し、部屋が在る行にだけ「通話中」と「通話する」', async () => {
    activeRoomsRef.value = ['it-session-1', 'session-2']
    listTenkoSessionsMock.mockResolvedValue({
      sessions: [makeSession('session-1'), makeSession('session-2', { employee_id: 'emp-2' })],
      total: 2, page: 1, per_page: 50,
    })
    const w = await mountView()
    const rows = pendingRows(w)
    expect(rows).toHaveLength(2)
    expect(rows[0]!.text()).toContain('山田 太郎')
    expect(rows[0]!.text()).toContain('通話中')
    expect(rows[0]!.find('button').text()).toBe('通話する')
    // 遠隔点呼の部屋 (記録の id そのまま) は IT点呼 の通話ではない
    expect(rows[1]!.text()).toContain('佐藤 花子')
    expect(rows[1]!.text()).not.toContain('通話中')
    expect(rows[1]!.find('button').text()).toBe('通話なしで確定する')
    // 着信の行にも、未完了の一覧に在る記録なら乗務員名が出る
    expect(incoming(w).text()).toContain('山田 太郎')
    w.unmount()
  })

  it('乗務員の名前が引けなくても一覧は出す', async () => {
    getEmployeesMock.mockRejectedValue(new Error('API エラー (403)'))
    listTenkoSessionsMock.mockResolvedValue({ sessions: [makeSession('session-1')], total: 1, page: 1, per_page: 50 })
    const w = await mountView()
    expect(pendingRows(w)).toHaveLength(1)
    expect(pendingRows(w)[0]!.text()).toContain('emp-1')
    w.unmount()
  })

  it('一覧の取得に失敗したらエラー文を出す (403 等。理由が利用者向けでない失敗は固定の文言)', async () => {
    listTenkoSessionsMock.mockRejectedValue(new Error('API エラー (403)'))
    const w = await mountView()
    expect(w.text()).toContain('未完了の IT点呼 の取得に失敗しました')
    expect(w.text()).not.toContain('API エラー')
    expect(pendingRows(w)).toHaveLength(0)
    w.unmount()
  })

  it('★ 席の鍵が取れないとき、一覧のエラーに request() の文言をそのまま出す', async () => {
    listTenkoSessionsMock.mockRejectedValue(new Error(MANAGER_DEVICE_AUTH_FAILED_MESSAGE))
    const w = await mountView()
    expect(w.find('[data-testid="it-pending"]').text()).toContain(MANAGER_DEVICE_AUTH_FAILED_MESSAGE)
    expect(w.text()).not.toContain('未完了の IT点呼 の取得に失敗しました')
    expect(pendingRows(w)).toHaveLength(0)
    w.unmount()
  })

  it('★ 席の鍵が取れないとき、枠からの登録のエラーにも同じ文言を出す (「見つかりません」にしない)', async () => {
    localStorage.clear()
    const w = await mountView()
    getEmployeeByCodeMock.mockRejectedValueOnce(new Error(MANAGER_DEVICE_AUTH_FAILED_MESSAGE))
    await registerOnCard(w, '001')
    expect(card(w).find('[data-testid="it-manager-card-error"]').text()).toBe(MANAGER_DEVICE_AUTH_FAILED_MESSAGE)
    expect(localStorage.getItem(MANAGER_KEY)).toBeNull()
    w.unmount()
  })

  it('「更新」と部屋の増減で未完了の一覧を取り直す (周期の取得はしない)', async () => {
    const w = await mountView()
    expect(listTenkoSessionsMock).toHaveBeenCalledTimes(1)
    expect(reloadRoomsMock).toHaveBeenCalledTimes(1)

    await click(w.findAll('button').find(b => b.text() === '更新')!, w)
    expect(listTenkoSessionsMock).toHaveBeenCalledTimes(2)
    expect(reloadRoomsMock).toHaveBeenCalledTimes(2)

    activeRoomsRef.value = ['it-session-1']
    await flush()
    expect(listTenkoSessionsMock).toHaveBeenCalledTimes(3)
    w.unmount()
  })

  // 警告デバイスを繋ぐ前に画面を開いた・USB を抜いて繋ぎ直した後、文言が出たままにならないこと
  it('★ 席の鍵の文言が出ている → 席の鍵が取れた → 読み直して文言が消え、一覧と乗務員名が出る', async () => {
    listTenkoSessionsMock.mockRejectedValue(new Error(MANAGER_DEVICE_AUTH_FAILED_MESSAGE))
    getEmployeesMock.mockRejectedValue(new Error(MANAGER_DEVICE_AUTH_FAILED_MESSAGE))
    const w = await mountView()
    expect(w.find('[data-testid="it-pending"]').text()).toContain(MANAGER_DEVICE_AUTH_FAILED_MESSAGE)
    expect(listTenkoSessionsMock).toHaveBeenCalledTimes(1)
    expect(getEmployeesMock).toHaveBeenCalledTimes(1)

    listTenkoSessionsMock.mockResolvedValue({ sessions: [makeSession('session-1')], total: 1, page: 1, per_page: 50 })
    getEmployeesMock.mockResolvedValue(EMPLOYEES)
    recoveredCountRef.value += 1
    await flush()
    await w.vm.$nextTick()

    expect(listTenkoSessionsMock).toHaveBeenCalledTimes(2)
    expect(getEmployeesMock).toHaveBeenCalledTimes(2)
    expect(getEmployeesMock).toHaveBeenLastCalledWith('manager-device')
    expect(w.text()).not.toContain(MANAGER_DEVICE_AUTH_FAILED_MESSAGE)
    expect(pendingRows(w)).toHaveLength(1)
    expect(pendingRows(w)[0]!.text()).toContain('山田 太郎')
    w.unmount()
  })

  it('席の鍵が取れた回数が変わらなければ読み直さない (mount の時点の値では走らない)', async () => {
    recoveredCountRef.value = 3
    listTenkoSessionsMock.mockRejectedValue(new Error(MANAGER_DEVICE_AUTH_FAILED_MESSAGE))
    const w = await mountView()
    await flush()
    expect(listTenkoSessionsMock).toHaveBeenCalledTimes(1)
    expect(getEmployeesMock).toHaveBeenCalledTimes(1)
    expect(w.find('[data-testid="it-pending"]').text()).toContain(MANAGER_DEVICE_AUTH_FAILED_MESSAGE)
    w.unmount()
  })

  it('★ 席の鍵が取れても、席の運行管理者は引き直さない (出ている名前が変わらない)', async () => {
    const w = await mountView()
    expect(card(w).text()).toContain('運行 管理')
    expect(getEmployeeByIdMock).toHaveBeenCalledTimes(1)

    // 引き直していたら失敗して名前が消える
    getEmployeeByIdMock.mockRejectedValue(new Error(MANAGER_DEVICE_AUTH_FAILED_MESSAGE))
    recoveredCountRef.value += 1
    await flush()
    await w.vm.$nextTick()

    expect(listTenkoSessionsMock).toHaveBeenCalledTimes(2)
    expect(getEmployeeByIdMock).toHaveBeenCalledTimes(1)
    expect(card(w).text()).toContain('運行 管理')
    expect(localStorage.getItem(MANAGER_KEY)).toBe('mgr-1')
    w.unmount()
  })

  // 画面の更新 (再読み込み) の直後は警告デバイスが繋がる前に名前を取りに行って失敗する
  it('★ 名前が引けていない席は、席の鍵が取れたら運行管理者を引き直して名前が出る', async () => {
    getEmployeeByIdMock.mockRejectedValueOnce(new Error(MANAGER_DEVICE_AUTH_FAILED_MESSAGE))
    const w = await mountView()
    expect(card(w).find('[data-testid="it-manager-name"]').text()).toBe('(名前を取得できません)')
    expect(getEmployeeByIdMock).toHaveBeenCalledTimes(1)

    recoveredCountRef.value += 1
    await flush()
    await w.vm.$nextTick()

    expect(getEmployeeByIdMock).toHaveBeenCalledTimes(2)
    expect(getEmployeeByIdMock).toHaveBeenLastCalledWith('mgr-1', 'manager-device')
    expect(card(w).text()).toContain('運行 管理')
    w.unmount()
  })

  it('名前を引いている途中に席の鍵が取れても、重ねて引き直さない', async () => {
    getEmployeeByIdMock.mockImplementation(() => new Promise(() => {}))
    const w = await mountView()
    expect(getEmployeeByIdMock).toHaveBeenCalledTimes(1)
    recoveredCountRef.value += 1
    await flush()
    expect(getEmployeeByIdMock).toHaveBeenCalledTimes(1)
    w.unmount()
  })

  it('未登録の席は、席の鍵が取れても運行管理者を引きに行かない', async () => {
    localStorage.removeItem(MANAGER_KEY)
    const w = await mountView()
    recoveredCountRef.value += 1
    await flush()
    expect(getEmployeeByIdMock).not.toHaveBeenCalled()
    w.unmount()
  })

  it('取り直しが重なったら、後から始めた方の結果を採る', async () => {
    let resolveFirst!: (v: unknown) => void
    listTenkoSessionsMock.mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve }))
    const w = await mountView()
    // 1 回目が返る前に部屋が増えて、2 回目が始まる (取得中は「更新」は押せない)
    expect(w.findAll('button').find(b => b.text() === '更新')!.attributes('disabled')).toBeDefined()
    listTenkoSessionsMock.mockResolvedValue({ sessions: [makeSession('session-2')], total: 1, page: 1, per_page: 50 })
    activeRoomsRef.value = ['it-session-2']
    await flush()
    await w.vm.$nextTick()
    expect(pendingRows(w)).toHaveLength(1)

    resolveFirst({ sessions: [], total: 0, page: 1, per_page: 50 })
    await flush()
    await w.vm.$nextTick()
    expect(pendingRows(w)).toHaveLength(1)
    w.unmount()
  })
})

describe('TenkoItAdminView — この席の運行管理者 (上部の枠)', () => {
  it('保存済みの id が在れば名前を出し、着信を押しても ID を聞かずに開く', async () => {
    activeRoomsRef.value = ['it-session-1']
    const w = await mountView()
    expect(getEmployeeByIdMock).toHaveBeenCalledWith('mgr-1', 'manager-device')
    expect(card(w).text()).toContain('いまの運行管理者:')
    expect(card(w).find('[data-testid="it-manager-name"]').text()).toBe('運行 管理')
    expect(card(w).find('[data-testid="it-manager-code-entry"]').exists()).toBe(false)

    await click(incoming(w).find('button'), w)
    expect(idModal(w).exists()).toBe(false)
    expect(getEmployeeByCodeMock).not.toHaveBeenCalled()
    expect(connectMock).toHaveBeenCalledTimes(1)
    expect(panel(w).props('managerId')).toBe('mgr-1')
    w.unmount()
  })

  it('名前を取り直しているあいだは「確認中」、取れなければその旨を出す (id は残る)', async () => {
    let reject!: (e: unknown) => void
    getEmployeeByIdMock.mockImplementation(() => new Promise((_r, rj) => { reject = rj }))
    const w = await mountView()
    expect(card(w).find('[data-testid="it-manager-name"]').text()).toBe('確認中...')

    reject(new Error('network'))
    await flush()
    await w.vm.$nextTick()
    expect(card(w).find('[data-testid="it-manager-name"]').text()).toBe('(名前を取得できません)')
    expect(localStorage.getItem(MANAGER_KEY)).toBe('mgr-1')
    w.unmount()
  })

  it('未登録なら枠に入力が出て、着信が無くても登録できる → 名前が出て席に残る', async () => {
    localStorage.clear()
    getEmployeeByCodeMock.mockResolvedValue({ id: 'mgr-2', name: '点呼 次郎', role: ['manager'] })
    const w = await mountView()
    expect(getEmployeeByIdMock).not.toHaveBeenCalled()
    expect(card(w).find('[data-testid="it-manager-code-entry"]').exists()).toBe(true)
    expect(card(w).text()).not.toContain('いまの運行管理者')
    // 空の入力では照会しない
    expect(card(w).findAll('button').find(b => b.text() === '登録')!.attributes('disabled')).toBeDefined()
    await card(w).find('[data-testid="it-manager-code-submit"]').trigger('click')
    await flush()
    expect(getEmployeeByCodeMock).not.toHaveBeenCalled()

    await registerOnCard(w, ' 001 ')
    expect(getEmployeeByCodeMock).toHaveBeenCalledWith('001', 'manager-device')
    expect(card(w).find('[data-testid="it-manager-name"]').text()).toBe('点呼 次郎')
    expect(card(w).find('[data-testid="it-manager-code-entry"]').exists()).toBe(false)
    expect(localStorage.getItem(MANAGER_KEY)).toBe('mgr-2')
    // 登録しただけでは何も開かない
    expect(connectMock).not.toHaveBeenCalled()
    expect(w.find('[data-testid="it-opened"]').exists()).toBe(false)
    w.unmount()
  })

  it('枠からの登録: 権限なし・見つからないはエラーの 1 行を出して未登録のまま', async () => {
    localStorage.clear()
    const w = await mountView()
    getEmployeeByCodeMock.mockResolvedValueOnce({ id: 'emp-1', name: '山田 太郎', role: ['driver'] })
    await registerOnCard(w, '003')
    expect(card(w).find('[data-testid="it-manager-card-error"]').text()).toBe('山田 太郎さんには運行管理者の権限がありません')

    getEmployeeByCodeMock.mockRejectedValueOnce(new Error('API エラー (404)'))
    await registerOnCard(w, '999')
    expect(card(w).find('[data-testid="it-manager-card-error"]').text()).toContain('社員番号「999」の乗務員が見つかりません')
    expect(card(w).find('[data-testid="it-manager-code-entry"]').exists()).toBe(true)
    expect(localStorage.getItem(MANAGER_KEY)).toBeNull()
    w.unmount()
  })

  it('「変更」で入力に戻り、保存が消える', async () => {
    const w = await mountView()
    expect(changeButton(w).attributes('disabled')).toBeUndefined()
    await click(changeButton(w), w)
    expect(card(w).find('[data-testid="it-manager-code-entry"]').exists()).toBe(true)
    expect(card(w).text()).not.toContain('いまの運行管理者')
    expect(localStorage.getItem(MANAGER_KEY)).toBeNull()
    w.unmount()
  })

  it('★ 離れた所からのログアウトで「変更」と同じく入力に戻る。遠隔点呼・電話の途中は断る。画面を閉じたら口を下ろす', async () => {
    const w = await mountView()
    await w.setProps({ blocked: true })
    expect(logoutSeatManager()).toBe('busy')
    expect(card(w).text()).toContain('いまの運行管理者')
    await w.setProps({ blocked: false })
    expect(logoutSeatManager()).toBe('done')
    await w.vm.$nextTick()
    expect(card(w).find('[data-testid="it-manager-code-entry"]').exists()).toBe(true)
    expect(localStorage.getItem(MANAGER_KEY)).toBeNull()
    await w.setProps({ blocked: true })
    w.unmount()
    expect(logoutSeatManager()).toBe('none')
  })

  it('点呼を開いている間 (繋いでいる途中を含む) は「変更」が押せない', async () => {
    activeRoomsRef.value = ['it-session-1']
    let resolveConnect!: () => void
    connectMock.mockImplementation(() => new Promise<void>((resolve) => { resolveConnect = resolve }))
    const w = await mountView()
    await click(incoming(w).find('button'), w)
    // 繋いでいる途中
    expect(changeButton(w).attributes('disabled')).toBeDefined()

    resolveConnect()
    await flush()
    await w.vm.$nextTick()
    expect(w.find('[data-testid="it-opened"]').exists()).toBe(true)
    expect(changeButton(w).attributes('disabled')).toBeDefined()

    await click(w.findAll('button').find(b => b.text() === '通話終了')!, w)
    expect(changeButton(w).attributes('disabled')).toBeUndefined()
    w.unmount()
  })

  it('運行管理者タブ・遠隔点呼の共有の ID が在っても、席に登録が無ければ ID を聞く。登録しても共有の ID は変わらない', async () => {
    localStorage.clear()
    const shared = useManagerAuth()
    shared.authenticatedManagerId.value = 'shared-mgr'
    activeRoomsRef.value = ['it-session-1']
    getEmployeeByCodeMock.mockResolvedValue({ id: 'mgr-2', name: '点呼 次郎', role: ['manager'] })
    const w = await mountView()
    expect(card(w).find('[data-testid="it-manager-code-entry"]').exists()).toBe(true)

    await click(incoming(w).find('button'), w)
    expect(idModal(w).exists()).toBe(true)
    expect(connectMock).not.toHaveBeenCalled()

    await submitManagerCode(w, '001')
    expect(panel(w).props('managerId')).toBe('mgr-2')
    expect(shared.authenticatedManagerId.value).toBe('shared-mgr')
    w.unmount()
  })
})

describe('TenkoItAdminView — 未登録のまま開こうとしたとき (モーダル)', () => {
  it('★ 確認の説明は「顔認証の一覧から選ぶか、指静脈をしてください」(テンキーはその下に残す)', async () => {
    localStorage.clear()
    activeRoomsRef.value = ['it-session-1']
    const w = await mountView()
    await click(incoming(w).find('button'), w)
    expect(idModal(w).find('[data-testid="it-manager-id-hint"]').text()).toBe('顔認証の一覧から選ぶか、指静脈をしてください')
    expect(idModal(w).find('[data-key="clear"]').exists()).toBe(true)
    w.unmount()
  })

  beforeEach(() => {
    localStorage.clear()
    activeRoomsRef.value = ['it-session-1']
  })

  it('未登録で着信を押すと社員番号を聞く。manager は席に登録され、そのまま通話へ進む', async () => {
    getEmployeeByCodeMock.mockResolvedValue({ id: 'mgr-2', name: '点呼 次郎', role: ['manager'] })
    const w = await mountView()
    await click(incoming(w).find('button'), w)
    expect(idModal(w).exists()).toBe(true)
    expect(connectMock).not.toHaveBeenCalled()

    await submitManagerCode(w, ' 001 ')
    expect(getEmployeeByCodeMock).toHaveBeenCalledWith('001', 'manager-device')
    expect(idModal(w).exists()).toBe(false)
    expect(connectMock).toHaveBeenCalledTimes(1)
    expect(connectMock.mock.calls[0]![1]).toBe('it-session-1')
    // 席に登録され、判定パネルへはその id が渡る
    expect(localStorage.getItem(MANAGER_KEY)).toBe('mgr-2')
    expect(card(w).find('[data-testid="it-manager-name"]').text()).toBe('点呼 次郎')
    expect(panel(w).props('managerId')).toBe('mgr-2')
    w.unmount()
  })

  it('未登録で未完了の行 (通話なし) を押しても同じ: 登録 → そのまま開く', async () => {
    activeRoomsRef.value = []
    listTenkoSessionsMock.mockResolvedValue({ sessions: [makeSession('session-2')], total: 1, page: 1, per_page: 50 })
    getEmployeeByCodeMock.mockResolvedValue({ id: 'adm-1', name: '管理 者', role: ['admin'] })
    const w = await mountView()
    await click(pendingRows(w)[0]!.find('button'), w)
    expect(idModal(w).exists()).toBe(true)

    await submitManagerCode(w, '002')
    expect(idModal(w).exists()).toBe(false)
    expect(connectMock).not.toHaveBeenCalled()
    expect(w.find('[data-testid="it-opened"]').text()).toContain('通話なしで確定する IT点呼')
    expect(panel(w).props('managerId')).toBe('adm-1')
    w.unmount()
  })

  it('manager / admin でなければエラーで止まる (登録も通話もしない)', async () => {
    getEmployeeByCodeMock.mockResolvedValue({ id: 'emp-1', name: '山田 太郎', role: ['driver'] })
    const w = await mountView()
    await click(incoming(w).find('button'), w)
    await submitManagerCode(w, '003')
    expect(idModal(w).text()).toContain('山田 太郎さんには運行管理者の権限がありません')
    expect(localStorage.getItem(MANAGER_KEY)).toBeNull()
    expect(connectMock).not.toHaveBeenCalled()
    w.unmount()
  })

  it('社員番号が見つからなければその旨を出す', async () => {
    getEmployeeByCodeMock.mockRejectedValue(new Error('API エラー (404)'))
    const w = await mountView()
    await click(incoming(w).find('button'), w)
    await submitManagerCode(w, '999')
    expect(idModal(w).text()).toContain('社員番号「999」の乗務員が見つかりません')
    expect(connectMock).not.toHaveBeenCalled()
    w.unmount()
  })

  it('空の入力では照会しない。キャンセルで閉じる', async () => {
    const w = await mountView()
    await click(incoming(w).find('button'), w)
    await idModal(w).find('[data-testid="it-manager-code-submit"]').trigger('click')
    await flush()
    expect(getEmployeeByCodeMock).not.toHaveBeenCalled()

    await click(idModal(w).findAll('button').find(b => b.text() === 'キャンセル')!, w)
    expect(idModal(w).exists()).toBe(false)
    expect(connectMock).not.toHaveBeenCalled()
    w.unmount()
  })

  it('照会を待つあいだにキャンセルされたら、登録はするが開かない', async () => {
    let resolveLookup!: (v: unknown) => void
    getEmployeeByCodeMock.mockImplementation(() => new Promise((resolve) => { resolveLookup = resolve }))
    const w = await mountView()
    await click(incoming(w).find('button'), w)
    await submitManagerCode(w, '001')
    await click(idModal(w).findAll('button').find(b => b.text() === 'キャンセル')!, w)

    resolveLookup({ id: 'mgr-2', name: '点呼 次郎', role: ['manager'] })
    await flush()
    await w.vm.$nextTick()
    expect(connectMock).not.toHaveBeenCalled()
    expect(card(w).find('[data-testid="it-manager-name"]').text()).toBe('点呼 次郎')
    w.unmount()
  })
})

describe('TenkoItAdminView — 通話', () => {
  beforeEach(() => {
    activeRoomsRef.value = ['it-session-1']
  })

  it('★ IT点呼 のテスト着信: 記録を引かず見本で全画面を開き、判定は保存しない (dryRun)。録画しない', async () => {
    activeRoomsRef.value = ['seat-test-alarm-0123456789abcdef_itabc']
    const w = await mountView()
    expect(incoming(w).text()).toContain('テスト着信 (見本)')
    await click(incoming(w).find('button'), w)
    expect(connectMock.mock.calls[0]![1]).toBe('seat-test-alarm-0123456789abcdef_itabc')
    expect(getTenkoSessionMock).not.toHaveBeenCalled()
    expect(callRecStart).not.toHaveBeenCalled()
    expect(w.find('[data-testid="it-call-title"]').text()).toContain('テスト着信')
    expect(w.find('[data-testid="it-facts-grid"]').text()).toContain('見本 運転者')
    expect(w.find('[data-testid="it-facts-grid"]').text()).toContain('124/78 mmHg')
    expect(panel(w).props('dryRun')).toBe(true)
    expect(w.findAll('button').some(b => b.text() === '運転者情報')).toBe(false)
    w.unmount()
  })

  it('「通話する」で部屋の id のまま繋ぎ、参加中の部屋を立てる。顔認証は出ない', async () => {
    const w = await mountView()
    expect(webRtcRoles).toEqual(['admin'])
    await click(incoming(w).find('button'), w)

    expect(cameraStartMock).toHaveBeenCalledWith('user')
    expect(connectMock).toHaveBeenCalledTimes(1)
    expect(String(connectMock.mock.calls[0]![0])).toMatch(/^wss?:/)
    expect(connectMock.mock.calls[0]![1]).toBe('it-session-1')
    // token なしの迂回も path の指定もしない (開発用の印の扱いは useWebRtc の中)
    expect(connectMock.mock.calls[0]).toHaveLength(2)
    expect(setJoinedMock).toHaveBeenLastCalledWith('it-session-1')
    // ★ 録画は点呼の記録の id (接頭辞なし) と席の鍵で、送り始めた後に始める (#870)
    expect(callRecStart).toHaveBeenCalledTimes(1)
    expect(callRecStart).toHaveBeenCalledWith({
      sessionId: 'session-1', side: 'manager', localAudio: null, remoteStream: remoteStreamRef, scope: 'manager-device',
    })

    // 点呼の記録は接頭辞を剥がした id で、席の鍵の口から引く
    expect(getTenkoSessionMock).toHaveBeenCalledWith('session-1', 'manager-device')
    // 判定の送信も、運転者情報の取得も席の鍵の口
    expect(panel(w).props('scope')).toBe('manager-device')
    await click(w.findAll('button').find(b => b.text() === '運転者情報')!, w)
    expect(w.find('[data-testid="driver-info"]').attributes('data-scope')).toBe('manager-device')
    expect(w.find('[data-testid="it-opened"]').text()).toContain('通話中の IT点呼')
    expect(w.find('[data-testid="it-opened"]').text()).toContain('山田 太郎')
    expect(w.find('[data-testid="it-opened"]').text()).toContain('正常')
    expect(w.find('[data-testid="it-opened"]').text()).toContain('36.5°C')
    expect(w.find('[data-testid="it-opened"]').text()).toContain('120/80 mmHg')
    // ★ 遠隔点呼と同じ全画面: 点呼の情報は映像の下の列に 2 列で (最小化できる)、判定は下の帯に大きく
    expect(w.find('[data-testid="it-opened"]').classes()).toEqual(expect.arrayContaining(['fixed', 'inset-0']))
    expect(w.find('[data-testid="video-call"] [data-testid="it-facts-grid"]').exists()).toBe(true)
    expect(w.find('[data-testid="it-call-judgment"]').exists()).toBe(true)
    expect(panel(w).props('large')).toBe(true)
    expect(panel(w).props('defaultMethod')).toBe('it')
    const toggle = w.find('[data-testid="it-call-side-toggle"]')
    await toggle.trigger('click')
    expect(w.find('[data-testid="it-call-side-body"]').attributes('style')).toContain('display: none')
    expect(toggle.text()).toBe('開く')
    await toggle.trigger('click')
    expect(toggle.text()).toBe('最小化')

    // 顔認証なし・測定の詳細 (鍵では 403) も引かない
    expect(w.find('[data-testid="video-call"]').exists()).toBe(true)
    // 通話画面に音量を渡す (#870)
    callRecLevels.value = { mic: -20, remote: -35 }
    await flushPromises()
    expect(JSON.parse(w.find('[data-testid="video-call"]').attributes('data-levels')!)).toEqual({ mic: -20, remote: -35 })
    callRecLevels.value = null
    expect(w.findComponent({ name: 'FaceAuth' }).exists()).toBe(false)
    expect(w.text()).not.toContain('顔認証')
    expect(getMeasurementMock).not.toHaveBeenCalled()
    w.unmount()
  })

  it('★ 点呼受付で並べた遠隔点呼が通話中 (blocked) の間は開かず理由を出す。開いている間は busy を知らせる', async () => {
    const w = await mountView()
    expect(w.emitted('busy')!.at(-1)).toEqual([false])
    await w.setProps({ blocked: true })
    await click(incoming(w).find('button'), w)
    expect(cameraStartMock).not.toHaveBeenCalled()
    expect(w.find('[data-testid="it-blocked-by-remote"]').text()).toContain('ほかの通話中')
    await w.setProps({ blocked: false })
    expect(w.find('[data-testid="it-blocked-by-remote"]').exists()).toBe(false)
    await click(incoming(w).find('button'), w)
    expect(cameraStartMock).toHaveBeenCalledTimes(1)
    expect(w.emitted('busy')!.at(-1)).toEqual([true])
    w.unmount()
  })

  it('★ 点呼受付 (remoteRooms あり) は遠隔の部屋も着信に並べて印で分け、遠隔の行は remoteCall を出す', async () => {
    const w = await mountView()
    await w.setProps({ remoteRooms: ['session-9'] })
    const rows = w.findAll('[data-testid="it-incoming-row"]')
    expect(rows.map(r => r.attributes('data-kind'))).toEqual(['remote', 'it'])
    expect(rows[0]!.text()).toContain('遠隔')
    expect(rows[1]!.text()).toContain('IT')
    expect(w.find('[data-testid="it-incoming"] h3').text()).toContain('2件')
    await click(rows[0]!.find('button'), w)
    // 遠隔点呼も席の確認を出す (顔か指静脈で確かめてから渡す。中身は「点呼受付の遠隔点呼」の節)
    expect(w.find('[data-testid="it-call-confirm"] h3').text()).toBe('遠隔点呼 の着信')
    expect(w.emitted('remoteCall')).toBeUndefined()
    expect(cameraStartMock).not.toHaveBeenCalled()
    w.unmount()
  })

  it('未完了の行でも、部屋が在れば着信と同じ動き (通話する)', async () => {
    listTenkoSessionsMock.mockResolvedValue({ sessions: [makeSession('session-1')], total: 1, page: 1, per_page: 50 })
    const w = await mountView()
    await click(pendingRows(w)[0]!.find('button'), w)
    expect(connectMock.mock.calls[0]![1]).toBe('it-session-1')
    expect(setJoinedMock).toHaveBeenLastCalledWith('it-session-1')
    expect(panel(w).props('defaultMethod')).toBe('it')
    w.unmount()
  })

  it('connect が throw したらエラー文で止まる (繋ぎ直さない・監視は止めない)', async () => {
    connectMock.mockRejectedValue(new Error('開発用の鍵のトークンが取れません'))
    const w = await mountView()
    await click(incoming(w).find('button'), w)

    expect(connectMock).toHaveBeenCalledTimes(1)
    expect(w.find('[data-testid="it-call-error"]').text()).toContain('通話を始められませんでした')
    expect(w.find('[data-testid="it-call-error"]').text()).toContain('開発用の鍵のトークンが取れません')
    expect(w.find('[data-testid="it-opened"]').exists()).toBe(false)
    expect(setJoinedMock).not.toHaveBeenCalledWith('it-session-1')
    expect(getTenkoSessionMock).not.toHaveBeenCalled()
    expect(cameraStopMock).toHaveBeenCalled()
    expect(disconnectMock).toHaveBeenCalled()
    expect(stopWatchingMock).not.toHaveBeenCalled()
    // もう一度押せる
    expect(incoming(w).find('button').attributes('disabled')).toBeUndefined()
    w.unmount()
  })

  it('通話中は 3 秒ごとに記録を引き直し、通話終了で止める', async () => {
    const w = await mountView()
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    await click(incoming(w).find('button'), w)
    expect(getTenkoSessionMock).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(IT_TENKO_POLL_INTERVAL_MS)
    await flush()
    expect(getTenkoSessionMock).toHaveBeenCalledTimes(2)

    await click(w.findAll('button').find(b => b.text() === '通話終了')!, w)
    expect(disconnectMock).toHaveBeenCalled()
    expect(setJoinedMock).toHaveBeenLastCalledWith(null)
    expect(w.find('[data-testid="it-opened"]').exists()).toBe(false)

    vi.advanceTimersByTime(IT_TENKO_POLL_INTERVAL_MS * 3)
    await flush()
    expect(getTenkoSessionMock).toHaveBeenCalledTimes(2)
    w.unmount()
  })

  it('通話中の引き直しが一時的に失敗しても閉じない', async () => {
    const w = await mountView()
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    await click(incoming(w).find('button'), w)
    getTenkoSessionMock.mockRejectedValueOnce(new Error('network'))
    vi.advanceTimersByTime(IT_TENKO_POLL_INTERVAL_MS)
    await flush()
    await w.vm.$nextTick()
    expect(w.find('[data-testid="it-opened"]').exists()).toBe(true)
    expect(w.find('[data-testid="it-call-error"]').exists()).toBe(false)
    expect(panel(w).exists()).toBe(true)
    w.unmount()
  })

  it('unmount で通話を切り、参加中の部屋を下ろす', async () => {
    const w = await mountView()
    await click(incoming(w).find('button'), w)
    disconnectMock.mockClear()
    setJoinedMock.mockClear()
    callRecStop.mockClear()
    w.unmount()
    expect(disconnectMock).toHaveBeenCalled()
    // ★ 録画は通話を切る前に止める (#870)
    expect(callRecStop).toHaveBeenCalled()
    expect(callRecStop.mock.invocationCallOrder[0]!).toBeLessThan(disconnectMock.mock.invocationCallOrder[0]!)
    expect(cameraStopMock).toHaveBeenCalled()
    expect(setJoinedMock).toHaveBeenLastCalledWith(null)
    expect(stopWatchingMock).toHaveBeenCalledTimes(1)
  })

  it('繋いでいる途中で画面が消えたら、開いたぶんを閉じて何も残さない', async () => {
    let resolveConnect!: () => void
    connectMock.mockImplementation(() => new Promise<void>((resolve) => { resolveConnect = resolve }))
    const w = await mountView()
    await click(incoming(w).find('button'), w)
    // 繋いでいる途中は別の行を開かせない
    expect(incoming(w).find('button').attributes('disabled')).toBeDefined()
    w.unmount()
    disconnectMock.mockClear()
    setJoinedMock.mockClear()

    resolveConnect()
    await flush()
    expect(disconnectMock).toHaveBeenCalled()
    expect(setJoinedMock).not.toHaveBeenCalled()
    // ★ 世代が変わった通話の録画は始めない (#870)
    expect(callRecStart).not.toHaveBeenCalled()
    expect(getTenkoSessionMock).not.toHaveBeenCalled()
  })
})

describe('TenkoItAdminView — 運転者の本人確認の方法 (Refs ippoan/alc-app#387)', () => {
  const identityRow = (w: Wrapper) => w.find('[data-testid="it-identity-method"]')

  async function openWith(overrides: Record<string, unknown>) {
    activeRoomsRef.value = ['it-session-1']
    getTenkoSessionMock.mockImplementation(async (id: string) => makeSession(id, overrides))
    const w = await mountView()
    await click(incoming(w).find('button'), w)
    return w
  }

  it.each([
    ['license', '運転免許証'],
    ['ic_card', '社員証'],
    ['remote_punch', '社員証 (別の端末で打刻)'],
    ['nfc_card', 'カード'],
    ['manual', '手入力'],
  ])('★ %s の記録は「本人確認 %s」の行を出す', async (value, label) => {
    const w = await openWith({ identity_method: value })

    expect(identityRow(w).exists()).toBe(true)
    expect(identityRow(w).findAll('span').map(s => s.text())).toEqual(['本人確認', label])
    w.unmount()
  })

  it.each([
    ['値が無い (key ごと無い = 古い記録)', {}],
    ['null', { identity_method: null }],
    ['知らない値', { identity_method: 'face' }],
    ['空文字', { identity_method: '' }],
  ])('★ %s 記録では行ごと出さない', async (_label, overrides) => {
    const w = await openWith(overrides)

    expect(w.find('[data-testid="it-opened"]').text()).toContain('山田 太郎')
    expect(identityRow(w).exists()).toBe(false)
    expect(w.find('[data-testid="it-opened"]').text()).not.toContain('本人確認')
    w.unmount()
  })
})

describe('TenkoItAdminView — 判定', () => {
  it('通話して開いた判定パネルの既定は IT', async () => {
    activeRoomsRef.value = ['it-session-1']
    const w = await mountView()
    await click(incoming(w).find('button'), w)
    expect(panel(w).exists()).toBe(true)
    expect(panel(w).props('defaultMethod')).toBe('it')
    expect(panel(w).props('managerId')).toBe('mgr-1')
    expect(panel(w).props('session').id).toBe('session-1')
    w.unmount()
  })

  it('通話なしで開いた判定パネルの既定は対面 (通話はしない・記録は 1 回だけ引く)', async () => {
    listTenkoSessionsMock.mockResolvedValue({ sessions: [makeSession('session-2')], total: 1, page: 1, per_page: 50 })
    const w = await mountView()
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    await click(pendingRows(w)[0]!.find('button'), w)

    expect(connectMock).not.toHaveBeenCalled()
    expect(cameraStartMock).not.toHaveBeenCalled()
    expect(callRecStart).not.toHaveBeenCalled()
    expect(setJoinedMock).not.toHaveBeenCalledWith('it-session-2')
    expect(getTenkoSessionMock).toHaveBeenCalledWith('session-2', 'manager-device')
    expect(panel(w).props('scope')).toBe('manager-device')
    expect(w.find('[data-testid="it-opened"]').text()).toContain('通話なしで確定する IT点呼')
    expect(panel(w).props('defaultMethod')).toBe('in_person')

    vi.advanceTimersByTime(IT_TENKO_POLL_INTERVAL_MS * 3)
    await flush()
    expect(getTenkoSessionMock).toHaveBeenCalledTimes(1)
    w.unmount()
  })

  it('通話なしで開いた記録が引けなければエラー文を出す', async () => {
    listTenkoSessionsMock.mockResolvedValue({ sessions: [makeSession('session-2')], total: 1, page: 1, per_page: 50 })
    getTenkoSessionMock.mockRejectedValue(new Error('API エラー (403)'))
    const w = await mountView()
    await click(pendingRows(w)[0]!.find('button'), w)
    expect(w.find('[data-testid="it-call-error"]').text()).toContain('点呼の記録を取得できませんでした')
    expect(panel(w).exists()).toBe(false)
    w.unmount()
  })

  it('judged で通話を終え、参加中の部屋を下ろし、選択を解除して未完了の一覧を取り直す', async () => {
    activeRoomsRef.value = ['it-session-1']
    const w = await mountView()
    await click(incoming(w).find('button'), w)
    expect(listTenkoSessionsMock).toHaveBeenCalledTimes(1)
    disconnectMock.mockClear()

    panel(w).vm.$emit('judged', makeSession('session-1', { manager_judgment: 'ok', manager_judgment_method: 'it' }))
    await flush()
    await w.vm.$nextTick()

    expect(disconnectMock).toHaveBeenCalled()
    expect(setJoinedMock).toHaveBeenLastCalledWith(null)
    expect(w.find('[data-testid="it-opened"]').exists()).toBe(false)
    expect(listTenkoSessionsMock).toHaveBeenCalledTimes(2)
    // 判定の後も監視は止めない (止めるのは unmount の 1 回だけ)
    expect(stopWatchingMock).not.toHaveBeenCalled()
    w.unmount()
  })
})

// 警告デバイス本体のボタン (着信で鳴っている間に押された) で、着信の先頭の IT点呼 に応答する。
// 受け画面が開いているときだけ効き、遠隔点呼の着信では何もしない
describe('TenkoItAdminView — 警告デバイス本体のボタン', () => {
  async function press(w: Wrapper) {
    buttonPressCountRef.value += 1
    await flush()
    await w.vm.$nextTick()
  }

  it('押下で、着信として数えている部屋のうち先頭の it- の部屋に応答する', async () => {
    activeRoomsRef.value = ['session-9', 'it-session-1', 'it-session-2']
    callingRoomsRef.value = ['session-9', 'it-session-1', 'it-session-2']
    const w = await mountView()
    await press(w)

    expect(connectMock).toHaveBeenCalledTimes(1)
    expect(connectMock.mock.calls[0]![1]).toBe('it-session-1')
    expect(setJoinedMock).toHaveBeenLastCalledWith('it-session-1')
    expect(getTenkoSessionMock).toHaveBeenCalledWith('session-1', 'manager-device')
    expect(w.find('[data-testid="it-opened"]').text()).toContain('通話中の IT点呼')
    w.unmount()
  })

  it('★ 判定済みで残っている it- の部屋 + 遠隔点呼の着信だけ → 何もしない', async () => {
    // 一覧 (activeRooms) には判定済みの it- の部屋がまだ在るが、着信 (callingRooms) には無い
    activeRoomsRef.value = ['it-session-1', 'session-9']
    callingRoomsRef.value = ['session-9']
    const w = await mountView()
    expect(incoming(w).findAll('button')).toHaveLength(1)
    await press(w)

    expect(cameraStartMock).not.toHaveBeenCalled()
    expect(connectMock).not.toHaveBeenCalled()
    expect(idModal(w).exists()).toBe(false)
    expect(w.find('[data-testid="it-opened"]').exists()).toBe(false)
    w.unmount()
  })

  it('着信が無ければ何もしない', async () => {
    const w = await mountView()
    await press(w)
    expect(connectMock).not.toHaveBeenCalled()
    expect(idModal(w).exists()).toBe(false)
    w.unmount()
  })

  it('点呼を開いている間は無視する (通話中・通話なしで開いている)', async () => {
    activeRoomsRef.value = ['it-session-1', 'it-session-2']
    callingRoomsRef.value = ['it-session-1', 'it-session-2']
    const w = await mountView()
    await press(w)
    expect(connectMock).toHaveBeenCalledTimes(1)

    // 通話中にもう一度押しても、別の部屋へ繋ぎ替えない
    callingRoomsRef.value = ['it-session-2']
    await press(w)
    expect(connectMock).toHaveBeenCalledTimes(1)
    expect(w.find('[data-testid="it-opened"]').text()).toContain('通話中の IT点呼')
    w.unmount()

    // 通話なしで開いている間 (参加中の部屋は立たないので、着信は数えられたまま)
    vi.clearAllMocks()
    activeRoomsRef.value = ['it-session-2']
    listTenkoSessionsMock.mockResolvedValue({ sessions: [makeSession('session-1')], total: 1, page: 1, per_page: 50 })
    const w2 = await mountView()
    await click(pendingRows(w2)[0]!.find('button'), w2)
    expect(w2.find('[data-testid="it-opened"]').text()).toContain('通話なしで確定する IT点呼')
    await press(w2)
    expect(connectMock).not.toHaveBeenCalled()
    w2.unmount()
  })

  it('繋いでいる途中は無視する', async () => {
    activeRoomsRef.value = ['it-session-1', 'it-session-2']
    callingRoomsRef.value = ['it-session-1', 'it-session-2']
    let resolveConnect!: () => void
    connectMock.mockImplementation(() => new Promise<void>((resolve) => { resolveConnect = resolve }))
    const w = await mountView()
    await press(w)
    expect(connectMock).toHaveBeenCalledTimes(1)

    await press(w)
    expect(cameraStartMock).toHaveBeenCalledTimes(1)
    expect(connectMock).toHaveBeenCalledTimes(1)

    resolveConnect()
    await flush()
    w.unmount()
  })

  it('席の運行管理者が未登録なら社員番号のモーダルが出る。出ている間の押下は無視し、登録すればそのまま通話へ進む', async () => {
    localStorage.removeItem(MANAGER_KEY)
    getEmployeeByCodeMock.mockResolvedValue(MANAGER)
    activeRoomsRef.value = ['it-session-1', 'it-session-2']
    callingRoomsRef.value = ['it-session-1', 'it-session-2']
    const w = await mountView()
    await press(w)
    expect(idModal(w).exists()).toBe(true)
    expect(connectMock).not.toHaveBeenCalled()

    // モーダルが出ている間にもう一度押されても、対象を差し替えない
    callingRoomsRef.value = ['it-session-2']
    await press(w)
    expect(connectMock).not.toHaveBeenCalled()

    await submitManagerCode(w, '001')
    expect(connectMock).toHaveBeenCalledTimes(1)
    expect(connectMock.mock.calls[0]![1]).toBe('it-session-1')
    w.unmount()
  })

  it('mount より前の押下は拾わない (画面を開いた時点では応答しない)', async () => {
    buttonPressCountRef.value += 3
    activeRoomsRef.value = ['it-session-1']
    callingRoomsRef.value = ['it-session-1']
    const w = await mountView()
    expect(connectMock).not.toHaveBeenCalled()
    expect(w.find('[data-testid="it-opened"]').exists()).toBe(false)
    w.unmount()
  })

  it('画面を閉じた後の押下では何も起きない', async () => {
    activeRoomsRef.value = ['it-session-1']
    callingRoomsRef.value = ['it-session-1']
    const w = await mountView()
    w.unmount()
    buttonPressCountRef.value += 1
    await flush()
    expect(connectMock).not.toHaveBeenCalled()
  })
})

describe('TenkoItAdminView — 席の Vein Base (USB) へのカードのタッチ', () => {
  const CARD = '0123456789abcdef'

  async function hubLine(w: Wrapper, name: string, args: string[]) {
    hubCardHandler!(name, args, 'vein-station')
    await flush()
    await w.vm.$nextTick()
  }

  it('★ IC カード (`EVT TIMECARD`) → 席の鍵の口で引いて登録する (打刻の行でも登録だけ)', async () => {
    localStorage.removeItem(MANAGER_KEY)
    lookupEmployeeByCardMock.mockResolvedValue(MANAGER)
    const w = await mountView()
    await hubLine(w, 'TIMECARD', [`card_id=${CARD}`, 'card_kind=felica_idm'])
    expect(lookupEmployeeByCardMock).toHaveBeenCalledWith(CARD, 'manager-device')
    expect(card(w).find('[data-testid="it-manager-name"]').text()).toBe('運行 管理')
    w.unmount()
  })

  it('★ 運転免許証 (`EVT NFC_LICENSE`) → 交付日と有効期限をつないだ id で引く', async () => {
    localStorage.removeItem(MANAGER_KEY)
    lookupEmployeeByCardMock.mockResolvedValue(MANAGER)
    const w = await mountView()
    await hubLine(w, 'NFC_LICENSE', ['issue=20230609', 'expiry=20280513'])
    expect(lookupEmployeeByCardMock).toHaveBeenCalledWith('2023060920280513', 'manager-device')
    w.unmount()
  })

  it('カードでない行・免許証の TIMECARD (NFC_LICENSE と同じタッチ)・形の合わない id は無視し、unmount で受け口を外す', async () => {
    const w = await mountView()
    await hubLine(w, 'FC1200', ['state=ready'])
    await hubLine(w, 'TIMECARD', ['card_id=2023060920280513', 'card_kind=license'])
    await hubLine(w, 'TIMECARD', ['card_id=xyz', 'card_kind=felica_idm'])
    await hubLine(w, 'NFC_LICENSE', ['issue=2023', 'expiry=20280513'])
    expect(lookupEmployeeByCardMock).not.toHaveBeenCalled()
    w.unmount()
    expect(hubOffMock).toHaveBeenCalledTimes(1)
  })
})

describe('TenkoItAdminView — 警告デバイスへのカードのタッチ', () => {
  const CARD = '0123456789abcdef'
  const OTHER_CARD = '04a1b2c3'
  const OTHER = { id: 'mgr-2', name: '交代 管理', role: ['admin'] }
  const NOT_REGISTERED = 'このカードは登録されていません。社員番号で登録してください'
  const LOOKUP_FAILED = 'カードを確認できませんでした。もう一度タッチしてください'
  const cardErrorLine = (w: Wrapper) => w.find('[data-testid="it-manager-card-error"]')

  // 切り替えた先の mgr-2 も席の社員一覧にいる (顔は未登録 = 顔を確かめずに開く)
  beforeEach(() => {
    getEmployeesMock.mockResolvedValue([...EMPLOYEES, OTHER])
  })

  /** 機体がカードを読んだ (連番を進めて合図を出す) */
  async function touch(w: Wrapper, lookupId = CARD) {
    cardReadRef.value = { seq: (cardReadRef.value?.seq ?? 0) + 1, lookupId }
    await flush()
    await w.vm.$nextTick()
  }

  /** 応答を自分で返す照会。返した関数で resolve する */
  function deferLookup() {
    const resolvers: Array<(v: unknown) => void> = []
    lookupEmployeeByCardMock.mockImplementation(() => new Promise((resolve) => { resolvers.push(resolve) }))
    return resolvers
  }

  async function settle(w: Wrapper) {
    await flush()
    await w.vm.$nextTick()
  }

  it('★ 携帯 (社員アプリ) をかざす → 検算の通った人が席の運行管理者になる。通らなければ案内を出す', async () => {
    localStorage.removeItem(MANAGER_KEY)
    phoneVerify.mockResolvedValueOnce([]).mockResolvedValueOnce([{ index: 0, employee_id: MANAGER.id }])
    getEmployeeByIdMock.mockResolvedValue(MANAGER)
    const w = await mountView()
    hubCardHandler!('PHONE', [PHONE_ANSWER], 'vein-station')
    await settle(w)
    expect(w.text()).toContain('携帯を確かめられませんでした')
    hubCardHandler!('PHONE', [PHONE_ANSWER], 'vein-station')
    await settle(w)
    expect(getEmployeeByIdMock).toHaveBeenCalledWith(MANAGER.id, 'manager-device')
    expect(card(w).find('[data-testid="it-manager-name"]').text()).toBe('運行 管理')
    expect(localStorage.getItem(MANAGER_KEY)).toBe(MANAGER.id)
    w.unmount()
  })

  it('未登録でタッチ → 席の鍵の口で引いて登録され、名前が出て席に残る (入力は要らない)', async () => {
    localStorage.removeItem(MANAGER_KEY)
    lookupEmployeeByCardMock.mockResolvedValue(MANAGER)
    const w = await mountView()
    expect(card(w).find('[data-testid="it-manager-code-entry"]').exists()).toBe(true)

    await touch(w)
    expect(lookupEmployeeByCardMock).toHaveBeenCalledTimes(1)
    expect(lookupEmployeeByCardMock).toHaveBeenCalledWith(CARD, 'manager-device')
    expect(card(w).find('[data-testid="it-manager-name"]').text()).toBe('運行 管理')
    expect(card(w).find('[data-testid="it-manager-code-entry"]').exists()).toBe(false)
    expect(localStorage.getItem(MANAGER_KEY)).toBe('mgr-1')
    // 社員番号の照会も、点呼を開くこともしない
    expect(getEmployeeByCodeMock).not.toHaveBeenCalled()
    expect(connectMock).not.toHaveBeenCalled()
    expect(w.find('[data-testid="it-opened"]').exists()).toBe(false)
    w.unmount()
  })

  it('★ 登録済みで別の人がタッチ → 確認なしで切り替わる (入力欄が出ていなくても受ける)', async () => {
    lookupEmployeeByCardMock.mockResolvedValue(OTHER)
    const confirmMock = vi.fn(() => true)
    vi.stubGlobal('confirm', confirmMock)
    const w = await mountView()
    expect(card(w).find('[data-testid="it-manager-name"]').text()).toBe('運行 管理')
    expect(card(w).find('[data-testid="it-manager-code-entry"]').exists()).toBe(false)

    await touch(w, OTHER_CARD)
    expect(card(w).find('[data-testid="it-manager-name"]').text()).toBe('交代 管理')
    expect(localStorage.getItem(MANAGER_KEY)).toBe('mgr-2')
    expect(confirmMock).not.toHaveBeenCalled()
    expect(idModal(w).exists()).toBe(false)
    vi.unstubAllGlobals()
    w.unmount()
  })

  it('切り替えた後の判定者は、タッチした人になる', async () => {
    lookupEmployeeByCardMock.mockResolvedValue(OTHER)
    activeRoomsRef.value = ['it-session-1']
    const w = await mountView()
    await touch(w, OTHER_CARD)
    await click(incoming(w).find('button'), w)
    expect(panel(w).props('managerId')).toBe('mgr-2')
    w.unmount()
  })

  it('点呼を開いている間 (通話中・通話なし) のタッチは無視する (照会もしない)', async () => {
    lookupEmployeeByCardMock.mockResolvedValue(OTHER)
    activeRoomsRef.value = ['it-session-1']
    const w = await mountView()
    await click(incoming(w).find('button'), w)
    expect(w.find('[data-testid="it-opened"]').text()).toContain('通話中の IT点呼')
    await touch(w, OTHER_CARD)
    expect(lookupEmployeeByCardMock).not.toHaveBeenCalled()
    expect(card(w).find('[data-testid="it-manager-name"]').text()).toBe('運行 管理')
    expect(panel(w).props('managerId')).toBe('mgr-1')
    w.unmount()

    activeRoomsRef.value = []
    listTenkoSessionsMock.mockResolvedValue({ sessions: [makeSession('session-1')], total: 1, page: 1, per_page: 50 })
    const w2 = await mountView()
    await click(pendingRows(w2)[0]!.find('button'), w2)
    expect(w2.find('[data-testid="it-opened"]').text()).toContain('通話なしで確定する IT点呼')
    await touch(w2, OTHER_CARD)
    expect(lookupEmployeeByCardMock).not.toHaveBeenCalled()
    expect(localStorage.getItem(MANAGER_KEY)).toBe('mgr-1')
    w2.unmount()
  })

  it('繋いでいる途中のタッチは無視する', async () => {
    lookupEmployeeByCardMock.mockResolvedValue(OTHER)
    activeRoomsRef.value = ['it-session-1']
    let resolveConnect!: () => void
    connectMock.mockImplementation(() => new Promise<void>((resolve) => { resolveConnect = resolve }))
    const w = await mountView()
    await click(incoming(w).find('button'), w)
    expect(w.find('[data-testid="it-opened"]').exists()).toBe(false)

    await touch(w, OTHER_CARD)
    expect(lookupEmployeeByCardMock).not.toHaveBeenCalled()

    resolveConnect()
    await settle(w)
    expect(panel(w).props('managerId')).toBe('mgr-1')
    w.unmount()
  })

  it('★ 照会を待つ間に点呼を開いたら登録しない (判定者は替わらない・エラーも出さない)', async () => {
    const resolvers = deferLookup()
    activeRoomsRef.value = ['it-session-1']
    const w = await mountView()
    await touch(w, OTHER_CARD)
    expect(lookupEmployeeByCardMock).toHaveBeenCalledTimes(1)

    await click(incoming(w).find('button'), w)
    expect(w.find('[data-testid="it-opened"]').exists()).toBe(true)

    resolvers[0]!(OTHER)
    await settle(w)
    expect(card(w).find('[data-testid="it-manager-name"]').text()).toBe('運行 管理')
    expect(localStorage.getItem(MANAGER_KEY)).toBe('mgr-1')
    expect(panel(w).props('managerId')).toBe('mgr-1')
    expect(cardErrorLine(w).exists()).toBe(false)
    w.unmount()
  })

  it('照会を待つ間に点呼を開いたら、照会の失敗も出さない', async () => {
    let reject!: (e: unknown) => void
    lookupEmployeeByCardMock.mockImplementation(() => new Promise((_resolve, rj) => { reject = rj }))
    activeRoomsRef.value = ['it-session-1']
    const w = await mountView()
    await touch(w, OTHER_CARD)
    await click(incoming(w).find('button'), w)

    reject(Object.assign(new Error('API エラー (404)'), { status: 404 }))
    await settle(w)
    expect(cardErrorLine(w).exists()).toBe(false)
    w.unmount()
  })

  it('★ 続けて 2 回タッチしたら後のタッチだけが効く (先の応答が後から返っても、先に返っても)', async () => {
    localStorage.removeItem(MANAGER_KEY)
    const resolvers = deferLookup()
    const w = await mountView()
    await touch(w, CARD)
    await touch(w, OTHER_CARD)
    expect(lookupEmployeeByCardMock.mock.calls.map(c => c[0])).toEqual([CARD, OTHER_CARD])

    // 先のタッチの応答が先に返る → 捨てる (まだ未登録のまま)
    resolvers[0]!(MANAGER)
    await settle(w)
    expect(card(w).find('[data-testid="it-manager-code-entry"]').exists()).toBe(true)
    expect(localStorage.getItem(MANAGER_KEY)).toBeNull()

    resolvers[1]!(OTHER)
    await settle(w)
    expect(card(w).find('[data-testid="it-manager-name"]').text()).toBe('交代 管理')
    expect(localStorage.getItem(MANAGER_KEY)).toBe('mgr-2')
    w.unmount()

    // 後のタッチの応答が先に返り、先のタッチの応答が後から返る → 後のタッチのまま
    localStorage.removeItem(MANAGER_KEY)
    cardReadRef.value = null
    const again = deferLookup()
    const w2 = await mountView()
    await touch(w2, CARD)
    await touch(w2, OTHER_CARD)
    again[1]!(OTHER)
    await settle(w2)
    again[0]!(MANAGER)
    await settle(w2)
    expect(card(w2).find('[data-testid="it-manager-name"]').text()).toBe('交代 管理')
    expect(localStorage.getItem(MANAGER_KEY)).toBe('mgr-2')
    w2.unmount()
  })

  it('モーダル表示中のタッチ → 登録して、待っていた対象をそのまま開く', async () => {
    localStorage.removeItem(MANAGER_KEY)
    lookupEmployeeByCardMock.mockResolvedValue(MANAGER)
    activeRoomsRef.value = ['it-session-1']
    const w = await mountView()
    await click(incoming(w).find('button'), w)
    expect(idModal(w).exists()).toBe(true)
    expect(connectMock).not.toHaveBeenCalled()

    await touch(w)
    expect(idModal(w).exists()).toBe(false)
    expect(connectMock).toHaveBeenCalledTimes(1)
    expect(connectMock.mock.calls[0]![1]).toBe('it-session-1')
    expect(panel(w).props('managerId')).toBe('mgr-1')
    expect(getEmployeeByCodeMock).not.toHaveBeenCalled()
    w.unmount()
  })

  it('モーダル表示中のタッチの失敗は、モーダルのエラーに出す (開かない)', async () => {
    localStorage.removeItem(MANAGER_KEY)
    lookupEmployeeByCardMock.mockRejectedValue(Object.assign(new Error('API エラー (404)'), { status: 404 }))
    activeRoomsRef.value = ['it-session-1']
    const w = await mountView()
    await click(incoming(w).find('button'), w)

    await touch(w)
    expect(idModal(w).text()).toContain(NOT_REGISTERED)
    expect(cardErrorLine(w).exists()).toBe(false)
    expect(connectMock).not.toHaveBeenCalled()

    // タッチし直して登録できたらエラーは消え、そのまま開く
    lookupEmployeeByCardMock.mockResolvedValue(MANAGER)
    await touch(w)
    expect(idModal(w).exists()).toBe(false)
    expect(connectMock).toHaveBeenCalledTimes(1)
    w.unmount()
  })

  it.each([
    ['未登録のカード (404)', Object.assign(new Error('API エラー (404)'), { status: 404 }), NOT_REGISTERED],
    ['席の鍵が取れない', new Error(MANAGER_DEVICE_AUTH_FAILED_MESSAGE), MANAGER_DEVICE_AUTH_FAILED_MESSAGE],
    ['そのほかの失敗', Object.assign(new Error('API エラー (500)'), { status: 500 }), LOOKUP_FAILED],
  ])('失敗の文言 (%s) を上部の枠に出す。カードの id は出さない', async (_label, error, message) => {
    localStorage.removeItem(MANAGER_KEY)
    lookupEmployeeByCardMock.mockRejectedValue(error)
    const w = await mountView()
    await touch(w)
    expect(cardErrorLine(w).text()).toBe(message)
    expect(w.text()).not.toContain(CARD)
    expect(card(w).find('[data-testid="it-manager-code-entry"]').exists()).toBe(true)
    expect(localStorage.getItem(MANAGER_KEY)).toBeNull()
    w.unmount()
  })

  it('権限の無い人のタッチは、その旨を出して前の登録を変えない (登録済みの表示でも文言が出る)', async () => {
    lookupEmployeeByCardMock.mockResolvedValue({ id: 'emp-1', name: '山田 太郎', role: ['driver'] })
    const w = await mountView()
    await touch(w)
    expect(cardErrorLine(w).text()).toBe('山田 太郎さんには運行管理者の権限がありません')
    expect(card(w).find('[data-testid="it-manager-name"]').text()).toBe('運行 管理')
    expect(localStorage.getItem(MANAGER_KEY)).toBe('mgr-1')

    // 次のタッチで登録できたら文言は消える
    lookupEmployeeByCardMock.mockResolvedValue(OTHER)
    await touch(w, OTHER_CARD)
    expect(cardErrorLine(w).exists()).toBe(false)
    expect(card(w).find('[data-testid="it-manager-name"]').text()).toBe('交代 管理')
    w.unmount()
  })

  it('カードの id を localStorage にも console にも残さない', async () => {
    const spies = (['log', 'warn', 'error', 'info', 'debug'] as const)
      .map(level => vi.spyOn(console, level).mockImplementation(() => {}))
    lookupEmployeeByCardMock.mockResolvedValueOnce(MANAGER).mockRejectedValueOnce(new Error('boom'))
    localStorage.removeItem(MANAGER_KEY)
    const w = await mountView()
    await touch(w)
    await touch(w, OTHER_CARD)

    const stored = Array.from({ length: localStorage.length }, (_, i) => localStorage.getItem(localStorage.key(i)!))
    expect(stored).toEqual(['mgr-1'])
    const printed = spies.flatMap(spy => spy.mock.calls).map(args => JSON.stringify(args))
    expect(printed.filter(text => text.includes(CARD) || text.includes(OTHER_CARD))).toEqual([])
    spies.forEach(spy => spy.mockRestore())
    w.unmount()
  })

  it('mount より前の合図は拾わない (画面を開いた時点では登録しない)', async () => {
    cardReadRef.value = { seq: 7, lookupId: OTHER_CARD }
    lookupEmployeeByCardMock.mockResolvedValue(OTHER)
    const w = await mountView()
    expect(lookupEmployeeByCardMock).not.toHaveBeenCalled()
    expect(card(w).find('[data-testid="it-manager-name"]').text()).toBe('運行 管理')
    w.unmount()
  })

  it('画面を閉じた後のタッチでは何も起きない', async () => {
    lookupEmployeeByCardMock.mockResolvedValue(OTHER)
    const w = await mountView()
    w.unmount()
    cardReadRef.value = { seq: 1, lookupId: OTHER_CARD }
    await flush()
    expect(lookupEmployeeByCardMock).not.toHaveBeenCalled()
    expect(localStorage.getItem(MANAGER_KEY)).toBe('mgr-1')
  })

  it('照会を待つ間に画面を閉じたら登録しない (席の保存も変えない)', async () => {
    const resolvers = deferLookup()
    const w = await mountView()
    await touch(w, OTHER_CARD)
    expect(lookupEmployeeByCardMock).toHaveBeenCalledTimes(1)
    w.unmount()

    resolvers[0]!(OTHER)
    await flush()
    expect(localStorage.getItem(MANAGER_KEY)).toBe('mgr-1')
  })

  it('合図が null に戻っても何もしない', async () => {
    lookupEmployeeByCardMock.mockResolvedValue(OTHER)
    const w = await mountView()
    await touch(w, OTHER_CARD)
    expect(lookupEmployeeByCardMock).toHaveBeenCalledTimes(1)
    cardReadRef.value = null
    await settle(w)
    expect(lookupEmployeeByCardMock).toHaveBeenCalledTimes(1)
    w.unmount()
  })
})

// 繋がっていた警告デバイスが切れて 2 分たった席 (席の鍵の口が通らない)。保存の失敗を待たずに、
// 開いている点呼を閉じて一覧へ戻し、理由を出す。繋がり直すまで点呼は開かない
describe('TenkoItAdminView — 警告デバイスが切れて 2 分たった席', () => {
  const SEAT_EXPIRED_TEXT = '警告デバイスの接続が切れたため、この席では点呼の確認と判定ができません。USB をつなぎ直してください'
  const seatExpired = (w: Wrapper) => w.find('[data-testid="it-seat-expired"]')
  const opened = (w: Wrapper) => w.find('[data-testid="it-opened"]')

  async function setExpired(w: Wrapper, v: boolean) {
    seatExpiredRef.value = v
    await flush()
    await w.vm.$nextTick()
  }

  beforeEach(() => {
    activeRoomsRef.value = ['it-session-1']
    callingRoomsRef.value = ['it-session-1']
  })

  it('★ 通話中に切れたら、通話を終えて一覧へ戻り、理由を出す (判定は保存しない)', async () => {
    const api = await import('~/utils/api')
    const w = await mountView()
    await click(incoming(w).find('button'), w)
    expect(opened(w).exists()).toBe(true)
    expect(panel(w).exists()).toBe(true)
    expect(seatExpired(w).exists()).toBe(false)
    disconnectMock.mockClear()
    cameraStopMock.mockClear()
    const listed = listTenkoSessionsMock.mock.calls.length

    await setExpired(w, true)

    // 手で「通話終了」を押したときと同じ後始末
    expect(disconnectMock).toHaveBeenCalled()
    expect(cameraStopMock).toHaveBeenCalled()
    expect(setJoinedMock).toHaveBeenLastCalledWith(null)
    expect(opened(w).exists()).toBe(false)
    expect(panel(w).exists()).toBe(false)
    expect(w.find('[data-testid="video-call"]').exists()).toBe(false)
    expect(seatExpired(w).text()).toBe(SEAT_EXPIRED_TEXT)
    expect(api.submitManagerJudgment).not.toHaveBeenCalled()
    // 判定が付いたときの取り直しもしない・監視も止めない
    expect(listTenkoSessionsMock.mock.calls.length).toBe(listed)
    expect(stopWatchingMock).not.toHaveBeenCalled()
    // 一覧は残る (着信の行は出たまま)
    expect(incoming(w).findAll('button')).toHaveLength(1)
    w.unmount()
  })

  it('閉じた後は、通話中の記録の引き直しも止まる', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const w = await mountView()
    await click(incoming(w).find('button'), w)
    vi.advanceTimersByTime(IT_TENKO_POLL_INTERVAL_MS)
    const fetched = getTenkoSessionMock.mock.calls.length

    await setExpired(w, true)
    vi.advanceTimersByTime(IT_TENKO_POLL_INTERVAL_MS * 3)
    expect(getTenkoSessionMock.mock.calls.length).toBe(fetched)
    w.unmount()
  })

  it('通話なしで開いている最中に切れても、閉じて一覧へ戻り、理由を出す', async () => {
    activeRoomsRef.value = []
    listTenkoSessionsMock.mockResolvedValue({ sessions: [makeSession('session-7')], total: 1, page: 1, per_page: 50 })
    const w = await mountView()
    await click(pendingRows(w)[0]!.find('button'), w)
    expect(opened(w).text()).toContain('通話なしで確定する IT点呼')

    await setExpired(w, true)
    expect(opened(w).exists()).toBe(false)
    expect(seatExpired(w).text()).toBe(SEAT_EXPIRED_TEXT)
    w.unmount()
  })

  it('★ 繋いでいる途中に切れたら、開いたぶんを閉じて何も残さない (後から繋がっても開かない)', async () => {
    let resolveConnect!: () => void
    connectMock.mockImplementation(() => new Promise<void>((resolve) => { resolveConnect = resolve }))
    const w = await mountView()
    await click(incoming(w).find('button'), w)
    expect(connectMock).toHaveBeenCalledTimes(1)
    disconnectMock.mockClear()

    await setExpired(w, true)
    expect(disconnectMock).toHaveBeenCalled()
    expect(seatExpired(w).text()).toBe(SEAT_EXPIRED_TEXT)
    // 繋いでいる途中の「押せない」は解ける (開けないのは切れているから)
    expect(incoming(w).find('button').attributes('disabled')).toBeUndefined()

    resolveConnect()
    await flush()
    await w.vm.$nextTick()
    expect(opened(w).exists()).toBe(false)
    expect(setJoinedMock).not.toHaveBeenCalledWith('it-session-1')
    expect(getTenkoSessionMock).not.toHaveBeenCalled()
    w.unmount()
  })

  it('開いていないときに切れたら、理由だけ出す (閉じる後始末は走らない)', async () => {
    const w = await mountView()
    setJoinedMock.mockClear()
    disconnectMock.mockClear()

    await setExpired(w, true)
    expect(seatExpired(w).text()).toBe(SEAT_EXPIRED_TEXT)
    expect(disconnectMock).not.toHaveBeenCalled()
    expect(setJoinedMock).not.toHaveBeenCalled()
    w.unmount()
  })

  it('切れている席で画面を開いても、理由が出る', async () => {
    seatExpiredRef.value = true
    const w = await mountView()
    expect(seatExpired(w).text()).toBe(SEAT_EXPIRED_TEXT)
    w.unmount()
  })

  it('★ 切れている間は、着信・未完了の行・本体のボタンのどれでも開かない (通話に入らない)', async () => {
    listTenkoSessionsMock.mockResolvedValue({
      sessions: [makeSession('session-1'), makeSession('session-7')], total: 2, page: 1, per_page: 50,
    })
    const w = await mountView()
    await setExpired(w, true)

    // 着信の「通話する」
    await click(incoming(w).find('button'), w)
    // 未完了の行 (部屋が在る = 通話する / 部屋が無い = 通話なしで確定する)
    await click(pendingRows(w)[0]!.find('button'), w)
    await click(pendingRows(w)[1]!.find('button'), w)
    // 警告デバイス本体のボタン
    buttonPressCountRef.value += 1
    await flush()
    await w.vm.$nextTick()

    expect(cameraStartMock).not.toHaveBeenCalled()
    expect(connectMock).not.toHaveBeenCalled()
    expect(getTenkoSessionMock).not.toHaveBeenCalled()
    expect(setJoinedMock).not.toHaveBeenCalledWith('it-session-1')
    expect(opened(w).exists()).toBe(false)
    expect(idModal(w).exists()).toBe(false)
    w.unmount()
  })

  it('切れている間は、席が未登録でも社員番号のモーダルを出さない', async () => {
    localStorage.removeItem(MANAGER_KEY)
    const w = await mountView()
    await setExpired(w, true)

    await click(incoming(w).find('button'), w)
    expect(idModal(w).exists()).toBe(false)
    expect(connectMock).not.toHaveBeenCalled()
    w.unmount()
  })

  it('★ 社員番号を聞いている途中に切れたらモーダルを閉じ、照会が後から通っても開かない', async () => {
    localStorage.removeItem(MANAGER_KEY)
    let resolveLookup!: (v: unknown) => void
    getEmployeeByCodeMock.mockImplementation(() => new Promise((resolve) => { resolveLookup = resolve }))
    const w = await mountView()
    await click(incoming(w).find('button'), w)
    expect(idModal(w).exists()).toBe(true)
    await submitManagerCode(w, '001')

    await setExpired(w, true)
    expect(idModal(w).exists()).toBe(false)
    expect(seatExpired(w).text()).toBe(SEAT_EXPIRED_TEXT)

    resolveLookup(MANAGER)
    await flush()
    await w.vm.$nextTick()
    expect(connectMock).not.toHaveBeenCalled()
    expect(opened(w).exists()).toBe(false)
    w.unmount()
  })

  it('★ 繋ぎ直したら理由が消え、今までどおり開ける (閉じた点呼は自動では開き直さない)', async () => {
    const w = await mountView()
    await click(incoming(w).find('button'), w)
    await setExpired(w, true)
    expect(opened(w).exists()).toBe(false)
    connectMock.mockClear()

    await setExpired(w, false)
    expect(seatExpired(w).exists()).toBe(false)
    expect(connectMock).not.toHaveBeenCalled()
    expect(opened(w).exists()).toBe(false)

    await click(incoming(w).find('button'), w)
    expect(connectMock).toHaveBeenCalledTimes(1)
    expect(opened(w).text()).toContain('通話中の IT点呼')
    w.unmount()
  })

  it('理由の文言に「トークン」「鍵」「認証」「VoiceS3R」を入れない', async () => {
    const w = await mountView()
    await setExpired(w, true)
    for (const word of ['トークン', '鍵', '認証', 'VoiceS3R']) expect(seatExpired(w).text()).not.toContain(word)
    w.unmount()
  })
})

describe('TenkoItAdminView — 画面共有', () => {
  const screenShare = (w: Wrapper) => w.find('[data-testid="it-screen-share"]')
  const screenView = (w: Wrapper) => w.find('[data-testid="screen-share-view"]')
  const viewingBlock = (w: Wrapper) => w.find('[data-testid="it-screen-viewing-block"]')
  const opened = (w: Wrapper) => w.find('[data-testid="it-opened"]')

  /** 部品が「見始めた / やめた」を知らせてくる */
  async function setViewing(w: Wrapper, viewing: boolean) {
    w.findComponent('[data-testid="screen-share-view"]').vm.$emit('update:viewing', viewing)
    await w.vm.$nextTick()
  }

  async function press(w: Wrapper) {
    buttonPressCountRef.value += 1
    await flush()
    await w.vm.$nextTick()
  }

  beforeEach(() => {
    alarmConnectedRef.value = true
  })

  it('★ 警告デバイスが繋がっている席で、画面共有の部屋が在るときだけ部品が出る', async () => {
    activeRoomsRef.value = ['it-session-1', 'session-9']
    const w = await mountView()
    expect(screenShare(w).exists()).toBe(false)

    activeRoomsRef.value = ['it-session-1', 'session-9', 'screen-abc']
    await w.vm.$nextTick()
    expect(screenShare(w).exists()).toBe(true)
    expect(screenView(w).attributes('data-disabled')).toBe('false')
    // IT点呼 の着信の一覧には出ない
    expect(incoming(w).text()).not.toContain('screen-abc')

    activeRoomsRef.value = ['it-session-1', 'session-9']
    await w.vm.$nextTick()
    expect(screenShare(w).exists()).toBe(false)
    w.unmount()
  })

  it('★ 警告デバイスが繋がっていない端末では、画面共有の部屋が在っても部品を出さない', async () => {
    alarmConnectedRef.value = false
    activeRoomsRef.value = ['screen-abc']
    const w = await mountView()
    expect(screenShare(w).exists()).toBe(false)

    alarmConnectedRef.value = true
    await w.vm.$nextTick()
    expect(screenShare(w).exists()).toBe(true)
    w.unmount()
  })

  it('★ 点呼を開いている間 (通話中・通話なし) は disabled を渡す。閉じたら戻る', async () => {
    activeRoomsRef.value = ['it-session-1', 'screen-abc']
    listTenkoSessionsMock.mockResolvedValue({ sessions: [makeSession('session-5')], total: 1, page: 1, per_page: 50 })
    const w = await mountView()

    await click(incoming(w).find('button'), w)
    expect(opened(w).exists()).toBe(true)
    expect(screenView(w).attributes('data-disabled')).toBe('true')

    await click(opened(w).findAll('button').find(b => b.text() === '通話終了')!, w)
    expect(screenView(w).attributes('data-disabled')).toBe('false')

    await click(pendingRows(w)[0]!.find('button'), w)
    expect(opened(w).text()).toContain('通話なしで確定する IT点呼')
    expect(screenView(w).attributes('data-disabled')).toBe('true')
    w.unmount()
  })

  it('繋いでいる途中も disabled を渡す', async () => {
    let resolveConnect!: () => void
    connectMock.mockImplementation(() => new Promise<void>((resolve) => { resolveConnect = resolve }))
    activeRoomsRef.value = ['it-session-1', 'screen-abc']
    const w = await mountView()

    await click(incoming(w).find('button'), w)
    expect(opened(w).exists()).toBe(false)
    expect(screenView(w).attributes('data-disabled')).toBe('true')

    resolveConnect()
    await flush()
    w.unmount()
  })

  it('社員番号のモーダルが出ている間も disabled を渡す', async () => {
    localStorage.removeItem(MANAGER_KEY)
    activeRoomsRef.value = ['it-session-1', 'screen-abc']
    const w = await mountView()

    await click(incoming(w).find('button'), w)
    expect(idModal(w).exists()).toBe(true)
    expect(screenView(w).attributes('data-disabled')).toBe('true')

    await click(idModal(w).findAll('button').find(b => b.text() === 'キャンセル')!, w)
    expect(screenView(w).attributes('data-disabled')).toBe('false')
    w.unmount()
  })

  it('★ 画面共有を見ている間は、着信・未完了の行・本体のボタンのどれでも点呼を開かず、文言を出す', async () => {
    activeRoomsRef.value = ['it-session-1', 'screen-abc']
    callingRoomsRef.value = ['it-session-1']
    listTenkoSessionsMock.mockResolvedValue({ sessions: [makeSession('session-5')], total: 1, page: 1, per_page: 50 })
    const w = await mountView()
    expect(viewingBlock(w).exists()).toBe(false)

    await setViewing(w, true)
    expect(viewingBlock(w).exists()).toBe(false)

    await click(incoming(w).find('button'), w)
    expect(viewingBlock(w).text()).toBe('画面共有を見ている間は点呼を開けません。先に視聴をやめてください')
    await click(pendingRows(w)[0]!.find('button'), w)
    await press(w)

    expect(opened(w).exists()).toBe(false)
    expect(cameraStartMock).not.toHaveBeenCalled()
    expect(connectMock).not.toHaveBeenCalled()
    expect(setJoinedMock).not.toHaveBeenCalled()
    expect(getTenkoSessionMock).not.toHaveBeenCalled()
    expect(viewingBlock(w).exists()).toBe(true)
    w.unmount()
  })

  it('見ている間は、席が未登録でも社員番号のモーダルを出さない', async () => {
    localStorage.removeItem(MANAGER_KEY)
    activeRoomsRef.value = ['it-session-1', 'screen-abc']
    const w = await mountView()
    await setViewing(w, true)

    await click(incoming(w).find('button'), w)

    expect(idModal(w).exists()).toBe(false)
    expect(viewingBlock(w).exists()).toBe(true)
    w.unmount()
  })

  it('★ 視聴をやめたら文言が消え、今までどおり点呼を開ける', async () => {
    activeRoomsRef.value = ['it-session-1', 'screen-abc']
    const w = await mountView()
    await setViewing(w, true)
    await click(incoming(w).find('button'), w)
    expect(viewingBlock(w).exists()).toBe(true)

    await setViewing(w, false)
    expect(viewingBlock(w).exists()).toBe(false)

    await click(incoming(w).find('button'), w)
    expect(connectMock.mock.calls[0]![1]).toBe('it-session-1')
    expect(opened(w).exists()).toBe(true)
    w.unmount()
  })

  it('見ている最中は、警告デバイスが切れても部品を消さない (部品が視聴を閉じてから消える)', async () => {
    activeRoomsRef.value = ['screen-abc']
    const w = await mountView()
    await setViewing(w, true)

    alarmConnectedRef.value = false
    await w.vm.$nextTick()
    expect(screenShare(w).exists()).toBe(true)

    await setViewing(w, false)
    expect(screenShare(w).exists()).toBe(false)
    w.unmount()
  })

  it('★ 席の期限切れが先に効く: 切れている間は、見ている最中でも画面共有の文言は出ない', async () => {
    seatExpiredRef.value = true
    activeRoomsRef.value = ['it-session-1', 'screen-abc']
    const w = await mountView()
    // 切れている間も画面共有の部品は出ている (見ることはできる)
    expect(screenShare(w).exists()).toBe(true)
    await setViewing(w, true)

    await click(incoming(w).find('button'), w)

    expect(w.find('[data-testid="it-seat-expired"]').exists()).toBe(true)
    expect(viewingBlock(w).exists()).toBe(false)
    expect(connectMock).not.toHaveBeenCalled()
    w.unmount()
  })

  it('本体のボタンは画面共有の着信には反応しない (IT点呼 の着信だけ)', async () => {
    activeRoomsRef.value = ['screen-abc']
    callingRoomsRef.value = ['screen-abc']
    const w = await mountView()

    await press(w)

    expect(connectMock).not.toHaveBeenCalled()
    expect(opened(w).exists()).toBe(false)
    expect(viewingBlock(w).exists()).toBe(false)
    w.unmount()
  })

  it('文言に「トークン」「鍵」「認証」「試験」「開発」を入れない', async () => {
    activeRoomsRef.value = ['it-session-1', 'screen-abc']
    const w = await mountView()
    await setViewing(w, true)
    await click(incoming(w).find('button'), w)

    for (const word of ['トークン', '鍵', '認証', '試験', '開発']) {
      expect(viewingBlock(w).text()).not.toContain(word)
    }
    w.unmount()
  })
})

// 本番 flip 後の新版への載せ替え (Refs ippoan/alc-app#387)。受け画面は着信を待って開いたままに
// なるので、待ち受けだけしている間は「いまリロードして失うものが無い」と申告する。
// 読むのは plugin と同じ口 (`readReloadContext`)
describe('TenkoItAdminView — 新版への載せ替えの申告', () => {
  const safe = () => readReloadContext().safe

  beforeEach(() => {
    resetReloadContext()
  })

  /** 応答を自分で返す照会。返した関数で resolve / reject する */
  function defer(mock: ReturnType<typeof vi.fn>) {
    const calls: Array<{ resolve: (v: unknown) => void, reject: (e: unknown) => void }> = []
    mock.mockImplementation(() => new Promise((resolve, reject) => { calls.push({ resolve, reject }) }))
    return calls
  }

  async function settle(w: Wrapper) {
    await flush()
    await w.vm.$nextTick()
  }

  it('★ 待ち受けだけしている間は安全。画面を離れたら申告を残さない', async () => {
    const w = await mountView()
    expect(readReloadContext()).toEqual({ screen: null, safe: 1, blocked: 0 })

    w.unmount()
    expect(readReloadContext()).toEqual({ screen: null, safe: 0, blocked: 0 })
  })

  it('★ 未登録の席でも、何も入力していなければ安全', async () => {
    localStorage.clear()
    const w = await mountView()
    expect(safe()).toBe(1)
    w.unmount()
  })

  it('★ 着信が鳴っている間は外れ、鳴りやんだら戻る (種別を問わない)', async () => {
    const w = await mountView()
    expect(safe()).toBe(1)

    callingRoomsRef.value = ['it-session-1']
    expect(safe()).toBe(0)
    callingRoomsRef.value = []
    expect(safe()).toBe(1)

    // 遠隔点呼・画面共有の着信でも同じ
    callingRoomsRef.value = ['session-9']
    expect(safe()).toBe(0)
    callingRoomsRef.value = ['screen-abc']
    expect(safe()).toBe(0)
    callingRoomsRef.value = []
    expect(safe()).toBe(1)
    w.unmount()
  })

  it('★ 繋いでいる途中・通話中は外れ、閉じたら戻る', async () => {
    activeRoomsRef.value = ['it-session-1']
    let connected!: () => void
    connectMock.mockImplementation(() => new Promise<void>((resolve) => { connected = resolve }))
    const w = await mountView()
    expect(safe()).toBe(1)

    // 繋いでいる途中 (signaling の応答待ち)
    await click(incoming(w).find('button'), w)
    expect(w.find('[data-testid="it-opened"]').exists()).toBe(false)
    expect(safe()).toBe(0)

    // 通話中
    connected()
    await settle(w)
    expect(w.find('[data-testid="it-opened"]').exists()).toBe(true)
    expect(safe()).toBe(0)

    await click(w.findAll('button').find(b => b.text() === '通話終了')!, w)
    expect(safe()).toBe(1)
    w.unmount()
  })

  it('★ 通話なしで開いている間も外れる', async () => {
    listTenkoSessionsMock.mockResolvedValue({ sessions: [makeSession('session-2')], total: 1, page: 1, per_page: 50 })
    const w = await mountView()
    expect(safe()).toBe(1)

    await click(pendingRows(w)[0]!.find('button'), w)
    expect(w.find('[data-testid="it-opened"]').text()).toContain('通話なしで確定する IT点呼')
    expect(safe()).toBe(0)

    await click(w.findAll('button').find(b => b.text() === '閉じる')!, w)
    expect(safe()).toBe(1)
    w.unmount()
  })

  it('★ 社員番号のモーダルが出ている間は外れ、キャンセルで戻る', async () => {
    localStorage.clear()
    activeRoomsRef.value = ['it-session-1']
    const w = await mountView()
    expect(safe()).toBe(1)

    await click(incoming(w).find('button'), w)
    expect(idModal(w).exists()).toBe(true)
    expect(safe()).toBe(0)

    await click(idModal(w).findAll('button').find(b => b.text() === 'キャンセル')!, w)
    expect(safe()).toBe(1)
    w.unmount()
  })

  it('★ 上部の欄に入力の途中の文字が在る間は外れ、消したら戻る', async () => {
    localStorage.clear()
    const w = await mountView()
    expect(safe()).toBe(1)

    await typeCode(card(w), '00')
    expect(safe()).toBe(0)
    await typeCode(card(w), '')
    expect(safe()).toBe(1)
    w.unmount()
  })

  it('★ 社員番号での登録の照会中は外れ、成功で戻る', async () => {
    localStorage.clear()
    const calls = defer(getEmployeeByCodeMock)
    const w = await mountView()

    await registerOnCard(w, '001')
    expect(calls).toHaveLength(1)
    expect(safe()).toBe(0)

    calls[0]!.resolve({ id: 'mgr-2', name: '点呼 次郎', role: ['manager'] })
    await settle(w)
    expect(card(w).find('[data-testid="it-manager-name"]').text()).toBe('点呼 次郎')
    expect(safe()).toBe(1)
    w.unmount()
  })

  it('★ 社員番号での登録の照会が失敗で終わっても、照会中の印は戻る (欄の文字が残る間は外れたまま)', async () => {
    localStorage.clear()
    const calls = defer(getEmployeeByCodeMock)
    const w = await mountView()

    await registerOnCard(w, '999')
    expect(safe()).toBe(0)
    calls[0]!.reject(new Error('not found'))
    await settle(w)
    expect(card(w).find('[data-testid="it-manager-card-error"]').exists()).toBe(true)
    // 失敗のときは入力を残すので、まだ安全ではない。消せば戻る = 照会中の印は残っていない
    expect(safe()).toBe(0)
    await typeCode(card(w), '')
    expect(safe()).toBe(1)
    w.unmount()
  })

  it('★ カードのタッチでの登録の照会中は外れ、成功・失敗のどちらで終わっても戻る', async () => {
    const calls = defer(lookupEmployeeByCardMock)
    const w = await mountView()
    expect(safe()).toBe(1)

    cardReadRef.value = { seq: 1, lookupId: '04a1b2c3' }
    await settle(w)
    expect(calls).toHaveLength(1)
    expect(safe()).toBe(0)
    calls[0]!.resolve({ id: 'mgr-2', name: '交代 管理', role: ['admin'] })
    await settle(w)
    expect(card(w).find('[data-testid="it-manager-name"]').text()).toBe('交代 管理')
    expect(safe()).toBe(1)

    cardReadRef.value = { seq: 2, lookupId: '04a1b2c3' }
    await settle(w)
    expect(safe()).toBe(0)
    calls[1]!.reject(Object.assign(new Error('not found'), { status: 404 }))
    await settle(w)
    expect(card(w).find('[data-testid="it-manager-card-error"]').exists()).toBe(true)
    expect(safe()).toBe(1)
    w.unmount()
  })

  it('★ 画面共有を見ている間は外れ、やめたら戻る', async () => {
    alarmConnectedRef.value = true
    activeRoomsRef.value = ['screen-abc']
    const w = await mountView()
    expect(safe()).toBe(1)

    w.findComponent('[data-testid="screen-share-view"]').vm.$emit('update:viewing', true)
    expect(safe()).toBe(0)
    w.findComponent('[data-testid="screen-share-view"]').vm.$emit('update:viewing', false)
    expect(safe()).toBe(1)
    w.unmount()
  })
})

// 席の警告デバイスの更新を始めてよいかの材料 (Refs ippoan/alc-app#425)。
// PWA の載せ替えの申告とは別の集合 (useKioskScreen().isDeviceBusy は実物を読む)
describe('TenkoItAdminView — 「機体を使用中」の申告', () => {
  beforeEach(() => {
    activeRoomsRef.value = ['it-session-1']
  })

  it('★ 待機中は申告しない。点呼を開いている間は申告し、判定で閉じたら下ろす', async () => {
    const w = await mountView()
    const { isDeviceBusy } = useKioskScreen()
    expect(isDeviceBusy.value).toBe(false)

    await click(incoming(w).find('button'), w)
    expect(w.find('[data-testid="it-opened"]').exists()).toBe(true)
    expect(isDeviceBusy.value).toBe(true)

    panel(w).vm.$emit('judged', makeSession('session-1', { manager_judgment: 'ok', manager_judgment_method: 'it' }))
    await flush()
    await w.vm.$nextTick()
    expect(isDeviceBusy.value).toBe(false)
    w.unmount()
  })

  it('★ 繋いでいる途中 (まだ開いていない) も申告する。unmount で下りる', async () => {
    cameraStartMock.mockImplementationOnce(() => new Promise<void>(() => {}))
    const w = await mountView()
    const { isDeviceBusy } = useKioskScreen()

    await click(incoming(w).find('button'), w)
    expect(w.find('[data-testid="it-opened"]').exists()).toBe(false)
    expect(isDeviceBusy.value).toBe(true)

    w.unmount()
    expect(isDeviceBusy.value).toBe(false)
  })

  it('★ 運行管理者の確認を待っている間 (社員番号の入力) も申告し、キャンセルで下ろす', async () => {
    localStorage.clear()
    const w = await mountView()
    const { isDeviceBusy } = useKioskScreen()
    expect(isDeviceBusy.value).toBe(false)

    await click(incoming(w).find('button'), w)
    expect(idModal(w).exists()).toBe(true)
    expect(isDeviceBusy.value).toBe(true)

    await click(idModal(w).findAll('button').find(b => b.text() === 'キャンセル')!, w)
    expect(isDeviceBusy.value).toBe(false)
    w.unmount()
  })
})


describe('TenkoItAdminView — 指静脈での登録', () => {
  const veinButtons = (w: Wrapper) => w.findAll('[data-testid="it-vein-register-button"]')
  const lastOpts = () => veinInstances[veinInstances.length - 1]!
  const MGR = { id: 'mgr-9', name: '指 管理', role: ['driver', 'manager'] }

  beforeEach(() => {
    localStorage.clear()
    veinState.ready.value = true
  })
  afterEach(() => {
    noteDeviceToken('manager-device', null)
  })

  it('★ 本番の席 (開発用の印なし) でも、機体がつながっていれば上部の枠に入口を出す', async () => {
    const w = await mountView()
    expect(veinButtons(w)).toHaveLength(1)
    expect(veinInstances.length).toBeGreaterThan(0)
    expect(lastOpts().scope).toBe('manager-device')
    w.unmount()
  })

  it('開発用の席: 上部の枠に「指静脈で登録」が出て、押すと照合する (運行管理者席の鍵)', async () => {
    noteDeviceToken('manager-device', devDeviceJwt())
    const w = await mountView()
    expect(veinButtons(w)).toHaveLength(1)
    expect(card(w).find('[data-testid="it-vein-register-button"]').text()).toBe('指静脈で登録')
    expect(lastOpts().scope).toBe('manager-device')
    await click(veinButtons(w)[0]!, w)
    expect(veinIdentifyMock).toHaveBeenCalledTimes(1)
    w.unmount()
  })

  it('機体が繋がっていなければボタンを出さない。読み取り中・撮り直し・失敗の理由を出す', async () => {
    noteDeviceToken('manager-device', devDeviceJwt())
    veinState.ready.value = false
    const w = await mountView()
    expect(veinButtons(w)).toHaveLength(0)
    veinState.ready.value = true
    veinState.busy.value = true
    await flush()
    expect(veinButtons(w)[0]!.text()).toBe('指を置いてください…')
    expect(veinButtons(w)[0]!.attributes('disabled')).toBeDefined()
    veinState.again.value = true
    await flush()
    expect(veinButtons(w)[0]!.text()).toBe('もう一度置いてください…')
    veinState.busy.value = false
    veinState.error.value = '一致しません (テスト)'
    await flush()
    expect(w.find('[data-testid="it-vein-register-error"]').text()).toBe('一致しません (テスト)')
    w.unmount()
  })

  it('当たった人が manager なら席に登録される (id だけ保存) — 入力欄は消えて名前が出る', async () => {
    noteDeviceToken('manager-device', devDeviceJwt())
    const w = await mountView()
    expect(await lastOpts().onEmployee(MGR as never)).toBeNull()
    await flush()
    expect(card(w).find('[data-testid="it-manager-name"]').text()).toBe('指 管理')
    expect(localStorage.getItem(MANAGER_KEY)).toBe('mgr-9')
    expect(getEmployeeByCodeMock).not.toHaveBeenCalled()
    // 登録しただけでは何も開かない
    expect(connectMock).not.toHaveBeenCalled()
    // 登録済みの席には入口を出さない (社員番号の入口と同じ)
    expect(veinButtons(w)).toHaveLength(0)
    w.unmount()
  })

  it('権限が無い人は理由を返して登録しない', async () => {
    noteDeviceToken('manager-device', devDeviceJwt())
    const w = await mountView()
    const msg = await lastOpts().onEmployee({ id: 'emp-1', name: '山田 太郎', role: ['driver'] } as never)
    expect(msg).toBe('山田 太郎さんには運行管理者の権限がありません')
    await flush()
    expect(card(w).find('[data-testid="it-manager-name"]').exists()).toBe(false)
    expect(localStorage.getItem(MANAGER_KEY)).toBeNull()
    w.unmount()
  })

  it('一致なし・未承認の案内文', async () => {
    noteDeviceToken('manager-device', devDeviceJwt())
    const w = await mountView()
    expect(lastOpts().missMessage).toContain('指静脈が一致する人が見つかりません')
    expect(lastOpts().pendingMessage('山田 太郎')).toContain('山田 太郎さんの指静脈は未承認です')
    expect(lastOpts().pendingMessage(null)).toContain('この人さんの指静脈は未承認です')
    w.unmount()
  })

  it('isIdle: 待機中は true。busy・点呼を開いている間・繋いでいる途中・登録の照会中・画面共有・席の切断では false', async () => {
    noteDeviceToken('manager-device', devDeviceJwt())
    const w = await mountView()
    expect(lastOpts().isIdle()).toBe(true)
    veinState.busy.value = true
    expect(lastOpts().isIdle()).toBe(false)
    veinState.busy.value = false
    // 登録の照会中
    let resolveCode!: (v: unknown) => void
    getEmployeeByCodeMock.mockReturnValue(new Promise((r) => { resolveCode = r }))
    await typeCode(card(w), '001')
    await card(w).findAll('button').find(b => b.text() === '登録')!.trigger('click')
    await flush()
    expect(lastOpts().isIdle()).toBe(false)
    resolveCode({ id: 'mgr-2', name: '点呼 次郎', role: ['manager'] })
    await flush()
    // 席の切断
    await changeButton(w).trigger('click')
    expect(lastOpts().isIdle()).toBe(true)
    seatExpiredRef.value = true
    await flush()
    expect(lastOpts().isIdle()).toBe(false)
    seatExpiredRef.value = false
    // 画面共有を見ている
    alarmConnectedRef.value = true
    activeRoomsRef.value = ['screen-abc']
    await flush()
    w.findComponent('[data-testid="screen-share-view"]').vm.$emit('update:viewing', true)
    await flush()
    expect(lastOpts().isIdle()).toBe(false)
    w.unmount()
  })

  it('モーダルで待つ間は上部の枠の自動照合を止め、モーダル側だけが受ける。登録すると点呼を開く', async () => {
    noteDeviceToken('manager-device', devDeviceJwt())
    localStorage.setItem(MANAGER_KEY, 'mgr-1')
    activeRoomsRef.value = ['it-session-1']
    let release!: () => void
    connectMock.mockImplementation(() => new Promise<void>((r) => { release = r }))
    const w = await mountView()
    // 登録済みの席には入口が無いので、登録を外した状態の設定を取り直す
    await changeButton(w).trigger('click')
    await flush()
    const opts = lastOpts()
    expect(opts.isIdle()).toBe(true)
    // 未登録で開こうとするとモーダル → モーダル側が自動照合を受け、上部の枠は受けない
    await click(incoming(w).find('button'), w)
    expect(idModal(w).exists()).toBe(true)
    // モーダルはボタンを出さず「指を置いてください」だけ (上部の枠のボタンは残る)
    expect(veinButtons(w)).toHaveLength(1)
    expect(idModal(w).find('[data-testid="it-vein-register-prompt"]').text()).toBe('指を置いてください')
    const modalOpts = lastOpts()
    expect(opts.isIdle()).toBe(false)
    expect(modalOpts.isIdle()).toBe(true)
    // 指静脈で登録 → そのまま開く (繋いでいる途中は false)
    getEmployeeByIdMock.mockResolvedValue(MGR)
    const p = modalOpts.onEmployee(MGR as never)
    await flush()
    expect(connectMock).toHaveBeenCalledTimes(1)
    expect(connectMock.mock.calls[0]![1]).toBe('it-session-1')
    release()
    await p
    await flush()
    w.unmount()
  })

  it('モーダルにも入口が出て、指静脈で登録できたら待っていた対象をそのまま開く', async () => {
    noteDeviceToken('manager-device', devDeviceJwt())
    activeRoomsRef.value = ['it-session-1']
    const w = await mountView()
    await click(incoming(w).find('button'), w)
    expect(idModal(w).exists()).toBe(true)
    expect(idModal(w).find('[data-testid="it-vein-register-prompt"]').text()).toBe('指を置いてください')
    expect(idModal(w).find('[data-testid="it-vein-register-button"]').exists()).toBe(false)
    expect(await lastOpts().onEmployee(MGR as never)).toBeNull()
    await flush()
    expect(idModal(w).exists()).toBe(false)
    expect(connectMock).toHaveBeenCalledTimes(1)
    expect(connectMock.mock.calls[0]![1]).toBe('it-session-1')
    expect(localStorage.getItem(MANAGER_KEY)).toBe('mgr-9')
    expect(card(w).find('[data-testid="it-manager-name"]').text()).toBe('指 管理')
    w.unmount()
  })

  it('モーダルで権限が無い人は開かず、モーダルに残る', async () => {
    noteDeviceToken('manager-device', devDeviceJwt())
    activeRoomsRef.value = ['it-session-1']
    const w = await mountView()
    await click(incoming(w).find('button'), w)
    const msg = await lastOpts().onEmployee({ id: 'emp-1', name: '山田 太郎', role: ['driver'] } as never)
    expect(msg).toContain('運行管理者の権限がありません')
    await flush()
    expect(idModal(w).exists()).toBe(true)
    expect(connectMock).not.toHaveBeenCalled()
    w.unmount()
  })

})

describe('TenkoItAdminView — 指静脈で登録できたら「登録完了しました」を鳴らす', () => {
  const MGR = { id: 'mgr-9', name: '指 管理', role: ['manager'] }
  const DRV = { id: 'emp-1', name: '山田 太郎', role: ['driver'] }
  const lastOpts = () => veinInstances[veinInstances.length - 1]!
  const confirmModal = (w: Wrapper) => w.find('[data-testid="it-call-confirm"]')

  async function ring(w: Wrapper, rooms: string[]) {
    activeRoomsRef.value = rooms
    callingRoomsRef.value = rooms
    await flush()
    await w.vm.$nextTick()
  }

  beforeEach(() => {
    veinState.ready.value = true
  })

  it('★ 上部の枠で登録できたら 1 回鳴らす', async () => {
    localStorage.clear()
    const w = await mountView()
    expect(await lastOpts().onEmployee(MGR as never)).toBeNull()
    expect(veinSayMock.mock.calls).toEqual([['ENROLLED']])
    w.unmount()
  })

  it('★ 着信の確認で指を置いたら、通話をつなぐ前に鳴らす', async () => {
    const w = await mountView()
    await ring(w, ['it-session-1'])
    expect(confirmModal(w).exists()).toBe(true)
    expect(await lastOpts().onEmployee(MGR as never)).toBeNull()
    expect(veinSayMock.mock.calls).toEqual([['ENROLLED']])
    expect(connectMock).toHaveBeenCalledTimes(1)
    expect(veinSayMock.mock.invocationCallOrder[0]!).toBeLessThan(connectMock.mock.invocationCallOrder[0]!)
    w.unmount()
  })

  it('★ 遠隔点呼の着信でも、席に登録するので鳴らす', async () => {
    const w = await mountView()
    activeRoomsRef.value = ['session-9']
    callingRoomsRef.value = ['session-9']
    await w.setProps({ remoteRooms: ['session-9'] })
    await flush()
    await w.vm.$nextTick()
    expect(await lastOpts().onEmployee(MGR as never)).toBeNull()
    expect(veinSayMock.mock.calls).toEqual([['ENROLLED']])
    expect(w.emitted('remoteCall')).toEqual([['session-9', MGR]])
    w.unmount()
  })

  it.each([
    ['失敗しても', () => Promise.reject(new Error('unsupported'))],
    ['返らなくても', () => new Promise<void>(() => {})],
  ])('★ 音声の案内が%s、登録して通話をつなぐ', async (_label, say) => {
    veinSayMock.mockImplementation(say)
    const w = await mountView()
    await ring(w, ['it-session-1'])
    expect(await lastOpts().onEmployee(MGR as never)).toBeNull()
    await flush()
    expect(veinSayMock).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem(MANAGER_KEY)).toBe('mgr-9')
    expect(confirmModal(w).exists()).toBe(false)
    expect(connectMock).toHaveBeenCalledTimes(1)
    w.unmount()
  })

  it('★ 権限が無くて登録できなかった人では鳴らさない', async () => {
    localStorage.clear()
    const w = await mountView()
    expect(await lastOpts().onEmployee(DRV as never)).toContain('運行管理者の権限がありません')
    expect(veinSayMock).not.toHaveBeenCalled()
    w.unmount()
  })

  it('★ 顔認証・社員番号・カードで登録したときは鳴らさない', async () => {
    localStorage.clear()
    const face = await mountView()
    face.findComponent(ItTenkoManagerCodeEntry).vm.$emit('verified', MGR)
    await flush()
    expect(localStorage.getItem(MANAGER_KEY)).toBe('mgr-9')
    face.unmount()

    localStorage.clear()
    getEmployeeByCodeMock.mockResolvedValue(MGR)
    const code = await mountView()
    await registerOnCard(code, '001')
    expect(localStorage.getItem(MANAGER_KEY)).toBe('mgr-9')
    code.unmount()

    localStorage.clear()
    lookupEmployeeByCardMock.mockResolvedValue(MGR)
    const touch = await mountView()
    hubCardHandler!('TIMECARD', ['card_id=0123456789abcdef', 'card_kind=felica_idm'], 'vein-station')
    await flush()
    expect(localStorage.getItem(MANAGER_KEY)).toBe('mgr-9')
    touch.unmount()

    expect(veinSayMock).not.toHaveBeenCalled()
  })
})

describe('TenkoItAdminView — 未登録の席に IT点呼 の着信が来たら確認を自動で出す', () => {
  const MGR = { id: 'mgr-9', name: '指 管理', role: ['manager'] }
  const lastOpts = () => veinInstances[veinInstances.length - 1]!
  const prompt = (w: Wrapper) => idModal(w).find('[data-testid="it-vein-register-prompt"]')

  beforeEach(() => {
    localStorage.clear()
    veinState.ready.value = true
  })

  async function ring(w: Wrapper, rooms: string[]) {
    activeRoomsRef.value = rooms
    callingRoomsRef.value = rooms
    await flush()
    await w.vm.$nextTick()
  }

  it('着信が来たら全画面で「指を置いてください」を出し、指静脈で当たればそのまま通話をつなぐ', async () => {
    const w = await mountView()
    expect(idModal(w).exists()).toBe(false)
    await ring(w, ['it-session-1'])
    expect(idModal(w).exists()).toBe(true)
    expect(idModal(w).text()).toContain('IT点呼 の着信')
    expect(idModal(w).text()).toContain('そのまま通話をつなぎます')
    expect(prompt(w).text()).toBe('指を置いてください')
    expect(lastOpts().isIdle()).toBe(true)
    expect(connectMock).not.toHaveBeenCalled()

    expect(await lastOpts().onEmployee(MGR as never)).toBeNull()
    await flush()
    expect(idModal(w).exists()).toBe(false)
    expect(connectMock).toHaveBeenCalledTimes(1)
    expect(connectMock.mock.calls[0]![1]).toBe('it-session-1')
    expect(localStorage.getItem(MANAGER_KEY)).toBe('mgr-9')
    w.unmount()
  })

  it('開いた時点で鳴っている着信にも出す。社員番号でもそのままつなぐ', async () => {
    getEmployeeByCodeMock.mockResolvedValue(MGR)
    activeRoomsRef.value = ['it-session-1']
    callingRoomsRef.value = ['it-session-1']
    const w = await mountView()
    expect(idModal(w).exists()).toBe(true)
    await submitManagerCode(w, '009')
    expect(connectMock).toHaveBeenCalledTimes(1)
    expect(connectMock.mock.calls[0]![1]).toBe('it-session-1')
    w.unmount()
  })

  it('登録済みの席・遠隔点呼だけの着信・画面共有だけの着信では出さない', async () => {
    const w = await mountView()
    await ring(w, ['session-9', 'screen-abc'])
    expect(idModal(w).exists()).toBe(false)
    w.unmount()

    localStorage.setItem(MANAGER_KEY, 'mgr-1')
    callingRoomsRef.value = []
    const w2 = await mountView()
    await ring(w2, ['it-session-1'])
    expect(idModal(w2).exists()).toBe(false)
    expect(connectMock).not.toHaveBeenCalled()
    w2.unmount()
  })

  it('キャンセルした着信には出し直さない。次の着信には出す。部屋が消えたら印も忘れる', async () => {
    const w = await mountView()
    await ring(w, ['it-session-1'])
    await click(idModal(w).findAll('button').find(b => b.text() === 'キャンセル')!, w)
    expect(idModal(w).exists()).toBe(false)
    // 同じ着信が鳴り続けても出し直さない
    await ring(w, ['it-session-1'])
    expect(idModal(w).exists()).toBe(false)
    // 次の着信には出す
    await ring(w, ['it-session-1', 'it-session-2'])
    expect(idModal(w).exists()).toBe(true)
    await click(idModal(w).findAll('button').find(b => b.text() === 'キャンセル')!, w)
    expect(idModal(w).exists()).toBe(false)
    // 部屋が消えてから同じ id で鳴れば、また出す
    await ring(w, [])
    await ring(w, ['it-session-1'])
    expect(idModal(w).exists()).toBe(true)
    w.unmount()
  })

  it('確認を待っている間に着信の部屋が消えたら閉じる。通話なしの対象 (部屋なし) は閉じない', async () => {
    const w = await mountView()
    await ring(w, ['it-session-1'])
    await typeCode(idModal(w), '001')
    await ring(w, [])
    expect(idModal(w).exists()).toBe(false)
    expect(connectMock).not.toHaveBeenCalled()

    listTenkoSessionsMock.mockResolvedValue({ sessions: [makeSession('session-2')], total: 1, page: 1, per_page: 50 })
    await click(w.findAll('button').find(b => b.text() === '更新')!, w)
    await click(pendingRows(w)[0]!.find('button'), w)
    expect(idModal(w).text()).toContain('点呼開始前の確認')
    expect(idModal(w).text()).toContain('そのまま開きます')
    await ring(w, ['session-9'])
    expect(idModal(w).exists()).toBe(true)
    w.unmount()
  })

  it('遠隔点呼の通話中・画面共有を見ている間・席の切断中は出さず、終わったら出す', async () => {
    const w = await mountView()
    await w.setProps({ blocked: true })
    await ring(w, ['it-session-1'])
    expect(idModal(w).exists()).toBe(false)
    expect(w.find('[data-testid="it-blocked-by-remote"]').exists()).toBe(false)
    await w.setProps({ blocked: false })
    await flush()
    expect(idModal(w).exists()).toBe(true)
    await click(idModal(w).findAll('button').find(b => b.text() === 'キャンセル')!, w)

    seatExpiredRef.value = true
    await ring(w, ['it-session-1', 'it-session-2'])
    expect(idModal(w).exists()).toBe(false)
    seatExpiredRef.value = false
    await flush()
    expect(idModal(w).exists()).toBe(true)
    await click(idModal(w).findAll('button').find(b => b.text() === 'キャンセル')!, w)

    alarmConnectedRef.value = true
    await ring(w, ['it-session-1', 'it-session-2', 'screen-abc'])
    w.findComponent('[data-testid="screen-share-view"]').vm.$emit('update:viewing', true)
    await flush()
    await ring(w, ['it-session-1', 'it-session-2', 'it-session-3', 'screen-abc'])
    expect(idModal(w).exists()).toBe(false)
    w.findComponent('[data-testid="screen-share-view"]').vm.$emit('update:viewing', false)
    await flush()
    expect(idModal(w).exists()).toBe(true)
    w.unmount()
  })

  it('社員番号の照会中は出さない (照会が失敗したら出す)', async () => {
    let rejectCode!: (e: unknown) => void
    getEmployeeByCodeMock.mockReturnValue(new Promise((_, r) => { rejectCode = r }))
    const w = await mountView()
    await typeCode(card(w), '001')
    await card(w).findAll('button').find(b => b.text() === '登録')!.trigger('click')
    await flush()
    await ring(w, ['it-session-1'])
    expect(idModal(w).exists()).toBe(false)
    rejectCode(new Error('API エラー (404)'))
    await flush()
    await w.vm.$nextTick()
    expect(idModal(w).exists()).toBe(true)
    w.unmount()
  })

  it('画面を閉じた後の着信では何もしない', async () => {
    const w = await mountView()
    w.unmount()
    await ring(w, ['it-session-1'])
    expect(connectMock).not.toHaveBeenCalled()
  })
})

describe('TenkoItAdminView — 名前を引けていない登録は着信の時点で確かめ直す', () => {
  const MGR = { id: 'mgr-9', name: '指 管理', role: ['manager'] }
  const lastOpts = () => veinInstances[veinInstances.length - 1]!

  beforeEach(() => {
    veinState.ready.value = true
    // 画面を開いたときは席の鍵が取れず、覚えている mgr-1 の名前を引けない
    getEmployeeByIdMock.mockRejectedValueOnce(new Error('席の鍵が取れない'))
  })

  async function ring(w: Wrapper, rooms: string[]) {
    activeRoomsRef.value = rooms
    callingRoomsRef.value = rooms
    await flush()
    await w.vm.$nextTick()
  }

  it('着信で取り直して引けたら、確認を出さない (今までどおり「通話する」で直接つなぐ)', async () => {
    const w = await mountView()
    expect(card(w).find('[data-testid="it-manager-name"]').text()).toBe('(名前を取得できません)')
    await ring(w, ['it-session-1'])
    expect(getEmployeeByIdMock).toHaveBeenCalledTimes(2)
    expect(idModal(w).exists()).toBe(false)
    expect(card(w).find('[data-testid="it-manager-name"]').text()).toBe('運行 管理')
    await click(incoming(w).find('button'), w)
    expect(connectMock).toHaveBeenCalledTimes(1)
    w.unmount()
  })

  it('着信で取り直しても引けなければ確認を出し、指静脈で当たった人でつなぐ。同じ着信で取り直すのは 1 回', async () => {
    getEmployeeByIdMock.mockRejectedValueOnce(new Error('まだ取れない'))
    const w = await mountView()
    await ring(w, ['it-session-1'])
    expect(getEmployeeByIdMock).toHaveBeenCalledTimes(2)
    expect(idModal(w).exists()).toBe(true)
    expect(connectMock).not.toHaveBeenCalled()
    await ring(w, ['it-session-1'])
    expect(getEmployeeByIdMock).toHaveBeenCalledTimes(2)

    expect(await lastOpts().onEmployee(MGR as never)).toBeNull()
    await flush()
    expect(connectMock).toHaveBeenCalledTimes(1)
    expect(panel(w).props('managerId')).toBe('mgr-9')
    w.unmount()
  })

  it('覚えていた人が居なくなっていたら (404) 未登録に戻して確認を出す', async () => {
    getEmployeeByIdMock.mockRejectedValueOnce(Object.assign(new Error('not found'), { status: 404 }))
    const w = await mountView()
    await ring(w, ['it-session-1'])
    expect(idModal(w).exists()).toBe(true)
    expect(localStorage.getItem(MANAGER_KEY)).toBeNull()
    w.unmount()
  })

  it('名前を引けていない登録のまま「通話する」を押しても確認を出す (直接つながない)', async () => {
    getEmployeeByIdMock.mockRejectedValue(new Error('まだ取れない'))
    activeRoomsRef.value = ['it-session-1']
    const w = await mountView()
    await click(incoming(w).find('button'), w)
    expect(idModal(w).exists()).toBe(true)
    expect(connectMock).not.toHaveBeenCalled()
    w.unmount()
  })
})

// 社員番号 (キーパッド) のあと顔認証で確かめて席に登録する。顔認証の中身は ItTenkoManagerCodeEntry.test.ts。
// ここは verified / active を受けたあとの席の動き (face で記録・そのまま開く・照合と着信の自動確認を止める) だけを見る
describe('TenkoItAdminView — 社員番号 + 顔認証での登録', () => {
  const MGR = { id: 'mgr-f', name: '顔 管理', role: ['manager'] }
  const DRV = { id: 'drv-f', name: '顔 運転', role: ['driver'] }
  const entry = (root: { findComponent: Wrapper['findComponent'] }) => root.findComponent(ItTenkoManagerCodeEntry)
  const lastOpts = () => veinInstances[veinInstances.length - 1]!

  beforeEach(() => {
    localStorage.clear()
    resetReloadContext()
  })

  it('★ 上部の枠: 顔認証で確かめた人を face で記録して席に覚えさせる (何も開かない)', async () => {
    const w = await mountView()
    entry(card(w)).vm.$emit('verified', MGR)
    await flush()
    await w.vm.$nextTick()
    expect(card(w).find('[data-testid="it-manager-name"]').text()).toBe('顔 管理')
    expect(localStorage.getItem(MANAGER_KEY)).toBe('mgr-f')
    expect(recordSeatManagerChange).toHaveBeenLastCalledWith('mgr-f', 'face')
    expect(connectMock).not.toHaveBeenCalled()
    w.unmount()
  })

  it('★ モーダル: 顔認証で確かめたら登録してそのまま通話へ進む。上部の枠の入口はモーダルの間は出さない', async () => {
    activeRoomsRef.value = ['it-session-1']
    const w = await mountView()
    await click(incoming(w).find('button'), w)
    expect(idModal(w).exists()).toBe(true)
    expect(card(w).find('[data-testid="it-manager-code-entry"]').exists()).toBe(false)
    entry(idModal(w)).vm.$emit('verified', MGR)
    await flush()
    await w.vm.$nextTick()
    expect(idModal(w).exists()).toBe(false)
    expect(connectMock).toHaveBeenCalledTimes(1)
    expect(recordSeatManagerChange).toHaveBeenLastCalledWith('mgr-f', 'face')
    w.unmount()
  })

  it('権限の無い人が届いたら、入れた欄 (上部の枠・モーダル) に理由を出して登録しない', async () => {
    activeRoomsRef.value = ['it-session-1']
    const w = await mountView()
    entry(card(w)).vm.$emit('verified', DRV)
    await flush()
    await w.vm.$nextTick()
    expect(card(w).find('[data-testid="it-manager-card-error"]').text()).toBe('顔 運転さんには運行管理者の権限がありません')

    await click(incoming(w).find('button'), w)
    entry(idModal(w)).vm.$emit('verified', DRV)
    await flush()
    await w.vm.$nextTick()
    expect(idModal(w).text()).toContain('顔 運転さんには運行管理者の権限がありません')
    expect(connectMock).not.toHaveBeenCalled()
    expect(localStorage.getItem(MANAGER_KEY)).toBeNull()
    w.unmount()
  })

  it('★ 名前の表と同じ取得 (席の鍵) の社員一覧を、上部の枠とモーダルの両方の入口に渡す。取れなければ null', async () => {
    activeRoomsRef.value = ['it-session-1']
    const w = await mountView()
    expect(getEmployeesMock).toHaveBeenCalledTimes(1)
    expect(entry(card(w)).props('employees')).toEqual(EMPLOYEES)
    await click(incoming(w).find('button'), w)
    expect(entry(idModal(w)).props('employees')).toEqual(EMPLOYEES)
    w.unmount()

    getEmployeesMock.mockRejectedValue(new Error('API エラー (403)'))
    const failed = await mountView()
    expect(entry(card(failed)).props('employees')).toBeNull()
    failed.unmount()
  })

  it('★ 顔認証を出している間は、指静脈の照合・読み込み直しを止める', async () => {
    veinState.ready.value = true
    const w = await mountView()
    expect(lastOpts().isIdle()).toBe(true)
    expect(readReloadContext().safe).toBe(1)
    entry(card(w)).vm.$emit('active', true)
    await w.vm.$nextTick()
    expect(lastOpts().isIdle()).toBe(false)
    expect(readReloadContext().safe).toBe(0)

    entry(card(w)).vm.$emit('active', false)
    await w.vm.$nextTick()
    expect(lastOpts().isIdle()).toBe(true)
    w.unmount()
  })
})

describe('TenkoItAdminView — 登録済みの席に来た IT点呼 の着信 (そのまま通話 / 登録を変えて通話)', () => {
  const MGR = { id: 'mgr-9', name: '指 管理', role: ['driver', 'manager'] }
  const confirmModal = (w: Wrapper) => w.find('[data-testid="it-call-confirm"]')
  const keep = (w: Wrapper) => click(confirmModal(w).find('[data-testid="it-call-confirm-keep"]'), w)
  const change = (w: Wrapper) => click(confirmModal(w).find('[data-testid="it-call-confirm-change"]'), w)
  const cancel = (w: Wrapper) => click(confirmModal(w).find('[data-testid="it-call-confirm-cancel"]'), w)
  const entry = (root: { findComponent: Wrapper['findComponent'] }) => root.findComponent(ItTenkoManagerCodeEntry)
  const lastOpts = () => veinInstances[veinInstances.length - 1]!

  async function ring(w: Wrapper, rooms: string[]) {
    activeRoomsRef.value = rooms
    callingRoomsRef.value = rooms
    await flush()
    await w.vm.$nextTick()
  }

  beforeEach(() => {
    resetReloadContext()
  })

  it('★ 着信で今の運行管理者の名前と「そのまま通話」「登録を変えて通話」を出し、まだ開かない。指静脈はモーダルで 1:N に待つ', async () => {
    veinState.ready.value = true
    const w = await mountView()
    await ring(w, ['it-session-1'])
    expect(confirmModal(w).exists()).toBe(true)
    expect(confirmModal(w).find('h3').text()).toBe('IT点呼 の着信')
    expect(confirmModal(w).find('[data-testid="it-call-confirm-name"]').text()).toBe('運行 管理')
    expect(idModal(w).exists()).toBe(false)
    expect(connectMock).not.toHaveBeenCalled()
    expect(lastOpts().isIdle()).toBe(true)
    expect(readReloadContext().safe).toBe(0)
    w.unmount()
  })

  it('★ 確認を閉じてからつながるまで「通話をつないでいます…」を全画面で出し、つながったら消す', async () => {
    let resolveConnect!: () => void
    connectMock.mockImplementation(() => new Promise<void>((resolve) => { resolveConnect = resolve }))
    const w = await mountView()
    await ring(w, ['it-session-1'])
    expect(w.find('[data-testid="it-connecting"]').exists()).toBe(false)
    await keep(w)
    expect(confirmModal(w).exists()).toBe(false)
    expect(w.find('[data-testid="it-connecting"]').text()).toContain('通話をつないでいます')
    resolveConnect()
    await flush()
    await w.vm.$nextTick()
    expect(w.find('[data-testid="it-connecting"]').exists()).toBe(false)
    w.unmount()
  })

  it('★ 「そのまま通話」→ 顔で確かめ直さずにつなぐ', async () => {
    const w = await mountView()
    await ring(w, ['it-session-1'])
    await keep(w)
    expect(confirmModal(w).exists()).toBe(false)
    expect(connectMock).toHaveBeenCalledTimes(1)
    expect(connectMock.mock.calls[0]![1]).toBe('it-session-1')
    expect(w.find('[data-testid="it-opened"]').exists()).toBe(true)
    w.unmount()
  })

  it('★ 「登録を変えて通話」→ 登録の確認 (顔認証の一覧・社員番号・指静脈) を出し、顔で登録したらそのまま通話。キャンセルなら元の登録のまま', async () => {
    const w0 = await mountView()
    await ring(w0, ['it-session-1'])
    await change(w0)
    await click(idModal(w0).findAll('button').find(b => b.text() === 'キャンセル')!, w0)
    expect(localStorage.getItem(MANAGER_KEY)).toBe('mgr-1')
    expect(card(w0).find('[data-testid="it-manager-name"]').text()).toBe('運行 管理')
    w0.unmount()

    const w = await mountView()
    await ring(w, ['it-session-1', 'it-session-2'])
    await change(w)
    expect(confirmModal(w).exists()).toBe(false)
    // 押しただけでは消さない (別の人で通ったら替わる)
    expect(localStorage.getItem(MANAGER_KEY)).toBe('mgr-1')
    expect(idModal(w).find('h3').text()).toBe('IT点呼 の着信')
    expect(entry(idModal(w)).props('employees')).toEqual(EMPLOYEES)
    entry(idModal(w)).vm.$emit('verified', MGR)
    await flush()
    await w.vm.$nextTick()
    expect(idModal(w).exists()).toBe(false)
    expect(recordSeatManagerChange).toHaveBeenLastCalledWith('mgr-9', 'face')
    expect(connectMock).toHaveBeenCalledTimes(1)
    w.unmount()
  })

  it('★ 着信の確認で指を置いたら、当たった人に登録を変えてそのまま通話', async () => {
    veinState.ready.value = true
    const w = await mountView()
    await ring(w, ['it-session-1'])
    expect(await lastOpts().onEmployee(MGR as never)).toBeNull()
    await flush()
    await w.vm.$nextTick()
    expect(confirmModal(w).exists()).toBe(false)
    expect(localStorage.getItem(MANAGER_KEY)).toBe('mgr-9')
    expect(connectMock).toHaveBeenCalledTimes(1)
    w.unmount()
  })

  it('着信の確認の間にカードをタッチしたら、その人に登録を変えてそのまま通話', async () => {
    lookupEmployeeByCardMock.mockResolvedValue(MGR)
    const w = await mountView()
    await ring(w, ['it-session-1'])
    cardReadRef.value = { seq: 1, lookupId: '04a1b2c3' }
    await flush()
    await w.vm.$nextTick()
    expect(confirmModal(w).exists()).toBe(false)
    expect(localStorage.getItem(MANAGER_KEY)).toBe('mgr-9')
    expect(connectMock).toHaveBeenCalledTimes(1)
    w.unmount()
  })

  it('★ 「キャンセル」で閉じて開かない。閉じた着信には出し直さず、次の着信には出す', async () => {
    const w = await mountView()
    await ring(w, ['it-session-1'])
    await cancel(w)
    expect(confirmModal(w).exists()).toBe(false)
    expect(readReloadContext().safe).toBe(0)
    await ring(w, ['it-session-1'])
    expect(confirmModal(w).exists()).toBe(false)
    await ring(w, ['it-session-1', 'it-session-2'])
    expect(confirmModal(w).exists()).toBe(true)
    expect(connectMock).not.toHaveBeenCalled()
    w.unmount()
  })

  it('点呼の記録を引けない IT点呼 の部屋 (it- だけ) の着信には確認を出さない', async () => {
    const w = await mountView()
    await ring(w, ['it-'])
    expect(confirmModal(w).exists()).toBe(false)
    expect(idModal(w).exists()).toBe(false)
    w.unmount()
  })

  it('★ 確認の間にその着信が鳴りやんだら閉じる。別の部屋の増減では閉じない', async () => {
    const w = await mountView()
    await ring(w, ['it-session-1'])
    callingRoomsRef.value = ['it-session-1', 'it-session-2']
    await flush()
    expect(confirmModal(w).exists()).toBe(true)
    callingRoomsRef.value = ['it-session-2']
    await flush()
    await w.vm.$nextTick()
    expect(confirmModal(w).find('[data-testid="it-call-confirm-name"]').exists()).toBe(true)
    // 閉じた後は残っている着信にまた出す (別の部屋)
    await cancel(w)
    callingRoomsRef.value = []
    await flush()
    await w.vm.$nextTick()
    expect(confirmModal(w).exists()).toBe(false)
    w.unmount()
  })

  it('★ 確認の間の警告デバイス本体のボタンは「そのまま通話」と同じ', async () => {
    const w = await mountView()
    await ring(w, ['it-session-1'])
    buttonPressCountRef.value += 1
    await flush()
    await w.vm.$nextTick()
    expect(confirmModal(w).exists()).toBe(false)
    expect(connectMock).toHaveBeenCalledTimes(1)
    w.unmount()
  })

  it('確認の間に席が切れて 2 分たったら閉じる。画面共有を見始めた後の「そのまま通話」は開かず文言を出す', async () => {
    const w = await mountView()
    await ring(w, ['it-session-1'])
    seatExpiredRef.value = true
    await flush()
    await w.vm.$nextTick()
    expect(confirmModal(w).exists()).toBe(false)
    w.unmount()

    seatExpiredRef.value = false
    alarmConnectedRef.value = true
    const w2 = await mountView()
    activeRoomsRef.value = ['it-session-1', 'screen-abc']
    callingRoomsRef.value = ['it-session-1']
    await flush()
    await w2.vm.$nextTick()
    expect(confirmModal(w2).exists()).toBe(true)
    w2.findComponent('[data-testid="screen-share-view"]').vm.$emit('update:viewing', true)
    await flush()
    await keep(w2)
    expect(connectMock).not.toHaveBeenCalled()
    expect(w2.find('[data-testid="it-screen-viewing-block"]').exists()).toBe(true)
    w2.unmount()
  })

  it('★ 着信が鳴っている間は上部の枠の登録の入口を隠し、着信の確認から登録するよう出す', async () => {
    localStorage.clear()
    veinState.ready.value = true
    const w = await mountView()
    expect(entry(card(w)).exists()).toBe(true)
    expect(card(w).find('[data-testid="it-manager-card-ringing"]').exists()).toBe(false)
    await ring(w, ['it-session-1'])
    expect(entry(card(w)).exists()).toBe(false)
    expect(card(w).findAllComponents({ name: 'ItTenkoVeinRegister' })).toHaveLength(0)
    expect(card(w).find('[data-testid="it-manager-card-ringing"]').text()).toBe('着信の確認から登録して通話してください')
    // IT点呼 だけの画面 (remoteRooms なし) は遠隔点呼の着信では隠さない。点呼受付は遠隔点呼の着信でも隠す
    await cancel2(w)
    await ring(w, ['session-9'])
    expect(entry(card(w)).exists()).toBe(true)
    await w.setProps({ remoteRooms: ['session-9'] })
    await flush()
    await w.vm.$nextTick()
    expect(card(w).find('[data-testid="it-manager-card-ringing"]').exists()).toBe(true)
    w.unmount()
  })

  /** 登録のモーダルのキャンセル */
  async function cancel2(w: Wrapper) {
    await click(idModal(w).findAll('button').find(b => b.text() === 'キャンセル')!, w)
  }

  it('部屋の無い未完了の行は、登録済みなら確認なしで通話なしで開く', async () => {
    activeRoomsRef.value = []
    listTenkoSessionsMock.mockResolvedValue({ sessions: [makeSession('session-5')], total: 1, page: 1, per_page: 50 })
    const w = await mountView()
    await click(pendingRows(w)[0]!.find('button'), w)
    expect(confirmModal(w).exists()).toBe(false)
    expect(connectMock).not.toHaveBeenCalled()
    expect(w.find('[data-testid="it-opened"]').exists()).toBe(true)
    w.unmount()
  })
})

describe('TenkoItAdminView — 点呼受付の遠隔点呼 (顔か指静脈で確かめてから渡す)', () => {
  // 顔認証そのもの (同期・カメラ) は FaceIdentityOption.test.ts の領分。ここは出すか・渡す値・一致後の動きだけを見る
  const FaceOptionStub = {
    name: 'FaceIdentityOption',
    props: { employee: Object, auto: Boolean, logContext: Object, label: String, backLabel: String },
    emits: ['verified', 'active', 'back'],
    template: '<div data-testid="face-option-stub" />',
  }
  const MGR = { id: 'mgr-9', name: '指 管理', role: ['driver', 'manager'] }
  const remoteRow = (w: Wrapper) => w.findAll('[data-testid="it-incoming-row"]').find(r => r.attributes('data-kind') === 'remote')!
  const confirmModal = (w: Wrapper) => w.find('[data-testid="it-call-confirm"]')
  const entry = (root: { findComponent: Wrapper['findComponent'] }) => root.findComponent(ItTenkoManagerCodeEntry)
  const lastOpts = () => veinInstances[veinInstances.length - 1]!
  const mountDesk = () => mountView({ FaceIdentityOption: FaceOptionStub })

  /** 点呼受付と同じに、遠隔点呼の部屋 (IT点呼・画面共有以外) を remoteRooms にも渡す */
  async function ring(w: Wrapper, rooms: string[], desk = true) {
    activeRoomsRef.value = rooms
    callingRoomsRef.value = rooms
    if (desk) await w.setProps({ remoteRooms: rooms.filter(r => !r.startsWith('it-') && !r.startsWith('screen-')) })
    await flush()
    await w.vm.$nextTick()
  }
  async function settle(w: Wrapper) {
    await flush()
    await w.vm.$nextTick()
    await w.vm.$nextTick()
  }

  beforeEach(() => {
    resetReloadContext()
  })

  it('★ 登録済みの席: 着信の確認に「遠隔点呼 の着信」と顔か指静脈で確かめる旨を出し、「そのまま通話」で今の運行管理者の顔認証へ進む → 一致したらその人を渡す', async () => {
    const w = await mountDesk()
    await ring(w, ['session-9'])
    expect(confirmModal(w).find('h3').text()).toBe('遠隔点呼 の着信')
    // 運行管理者が通話の前に確かめる指示事項 (遠隔点呼の部屋の id = 点呼の id。Refs ippoan/alc-app#1317)
    expect(confirmModal(w).findComponent({ name: 'RemoteCallInstruction' }).props('sessionId')).toBe('session-9')
    expect(confirmModal(w).find('[data-testid="it-call-confirm-remote-hint"]').exists()).toBe(true)
    expect(w.findComponent(FaceOptionStub).exists()).toBe(false)
    await click(confirmModal(w).find('[data-testid="it-call-confirm-keep"]'), w)
    const face = w.findComponent(FaceOptionStub)
    expect(face.props('employee')).toEqual(MANAGER)
    expect(face.props('auto')).toBe(true)
    expect(confirmModal(w).find('[data-testid="it-call-confirm-keep"]').exists()).toBe(false)
    face.vm.$emit('active', true)
    face.vm.$emit('verified', { verified: true, similarity: 0.9, method: 'face' }, MANAGER)
    // 確認を閉じて busy が下りてから渡す
    expect(w.emitted('remoteCall')).toBeUndefined()
    await settle(w)
    expect(confirmModal(w).exists()).toBe(false)
    expect(w.emitted('remoteCall')).toEqual([['session-9', MANAGER]])
    expect(connectMock).not.toHaveBeenCalled()
    w.unmount()
  })

  it.each(['一致した', 'キャンセルした'])('★ 「そのまま通話」の顔認証を %s 後は、顔認証中の印を残さない (離れた所からログアウトできる)', async (how) => {
    const w = await mountDesk()
    await ring(w, ['session-9'])
    await click(confirmModal(w).find('[data-testid="it-call-confirm-keep"]'), w)
    const face = w.findComponent(FaceOptionStub)
    face.vm.$emit('active', true)
    const log = vi.spyOn(console, 'log')
    expect(logoutSeatManager()).toBe('busy')
    // 断った理由を端末のログに残す
    expect(log).toHaveBeenCalledWith('[seat-confirm] logout busy=callConfirm,face')
    log.mockRestore()
    if (how === '一致した') face.vm.$emit('verified', { verified: true, similarity: 0.9, method: 'face' }, MANAGER)
    else await click(confirmModal(w).find('[data-testid="it-call-confirm-cancel"]'), w)
    await ring(w, [])
    await settle(w)
    expect(confirmModal(w).exists()).toBe(false)
    expect(logoutSeatManager()).toBe('done')
    w.unmount()
  })

  describe('着信で自動の顔認証 (ログインを保っている PC だけ)', () => {
    const face = (w: Wrapper) => w.findComponent(FaceOptionStub)
    let visibility = 'visible'
    async function setVisibility(v: string, w: Wrapper) {
      visibility = v
      document.dispatchEvent(new Event('visibilitychange'))
      await w.vm.$nextTick()
      await w.vm.$nextTick()
    }
    beforeEach(() => {
      keptUntilRef.value = 1
      visibility = 'visible'
      vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility as DocumentVisibilityState)
    })
    afterEach(() => {
      keptUntilRef.value = null
      vi.restoreAllMocks()
    })

    it('★ 遠隔点呼の着信で、押さなくても今の運行管理者の顔認証が始まり、通ったらつながる', async () => {
      const w = await mountDesk()
      await ring(w, ['session-9'])
      expect(face(w).props()).toMatchObject({ employee: MANAGER, auto: true, logContext: { screen: 'it-tenko', scope: 'manager-device', skipUnfinished: true } })
      face(w).vm.$emit('verified', { verified: true, similarity: 0.9, method: 'face' }, MANAGER)
      await settle(w)
      expect(w.emitted('remoteCall')).toEqual([['session-9', MANAGER]])
      w.unmount()
    })

    it('★ 別のタブを見ている間は始めず、戻った時点で始める', async () => {
      const w = await mountDesk()
      await setVisibility('hidden', w)
      await ring(w, ['session-9'])
      expect(confirmModal(w).exists()).toBe(true)
      expect(face(w).exists()).toBe(false)
      await setVisibility('visible', w)
      expect(face(w).exists()).toBe(true)
      // 隠れている間に鳴りやんだ着信では始めない
      await ring(w, [])
      await setVisibility('hidden', w)
      await ring(w, ['session-10'])
      await ring(w, [])
      await setVisibility('visible', w)
      expect(face(w).exists()).toBe(false)
      w.unmount()
    })

    it('★ 「選び直す」で戻ったら、その着信では自動で始め直さない。押して始めた回は途中で閉じても記録する', async () => {
      const w = await mountDesk()
      await ring(w, ['session-9'])
      face(w).vm.$emit('back')
      await w.vm.$nextTick()
      await setVisibility('hidden', w)
      await setVisibility('visible', w)
      expect(face(w).exists()).toBe(false)
      await click(confirmModal(w).find('[data-testid="it-call-confirm-keep"]'), w)
      expect(face(w).props('logContext')).toEqual({ screen: 'it-tenko', scope: 'manager-device' })
      w.unmount()
    })

    it('★ IT点呼 の着信と、ログインを保っていない席では始めない', async () => {
      const w = await mountDesk()
      await ring(w, ['it-session-1'])
      expect(confirmModal(w).exists()).toBe(true)
      expect(face(w).exists()).toBe(false)
      await ring(w, [])
      keptUntilRef.value = null
      await ring(w, ['session-9'])
      expect(confirmModal(w).exists()).toBe(true)
      expect(face(w).exists()).toBe(false)
      w.unmount()
    })
  })

  it('★ 遠隔点呼の画面へ渡してから受け取る (blocked が立つ) までは「通話をつないでいます…」を出す。受け取らなければ 5 秒で下ろす', async () => {
    veinState.ready.value = true
    const w = await mountDesk()
    await ring(w, ['session-9'])
    expect(await lastOpts().onEmployee(MGR as never)).toBeNull()
    await settle(w)
    expect(w.emitted('remoteCall')).toHaveLength(1)
    expect(w.find('[data-testid="it-connecting"]').exists()).toBe(true)
    await w.setProps({ blocked: true })
    await w.vm.$nextTick()
    expect(w.find('[data-testid="it-connecting"]').exists()).toBe(false)
    w.unmount()

    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      callingRoomsRef.value = []
      const w2 = await mountDesk()
      await ring(w2, ['session-9'])
      await lastOpts().onEmployee(MGR as never)
      await settle(w2)
      expect(w2.find('[data-testid="it-connecting"]').exists()).toBe(true)
      vi.advanceTimersByTime(5000)
      await w2.vm.$nextTick()
      expect(w2.find('[data-testid="it-connecting"]').exists()).toBe(false)
      w2.unmount()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('「そのまま通話」の顔認証から「選び直す」で戻る。席の社員一覧に本人がいなければ名前だけで顔認証を出す (顔が無いので指静脈で)', async () => {
    getEmployeesMock.mockResolvedValue(EMPLOYEES.filter(e => e.id !== 'mgr-1'))
    const w = await mountDesk()
    await ring(w, ['session-9'])
    await click(confirmModal(w).find('[data-testid="it-call-confirm-keep"]'), w)
    expect(w.findComponent(FaceOptionStub).props('employee')).toEqual({ id: 'mgr-1', name: '運行 管理' })
    w.findComponent(FaceOptionStub).vm.$emit('back')
    await w.vm.$nextTick()
    expect(w.findComponent(FaceOptionStub).exists()).toBe(false)
    expect(confirmModal(w).find('[data-testid="it-call-confirm-keep"]').exists()).toBe(true)
    w.unmount()
  })

  it('★ 着信の確認で指を置いたら、当たった人に登録を変えてその人を渡す', async () => {
    veinState.ready.value = true
    const w = await mountDesk()
    await ring(w, ['session-9'])
    expect(await lastOpts().onEmployee(MGR as never)).toBeNull()
    await settle(w)
    expect(localStorage.getItem(MANAGER_KEY)).toBe('mgr-9')
    expect(w.emitted('remoteCall')).toEqual([['session-9', MGR]])
    w.unmount()
  })

  it('★ 「登録を変えて通話」→ 登録の確認は社員番号だけのボタンを出さず (顔か指静脈)、顔認証の一覧で確かめた人を渡す', async () => {
    const w = await mountDesk()
    await ring(w, ['session-9'])
    await click(confirmModal(w).find('[data-testid="it-call-confirm-change"]'), w)
    expect(idModal(w).find('h3').text()).toBe('遠隔点呼 の着信')
    expect(entry(idModal(w)).props('biometricOnly')).toBe(true)
    expect(idModal(w).find('[data-testid="it-manager-code-submit"]').exists()).toBe(false)
    entry(idModal(w)).vm.$emit('verified', MGR)
    await settle(w)
    expect(idModal(w).exists()).toBe(false)
    expect(w.emitted('remoteCall')).toEqual([['session-9', MGR]])
    w.unmount()
  })

  it('★ 未登録の席: 遠隔の行で登録の確認 (顔か指静脈) を出す。IT点呼 の確認は社員番号のボタンも出す', async () => {
    localStorage.clear()
    activeRoomsRef.value = ['session-9', 'it-session-1']
    const w = await mountDesk()
    await w.setProps({ remoteRooms: ['session-9'] })
    await click(remoteRow(w).find('button'), w)
    expect(idModal(w).find('h3').text()).toBe('遠隔点呼 の着信')
    expect(entry(idModal(w)).props('biometricOnly')).toBe(true)
    await click(idModal(w).findAll('button').find(b => b.text() === 'キャンセル')!, w)
    await click(w.findAll('[data-testid="it-incoming-row"]').find(r => r.attributes('data-kind') === 'it')!.find('button'), w)
    expect(entry(idModal(w)).props('biometricOnly')).toBe(false)
    w.unmount()
  })

  it('★ 遠隔の確認の間のカードは受けない (登録も変えず、顔か指静脈で確かめるよう出す)', async () => {
    localStorage.clear()
    lookupEmployeeByCardMock.mockResolvedValue(MGR)
    const w = await mountDesk()
    await ring(w, ['session-9'])
    cardReadRef.value = { seq: 1, lookupId: '04a1b2c3' }
    await settle(w)
    expect(lookupEmployeeByCardMock).not.toHaveBeenCalled()
    expect(idModal(w).text()).toContain('遠隔点呼はカード・携帯では受けられません')
    expect(w.emitted('remoteCall')).toBeUndefined()
    w.unmount()

    localStorage.setItem(MANAGER_KEY, 'mgr-1')
    callingRoomsRef.value = []
    const w2 = await mountDesk()
    await ring(w2, ['session-9'])
    expect(confirmModal(w2).exists()).toBe(true)
    cardReadRef.value = { seq: 2, lookupId: '04a1b2c3' }
    await settle(w2)
    expect(lookupEmployeeByCardMock).not.toHaveBeenCalled()
    expect(localStorage.getItem(MANAGER_KEY)).toBe('mgr-1')
    w2.unmount()
  })

  it('★ 遠隔の行は警告デバイスが切れた席・画面共有を見ている間でも止めない。遠隔点呼の画面が通話中・確認中なら止める', async () => {
    seatExpiredRef.value = true
    activeRoomsRef.value = ['session-9']
    const w = await mountDesk()
    await w.setProps({ remoteRooms: ['session-9'] })
    await click(remoteRow(w).find('button'), w)
    expect(confirmModal(w).exists()).toBe(true)
    await click(confirmModal(w).find('[data-testid="it-call-confirm-cancel"]'), w)
    await w.setProps({ blocked: true })
    await click(remoteRow(w).find('button'), w)
    expect(confirmModal(w).exists()).toBe(false)
    expect(w.find('[data-testid="it-blocked-by-remote"]').exists()).toBe(true)
    w.unmount()
  })

  it('★ 遠隔の着信で確認を自動で出す。キャンセルしたら出し直さず、部屋が消えたら忘れて新しい着信でまた出す', async () => {
    const w = await mountDesk()
    await ring(w, ['session-9'])
    await click(confirmModal(w).find('[data-testid="it-call-confirm-cancel"]'), w)
    await ring(w, ['session-9'])
    expect(confirmModal(w).exists()).toBe(false)
    await ring(w, [])
    await ring(w, ['session-9'])
    expect(confirmModal(w).exists()).toBe(true)
    expect(w.emitted('remoteCall')).toBeUndefined()
    w.unmount()
  })

  it('IT点呼 と遠隔点呼が同時に鳴ったら IT点呼 の確認を先に出し、閉じたら遠隔点呼の確認を出す', async () => {
    const w = await mountDesk()
    await ring(w, ['it-session-1', 'session-9'])
    expect(confirmModal(w).find('h3').text()).toBe('IT点呼 の着信')
    await click(confirmModal(w).find('[data-testid="it-call-confirm-cancel"]'), w)
    expect(confirmModal(w).find('h3').text()).toBe('遠隔点呼 の着信')
    w.unmount()
  })

  it('IT点呼 だけの画面 (remoteRooms なし) では遠隔の着信に出さない。遠隔点呼の画面が通話中 (blocked) は出さず、終わったら出す', async () => {
    const w = await mountDesk()
    await ring(w, ['session-9'], false)
    expect(confirmModal(w).exists()).toBe(false)
    w.unmount()

    callingRoomsRef.value = []
    const w2 = await mountDesk()
    await w2.setProps({ blocked: true })
    await ring(w2, ['session-9'])
    expect(confirmModal(w2).exists()).toBe(false)
    await w2.setProps({ blocked: false })
    await settle(w2)
    expect(confirmModal(w2).exists()).toBe(true)
    w2.unmount()
  })

  it('★ 席の切断中でも遠隔の着信には出す (IT点呼 は出さない)', async () => {
    seatExpiredRef.value = true
    const w = await mountDesk()
    await ring(w, ['it-session-1', 'session-9'])
    expect(confirmModal(w).find('h3').text()).toBe('遠隔点呼 の着信')
    w.unmount()
  })
})
