import { describe, it, expect, vi, onTestFinished, beforeEach, afterEach } from 'vitest'
import { pressCode, clearCode, submitCode } from '../helpers/code-keypad'
import { ref, readonly, defineComponent } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import NormalMeasurement from '~/components/NormalMeasurement.vue'

// 通常点呼の中で IT点呼 を選ぶ流れ (`itSelectable`) と、**`itSelectable` を付けない通常点呼が
// 今までと変わらないこと**を固定する (Refs ippoan/alc-app#387, #436)。測定は結果が出た時点で
// 保存し (`defer_tenko: true`)、結果の画面の「IT点呼 / 終了」(押されなければ 30 秒) で点呼を確定する。alc-app は main へのマージから
// 数分で本番に出るので、「印が無い端末 = `itSelectable` なし」の挙動 (送る body・通信の本数・
// 画面) をここで釘付けにする。モックと stub は NormalMeasurement.itMode.test.ts と同じ形。
// 既存の NormalMeasurement.test.ts / NormalMeasurement.itMode.test.ts は 1 行も書き換えていない。

// --- 定数のモック ---

// `IT_TENKO_ALLOW_IC_CARD` (社員証の回にも IT点呼 を許す一時的な定数) の**両側**をこのファイルで
// 固定する。vi.mock は先頭へ巻き上がるので、factory から読む値は vi.hoisted で作る。
// ほかの export (値の綴り・`IT_TENKO_METHOD` 等) は本物のまま残す
const flags = vi.hoisted(() => ({ allowIcCard: true }))
vi.mock('~/utils/it-tenko', async (importOriginal) => {
  const actual = await importOriginal<typeof import('~/utils/it-tenko')>()
  return {
    ...actual,
    get IT_TENKO_ALLOW_IC_CARD() { return flags.allowIcCard },
  }
})

// --- API のモック ---

const getEmployeeByNfcIdMock = vi.fn()
const getEmployeeByCodeMock = vi.fn()
const punchTimecardMock = vi.fn(async () => {})
const startMeasurementMock = vi.fn(async () => ({ id: 'measurement-1' }))
const updateMeasurementMock = vi.fn()
const confirmTenkoMock = vi.fn()

vi.mock('~/utils/api', () => ({
  getEmployeeByNfcId: (nfcId: string) => getEmployeeByNfcIdMock(nfcId),
  getEmployeeByCode: (code: string) => getEmployeeByCodeMock(code),
  punchTimecard: (cardId: string) => punchTimecardMock(cardId),
  startMeasurement: (employeeId: string) => startMeasurementMock(employeeId),
  updateMeasurement: (id: string, data: Record<string, unknown>) => updateMeasurementMock(id, data),
  confirmMeasurementTenko: (id: string, method: string) => confirmTenkoMock(id, method),
  uploadBlowVideo: vi.fn(async () => 'https://example.com/blow.webm'),
  lookupCarInspection: vi.fn(async () => null),
}))

vi.mock('~/utils/video-store', () => ({
  saveVideo: vi.fn(async () => 'video-1'),
  markVideoUploaded: vi.fn(async () => {}),
  getPendingVideos: vi.fn(async () => []),
  cleanupOldVideos: vi.fn(async () => {}),
}))

// --- composable のモック ---

const demoModeRef = ref(false)
mockNuxtImport('useDemoMode', () => () => ({ isDemoMode: demoModeRef }))

const isOnlineRef = ref(true)
const offlineSaveMock = vi.fn(async (..._args: unknown[]) => 'queued' as const)
mockNuxtImport('useOfflineSync', () => () => ({
  isOnline: isOnlineRef,
  pending: ref(0),
  isSyncing: ref(false),
  save: offlineSaveMock,
  syncQueue: vi.fn(),
}))

mockNuxtImport('useFaceSync', () => () => ({ isSyncing: ref(false), sync: vi.fn(async () => {}) }))

mockNuxtImport('useCamera', () => () => ({
  stream: ref(null),
  videoRef: ref(null),
  isActive: ref(false),
  start: vi.fn(async () => {}),
  stop: vi.fn(),
  takeSnapshotAsync: vi.fn(async () => null),
}))

mockNuxtImport('useVideoRecorder', () => () => ({
  isRecording: ref(false),
  startRecording: vi.fn(),
  stopRecording: vi.fn(async () => null),
}))

mockNuxtImport('useBleGateway', () => () => ({
  latestTemperature: readonly(ref(null)),
  latestBloodPressure: readonly(ref(null)),
  hasBpHardware: readonly(ref(false)),
}))
mockNuxtImport('useBpUiEnabled', () => () => ({ bpUiState: ref('unused'), showBpUi: ref(false) }))
mockNuxtImport('useStrayAlcohol', () => () => ({ latest: readonly(ref(null)) }))
mockNuxtImport('useCoreS3Stage', () => () => ({ syncStep: vi.fn(), sendResult: vi.fn(), sendMeasurementId: vi.fn() }))
mockNuxtImport('useCoreS3Serial', () => () => ({ isConnected: ref(false), onEvent: () => () => {} }))

// IT点呼 の通話。**生成されたか**と、渡された点呼の記録の id を見る
type CallState = 'idle' | 'connecting' | 'calling' | 'judged' | 'cancelled' | 'unavailable'
const itCall = {
  state: ref<CallState>('idle'),
  judgment: ref<{ judgment: 'ok' | 'ng', reason: string | null } | null>(null),
  isDisconnected: ref(false),
  error: ref<string | null>(null),
  start: vi.fn(async (_id: string) => { itCall.state.value = 'calling' }),
  reconnect: vi.fn(async () => {}),
  stop: vi.fn(() => {
    itCall.state.value = 'idle'
    itCall.judgment.value = null
  }),
}
const useItTenkoCallSpy = vi.fn()
const itCallLevels = ref<{ mic: number | null, remote: number | null } | null>(null)
mockNuxtImport('useItTenkoCall', () => () => {
  useItTenkoCallSpy()
  return {
    state: itCall.state,
    judgment: itCall.judgment,
    localStream: ref(null),
    remoteStream: ref(null),
    isConnected: ref(false),
    isPeerConnected: ref(false),
    isDisconnected: itCall.isDisconnected,
    error: itCall.error,
    audioLevels: itCallLevels,
    start: itCall.start,
    reconnect: itCall.reconnect,
    stop: itCall.stop,
  }
})
// 通常点呼の画面が通話の層を直接作っていないことも見る
const useWebRtcSpy = vi.fn()
mockNuxtImport('useWebRtc', () => () => {
  useWebRtcSpy()
  return {
    isConnected: ref(false),
    isPeerConnected: ref(false),
    remoteStream: ref(null),
    error: ref(null),
    connect: vi.fn(),
    startStreaming: vi.fn(),
    disconnect: vi.fn(),
  }
})

// --- 子 component のスタブ ---

const NfcStatusStub = defineComponent({
  name: 'NfcStatus',
  emits: ['read'],
  template: '<div data-testid="nfc-stub" />',
})
const BleStatusStub = defineComponent({
  name: 'BleStatus',
  emits: ['skip', 'next'],
  template: '<div data-testid="ble-status-stub" />',
})
const AlcMeasurementStub = defineComponent({
  name: 'AlcMeasurement',
  emits: ['result', 'error', 'stateChange'],
  template: '<div data-testid="alc-measurement-stub" />',
})
const TenkoVideoCallStub = defineComponent({
  name: 'TenkoVideoCall',
  template: '<div data-testid="video-call-stub" />',
})

const EMPLOYEE = { id: 'emp-1', name: '山田太郎', face_approval_status: 'approved' }
const LICENSE_ID = '2601012901010'
const IT_CALL_NOT_STARTED = 'IT点呼の通話を始められませんでした。運行管理者に連絡してください'

type Wrapper = Awaited<ReturnType<typeof mountSuspended>>
type CardType = 'driver_license' | 'car_inspection' | 'other' | undefined

type Props = { itMode?: boolean, itSelectable?: boolean }

async function mountNm(props: Props = {}) {
  return await mountSuspended(NormalMeasurement, {
    props,
    global: {
      stubs: {
        NfcStatus: NfcStatusStub,
        BleStatus: BleStatusStub,
        AlcMeasurement: AlcMeasurementStub,
        TenkoVideoCall: TenkoVideoCallStub,
        ClientOnly: false,
        Teleport: true,
      },
    },
  })
}

async function flush(wrapper: Wrapper) {
  await new Promise(resolve => setTimeout(resolve, 0))
  await wrapper.vm.$nextTick()
}

/** NfcStatus の read を、第 4 引数 (card_type) つきで発火させる */
async function touch(wrapper: Wrapper, cardType: CardType, nfcId = LICENSE_ID) {
  wrapper.findComponent(NfcStatusStub).vm.$emit('read', nfcId, undefined, 'bridge', cardType)
  await flush(wrapper)
}

function measurementResult(resultType: 'normal' | 'over' = 'normal') {
  return {
    employeeId: 'emp-1',
    alcoholValue: resultType === 'over' ? 0.3 : 0,
    resultType,
    deviceUseCount: 1,
    measuredAt: new Date('2026-01-01T00:00:00Z'),
  }
}

type Choice = 'alcohol' | 'pre-operation' | 'post-operation'

/** 種別を選んだところから測定結果が届くところまで進める (始業だけ車検証の段を飛ばす) */
async function measure(wrapper: Wrapper, choice: Choice = 'alcohol', resultType: 'normal' | 'over' = 'normal') {
  await wrapper.find(`[data-testid="choice-${choice}"]`).trigger('click')
  await wrapper.vm.$nextTick()
  if (choice === 'pre-operation') {
    await wrapper.find('[data-testid="vehicle-skip"]').trigger('click')
    await wrapper.vm.$nextTick()
  }
  wrapper.findComponent(BleStatusStub).vm.$emit('skip')
  await wrapper.vm.$nextTick()
  wrapper.findComponent(AlcMeasurementStub).vm.$emit('result', measurementResult(resultType))
  await flush(wrapper)
}

/** 免許証のタッチから測定結果が届くところまで進める */
async function runToResult(wrapper: Wrapper, choice: Choice = 'alcohol') {
  await touch(wrapper, 'driver_license')
  await measure(wrapper, choice)
}

function completedBodies() {
  return updateMeasurementMock.mock.calls
    .map(call => call[1] as Record<string, unknown>)
    .filter(body => body.status === 'completed')
}

function nextButton(wrapper: Wrapper) {
  return wrapper.findAll('button').find(b => b.text() === '次の測定へ')
}

function exposed(wrapper: Wrapper) {
  return wrapper.vm as unknown as {
    isIdle: boolean
    startForEmployee: (id: string, name: string) => Promise<boolean>
  }
}

/** この端末に繋いだ機体で読んだ社員証 (startForEmployee) から測定結果が届くところまで進める */
async function runFromPunch(wrapper: Wrapper) {
  const started = await exposed(wrapper).startForEmployee('emp-9', '佐藤花子')
  expect(started).toBe(true)
  await wrapper.vm.$nextTick()
  wrapper.findComponent(BleStatusStub).vm.$emit('skip')
  await wrapper.vm.$nextTick()
  wrapper.findComponent(AlcMeasurementStub).vm.$emit('result', measurementResult())
  await flush(wrapper)
}

/** 通常点呼の完了の PUT が今まで送っていた key (この並びのまま) */
const COMPLETED_BODY_KEYS = [
  'status',
  'alcohol_value',
  'result_type',
  'device_use_count',
  'face_photo_url',
  'measured_at',
  'temperature',
  'systolic',
  'diastolic',
  'pulse',
  'medical_measured_at',
  'face_verified',
  'medical_manual_input',
  'record_as_tenko',
  'tenko_type',
  'carins_cert_no',
  'carins_vehicle_id',
]
/** 本人確認を通った回の完了の PUT の key (今までの key の後ろに `identity_method` が 1 つ) */
// どの経路も体温の段を [スキップ] で抜けるので、最後にスキップの印 (medical_skipped) が乗る
const SAVED_BODY_KEYS = [...COMPLETED_BODY_KEYS, 'identity_method', 'medical_skipped']

/** IT点呼 を選べる回の完了の PUT の key (今までの key の後ろに `defer_tenko` と `identity_method`) */
const DEFERRED_BODY_KEYS = [...COMPLETED_BODY_KEYS, 'defer_tenko', 'identity_method', 'medical_skipped']
const ALREADY_NORMAL = '通常点呼として記録済みのため、IT点呼 は選べません'
const CONFIRM_FAILED = '通信に失敗したため、通常点呼として記録されます'

const itButton = (wrapper: Wrapper) => wrapper.find('[data-testid="result-it"]')
const finishButton = (wrapper: Wrapper) => wrapper.find('[data-testid="result-finish"]')
const countdown = (wrapper: Wrapper) => wrapper.find('[data-testid="result-countdown"]')
const notice = (wrapper: Wrapper) => wrapper.find('[data-testid="tenko-notice"]')

/** 確定待ちの 30 秒だけを偽の時計にする (flush の setTimeout は本物のまま) */
function fakeInterval() {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
}

afterEach(() => {
  vi.useRealTimers()
})

beforeEach(() => {
  vi.clearAllMocks()
  flags.allowIcCard = true
  startMeasurementMock.mockImplementation(async () => ({ id: 'measurement-1' }))
  demoModeRef.value = false
  isOnlineRef.value = true
  itCall.state.value = 'idle'
  itCall.judgment.value = null
  itCall.isDisconnected.value = false
  itCall.error.value = null
  getEmployeeByNfcIdMock.mockResolvedValue(EMPLOYEE)
  getEmployeeByCodeMock.mockResolvedValue(EMPLOYEE)
  // backend は完了の PUT に点呼の記録の id を返す。`defer_tenko` を受けた回は記録を作らず確定待ち
  updateMeasurementMock.mockImplementation(async (_id: string, data: Record<string, unknown>) => data.defer_tenko
    ? { id: 'measurement-1', tenko_session_id: null, tenko_pending: true }
    : { id: 'measurement-1', tenko_session_id: 'session-1' })
  confirmTenkoMock.mockImplementation(async (_id: string, method: string) => ({
    tenko_session_id: method === 'IT点呼' ? 'session-it' : 'session-normal',
    tenko_method: method,
  }))
})

describe('NormalMeasurement — itSelectable なし (通常点呼は今までと 1 つも変わらない)', () => {
  it('★ prop なし: 免許証で本人確認しても確定待ちにせず、測定の結果で点呼まで保存する', async () => {
    const wrapper = await mountNm()
    await runToResult(wrapper)

    expect(itButton(wrapper).exists()).toBe(false)
    expect(completedBodies()).toHaveLength(1)
    expect(Object.keys(completedBodies()[0]!)).toEqual(SAVED_BODY_KEYS)
    expect(updateMeasurementMock).toHaveBeenCalledTimes(1)
    expect(confirmTenkoMock).not.toHaveBeenCalled()
    expect(nextButton(wrapper)).toBeTruthy()
    // 通話の composable も作らない
    expect(useItTenkoCallSpy).not.toHaveBeenCalled()
    expect(useWebRtcSpy).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('★ itSelectable = false: 結果の画面の DOM は prop なしと同一', async () => {
    const plain = await mountNm()
    await runToResult(plain)
    const expected = plain.html()
    plain.unmount()
    vi.clearAllMocks()

    const wrapper = await mountNm({ itSelectable: false })
    await runToResult(wrapper)

    expect(wrapper.html()).toBe(expected)
    expect(completedBodies()).toHaveLength(1)
    expect(Object.keys(completedBodies()[0]!)).toEqual(SAVED_BODY_KEYS)
    expect(useItTenkoCallSpy).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('mount の後で itSelectable が立っても、その画面では IT点呼 を選べない (通話の composable を作っていない)', async () => {
    const wrapper = await mountNm()
    await wrapper.setProps({ itSelectable: true })
    await runToResult(wrapper)

    expect(itButton(wrapper).exists()).toBe(false)
    expect(completedBodies()).toHaveLength(1)
    expect('defer_tenko' in completedBodies()[0]!).toBe(false)
    wrapper.unmount()
  })
})

describe('NormalMeasurement — itSelectable: 即保存と、IT点呼 を選べる条件', () => {
  it('★ 免許証の回は結果が出た時点で PUT し (defer_tenko 付き・tenko_method なし)、結果の画面に「IT点呼 / 終了」と 30 秒を出す', async () => {
    const wrapper = await mountNm({ itSelectable: true })
    await runToResult(wrapper)

    expect(completedBodies()).toHaveLength(1)
    const body = completedBodies()[0]!
    expect(Object.keys(body)).toEqual(DEFERRED_BODY_KEYS)
    expect(body.defer_tenko).toBe(true)
    expect('tenko_method' in body).toBe(false)
    expect(body.identity_method).toBe('license')
    expect(offlineSaveMock).not.toHaveBeenCalled()

    expect(itButton(wrapper).text()).toBe('IT点呼 (運行管理者と通話)')
    expect(finishButton(wrapper).text()).toBe('終了')
    expect(countdown(wrapper).text()).toBe('あと 30 秒で終了します')
    // 確定待ちの間は「次の測定へ」も、判定待ちの画面も出さない
    expect(nextButton(wrapper)).toBeUndefined()
    expect(wrapper.find('[data-testid="it-call-panel"]').exists()).toBe(false)
    // 値と判定は今までどおり結果カードに出る
    expect(wrapper.text()).toContain('0.00 mg/L')
    expect(confirmTenkoMock).not.toHaveBeenCalled()
    expect(itCall.start).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('保存中はボタンを出さない (確定待ちは保存が済んで tenko_pending が返ってから)', async () => {
    updateMeasurementMock.mockReturnValue(new Promise(() => {}))
    const wrapper = await mountNm({ itSelectable: true })
    await runToResult(wrapper)

    expect(wrapper.text()).toContain('保存中...')
    expect(itButton(wrapper).exists()).toBe(false)
    expect(wrapper.find('[data-testid="it-call-panel"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('★ 保存中に「次の測定へ」で戻ったら、遅れて返った確定待ちを次の回に持ち込まない', async () => {
    fakeInterval()
    let resolveSave: (v: unknown) => void = () => {}
    updateMeasurementMock.mockReturnValueOnce(new Promise((r) => { resolveSave = r }))
    const wrapper = await mountNm({ itSelectable: true })
    await runToResult(wrapper)

    await nextButton(wrapper)!.trigger('click')
    await flush(wrapper)
    resolveSave({ id: 'measurement-1', tenko_session_id: null, tenko_pending: true })
    await flush(wrapper)
    vi.advanceTimersByTime(60_000)
    await flush(wrapper)

    expect(confirmTenkoMock).not.toHaveBeenCalled()
    expect(wrapper.findComponent(NfcStatusStub).exists()).toBe(true)
    wrapper.unmount()
  })

  it('★ 結果が出た直後 (保存の前) に「次の測定へ」で戻っても、始めた測定を完了にする (/measurements/null にしない。Refs #676)', async () => {
    const wrapper = await mountNm({ itSelectable: true })
    await touch(wrapper, 'driver_license')
    await wrapper.find('[data-testid="choice-alcohol"]').trigger('click')
    await wrapper.vm.$nextTick()
    wrapper.findComponent(BleStatusStub).vm.$emit('skip')
    await wrapper.vm.$nextTick()
    wrapper.findComponent(AlcMeasurementStub).vm.$emit('result', measurementResult())
    // 結果画面が出たら、保存が進む前に押す (2026-11-12 の 2 件は写真のアップロード中に押されていた)
    for (let i = 0; i < 20 && !nextButton(wrapper); i++) await wrapper.vm.$nextTick()
    await nextButton(wrapper)!.trigger('click')
    await flush(wrapper)
    await flush(wrapper)

    expect(updateMeasurementMock.mock.calls.map(c => c[0])).toEqual(['measurement-1'])
    expect(completedBodies()).toHaveLength(1)
    // 戻ったときに消える値も、始めた回のものが載る (2026-12-23 に本人確認の方法が空で残った)
    expect(completedBodies()[0]!.identity_method).toBe('license')
    expect(completedBodies()[0]!.medical_skipped).toBe(true)
    expect(offlineSaveMock).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('★ tenko_pending を返さない backend では確定待ちにせず「次の測定へ」の形のまま', async () => {
    updateMeasurementMock.mockImplementation(async () => ({ id: 'measurement-1', tenko_session_id: 'session-1' }))
    const wrapper = await mountNm({ itSelectable: true })
    await runToResult(wrapper)

    expect(completedBodies()[0]!.defer_tenko).toBe(true)
    expect(itButton(wrapper).exists()).toBe(false)
    expect(nextButton(wrapper)).toBeTruthy()
    expect(itCall.start).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('★ 見出しと進み具合の表示は prop なしの結果の画面と同じ (段を増やさない)。本人確認の入口も狭めない', async () => {
    const plain = await mountNm()
    const idleHtml = plain.html()
    await runToResult(plain)
    const header = plain.find('header').html()
    plain.unmount()

    const wrapper = await mountNm({ itSelectable: true })
    expect(wrapper.html()).toBe(idleHtml)
    await runToResult(wrapper)

    expect(wrapper.find('header').html()).toBe(header)
    wrapper.unmount()
  })

  it.each(['other', 'car_inspection', undefined] as const)(
    '★ 免許証でないタップ (card_type = %s) は断らずに進み、確定待ちにせず保存する',
    async (cardType) => {
      const wrapper = await mountNm({ itSelectable: true })
      await touch(wrapper, cardType)
      await measure(wrapper)

      expect(itButton(wrapper).exists()).toBe(false)
      expect(completedBodies()).toHaveLength(1)
      expect(Object.keys(completedBodies()[0]!)).toEqual(SAVED_BODY_KEYS)
      expect(completedBodies()[0]!.identity_method).toBe('nfc_card')
      expect(nextButton(wrapper)).toBeTruthy()
      wrapper.unmount()
    },
  )

  it('★ 社員証 (この端末に繋いだ機体で読んだ打刻からの直行) は、定数が true なら確定待ちにし、IT点呼 で確定できる', async () => {
    const wrapper = await mountNm({ itSelectable: true })
    await runFromPunch(wrapper)

    expect(Object.keys(completedBodies()[0]!)).toEqual(DEFERRED_BODY_KEYS)
    expect(completedBodies()[0]!.identity_method).toBe('ic_card')
    expect(completedBodies()[0]!.tenko_type).toBe('normal')

    await itButton(wrapper).trigger('click')
    await flush(wrapper)

    expect(confirmTenkoMock).toHaveBeenCalledWith('measurement-1', 'IT点呼')
    expect(itCall.start).toHaveBeenCalledWith('session-it')
    wrapper.unmount()
  })

  it('★ 定数が false なら、社員証の回は確定待ちにしない (記録は ic_card のまま)', async () => {
    flags.allowIcCard = false
    const wrapper = await mountNm({ itSelectable: true })
    await runFromPunch(wrapper)

    expect(itButton(wrapper).exists()).toBe(false)
    expect(Object.keys(completedBodies()[0]!)).toEqual(SAVED_BODY_KEYS)
    expect(completedBodies()[0]!.identity_method).toBe('ic_card')
    wrapper.unmount()
  })

  it('★ 免許証の回は、定数が false でも確定待ちにする', async () => {
    flags.allowIcCard = false
    const wrapper = await mountNm({ itSelectable: true })
    await runToResult(wrapper)

    expect(completedBodies()[0]!.defer_tenko).toBe(true)
    expect(itButton(wrapper).exists()).toBe(true)
    wrapper.unmount()
  })

  it('★ 手入力でも確定待ちにして IT点呼 を選べる', async () => {
    const wrapper = await mountNm({ itSelectable: true })

    await wrapper.findAll('button').find(b => b.text() === '手動でIDを入力する')!.trigger('click')
    await pressCode(wrapper, '0001')
    await submitCode(wrapper)
    await flush(wrapper)
    await measure(wrapper)

    expect(itButton(wrapper).exists()).toBe(true)
    expect(completedBodies()[0]!.defer_tenko).toBe(true)
    expect(completedBodies()[0]!.identity_method).toBe('manual')
    wrapper.unmount()
  })

  it('★ オフラインでは今までどおり端末に保存する (確定待ちにしない)', async () => {
    const wrapper = await mountNm({ itSelectable: true })
    await touch(wrapper, 'driver_license')
    isOnlineRef.value = false
    await measure(wrapper)

    expect(updateMeasurementMock).not.toHaveBeenCalled()
    expect(offlineSaveMock).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(offlineSaveMock.mock.calls[0])).not.toContain('identity_method')
    expect(JSON.stringify(offlineSaveMock.mock.calls[0])).not.toContain('defer_tenko')
    expect(itButton(wrapper).exists()).toBe(false)
    expect(wrapper.find('[data-testid="it-call-not-started"]').exists()).toBe(false)
    expect(nextButton(wrapper)).toBeTruthy()
    wrapper.unmount()
  })

  it('★ デモモードでは確定待ちにしない', async () => {
    const wrapper = await mountNm({ itSelectable: true })
    await touch(wrapper, 'driver_license')
    await wrapper.find('[data-testid="choice-alcohol"]').trigger('click')
    await wrapper.vm.$nextTick()
    wrapper.findComponent(BleStatusStub).vm.$emit('skip')
    await wrapper.vm.$nextTick()
    demoModeRef.value = true
    wrapper.findComponent(AlcMeasurementStub).vm.$emit('result', measurementResult())
    await flush(wrapper)

    expect(itButton(wrapper).exists()).toBe(false)
    expect('defer_tenko' in completedBodies()[0]!).toBe(false)
    wrapper.unmount()
  })

  it('測定の開始レコードが無い回 (保存が端末のキューへ回る) は確定待ちにしない', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    startMeasurementMock.mockRejectedValue(new Error('500'))
    const wrapper = await mountNm({ itSelectable: true })
    await runToResult(wrapper)

    expect(itButton(wrapper).exists()).toBe(false)
    expect(offlineSaveMock).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('★ PUT に失敗したら端末に保存し、確定待ちにしない', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    updateMeasurementMock.mockRejectedValue(new Error('500'))
    const wrapper = await mountNm({ itSelectable: true })
    await runToResult(wrapper)

    expect(offlineSaveMock).toHaveBeenCalledTimes(1)
    expect(itButton(wrapper).exists()).toBe(false)
    expect(wrapper.find('[data-testid="it-call-not-started"]').exists()).toBe(false)
    expect(nextButton(wrapper)).toBeTruthy()
    wrapper.unmount()
  })

  it.each([
    { name: 'itMode だけ', props: { itMode: true } },
    { name: 'itMode と itSelectable の両方', props: { itMode: true, itSelectable: true } },
  ])('★ $name: 確定待ちにせず、最初から IT点呼 として保存して通話へ (回帰)', async ({ props }) => {
    const wrapper = await mountNm(props)
    await runToResult(wrapper)

    expect(completedBodies()).toHaveLength(1)
    expect(completedBodies()[0]!.tenko_method).toBe('IT点呼')
    expect('defer_tenko' in completedBodies()[0]!).toBe(false)
    expect(itButton(wrapper).exists()).toBe(false)
    expect(confirmTenkoMock).not.toHaveBeenCalled()
    expect(itCall.start).toHaveBeenCalledWith('session-1')
    expect(useItTenkoCallSpy).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })
})

describe('NormalMeasurement — itSelectable: 「終了」と 30 秒', () => {
  it('★ 「終了」: 通常点呼で確定して待機の画面へ戻る', async () => {
    const wrapper = await mountNm({ itSelectable: true })
    await runToResult(wrapper)

    await finishButton(wrapper).trigger('click')
    await flush(wrapper)

    expect(confirmTenkoMock).toHaveBeenCalledTimes(1)
    expect(confirmTenkoMock).toHaveBeenCalledWith('measurement-1', '通常点呼')
    expect(itCall.start).not.toHaveBeenCalled()
    expect(wrapper.findComponent(NfcStatusStub).exists()).toBe(true)
    expect(updateMeasurementMock).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('「終了」の確定が通信エラーでも画面を止めず待機へ戻る', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    confirmTenkoMock.mockRejectedValue(new Error('network'))
    const wrapper = await mountNm({ itSelectable: true })
    await runToResult(wrapper)

    await finishButton(wrapper).trigger('click')
    await flush(wrapper)

    expect(wrapper.findComponent(NfcStatusStub).exists()).toBe(true)
    expect(warn).toHaveBeenCalledWith('[Measurement] tenko confirm (normal) failed:', expect.any(Error))
    wrapper.unmount()
  })

  it('★ 残り秒数が減り、30 秒で通常点呼として確定して「次の測定へ」の形に戻る (自動では次へ戻らない)', async () => {
    fakeInterval()
    const wrapper = await mountNm({ itSelectable: true })
    await runToResult(wrapper)

    vi.advanceTimersByTime(29_000)
    await flush(wrapper)
    expect(countdown(wrapper).text()).toBe('あと 1 秒で終了します')
    expect(confirmTenkoMock).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1_000)
    await flush(wrapper)

    expect(confirmTenkoMock).toHaveBeenCalledTimes(1)
    expect(confirmTenkoMock).toHaveBeenCalledWith('measurement-1', '通常点呼')
    expect(itButton(wrapper).exists()).toBe(false)
    expect(nextButton(wrapper)).toBeTruthy()
    // 結果の画面のまま
    expect(wrapper.findComponent(NfcStatusStub).exists()).toBe(false)
    expect(itCall.start).not.toHaveBeenCalled()

    // タイマーは止まっている
    vi.advanceTimersByTime(60_000)
    await flush(wrapper)
    expect(confirmTenkoMock).toHaveBeenCalledTimes(1)
    expect(updateMeasurementMock).toHaveBeenCalledTimes(1)

    await nextButton(wrapper)!.trigger('click')
    await wrapper.vm.$nextTick()
    expect(wrapper.findComponent(NfcStatusStub).exists()).toBe(true)
    wrapper.unmount()
  })

  it('★ 確定待ちのまま画面を離れたら (unmount)、タイマーを止める (確定はサーバーの見回りに任せる)', async () => {
    fakeInterval()
    const wrapper = await mountNm({ itSelectable: true })
    await runToResult(wrapper)

    wrapper.unmount()
    vi.advanceTimersByTime(60_000)
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(confirmTenkoMock).not.toHaveBeenCalled()
    expect(updateMeasurementMock).toHaveBeenCalledTimes(1)
  })

  it('reset のあと、次の回が免許証ならまた 30 秒から数える', async () => {
    fakeInterval()
    const wrapper = await mountNm({ itSelectable: true })
    await runToResult(wrapper)
    vi.advanceTimersByTime(10_000)
    await flush(wrapper)
    await finishButton(wrapper).trigger('click')
    await flush(wrapper)

    await runToResult(wrapper)

    expect(countdown(wrapper).text()).toBe('あと 30 秒で終了します')
    expect(completedBodies()).toHaveLength(2)
    wrapper.unmount()
  })
})

describe('NormalMeasurement — itSelectable: 確定待ちでは「中断」を送らない (Refs ippoan/alc-app#857)', () => {
  it('確定待ち (IT点呼 / 終了) のまま画面を離れても、PUT は保存の 1 回だけ', async () => {
    const wrapper = await mountNm({ itSelectable: true })
    await runToResult(wrapper)
    expect(finishButton(wrapper).exists()).toBe(true)

    window.dispatchEvent(new Event('pagehide'))
    wrapper.unmount()

    expect(updateMeasurementMock).toHaveBeenCalledTimes(1)
    expect(completedBodies()).toHaveLength(1)
  })
})

describe('NormalMeasurement — itSelectable: 「IT点呼」', () => {
  it('★ IT点呼 で確定し、返った tenko_session_id で通話を始めて判定待ちの画面に入る', async () => {
    const wrapper = await mountNm({ itSelectable: true })
    await runToResult(wrapper)

    await itButton(wrapper).trigger('click')
    await flush(wrapper)

    expect(confirmTenkoMock).toHaveBeenCalledTimes(1)
    expect(confirmTenkoMock).toHaveBeenCalledWith('measurement-1', 'IT点呼')
    expect(itCall.start).toHaveBeenCalledTimes(1)
    expect(itCall.start).toHaveBeenCalledWith('session-it')
    // PUT は保存の 1 回だけ
    expect(updateMeasurementMock).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="it-call-panel"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="video-call-stub"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="it-call-end"]').text()).toBe('未完了のまま終了')
    // 判定待ちの間は結果カードを出さない
    expect(itButton(wrapper).exists()).toBe(false)
    expect(nextButton(wrapper)).toBeUndefined()
    wrapper.unmount()
  })

  it.each([
    { choice: 'alcohol' as const, tenkoType: 'normal' },
    { choice: 'pre-operation' as const, tenkoType: 'pre_operation' },
    { choice: 'post-operation' as const, tenkoType: 'post_operation' },
  ])('★ $tenkoType でも同じ — 即保存し、IT点呼 で確定して通話へ', async ({ choice, tenkoType }) => {
    const wrapper = await mountNm({ itSelectable: true })
    await runToResult(wrapper, choice)

    expect(completedBodies()[0]).toMatchObject({ tenko_type: tenkoType, defer_tenko: true, record_as_tenko: true })

    await itButton(wrapper).trigger('click')
    await flush(wrapper)

    expect(confirmTenkoMock).toHaveBeenCalledWith('measurement-1', 'IT点呼')
    expect(itCall.start).toHaveBeenCalledWith('session-it')
    wrapper.unmount()
  })

  it('★ 検知あり (over) の回でも即保存し、IT点呼 を選べる (判定は運行管理者がする)', async () => {
    const wrapper = await mountNm({ itSelectable: true })
    await touch(wrapper, 'driver_license')
    await measure(wrapper, 'alcohol', 'over')

    expect(completedBodies()[0]).toMatchObject({ result_type: 'over', alcohol_value: 0.3, defer_tenko: true })
    expect(wrapper.text()).toContain('0.30 mg/L')

    await itButton(wrapper).trigger('click')
    await flush(wrapper)

    expect(itCall.start).toHaveBeenCalledWith('session-it')
    wrapper.unmount()
  })

  it('★ 確定の呼び出し中はボタンを押せない (二重押しで 2 度確定しない)。タイマーも止まる', async () => {
    fakeInterval()
    let resolveConfirm: (v: unknown) => void = () => {}
    confirmTenkoMock.mockReturnValue(new Promise((r) => { resolveConfirm = r }))
    const wrapper = await mountNm({ itSelectable: true })
    await runToResult(wrapper)

    await itButton(wrapper).trigger('click')
    await flush(wrapper)
    expect(itButton(wrapper).attributes('disabled')).toBeDefined()
    expect(finishButton(wrapper).attributes('disabled')).toBeDefined()

    // disabled を抜けて届いた 2 度目の emit も受けない
    wrapper.findComponent({ name: 'ResultCard' }).vm.$emit('it')
    await flush(wrapper)
    vi.advanceTimersByTime(60_000)
    await flush(wrapper)
    expect(confirmTenkoMock).toHaveBeenCalledTimes(1)

    resolveConfirm({ tenko_session_id: 'session-it', tenko_method: 'IT点呼' })
    await flush(wrapper)
    expect(itCall.start).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('★ 409 (既に通常点呼で確定済み) なら案内を出し、「次の測定へ」の形にする', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    confirmTenkoMock.mockRejectedValue(Object.assign(new Error('API エラー (409)'), { status: 409 }))
    const wrapper = await mountNm({ itSelectable: true })
    await runToResult(wrapper)

    await itButton(wrapper).trigger('click')
    await flush(wrapper)

    expect(notice(wrapper).text()).toBe(ALREADY_NORMAL)
    expect(itCall.start).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="it-call-panel"]').exists()).toBe(false)
    expect(itButton(wrapper).exists()).toBe(false)
    expect(nextButton(wrapper)).toBeTruthy()

    // 次の測定へ戻ると案内は消える
    await nextButton(wrapper)!.trigger('click')
    await wrapper.vm.$nextTick()
    expect(notice(wrapper).exists()).toBe(false)
    wrapper.unmount()
  })

  it('★ 確定の口が通信エラーでも画面を止めず、「次の測定へ」の形にする', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    confirmTenkoMock.mockRejectedValue(new Error('network'))
    const wrapper = await mountNm({ itSelectable: true })
    await runToResult(wrapper)

    await itButton(wrapper).trigger('click')
    await flush(wrapper)

    expect(notice(wrapper).text()).toBe(CONFIRM_FAILED)
    expect(itCall.start).not.toHaveBeenCalled()
    expect(nextButton(wrapper)).toBeTruthy()
    wrapper.unmount()
  })

  it('確定の応答に tenko_session_id が無ければ通話に進まず案内を出す', async () => {
    confirmTenkoMock.mockResolvedValue({ tenko_session_id: null, tenko_method: 'IT点呼' })
    const wrapper = await mountNm({ itSelectable: true })
    await runToResult(wrapper)

    await itButton(wrapper).trigger('click')
    await flush(wrapper)

    expect(itCall.start).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="it-call-not-started"]').text()).toBe(IT_CALL_NOT_STARTED)
    expect(nextButton(wrapper)).toBeTruthy()
    wrapper.unmount()
  })

  it('判定が付いたら結果と判定を出し、「次の測定へ」で待機へ戻る', async () => {
    const wrapper = await mountNm({ itSelectable: true })
    await runToResult(wrapper)
    await itButton(wrapper).trigger('click')
    await flush(wrapper)

    itCall.state.value = 'judged'
    itCall.judgment.value = { judgment: 'ok', reason: null }
    await wrapper.vm.$nextTick()

    expect(wrapper.find('[data-testid="it-call-panel"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="it-judgment"]').text()).toBe('運行管理者の判定: OK')
    expect(itButton(wrapper).exists()).toBe(false)

    await nextButton(wrapper)!.trigger('click')
    await wrapper.vm.$nextTick()
    expect(itCall.stop).toHaveBeenCalledTimes(1)
    expect(wrapper.findComponent(NfcStatusStub).exists()).toBe(true)
    wrapper.unmount()
  })

  it('★ 判定が付いたら 30 秒で最初の画面へ戻る (残り秒数を出す)。29 秒では戻らない', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    onTestFinished(() => { vi.useRealTimers() })
    const wrapper = await mountNm({ itSelectable: true })
    await runToResult(wrapper)
    await itButton(wrapper).trigger('click')
    await flush(wrapper)
    expect(wrapper.find('[data-testid="it-judged-countdown"]').exists()).toBe(false)

    itCall.state.value = 'judged'
    itCall.judgment.value = { judgment: 'ok', reason: null }
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="it-judged-countdown"]').text()).toBe('あと 30 秒で最初の画面に戻ります')

    vi.advanceTimersByTime(29_000)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="it-judged-countdown"]').text()).toBe('あと 1 秒で最初の画面に戻ります')
    expect(wrapper.findComponent(NfcStatusStub).exists()).toBe(false)

    vi.advanceTimersByTime(1_000)
    await wrapper.vm.$nextTick()
    expect(itCall.stop).toHaveBeenCalledTimes(1)
    expect(wrapper.findComponent(NfcStatusStub).exists()).toBe(true)
    expect(wrapper.find('[data-testid="it-judged-countdown"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('★ 運行管理者が取り消したら知らせを出し、「次の測定へ」か 30 秒で最初の画面へ戻れる', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    onTestFinished(() => { vi.useRealTimers() })
    const wrapper = await mountNm({ itSelectable: true })
    const cancelled = async () => {
      await runToResult(wrapper)
      await itButton(wrapper).trigger('click')
      await flush(wrapper)
      expect(wrapper.find('[data-testid="it-call-cancelled"]').exists()).toBe(false)
      // 「未完了のまま終了」の確認を開いている間に取り消されても、確認は閉じる
      await wrapper.find('[data-testid="it-call-end"]').trigger('click')
      itCall.state.value = 'cancelled'
      await flush(wrapper)
    }

    await cancelled()
    expect(wrapper.find('[data-testid="it-call-panel"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="it-call-end-confirm"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="it-judgment"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="it-call-cancelled"]').text()).toBe('運行管理者が点呼を取り消しました')
    expect(wrapper.find('[data-testid="it-judged-countdown"]').text()).toBe('あと 30 秒で最初の画面に戻ります')
    await nextButton(wrapper)!.trigger('click')
    await wrapper.vm.$nextTick()
    expect(itCall.stop).toHaveBeenCalledTimes(1)
    expect(wrapper.findComponent(NfcStatusStub).exists()).toBe(true)

    await cancelled()
    vi.advanceTimersByTime(30_000)
    await wrapper.vm.$nextTick()
    expect(itCall.stop).toHaveBeenCalledTimes(2)
    expect(wrapper.findComponent(NfcStatusStub).exists()).toBe(true)
    wrapper.unmount()
  })

  it('判定の後に「次の測定へ」を押せば待たずに戻り、数えるのもやめる。unmount でも止める', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    onTestFinished(() => { vi.useRealTimers() })
    const wrapper = await mountNm({ itSelectable: true })
    await runToResult(wrapper)
    await itButton(wrapper).trigger('click')
    await flush(wrapper)
    itCall.state.value = 'judged'
    await wrapper.vm.$nextTick()
    await nextButton(wrapper)!.trigger('click')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="it-judged-countdown"]').exists()).toBe(false)
    vi.advanceTimersByTime(30_000)
    expect(itCall.stop).toHaveBeenCalledTimes(1)
    wrapper.unmount()

    const again = await mountNm({ itSelectable: true })
    await runToResult(again)
    await itButton(again).trigger('click')
    await flush(again)
    itCall.state.value = 'calling'
    await again.vm.$nextTick()
    itCall.state.value = 'judged'
    await again.vm.$nextTick()
    again.unmount()
    vi.advanceTimersByTime(30_000)
  })

  it('★ reset で state が戻る — IT点呼 を選んだ次の回が免許証でないカードなら、確定待ちにせず通話もしない', async () => {
    const wrapper = await mountNm({ itSelectable: true })
    await runToResult(wrapper)
    await itButton(wrapper).trigger('click')
    await flush(wrapper)
    await wrapper.find('[data-testid="it-call-end"]').trigger('click')
    await wrapper.vm.$nextTick()
    await wrapper.find('[data-testid="it-call-end-ok"]').trigger('click')
    await wrapper.vm.$nextTick()
    expect(itCall.stop).toHaveBeenCalledTimes(1)
    updateMeasurementMock.mockClear()
    itCall.start.mockClear()

    await touch(wrapper, 'other')
    await measure(wrapper)

    expect(itButton(wrapper).exists()).toBe(false)
    expect(Object.keys(completedBodies()[0]!)).toEqual(SAVED_BODY_KEYS)
    expect(completedBodies()[0]!.identity_method).toBe('nfc_card')
    expect(itCall.start).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="it-call-panel"]').exists()).toBe(false)
    expect(nextButton(wrapper)).toBeTruthy()
    wrapper.unmount()
  })
})

// 判定待ちのまま残った IT点呼 の調査 (Refs ippoan/alc-app-s3#352)。端末が IT点呼 の通話を始めた
// 直後に待機画面へ戻り、通話の部屋が消えていた。IT点呼 に進むと決まってから判定が付くまで、
// 「次の測定へ」「終了」で通話を切れないことを、通話の composable の状態の移り変わりごとに見る
describe('NormalMeasurement — itSelectable: IT点呼 に進んだら判定まで「次の測定へ」を出さない', () => {
  const resetButton = (wrapper: Wrapper) => wrapper.find('[data-testid="result-reset"]')

  // `realisticStart` で差し替えた start を、次のテストへ持ち込まない
  afterEach(() => {
    itCall.start.mockImplementation(async (_id: string) => { itCall.state.value = 'calling' })
  })

  /** 実物の useItTenkoCall と同じ順 — start() は同期で connecting、開けたら calling */
  function realisticStart() {
    let opened!: () => void
    itCall.start.mockImplementation(async () => {
      itCall.state.value = 'connecting'
      await new Promise<void>((resolve) => { opened = resolve })
      itCall.state.value = 'calling'
    })
    return () => opened()
  }

  it('★ IT点呼 を押してから判定が付くまで、どの瞬間も result-reset / result-finish を描かない', async () => {
    const open = realisticStart()
    let resolveConfirm!: (v: unknown) => void
    confirmTenkoMock.mockImplementation(() => new Promise((resolve) => { resolveConfirm = resolve }))
    const wrapper = await mountNm({ itSelectable: true })
    await runToResult(wrapper)

    await itButton(wrapper).trigger('click')
    // 確定の応答待ち: 「終了」は押せない
    expect(resetButton(wrapper).exists()).toBe(false)
    expect(finishButton(wrapper).attributes('disabled')).toBeDefined()

    resolveConfirm({ tenko_session_id: 'session-it', tenko_method: 'IT点呼' })
    await Promise.resolve()
    await wrapper.vm.$nextTick()
    // connecting
    expect(resetButton(wrapper).exists()).toBe(false)
    expect(finishButton(wrapper).exists()).toBe(false)
    expect(wrapper.find('[data-testid="it-call-panel"]').exists()).toBe(true)

    await flush(wrapper)
    expect(resetButton(wrapper).exists()).toBe(false)

    open()
    await flush(wrapper)
    expect(itCall.state.value).toBe('calling')
    expect(resetButton(wrapper).exists()).toBe(false)
    expect(finishButton(wrapper).exists()).toBe(false)

    // 通話を開けなかった / つなぎ直し中も同じ
    for (const s of ['unavailable', 'connecting', 'calling'] as const) {
      itCall.state.value = s
      await wrapper.vm.$nextTick()
      expect(resetButton(wrapper).exists(), s).toBe(false)
      expect(finishButton(wrapper).exists(), s).toBe(false)
      expect(wrapper.find('[data-testid="it-call-end"]').exists(), s).toBe(true)
    }

    // 判定が付いて初めて「次の測定へ」
    itCall.state.value = 'judged'
    itCall.judgment.value = { judgment: 'ok', reason: null }
    await wrapper.vm.$nextTick()
    expect(resetButton(wrapper).exists()).toBe(true)
    expect(itCall.stop).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('★ 通話を開いている途中・通話中に結果の画面の「次の測定へ」「終了」が届いても通話を切らない', async () => {
    realisticStart()
    let resolveConfirm!: (v: unknown) => void
    confirmTenkoMock.mockImplementation(() => new Promise((resolve) => { resolveConfirm = resolve }))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    onTestFinished(() => warn.mockRestore())
    const wrapper = await mountNm({ itSelectable: true })
    await runToResult(wrapper)
    const card = wrapper.findComponent({ name: 'ResultCard' })

    await itButton(wrapper).trigger('click')
    resolveConfirm({ tenko_session_id: 'session-it', tenko_method: 'IT点呼' })
    // 確定が返って通話を開き始めた瞬間 (結果の画面の描き直しより前) に押された
    await Promise.resolve()
    expect(itCall.state.value).toBe('connecting')
    expect(card.vm.$.isUnmounted).toBe(false)
    card.vm.$emit('reset')
    card.vm.$emit('finish')
    await flush(wrapper)

    expect(itCall.stop).not.toHaveBeenCalled()
    expect(wrapper.findComponent(NfcStatusStub).exists()).toBe(false)
    expect(wrapper.find('[data-testid="it-call-panel"]').exists()).toBe(true)
    expect(warn).toHaveBeenCalledWith('[Measurement] reset during IT call by next')
    expect(warn).toHaveBeenCalledWith('[Measurement] reset during IT call by finish')
    wrapper.unmount()
  })

  it('★ 「未完了のまま終了」は通話中でも待機へ戻り、どの口から戻ったかを警告に 1 行残す', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    onTestFinished(() => warn.mockRestore())
    const wrapper = await mountNm({ itSelectable: true })
    await runToResult(wrapper)
    await itButton(wrapper).trigger('click')
    await flush(wrapper)
    expect(itCall.state.value).toBe('calling')

    await wrapper.find('[data-testid="it-call-end"]').trigger('click')
    await wrapper.vm.$nextTick()
    await wrapper.find('[data-testid="it-call-end-ok"]').trigger('click')
    await wrapper.vm.$nextTick()
    expect(itCall.stop).toHaveBeenCalledTimes(1)
    expect(wrapper.findComponent(NfcStatusStub).exists()).toBe(true)
    expect(warn).toHaveBeenCalledWith('[Measurement] reset during IT call by it-call-end')
    wrapper.unmount()
  })

  it('★ 判定の後の自動戻りは今どおり戻る (判定待ちではないので警告は出さない)', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    onTestFinished(() => { vi.useRealTimers() })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    onTestFinished(() => warn.mockRestore())
    const wrapper = await mountNm({ itSelectable: true })
    await runToResult(wrapper)
    await itButton(wrapper).trigger('click')
    await flush(wrapper)
    itCall.state.value = 'judged'
    await wrapper.vm.$nextTick()

    vi.advanceTimersByTime(30_000)
    await wrapper.vm.$nextTick()
    expect(itCall.stop).toHaveBeenCalledTimes(1)
    expect(wrapper.findComponent(NfcStatusStub).exists()).toBe(true)
    expect(warn.mock.calls.some(c => String(c[0]).includes('reset during IT call'))).toBe(false)
    wrapper.unmount()
  })

  it('★ 「未完了のまま終了」を押すと確認を出し、「戻る」なら通話を続ける (stop しない)', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    onTestFinished(() => info.mockRestore())
    const wrapper = await mountNm({ itSelectable: true })
    await runToResult(wrapper)
    await itButton(wrapper).trigger('click')
    await flush(wrapper)
    expect(wrapper.find('[data-testid="it-call-end-confirm"]').exists()).toBe(false)

    await wrapper.find('[data-testid="it-call-end"]').trigger('click')
    await wrapper.vm.$nextTick()
    const confirm = wrapper.find('[data-testid="it-call-end-confirm"]')
    expect(confirm.text()).toContain('運行管理者の判定がまだです。終了しますか？')
    expect(wrapper.find('[data-testid="it-call-end-back"]').text()).toBe('戻る')
    expect(wrapper.find('[data-testid="it-call-end-ok"]').text()).toBe('終了する')
    expect(info).toHaveBeenCalledWith('[Measurement] it-call-end confirm shown')

    await wrapper.find('[data-testid="it-call-end-back"]').trigger('click')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="it-call-end-confirm"]').exists()).toBe(false)
    expect(itCall.stop).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="it-call-panel"]').exists()).toBe(true)
    expect(info).toHaveBeenCalledWith('[Measurement] it-call-end confirm: back')

    // 確認の外 (背景) を押しても戻る扱い
    await wrapper.find('[data-testid="it-call-end"]').trigger('click')
    await wrapper.vm.$nextTick()
    await wrapper.find('[data-testid="it-call-end-confirm"]').trigger('click')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="it-call-end-confirm"]').exists()).toBe(false)
    expect(itCall.stop).not.toHaveBeenCalled()

    // 確認を出している間に判定が付いたら確認は閉じる
    await wrapper.find('[data-testid="it-call-end"]').trigger('click')
    await wrapper.vm.$nextTick()
    itCall.state.value = 'judged'
    await wrapper.vm.$nextTick()
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="it-call-end-confirm"]').exists()).toBe(false)
    expect(itCall.stop).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('★ 確認の「終了する」で今どおり待機画面へ戻る (確認・終了を console.info に残す)', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    onTestFinished(() => info.mockRestore())
    const wrapper = await mountNm({ itSelectable: true })
    await runToResult(wrapper)
    await itButton(wrapper).trigger('click')
    await flush(wrapper)

    await wrapper.find('[data-testid="it-call-end"]').trigger('click')
    await wrapper.vm.$nextTick()
    await wrapper.find('[data-testid="it-call-end-ok"]').trigger('click')
    await wrapper.vm.$nextTick()
    expect(itCall.stop).toHaveBeenCalledTimes(1)
    expect(wrapper.findComponent(NfcStatusStub).exists()).toBe(true)
    expect(wrapper.find('[data-testid="it-call-end-confirm"]').exists()).toBe(false)
    expect(info).toHaveBeenCalledWith('[Measurement] it-call-end confirm: end')
    wrapper.unmount()
  })

  it('★ IT点呼 を選ばない回 (「終了」・「次の測定へ」) は今どおり戻り、警告も出さない', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    onTestFinished(() => warn.mockRestore())
    const wrapper = await mountNm({ itSelectable: true })
    await runToResult(wrapper)
    await finishButton(wrapper).trigger('click')
    await flush(wrapper)
    expect(wrapper.findComponent(NfcStatusStub).exists()).toBe(true)

    await touch(wrapper, 'other')
    await measure(wrapper)
    await nextButton(wrapper)!.trigger('click')
    await wrapper.vm.$nextTick()
    expect(wrapper.findComponent(NfcStatusStub).exists()).toBe(true)
    expect(itCall.start).not.toHaveBeenCalled()
    expect(warn.mock.calls.some(c => String(c[0]).includes('reset during IT call'))).toBe(false)
    wrapper.unmount()
  })
})
