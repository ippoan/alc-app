// 端末の管理の 1 台分の行 (DeviceRow) と、全部の端末に送る試し (Refs ippoan/alc-app#1340)
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import DeviceRegistrationManager from '~/components/DeviceRegistrationManager.vue'
import CallScheduleSettings from '~/components/CallScheduleSettings.vue'

const api = vi.hoisted(() => ({
  listDevices: vi.fn(),
  listPendingDeviceRegistrations: vi.fn(async () => []),
  listSeatAlarmDeliveries: vi.fn(async () => []),
  updateDeviceCallSettings: vi.fn(),
  testFcmNotification: vi.fn(),
  testFcmAll: vi.fn(),
  triggerUpdate: vi.fn(),
  authorizeRepair: vi.fn(),
  disableDevice: vi.fn(),
  enableDevice: vi.fn(),
  deleteDevice: vi.fn(),
}))
vi.mock('~/utils/api', async importOriginal => ({ ...(await importOriginal<typeof import('~/utils/api')>()), ...api }))
vi.mock('qrcode', () => ({ default: { toDataURL: vi.fn(async () => 'data:image/png;base64,') } }))
mockNuxtImport('useAuth', () => () => ({ user: ref(null), accessToken }))
mockNuxtImport('useDeviceToken', () => () => ({ hasKioskCredential: ref(false), setupAsKiosk: vi.fn() }))
mockNuxtImport('useRuntimeConfig', original => (...args: Parameters<typeof original>) => {
  const config = original(...args)
  return { ...config, public: { ...config.public, signalingUrl: 'https://signaling.test/' } }
})

const accessToken = ref<string | null>('jwt')
const SCHEDULE = { enabled: true, startHour: 8, startMin: 0, endHour: 17, endMin: 0, days: [1, 2] }
const device = (over: Record<string, unknown> = {}) => ({
  id: 'd1', device_name: '携帯 1', device_type: 'android', status: 'active', call_enabled: true,
  call_schedule: SCHEDULE, fcm_token: 'tok', always_on: false, is_dev_device: false, is_device_owner: false,
  re_pair_count: 0, created_at: '2026-12-29T16:00:00Z', updated_at: '2026-12-30', seat_alarm_enabled: false,
  app_version_name: '1.2.3', ...over,
})

/** signaling の応答。path の頭で選ぶ */
let signaling: Record<string, { status?: number; body?: unknown }>
const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
  const hit = Object.entries(signaling).find(([path]) => url.startsWith(`https://signaling.test${path}`))?.[1]
  const status = hit ? hit.status ?? 200 : 500
  return { status, ok: status < 400, json: async () => hit?.body ?? {} }
})
const sent = (path: string) => fetchMock.mock.calls.filter(([url]) => url.startsWith(`https://signaling.test${path}`))

async function mountWith(...devices: ReturnType<typeof device>[]) {
  api.listDevices.mockResolvedValue(devices)
  const wrapper = await mountSuspended(DeviceRegistrationManager)
  await flushPromises()
  const get = (id: string) => wrapper.find(`[data-testid="${id}"]`)
  const click = async (id: string) => {
    await get(id).trigger('click')
    await flushPromises()
  }
  return { wrapper, get, click, row: () => get('device-row').text() }
}

const confirmMock = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  accessToken.value = 'jwt'
  for (const f of [api.updateDeviceCallSettings, api.authorizeRepair, api.disableDevice, api.enableDevice, api.deleteDevice]) f.mockResolvedValue(undefined)
  signaling = { '/watchers': { body: { count: 0, watchers: [] } }, '/device-schedule/': {} }
  confirmMock.mockReturnValue(true)
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('confirm', confirmMock)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('DeviceRow — 見えるもの', () => {
  it('★ 閉じている間は、名前・通知・版・2 つの設定だけを出す', async () => {
    const { get, row } = await mountWith(device({ is_dev_device: true, is_device_owner: true, phone_number: '090-0000-0000' }))
    for (const s of ['携帯 1', '通知: 届く', 'v1.2.3', '開発者', 'owner', 'IT点呼の呼び出しを受ける', '席の警報を受ける']) expect(row()).toContain(s)
    for (const s of ['常時起動', '削除', '無効化', '090', 'FCM', 'WS']) expect(row()).not.toContain(s)
    expect(get('device-more-panel').exists()).toBe(false)
  })

  it('通知の宛先が無ければ「届かない」', async () => {
    expect((await mountWith(device({ fcm_token: null }))).get('device-notify').text()).toBe('通知: 届かない')
  })

  it('★「その他」を開くと操作と詳しい情報 (日本時間) が出て、もう一度押すと閉じる', async () => {
    signaling['/watchers'] = { body: { count: 1, watchers: [{ deviceId: 'd1' }] } }
    const { get, click } = await mountWith(device({
      phone_number: '090-0000-0000', last_login_employee_name: '山田', last_login_employee_role: ['manager'],
      re_pair_count: 2, last_re_pair_at: '2026-12-29T16:30:00Z',
    }))
    await click('device-more')
    const text = get('device-more-panel').text()
    for (const s of ['常時起動', 'アプリを更新', '再認証を許可', '無効化', '削除', '開いている', '090-0000-0000', '2026-12-30', '山田 (管理者)', '2 回 (最後は 2026-12-30 01:30)']) expect(text).toContain(s)
    await click('device-more')
    expect(get('device-more-panel').exists()).toBe(false)
  })

  it('通知の宛先が無い端末には「アプリを更新」を出さない', async () => {
    const { get, click } = await mountWith(device({ fcm_token: null }))
    await click('device-more')
    expect(get('device-update').exists()).toBe(false)
    expect(get('device-more-panel').text()).toContain('開いていない')
  })

  it('★ アプリを開いているかを聞けなければ、「開いていない」と言わない', async () => {
    signaling['/watchers'] = { status: 401 }
    const { get, click } = await mountWith(device())
    expect(sent('/watchers')).toEqual([['https://signaling.test/watchers?token=jwt']])
    await click('device-more')
    expect(get('device-more-panel').text()).not.toMatch(/アプリ\s*開いて/)
  })

  it('ログインの無い席では、鍵を付けずに聞く', async () => {
    accessToken.value = null
    await mountWith(device())
    expect(sent('/watchers')).toEqual([['https://signaling.test/watchers']])
  })
})

describe('DeviceRow — スイッチ', () => {
  it('★ 呼び出し: 今の時間帯を一緒に送り、signaling にも合わせ、結果を出す', async () => {
    const { get, click, row } = await mountWith(device())
    expect(get('call-toggle').attributes('aria-checked')).toBe('true')
    api.listDevices.mockResolvedValue([device({ call_enabled: false })])
    await click('call-toggle')
    expect(api.updateDeviceCallSettings.mock.calls).toEqual([['d1', false, { ...SCHEDULE, enabled: false }]])
    const [[url, init]] = sent('/device-schedule/') as [[string, RequestInit]]
    expect([url, init.method, JSON.parse(init.body as string)]).toEqual([
      'https://signaling.test/device-schedule/d1?token=jwt', 'PUT', { ...SCHEDULE, enabled: false }])
    expect(get('call-toggle').text()).toBe('オフ')
    expect(get('call-toggle').attributes('aria-checked')).toBe('false')
    expect(row()).toContain('オフにしました。IT点呼の呼び出しでは鳴りません')
  })

  it('時間帯が無ければ signaling の写しを消す。signaling に届かなくても設定は変わる', async () => {
    const { click, row } = await mountWith(device({ call_enabled: false, call_schedule: null }))
    fetchMock.mockRejectedValueOnce(new Error('offline'))
    await click('call-toggle')
    expect(sent('/device-schedule/')[0]![1]!.method).toBe('DELETE')
    expect(row()).toContain('オンにしました。IT点呼の呼び出しで鳴ります')
  })

  it('★ 保存を待つ間は新しい値を出してほかの操作を止め、失敗したら元に戻す', async () => {
    let fail!: (e: Error) => void
    api.updateDeviceCallSettings.mockReturnValue(new Promise((_, reject) => { fail = reject }))
    const { get, click, row } = await mountWith(device())
    await click('call-toggle')
    expect(get('call-toggle').text()).toBe('オフ')
    expect(get('seat-alarm-toggle').attributes('disabled')).toBeDefined()
    fail(new Error('500'))
    await flushPromises()
    expect(get('call-toggle').text()).toBe('オン')
    expect(row()).toContain('変えられませんでした。元の設定のままです')
    expect(api.listDevices).toHaveBeenCalledTimes(1)
  })

  it('★ 一覧の読み直しが失敗しても、保存できた値を出したままにする', async () => {
    const { get, click } = await mountWith(device())
    api.listDevices.mockRejectedValue(new Error('500'))
    await click('call-toggle')
    expect(get('call-toggle').text()).toBe('オフ')
  })

  it('★ 先に始めた古い読み直しが後から返っても、新しい値を戻さない', async () => {
    const { get, click } = await mountWith(device())
    const replies: ((d: unknown[]) => void)[] = []
    api.listDevices.mockImplementation(() => new Promise((resolve) => { replies.push(resolve) }))
    await click('call-toggle')
    await click('seat-alarm-toggle')
    // 2 回目は、1 回目で変えた値を一緒に送る
    expect(api.updateDeviceCallSettings.mock.calls[1]).toEqual(['d1', false, { ...SCHEDULE, enabled: false }, undefined, undefined, true])
    replies[1]!([device({ call_enabled: false, seat_alarm_enabled: true })])
    replies[0]!([device({ call_enabled: false })])
    await flushPromises()
    expect([get('call-toggle').text(), get('seat-alarm-toggle').text()]).toEqual(['オフ', 'オン'])
  })

  it('常時起動は「その他」から。開いたまま結果が出る', async () => {
    const { get, click } = await mountWith(device())
    await click('device-more')
    await click('always-on-toggle')
    expect(api.updateDeviceCallSettings.mock.calls).toEqual([['d1', true, SCHEDULE, true]])
    expect(get('device-more-panel').text()).toContain('常時起動をオンにしました')
  })
})

describe('DeviceRow — 受ける時間帯', () => {
  it('★ 開いて直して保存する', async () => {
    const { wrapper, get, click, row } = await mountWith(device())
    await click('call-schedule')
    const next = { ...SCHEDULE, endHour: 20 }
    wrapper.findComponent(CallScheduleSettings).vm.$emit('update:modelValue', next)
    await click('call-schedule-save')
    expect(api.updateDeviceCallSettings.mock.calls).toEqual([['d1', true, next]])
    expect(JSON.parse(sent('/device-schedule/')[0]![1]!.body as string)).toEqual({ ...next, enabled: true })
    expect(row()).toContain('時間帯を保存しました')
    await click('call-schedule')
    expect(get('call-schedule-save').exists()).toBe(false)
  })

  it.each([true, false])('★ 時間帯を初めて保存しても、enabled は入切と同じ (%s)', async (on) => {
    const { click } = await mountWith(device({ call_enabled: on, call_schedule: null }))
    await click('call-schedule')
    await click('call-schedule-save')
    const saved = { enabled: on, startHour: 8, startMin: 0, endHour: 17, endMin: 0, days: [1, 2, 3, 4, 5] }
    expect(api.updateDeviceCallSettings.mock.calls).toEqual([['d1', on, saved]])
    expect(JSON.parse(sent('/device-schedule/')[0]![1]!.body as string)).toEqual(saved)
  })

  it('★ enabled が false のまま残っている端末は、オフ→オンと入れ直すと true になる', async () => {
    const { click } = await mountWith(device({ call_schedule: { ...SCHEDULE, enabled: false } }))
    api.listDevices.mockRejectedValue(new Error('500'))
    await click('call-toggle')
    await click('call-toggle')
    expect(api.updateDeviceCallSettings.mock.calls.at(-1)).toEqual(['d1', true, SCHEDULE])
  })

  it('消す。まだ無い端末では「消す」を出さない', async () => {
    const { get, click, row } = await mountWith(device())
    await click('call-schedule')
    api.listDevices.mockResolvedValue([device({ call_schedule: null })])
    await click('call-schedule-delete')
    expect(api.updateDeviceCallSettings.mock.calls).toEqual([['d1', true, null]])
    expect(sent('/device-schedule/')[0]![1]!.method).toBe('DELETE')
    expect(row()).toContain('時間帯を消しました')
    await click('call-schedule')
    expect(get('call-schedule-save').exists()).toBe(true)
    expect(get('call-schedule-delete').exists()).toBe(false)
  })
})

describe('DeviceRow — 呼び出しを試す', () => {
  it.each([
    [{ call_schedule: null }, '呼び出しを送りました'],
    [{}, '試しは、受ける時間帯の外でも鳴ります'],
    [{ call_enabled: false }, '今はオフなので、本当の呼び出しでは鳴りません'],
  ])('★ 宛先が在れば通知で送る: %o', async (over, text) => {
    api.testFcmNotification.mockResolvedValue({ success: true })
    const { click, row } = await mountWith(device(over))
    await click('call-test')
    expect(api.testFcmNotification.mock.calls).toEqual([['d1']])
    expect(sent('/test-call')).toHaveLength(0)
    expect(row()).toContain(text)
  })

  it('通知を送れなければ、内部の言葉を出さずに知らせる', async () => {
    api.testFcmNotification.mockResolvedValue({ success: false, error: 'UNREGISTERED' })
    const { click, row } = await mountWith(device())
    await click('call-test')
    expect(row()).toContain('呼び出しを送れませんでした')
    expect(row()).not.toContain('UNREGISTERED')
  })

  it.each([
    [{ body: { ok: true, sent: 1, blocked: false } }, '呼び出しを送りました'],
    [{ body: { ok: true, blocked: true, reason: '日曜日はスケジュール外です' } }, '鳴らしませんでした (日曜日はスケジュール外です)'],
    [{ body: { ok: true, blocked: true } }, '受けない設定なので鳴らしませんでした'],
    [{ status: 404 }, '端末でアプリを開いていないので、届きませんでした'],
    [{ status: 500 }, '呼び出しを送れませんでした'],
  ])('★ 宛先が無ければ、アプリを開いている端末への接続で送る: %o', async (reply, text) => {
    signaling['/test-call/d1'] = reply
    const { click, row } = await mountWith(device({ fcm_token: null }))
    await click('call-test')
    expect(sent('/test-call')).toEqual([['https://signaling.test/test-call/d1?token=jwt', { method: 'POST' }]])
    expect(api.testFcmNotification).not.toHaveBeenCalled()
    expect(row()).toContain(text)
  })
})

describe('DeviceRow — その他の操作', () => {
  async function open(over: Record<string, unknown> = {}) {
    const m = await mountWith(device(over))
    await m.click('device-more')
    return m
  }

  it.each([
    [{ success: true }, '更新の合図を送りました'],
    [{ success: true, error: 'already up-to-date' }, 'アプリは最新です'],
    [{ success: false, error: 'UNREGISTERED' }, '更新の合図を送れませんでした'],
  ])('アプリを更新: %o', async (r, text) => {
    api.triggerUpdate.mockResolvedValue({ results: [r] })
    const { click, row } = await open()
    await click('device-update')
    expect(api.triggerUpdate.mock.calls).toEqual([[{ device_ids: ['d1'] }]])
    expect(row()).toContain(text)
    expect(row()).not.toContain('UNREGISTERED')
  })

  it('再認証を許可すると、残りの分を出す', async () => {
    const { get, click } = await open()
    api.listDevices.mockResolvedValue([device({ re_pair_authorized_until: new Date(Date.now() + 14.5 * 60000).toISOString() })])
    await click('device-repair')
    expect(api.authorizeRepair.mock.calls).toEqual([['d1']])
    expect(get('device-repair').text()).toBe('再認証を許可中 (残り 15 分)')
  })

  it('無効化・有効化', async () => {
    const { get, click, row } = await open()
    api.listDevices.mockResolvedValue([device({ status: 'disabled' })])
    await click('device-status')
    expect(api.disableDevice.mock.calls).toEqual([['d1']])
    expect(get('device-status').text()).toBe('有効化')
    expect(row()).toContain('無効にしました')
    expect(get('device-repair').exists()).toBe(false)
    await click('device-status')
    expect(api.enableDevice.mock.calls).toEqual([['d1']])
  })

  it('★ 削除は確認してから。断れば何もしない', async () => {
    const { get, click, row } = await open()
    confirmMock.mockReturnValueOnce(false)
    await click('device-delete')
    expect(api.deleteDevice).not.toHaveBeenCalled()
    api.deleteDevice.mockRejectedValueOnce(new Error('500'))
    await click('device-delete')
    expect(row()).toContain('削除できませんでした')
    api.listDevices.mockResolvedValue([])
    await click('device-delete')
    expect(api.deleteDevice).toHaveBeenLastCalledWith('d1')
    expect(get('device-row').exists()).toBe(false)
  })
})

describe('すべての端末の呼び出しを試す', () => {
  it('★ 一覧の下に出し、確認を断れば何も送らない', async () => {
    const { wrapper, click } = await mountWith(device())
    const html = wrapper.html()
    expect(html.indexOf('call-test-all')).toBeGreaterThan(html.indexOf('device-row'))
    confirmMock.mockReturnValue(false)
    await click('call-test-all-push')
    await click('call-test-all-open')
    expect(confirmMock).toHaveBeenCalledTimes(2)
    expect(api.testFcmAll).not.toHaveBeenCalled()
    expect(sent('/test-call-all')).toHaveLength(0)
  })

  it('確認したら送り、端末ごとの結果を出す', async () => {
    api.testFcmAll.mockResolvedValue({ results: [
      { device_id: 'd1', device_name: '携帯 1', success: true }, { device_id: 'd2', device_name: '携帯 2', success: false, error: 'UNREGISTERED' }] })
    signaling['/test-call-all'] = { body: { ok: true, results: [{ device_id: 'd1', sent: false, blocked: true, reason: '着信OFFです' }] } }
    const { get, click } = await mountWith(device())
    await click('call-test-all-push')
    const push = get('call-test-all').text()
    expect(push).toMatch(/携帯 1:\s*送りました/)
    expect(push).toMatch(/携帯 2:\s*送れませんでした/)
    expect(push).not.toContain('UNREGISTERED')
    await click('call-test-all-open')
    expect(sent('/test-call-all')).toEqual([['https://signaling.test/test-call-all?token=jwt', { method: 'POST' }]])
    expect(get('call-test-all').text()).toMatch(/携帯 1:\s*着信OFFです/)
  })

  it('送れなければ、ボタンのそばに出す', async () => {
    api.testFcmAll.mockRejectedValue(new Error('500'))
    const { get, click } = await mountWith(device())
    for (const id of ['call-test-all-push', 'call-test-all-open']) {
      await click(id)
      expect(get('call-test-all').text()).toContain('呼び出しを送れませんでした')
    }
  })
})
