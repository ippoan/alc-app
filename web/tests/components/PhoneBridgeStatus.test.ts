import { describe, it, expect, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import PhoneBridgeStatus from '~/components/PhoneBridgeStatus.vue'
import PhoneBridgeSettings from '~/components/PhoneBridgeSettings.vue'

const bridge = (extra = {}) => ({ key: 1, phoneMac: '02:00:00:00:00:0a' as string | null, isPhoneConnected: true, isPairing: false, callState: 'idle', callerId: null, isAudioOn: false, ...extra })
const serial = { enabled: ref(false), bridges: ref<ReturnType<typeof bridge>[]>([]), setEnabled: vi.fn(), requestPort: vi.fn(), pair: vi.fn(), cancelPair: vi.fn() }
const status = { audioBlocked: ref(true), error: ref<string | null>('音声を用意できませんでした') }
mockNuxtImport('usePhoneBridgeSerial', () => () => serial)
mockNuxtImport('usePhoneBridgeStatus', () => () => status)

describe('携帯の橋渡しの表示と設定', () => {
  it('★ 使わない PC には何も出さず、使う PC には受けられない理由だけを出す', async () => {
    const w = await mountSuspended(PhoneBridgeStatus)
    const text = () => w.find('[data-testid="phone-bridge-status"]').exists() ? w.text() : null
    expect(text()).toBeNull()
    serial.enabled.value = true
    await nextTick()
    expect(text()).toContain('USB')
    serial.bridges.value = [bridge(), bridge({ key: 2, isPhoneConnected: false, isPairing: true })]
    await nextTick()
    expect(text()).toBe('音声を用意できませんでした')
    status.error.value = null
    await nextTick()
    expect(text()).toContain('画面を 1 度押して')
    status.audioBlocked.value = false
    await nextTick()
    expect(text()).toContain('HFP-Bridge')
    serial.bridges.value = [bridge(), bridge({ key: 2, isPhoneConnected: false })]
    await nextTick()
    expect(text()).toContain('Bluetooth でつながっていません')
    serial.bridges.value = [bridge()]
    await nextTick()
    expect(text()).toBeNull()
    w.unmount()
  })

  it('★ 設定: 使う・使わない、デバイスの追加、携帯の登録とその取りやめ', async () => {
    const ask = vi.fn(() => false)
    vi.stubGlobal('confirm', ask)
    const w = await mountSuspended(PhoneBridgeSettings)
    const rows = () => w.findAll('[data-testid="phone-bridge-row"]')
    expect(rows()[0]!.text()).toContain('02:00:00:00:00:0a')
    // 登録済みの携帯があるときは確かめる (登録し直すと今の携帯の登録は消える)
    await rows()[0]!.find('button').trigger('click')
    expect(serial.pair).not.toHaveBeenCalled()
    ask.mockReturnValue(true)
    await rows()[0]!.find('button').trigger('click')
    expect(serial.pair).toHaveBeenCalledWith(1)
    serial.bridges.value = [bridge({ phoneMac: null, isPhoneConnected: false }), bridge({ key: 2, isPairing: true }), bridge({ key: 3, callState: 'ringing' })]
    ask.mockClear()
    await nextTick()
    await rows()[0]!.find('button').trigger('click')
    expect(ask).not.toHaveBeenCalled()
    await rows()[1]!.find('button').trigger('click')
    expect(serial.cancelPair).toHaveBeenCalledWith(2)
    expect(rows()[2]!.find('button').attributes('disabled')).toBeDefined()
    serial.bridges.value = []
    await nextTick()
    expect(w.find('[data-testid="phone-bridge-none"]').exists()).toBe(true)
    await w.find('[data-testid="phone-bridge-add"]').trigger('click')
    expect(serial.requestPort).toHaveBeenCalled()
    await w.find('[data-testid="phone-bridge-enabled"]').setValue(false)
    expect(serial.setEnabled).toHaveBeenCalledWith(false)
    w.unmount()
    vi.unstubAllGlobals()
  })
})
