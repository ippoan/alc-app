import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import TenkoKiosk from '~/components/TenkoKiosk.vue'
import { noteDeviceToken } from '~/utils/token-selection'

// 管理者 (Google) のログインが残ったキオスクでは、点呼の通信がログインの鍵の経路を通り予定の取得が 404 になる。
// 経路は直さず、点呼の画面に警告を出してログアウトを促す (Refs #983)。
// 機器・通信の口は TenkoKiosk.preview.test.ts と同じ差し替え

const accessToken = ref<string | null>(null)
mockNuxtImport('useAuth', () => () => ({ accessToken }))

const api = vi.hoisted(() => ({
  startMeasurement: vi.fn(),
  updateMeasurement: vi.fn(),
  getTenkoSession: vi.fn(),
  cancelTenkoSession: vi.fn(),
  getEmployeeByNfcId: vi.fn(),
  getEmployeeByCode: vi.fn(),
  getPendingSchedules: vi.fn(),
  startTenkoSession: vi.fn(),
  submitMedical: vi.fn(),
  getCarryingItems: vi.fn(),
}))
vi.mock('~/utils/api', async importOriginal => ({
  ...(await importOriginal<typeof import('~/utils/api')>()),
  ...api,
}))

const failureReport = vi.hoisted(() => ({ reportFailure: vi.fn(), reportApiFailure: vi.fn() }))
vi.mock('~/utils/equipment-failure-report', async importOriginal => ({
  ...(await importOriginal<typeof import('~/utils/equipment-failure-report')>()),
  ...failureReport,
}))

const webRtc = { connect: vi.fn(async () => {}), disconnect: vi.fn(), startStreaming: vi.fn(async () => {}) }
mockNuxtImport('useWebRtc', () => () => ({
  isConnected: ref(false),
  isPeerConnected: ref(false),
  remoteStream: ref(null),
  error: ref(null),
  ...webRtc,
}))

const cameraStart = vi.fn(async () => {})
mockNuxtImport('useCamera', () => () => ({
  stream: ref(null),
  videoRef: ref(null),
  isActive: ref(false),
  start: cameraStart,
  stop: vi.fn(),
  takeSnapshotAsync: vi.fn(),
}))

const blow = {
  retryPendingUploads: vi.fn(async () => {}),
  startCamera: vi.fn(async () => true),
  finishRecording: vi.fn(async () => {}),
  uploadRecording: vi.fn(),
}
mockNuxtImport('useBlowVideoRecording', () => () => ({
  videoRef: ref(null),
  isCameraActive: ref(false),
  isRecording: ref(false),
  uploadStatus: ref(null),
  onAlcStateChange: vi.fn(),
  reset: vi.fn(),
  ...blow,
}))

const stage = { syncStep: vi.fn(), sendResult: vi.fn(), sendMeasurementId: vi.fn() }
mockNuxtImport('useCoreS3Stage', () => () => stage)

const otaConnect = vi.fn(async () => {})
mockNuxtImport('useTimecardWatch', () => () => ({ connect: otaConnect, disconnect: vi.fn() }))

const vein = {
  busy: ref(false),
  again: ref(false),
  error: ref<string | null>(null),
  reRegister: ref<string | null>(null),
  identify: vi.fn(async () => {}),
  prewrite: vi.fn(),
  sync: vi.fn(async () => {}),
}
mockNuxtImport('useVeinEmployeeIdentify', () => () => vein)

mockNuxtImport('useFaceSync', () => () => ({ isSyncing: ref(false), sync: vi.fn(async () => {}) }))
mockNuxtImport('useDemoMode', () => () => ({ isDemoMode: ref(false) }))
mockNuxtImport('useBleGateway', () => () => ({
  latestTemperature: ref(null),
  latestBloodPressure: ref(null),
  error: ref(null),
}))
mockNuxtImport('useBpUiEnabled', () => () => ({ bpUiState: ref('unused'), showBpUi: ref(true) }))

const devJwt = () => `h.${btoa(JSON.stringify({ dev_device: true }))}.s`
const WARNING = '[data-testid="admin-login-warning"]'

describe('TenkoKiosk — 管理者のログインが残っていたら警告する', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    accessToken.value = null
  })
  afterEach(() => noteDeviceToken('kiosk', null))

  it('ログインの鍵がある本番の端末では警告を出す', async () => {
    accessToken.value = 'admin-jwt'
    const w = await mountSuspended(TenkoKiosk, { shallow: true })
    await flushPromises()
    expect(w.find(WARNING).text()).toBe('この端末は管理者のアカウントでログインしています。このままでは点呼が始められないことがあります。ログアウトしてください。')
    w.unmount()
  })

  it('ログインしていなければ出さない', async () => {
    const w = await mountSuspended(TenkoKiosk, { shallow: true })
    await flushPromises()
    expect(w.find(WARNING).exists()).toBe(false)
    w.unmount()
  })

  it('開発用の端末はログインの鍵があっても端末の鍵で送るので出さない', async () => {
    accessToken.value = 'admin-jwt'
    noteDeviceToken('kiosk', devJwt())
    const w = await mountSuspended(TenkoKiosk, { shallow: true })
    await flushPromises()
    expect(w.find(WARNING).exists()).toBe(false)
    w.unmount()
  })

  it('画面確認では出さない', async () => {
    accessToken.value = 'admin-jwt'
    const w = await mountSuspended(TenkoKiosk, { shallow: true, props: { previewMode: true } })
    await flushPromises()
    expect(w.find(WARNING).exists()).toBe(false)
    w.unmount()
  })
})
