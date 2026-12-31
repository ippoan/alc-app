import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import EnvSensorManager from '~/components/EnvSensorManager.vue'

const list = vi.fn()
const save = vi.fn()
vi.mock('~/utils/api', async original => ({
  ...await original<typeof import('~/utils/api')>(),
  listEnvSensors: () => list(),
  setEnvSensorWifi: (...a: unknown[]) => save(...a),
}))
const DEVICE = {
  id: '0123456789ab', name: '釧路', version: '0.1.0', last_seen_at: 1, wifi_ssid: null, wifi_state: null, wifi_at: null,
  recorded_at: null, temperature_c: 19.12, humidity_pct: 0, pressure_hpa: null,
}
afterEach(() => vi.clearAllMocks())

describe('EnvSensorManager', () => {
  it('値を出し、Wi-Fi を送ると入力を消して状態を出す', async () => {
    list.mockResolvedValueOnce([DEVICE]).mockResolvedValue([{ ...DEVICE, wifi_ssid: 'AP', wifi_state: 'pending', wifi_at: 1 }])
    const w = await mountSuspended(EnvSensorManager)
    await flushPromises()
    expect(w.text()).toContain('19.1 ℃')
    expect(w.text()).toContain('0.0 %')
    expect(w.text()).toContain('まだ届いていません')
    await w.get('[data-testid=env-sensor-edit]').trigger('click')
    await w.get('[data-testid=env-sensor-ssid]').setValue('AP')
    await w.get('[data-testid=env-sensor-password]').setValue('secret123')
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(save).toHaveBeenCalledWith('0123456789ab', 'AP', 'secret123')
    expect(w.find('form').exists()).toBe(false)
    expect(w.get('[data-testid=env-sensor-wifi-state]').text()).toContain('渡すのを待っています')
    w.unmount()
  })

  it('送れなければ入力を残して理由を出す', async () => {
    list.mockResolvedValue([DEVICE])
    save.mockRejectedValueOnce(new Error('404'))
    const w = await mountSuspended(EnvSensorManager)
    await flushPromises()
    await w.get('[data-testid=env-sensor-edit]').trigger('click')
    await w.get('[data-testid=env-sensor-ssid]').setValue('AP')
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(w.get('[data-testid=env-sensor-manager-error]').text()).toBe('404')
    expect(w.find('form').exists()).toBe(true)
    w.unmount()
  })
})
