// 通常点呼の「携帯をかざして点呼」の画面の側 (Refs ippoan/alc-app#1250)。検算と見きわめは useHubTimecardPunch.test.ts
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defineComponent, nextTick, readonly, ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import NormalMeasurement from '~/components/NormalMeasurement.vue'
import { notePhoneNfcMeasured, savePhoneNfcEnabled } from '~/utils/phone-nfc'
import { savePhoneTenkoSettings } from '~/utils/phone-tenko'
import type { PhoneNfcScreen } from '~/composables/useHubTimecardPunch'

const api = vi.hoisted(() => ({
  getEmployeeByNfcId: vi.fn(), punchTimecard: vi.fn(), startMeasurement: vi.fn(), updateMeasurement: vi.fn(),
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

const deviceInfo = ref<{ caps?: string[] } | null>({ caps: ['HCE'] })
mockNuxtImport('useVeinSerial', () => () => ({ isConnected: ref(true), deviceInfo, onEvent: () => () => {}, onJson: () => {}, connect: vi.fn() }))

const NfcStatus = defineComponent({ name: 'NfcStatus', emits: ['read'], template: '<div data-testid="nfc-stub" />' })
const PhoneTenko = defineComponent({ name: 'PhoneTenko', emits: ['pick', 'begin'], setup(_p, { expose }) { expose({ cancel: blCancel }); return {} }, template: '<div />' })
const blCancel = vi.fn()
let w: Awaited<ReturnType<typeof mountSuspended>>
type Screen = { phoneNfcReady: boolean, startForPhone: PhoneNfcScreen['start'], showPhoneNotice: PhoneNfcScreen['notice'], onHubRead: () => void }
const screen = () => w.vm as unknown as Screen
async function mount(props: Record<string, unknown> = { itSelectable: true }) {
  w = await mountSuspended(NormalMeasurement, { props, global: { stubs: { NfcStatus, PhoneTenko, AlcMeasurement: true, BleStatus: true, StrayAlcoholModal: true, EmployeeCodePicker: true, ResultCard: true, TenkoVideoCall: true } } })
  await flushPromises()
}
const el = (name: string) => w.find(`[data-testid="${name}"]`)
const click = async (name: string) => {
  await el(name).trigger('click')
  await flushPromises()
}
const cancelMeasurement = async () => {
  await w.findAll('button').find(b => b.text() === 'キャンセル')!.trigger('click')
  await flushPromises()
}
const PERSON = { employee_id: 'emp-1', name: 'テスト太郎', nfc_id: 'LICENSE-1', handle: 'h1' }
const begin = async (person = PERSON) => {
  const got = await screen().startForPhone(person)
  await flushPromises()
  return got
}
const identified = () => w.emitted('identify') ?? []

beforeEach(() => {
  localStorage.clear()
  savePhoneNfcEnabled(true)
  notePhoneNfcMeasured('', 0)
  demo.value = false
  online.value = true
  deviceInfo.value = { caps: ['HCE'] }
  Object.values(api).forEach(f => f.mockReset())
  blCancel.mockReset()
  let n = 0
  api.startMeasurement.mockImplementation(async () => ({ id: `measurement-${++n}` }))
  api.updateMeasurement.mockResolvedValue({})
  api.punchTimecard.mockResolvedValue(undefined)
})
afterEach(async () => {
  w.unmount()
  await nextTick()
  vi.useRealTimers()
})

it.each([
  ['設定がオフ', () => savePhoneNfcEnabled(false), {}],
  ['IT点呼 のタブ', () => {}, { itMode: true }],
  ['デモ', () => {}, { demoMode: true }],
  ['オフライン', () => { online.value = false }, {}],
])('★ %s: 案内を出さず、始めない', async (_n, prepare, props) => {
  prepare()
  await mount(props)
  expect(el('phone-nfc-hint').exists()).toBe(false)
  expect(screen().phoneNfcReady).toBe(false)
  expect(await begin()).toBeNull()
  expect(api.startMeasurement).not.toHaveBeenCalled()
})

it('案内は、読み取り機が対応している端末だけ', async () => {
  await mount()
  expect(el('phone-nfc-hint').text()).toBe('携帯をかざしても始められます')
  deviceInfo.value = { caps: [] }
  await nextTick()
  expect(el('phone-nfc-hint').exists()).toBe(false)
})

it('★ 名前を選ばずに始まる。打刻は呼ばれてから書き、カードが無ければ「携帯で点呼」と同じ。始まった後の 2 台目は受けない', async () => {
  await mount()
  const got = (await begin())!
  expect(api.startMeasurement.mock.calls).toEqual([['emp-1']])
  expect(el('choice-alcohol').exists()).toBe(true)
  expect(w.text()).toContain('テスト太郎')
  expect(screen().phoneNfcReady).toBe(false)
  expect(api.punchTimecard).not.toHaveBeenCalled()
  await got.punch(null)
  expect(api.punchTimecard.mock.calls).toEqual([['LICENSE-1', 'measurement-1', 'phone']])
  await nextTick()
  expect(el('punch-done').exists()).toBe(true)
  expect(await begin()).toBeNull()
})

it('★ 同じ人のカードが在れば、それで打刻する。免許証もカードも無い人は打刻しないと出す', async () => {
  await mount()
  await (await begin())!.punch({ cardId: 'CARD-1', cardKind: 'felica_idm' })
  expect(api.punchTimecard.mock.calls).toEqual([['CARD-1', 'measurement-1', 'phone']])
  await cancelMeasurement()
  await (await begin({ ...PERSON, employee_id: 'emp-2', nfc_id: null as never }))!.punch(null)
  await nextTick()
  expect(el('punch-skipped').text()).toContain('免許証が未登録')
})

it('★ 取り消し: 中断として送って最初の画面に戻り、理由を出す。すぐかざし直せる', async () => {
  await mount()
  const got = (await begin())!
  got.abort('人が違います')
  await flushPromises()
  expect(api.updateMeasurement.mock.calls).toEqual([['measurement-1', { status: 'interrupted', interrupt_reason: 'cancel' }]])
  expect(screen().phoneNfcReady).toBe(true)
  expect(w.text()).toContain('人が違います')
  // もう次の測定になっていたら、取り消しも画面の打刻もしない
  const next = (await begin())!
  expect(w.text()).not.toContain('人が違います')
  got.abort('古い')
  await got.punch(null)
  await flushPromises()
  expect(el('choice-alcohol').exists()).toBe(true)
  expect(el('punch-done').exists()).toBe(false)
  expect(api.punchTimecard.mock.calls).toEqual([['LICENSE-1', 'measurement-1', 'phone']])
  await next.punch(null)
  expect(api.punchTimecard).toHaveBeenCalledTimes(2)
})

it('★ 離れた後の打刻の失敗は投げない。免許証の無い人は何もしない', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  await mount()
  const a = (await begin())!
  await cancelMeasurement()
  api.punchTimecard.mockRejectedValue(new Error('LICENSE-1 emp-1'))
  await a.punch(null)
  expect(warn.mock.calls.flat().join()).not.toMatch(/LICENSE-1|emp-1/)
  const b = (await begin({ ...PERSON, employee_id: 'emp-2', nfc_id: null as never }))!
  await cancelMeasurement()
  await b.punch(null)
  expect(api.punchTimecard).toHaveBeenCalledTimes(1)
  warn.mockRestore()
})

it('★ 置きっぱなし: 測定が終わって 60 秒は「〇〇さんで始めますか」。押せば始まり、やめれば始めない。別の人はすぐ始まる', async () => {
  await mount()
  await begin()
  await cancelMeasurement()
  const no = screen().startForPhone(PERSON)
  await flushPromises()
  expect(el('phone-nfc-ask').text()).toContain('テスト太郎さんで始めますか')
  expect(api.startMeasurement).toHaveBeenCalledTimes(1)
  await click('phone-nfc-ask-no')
  expect(await no).toBeNull()
  expect(el('phone-nfc-ask').exists()).toBe(false)
  const yes = screen().startForPhone(PERSON)
  await flushPromises()
  await click('phone-nfc-ask-yes')
  expect(await yes).not.toBeNull()
  expect(api.startMeasurement).toHaveBeenCalledTimes(2)
  await cancelMeasurement()
  expect(await begin({ ...PERSON, employee_id: 'emp-2' })).not.toBeNull()
})

it('★ 置きっぱなし: 測定の途中や結果の画面からタブを移って戻っても、60 秒は確かめる', async () => {
  await mount()
  await begin()
  w.unmount()
  await mount()
  const waiting = screen().startForPhone(PERSON)
  await flushPromises()
  expect(el('phone-nfc-ask').exists()).toBe(true)
  await click('phone-nfc-ask-no')
  expect(await waiting).toBeNull()
  // 何もせずにタブを移っても、前の人の控えは消えない
  w.unmount()
  await mount()
  void screen().startForPhone(PERSON)
  await flushPromises()
  expect(el('phone-nfc-ask').exists()).toBe(true)
})

it('★ 「始めますか」は、次の読み取り・別の入口・案内・30 秒で閉じる', async () => {
  await mount()
  await begin()
  await cancelMeasurement()
  const closes = async (how: () => unknown) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const waiting = screen().startForPhone(PERSON)
    await nextTick()
    expect(el('phone-nfc-ask').exists()).toBe(true)
    await how()
    expect(await waiting).toBeNull()
    vi.useRealTimers()
  }
  await closes(() => screen().onHubRead())
  expect(blCancel).not.toHaveBeenCalled()
  await closes(() => screen().showPhoneNotice('x'))
  await closes(() => vi.advanceTimersByTimeAsync(30_000))
  api.getEmployeeByNfcId.mockRejectedValue(new Error('x'))
  await closes(() => w.findComponent({ name: 'NfcStatus' }).vm.$emit('read', 'CARD-2', undefined, undefined, 'driver_license'))
  expect(api.startMeasurement).toHaveBeenCalledTimes(1)
})

it('★ 免許証・手入力が始まったら、検算中の携帯を捨てる合図を出す', async () => {
  api.getEmployeeByNfcId.mockRejectedValue(new Error('x'))
  await mount()
  w.findComponent({ name: 'NfcStatus' }).vm.$emit('read', 'CARD-2', undefined, undefined, 'driver_license')
  await flushPromises()
  expect(identified()).toHaveLength(1)
  w.unmount()
  await mount()
  expect(identified()).toHaveLength(0)
  await w.findAll('button').find(b => b.text() === '手動でIDを入力する')!.trigger('click')
  const picker = w.findComponent({ name: 'EmployeeCodePicker' })
  picker.vm.$emit('update:modelValue', '1')
  expect(identified()).toHaveLength(1)
  picker.vm.$emit('update:modelValue', '')
  expect(identified()).toHaveLength(1)
  picker.vm.$emit('pick', { id: 'emp-3', name: 'テスト花子', code: '3', nfc_id: null })
  expect(identified()).toHaveLength(2)
  await flushPromises()
})

it('★ Bluetooth の「携帯で点呼」で名前を選んだら合図を出し、機体の読み取りが始まったら選びかけをやめさせる', async () => {
  savePhoneTenkoSettings({ enabled: true, deskMin: -55 })
  await mount()
  w.findComponent({ name: 'PhoneTenko' }).vm.$emit('begin')
  expect(identified()).toHaveLength(1)
  screen().onHubRead()
  expect(blCancel).toHaveBeenCalledTimes(1)
})

it('★ 測定中に来た案内は出さない (次の人の画面に残さない)', async () => {
  await mount()
  await begin()
  screen().showPhoneNotice('もう一度')
  await cancelMeasurement()
  expect(w.text()).not.toContain('もう一度')
})

it('★ かざして始めた回も確定待ちにして、結果の画面で IT点呼 を選べる', async () => {
  api.updateMeasurement.mockResolvedValue({ tenko_pending: true })
  await mount()
  await begin()
  await click('choice-alcohol')
  w.findComponent({ name: 'BleStatus' }).vm.$emit('skip')
  await flushPromises()
  w.findComponent({ name: 'AlcMeasurement' }).vm.$emit('result', { employeeId: 'emp-1', alcoholValue: 0, resultType: 'normal', deviceUseCount: 1, measuredAt: new Date() })
  await vi.waitFor(() => expect(api.updateMeasurement).toHaveBeenCalled())
  expect(api.updateMeasurement.mock.calls[0]![1]).toMatchObject({ identity_method: 'phone', defer_tenko: true })
  await vi.waitFor(() => expect(w.findComponent({ name: 'ResultCard' }).props('itOffer')).toBeTruthy())
})
