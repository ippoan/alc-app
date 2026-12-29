// 通常点呼の「携帯で点呼」の入口 (Refs ippoan/alc-app#1237)。★ 有効でない端末では今までと 1 つも変わらないことも固定する
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, nextTick, readonly, ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import NormalMeasurement from '~/components/NormalMeasurement.vue'
import { savePhoneTenkoSettings } from '~/utils/phone-tenko'
import { withSetup } from '../helpers/with-setup'
import { usePhoneTenkoRadio } from '~/composables/usePhoneTenkoRadio'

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
/** 運行者の画面 (`pages/index.vue`) の代わりに電波を出してもらう */
let page: { unmount: () => void } | null = null
function openPage() {
  ;[, page] = withSetup(() => usePhoneTenkoRadio().hold(() => true))
}
async function mount(props: Record<string, unknown> = { itSelectable: true }) {
  w = await mountSuspended(NormalMeasurement, { props, global: { stubs: { NfcStatus, AlcMeasurement, BleStatus, StrayAlcoholModal: true, EmployeeCodePicker: true, ResultCard: true, TenkoVideoCall: true } } })
  await flushPromises()
}
const person = () => w.find('[data-testid="phone-tenko-person"]')
const hear = async (mac = 'm1', rssi = -40) => {
  port.message({ type: 'heard', answers: [{ value: 'v', prev_value: null, status: 200, nonce: 'n', mac, count: 1, rssi, last_ms: Date.now() }] })
  await flushPromises()
}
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
  api.verifyPhoneTenkoAnswers.mockImplementation(async (answers: unknown[]) => answers.map((_, index) => ({ index, employee_id: 'emp-1', name: 'テスト太郎', nfc_id: 'CARD-1', handle: 'h1' })))
  connect.mockReset().mockImplementation(() => {
    port = { posted: [], message: () => {}, disconnect: vi.fn() }
    return { postMessage: (m: unknown) => port.posted.push(m), disconnect: port.disconnect, onMessage: { addListener: (l: any) => { port.message = l } }, onDisconnect: { addListener: vi.fn() } }
  })
  sendMessage.mockReset()
  vi.stubGlobal('chrome', { runtime: { connect, sendMessage } })
})
afterEach(async () => {
  w.unmount()
  page?.unmount()
  page = null
  await nextTick()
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
  ])('★ %s: 何も出さず、値も取らず、拡張にもつながない', async (_n, settings, props, setup) => {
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
  beforeEach(() => {
    savePhoneTenkoSettings({ enabled: true, deskMin: -55 })
    openPage()
  })

  it('★ 携帯を置くと名前が出て、押すとその人で始める。打刻は手入力と同じ種別、記録は携帯', async () => {
    await mount()
    expect(connect).toHaveBeenCalledTimes(1)
    expect(port.posted[0]).toMatchObject({ type: 'beacon', value: 'v' })
    expect(w.find('[data-testid="phone-tenko-hint"]').text()).toContain('登録した携帯を机に置くと、名前が出ます。出ないときは「探す」を押してください')
    await hear()
    expect(person().text()).toBe('テスト太郎')
    // 名前が出ていても、カードと手入力の口は残る
    expect(w.find('[data-testid="nfc-stub"]').exists()).toBe(true)
    expect(w.text()).toContain('手動でIDを入力する')
    expect(api.startMeasurement).not.toHaveBeenCalled()
    await click('phone-tenko-person')
    expect(api.startMeasurement.mock.calls).toEqual([['emp-1']])
    expect(api.punchTimecard.mock.calls).toEqual([['CARD-1', 'measurement-1', 'phone']])
    expect(w.find('[data-testid="choice-alcohol"]').exists()).toBe(true)
    // 段が進んだら名前は消え、次の人のためにつないだまま
    expect(w.find('[data-testid="phone-tenko"]').exists()).toBe(false)
    expect(port.disconnect).not.toHaveBeenCalled()

    api.updateMeasurement.mockResolvedValue({ tenko_pending: true })
    await click('choice-alcohol')
    w.findComponent({ name: 'BleStatus' }).vm.$emit('skip')
    await flushPromises()
    w.findComponent({ name: 'AlcMeasurement' }).vm.$emit('result', { employeeId: 'emp-1', alcoholValue: 0, resultType: 'normal', deviceUseCount: 1, measuredAt: new Date() })
    await vi.waitFor(() => expect(api.updateMeasurement).toHaveBeenCalled())
    const body = api.updateMeasurement.mock.calls[0]![1]
    expect(body.identity_method).toBe('phone')
    // 免許証・手入力と同じく確定待ちにして、結果の画面で IT点呼 を選べる
    expect(body.defer_tenko).toBe(true)
    await vi.waitFor(() => expect(w.findComponent({ name: 'ResultCard' }).props('itOffer')).toBeTruthy())
    // ほかのタブへ移っても止めない。止まるのは運行者の画面を離れたとき
    w.unmount()
    await nextTick()
    expect(port.disconnect).not.toHaveBeenCalled()
    page!.unmount()
    page = null
    await nextTick()
    expect(port.disconnect).toHaveBeenCalled()
  })

  it('★ 押した後に免許証が先に決まったら、免許証で進む', async () => {
    api.getEmployeeByNfcId.mockResolvedValue({ id: 'emp-2', name: 'テスト花子' })
    await mount()
    await hear()
    let reply = (_: unknown) => {}
    api.verifyPhoneTenkoAnswers.mockImplementation(() => new Promise((r) => { reply = r }))
    await click('phone-tenko-person')
    expect(w.find('[data-testid="phone-tenko-checking"]').text()).toContain('テスト太郎さん')
    w.findComponent({ name: 'NfcStatus' }).vm.$emit('read', 'CARD-2', undefined, undefined, 'driver_license')
    await flushPromises()
    reply([{ index: 0, employee_id: 'emp-1', name: 'テスト太郎', nfc_id: 'CARD-1', handle: 'h1' }])
    await flushPromises()
    expect(api.startMeasurement.mock.calls).toEqual([['emp-2']])
    expect(w.text()).toContain('テスト花子')
  })

  it('★ カードの照会が先に始まっていたら、名前を押しても携帯では進まない', async () => {
    let found = (_: unknown) => {}
    api.getEmployeeByNfcId.mockImplementation(() => new Promise((r) => { found = r }))
    await mount()
    await hear()
    w.findComponent({ name: 'NfcStatus' }).vm.$emit('read', 'CARD-2', undefined, undefined, 'driver_license')
    await flushPromises()
    await click('phone-tenko-person')
    expect(api.startMeasurement).not.toHaveBeenCalled()
    found({ id: 'emp-2', name: 'テスト花子' })
    await flushPromises()
    expect(api.startMeasurement.mock.calls).toEqual([['emp-2']])
  })

  it('★ 押した後に社員番号を打ったら携帯のほうをやめる。打ちかけの番号が残っていても、名前を押せば進む', async () => {
    await mount()
    await hear()
    let reply = (_: unknown) => {}
    api.verifyPhoneTenkoAnswers.mockImplementationOnce(() => new Promise((r) => { reply = r }))
    await click('phone-tenko-person')
    await w.findAll('button').find(b => b.text() === '手動でIDを入力する')!.trigger('click')
    w.findComponent({ name: 'EmployeeCodePicker' }).vm.$emit('update:modelValue', '1')
    reply([{ index: 0, employee_id: 'emp-1', name: 'テスト太郎', nfc_id: 'CARD-1', handle: 'h1' }])
    await flushPromises()
    expect(api.startMeasurement).not.toHaveBeenCalled()
    await click('phone-tenko-person')
    expect(api.startMeasurement.mock.calls).toEqual([['emp-1']])
  })

  it('★ 離れた携帯 (弱い電波) は、持ち主を確かめても名前を画面のどこにも出さない。強くなったら通信なしで出す', async () => {
    await mount()
    await hear('m1', -80)
    expect(api.verifyPhoneTenkoAnswers).toHaveBeenCalledTimes(1)
    expect(w.html()).not.toContain('テスト太郎')
    await new Promise(r => setTimeout(r, 5))
    for (let i = 0; i < 2; i++) await hear('m1', -40)
    expect(person().text()).toBe('テスト太郎')
    expect(api.verifyPhoneTenkoAnswers).toHaveBeenCalledTimes(1)
  })

  it('★ 2 人以上なら名前を 1 回確かめる。選び直せる', async () => {
    api.verifyPhoneTenkoAnswers.mockImplementation(async (answers: { mac: string }[]) => answers.map((a, index) => ({ index, employee_id: a.mac, name: `社員${a.mac}`, nfc_id: null, handle: a.mac })))
    await mount()
    await hear('m1')
    await hear('m2')
    expect(w.findAll('[data-testid="phone-tenko-person"]').map(b => b.text())).toEqual(['社員m1', '社員m2'])
    await click('phone-tenko-person')
    expect(w.find('[data-testid="phone-tenko-confirm"]').text()).toContain('社員m1さんで始めますか')
    await click('phone-tenko-back')
    await click('phone-tenko-person')
    expect(api.startMeasurement).not.toHaveBeenCalled()
    await click('phone-tenko-start')
    expect(api.startMeasurement.mock.calls).toEqual([['m1']])
  })

  it('★ 名前が出ないときは「探す」。画面をつけるように大きく出し、近くの人を選ぶと、置くのを待って自動で進む', async () => {
    await mount()
    await hear('m1', -80)
    expect(w.html()).not.toContain('テスト太郎')
    await click('phone-tenko-find')
    expect(w.find('[data-testid="phone-tenko-screen-on"]').text()).toBe('携帯の画面をつけてください')
    expect(person().text()).toBe('テスト太郎')
    await new Promise(r => setTimeout(r, 5))
    await click('phone-tenko-person')
    expect(w.find('[data-testid="phone-tenko-wait"]').text()).toMatch(/テスト太郎さんの携帯を、画面をつけて机に置いてください.*あと 35 秒/)
    await click('phone-tenko-back')
    expect(person().exists()).toBe(true)
    await click('phone-tenko-person')
    await new Promise(r => setTimeout(r, 5))
    for (let i = 0; i < 3; i++) await hear('m2', -40)
    await vi.waitFor(() => expect(api.startMeasurement.mock.calls).toEqual([['emp-1']]))
  })

  it('★ 「探す」で 0 人のときの案内。閉じると、離れた人の名前は消える', async () => {
    await mount()
    await click('phone-tenko-find')
    expect(w.find('[data-testid="phone-tenko-empty"]').text()).toContain('まだ見つかりません')
    await hear('m1', -80)
    expect(person().exists()).toBe(true)
    await click('phone-tenko-close')
    expect(w.html()).not.toContain('テスト太郎')
  })

  it('★ 待っている間に社員番号を打ったら、待ちをやめる', async () => {
    await mount()
    await hear('m1', -80)
    await click('phone-tenko-find')
    await click('phone-tenko-person')
    await w.findAll('button').find(b => b.text() === '手動でIDを入力する')!.trigger('click')
    w.findComponent({ name: 'EmployeeCodePicker' }).vm.$emit('update:modelValue', '1')
    await flushPromises()
    expect(w.find('[data-testid="phone-tenko-find"]').exists()).toBe(true)
    for (let i = 0; i < 4; i++) await hear('m2', -40)
    expect(api.startMeasurement).not.toHaveBeenCalled()
  })

  it('★ 一瞬オフラインになっても、電波とためた答えはそのまま。戻ったらすぐ名前がある', async () => {
    await mount()
    await hear()
    online.value = false
    await flushPromises()
    expect(w.find('[data-testid="phone-tenko"]').exists()).toBe(false)
    expect(port.disconnect).not.toHaveBeenCalled()
    online.value = true
    await flushPromises()
    expect(person().text()).toBe('テスト太郎')
    expect(connect).toHaveBeenCalledTimes(1)
  })

  it('★ 確かめられなかったときと、使えないときの案内。内部の言葉は出さない', async () => {
    await mount()
    await hear()
    api.verifyPhoneTenkoAnswers.mockResolvedValue([])
    await click('phone-tenko-person')
    expect(person().exists()).toBe(false)
    expect(w.find('[data-testid="phone-tenko-notice"]').text()).toBe('携帯を確かめられませんでした。もう一度置いてください')
    w.unmount()
    await mount()
    port.message({ type: 'state', on: false, message: 'host に繋がりません: Error' })
    await flushPromises()
    expect(w.find('[data-testid="phone-tenko-trouble"]').text()).toBe('携帯は今は使えません。免許証・社員証・手入力をお使いください')
    port.message({ type: 'state', on: true, message: null })
    api.verifyPhoneTenkoAnswers.mockRejectedValue(new Error('x'))
    await hear('m9')
    expect(w.find('[data-testid="phone-tenko-trouble"]').text()).toBe('通信できないため、携帯を確かめられません')
  })
})
