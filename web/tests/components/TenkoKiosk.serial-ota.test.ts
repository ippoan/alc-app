import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import TenkoKiosk from '~/components/TenkoKiosk.vue'
import type { TenkoStep } from '~/composables/useTenkoKiosk'
import type { SerialOtaState } from '~/composables/useSerialOta'
import type { TimecardWatchOptions } from '~/composables/useTimecardWatch'
import { readReloadContext, useKioskScreen } from '~/composables/useKioskScreen'

// キオスクと端末のシリアル OTA の関わり (Refs ippoan/alc-app-s3#279)。
// 合図の受けは VeinFleetHost (Refs ippoan/alc-app#813) — この画面は待機画面を離れている間の
// 「機体を使用中」の申告と、更新中の現在地 (busy) だけを持つ

vi.mock('~/utils/vein-identify', async importOriginal => ({
  ...(await importOriginal<typeof import('~/utils/vein-identify')>()),
  syncVeinTemplates: vi.fn(async () => {}),
}))

const vein = vi.hoisted(() => ({
  isSupported: false,
  isConnected: { value: false },
  connect: vi.fn(async () => false),
  say: vi.fn(),
  capture: vi.fn(),
  request: vi.fn(),
  onFingerPlaced: vi.fn(() => () => {}),
  // 待機中の照合をファームに任せる口 (Refs ippoan/alc-app#813)。ここは AUTO を知らないファームの形 (指の合図から照合する)
  auto: { on: vi.fn(async () => false), off: vi.fn(async () => {}), remainingMs: () => 0, supported: () => false, held: () => false, waitResult: vi.fn(), onResult: vi.fn(() => () => {}) },
}))
mockNuxtImport('useVeinSerial', () => () => vein)

const ota = vi.hoisted(() => ({
  state: null as unknown as { value: SerialOtaState },
  run: vi.fn(),
  enqueue: vi.fn(),
  runQueued: vi.fn(async () => {}),
}))
mockNuxtImport('useSerialOta', () => () => ota)

const watchMock = vi.hoisted(() => ({
  options: null as TimecardWatchOptions | null,
  connect: vi.fn(async () => {}),
  stop: vi.fn(),
}))
mockNuxtImport('useTimecardWatch', () => (options: TimecardWatchOptions) => {
  watchMock.options = options
  return { isConnected: { value: false }, connect: watchMock.connect, stop: watchMock.stop }
})

const getDeviceJwt = vi.hoisted(() => vi.fn(async () => 'device-jwt'))
mockNuxtImport('useDeviceToken', () => () => ({ getDeviceJwt }))

const step = ref<TenkoStep>('nfc')
const error = ref<string | null>(null)
const identifyEmployeeMock = vi.fn(async () => {})

mockNuxtImport('useTenkoKiosk', () => () => ({
  step,
  employeeId: ref(''),
  employeeName: ref(''),
  pendingSchedules: ref([]),
  resumableSessions: ref([]),
  selectedSchedule: ref(null),
  selectedTenkoType: ref(null),
  session: ref(null),
  error,
  isLoading: ref(false),
  safetyJudgment: ref(null),
  tenkoType: ref(null),
  isPreOperation: ref(true),
  escalatedToRemote: ref(false),
  escalationReason: ref(null),
  isRemote: ref(false),
  escalateToRemote: vi.fn(async () => {}),
  stepLabels: ref(['NFC']),
  currentStepIndex: ref(0),
  identifyEmployee: identifyEmployeeMock,
  selectSchedule: vi.fn(async () => {}),
  resumeSession: vi.fn(),
  proceedWithoutSchedule: vi.fn(),
  onFaceAuthComplete: vi.fn(),
  onAlcoholMeasured: vi.fn(async () => false),
  onMedicalSubmit: vi.fn(),
  onSelfDeclarationSubmit: vi.fn(),
  onDailyInspectionSubmit: vi.fn(),
  carryingItems: ref([]),
  loadCarryingItems: vi.fn(),
  onCarryingItemsSubmit: vi.fn(),
  onInstructionConfirm: vi.fn(),
  onReportSubmit: vi.fn(),
  reset: vi.fn(),
}))

mockNuxtImport('useFaceSync', () => () => ({ isSyncing: ref(false), sync: vi.fn(async () => {}) }))
mockNuxtImport('useDemoMode', () => () => ({ isDemoMode: ref(false) }))
mockNuxtImport('useWebRtc', () => () => ({
  isConnected: ref(false),
  isPeerConnected: ref(false),
  remoteStream: ref(null),
  error: ref(null),
  connect: vi.fn(async () => {}),
  startStreaming: vi.fn(async () => {}),
  disconnect: vi.fn(),
}))
mockNuxtImport('useCamera', () => () => ({
  stream: ref(null), videoRef: ref(null), isActive: ref(false), start: vi.fn(async () => {}), stop: vi.fn(),
}))
mockNuxtImport('useVideoRecorder', () => () => ({
  isRecording: ref(false), recordedBlob: ref(null), error: ref(null), startRecording: vi.fn(), stopRecording: vi.fn(async () => null),
}))
mockNuxtImport('useBleGateway', () => () => ({ latestTemperature: ref(null), latestBloodPressure: ref(null) }))
mockNuxtImport('useBpUiEnabled', () => () => ({ bpUiState: ref('unused'), showBpUi: ref(false) }))
mockNuxtImport('useFingerprint', () => () => ({
  isFingerprintAvailable: ref(false), isEmployeeAuthorized: vi.fn(() => false), authorizeEmployee: vi.fn(), requestFingerprint: vi.fn(),
}))
mockNuxtImport('useCoreS3Stage', () => () => ({ syncStep: vi.fn(), sendResult: vi.fn(), sendMeasurementId: vi.fn() }))

async function mountKiosk(props: Record<string, unknown> = {}) {
  const wrapper = await mountSuspended(TenkoKiosk, { shallow: true, props })
  await flushPromises()
  return wrapper
}

describe('TenkoKiosk — 端末のシリアル OTA (Refs ippoan/alc-app-s3#279)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    step.value = 'nfc'
    error.value = null
    ota.state = ref<SerialOtaState>({ kind: 'idle' })
    watchMock.options = null
  })

  it('★ 更新の合図はもう受けない (受けはタブに関係なく在る VeinFleetHost。Refs ippoan/alc-app#813)', async () => {
    const wrapper = await mountKiosk()
    expect(watchMock.options).toBeNull()
    expect(watchMock.connect).not.toHaveBeenCalled()
    expect(ota.enqueue).not.toHaveBeenCalled()
    expect(ota.runQueued).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('「更新中」の幕は描かない (FirmwareOtaHost が描く。Refs ippoan/alc-app#403)', async () => {
    const wrapper = await mountKiosk()
    ota.state.value = { kind: 'writing', pct: 42 }
    await flushPromises()
    expect(wrapper.find('[data-testid="serial-ota-overlay"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('待機画面を離れている間だけ「機体を使用中」を申告する (Refs ippoan/alc-app#403)', async () => {
    const wrapper = await mountKiosk()
    const { isDeviceBusy } = useKioskScreen()
    expect(isDeviceBusy.value).toBe(false)

    step.value = 'alcohol'
    expect(isDeviceBusy.value).toBe(true)

    step.value = 'nfc'
    expect(isDeviceBusy.value).toBe(false)

    step.value = 'medical'
    expect(isDeviceBusy.value).toBe(true)
    wrapper.unmount()
    expect(isDeviceBusy.value).toBe(false)
  })

  it('ファームの更新が idle でない間、PWA の載せ替えの現在地を busy にする (Refs ippoan/alc-app#403)', async () => {
    const wrapper = await mountKiosk()
    // 待機画面で、更新していない: 載せ替えてよい現在地
    expect(readReloadContext().screen).toEqual({ step: 'nfc', busy: false })

    // 更新は待機画面 (nfc) のまま始まる。現在地は `track` の watch (既定の flush) で次の tick に写る
    ota.state.value = { kind: 'writing', pct: 42 }
    await flushPromises()
    expect(readReloadContext().screen).toEqual({ step: 'nfc', busy: true })

    ota.state.value = { kind: 'rebooting' }
    await flushPromises()
    expect(readReloadContext().screen!.busy).toBe(true)
    ota.state.value = { kind: 'done', ver: '0.2.0' }
    await flushPromises()
    expect(readReloadContext().screen!.busy).toBe(true)

    ota.state.value = { kind: 'idle' }
    await flushPromises()
    expect(readReloadContext().screen).toEqual({ step: 'nfc', busy: false })
    wrapper.unmount()
  })

  it('mount した時点でファームの更新中なら、最初から busy (setup が落ちない)', async () => {
    ota.state = ref<SerialOtaState>({ kind: 'downloading' })
    const wrapper = await mountKiosk()
    expect(readReloadContext().screen).toEqual({ step: 'nfc', busy: true })
    wrapper.unmount()
    expect(readReloadContext().screen).toBeNull()
  })
})
