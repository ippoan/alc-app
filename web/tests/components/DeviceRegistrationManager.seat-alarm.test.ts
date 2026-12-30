// 端末の管理の「席の警報」(Refs ippoan/alc-app#1340): 携帯ごとの入切・試し・鳴っている警報を止める
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import DeviceRegistrationManager from '~/components/DeviceRegistrationManager.vue'

const api = vi.hoisted(() => ({
  listDevices: vi.fn(),
  listPendingDeviceRegistrations: vi.fn(async () => []),
  updateDeviceCallSettings: vi.fn(),
  testSeatAlarm: vi.fn(),
  stopSeatAlarms: vi.fn(),
  listSeatAlarmDeliveries: vi.fn(),
}))
vi.mock('~/utils/api', async importOriginal => ({ ...(await importOriginal<typeof import('~/utils/api')>()), ...api }))
vi.mock('qrcode', () => ({ default: { toDataURL: vi.fn(async () => 'data:image/png;base64,') } }))
mockNuxtImport('useAuth', () => () => ({ user: ref(null), accessToken: ref('jwt') }))
mockNuxtImport('useDeviceToken', () => () => ({ hasKioskCredential: ref(false), setupAsKiosk: vi.fn() }))

const SCHEDULE = { enabled: true, startHour: 8, startMin: 0, endHour: 17, endMin: 0, days: [1, 2] }
const device = (over: Record<string, unknown>) => ({
  id: 'd1', device_name: '携帯 1', device_type: 'android', status: 'active', call_enabled: true,
  call_schedule: SCHEDULE, fcm_token: 'tok', always_on: false, is_dev_device: false, is_device_owner: false,
  re_pair_count: 0, created_at: '2026-12-30', updated_at: '2026-12-30', seat_alarm_enabled: false, ...over,
})

async function mountWith(...devices: ReturnType<typeof device>[]) {
  api.listDevices.mockResolvedValue(devices)
  const wrapper = await mountSuspended(DeviceRegistrationManager)
  await flushPromises()
  const click = async (id: string) => {
    await wrapper.find(`[data-testid="${id}"]`).trigger('click')
    await flushPromises()
  }
  return { wrapper, click }
}

describe('DeviceRegistrationManager — 席の警報', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.updateDeviceCallSettings.mockResolvedValue(undefined)
    api.listSeatAlarmDeliveries.mockResolvedValue([])
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => ({}) })))
  })

  it.each([[false, 'オフ'], [undefined, 'オフ'], [true, 'オン']])(
    '★ 入切 (今 %s) は、着信の設定をそのまま一緒に送って読み直す', async (now, label) => {
      const { wrapper, click } = await mountWith(device({ seat_alarm_enabled: now }))
      expect(wrapper.text()).toContain('席の警報を受ける')
      expect(wrapper.find('[data-testid="seat-alarm-toggle"]').text()).toBe(label)
      await click('seat-alarm-toggle')
      expect(api.updateDeviceCallSettings.mock.calls).toEqual([['d1', true, SCHEDULE, undefined, undefined, !now]])
      expect(api.listDevices).toHaveBeenCalledTimes(2)
    })

  it('入切に失敗したら知らせる', async () => {
    api.updateDeviceCallSettings.mockRejectedValue('x')
    const { wrapper, click } = await mountWith(device({}))
    await click('seat-alarm-toggle')
    expect(wrapper.text()).toContain('変えられませんでした。元の設定のままです')
    expect(wrapper.find('[data-testid="seat-alarm-toggle"]').text()).toBe('オフ')
  })

  it('★ 通知の届かない端末では押せず、理由を出す。オンのまま届かなくなった端末はオフにだけできる', async () => {
    const off = await mountWith(device({ fcm_token: null }))
    expect(off.wrapper.find('[data-testid="seat-alarm-toggle"]').attributes('disabled')).toBeDefined()
    expect(off.wrapper.find('[data-testid="seat-alarm-test"]').attributes('disabled')).toBeDefined()
    expect(off.wrapper.text()).toContain('通知が届かない端末では使えません')
    const on = await mountWith(device({ fcm_token: null, seat_alarm_enabled: true }))
    expect(on.wrapper.find('[data-testid="seat-alarm-toggle"]').attributes('disabled')).toBeUndefined()
    expect(on.wrapper.find('[data-testid="seat-alarm-test"]').attributes('disabled')).toBeDefined()
    await on.click('seat-alarm-toggle')
    expect(api.updateDeviceCallSettings.mock.calls).toEqual([['d1', true, SCHEDULE, undefined, undefined, false]])
  })

  it.each([
    [() => api.testSeatAlarm.mockResolvedValue({ success: true }), '警報を送りました'],
    [() => api.testSeatAlarm.mockResolvedValue({ success: false, error: 'UNREGISTERED' }), '警報を送れませんでした'],
    [() => api.testSeatAlarm.mockRejectedValue(new Error('500')), '送れませんでした。もう一度押してください'],
  ])('警報を試すと、その 1 台にだけ送って結果を出す (%#)', async (reply, text) => {
    reply()
    const { wrapper, click } = await mountWith(device({}), device({ id: 'd2' }))
    await click('seat-alarm-test')
    expect(api.testSeatAlarm.mock.calls).toEqual([['d1']])
    expect(wrapper.text()).toContain(text)
    expect(wrapper.text()).not.toContain('UNREGISTERED')
    expect(wrapper.find('[data-testid="seat-alarm-test"]').attributes('disabled')).toBeUndefined()
  })

  it.each([
    [{ sent: 2, errors: 0 }, '止める合図を送りました'],
    [{ sent: 1, errors: 1 }, '1 台に送れませんでした。鳴っている携帯で「止める」を押してください'],
    [{ sent: 0, errors: 0 }, '送れる携帯がありません'],
  ])('★ 鳴っている警報を止める: %o', async (reply, text) => {
    api.stopSeatAlarms.mockResolvedValue(reply)
    const { wrapper, click } = await mountWith(device({}))
    await click('seat-alarm-stop')
    expect(api.stopSeatAlarms).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain(text)
  })

  describe('警報と呼び出しの記録', () => {
    const delivery = (over: Record<string, unknown>) => ({
      id: 'r1', device_id: 'd1234567890', device_name: '携帯 1', seat_id: 'seat', label: '本社', action: 'start',
      sent_at: '2026-12-30T15:00:00.000Z', sent_ok: true, received_at: null, stopped_at: null, ...over,
    })
    async function rows(...list: ReturnType<typeof delivery>[]) {
      api.listSeatAlarmDeliveries.mockResolvedValue(list)
      const { wrapper } = await mountWith()
      return wrapper.findAll('[data-testid="seat-alarm-deliveries"] tbody tr').map(r => r.findAll('td').map(c => c.text()))
    }

    it('★ 送った・届いた・止めた時刻を日本時間で、かかった秒も出す', async () => {
      expect(await rows(delivery({ received_at: '2026-12-30T15:00:02.340Z', stopped_at: '2026-12-30T15:01:00Z' }))).toEqual([
        ['2026-12-31 00:00:00', '携帯 1', '本社', '警報の始まり', '2026-12-31 00:00:02', '2.3 秒', '—', '2026-12-31 00:01:00'],
      ])
    })

    it('★ 届いていなければ「未着」。停止・試し・全部止める・名前の無い携帯も出す', async () => {
      expect(await rows(
        delivery({}),
        delivery({ id: 'r2', sent_ok: false, seat_id: 'test', label: null, device_name: null }),
        delivery({ id: 'r3', action: 'stop', seat_id: '*', label: null, received_at: '2026-12-30T14:59:59.900Z' }),
      )).toEqual([
        ['2026-12-31 00:00:00', '携帯 1', '本社', '警報の始まり', '未着', '—', '—', '—'],
        ['2026-12-31 00:00:00', 'd1234567', '警報の試し', '警報の始まり', '未着 (送れませんでした)', '—', '—', '—'],
        ['2026-12-31 00:00:00', '携帯 1', 'すべて', '警報の停止', '2026-12-30 23:59:59', '0.0 秒', '—', '—'],
      ])
    })

    const call = (over: Record<string, unknown>) =>
      delivery({ kind: 'call', seat_id: 'room-secret', label: 'IT点呼の呼び出し', result: null, ...over })

    it.each([
      ['answered', '出た'], ['answered_elsewhere', 'ほかの端末が出た'], ['rejected', '拒否'],
      ['missed', '不在'], ['gone', '相手が切った'], [null, '結果なし'],
    ])('★ 呼び出しの結果 %s は「%s」', async (result, text) => {
      expect(await rows(call({ result, received_at: '2026-12-30T15:00:01Z', stopped_at: '2026-12-30T15:00:09Z' }))).toEqual([
        ['2026-12-31 00:00:00', '携帯 1', '—', '呼び出し', '2026-12-31 00:00:01', '1.0 秒', text, '2026-12-31 00:00:09'],
      ])
    })

    it('★ 届いた知らせの無い呼び出しは灰色の「知らせなし」。警報は赤い「未着」のまま。部屋の ID は出さない', async () => {
      api.listSeatAlarmDeliveries.mockResolvedValue([
        call({ label: null }),
        call({ id: 'r2', seat_id: 'test', sent_ok: false }),
        delivery({ id: 'r3', kind: 'seat_alarm', result: null }),
      ])
      const { wrapper } = await mountWith()
      const box = wrapper.get('[data-testid="seat-alarm-deliveries"]')
      const cells = box.findAll('tbody tr').map(r => r.findAll('td'))
      expect(cells.map(c => [c[3]!.text(), c[4]!.text(), c[6]!.text()])).toEqual([
        ['呼び出し', '知らせなし', '結果なし'],
        ['呼び出しの試し', '知らせなし (送れませんでした)', '結果なし'],
        ['警報の始まり', '未着', '—'],
      ])
      expect(cells.map(c => c[4]!.classes().filter(x => x.startsWith('text-')))).toEqual([['text-gray-400'], ['text-gray-400'], ['text-red-600']])
      expect(box.text()).toContain('呼び出しの記録は、アプリ 1.4.39 から残ります')
      expect(box.text()).not.toContain('room-secret')
    })

    it('★ 開いたときに 1 回だけ読み、試した後も自動では読み直さない。「読み直す」で読む', async () => {
      api.testSeatAlarm.mockResolvedValue({ success: true })
      const { wrapper, click } = await mountWith(device({}))
      expect(wrapper.text()).toContain('記録なし')
      await click('seat-alarm-test')
      expect(api.listSeatAlarmDeliveries).toHaveBeenCalledTimes(1)
      api.listSeatAlarmDeliveries.mockRejectedValueOnce(new Error('500'))
      await click('seat-alarm-reload')
      expect(wrapper.text()).toContain('記録を読めませんでした')
      api.listSeatAlarmDeliveries.mockResolvedValue([delivery({})])
      await click('seat-alarm-reload')
      expect(wrapper.text()).not.toContain('記録を読めませんでした')
      expect(wrapper.findAll('[data-testid="seat-alarm-deliveries"] tbody tr')).toHaveLength(1)
    })
  })
})
