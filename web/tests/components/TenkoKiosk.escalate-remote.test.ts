import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import TenkoKiosk from '~/components/TenkoKiosk.vue'
import type { TenkoSchedule, TenkoSession } from '~/types'
import { noteDeviceToken } from '~/utils/token-selection'

// 血圧を必須にすると血圧計が壊れた日に全車が出庫できなくなるため、測れないときは
// 運行管理者が遠隔で対応する経路へ移す (Refs ippoan/alc-app-s3#135)。
//
// ここは **useTenkoKiosk を本物のまま**使う。見たいのが「段の数が変わらない」
// 「セッションが二重にならない」という composable と画面の**配線**そのものだから。
// (他の TenkoKiosk テストは composable を mock して画面側だけを見ている)

// --- 実機・ネットワーク依存だけを差し替える ---
const getPendingSchedules = vi.fn()
const startTenkoSession = vi.fn()
const escalateTenkoSessionToRemote = vi.fn()
const getEmployeeByNfcId = vi.fn()
const getTenkoSession = vi.fn()

vi.mock('~/utils/api', () => ({
  getEmployeeByNfcId: (...args: unknown[]) => getEmployeeByNfcId(...args),
  getEmployeeByCode: vi.fn(),
  getTenkoSession: (...args: unknown[]) => getTenkoSession(...args),
  getPendingSchedules: (...args: unknown[]) => getPendingSchedules(...args),
  startTenkoSession: (...args: unknown[]) => startTenkoSession(...args),
  escalateTenkoSessionToRemote: (...args: unknown[]) => escalateTenkoSessionToRemote(...args),
  updateMeasurement: vi.fn(),
  submitMedical: vi.fn(),
  submitSelfDeclaration: vi.fn(),
  submitDailyInspection: vi.fn(),
  confirmInstruction: vi.fn(),
  submitReport: vi.fn(),
  cancelTenkoSession: vi.fn(),
  uploadFacePhoto: vi.fn(),
  // 点呼の開始で免許証の打刻を書く (中身は TenkoKiosk.test.ts の「打刻」)
  punchTimecard: vi.fn(async () => {}),
  getCarryingItems: vi.fn(async () => []),
  getMeasurements: vi.fn(async () => ({ measurements: [], total: 0, page: 1, per_page: 50 })),
  submitCarryingItemChecks: vi.fn(),
  listTenkoSessions: vi.fn(async () => ({ sessions: [], total: 0, page: 1, per_page: 50 })),
}))

const webRtcConnect = vi.fn(async () => {})
const webRtcDisconnect = vi.fn()
// 通話の録画は TenkoKiosk.test.ts で見る (Refs ippoan/alc-app#870)
mockNuxtImport('useCallRecording', () => () => ({ start: vi.fn(), stop: vi.fn(async () => {}), levels: ref(null) }))
mockNuxtImport('useWebRtc', () => () => ({
  isConnected: ref(false),
  isPeerConnected: ref(false),
  remoteStream: ref(null),
  error: ref(null),
  connect: webRtcConnect,
  startStreaming: vi.fn(async () => {}),
  disconnect: webRtcDisconnect,
}))

// 遠隔点呼の部屋に付ける端末の鍵 (それ以外は本物の useDeviceToken)
const getDeviceJwtMock = vi.fn(async (): Promise<string | null> => null)
mockNuxtImport('useDeviceToken', original => () => ({ ...original(), getDeviceJwt: getDeviceJwtMock }))

const cameraStart = vi.fn(async () => {})
mockNuxtImport('useCamera', () => () => ({
  stream: ref(null), videoRef: ref(null), isActive: ref(false),
  start: cameraStart, stop: vi.fn(),
}))

mockNuxtImport('useFaceSync', () => () => ({ isSyncing: ref(false), sync: vi.fn(async () => {}) }))
mockNuxtImport('useDemoMode', () => () => ({ isDemoMode: ref(false) }))
// 本人確認の段は指静脈。照合の中身は見ないので、最初の段の人に当たったことにして渡す口を捕まえる
const veinIdentify = vi.hoisted(() => ({ onEmployee: null as null | ((emp: { id: string, name: string }) => unknown) }))
mockNuxtImport('useVeinEmployeeIdentify', () => (opts: { onEmployee: (emp: { id: string, name: string }) => unknown }) => {
  veinIdentify.onEmployee = opts.onEmployee
  return { busy: ref(false), again: ref(false), error: ref(null), reRegister: ref(null), identify: vi.fn(), sync: vi.fn() }
})
mockNuxtImport('useBleGateway', () => () => ({ latestTemperature: ref(null), latestBloodPressure: ref(null) }))
mockNuxtImport('useFingerprint', () => () => ({
  isFingerprintAvailable: ref(false),
  isEmployeeAuthorized: vi.fn(() => false),
  authorizeEmployee: vi.fn(),
  requestFingerprint: vi.fn(),
}))
// 血圧計を使う端末 = 切り替えボタンが出る条件
mockNuxtImport('useBloodPressureSetting', () => () => ({ bpEnabled: ref(true), setBpEnabled: vi.fn() }))
// 血圧を使う端末 = 「遠隔点呼に切り替える」の逃げ道が出る側 (Refs ippoan/alc-app#347)
mockNuxtImport('useBpUiEnabled', () => () => ({ bpUiState: ref('show'), showBpUi: ref(true) }))
mockNuxtImport('useCoreS3Stage', () => () => ({ syncStep: vi.fn(), sendResult: vi.fn(), sendMeasurementId: vi.fn() }))

// --- 合成データ (実在の乗務員・カード番号は書かない) ---
const EMPLOYEE = { id: 'emp-test-1', name: 'テスト太郎', face_approval_status: 'approved' }
const SESSION_ID = 'sess-test-1'

function makeSchedule(): TenkoSchedule {
  return {
    id: 'sched-test-1', tenant_id: 't-1', employee_id: EMPLOYEE.id,
    tenko_type: 'pre_operation', responsible_manager_name: '管理者',
    scheduled_at: '2026-09-16T08:00:00Z', instruction: null,
    consumed: false, consumed_by_session_id: null, overdue_notified_at: null,
    created_at: '2026-09-16T00:00:00Z', updated_at: '2026-09-16T00:00:00Z',
  }
}

function makeSession(): TenkoSession {
  return {
    id: SESSION_ID, tenant_id: 't-1', employee_id: EMPLOYEE.id, schedule_id: 'sched-test-1',
    tenko_type: 'pre_operation', status: 'medical_pending',
    identity_verified_at: null, identity_face_photo_url: null,
    measurement_id: null, alcohol_result: null, alcohol_value: null,
    alcohol_tested_at: null, alcohol_face_photo_url: null,
    temperature: null, systolic: null, diastolic: null, pulse: null,
    medical_measured_at: null, medical_manual_input: null,
    instruction_confirmed_at: null,
    report_vehicle_road_status: null, report_driver_alternation: null,
    report_no_report: null, report_submitted_at: null,
    location: null, responsible_manager_name: null, cancel_reason: null,
    interrupted_at: null, resumed_at: null, resume_reason: null, resumed_by_user_id: null,
    self_declaration: null, safety_judgment: null, daily_inspection: null,
    carrying_items_checked: null,
    started_at: null, completed_at: null,
    created_at: '2026-09-16T00:00:00Z', updated_at: '2026-09-16T00:00:00Z',
    carins_cert_no: null, carins_vehicle_id: null,
    carins_expires_on: null, carins_matched_by: null,
    // 車検証で車両番号が決まった点呼 = 車両番号の段は通らない (この試験の関心は体温・血圧の段)
    vehicle_number: 'テスト車両', vehicle_number_source: 'carins',
  } as TenkoSession
}

/** 非同期の watch コールバックが落ち着くまで待つ */
async function settle(wrapper: { vm: { $nextTick: () => Promise<void> } }) {
  for (let i = 0; i < 5; i++) {
    await wrapper.vm.$nextTick()
    await Promise.resolve()
  }
}

/** ステップバーの段 (ラベル入りのチップ) */
function stepChips(wrapper: ReturnType<typeof mountSuspended> extends Promise<infer W> ? W : never) {
  return wrapper.findAll('div.whitespace-nowrap')
}
function stepLabelsOf(wrapper: Parameters<typeof stepChips>[0]) {
  return stepChips(wrapper).map(c => c.text())
}
/** いま光っている段 (= 現在地) */
function currentStepOf(wrapper: Parameters<typeof stepChips>[0]) {
  return stepChips(wrapper).findIndex(c => c.classes().includes('bg-blue-600'))
}

function escalateButton(wrapper: Parameters<typeof stepChips>[0]) {
  return wrapper.findAll('button').find(b => b.text() === '遠隔点呼に切り替える')
}
function reasonButton(wrapper: Parameters<typeof stepChips>[0], reason: string) {
  return wrapper.findAll('button').find(b => b.text() === reason)
}

/**
 * 切り替えボタン → 理由を選ぶ、の 2 手。理由は自由入力にせず選択肢から選ばせるので、
 * サーバへ渡る `reason` は必ずこの一覧のどれかになる。
 */
async function escalate(wrapper: Parameters<typeof stepChips>[0], reason = '血圧計の故障') {
  await escalateButton(wrapper)!.trigger('click')
  await settle(wrapper)
  await reasonButton(wrapper, reason)!.trigger('click')
  await settle(wrapper)
}

/** 自動点呼を血圧の段まで進める */
async function mountAtMedicalStep(props: { remoteMode?: boolean } = {}) {
  const wrapper = await mountSuspended(TenkoKiosk, {
    shallow: true,
    props,
    // 遠隔点呼バナーは <ClientOnly> の中。shallow だと中身ごと消えるので、
    // スロットをそのまま出すスタブに差し替えて文言を見えるようにする
    global: { stubs: { ClientOnly: { template: '<div><slot /></div>' } } },
  })

  wrapper.findComponent({ name: 'NfcStatus' }).vm.$emit('read', 'nfc-test-1')
  await settle(wrapper)

  // 自動点呼は予定選択を挟む。遠隔点呼は挟まない
  if (!props.remoteMode) {
    wrapper.findComponent({ name: 'TenkoScheduleSelect' }).vm.$emit('select', makeSchedule())
    await settle(wrapper)
  }

  await veinIdentify.onEmployee!({ id: EMPLOYEE.id, name: EMPLOYEE.name })
  await settle(wrapper)

  return wrapper
}

describe('TenkoKiosk — 血圧が測れないとき遠隔点呼に切り替える (Refs ippoan/alc-app-s3#135)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getEmployeeByNfcId.mockResolvedValue(EMPLOYEE)
    getDeviceJwtMock.mockResolvedValue(null)
    getPendingSchedules.mockResolvedValue([makeSchedule()])
    startTenkoSession.mockResolvedValue(makeSession())
    escalateTenkoSessionToRemote.mockResolvedValue({ ...makeSession(), escalated_to_remote_at: '2026-09-16T08:05:00Z' })
    // 本人確認のときの顔は監視カメラで残す設定 (端末では撮らない。撮る流れは TenkoKiosk.vein.test.ts)
    localStorage.setItem('alc-identity-face', 'cam')
  })

  it('切り替えの理由は選択肢から選ばせる (自由入力にしない)', async () => {
    const wrapper = await mountAtMedicalStep()

    // 1 手目では理由を聞くだけで、まだ切り替わらない
    await escalateButton(wrapper)!.trigger('click')
    await settle(wrapper)
    expect(wrapper.text()).toContain('切り替える理由を選んでください')
    expect(escalateTenkoSessionToRemote).not.toHaveBeenCalled()
    for (const reason of ['血圧計の故障', '血圧計が繋がっていない', 'その他']) {
      expect(reasonButton(wrapper, reason)).toBeDefined()
    }

    await reasonButton(wrapper, '血圧計が繋がっていない')!.trigger('click')
    await settle(wrapper)

    // 選んだ語がそのまま reason として届く
    expect(escalateTenkoSessionToRemote).toHaveBeenCalledWith(SESSION_ID, '血圧計が繋がっていない')
    wrapper.unmount()
  })

  it('理由を選ばずにやめれば切り替わらない', async () => {
    const wrapper = await mountAtMedicalStep()

    await escalateButton(wrapper)!.trigger('click')
    await settle(wrapper)
    await wrapper.findAll('button').find(b => b.text() === 'やめる')!.trigger('click')
    await settle(wrapper)

    expect(escalateTenkoSessionToRemote).not.toHaveBeenCalled()
    expect(webRtcConnect).not.toHaveBeenCalled()
    expect(escalateButton(wrapper)).toBeDefined()
    wrapper.unmount()
  })

  it('遠隔に切り替えると映像が繋がる', async () => {
    const wrapper = await mountAtMedicalStep()
    // 血圧の段では、自動点呼のあいだは繋がない
    expect(webRtcConnect).not.toHaveBeenCalled()

    await escalate(wrapper)

    // 部屋の登録は接続時なので、繋がないと運行管理者の一覧に出てこない
    expect(cameraStart).toHaveBeenCalled()
    expect(webRtcConnect).toHaveBeenCalledTimes(1)
    expect(webRtcConnect.mock.calls[0]![1]).toBe(SESSION_ID)
    // 端末の鍵が取れない kiosk は token を付けない (従来どおり)
    expect(webRtcConnect.mock.calls[0]![3]).toBeUndefined()
    wrapper.unmount()
  })

  it('端末の鍵が取れる kiosk は、遠隔点呼の部屋に鍵を付けて入る (自己申告の端末 ID は付けない)', async () => {
    getDeviceJwtMock.mockResolvedValue('kiosk.jwt.token')
    const wrapper = await mountAtMedicalStep()
    await escalate(wrapper)
    expect(webRtcConnect).toHaveBeenCalledTimes(1)
    expect(webRtcConnect.mock.calls[0]).toEqual([expect.any(String), SESSION_ID, 'room', 'kiosk.jwt.token'])
    wrapper.unmount()
  })

  it('端末の鍵の取得が throw しても token 無しで部屋に入る', async () => {
    getDeviceJwtMock.mockRejectedValue(new Error('boom'))
    const wrapper = await mountAtMedicalStep()
    await escalate(wrapper)
    expect(webRtcConnect).toHaveBeenCalledTimes(1)
    expect(webRtcConnect.mock.calls[0]).toEqual([expect.any(String), SESSION_ID, 'room', undefined])
    wrapper.unmount()
  })

  it('遠隔に切り替えても段の数が変わらない', async () => {
    const wrapper = await mountAtMedicalStep()
    const labelsBefore = stepLabelsOf(wrapper)
    const currentBefore = currentStepOf(wrapper)
    expect(labelsBefore).toContain('予定選択')
    expect(currentBefore).toBeGreaterThanOrEqual(0)

    await escalate(wrapper)

    // 段の一覧は setup 時の remoteMode で固定 → 数もラベルも現在地も動かない
    expect(stepLabelsOf(wrapper)).toEqual(labelsBefore)
    expect(currentStepOf(wrapper)).toBe(currentBefore)
    wrapper.unmount()
  })

  it('遠隔に切り替えてもセッションは 1 つのまま', async () => {
    const wrapper = await mountAtMedicalStep()
    expect(startTenkoSession).toHaveBeenCalledTimes(1)

    await escalate(wrapper)

    // 新しい点呼を起こさず、同じ id のまま切り替える
    expect(startTenkoSession).toHaveBeenCalledTimes(1)
    expect(escalateTenkoSessionToRemote).toHaveBeenCalledTimes(1)
    expect(escalateTenkoSessionToRemote).toHaveBeenCalledWith(SESSION_ID, '血圧計の故障')
    wrapper.unmount()
  })

  it('サーバへの通知が失敗しても遠隔の画面に入れる', async () => {
    // サーバ側の口は別 PR。まだ無い (404) 想定
    escalateTenkoSessionToRemote.mockRejectedValue(new Error('API エラー (404)'))
    const wrapper = await mountAtMedicalStep()

    await escalate(wrapper, 'その他')

    // 通信は落ちても画面は必ず遠隔へ移る (「サーバが応えないから切り替わらない」を作らない)
    expect(wrapper.text()).toContain('遠隔点呼に切り替えました (その他)')
    expect(webRtcConnect).toHaveBeenCalledTimes(1)
    // 切り替え済みなのでボタンは消える (二度押しで二重に切り替わらない)
    expect(escalateButton(wrapper)).toBeUndefined()
    wrapper.unmount()
  })

  it('最初から遠隔のときは従来どおり動く', async () => {
    const wrapper = await mountAtMedicalStep({ remoteMode: true })

    // 予定選択を挟まない段の一覧 (従来どおり)
    expect(stepLabelsOf(wrapper)).not.toContain('予定選択')
    // 遠隔点呼が業務前に固定されるバグの修正後は、画面には出さないが
    // 種別 (業務前/業務後) を引き継ぐために予定を裏で取得する
    expect(getPendingSchedules).toHaveBeenCalledWith(EMPLOYEE.id)
    // 従来の遠隔点呼バナー (切替の文言ではない)
    expect(wrapper.text()).toContain('遠隔点呼モード — 運行管理者がビデオ通話で確認しています')
    // 右上に重ね、スマホ幅では出さない
    expect(wrapper.find('[data-testid="remote-banner"]').classes()).toEqual(expect.arrayContaining(['hidden', 'md:block', 'fixed', 'right-2']))
    // 切り替えボタンは出ない
    expect(escalateButton(wrapper)).toBeUndefined()
    // ★ 最初から遠隔点呼なら、運行管理者が要る最後の段 (指示確認・運行報告) まで部屋に入らない
    // (入ると運行管理者席の警告デバイスが着信を鳴らす。2026-11-01 実機)
    expect(webRtcConnect).not.toHaveBeenCalled()
    expect(escalateTenkoSessionToRemote).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})

describe('TenkoKiosk — 体温・血圧の段に今日の血圧を出す (Refs ippoan/alc-app#987)', () => {
  const STAND_BP = { systolic: 128, diastolic: 80, pulse: 70, measured_at: '2026-12-13T22:12:00Z', over: false }
  const jwt = (payload: object) => `h.${btoa(JSON.stringify(payload))}.s`

  beforeEach(() => {
    vi.clearAllMocks()
    noteDeviceToken('kiosk', null)
    getEmployeeByNfcId.mockResolvedValue(EMPLOYEE)
    getDeviceJwtMock.mockResolvedValue(null)
    getPendingSchedules.mockResolvedValue([makeSchedule()])
    startTenkoSession.mockResolvedValue(makeSession())
    localStorage.setItem('alc-identity-face', 'cam')
  })

  it('今日の血圧は下の「血圧」の枠 (BleStatus) へ渡し、上に 1 行では出さない', async () => {
    getTenkoSession.mockResolvedValue({ ...makeSession(), stand_bp: STAND_BP })
    const wrapper = await mountAtMedicalStep()
    expect(getTenkoSession).toHaveBeenCalledWith(SESSION_ID)
    expect(wrapper.findComponent({ name: 'BleStatus' }).props('standBp')).toEqual(STAND_BP)
    expect(wrapper.text()).not.toContain('今日の血圧 128/80')
    expect(wrapper.find('[data-testid="stand-bp-missing"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('体温の平時の値も枠 (BleStatus) へ渡す (Refs ippoan/alc-app#983)', async () => {
    const base = { baseline: 36.5, tolerance: 0.3 }
    getTenkoSession.mockResolvedValue({ ...makeSession(), stand_bp: STAND_BP, temperature_baseline: base })
    const wrapper = await mountAtMedicalStep()
    expect(wrapper.findComponent({ name: 'BleStatus' }).props('temperatureBaseline')).toEqual(base)
    wrapper.unmount()
  })

  it('平時の値から外れていても、その印ごと枠へ渡す (赤字は枠の側で出す)', async () => {
    const over = { ...STAND_BP, systolic: 168, diastolic: 104, over: true }
    getTenkoSession.mockResolvedValue({ ...makeSession(), stand_bp: over })
    const wrapper = await mountAtMedicalStep()
    expect(wrapper.findComponent({ name: 'BleStatus' }).props('standBp')).toEqual(over)
    expect(wrapper.text()).not.toContain('今日の血圧 168/104')
    wrapper.unmount()
  })

  it('今日の血圧が無ければ、測定台で測るよう案内し、遠隔点呼に切り替わることを出す', async () => {
    getTenkoSession.mockResolvedValue({ ...makeSession(), stand_bp: null })
    const wrapper = await mountAtMedicalStep()
    expect(wrapper.find('[data-testid="stand-bp-missing"]').text()).toBe(
      '今日の血圧がありません。測定台で測ってから進むと、自動点呼のまま進めます。このまま進むと遠隔点呼に切り替わります。',
    )
    expect(wrapper.find('[data-testid="stand-bp"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('開発用の端末では、血圧が無くても切り替わらないので後半を出さない', async () => {
    noteDeviceToken('kiosk', jwt({ dev_device: true }))
    getTenkoSession.mockResolvedValue({ ...makeSession(), stand_bp: null })
    const wrapper = await mountAtMedicalStep()
    const text = wrapper.find('[data-testid="stand-bp-missing"]').text()
    expect(text).toBe('今日の血圧がありません。測定台で測ってから進むと、自動点呼のまま進めます。')
    expect(text).not.toContain('遠隔点呼に切り替わります')
    noteDeviceToken('kiosk', null)
    wrapper.unmount()
  })

  it('取れなければ (失敗・古い backend) 何も足さない', async () => {
    getTenkoSession.mockRejectedValue(new Error('API エラー (500)'))
    const wrapper = await mountAtMedicalStep()
    expect(wrapper.find('[data-testid="stand-bp"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="stand-bp-missing"]').exists()).toBe(false)
    // 段はそのまま (点呼を止めない)
    expect(wrapper.text()).toContain('血圧は測定台で測った値を使います')
    wrapper.unmount()
  })
})
