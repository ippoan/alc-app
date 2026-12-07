// 管理者の画面のタブ「端末の指静脈」(Refs ippoan/alc-app#436)。
// 開いたら一覧を引き、全キオスクへ合図を出す。`vein_list_updated` の合図で引き直す。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import type { VeinFleetDevice } from '~/utils/api'
import VeinFleetManager from '~/components/VeinFleetManager.vue'
import { resetDeviceNames } from '~/composables/useDeviceNames'

const { listVeinFleet, requestVeinFleet, getEmployees, listCamHostKeys, listDeviceLabels, requestVeinStudyCheck, getVeinStudyCheck } = vi.hoisted(() => ({
  requestVeinStudyCheck: vi.fn(),
  getVeinStudyCheck: vi.fn(),
  listCamHostKeys: vi.fn(),
  listDeviceLabels: vi.fn(),
  listVeinFleet: vi.fn(),
  requestVeinFleet: vi.fn(),
  getEmployees: vi.fn(),
}))
vi.mock('~/utils/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/api')>()),
  listVeinFleet,
  requestVeinFleet,
  getEmployees,
  listCamHostKeys,
  listDeviceLabels,
  requestVeinStudyCheck,
  getVeinStudyCheck,
}))

const timecardWatch = vi.hoisted(() => vi.fn())
mockNuxtImport('useTimecardWatch', () => timecardWatch)
const auth = vi.hoisted(() => ({ accessToken: { value: 'admin-jwt' } }))
mockNuxtImport('useAuth', () => () => auth)

const watchHandle = vi.hoisted(() => ({ connect: vi.fn(async () => {}), stop: vi.fn() }))
interface WatchOptions { getToken: () => unknown, onVeinListUpdated: () => void }
const watchOptions = (): WatchOptions => timecardWatch.mock.calls[0]![0] as WatchOptions

function dev(over: Partial<VeinFleetDevice> = {}): VeinFleetDevice {
  return {
    device_id: 'devaaaaa-bbbb',
    label: '事務所',
    entries: [
      { module_id: 12, employee_id: 'e2', approved: false },
      { module_id: 10, employee_id: 'e1', approved: true },
    ],
    module_users: 2,
    module_max: 100,
    reported_at_ms: Date.UTC(2026, 9, 22, 3),
    ...over,
  }
}

async function mountManager() {
  const wrapper = await mountSuspended(VeinFleetManager)
  await flushPromises()
  return wrapper
}

describe('VeinFleetManager', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetDeviceNames()
    // 名前の表は既定で取れない (今の短い表記)
    listCamHostKeys.mockRejectedValue(new Error('403'))
    listDeviceLabels.mockRejectedValue(new Error('403'))
    timecardWatch.mockReturnValue(watchHandle)
    listVeinFleet.mockResolvedValue({ devices: [dev()] })
    requestVeinFleet.mockResolvedValue({ sent: 2 })
    getEmployees.mockResolvedValue([{ id: 'e1', name: '山田' }])
  })

  it('★ 開いたら管理者の token で購読し、一覧を引いて全キオスクへ合図を出す', async () => {
    const wrapper = await mountManager()
    expect(watchHandle.connect).toHaveBeenCalledTimes(1)
    expect(watchOptions().getToken()).toBe('admin-jwt')
    expect(listVeinFleet).toHaveBeenCalledTimes(1)
    expect(requestVeinFleet).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="vein-fleet-notice"]').text()).toBe('問い合わせました (接続 2 本)。返事が来た端末から下に出ます')
  })

  it('端末ごとに ID 順で乗務員と状態を出す。名前が引けない人は id の頭', async () => {
    const wrapper = await mountManager()
    const device = wrapper.find('[data-testid="vein-fleet-device"]')
    expect(device.text()).toContain('事務所')
    expect(device.text()).toContain('2 人 (空き 89 / 91)')
    expect(device.text()).toContain('モジュール 2 人')
    const rows = wrapper.findAll('[data-testid="vein-fleet-row"]').map(r => r.text())
    expect(rows).toEqual(['10山田承認済み不明 覚えを確かめる', '12(名前不明 e2)承認待ち不明 覚えを確かめる'])
    expect(wrapper.find('[data-testid="vein-fleet-mismatch"]').exists()).toBe(false)
  })

  it('ラベルが無い端末は id の頭、空の端末・人数の食い違い・登録人数の無い端末', async () => {
    listVeinFleet.mockResolvedValue({
      devices: [
        dev({ device_id: 'kiosk-123456789', label: null, entries: [], module_users: 3 }),
        dev({ device_id: 'k2', module_users: undefined }),
      ],
    })
    const wrapper = await mountManager()
    const devices = wrapper.findAll('[data-testid="vein-fleet-device"]')
    expect(devices[0]!.text()).toContain('kiosk-12')
    expect(devices[0]!.text()).toContain('まだ誰も入っていません')
    expect(devices[0]!.find('[data-testid="vein-fleet-mismatch"]').exists()).toBe(true)
    expect(devices[1]!.text()).toContain('モジュール -')
    expect(devices[1]!.find('[data-testid="vein-fleet-mismatch"]').exists()).toBe(false)
  })

  it('★ 記録を登録した端末を出し、報告した端末自身で登録した記録には印を付ける', async () => {
    listVeinFleet.mockResolvedValue({
      devices: [dev({
        device_id: 'alarm-0123456789abcdef',
        entries: [
          { module_id: 10, employee_id: 'e1', approved: true, registered_device_id: 'alarm:0123456789abcdef' },
          { module_id: 11, employee_id: 'e2', approved: true, registered_device_id: 'kiosk-123456789' },
        ],
      })],
    })
    const wrapper = await mountManager()
    expect(wrapper.findAll('[data-testid="vein-fleet-registered"]').map(c => c.text())).toEqual([
      'Vein Station 01234567 (この端末)',
      'kiosk-12',
    ])
  })

  it('★ 登録した端末は機体の鍵のラベルで出す (失効は「(失効)」付き)。引けない端末は今の短い表記', async () => {
    listCamHostKeys.mockResolvedValue({ keys: [], names: [
      { device_id: 'alarm:0123456789abcdef', label: '帯広の Vein Station', revoked: false },
      { device_id: 'alarm:fedcba9876543210', label: '旧機', revoked: true },
    ] })
    listVeinFleet.mockResolvedValue({
      devices: [dev({
        device_id: 'alarm-0123456789abcdef',
        entries: [
          { module_id: 10, employee_id: 'e1', approved: true, registered_device_id: 'alarm:0123456789abcdef' },
          { module_id: 11, employee_id: 'e2', approved: true, registered_device_id: 'alarm-fedcba9876543210' },
          { module_id: 12, employee_id: 'e3', approved: true, registered_device_id: 'kiosk-123456789' },
        ],
      })],
    })
    const wrapper = await mountManager()
    expect(wrapper.findAll('[data-testid="vein-fleet-registered"]').map(c => c.text())).toEqual([
      '帯広の Vein Station (この端末)',
      '旧機 (失効)',
      'kiosk-12',
    ])
  })

  it('鍵で端末になった機 (alarm-<指紋>) はラベルが無ければ Vein Station と指紋の頭で出す', async () => {
    listVeinFleet.mockResolvedValue({ devices: [dev({ device_id: 'alarm-0123456789abcdef', label: null })] })
    const wrapper = await mountManager()
    expect(wrapper.find('[data-testid="vein-fleet-device"] h3').text()).toBe('Vein Station 01234567')
  })

  it('★ 見出しは機体の鍵のラベル (alarm- / alarm: どちらの形でも) で出し、横に短い ID を添える (全文はホバー)', async () => {
    listCamHostKeys.mockResolvedValue({ keys: [], names: [
      { device_id: 'alarm:1895d1af00000000', label: '北九州の Vein Station', revoked: false },
      { device_id: 'alarm-0123456789abcdef', label: '帯広の Vein Station', revoked: false },
    ] })
    listVeinFleet.mockResolvedValue({ devices: [
      dev({ device_id: 'alarm-1895d1af00000000', label: null }),
      dev({ device_id: 'alarm:0123456789abcdef', label: null }),
      dev({ device_id: 'alarm-fedcba9876543210', label: null }),
    ] })
    const wrapper = await mountManager()
    const devices = wrapper.findAll('[data-testid="vein-fleet-device"]')
    expect(devices.map(d => d.find('h3').text())).toEqual(['北九州の Vein Station', '帯広の Vein Station', 'Vein Station fedcba98'])
    const id0 = devices[0]!.find('[data-testid="vein-fleet-device-id"]')
    expect(id0.text()).toBe('1895d1af')
    expect(id0.attributes('title')).toBe('alarm-1895d1af00000000')
    expect(devices[1]!.find('[data-testid="vein-fleet-device-id"]').text()).toBe('01234567')
    // 名前が引けない端末は見出しに短い ID が入っているので、重ねて添えない
    expect(devices[2]!.find('[data-testid="vein-fleet-device-id"]').exists()).toBe(false)
  })

  it('登録簿のラベルがある端末は見出しにラベル、横に id の頭を添える', async () => {
    const wrapper = await mountManager()
    const device = wrapper.find('[data-testid="vein-fleet-device"]')
    expect(device.find('h3').text()).toBe('事務所')
    expect(device.find('[data-testid="vein-fleet-device-id"]').text()).toBe('devaaaaa')
  })

  it('端末ごとに最終の記録の版 (いちばん新しい版) を出す。版が無い端末は -、読めない版はそのまま', async () => {
    listVeinFleet.mockResolvedValue({
      devices: [
        dev({ entries: [
          { module_id: 10, employee_id: 'e1', approved: true, version: '2026-10-21T00:00:00Z' },
          { module_id: 11, employee_id: 'e2', approved: true, version: '2026-10-23T01:02:03Z' },
          { module_id: 12, employee_id: 'e3', approved: true },
        ] }),
        dev({ device_id: 'k2' }),
        dev({ device_id: 'k3', entries: [{ module_id: 10, employee_id: 'e1', approved: true, version: 'v-x' }] }),
      ],
    })
    const wrapper = await mountManager()
    const latest = wrapper.findAll('[data-testid="vein-fleet-latest"]').map(e => e.text())
    expect(latest).toEqual([
      `最終の記録の版 ${new Date('2026-10-23T01:02:03Z').toLocaleString('ja-JP')}`,
      '最終の記録の版 -',
      '最終の記録の版 v-x',
    ])
  })

  it('★ 「更新した」の合図で引き直す', async () => {
    const wrapper = await mountManager()
    listVeinFleet.mockResolvedValue({ devices: [] })
    watchOptions().onVeinListUpdated()
    await flushPromises()
    expect(listVeinFleet).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-testid="vein-fleet-empty"]').exists()).toBe(true)
  })

  it('「最新を取る」で合図を出し直す。繋がっている端末が無ければそう出す', async () => {
    const wrapper = await mountManager()
    requestVeinFleet.mockResolvedValue({ sent: 0 })
    await wrapper.find('[data-testid="vein-fleet-request"]').trigger('click')
    await flushPromises()
    expect(requestVeinFleet).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-testid="vein-fleet-notice"]').text()).toContain('いま繋がっている端末がありません')
  })

  it('失敗を出す (名前が引けなくても一覧は出す)', async () => {
    getEmployees.mockRejectedValue(new Error('x'))
    listVeinFleet.mockRejectedValue(new Error('API エラー (403): 指静脈の一覧は管理者のみ見られます'))
    requestVeinFleet.mockRejectedValue(new Error('ログインが必要です'))
    const wrapper = await mountManager()
    expect(wrapper.find('[data-testid="vein-fleet-error"]').text()).toContain('403')
    expect(wrapper.find('[data-testid="vein-fleet-notice"]').text()).toBe('ログインが必要です')

    listVeinFleet.mockRejectedValue('x')
    requestVeinFleet.mockRejectedValue('x')
    await wrapper.find('[data-testid="vein-fleet-request"]').trigger('click')
    watchOptions().onVeinListUpdated()
    await flushPromises()
    expect(wrapper.find('[data-testid="vein-fleet-error"]').text()).toBe('一覧を取得できませんでした')
    expect(wrapper.find('[data-testid="vein-fleet-notice"]').text()).toBe('問い合わせに失敗しました')
  })

  describe('覚えを確かめる (Refs ippoan/alc-app#813)', () => {
    afterEach(() => { vi.useRealTimers() })

    /** 1 行目 (ID 10) のボタンを押し、2 秒おきの問い合わせを `polls` 回ぶん進める */
    async function clickAndPoll(wrapper: Awaited<ReturnType<typeof mountManager>>, polls: number) {
      vi.useFakeTimers()
      await wrapper.find('[data-testid="vein-fleet-study-check"]').trigger('click')
      await flushPromises()
      await vi.advanceTimersByTimeAsync(2_000 * polls)
      await flushPromises()
    }
    const message = (w: Awaited<ReturnType<typeof mountManager>>) => w.find('[data-testid="vein-fleet-study-message"]').text()

    it('★ その端末・その枠で命令を出し、返事が来るまで 2 秒おきに読み、件ごとの結果を出す (点数は出さない)', async () => {
      getEmployees.mockResolvedValue([{ id: 'e1', name: '山田' }, { id: 'e3', name: '佐藤' }])
      requestVeinStudyCheck.mockResolvedValue({ id: 'cmd-1' })
      getVeinStudyCheck
        .mockResolvedValueOnce({ pending: true })
        .mockResolvedValueOnce({ payload: { done: false, stage: 'x' } })
        .mockResolvedValue({ payload: { done: true, ok: true, result: { id: 10, employee_id: 'e1', learned: 4, entries: [
          { index: 0, owner_pass: true, others: [] },
          { index: 1, owner_pass: false, others: ['e3', 'abcdef0123456789'] },
          { index: 2, owner_pass: false, others: [] },
          { index: 3, owner_pass: true, others: ['e3'] },
        ] } } })
      const wrapper = await mountManager()
      vi.useFakeTimers()
      await wrapper.find('[data-testid="vein-fleet-study-check"]').trigger('click')
      await flushPromises()
      expect(message(wrapper)).toBe('端末に問い合わせています…')
      expect(wrapper.find('[data-testid="vein-fleet-study-check"]').attributes('disabled')).toBeDefined()
      await vi.advanceTimersByTimeAsync(6_000)
      await flushPromises()
      expect(requestVeinStudyCheck).toHaveBeenCalledWith('devaaaaa-bbbb', 10)
      expect(getVeinStudyCheck).toHaveBeenCalledTimes(3)
      expect(getVeinStudyCheck).toHaveBeenCalledWith('cmd-1')
      expect(wrapper.find('[data-testid="vein-fleet-study-learned"]').text()).toBe('覚え 4 件')
      expect(wrapper.findAll('[data-testid="vein-fleet-study-item"]').map(i => i.text())).toEqual([
        '1 件目: 持ち主の指',
        '2 件目: 他の人と合う: 佐藤、(名前不明 abcdef01)',
        '3 件目: どちらとも合わない',
        '4 件目: 持ち主の指 (他の人とも合う: 佐藤)',
      ])
      expect(wrapper.find('[data-testid="vein-fleet-study-check"]').attributes('disabled')).toBeUndefined()
    })

    it('覚えの件数が無い返事は件ごとの数で出す', async () => {
      requestVeinStudyCheck.mockResolvedValue({ id: 'cmd-1' })
      getVeinStudyCheck.mockResolvedValue({ payload: { done: true, ok: true, result: { id: 10 } } })
      const wrapper = await mountManager()
      await clickAndPoll(wrapper, 1)
      expect(wrapper.find('[data-testid="vein-fleet-study-learned"]').text()).toBe('覚え 0 件')
    })

    it.each([
      ['study_unsupported', 'この端末のファームは覚えを読めません (更新してください)'],
      ['device_busy', '端末が使用中です。少し待ってからもう一度'],
      ['no_owner', 'この枠には持ち主がいません'],
      ['other_reason', '端末で読めませんでした (other_reason)'],
    ])('端末の理由 %s を文言で出す', async (error, text) => {
      requestVeinStudyCheck.mockResolvedValue({ id: 'cmd-1' })
      getVeinStudyCheck.mockResolvedValue({ payload: { done: true, ok: true, result: { id: 10, error } } })
      const wrapper = await mountManager()
      await clickAndPoll(wrapper, 1)
      expect(message(wrapper)).toBe(text)
    })

    it('端末で失敗した (ok: false) なら理由を出す', async () => {
      requestVeinStudyCheck.mockResolvedValue({ id: 'cmd-1' })
      getVeinStudyCheck.mockResolvedValueOnce({ payload: { done: true, ok: false, error: 'invalid_study_record' } })
      const wrapper = await mountManager()
      await clickAndPoll(wrapper, 1)
      expect(message(wrapper)).toBe('端末で読めませんでした (invalid_study_record)')
      getVeinStudyCheck.mockResolvedValueOnce({ payload: { done: true, ok: false } })
      await wrapper.find('[data-testid="vein-fleet-study-check"]').trigger('click')
      await flushPromises()
      await vi.advanceTimersByTimeAsync(2_000)
      await flushPromises()
      expect(message(wrapper)).toBe('端末で読めませんでした (理由不明)')
    })

    it('60 秒で返事が無ければ時間切れの文言', async () => {
      requestVeinStudyCheck.mockResolvedValue({ id: 'cmd-1' })
      getVeinStudyCheck.mockResolvedValue({ pending: true })
      const wrapper = await mountManager()
      await clickAndPoll(wrapper, 30)
      expect(getVeinStudyCheck).toHaveBeenCalledTimes(30)
      expect(message(wrapper)).toBe('端末から返事がありません (画面が開いていない可能性)')
    })

    it('命令を出せなければその理由を出す', async () => {
      requestVeinStudyCheck.mockRejectedValueOnce(new Error('API エラー (404): kiosk_not_connected'))
      const wrapper = await mountManager()
      await clickAndPoll(wrapper, 0)
      expect(message(wrapper)).toBe('API エラー (404): kiosk_not_connected')
      requestVeinStudyCheck.mockRejectedValueOnce('x')
      await wrapper.find('[data-testid="vein-fleet-study-check"]').trigger('click')
      await flushPromises()
      expect(message(wrapper)).toBe('問い合わせに失敗しました')
      expect(getVeinStudyCheck).not.toHaveBeenCalled()
    })
  })
})
