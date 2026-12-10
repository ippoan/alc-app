import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import TenkoKiosk from '~/components/TenkoKiosk.vue'

// 遠隔点呼では点呼種別が常に「業務前」に固定され業務後の点呼を開始できなかった (#309 は
// 本番に予定を持つ社員が 0 人のため発火しなかった)。予定に依存せず画面で選べるようにする
// トグル UI の配線を見る (Refs #310)。
//
// トグルは当初「乗務員ID」カード内にあったが、本番で見た目を確認した結果、
// ヘッダー (タイトル直下、乗務員特定前のみ) へ移動した (Refs #310)。
//
// ここも **useTenkoKiosk を本物のまま**使う (composable のロジックは
// tests/composables/useTenkoKiosk.test.ts が担当。ここでは画面との配線だけを見る)。

const getEmployeeByNfcId = vi.fn()
const getPendingSchedules = vi.fn()

vi.mock('~/utils/api', () => ({
  getEmployeeByNfcId: (...args: unknown[]) => getEmployeeByNfcId(...args),
  getEmployeeByCode: vi.fn(),
  getPendingSchedules: (...args: unknown[]) => getPendingSchedules(...args),
  startTenkoSession: vi.fn(),
  escalateTenkoSessionToRemote: vi.fn(),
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

// 通話の録画は TenkoKiosk.test.ts で見る (Refs ippoan/alc-app#870)
mockNuxtImport('useCallRecording', () => () => ({ start: vi.fn(), stop: vi.fn(async () => {}), levels: ref(null) }))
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
  stream: ref(null),
  videoRef: ref(null),
  isActive: ref(false),
  start: vi.fn(async () => {}),
  stop: vi.fn(),
}))
mockNuxtImport('useFaceSync', () => () => ({ isSyncing: ref(false), sync: vi.fn(async () => {}) }))
mockNuxtImport('useDemoMode', () => () => ({ isDemoMode: ref(false) }))
mockNuxtImport('useBleGateway', () => () => ({ latestTemperature: ref(null), latestBloodPressure: ref(null) }))
mockNuxtImport('useFingerprint', () => () => ({
  isFingerprintAvailable: ref(false),
  isEmployeeAuthorized: vi.fn(() => false),
  authorizeEmployee: vi.fn(),
  requestFingerprint: vi.fn(),
}))
mockNuxtImport('useBloodPressureSetting', () => () => ({ bpEnabled: ref(true), setBpEnabled: vi.fn() }))
mockNuxtImport('useBpUiEnabled', () => () => ({ bpUiState: ref('show'), showBpUi: ref(true) }))
mockNuxtImport('useCoreS3Stage', () => () => ({ syncStep: vi.fn(), sendResult: vi.fn(), sendMeasurementId: vi.fn() }))

// 合成データ (実在の乗務員 ID ではない)
const EMPLOYEE = { id: 'emp-test-310', name: 'テスト花子', face_approval_status: 'approved' }

function toggleButtons(wrapper: Awaited<ReturnType<typeof mountSuspended>>) {
  return {
    pre: wrapper.findAll('button').find(b => b.text() === '業務前'),
    post: wrapper.findAll('button').find(b => b.text() === '業務後'),
  }
}

function badge(wrapper: Awaited<ReturnType<typeof mountSuspended>>) {
  return wrapper.findAll('span').find(s => s.text() === '業務前' || s.text() === '業務後')
}

/** 非同期の watch/promise が落ち着くまで待つ */
async function settle(wrapper: Awaited<ReturnType<typeof mountSuspended>>) {
  for (let i = 0; i < 5; i++) {
    await wrapper.vm.$nextTick()
    await Promise.resolve()
  }
}

describe('TenkoKiosk — 遠隔点呼で点呼種別を選ぶ (Refs #310)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getPendingSchedules.mockResolvedValue([])
  })

  it('(e) remoteMode ではトグルが描画され、クリックで選択色が変わる (既定は業務前)', async () => {
    const wrapper = await mountSuspended(TenkoKiosk, { shallow: true, props: { remoteMode: true } })

    const before = toggleButtons(wrapper)
    expect(before.pre).toBeDefined()
    expect(before.post).toBeDefined()
    // 未選択でも tenkoType の既定 (業務前) がハイライトされる → 専用の既定値 state は不要
    expect(before.pre!.classes()).toContain('bg-blue-600')
    expect(before.post!.classes()).not.toContain('bg-orange-500')

    await before.post!.trigger('click')

    const after = toggleButtons(wrapper)
    expect(after.post!.classes()).toContain('bg-orange-500')
    expect(after.pre!.classes()).not.toContain('bg-blue-600')
    wrapper.unmount()
  })

  it('remoteMode でなければトグルは描画されない', async () => {
    const wrapper = await mountSuspended(TenkoKiosk, { shallow: true, props: { remoteMode: false } })
    const { pre, post } = toggleButtons(wrapper)
    expect(pre).toBeUndefined()
    expect(post).toBeUndefined()
    wrapper.unmount()
  })

  it('乗務員を特定した後 (step !== nfc) はトグルが消え、選んだ種別が静的バッジで出る', async () => {
    getEmployeeByNfcId.mockResolvedValue(EMPLOYEE)
    const wrapper = await mountSuspended(TenkoKiosk, { shallow: true, props: { remoteMode: true } })

    // 特定前: トグルが出ていて、業務後を選ぶ
    await toggleButtons(wrapper).post!.trigger('click')
    expect(badge(wrapper)).toBeUndefined()

    // NFC 読み取りで乗務員を特定 → step が 'nfc' を離れる
    wrapper.findComponent({ name: 'NfcStatus' }).vm.$emit('read', 'nfc-test-310')
    await settle(wrapper)

    // トグルは消え、選んだ「業務後」が静的バッジとして残る
    const { pre, post } = toggleButtons(wrapper)
    expect(pre).toBeUndefined()
    expect(post).toBeUndefined()
    expect(badge(wrapper)!.text()).toBe('業務後')
    wrapper.unmount()
  })
})

describe('TenkoKiosk — 2 列のときは業務前・業務後を縦に並べる', () => {
  const before = window.innerWidth
  beforeEach(() => {
    vi.clearAllMocks()
    getPendingSchedules.mockResolvedValue([])
  })
  afterEach(() => {
    window.innerWidth = before
  })

  it('PC の幅 (2 列) では縦、狭い画面 (1 列) では横', async () => {
    window.innerWidth = 1920
    const wide = await mountSuspended(TenkoKiosk, { shallow: true, props: { remoteMode: true } })
    expect(wide.find('[data-testid="remote-tenko-type"]').classes()).toContain('flex-col')
    wide.unmount()
    window.innerWidth = 800
    const narrow = await mountSuspended(TenkoKiosk, { shallow: true, props: { remoteMode: true } })
    expect(narrow.find('[data-testid="remote-tenko-type"]').classes()).not.toContain('flex-col')
    narrow.unmount()
  })
})
