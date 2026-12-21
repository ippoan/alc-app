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
  isPhoneConnected: false, isPairing: false, callState: 'idle', callerId: null, isAudioOn: false,
  version: '0.1' as string | null, pendingConfirm: false, firmwareUpdate: null as { state: string, percent: number, message: string } | null, ...extra,
})
const serial = {
  enabled: ref(false), bridges: ref<ReturnType<typeof bridge>[]>([]), setEnabled: vi.fn(), requestPort: vi.fn(),
  pair: vi.fn(), cancelPair: vi.fn(), setLive: vi.fn(), removePhone: vi.fn(), readHistory: vi.fn(),
  latestFirmware: ref<string | null>(null), checkFirmware: vi.fn(), updateFirmware: vi.fn(),
  /** 本物と同じ判定 */
  needsFirmwareUpdate: (b: ReturnType<typeof bridge>) => !!b.version && !!serial.latestFirmware.value && b.version !== serial.latestFirmware.value && !b.isOutdated,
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
    serial.latestFirmware.value = null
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

  describe('ファームの更新', () => {
    const NEW = '20261221-d71dbf0'
    const buttons = (w: { findAll: (s: string) => { attributes: (n: string) => string | undefined }[] }) =>
      w.findAll('[data-testid="phone-bridge-firmware-update"]').map(b => b.attributes('disabled') !== undefined)

    it('★ 点呼受付: 版が配布中と違う ESP32 だけにボタン。同じ・不明・古い版・取れないなら出さない。通話中は押せない', async () => {
      vi.useFakeTimers()
      serial.enabled.value = false
      serial.bridges.value = [bridge()]
      const w = await mountSuspended(PhoneBridgeStatus)
      expect(serial.checkFirmware).not.toHaveBeenCalled()
      serial.enabled.value = true
      await nextTick()
      expect(serial.checkFirmware).toHaveBeenCalledTimes(1)
      // 配布中の版が取れていない
      expect(buttons(w)).toEqual([])
      serial.latestFirmware.value = NEW
      serial.bridges.value = [bridge({ version: NEW }), bridge({ key: 2, version: null }), bridge({ key: 3, isOutdated: true })]
      await nextTick()
      expect(buttons(w)).toEqual([])
      serial.bridges.value = [bridge(), bridge({ key: 2, callState: 'active' }), bridge({ key: 3, isReading: true })]
      await nextTick()
      expect(buttons(w)).toEqual([false, true, true])
      expect(w.text()).toContain('更新中 (30 秒ほど) は着信を受けられません')
      // 1 時間ごとに取り直す (使わない設定のあいだは取らない)
      await vi.advanceTimersByTimeAsync(60 * 60_000)
      expect(serial.checkFirmware).toHaveBeenCalledTimes(2)
      serial.enabled.value = false
      await nextTick()
      await vi.advanceTimersByTimeAsync(60 * 60_000)
      expect(serial.checkFirmware).toHaveBeenCalledTimes(2)
      w.unmount()
      vi.useRealTimers()
    })

    it('★ 押すと確かめてから更新し、進み具合・結果を出す', async () => {
      serial.enabled.value = true
      serial.latestFirmware.value = NEW
      serial.bridges.value = [bridge()]
      const w = await mountSuspended(PhoneBridgeStatus)
      const show = async (firmwareUpdate: ReturnType<typeof bridge>['firmwareUpdate'], version = '0.1') => {
        serial.bridges.value = [bridge({ firmwareUpdate, version })]
        await nextTick()
        return [w.find('[data-testid="phone-bridge-firmware-progress"]').text(), buttons(w).length]
      }
      ask.mockReturnValueOnce(false)
      await w.find('[data-testid="phone-bridge-firmware-update"]').trigger('click')
      expect(serial.updateFirmware).not.toHaveBeenCalled()
      await w.find('[data-testid="phone-bridge-firmware-update"]').trigger('click')
      expect(ask).toHaveBeenLastCalledWith(expect.stringContaining('30 秒ほど着信を受けられません'))
      expect(serial.updateFirmware).toHaveBeenCalledWith(1)
      expect(await show({ state: 'sending', percent: 42, message: '' })).toEqual([expect.stringContaining('42%'), 0])
      expect(await show({ state: 'confirming', percent: 100, message: '' })).toEqual([expect.stringContaining('確かめています'), 0])
      expect(await show({ state: 'failed', percent: 42, message: 'ESP32 から返事がありませんでした' })).toEqual(['更新できませんでした: ESP32 から返事がありませんでした', 1])
      expect(await show({ state: 'done', percent: 100, message: '更新しました' }, NEW)).toEqual(['更新しました', 0])
      w.unmount()
    })

    it('★ デバイス設定: 各 ESP32 の行に今の版と、同じ条件で同じボタン', async () => {
      serial.enabled.value = true
      serial.latestFirmware.value = NEW
      serial.bridges.value = [bridge(), bridge({ key: 2, version: NEW }), bridge({ key: 3, version: null }), bridge({ key: 4, callState: 'ringing' })]
      const w = await mountSuspended(PhoneBridgeSettings)
      await flushPromises()
      expect(serial.checkFirmware).toHaveBeenCalled()
      const rows = w.findAll('[data-testid="phone-bridge-row"]')
      expect(rows.map(r => r.find('[data-testid="phone-bridge-version"]').exists() ? r.find('[data-testid="phone-bridge-version"]').text() : null))
        .toEqual(['ファームの版 0.1', `ファームの版 ${NEW}`, null, 'ファームの版 0.1'])
      expect(rows.map(r => buttons(r))).toEqual([[false], [], [], [true]])
      await rows[0]!.find('[data-testid="phone-bridge-firmware-update"]').trigger('click')
      expect(serial.updateFirmware).toHaveBeenCalledWith(1)
      w.unmount()
    })
  })
})
