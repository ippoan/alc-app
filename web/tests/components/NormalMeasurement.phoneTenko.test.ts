// 通常点呼の「携帯で点呼」の入口 (Refs ippoan/alc-app#1237)。★ 有効でない端末では今までと 1 つも変わらないことも固定する
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, readonly, ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import NormalMeasurement from '~/components/NormalMeasurement.vue'
import { savePhoneTenkoSettings } from '~/utils/phone-tenko'

const api = vi.hoisted(() => ({
  getEmployeeByNfcId: vi.fn(), punchTimecard: vi.fn(), startMeasurement: vi.fn(), updateMeasurement: vi.fn(),
  getPhoneTenkoValues: vi.fn(), verifyPhoneTenkoAnswers: vi.fn(),
}))
vi.mock('~/utils/api', () => ({
  ...api, getEmployeeByCode: vi.fn(), confirmMeasurementTenko: vi.fn(), uploadBlowVideo: vi.fn(), uploadFacePhoto: vi.fn(), lookupCarInspection: vi.fn(async () => null),
}))
vi.mock('~/utils/video-store', () => ({ saveVideo: vi.fn(), markVideoUploaded: vi.fn(), getPendingVideos: vi.fn(async () => []), cleanupOldVideos: vi.fn(async () => {}) }))

const demo = ref(false)
const online = ref(true)
mockNuxtImport('useDemoMode', () => () => ({ isDemoMode: demo }))
mockNuxtImport('useOfflineSync', () => () => ({ isOnline: online, pending: ref(0), isSyncing: ref(false), save: vi.fn(), syncQueue: vi.fn() }))
mockNuxtImport('useFaceSync', () => () => ({ isSyncing: ref(false), sync: vi.fn(async () => {}) }))
mockNuxtImport('useCamera', () => () => ({ stream: ref(null), videoRef: ref(null), isActive: ref(false), start: vi.fn(async () => {}), stop: vi.fn(), takeSnapshotAsync: vi.fn(async () => null) }))
mockNuxtImport('useVideoRecorder', () => () => ({ isRecording: ref(false), startRecording: vi.fn(), stopRecording: vi.fn(async () => null) }))
mockNuxtImport('useBleGateway', () => () => ({ latestTemperature: readonly(ref(null)), latestBloodPressure: readonly(ref(null)), hasBpHardware: readonly(ref(false)) }))
mockNuxtImport('useBpUiEnabled', () => () => ({ bpUiState: ref('unused'), showBpUi: ref(false) }))
mockNuxtImport('useStrayAlcohol', () => () => ({ latest: readonly(ref(null)) }))
mockNuxtImport('useCoreS3Stage', () => () => ({ syncStep: vi.fn(), sendResult: vi.fn(), sendMeasurementId: vi.fn() }))
mockNuxtImport('useCoreS3Serial', () => () => ({ isConnected: ref(false), onEvent: () => () => {} }))
mockNuxtImport('useItTenkoCall', () => () => ({
  state: ref('idle'), judgment: ref(null), localStream: ref(null), remoteStream: ref(null), isConnected: ref(false), isPeerConnected: ref(false),
  isDisconnected: ref(false), error: ref(null), audioLevels: ref(null), start: vi.fn(), reconnect: vi.fn(), stop: vi.fn(),
}))

const connect = vi.fn()
const sendMessage = vi.fn()
let port: { posted: any[], message: (m: unknown) => void, disconnect: ReturnType<typeof vi.fn> }
let w: Awaited<ReturnType<typeof mountSuspended>>
const NfcStatus = defineComponent({ name: 'NfcStatus', emits: ['read'], template: '<div data-testid="nfc-stub" />' })
const AlcMeasurement = defineComponent({ name: 'AlcMeasurement', emits: ['result'], template: '<div />' })
const BleStatus = defineComponent({ name: 'BleStatus', emits: ['next', 'skip'], template: '<div />' })
async function mount(props: Record<string, unknown> = { itSelectable: true }) {
  w = await mountSuspended(NormalMeasurement, { props, global: { stubs: { NfcStatus, AlcMeasurement, BleStatus, StrayAlcoholModal: true, EmployeeCodePicker: true, ResultCard: true, TenkoVideoCall: true } } })
  await flushPromises()
}
const button = () => w.find('[data-testid="phone-tenko-open"]')
const hear = (mac = 'm1', rssi = -40) => port.message({ type: 'heard', answers: [{ value: 'v', prev_value: null, status: 200, nonce: 'n', mac, count: 1, rssi, last_ms: Date.now() }] })
const click = async (name: string) => {
  await w.find(`[data-testid="${name}"]`).trigger('click')
  await flushPromises()
}

beforeEach(() => {
  localStorage.clear()
  demo.value = false
  online.value = true
  Object.values(api).forEach(f => f.mockReset())
  api.startMeasurement.mockResolvedValue({ id: 'measurement-1' })
  api.updateMeasurement.mockResolvedValue({})
  api.getPhoneTenkoValues.mockImplementation(async () => ({ now_ms: Date.now(), values: [{ value: 'v', from_ms: Date.now() - 1000, until_ms: Date.now() + 300_000 }] }))
  api.verifyPhoneTenkoAnswers.mockImplementation(async (answers: unknown[]) => answers.map((_, index) => ({ index, employee_id: 'emp-1', name: 'テスト太郎', nfc_id: 'CARD-1' })))
  connect.mockReset().mockImplementation(() => {
    port = { posted: [], message: () => {}, disconnect: vi.fn() }
    return { postMessage: (m: unknown) => port.posted.push(m), disconnect: port.disconnect, onMessage: { addListener: (l: any) => { port.message = l } }, onDisconnect: { addListener: vi.fn() } }
  })
  sendMessage.mockReset()
  vi.stubGlobal('chrome', { runtime: { connect, sendMessage } })
})
afterEach(() => {
  w.unmount()
  vi.unstubAllGlobals()
})

describe('有効でない端末', () => {
  const on = { enabled: true, deskMin: -55 }
  it.each([
    ['既定', null, {}, () => {}],
    ['有効だが合わせていない', { enabled: true, deskMin: null }, {}, () => {}],
    ['合わせたがオフ', { enabled: false, deskMin: -55 }, {}, () => {}],
    ['IT点呼 のタブ', on, { itMode: true }, () => {}],
    ['デモ', on, { demoMode: true }, () => {}],
    ['オフライン', on, {}, () => { online.value = false }],
  ])('★ %s: ボタンを出さず、値も取らず、拡張にもつながない', async (_n, settings, props, setup) => {
    if (settings) savePhoneTenkoSettings(settings)
    setup()
    await mount(props)
    expect(w.find('[data-testid="phone-tenko"]').exists()).toBe(false)
    expect(w.text()).not.toContain('携帯で点呼')
    expect(api.getPhoneTenkoValues).not.toHaveBeenCalled()
    expect(connect).not.toHaveBeenCalled()
    expect(sendMessage).not.toHaveBeenCalled()
  })

  it('★ 免許証の流れで送る中身は、有効な端末でも変わらない', async () => {
    api.getEmployeeByNfcId.mockResolvedValue({ id: 'emp-1', name: 'テスト太郎' })
    const run = async () => {
      await mount()
      w.findComponent({ name: 'NfcStatus' }).vm.$emit('read', 'CARD-1', undefined, undefined, 'driver_license')
      await flushPromises()
      const calls = [api.getEmployeeByNfcId, api.startMeasurement, api.punchTimecard].map(f => [...f.mock.calls])
      ;[api.getEmployeeByNfcId, api.startMeasurement, api.punchTimecard].forEach(f => f.mockClear())
      return calls
    }
    const off = await run()
    w.unmount()
    savePhoneTenkoSettings(on)
    expect(await run()).toEqual(off)
    expect(off[2]).toEqual([['CARD-1', 'measurement-1', 'license']])
  })
})

describe('有効な端末', () => {
  beforeEach(() => { savePhoneTenkoSettings({ enabled: true, deskMin: -55 }) })

  it('★ 開いている間ビーコンを出し、選んだ人で始める。打刻は手入力と同じ種別、記録は携帯', async () => {
    await mount()
    expect(connect).toHaveBeenCalledTimes(1)
    expect(port.posted[0]).toMatchObject({ type: 'beacon', value: 'v' })
    hear()
    await click('phone-tenko-open')
    expect(w.find('[data-testid="phone-tenko-person"]').text()).toBe('テスト太郎')
    // 探している間も、カードと手入力の口は残る
    expect(w.find('[data-testid="nfc-stub"]').exists()).toBe(true)
    expect(w.text()).toContain('手動でIDを入力する')
    await click('phone-tenko-person')
    expect(api.startMeasurement.mock.calls).toEqual([['emp-1']])
    expect(api.punchTimecard.mock.calls).toEqual([['CARD-1', 'measurement-1', 'manual']])
    expect(w.find('[data-testid="choice-alcohol"]').exists()).toBe(true)
    // 段が進んだらボタンは消え、次の人のためにつないだまま
    expect(w.find('[data-testid="phone-tenko"]').exists()).toBe(false)
    expect(port.disconnect).not.toHaveBeenCalled()

    await click('choice-alcohol')
    w.findComponent({ name: 'BleStatus' }).vm.$emit('skip')
    await flushPromises()
    w.findComponent({ name: 'AlcMeasurement' }).vm.$emit('result', { employeeId: 'emp-1', alcoholValue: 0, resultType: 'normal', deviceUseCount: 1, measuredAt: new Date() })
    await vi.waitFor(() => expect(api.updateMeasurement).toHaveBeenCalled())
    const body = api.updateMeasurement.mock.calls[0]![1]
    expect(body.identity_method).toBe('phone')
    // IT点呼 は対象外なので、選ばせずに通常点呼で確定する
    expect(body).not.toHaveProperty('defer_tenko')
    w.unmount()
    expect(port.disconnect).toHaveBeenCalled()
  })

  it('★ 免許証が先に決まったら免許証で進み、リストは閉じる', async () => {
    api.getEmployeeByNfcId.mockResolvedValue({ id: 'emp-2', name: 'テスト花子' })
    await mount()
    hear()
    await click('phone-tenko-open')
    let reply = (_: unknown) => {}
    api.verifyPhoneTenkoAnswers.mockImplementation(() => new Promise((r) => { reply = r }))
    await click('phone-tenko-person')
    w.findComponent({ name: 'NfcStatus' }).vm.$emit('read', 'CARD-2', undefined, undefined, 'driver_license')
    await flushPromises()
    reply([{ index: 0, employee_id: 'emp-1', name: 'テスト太郎', nfc_id: 'CARD-1' }])
    await flushPromises()
    expect(api.startMeasurement.mock.calls).toEqual([['emp-2']])
    expect(w.text()).toContain('テスト花子')
  })

  it('★ 待っている間に社員番号を打ち始めたら、待ちを閉じる。その後に机に置かれても進まない', async () => {
    await mount()
    hear('m1', -80)
    await click('phone-tenko-open')
    await click('phone-tenko-person')
    await w.findAll('button').find(b => b.text() === '手動でIDを入力する')!.trigger('click')
    expect(w.find('[data-testid="phone-tenko-wait"]').exists()).toBe(true)
    w.findComponent({ name: 'EmployeeCodePicker' }).vm.$emit('update:modelValue', '1')
    hear('m2')
    await flushPromises()
    expect(button().exists()).toBe(true)
    await new Promise(r => setTimeout(r, 1200))
    expect(api.startMeasurement).not.toHaveBeenCalled()
    // 打ちかけの番号が残っていても、携帯に切り替えられる
    await click('phone-tenko-open')
    await click('phone-tenko-person')
    expect(api.startMeasurement.mock.calls).toEqual([['emp-1']])
  })

  it('★ カードの照会が始まったら待ちを閉じる。照会が失敗しても待ちには戻らない', async () => {
    let fail = (_: unknown) => {}
    api.getEmployeeByNfcId.mockImplementation(() => new Promise((_, reject) => { fail = reject }))
    await mount()
    hear('m1', -80)
    await click('phone-tenko-open')
    await click('phone-tenko-person')
    w.findComponent({ name: 'NfcStatus' }).vm.$emit('read', 'CARD-2', undefined, undefined, 'driver_license')
    await flushPromises()
    expect(button().exists()).toBe(true)
    fail(Object.assign(new Error('x'), { status: 404 }))
    hear('m2')
    await new Promise(r => setTimeout(r, 1200))
    expect(button().exists()).toBe(true)
    expect(api.startMeasurement).not.toHaveBeenCalled()
  })

  it('★ 机の上に無い人は薄く出し、選ぶと置くように案内して待つ。選び直せる', async () => {
    await mount()
    hear('m1', -80)
    await click('phone-tenko-open')
    expect(w.find('[data-testid="phone-tenko-person"]').text()).toContain('机の上にありません')
    await click('phone-tenko-person')
    expect(w.find('[data-testid="phone-tenko-wait"]').text()).toContain('携帯を机に置いてください')
    expect(api.startMeasurement).not.toHaveBeenCalled()
    await click('phone-tenko-back')
    expect(w.find('[data-testid="phone-tenko-person"]').exists()).toBe(true)
    await click('phone-tenko-close')
    expect(button().exists()).toBe(true)
  })

  it('★ 0 件の案内と、使えないときの案内。内部の言葉は出さない', async () => {
    await mount()
    await click('phone-tenko-open')
    expect(w.find('[data-testid="phone-tenko-empty"]').text()).toBe('まだ見つかりません。携帯の画面をつけると早く見つかります')
    port.message({ type: 'state', on: false, message: 'host に繋がりません: Error' })
    await flushPromises()
    expect(w.find('[data-testid="phone-tenko-trouble"]').text()).toBe('今は使えません。免許証・社員証・手入力をお使いください')
    await click('phone-tenko-close')
    expect(button().attributes('disabled')).toBeDefined()
    expect(w.find('[data-testid="phone-tenko-unavailable"]').text()).toContain('免許証・社員証・手入力をお使いください')
  })
})
