import { describe, it, expect, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import PhoneBridgeStatus from '~/components/PhoneBridgeStatus.vue'
import PhoneBridgeSettings from '~/components/PhoneBridgeSettings.vue'

const serial = { enabled: ref(false), isConnected: ref(false), isPhoneConnected: ref(false), setEnabled: vi.fn(), requestPort: vi.fn() }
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
    serial.isConnected.value = true
    await nextTick()
    expect(text()).toBe('音声を用意できませんでした')
    status.error.value = null
    await nextTick()
    expect(text()).toContain('画面を 1 度押して')
    status.audioBlocked.value = false
    await nextTick()
    expect(text()).toContain('Bluetooth')
    serial.isPhoneConnected.value = true
    await nextTick()
    expect(text()).toBeNull()
    w.unmount()
  })

  it('設定で使う・使わないを切り替え、ポートを追加できる', async () => {
    const w = await mountSuspended(PhoneBridgeSettings)
    expect(w.find('[data-testid="phone-bridge-state"]').text()).toContain('携帯もつながっています')
    serial.isPhoneConnected.value = false
    await nextTick()
    expect(w.find('[data-testid="phone-bridge-state"]').text()).toContain('携帯は未接続')
    serial.isConnected.value = false
    await nextTick()
    expect(w.find('[data-testid="phone-bridge-state"]').text()).toBe('未接続')
    await w.find('[data-testid="phone-bridge-add"]').trigger('click')
    expect(serial.requestPort).toHaveBeenCalled()
    await w.find('[data-testid="phone-bridge-enabled"]').setValue(false)
    expect(serial.setEnabled).toHaveBeenCalledWith(false)
    w.unmount()
  })
})
