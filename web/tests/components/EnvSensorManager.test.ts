import { ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import EnvSensorManager from '~/components/EnvSensorManager.vue'

const list = vi.fn()
const save = vi.fn()
vi.mock('~/utils/api', async original => ({
  ...await original<typeof import('~/utils/api')>(),
  listEnvSensors: () => list(),
  envSensorHistory: async () => [],
  renameEnvSensor: (...a: unknown[]) => renameOne(...a),
  updateEnvSensor: (...a: unknown[]) => updateOne(...a),
  setEnvSensorWifi: (...a: unknown[]) => save(...a),
}))
const updateOne = vi.fn()
const renameOne = vi.fn()
const latest = vi.fn(async () => '0.1.0')
const { confirmFlash } = vi.hoisted(() => ({ confirmFlash: () => true }))
vi.mock('~/utils/env-sensor-flash', () => ({ confirmEnvFlash: confirmFlash, latestEnvVersion: () => latest() }))
const usb = { enabled: ref(false), mac: ref<string | null>(null), error: ref(null), reported: ref(0), hasToken: ref(true), flashing: ref<number | null>(null), connect: vi.fn(), disconnect: vi.fn(), scanWifi: vi.fn(), sendWifi: vi.fn(), register: vi.fn(), flash: vi.fn() }
mockNuxtImport('useEnvSensorSerial', () => () => usb)
const DEVICE = {
  id: '0123456789ab', name: '釧路', version: '0.1.0', update: null, ota_offers: 0, ota_percent: null, ota_error: null, last_seen_at: 1, wifi_ssid: null, wifi_state: null, wifi_at: null,
  recorded_at: null, temperature_c: 19.12, humidity_pct: 0, pressure_hpa: null, sensor_id: null, calibrated_at: null,
}
afterEach(() => {
  vi.clearAllMocks()
  usb.mac.value = null
})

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
    expect(usb.sendWifi).not.toHaveBeenCalled()
    expect(w.find('form').exists()).toBe(false)
    expect(w.get('[data-testid=env-sensor-wifi-state]').text()).toContain('渡すのを待っています')
    w.unmount()
  })

  it('★ この画面だけで済む: つなぐと入力が開き、送るとその場で端末に渡り、結果が出たら読み直す', async () => {
    list.mockResolvedValue([DEVICE])
    save.mockResolvedValueOnce(7)
    usb.scanWifi.mockRejectedValueOnce(new Error('古い')).mockResolvedValueOnce([{ ssid: 'AP', rssi: -50, auth: true }, { ssid: 'free', rssi: -80, auth: false }])
    const w = await mountSuspended(EnvSensorManager)
    await flushPromises()
    await w.get('[data-testid=env-sensor-connect]').trigger('click')
    expect(usb.connect).toHaveBeenCalled()
    usb.mac.value = DEVICE.id
    await flushPromises()
    expect(w.text()).toContain('この PC につながっています')
    // つなぐと自動で探す。だめなら理由を出し、探し直せる
    expect(w.get('[data-testid=env-sensor-scan-error]').text()).toBe('古い')
    await w.get('[data-testid=env-sensor-rescan]').trigger('click')
    await flushPromises()
    const found = w.findAll('[data-testid=env-sensor-network]')
    expect(found.map(b => b.text().replace(/\s+/g, ' '))).toEqual(['AP 強い', 'free 弱い・鍵なし'])
    await found[0]!.trigger('click')
    expect((w.get('[data-testid=env-sensor-ssid]').element as HTMLInputElement).value).toBe('AP')
    await w.get('[data-testid=env-sensor-password]').setValue('secret123')
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(usb.sendWifi).toHaveBeenCalledWith({ rev: 7, wifi: { ssid: 'AP', password: 'secret123' } })
    list.mockResolvedValue([{ ...DEVICE, wifi_ssid: 'AP', wifi_state: 'ok', wifi_at: 1 }])
    usb.reported.value++
    await flushPromises()
    expect(w.get('[data-testid=env-sensor-wifi-state]').text()).toContain('切り替わりました')
    usb.mac.value = 'ffffffffffff'
    await flushPromises()
    // 登録の無い端末は、その場で名前を付けて登録する
    await w.get('[data-testid=env-sensor-name]').setValue('帯広')
    await w.get('[data-testid=env-sensor-register]').trigger('submit')
    await flushPromises()
    expect(usb.register).toHaveBeenCalledWith('帯広')
    w.unmount()
  })

  it('名前を変えられる。失敗したら入力を残して理由を出し、やめれば元のまま', async () => {
    list.mockResolvedValueOnce([DEVICE]).mockResolvedValue([{ ...DEVICE, name: '帯広' }])
    const w = await mountSuspended(EnvSensorManager)
    await flushPromises()
    await w.get('[data-testid=env-sensor-rename]').trigger('click')
    await w.get('[data-testid=env-sensor-rename-cancel]').trigger('click')
    expect(w.find('[data-testid=env-sensor-rename-form]').exists()).toBe(false)
    await w.get('[data-testid=env-sensor-rename]').trigger('click')
    const input = () => w.get('[data-testid=env-sensor-rename-input]').element as HTMLInputElement
    expect(input().value).toBe('釧路')
    await w.get('[data-testid=env-sensor-rename-input]').setValue('帯広')
    renameOne.mockRejectedValueOnce(new Error('だめ')).mockResolvedValueOnce(undefined)
    await w.get('[data-testid=env-sensor-rename-form]').trigger('submit')
    await flushPromises()
    expect(w.get('[data-testid=env-sensor-manager-error]').text()).toBe('だめ')
    expect(input().value).toBe('帯広')
    await w.get('[data-testid=env-sensor-rename-form]').trigger('submit')
    await flushPromises()
    expect(renameOne).toHaveBeenLastCalledWith(DEVICE.id, '帯広')
    expect(w.find('[data-testid=env-sensor-rename-form]').exists()).toBe(false)
    expect(w.get('[data-testid=env-sensor-row]').text()).toContain('帯広')
    w.unmount()
  })

  it('★ 校正していないセンサーを知らせる。まだ測っていない端末と、校正済みの端末には出さない', async () => {
    list.mockResolvedValue([
      DEVICE,
      { ...DEVICE, id: 'a', recorded_at: 1, sensor_id: 'sht30-0123abcd' },
      { ...DEVICE, id: 'b', recorded_at: 1, sensor_id: 'sht30-0123abce', calibrated_at: 1 },
    ])
    const w = await mountSuspended(EnvSensorManager)
    await flushPromises()
    expect(w.findAll('[data-testid=env-sensor-row]').map(r => r.find('[data-testid=env-sensor-uncalibrated]').exists())).toEqual([false, true, false])
    expect(w.text()).toContain('センサー sht30-0123abcd')
    w.unmount()
  })

  it('書き込み中は % を出し、ボタンを隠す。古い版の端末をつないでいれば、その行からも USB で書ける', async () => {
    latest.mockResolvedValueOnce('0.2.0')
    list.mockResolvedValue([{ ...DEVICE, update: 'sending', ota_offers: 1 }])
    usb.scanWifi.mockResolvedValueOnce([])
    usb.mac.value = DEVICE.id
    const w = await mountSuspended(EnvSensorManager)
    await flushPromises()
    expect(w.get('[data-testid=env-sensor-update-state]').text()).toContain('受け取りました')
    await w.get('[data-testid=env-sensor-flash-row]').trigger('click')
    await w.get('[data-testid=env-sensor-flash]').trigger('click')
    expect(usb.flash.mock.calls).toEqual([[confirmFlash], [confirmFlash]])
    usb.flashing.value = 30
    await flushPromises()
    expect(w.get('[data-testid=env-sensor-state]').text()).toContain('30%')
    expect(w.find('[data-testid=env-sensor-flash]').exists()).toBe(false)
    expect(w.find('[data-testid=env-sensor-flash-row]').exists()).toBe(false)
    usb.flashing.value = null
    w.unmount()
  })

  it('★ 新しい版があれば更新を出し、1 台ずつでも全部でも送れる。更新中・最新・未接続の端末には出さない', async () => {
    latest.mockResolvedValueOnce('0.2.0')
    const row = (id: string, over = {}) => ({ ...DEVICE, id, name: id, ...over })
    list.mockResolvedValue([row('a'), row('b', { update: 'failed', ota_error: 'HTTP 500' }), row('c', { update: 'sending' }), row('d', { version: '0.2.0' }), row('e', { version: null })])
    const w = await mountSuspended(EnvSensorManager)
    await flushPromises()
    const rows = w.findAll('[data-testid=env-sensor-row]')
    expect(rows.map(r => r.find('[data-testid=env-sensor-update]').exists())).toEqual([true, true, false, false, false])
    expect(rows[1]!.text()).toMatch(/前の版のまま[^]*HTTP 500/)
    expect(rows[2]!.text()).toContain('待っています')
    expect(rows[3]!.text()).toContain('最新')
    await rows[1]!.get('[data-testid=env-sensor-update]').trigger('click')
    await flushPromises()
    expect(updateOne.mock.calls).toEqual([['b']])
    await w.get('[data-testid=env-sensor-update-all]').trigger('click')
    await flushPromises()
    expect(updateOne.mock.calls).toEqual([['b'], ['a'], ['b']])
    updateOne.mockRejectedValueOnce(new Error('502'))
    await rows[0]!.get('[data-testid=env-sensor-update]').trigger('click')
    await flushPromises()
    expect(w.get('[data-testid=env-sensor-manager-error]').text()).toBe('502')
    w.unmount()
  })

  it('★ 更新中は % を出し、短い間隔で読み直す', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    list.mockResolvedValueOnce([{ ...DEVICE, update: 'sending', ota_percent: 42 }]).mockResolvedValue([DEVICE])
    const w = await mountSuspended(EnvSensorManager)
    await flushPromises()
    expect(w.get('[data-testid=env-sensor-update-state]').text()).toContain('42%')
    expect(w.get('[data-testid=env-sensor-update-progress]').attributes('value')).toBe('42')
    await vi.advanceTimersByTimeAsync(5_000)
    await flushPromises()
    expect(list).toHaveBeenCalledTimes(2)
    expect(w.find('[data-testid=env-sensor-update-state]').exists()).toBe(false)
    // 終わったら元の間隔
    await vi.advanceTimersByTimeAsync(29_000)
    expect(list).toHaveBeenCalledTimes(2)
    w.unmount()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(list).toHaveBeenCalledTimes(2)
    vi.useRealTimers()
  })

  it('つないだままファームが新しくなったら、Wi-Fi を探し直す', async () => {
    list.mockResolvedValueOnce([DEVICE]).mockResolvedValue([{ ...DEVICE, version: '0.2.0' }])
    usb.scanWifi.mockRejectedValueOnce(new Error('古い')).mockResolvedValueOnce([{ ssid: 'AP', rssi: -50, auth: true }])
    usb.mac.value = DEVICE.id
    const w = await mountSuspended(EnvSensorManager)
    await flushPromises()
    expect(w.find('[data-testid=env-sensor-scan-error]').exists()).toBe(true)
    usb.reported.value++
    await flushPromises()
    expect(w.find('[data-testid=env-sensor-scan-error]').exists()).toBe(false)
    expect(w.findAll('[data-testid=env-sensor-network]')).toHaveLength(1)
    w.unmount()
  })

  it('配布中の版が取れなければ、更新は出さない', async () => {
    latest.mockRejectedValueOnce(new Error('offline'))
    list.mockResolvedValue([DEVICE])
    const w = await mountSuspended(EnvSensorManager)
    await flushPromises()
    expect(w.find('[data-testid=env-sensor-update]').exists()).toBe(false)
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
