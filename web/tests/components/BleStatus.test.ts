import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref, readonly, computed } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import type { BpUiState } from '~/composables/useBloodPressureSetting'

let webSerialSupported = true
vi.mock('~/utils/webserial', () => ({
  isWebSerialSupported: () => webSerialSupported,
}))

const isConnected = ref(false)
const thermometerConnected = ref(false)
const bloodPressureConnected = ref(false)
const latestTemperature = ref<{ value: number } | null>(null)
const latestBloodPressure = ref<{ systolic: number, diastolic: number, pulse?: number } | null>(null)
const hasMedicalData = ref(false)
const startAutoConnectMock = vi.fn(async () => true)
const clearReadingsMock = vi.fn()
const resetGatewayMock = vi.fn()
const sendCommandMock = vi.fn()
const gatewayError = ref<string | null>(null)
const transport = ref<'serial' | 'websocket' | null>(null)

mockNuxtImport('useBleGateway', () => () => ({
  isConnected: readonly(isConnected),
  error: readonly(gatewayError),
  thermometerConnected: readonly(thermometerConnected),
  bloodPressureConnected: readonly(bloodPressureConnected),
  latestTemperature: readonly(latestTemperature),
  latestBloodPressure: readonly(latestBloodPressure),
  hasMedicalData: readonly(hasMedicalData),
  transport: readonly(transport),
  connect: vi.fn(),
  startAutoConnect: startAutoConnectMock,
  clearReadings: clearReadingsMock,
  resetGateway: resetGatewayMock,
  sendCommand: sendCommandMock,
}))

// 体温計をつなぐ Vein Station (Refs ippoan/alc-app#436)。CoreS3 は本物 (未接続のまま)
const veinConnected = ref(false)
mockNuxtImport('useVeinSerial', () => () => ({
  isConnected: readonly(veinConnected),
}))

/**
 * この端末で血圧を使うか (Refs ippoan/alc-app#347)。判定の中身
 * (`bpEnabled` / `hasBpHardware` / `signedBpBonded` / `hasProbedBpBond` の組み合わせ) は
 * `useBloodPressureSetting.test.ts` が見る。ここは**状態 → 画面**だけを見る。
 * 既定は 'unused' (= 従来の「登録済みで血圧を使わない端末」テストをそのまま通す)。
 */
const bpUiState = ref<BpUiState>('unused')
mockNuxtImport('useBpUiEnabled', () => () => ({
  bpUiState: readonly(bpUiState),
  showBpUi: computed(() => bpUiState.value === 'show'),
}))

const AUTO_NEXT_DELAY_MS = 1500

// 血圧の出し分けは `useBpUiEnabled()` の 1 系統。component 側にモジュール状態が
// 残らないよう、値ごとに resetModules + 再 import で取り直す。
describe('BleStatus — CoreS3 前提の文言・血圧の出し分け (Refs #238)', () => {
  beforeEach(() => {
    vi.resetModules()
    bpUiState.value = 'unused'
    webSerialSupported = true
    isConnected.value = false
    thermometerConnected.value = false
    bloodPressureConnected.value = false
    latestTemperature.value = null
    latestBloodPressure.value = null
    hasMedicalData.value = false
    startAutoConnectMock.mockReset()
    startAutoConnectMock.mockResolvedValue(true)
    clearReadingsMock.mockReset()
    resetGatewayMock.mockReset()
  })

  it('未接続なら CoreS3 前提の文言を出す (ATOM Lite の文言は残らない)', async () => {
    startAutoConnectMock.mockResolvedValue(false)
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus)
    // onMounted の startAutoConnect (async) を消化
    await new Promise(resolve => setTimeout(resolve, 0))
    await wrapper.vm.$nextTick()

    expect(wrapper.text()).toContain('体温計をつなぐ機体 (CoreS3 / Vein Station) が見つかりません')
    expect(wrapper.text()).toContain('CoreS3 または Vein Station が USB でつながっているか確認してください')
    expect(wrapper.text()).not.toContain('ATOM Lite')
    const btn = wrapper.findAll('button').find(b => b.text() === 'USB デバイスを選択')
    expect(btn).toBeTruthy()

    wrapper.unmount()
  })

  it('血圧を使わない端末: 接続中でも血圧の値が出ず、未使用と分かる', async () => {
    isConnected.value = true
    latestBloodPressure.value = { systolic: 120, diastolic: 80 }
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus)

    expect(wrapper.text()).toContain('血圧計: この端末では未使用')
    expect(wrapper.text()).not.toContain('120')
    expect(wrapper.text()).not.toContain('80')

    wrapper.unmount()
  })

  it('血圧を使う端末: 接続中は血圧を出す', async () => {
    bpUiState.value = 'show'
    isConnected.value = true
    latestBloodPressure.value = { systolic: 118, diastolic: 76 }
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus)

    expect(wrapper.text()).toContain('血圧')
    expect(wrapper.text()).toContain('118')
    expect(wrapper.text()).toContain('76')

    wrapper.unmount()
  })

  it('測り直すボタンは resetGateway + clearReadings を呼ぶ', async () => {
    isConnected.value = true
    latestTemperature.value = { value: 36.5 }
    hasMedicalData.value = true
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus)

    const btn = wrapper.findAll('button').find(b => b.text() === '測り直す')
    expect(btn).toBeTruthy()
    await btn!.trigger('click')

    expect(resetGatewayMock).toHaveBeenCalledTimes(1)
    // clearReadings は mount 時 (onMounted) にも 1 回呼ばれているので合計 2 回
    expect(clearReadingsMock).toHaveBeenCalledTimes(2)

    wrapper.unmount()
  })
})

describe('BleStatus — allowSkip prop (既定 true。自動点呼の体温・血圧ステップだけ false、Refs ippoan/alc-app#322)', () => {
  beforeEach(() => {
    vi.resetModules()
    bpUiState.value = 'unused'
    webSerialSupported = true
    isConnected.value = false
    thermometerConnected.value = false
    bloodPressureConnected.value = false
    latestTemperature.value = null
    latestBloodPressure.value = null
    hasMedicalData.value = false
    startAutoConnectMock.mockReset()
    startAutoConnectMock.mockResolvedValue(true)
    clearReadingsMock.mockReset()
    resetGatewayMock.mockReset()
  })

  it('未指定 (既定 true): 未接続でも接続中でもスキップボタンを出す', async () => {
    startAutoConnectMock.mockResolvedValue(false)
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus)
    await new Promise(resolve => setTimeout(resolve, 0))
    await wrapper.vm.$nextTick()

    expect(wrapper.findAll('button').find(b => b.text() === 'スキップ')).toBeTruthy()

    wrapper.unmount()
  })

  it('allowSkip=false: 未接続でスキップボタンを出さない (USB デバイスを選択 / 再接続だけ)', async () => {
    startAutoConnectMock.mockResolvedValue(false)
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus, { props: { allowSkip: false } })
    await new Promise(resolve => setTimeout(resolve, 0))
    await wrapper.vm.$nextTick()

    expect(wrapper.text()).toContain('体温計をつなぐ機体 (CoreS3 / Vein Station) が見つかりません')
    expect(wrapper.findAll('button').find(b => b.text() === 'スキップ')).toBeFalsy()

    wrapper.unmount()
  })

  it('allowSkip=false: 接続中もスキップボタンを出さない (次へだけ)', async () => {
    isConnected.value = true
    hasMedicalData.value = true
    latestTemperature.value = { value: 36.5 }
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus, { props: { allowSkip: false } })
    await wrapper.vm.$nextTick()

    expect(wrapper.findAll('button').find(b => b.text() === '次へ')).toBeTruthy()
    expect(wrapper.findAll('button').find(b => b.text() === 'スキップ')).toBeFalsy()

    wrapper.unmount()
  })

  it('★ 血圧だけ届いて体温が無ければ「次へ」は押せず、体温が届くと押せる (体温は毎回測る。Refs ippoan/alc-app#724)', async () => {
    isConnected.value = true
    hasMedicalData.value = true
    latestBloodPressure.value = { systolic: 120, diastolic: 80, pulse: 70 }
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus, { props: { allowSkip: false } })
    await wrapper.vm.$nextTick()

    const next = wrapper.get('[data-testid="medical-next"]')
    expect(next.attributes('disabled')).toBeDefined()
    expect(next.classes()).toContain('cursor-not-allowed')
    await next.trigger('click')
    expect(wrapper.emitted('next')).toBeUndefined()

    latestTemperature.value = { value: 36.5 }
    await wrapper.vm.$nextTick()
    expect(next.attributes('disabled')).toBeUndefined()
    expect(next.classes()).toContain('bg-blue-600')

    wrapper.unmount()
  })
})

describe('BleStatus — 血圧の 5 分岐を bpUiState で描き分ける (Refs ippoan/alc-app#322 / #347)', () => {
  beforeEach(() => {
    vi.resetModules()
    bpUiState.value = 'unused'
    webSerialSupported = true
    isConnected.value = true
    thermometerConnected.value = false
    bloodPressureConnected.value = false
    latestTemperature.value = null
    latestBloodPressure.value = null
    hasMedicalData.value = false
    startAutoConnectMock.mockReset()
    startAutoConnectMock.mockResolvedValue(true)
    clearReadingsMock.mockReset()
    resetGatewayMock.mockReset()
  })

  it("'unused' → 「この端末では未使用」(従来どおり)", async () => {
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus)

    expect(wrapper.text()).toContain('血圧計: この端末では未使用')
    expect(wrapper.text()).not.toContain('未確認')

    wrapper.unmount()
  })

  it("★ 'checking' → 「まだ確認できていません」(署名を取りに行く前に未使用と断じない、Refs #347)", async () => {
    bpUiState.value = 'checking'
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus)

    expect(wrapper.text()).toContain('血圧計: まだ確認できていません')
    expect(wrapper.text()).not.toContain('この端末では未使用')
    expect(wrapper.text()).not.toContain('未確認')

    wrapper.unmount()
  })

  it("'unregistered' → 「未登録」の未確認表示", async () => {
    bpUiState.value = 'unregistered'
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus)

    expect(wrapper.text()).toContain('血圧計: 未確認 (この端末は端末登録されていません)')

    wrapper.unmount()
  })

  it("'unavailable' → 「取得できませんでした」の未確認表示", async () => {
    bpUiState.value = 'unavailable'
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus)

    expect(wrapper.text()).toContain('血圧計: 未確認 (設定を取得できませんでした)')

    wrapper.unmount()
  })

  it("★ 'show' なら血圧 UI (接続状態・測定値カード) を出す — ボンド済みの CoreS3 もここに来る (Refs #347)", async () => {
    bpUiState.value = 'show'
    latestBloodPressure.value = { systolic: 118, diastolic: 76 }
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus)

    expect(wrapper.text()).not.toContain('未確認')
    expect(wrapper.text()).not.toContain('この端末では未使用')
    expect(wrapper.text()).toContain('118')
    expect(wrapper.text()).toContain('76')

    wrapper.unmount()
  })

  it.each(['unused', 'checking', 'unregistered', 'unavailable'] as const)(
    "★ hideBpStatus なら '%s' でも血圧計の「未使用 / 未確認」を出さない (体温計の表示は残る)",
    async (state) => {
      bpUiState.value = state
      const { default: BleStatus } = await import('~/components/BleStatus.vue')
      const wrapper = await mountSuspended(BleStatus, { props: { hideBpStatus: true } })

      expect(wrapper.text()).not.toContain('血圧計')
      expect(wrapper.text()).toContain('体温計')

      wrapper.unmount()
    },
  )

  it("hideBpStatus でも 'show' (血圧計を使う端末) の血圧計の表示は隠さない", async () => {
    bpUiState.value = 'show'
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus, { props: { hideBpStatus: true } })

    expect(wrapper.text()).toContain('血圧計')

    wrapper.unmount()
  })

  it("'show' 以外なら血圧の測定値カードは出ない", async () => {
    latestBloodPressure.value = { systolic: 118, diastolic: 76 }
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus)

    expect(wrapper.text()).not.toContain('118')

    wrapper.unmount()
  })
})

describe('BleStatus — 測定値がそろうと自動的に次へ進む (Refs #238 / ippoan/alc-app-s3#135)', () => {
  beforeEach(() => {
    vi.resetModules()
    bpUiState.value = 'unused'
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    isConnected.value = true
    thermometerConnected.value = true
    latestTemperature.value = null
    latestBloodPressure.value = null
    hasMedicalData.value = false
    clearReadingsMock.mockReset()
    resetGatewayMock.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('mount 後に体温が届くと MEDICAL_AUTO_NEXT_DELAY_MS 後に next が 1 回だけ発火する', async () => {
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus)

    // mount 後に新しい体温が届く
    latestTemperature.value = { value: 36.5 }
    await wrapper.vm.$nextTick()

    expect(wrapper.emitted('next')).toBeFalsy()
    await vi.advanceTimersByTimeAsync(AUTO_NEXT_DELAY_MS)

    expect(wrapper.emitted('next')).toHaveLength(1)

    // 続けて値が更新されても 2 回目が飛ばないこと (再スキャン等をしない限り)
    await vi.advanceTimersByTimeAsync(AUTO_NEXT_DELAY_MS)
    expect(wrapper.emitted('next')).toHaveLength(1)

    wrapper.unmount()
  })

  it('mount 時点で既に値がある (前の運転者の値) なら自動で進まない', async () => {
    // clearReadings は mock なので実際には消えない = mount 前の値が残るケースを再現
    latestTemperature.value = { value: 36.2 }
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus)

    await vi.advanceTimersByTimeAsync(AUTO_NEXT_DELAY_MS + 1000)
    expect(wrapper.emitted('next')).toBeFalsy()

    wrapper.unmount()
  })

  it('1500ms 経つ前に unmount したら next は飛ばない', async () => {
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus)

    latestTemperature.value = { value: 36.5 }
    await wrapper.vm.$nextTick()
    wrapper.unmount()

    await vi.advanceTimersByTimeAsync(AUTO_NEXT_DELAY_MS + 1000)
    expect(wrapper.emitted('next')).toBeFalsy()
  })

  it('1500ms 経つ前に「次へ」を手動で押したら、その後タイマーは追加の next を出さない', async () => {
    hasMedicalData.value = true
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus)

    latestTemperature.value = { value: 36.5 }
    await wrapper.vm.$nextTick()

    const nextBtn = wrapper.findAll('button').find(b => b.text() === '次へ')
    await nextBtn!.trigger('click')
    expect(wrapper.emitted('next')).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(AUTO_NEXT_DELAY_MS + 1000)
    // 手動の 1 回だけ (自動発火による 2 回目が無い)
    expect(wrapper.emitted('next')).toHaveLength(1)

    wrapper.unmount()
  })

  it('1500ms 経つ前に「スキップ」を押したら next は飛ばない', async () => {
    hasMedicalData.value = true
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus)

    latestTemperature.value = { value: 36.5 }
    await wrapper.vm.$nextTick()

    const skipBtn = wrapper.findAll('button').find(b => b.text() === 'スキップ')
    await skipBtn!.trigger('click')
    expect(wrapper.emitted('skip')).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(AUTO_NEXT_DELAY_MS + 1000)
    expect(wrapper.emitted('next')).toBeFalsy()

    wrapper.unmount()
  })

  it('1500ms 経つ前に測り直すと、タイマーが解除されて next は飛ばない', async () => {
    hasMedicalData.value = true
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus)

    latestTemperature.value = { value: 36.5 }
    await wrapper.vm.$nextTick()

    const rescanBtn = wrapper.findAll('button').find(b => b.text() === '測り直す')
    await rescanBtn!.trigger('click')
    expect(resetGatewayMock).toHaveBeenCalledTimes(1)
    // clearReadings は mount 時 (onMounted) にも 1 回呼ばれているので合計 2 回
    expect(clearReadingsMock).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(AUTO_NEXT_DELAY_MS + 1000)
    expect(wrapper.emitted('next')).toBeFalsy()

    wrapper.unmount()
  })

  // ★ 最重要: 血圧計を繋いでいない端末で点呼が止まらないこと
  it('血圧を使わない端末は体温だけで次へ進む', async () => {
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus)

    latestTemperature.value = { value: 36.5 }
    await wrapper.vm.$nextTick()

    await vi.advanceTimersByTimeAsync(AUTO_NEXT_DELAY_MS)
    expect(wrapper.emitted('next')).toHaveLength(1)

    wrapper.unmount()
  })

  it('血圧を使う端末は体温だけでは進まない', async () => {
    bpUiState.value = 'show'
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus)

    latestTemperature.value = { value: 36.5 }
    await wrapper.vm.$nextTick()

    await vi.advanceTimersByTimeAsync(AUTO_NEXT_DELAY_MS + 1000)
    expect(wrapper.emitted('next')).toBeFalsy()

    wrapper.unmount()
  })

  it('血圧を使う端末は体温と血圧がそろえば進む', async () => {
    bpUiState.value = 'show'
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus)

    latestTemperature.value = { value: 36.5 }
    await wrapper.vm.$nextTick()
    await vi.advanceTimersByTimeAsync(AUTO_NEXT_DELAY_MS + 1000)
    expect(wrapper.emitted('next')).toBeFalsy()

    latestBloodPressure.value = { systolic: 118, diastolic: 76 }
    await wrapper.vm.$nextTick()
    await vi.advanceTimersByTimeAsync(AUTO_NEXT_DELAY_MS)
    expect(wrapper.emitted('next')).toHaveLength(1)

    wrapper.unmount()
  })

  it('血圧を使う端末は体温だけ届くと「血圧の測定を待っています」を出し、血圧が届くと消す', async () => {
    bpUiState.value = 'show'
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus)
    expect(wrapper.find('[data-testid="bp-waiting-note"]').exists()).toBe(false)

    latestTemperature.value = { value: 36.5 }
    await wrapper.vm.$nextTick()
    const note = wrapper.find('[data-testid="bp-waiting-note"]')
    expect(note.exists()).toBe(true)
    expect(note.text()).toContain('血圧の測定を待っています')

    latestBloodPressure.value = { systolic: 118, diastolic: 76 }
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="bp-waiting-note"]').exists()).toBe(false)

    wrapper.unmount()
  })

  it('血圧を使わない端末は体温だけ届いても待ちの案内を出さない', async () => {
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus)

    latestTemperature.value = { value: 36.5 }
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="bp-waiting-note"]').exists()).toBe(false)

    wrapper.unmount()
  })

  it('血圧を使う端末でも体温がまだ届いていなければ待ちの案内は出ない', async () => {
    bpUiState.value = 'show'
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus)

    expect(wrapper.find('[data-testid="bp-waiting-note"]').exists()).toBe(false)

    wrapper.unmount()
  })
})

// Vein Station だけを挿した PC: BLE ゲートウェイ (ws 9877) を探しに行かず、体温計の画面を出す
describe('BleStatus — Vein Station (Refs ippoan/alc-app#436)', () => {
  beforeEach(() => {
    vi.resetModules()
    bpUiState.value = 'unused'
    webSerialSupported = true
    isConnected.value = false
    thermometerConnected.value = false
    latestTemperature.value = null
    latestBloodPressure.value = null
    hasMedicalData.value = false
    startAutoConnectMock.mockReset()
    startAutoConnectMock.mockResolvedValue(false)
    clearReadingsMock.mockReset()
  })

  it('Vein Station がつながっていれば startAutoConnect を走らせず、接続中の画面を機体名で出す', async () => {
    veinConnected.value = true
    thermometerConnected.value = true
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus)
    await new Promise(resolve => setTimeout(resolve, 0))
    await wrapper.vm.$nextTick()

    expect(clearReadingsMock).toHaveBeenCalledTimes(1)
    expect(startAutoConnectMock).not.toHaveBeenCalled()
    expect(wrapper.text()).not.toContain('BLE ゲートウェイに接続中')
    expect(wrapper.text()).not.toContain('見つかりません')
    expect(wrapper.get('[data-testid="thermo-hub-label"]').text()).toBe('Vein Station につないだ体温計で測定してください')
    expect(wrapper.text()).toContain('体温計')
    wrapper.unmount()
    veinConnected.value = false
  })

  it('Vein Station の体温が届いたら CoreS3 と同じく自動で次へ進む', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    veinConnected.value = true
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus)

    latestTemperature.value = { value: 36.5 }
    hasMedicalData.value = true
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('36.5')
    await vi.advanceTimersByTimeAsync(AUTO_NEXT_DELAY_MS)
    expect(wrapper.emitted('next')).toHaveLength(1)

    wrapper.unmount()
    vi.useRealTimers()
    veinConnected.value = false
  })

  it('Vein Station が無く BLE ゲートウェイ側で接続済みなら、機体名の行は出さない', async () => {
    isConnected.value = true
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus)
    expect(wrapper.find('[data-testid="thermo-hub-label"]').exists()).toBe(false)
    wrapper.unmount()
  })
})

// 測定台で測った今日の血圧を「血圧」の枠に出す (Refs ippoan/alc-app#987)
describe('BleStatus — standBp (今日の血圧) を「血圧」の枠に出す (Refs ippoan/alc-app#987)', () => {
  // 07:20 (日本時間)
  const STAND_BP = { systolic: 134, diastolic: 91, pulse: 72, measured_at: '2026-12-13T22:20:00Z', over: false }

  beforeEach(() => {
    vi.resetModules()
    bpUiState.value = 'show'
    isConnected.value = true
    thermometerConnected.value = true
    latestTemperature.value = null
    latestBloodPressure.value = null
    hasMedicalData.value = false
  })

  it('機器の血圧が無ければ今日の血圧・測った時刻 (日本時間)・脈拍を枠に出す', async () => {
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus, { props: { standBp: STAND_BP } })
    const tile = wrapper.find('[data-testid="stand-bp"]')
    expect(tile.text()).toContain('134/91')
    expect(tile.text()).toContain('07:20 測定 (測定台)')
    expect(tile.text()).toContain('脈拍 72 bpm')
    expect(tile.find('.text-2xl').classes()).toContain('text-blue-700')
    expect(tile.element.parentElement!.className).toContain('bg-blue-50')
    expect(wrapper.find('[data-testid="stand-bp-over"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('---/---')
    wrapper.unmount()
  })

  it('脈拍が無ければ脈拍の行を出さない', async () => {
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus, { props: { standBp: { ...STAND_BP, pulse: null } } })
    expect(wrapper.find('[data-testid="stand-bp"]').text()).not.toContain('脈拍')
    wrapper.unmount()
  })

  it('平時の値から外れていたら数字と枠を赤にし、「平時の値から外れています」と枠の中に出す (設定の動きは自動点呼の数え下げのときだけ)', async () => {
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus, { props: { standBp: { ...STAND_BP, systolic: 168, diastolic: 104, over: true } } })
    const tile = wrapper.find('[data-testid="stand-bp"]')
    expect(tile.text()).toContain('168/104')
    expect(tile.find('.text-2xl').classes()).toContain('text-red-700')
    const box = tile.element.parentElement!
    expect(box.className).toContain('bg-red-50')
    expect(box.className).toContain('border-red-200')
    const over = wrapper.find('[data-testid="stand-bp-over"]')
    expect(over.text()).toBe('平時の値から外れています。')
    expect(tile.element.contains(over.element)).toBe(true)
    wrapper.unmount()
  })

  it('機器から血圧が届いていればそちらを優先する', async () => {
    latestBloodPressure.value = { systolic: 118, diastolic: 76 }
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus, { props: { standBp: STAND_BP } })
    expect(wrapper.find('[data-testid="stand-bp"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('118')
    expect(wrapper.text()).not.toContain('134')
    wrapper.unmount()
  })

  it.each([undefined, null])('今日の血圧が %s で機器の血圧も無ければ ---/--- と従来の案内', async (standBp) => {
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus, { props: { standBp } })
    expect(wrapper.find('[data-testid="stand-bp"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('---/---')
    expect(wrapper.text()).toContain('医療機器で測定するとデータが表示されます')
    wrapper.unmount()
  })

  it('今日の血圧があるときは、体温を待つ案内を「体温計で測定すると…」にする', async () => {
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus, { props: { standBp: STAND_BP } })
    expect(wrapper.text()).toContain('体温計で測定するとデータが表示されます')
    expect(wrapper.text()).not.toContain('医療機器で測定すると')
    wrapper.unmount()
  })

  it('今日の血圧があれば、体温だけ届いても「血圧の測定を待っています」を出さない', async () => {
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus, { props: { standBp: STAND_BP } })
    latestTemperature.value = { value: 36.5 }
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="bp-waiting-note"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="stand-bp"]').exists()).toBe(true)
    wrapper.unmount()
  })
})

// 機体が未接続でも、今日の血圧と over の警告は消さない (遠隔点呼への切り替えの合図。Refs ippoan/alc-app#987)
describe('BleStatus — 未接続でも standBp (今日の血圧) を出す (Refs ippoan/alc-app#987)', () => {
  const STAND_BP = { systolic: 134, diastolic: 91, pulse: 72, measured_at: '2026-12-13T22:20:00Z', over: false }

  beforeEach(() => {
    vi.resetModules()
    bpUiState.value = 'show'
    isConnected.value = false
    latestTemperature.value = null
    latestBloodPressure.value = null
    hasMedicalData.value = false
    startAutoConnectMock.mockReset()
    startAutoConnectMock.mockResolvedValue(false)
  })

  it('未接続 + standBp: 見つからない案内と一緒に今日の血圧の枠を出す (体温の枠・次へは出さない)', async () => {
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus, { props: { standBp: STAND_BP } })
    await new Promise(resolve => setTimeout(resolve, 0))
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('体温計をつなぐ機体 (CoreS3 / Vein Station) が見つかりません')
    const tile = wrapper.find('[data-testid="stand-bp"]')
    expect(tile.text()).toContain('134/91')
    expect(tile.text()).toContain('07:20 測定 (測定台)')
    expect(wrapper.find('[data-testid="stand-bp-over"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('--.-')
    expect(wrapper.find('[data-testid="medical-next"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('未接続 + over: 赤い数字・赤い枠と外れた文言を出す', async () => {
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus, { props: { standBp: { ...STAND_BP, systolic: 168, diastolic: 104, over: true } } })
    await new Promise(resolve => setTimeout(resolve, 0))
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('が見つかりません')
    const tile = wrapper.find('[data-testid="stand-bp"]')
    expect(tile.find('.text-2xl').classes()).toContain('text-red-700')
    expect(tile.element.parentElement!.className).toContain('bg-red-50')
    expect(wrapper.find('[data-testid="stand-bp-over"]').text()).toBe('平時の値から外れています。')
    wrapper.unmount()
  })

  it('自動接続中 + standBp でも枠を出す', async () => {
    startAutoConnectMock.mockReturnValue(new Promise(() => {}))
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus, { props: { standBp: STAND_BP } })
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('BLE ゲートウェイに接続中')
    expect(wrapper.find('[data-testid="stand-bp"]').text()).toContain('134/91')
    wrapper.unmount()
  })

  it('未接続で standBp が無ければ、測定値の枠は今までどおり出さない', async () => {
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    const wrapper = await mountSuspended(BleStatus, { props: { standBp: null } })
    await new Promise(resolve => setTimeout(resolve, 0))
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('が見つかりません')
    expect(wrapper.text()).not.toContain('---/---')
    expect(wrapper.find('[data-testid="stand-bp"]').exists()).toBe(false)
    wrapper.unmount()
  })
})

// 体温が平時の値から外れていたら体温の枠を赤にする (Refs ippoan/alc-app#983)
describe('BleStatus — temperatureBaseline (体温の平時の値) から外れたら体温の枠を赤にする (Refs ippoan/alc-app#983)', () => {
  const BASE = { baseline: 36.5, tolerance: 0.3 }
  const STAND_BP = { systolic: 134, diastolic: 91, pulse: 72, measured_at: '2026-12-13T22:20:00Z', over: false }
  const NOTICE = '平時の値から外れています。'

  beforeEach(() => {
    vi.resetModules()
    bpUiState.value = 'show'
    isConnected.value = true
    thermometerConnected.value = true
    latestTemperature.value = null
    latestBloodPressure.value = null
    hasMedicalData.value = false
  })

  async function mountWith(props: Record<string, unknown>) {
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    return mountSuspended(BleStatus, { props })
  }

  it.each([36.9, 36.1])('体温 %s (基準 36.5 ±0.3 の外) は数字と枠を赤にし、外れた文言を出す', async (t) => {
    latestTemperature.value = { value: t }
    hasMedicalData.value = true
    const wrapper = await mountWith({ temperatureBaseline: BASE })
    const tile = wrapper.find('[data-testid="temperature-tile"]')
    expect(tile.classes()).toContain('bg-red-50')
    expect(tile.classes()).toContain('border-red-200')
    expect(tile.find('.text-2xl').classes()).toContain('text-red-700')
    const over = wrapper.find('[data-testid="temperature-over"]')
    expect(over.text()).toBe(NOTICE)
    expect(tile.element.contains(over.element)).toBe(true)
    wrapper.unmount()
  })

  it('許容幅の端ちょうど (36.8) は緑のまま', async () => {
    latestTemperature.value = { value: 36.8 }
    const wrapper = await mountWith({ temperatureBaseline: BASE })
    const tile = wrapper.find('[data-testid="temperature-tile"]')
    expect(tile.classes()).toContain('bg-green-50')
    expect(tile.find('.text-2xl').classes()).toContain('text-green-700')
    expect(wrapper.find('[data-testid="temperature-over"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it.each([null, undefined])('平時の値が %s なら外れた体温でも緑のまま (古い backend でも壊れない)', async (temperatureBaseline) => {
    latestTemperature.value = { value: 38.0 }
    const wrapper = await mountWith({ temperatureBaseline })
    const tile = wrapper.find('[data-testid="temperature-tile"]')
    expect(tile.classes()).toContain('bg-green-50')
    expect(wrapper.find('[data-testid="temperature-over"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('体温を測る前は灰色のまま', async () => {
    const wrapper = await mountWith({ temperatureBaseline: BASE })
    expect(wrapper.find('[data-testid="temperature-tile"]').classes()).toContain('bg-gray-50')
    expect(wrapper.find('[data-testid="temperature-over"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('血圧と体温の両方が外れていても、文言は 1 回だけ (両方の枠は赤)', async () => {
    latestTemperature.value = { value: 37.2 }
    const wrapper = await mountWith({ temperatureBaseline: BASE, standBp: { ...STAND_BP, over: true } })
    expect(wrapper.find('[data-testid="temperature-tile"]').classes()).toContain('bg-red-50')
    expect(wrapper.find('[data-testid="stand-bp"]').element.parentElement!.className).toContain('bg-red-50')
    expect(wrapper.text().split(NOTICE).length - 1).toBe(1)
    wrapper.unmount()
  })

  it('機器の血圧が届いていて今日の血圧の文言が出ないときは、体温の枠に文言を出す', async () => {
    latestTemperature.value = { value: 37.2 }
    latestBloodPressure.value = { systolic: 118, diastolic: 76 }
    const wrapper = await mountWith({ temperatureBaseline: BASE, standBp: { ...STAND_BP, over: true } })
    expect(wrapper.find('[data-testid="temperature-over"]').text()).toBe(NOTICE)
    expect(wrapper.find('[data-testid="stand-bp-over"]').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('BleStatus — 画面が許容外と判断したら 10 秒数えて送る (自動点呼。Refs yhonda-ohishi-alc/alc-app#676)', () => {
  const STAND_BP = { systolic: 130, diastolic: 81, pulse: 70, measured_at: '2026-12-13T22:20:00Z', over: false }
  const OVER_BP = { ...STAND_BP, over: true }
  const BASE = { baseline: 36.5, tolerance: 0.3 }

  beforeEach(() => {
    vi.resetModules()
    bpUiState.value = 'show'
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    isConnected.value = true
    thermometerConnected.value = true
    latestTemperature.value = null
    latestBloodPressure.value = null
    hasMedicalData.value = false
    clearReadingsMock.mockReset()
    resetGatewayMock.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  async function mountWith(props: Record<string, unknown>) {
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    return mountSuspended(BleStatus, { props })
  }

  it('★ 測定台の血圧が赤なら体温が無くても数え始め、0 で vitalsNext を 1 回だけ出す (次へは出さない)', async () => {
    const wrapper = await mountWith({ standBp: OVER_BP, vitalsCountdown: true })
    expect(wrapper.find('[data-testid="vitals-countdown-text"]').text()).toBe('あと 10 秒で点呼を中断します')
    expect(wrapper.find('[data-testid="medical-next"]').exists()).toBe(false)
    await vi.advanceTimersByTimeAsync(3000)
    expect(wrapper.find('[data-testid="vitals-countdown-text"]').text()).toBe('あと 7 秒で点呼を中断します')
    await vi.advanceTimersByTimeAsync(7000)
    expect(wrapper.emitted('vitalsNext')).toEqual([[false]])
    expect(wrapper.find('[data-testid="vitals-countdown"]').exists()).toBe(false)
    await vi.advanceTimersByTimeAsync(20000)
    expect(wrapper.emitted('vitalsNext')).toHaveLength(1)
    expect(wrapper.emitted('next')).toBeFalsy()
    wrapper.unmount()
  })

  it.each([
    ['interrupt', '点呼を中断します', '点呼を中断する', true],
    ['auto_remote', '遠隔点呼に切り替えます', '遠隔点呼に切り替える', false],
    ['cancel', '点呼を中止します', '点呼を中止する', false],
  ] as const)('設定 %s: 数え下げ・赤い文言・ボタンを設定の動きで書く', async (vitalsAction, label, button, remoteButton) => {
    const wrapper = await mountWith({ standBp: OVER_BP, vitalsCountdown: true, vitalsAction })
    expect(wrapper.find('[data-testid="vitals-countdown-text"]').text()).toBe(`あと 10 秒で${label}`)
    expect(wrapper.find('[data-testid="stand-bp-over"]').text()).toBe(`平時の値から外れています。このまま進むと${label}。`)
    expect(wrapper.find('[data-testid="vitals-send-now"]').text()).toBe(button)
    expect(wrapper.find('[data-testid="vitals-send-remote"]').exists()).toBe(remoteButton)
    wrapper.unmount()
  })

  it('設定の動きのボタンは数え下げを待たずに送る (早めるだけ)', async () => {
    const wrapper = await mountWith({ standBp: OVER_BP, vitalsCountdown: true })
    await vi.advanceTimersByTimeAsync(2000)
    await wrapper.find('[data-testid="vitals-send-now"]').trigger('click')
    expect(wrapper.emitted('vitalsNext')).toEqual([[false]])
    await vi.advanceTimersByTimeAsync(20000)
    expect(wrapper.emitted('vitalsNext')).toHaveLength(1)
    wrapper.unmount()
  })

  it('① 中断の設定の「遠隔点呼へ移行」は、送った後に遠隔点呼へ移す印 (true) を付けて送る', async () => {
    const wrapper = await mountWith({ standBp: OVER_BP, vitalsCountdown: true, vitalsAction: 'interrupt' })
    await wrapper.find('[data-testid="vitals-send-remote"]').trigger('click')
    expect(wrapper.emitted('vitalsNext')).toEqual([[true]])
    wrapper.unmount()
  })

  it('数えている間に体温が届いても自動の次へは飛ばさず、数え下げだけが送る', async () => {
    const wrapper = await mountWith({ standBp: OVER_BP, vitalsCountdown: true, temperatureBaseline: BASE })
    latestTemperature.value = { value: 36.5 }
    latestBloodPressure.value = { systolic: 130, diastolic: 81 }
    hasMedicalData.value = true
    await wrapper.vm.$nextTick()
    await vi.advanceTimersByTimeAsync(AUTO_NEXT_DELAY_MS)
    expect(wrapper.emitted('next')).toBeFalsy()
    await vi.advanceTimersByTimeAsync(10000)
    expect(wrapper.emitted('vitalsNext')).toEqual([[false]])
    expect(wrapper.emitted('next')).toBeFalsy()
    wrapper.unmount()
  })

  it('許容内の値が先に届いて自動の次へを待っている間に赤になったら、自動の次へを止めて数える', async () => {
    bpUiState.value = 'unused'
    const wrapper = await mountWith({ vitalsCountdown: true, temperatureBaseline: BASE })
    latestTemperature.value = { value: 36.5 }
    await wrapper.vm.$nextTick()
    await vi.advanceTimersByTimeAsync(500)
    // 測り直して外れた値が届く (自動の次へは止める)
    latestTemperature.value = { value: 37.5 }
    await wrapper.vm.$nextTick()
    await vi.advanceTimersByTimeAsync(AUTO_NEXT_DELAY_MS)
    expect(wrapper.emitted('next')).toBeFalsy()
    expect(wrapper.find('[data-testid="vitals-countdown-text"]').text()).toBe('あと 9 秒で点呼を中断します')
    wrapper.unmount()
  })

  it('体温だけ外れていて測り直したら数え下げを止める。送った後は外れ直しても数え直さない', async () => {
    bpUiState.value = 'unused'
    const wrapper = await mountWith({ vitalsCountdown: true, temperatureBaseline: BASE })
    latestTemperature.value = { value: 37.5 }
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="vitals-countdown"]').exists()).toBe(true)
    // 測り直し (読み値が消える)
    latestTemperature.value = null
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="vitals-countdown"]').exists()).toBe(false)
    await vi.advanceTimersByTimeAsync(20000)
    expect(wrapper.emitted('vitalsNext')).toBeFalsy()
    // もう一度外れる → 数え直して、ボタンで送る
    latestTemperature.value = { value: 37.5 }
    await wrapper.vm.$nextTick()
    await wrapper.find('[data-testid="vitals-send-now"]').trigger('click')
    expect(wrapper.emitted('vitalsNext')).toHaveLength(1)
    // 送った後に外れ方が変わっても数え直さない
    latestTemperature.value = null
    await wrapper.vm.$nextTick()
    latestTemperature.value = { value: 37.6 }
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="vitals-countdown"]').exists()).toBe(false)
    await vi.advanceTimersByTimeAsync(20000)
    expect(wrapper.emitted('vitalsNext')).toHaveLength(1)
    wrapper.unmount()
  })

  it('許容内なら数えない (体温が届くまで次へは押せず、届けば今までどおり自動で次へ)', async () => {
    const wrapper = await mountWith({ standBp: STAND_BP, vitalsCountdown: true, temperatureBaseline: BASE })
    expect(wrapper.find('[data-testid="vitals-countdown"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="medical-next"]').attributes('disabled')).toBeDefined()
    latestTemperature.value = { value: 36.5 }
    latestBloodPressure.value = { systolic: 130, diastolic: 81 }
    await wrapper.vm.$nextTick()
    await vi.advanceTimersByTimeAsync(AUTO_NEXT_DELAY_MS)
    expect(wrapper.emitted('next')).toHaveLength(1)
    expect(wrapper.emitted('vitalsNext')).toBeFalsy()
    wrapper.unmount()
  })

  it('自動点呼でない (vitalsCountdown なし) なら赤でも数えず、体温が届くまで次へは押せない', async () => {
    const wrapper = await mountWith({ standBp: OVER_BP, vitalsAction: 'auto_remote' })
    expect(wrapper.find('[data-testid="vitals-countdown"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="stand-bp-over"]').text()).toBe('平時の値から外れています。')
    expect(wrapper.find('[data-testid="medical-next"]').attributes('disabled')).toBeDefined()
    await vi.advanceTimersByTimeAsync(20000)
    expect(wrapper.emitted('vitalsNext')).toBeFalsy()
    wrapper.unmount()
  })

  it('体温計がつながっていなくても、測定台の血圧が赤なら数え下げを出す', async () => {
    isConnected.value = false
    startAutoConnectMock.mockResolvedValue(false)
    const wrapper = await mountWith({ standBp: OVER_BP, vitalsCountdown: true })
    expect(wrapper.find('[data-testid="vitals-countdown"]').exists()).toBe(true)
    await vi.advanceTimersByTimeAsync(10000)
    expect(wrapper.emitted('vitalsNext')).toEqual([[false]])
    wrapper.unmount()
  })

  it('数えている間に画面を離れたら送らない', async () => {
    const wrapper = await mountWith({ standBp: OVER_BP, vitalsCountdown: true })
    wrapper.unmount()
    await vi.advanceTimersByTimeAsync(20000)
    expect(wrapper.emitted('vitalsNext')).toBeFalsy()
  })
})

describe('BleStatus — 体温が届かないときの赤い案内', () => {
  const NOTICE_MS = 20_000
  const NOTICE = '[data-testid="temperature-missing"]'

  beforeEach(() => {
    vi.resetModules()
    vi.useFakeTimers()
    bpUiState.value = 'unused'
    isConnected.value = true
    veinConnected.value = false
    latestTemperature.value = null
    latestBloodPressure.value = null
    hasMedicalData.value = false
    startAutoConnectMock.mockReset()
    startAutoConnectMock.mockResolvedValue(true)
  })
  afterEach(() => {
    vi.useRealTimers()
    isConnected.value = false
    latestTemperature.value = null
  })

  async function mountWith(props: Record<string, unknown>) {
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    return mountSuspended(BleStatus, { props })
  }

  it('20 秒届かなければ赤で出し、体温が届いたら消す。消えた後は数え直す', async () => {
    const wrapper = await mountWith({ temperatureNotice: true })
    await vi.advanceTimersByTimeAsync(NOTICE_MS - 1)
    expect(wrapper.find(NOTICE).exists()).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(wrapper.find(NOTICE).text()).toBe('体温が届いていません。体温計に数字のエラーが出ていたら、冷えている可能性があります。暖かい所に置いてから測り直してください。')
    expect(wrapper.find(NOTICE).classes()).toContain('text-red-700')

    latestTemperature.value = { value: 36.5 }
    await wrapper.vm.$nextTick()
    expect(wrapper.find(NOTICE).exists()).toBe(false)

    // 測り直し (値が消える) からまた 20 秒
    latestTemperature.value = null
    await wrapper.vm.$nextTick()
    await vi.advanceTimersByTimeAsync(NOTICE_MS - 1)
    expect(wrapper.find(NOTICE).exists()).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(wrapper.find(NOTICE).exists()).toBe(true)
    wrapper.unmount()
  })

  it('20 秒より前に届けば出さない', async () => {
    const wrapper = await mountWith({ temperatureNotice: true })
    await vi.advanceTimersByTimeAsync(NOTICE_MS - 1000)
    latestTemperature.value = { value: 36.5 }
    await wrapper.vm.$nextTick()
    await vi.advanceTimersByTimeAsync(NOTICE_MS)
    expect(wrapper.find(NOTICE).exists()).toBe(false)
    wrapper.unmount()
  })

  it('既定 (血圧の測定台) では出さない', async () => {
    const wrapper = await mountWith({})
    await vi.advanceTimersByTimeAsync(NOTICE_MS * 2)
    expect(wrapper.find(NOTICE).exists()).toBe(false)
    wrapper.unmount()
  })

  it('機体につながっていない間は数えず、つながってから 20 秒で出す', async () => {
    isConnected.value = false
    const wrapper = await mountWith({ temperatureNotice: true })
    await vi.advanceTimersByTimeAsync(NOTICE_MS * 2)
    expect(wrapper.find(NOTICE).exists()).toBe(false)
    isConnected.value = true
    await wrapper.vm.$nextTick()
    await vi.advanceTimersByTimeAsync(NOTICE_MS)
    expect(wrapper.find(NOTICE).exists()).toBe(true)
    wrapper.unmount()
  })
})

describe('BleStatus — 携帯のアプリは、この画面が見えている間だけ機器を探す (Refs ippoan/alc-app#1340)', () => {
  const win = window as unknown as { Android?: { isDeviceOwner?: () => boolean } }
  const PHONE = { isDeviceOwner: () => false }
  const SEARCH = '[data-testid="ble-search"]'
  const SEARCHING = '[data-testid="ble-searching"]'

  beforeEach(() => {
    vi.resetModules()
    bpUiState.value = 'unused'
    isConnected.value = true
    transport.value = 'websocket'
    latestTemperature.value = null
    latestBloodPressure.value = null
    hasMedicalData.value = false
    gatewayError.value = null
    clearReadingsMock.mockReset()
    resetGatewayMock.mockReset()
    sendCommandMock.mockReset()
    win.Android = PHONE
  })
  afterEach(() => {
    vi.restoreAllMocks()
    delete win.Android
    bpUiState.value = 'unused'
    transport.value = null
    isConnected.value = false
    latestTemperature.value = null
    latestBloodPressure.value = null
    hasMedicalData.value = false
    gatewayError.value = null
  })

  async function mountStatus() {
    const { default: BleStatus } = await import('~/components/BleStatus.vue')
    return await mountSuspended(BleStatus)
  }
  /** アプリへ送った合図 (送った順) */
  const sent = () => sendCommandMock.mock.calls.map(([cmd]) => cmd.command)
  function setHidden(hidden: boolean) {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(hidden)
    document.dispatchEvent(new Event('visibilitychange'))
  }

  it('★ つながっている状態で開くと 1 回探し、離れると放す。つなぎ直し (reset) は送らない', async () => {
    const wrapper = await mountStatus()
    expect(sent()).toEqual(['scan'])
    expect(wrapper.get(SEARCHING).text()).toContain('探しています')
    expect(wrapper.get(SEARCH).text()).toBe('もう一度探す')
    wrapper.unmount()
    expect(sent()).toEqual(['scan', 'stop'])
    expect(resetGatewayMock).not.toHaveBeenCalled()
  })

  it('★ つながる前に開いたら、つながったときに 1 回探す。つながらないまま離れたら何も送らない', async () => {
    isConnected.value = false
    transport.value = null
    const early = await mountStatus()
    early.unmount()
    expect(sent()).toEqual([])

    const wrapper = await mountStatus()
    isConnected.value = true
    transport.value = 'websocket'
    await wrapper.vm.$nextTick()
    expect(sent()).toEqual(['scan'])
    wrapper.unmount()
  })

  it('★ 裏へ回ると探している表示を消し、戻るともう 1 回探す', async () => {
    const wrapper = await mountStatus()
    setHidden(true)
    await wrapper.vm.$nextTick()
    expect(wrapper.find(SEARCHING).exists()).toBe(false)
    expect(sent()).toEqual(['scan'])
    setHidden(false)
    await wrapper.vm.$nextTick()
    expect(wrapper.find(SEARCHING).exists()).toBe(true)
    expect(sent()).toEqual(['scan', 'scan'])
    wrapper.unmount()
  })

  it('★ 体温だけ届いた後も血圧を探せて、届いた体温は消えない。そろったら、裏から戻っても探さない', async () => {
    bpUiState.value = 'show'
    const wrapper = await mountStatus()
    clearReadingsMock.mockClear()
    latestTemperature.value = { value: 36.5 }
    hasMedicalData.value = true
    await wrapper.vm.$nextTick()
    await wrapper.get(SEARCH).trigger('click')
    setHidden(true)
    await wrapper.vm.$nextTick()
    setHidden(false)
    await wrapper.vm.$nextTick()
    expect(resetGatewayMock).toHaveBeenCalledTimes(1)
    expect(sent()).toEqual(['scan', 'scan'])
    expect(clearReadingsMock).not.toHaveBeenCalled()
    expect(wrapper.get('[data-testid="temperature-tile"]').text()).toContain('36.5')

    latestBloodPressure.value = { systolic: 120, diastolic: 80 }
    await wrapper.vm.$nextTick()
    expect(wrapper.find(SEARCH).exists()).toBe(false)
    setHidden(true)
    await wrapper.vm.$nextTick()
    setHidden(false)
    await wrapper.vm.$nextTick()
    expect(sent()).toEqual(['scan', 'scan'])
    wrapper.unmount()
  })

  it('血圧を使わない携帯は、体温が届いたら探し終わる', async () => {
    const wrapper = await mountStatus()
    latestTemperature.value = { value: 36.5 }
    await wrapper.vm.$nextTick()
    expect(wrapper.find(SEARCH).exists()).toBe(false)
    wrapper.unmount()
  })

  it('★ 許可を断られた等の失敗が届いたら「探しています」を消し、もう一度探せる', async () => {
    const wrapper = await mountStatus()
    gatewayError.value = '許可がありません'
    await wrapper.vm.$nextTick()
    expect(wrapper.find(SEARCHING).exists()).toBe(false)
    expect(wrapper.text()).toContain('許可がありません')
    await wrapper.get(SEARCH).trigger('click')
    expect(resetGatewayMock).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('isDeviceOwner の無い古いアプリでも探す', async () => {
    win.Android = {}
    const wrapper = await mountStatus()
    expect(sent()).toEqual(['scan'])
    wrapper.unmount()
  })

  it.each([
    ['点呼端末 (Device Owner)', { isDeviceOwner: () => true }, 'websocket'],
    ['アプリの外 (PC の WS ブリッジ)', undefined, 'websocket'],
    ['USB の機体', PHONE, 'serial'],
  ] as const)('★ %s では、開いても戻っても離れても何も送らず、口も出さない', async (_name, android, via) => {
    delete win.Android
    if (android) win.Android = android
    transport.value = via
    const wrapper = await mountStatus()
    setHidden(true)
    await wrapper.vm.$nextTick()
    setHidden(false)
    await wrapper.vm.$nextTick()
    expect(wrapper.find(SEARCH).exists()).toBe(false)
    wrapper.unmount()
    expect(sendCommandMock).not.toHaveBeenCalled()
    expect(resetGatewayMock).not.toHaveBeenCalled()
  })
})
