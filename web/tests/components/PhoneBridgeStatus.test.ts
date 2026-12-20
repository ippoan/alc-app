import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { nextTick, ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import PhoneBridgeStatus from '~/components/PhoneBridgeStatus.vue'
import PhoneBridgeSettings from '~/components/PhoneBridgeSettings.vue'

const MAC = '02:00:00:00:00:0a'
const MAC2 = '02:00:00:00:00:0b'
const bridge = (extra = {}) => ({
  key: 1, phones: [MAC], liveMac: null as string | null, isOutdated: false, isReading: false, results: {} as Record<string, { code: number, count: number, at: string, auto: boolean }>, phoneMac: null as string | null,
  isPhoneConnected: false, isPairing: false, callState: 'idle', callerId: null, isAudioOn: false, ...extra,
})
const serial = {
  enabled: ref(false), bridges: ref<ReturnType<typeof bridge>[]>([]), setEnabled: vi.fn(), requestPort: vi.fn(),
  pair: vi.fn(), cancelPair: vi.fn(), setLive: vi.fn(), removePhone: vi.fn(), readHistory: vi.fn(),
}
const status = { audioBlocked: ref(true), error: ref<string | null>('音声を用意できませんでした') }
const { list, setName } = vi.hoisted(() => ({ list: vi.fn(), setName: vi.fn() }))
mockNuxtImport('usePhoneBridgeSerial', () => () => serial)
mockNuxtImport('usePhoneBridgeStatus', () => () => status)
vi.mock('~/utils/api', async importOriginal => ({ ...await importOriginal<object>(), listPhoneCalls: list, setPhoneName: setName }))

describe('携帯の橋渡しの表示と設定', () => {
  const ask = vi.fn(() => true)
  beforeEach(() => {
    vi.clearAllMocks()
    list.mockResolvedValue({ calls: [], phones: [{ phone_mac: MAC, name: '本社の携帯' }] })
    vi.stubGlobal('confirm', ask)
  })
  afterEach(() => { vi.unstubAllGlobals() })

  it('★ 使わない PC には何も出さず、使う PC には受けられない理由だけを出す', async () => {
    const w = await mountSuspended(PhoneBridgeStatus)
    const text = () => w.find('[data-testid="phone-bridge-status"]').exists() ? w.text() : null
    const show = async (...b: ReturnType<typeof bridge>[]) => { serial.bridges.value = b; await nextTick(); return text() }
    expect(text()).toBeNull()
    serial.enabled.value = true
    await nextTick()
    expect(text()).toContain('USB')
    expect(await show(bridge(), bridge({ key: 2, isOutdated: true }))).toContain('古いため')
    expect(await show(bridge())).toBe('音声を用意できませんでした')
    status.error.value = null
    await nextTick()
    expect(text()).toContain('画面を 1 度押して')
    status.audioBlocked.value = false
    expect(await show(bridge({ isPairing: true }))).toContain('HFP-Bridge')
    expect(await show(bridge({ phones: [] }))).toContain('登録されていません')
    expect(await show(bridge({ liveMac: MAC }))).toContain('Bluetooth でつながっていません')
    // ふだんはどの携帯ともつながない
    expect(await show(bridge())).toBeNull()
    w.unmount()
  })

  it('★ 設定: 携帯の追加・削除と、着信をすぐ受ける 1 台', async () => {
    serial.bridges.value = [bridge({ phones: [MAC, MAC2], liveMac: MAC, isPhoneConnected: true })]
    const w = await mountSuspended(PhoneBridgeSettings)
    await flushPromises()
    const phones = () => w.findAll('[data-testid="phone-bridge-phone"]')
    const name = (i: number) => phones()[i]!.find('[data-testid="phone-bridge-name"]')
    const value = (i: number) => (name(i).element as HTMLInputElement).value
    expect([value(0), value(1)]).toEqual(['本社の携帯', ''])
    expect(phones()[1]!.text()).toContain(MAC2)
    // 名前を付ける・消す。保存できなければ理由を出す
    await name(1).setValue(' 営業の携帯 ')
    expect(setName).toHaveBeenLastCalledWith(MAC2, '営業の携帯')
    await flushPromises()
    expect(value(1)).toBe('営業の携帯')
    await name(1).setValue('')
    await flushPromises()
    expect([setName.mock.lastCall, value(1)]).toEqual([[MAC2, ''], ''])
    setName.mockRejectedValueOnce(new Error('x'))
    await name(0).setValue('別の名前')
    await flushPromises()
    expect(w.find('[data-testid="phone-bridge-name-error"]').text()).toContain('保存できませんでした')
    expect(phones()[0]!.text()).toContain('(つながっています)')
    await w.find('[data-testid="phone-bridge-pair"]').trigger('click')
    expect(serial.pair).toHaveBeenCalledWith(1)
    await phones()[1]!.find('[data-testid="phone-bridge-live"]').setValue(true)
    expect(serial.setLive).toHaveBeenLastCalledWith(1, MAC2)
    await phones()[0]!.find('[data-testid="phone-bridge-live"]').setValue(false)
    expect(serial.setLive).toHaveBeenLastCalledWith(1, null)

    serial.setLive.mockClear()
    ask.mockReturnValueOnce(false)
    await phones()[0]!.find('[data-testid="phone-bridge-remove"]').trigger('click')
    expect(serial.removePhone).not.toHaveBeenCalled()
    await phones()[1]!.find('[data-testid="phone-bridge-remove"]').trigger('click')
    expect(serial.setLive).not.toHaveBeenCalled()
    await phones()[0]!.find('[data-testid="phone-bridge-remove"]').trigger('click')
    expect(serial.setLive).toHaveBeenCalledWith(1, null)
    expect(serial.removePhone.mock.calls).toEqual([[1, MAC2], [1, MAC]])
    w.unmount()
  })

  it('★ 携帯 1 台だけを取得し、結果をその行に出す', async () => {
    const R = { at: '2026-12-20T07:40:00.000Z', auto: true }
    const phones = ['a', 'b', 'c', 'd', 'e']
    serial.bridges.value = [bridge({ phones, results: {
      a: { code: 0, count: 12, ...R }, b: { code: 0, count: 0, ...R }, c: { code: 0xC3, count: 0, ...R }, d: { code: 4, count: 0, ...R },
    } })]
    const w = await mountSuspended(PhoneBridgeSettings)
    const rows = () => w.findAll('[data-testid="phone-bridge-phone"]')
    const result = (i: number) => rows()[i]!.find('[data-testid="phone-bridge-result"]')
    expect(result(0).text()).toBe('12 件読めました')
    expect(result(1).text()).toContain('0 件でした')
    expect(result(2).text()).toContain('断られました')
    expect(result(3).text()).toContain('番号 4')
    expect(result(4).exists()).toBe(false)
    await rows()[1]!.find('[data-testid="phone-bridge-read"]').trigger('click')
    expect(serial.readHistory).toHaveBeenCalledWith(1, 'b')
    serial.bridges.value = [bridge({ phones, isReading: true })]
    await nextTick()
    const button = rows()[0]!.find('[data-testid="phone-bridge-read"]')
    expect([button.text(), button.attributes('disabled') !== undefined]).toEqual(['取得中…', true])
    w.unmount()
  })

  it('設定: 使う・使わない、デバイスの追加、登録の取りやめ、古い版の案内', async () => {
    list.mockRejectedValue(new Error('x'))
    serial.bridges.value = [
      bridge({ phones: [], isPairing: true }), bridge({ key: 2, liveMac: MAC, callState: 'ringing' }),
      bridge({ key: 3, phones: Array.from({ length: 15 }, (_, i) => `m${i}`) }), bridge({ key: 4, phones: [] }), bridge({ key: 5, isOutdated: true }),
    ]
    const w = await mountSuspended(PhoneBridgeSettings)
    await flushPromises()
    const rows = w.findAll('[data-testid="phone-bridge-row"]')
    const pair = (i: number) => rows[i]!.find('[data-testid="phone-bridge-pair"]')
    await pair(0).trigger('click')
    expect(serial.cancelPair).toHaveBeenCalledWith(1)
    expect([1, 2, 3].map(i => pair(i).attributes('disabled') !== undefined)).toEqual([true, true, false])
    expect(rows[1]!.text()).toContain('(つないでいます)')
    expect(rows[3]!.text()).toContain('携帯が登録されていません')
    expect(rows[4]!.find('a').attributes('href')).toContain('hfp-webrtc-bridge')
    serial.bridges.value = []
    await nextTick()
    expect(w.find('[data-testid="phone-bridge-none"]').exists()).toBe(true)
    await w.find('[data-testid="phone-bridge-add"]').trigger('click')
    expect(serial.requestPort).toHaveBeenCalled()
    await w.find('[data-testid="phone-bridge-enabled"]').setValue(false)
    expect(serial.setEnabled).toHaveBeenCalledWith(false)
    w.unmount()
  })
})
