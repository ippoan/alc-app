// 管理者の画面のタブ「端末の指静脈」(Refs ippoan/alc-app#436)。
// 開いたら一覧を引き、全キオスクへ合図を出す。`vein_list_updated` の合図で引き直す。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref, type Ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import type { VeinFleetDevice } from '~/utils/api'
import VeinFleetManager from '~/components/VeinFleetManager.vue'
import { resetDeviceNames } from '~/composables/useDeviceNames'

const { getVeinModuleTemplates, getVeinTrimCandidates, listVeinFleet, requestVeinFleet, getEmployees, listCamHostKeys, listDeviceLabels, requestVeinStudyCheck, getVeinStudyCheck, requestVeinRelearnReset, requestVeinStudyPrune } = vi.hoisted(() => ({
  getVeinModuleTemplates: vi.fn(),
  getVeinTrimCandidates: vi.fn(),
  requestVeinStudyCheck: vi.fn(),
  requestVeinRelearnReset: vi.fn(),
  requestVeinStudyPrune: vi.fn(),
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
  getVeinModuleTemplates,
  getVeinTrimCandidates,
  requestVeinFleet,
  getEmployees,
  listCamHostKeys,
  listDeviceLabels,
  requestVeinStudyCheck,
  getVeinStudyCheck,
  requestVeinRelearnReset,
  requestVeinStudyPrune,
}))

const timecardWatch = vi.hoisted(() => vi.fn())
mockNuxtImport('useTimecardWatch', () => timecardWatch)
const auth = vi.hoisted(() => ({ accessToken: null as unknown as Ref<string | null> }))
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
    // 命令を全部受けられる画面の版 (古い版の扱いは「画面の版」の describe)
    app_version: 'v0.0.639',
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
    auth.accessToken = ref('admin-jwt')
    // 名前の表は既定で取れない (今の短い表記)
    listCamHostKeys.mockRejectedValue(new Error('403'))
    listDeviceLabels.mockRejectedValue(new Error('403'))
    timecardWatch.mockReturnValue(watchHandle)
    listVeinFleet.mockResolvedValue({ devices: [dev()] })
    requestVeinFleet.mockResolvedValue({ sent: 2 })
    getEmployees.mockResolvedValue([{ id: 'e1', name: '山田' }])
    getVeinModuleTemplates.mockResolvedValue({ templates: [] })
  })
  afterEach(() => { vi.restoreAllMocks() })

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
    expect(rows).toEqual(['10山田承認済み不明 覚えを確かめる  本を見る', '12(名前不明 e2)承認待ち不明 覚えを確かめる  本を見る'])
    // 確かめる前は「覚えを消す」を出さない
    expect(wrapper.find('[data-testid="vein-fleet-relearn-reset"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="vein-fleet-mismatch"]').exists()).toBe(false)
  })

  it('★ 枠に世代の番号を出し、配っている世代と違えば注意。その場で撮った記録は「g2N」(人 × 端末の表と同じ)。承認待ち・世代を知らない古い報告は比べない', async () => {
    getVeinModuleTemplates.mockResolvedValue({ templates: [{ employee_id: 'e1', generation: 3 }, { employee_id: 'e2', generation: 5 }, { employee_id: 'e3', generation: 3 }, { employee_id: 'e4' }] })
    listVeinFleet.mockResolvedValue({ devices: [dev({ entries: [
      { module_id: 10, employee_id: 'e1', approved: true, generation: 3 },
      { module_id: 11, employee_id: 'e2', approved: true, generation: 4 },
      { module_id: 12, employee_id: 'e3', approved: true, generation: 2, native: true },
      { module_id: 13, employee_id: 'e5', approved: true, generation: 1 },
      { module_id: 14, employee_id: 'e6', approved: false, generation: 6 },
      { module_id: 15, employee_id: 'e7', approved: true },
    ] })] })
    const wrapper = await mountManager()
    expect(getVeinModuleTemplates).toHaveBeenCalledWith('admin')
    const cells = wrapper.findAll('[data-testid="vein-fleet-generation"]')
    expect(cells.map(c => c.text())).toEqual([
      'g3',
      'g4 ⚠ 配っているのは g5',
      'g2N (配っているのは g3。その場で撮った記録を使用中)',
      'g1',
      'g6',
      '',
    ])
    expect(cells[0]!.classes()).toContain('text-green-700')
    expect(cells[1]!.classes()).toContain('text-amber-700')
    expect(cells[2]!.classes()).toContain('text-blue-700')
  })

  it('配っている世代が取れなくても枠の世代は出す (比べない)', async () => {
    getVeinModuleTemplates.mockRejectedValue(new Error('403'))
    listVeinFleet.mockResolvedValue({ devices: [dev({ entries: [{ module_id: 10, employee_id: 'e1', approved: true, generation: 3 }] })] })
    const wrapper = await mountManager()
    expect(wrapper.find('[data-testid="vein-fleet-generation"]').text()).toBe('g3')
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
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    getEmployees.mockRejectedValue(new Error('x'))
    listVeinFleet.mockRejectedValue(new Error('API エラー (403): 指静脈の一覧は管理者のみ見られます'))
    requestVeinFleet.mockRejectedValue(new Error('ログインが必要です'))
    const wrapper = await mountManager()
    expect(wrapper.find('[data-testid="vein-fleet-error"]').text()).toContain('403')
    expect(wrapper.find('[data-testid="vein-fleet-notice"]').text()).toBe('ログインが必要です')
    expect(wrapper.find('[data-testid="vein-fleet-names-error"]').exists()).toBe(true)

    listVeinFleet.mockRejectedValue('x')
    requestVeinFleet.mockRejectedValue('x')
    await wrapper.find('[data-testid="vein-fleet-request"]').trigger('click')
    watchOptions().onVeinListUpdated()
    await flushPromises()
    expect(wrapper.find('[data-testid="vein-fleet-error"]').text()).toBe('一覧を取得できませんでした')
    expect(wrapper.find('[data-testid="vein-fleet-notice"]').text()).toBe('問い合わせに失敗しました')
  })

  describe('乗務員の名前 (Refs ippoan/alc-app#813)', () => {
    it('★ token が最初からあれば名前を 1 回だけ引く', async () => {
      const wrapper = await mountManager()
      expect(getEmployees).toHaveBeenCalledTimes(1)
      expect(wrapper.find('[data-testid="vein-fleet-names-error"]').exists()).toBe(false)
      // token が入れ替わっても、名前が引けていれば引き直さない
      auth.accessToken.value = 'admin-jwt-2'
      await flushPromises()
      expect(getEmployees).toHaveBeenCalledTimes(1)
    })

    it('★ 直接開いて token がまだ空なら引かず、token が入ってから引いて名前を出す', async () => {
      auth.accessToken = ref(null)
      const wrapper = await mountManager()
      expect(getEmployees).not.toHaveBeenCalled()
      expect(wrapper.find('[data-testid="vein-fleet-row"]').text()).toContain('(名前不明 e1)')

      auth.accessToken.value = 'admin-jwt'
      await flushPromises()
      expect(getEmployees).toHaveBeenCalledTimes(1)
      expect(wrapper.find('[data-testid="vein-fleet-row"]').text()).toContain('山田')
    })

    it('★ 引けなければ文言と「もう一度」を出し、押して引けたら名前を出す (ログに理由を 1 行)', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      getEmployees.mockRejectedValueOnce(new Error('API エラー (401)'))
      const wrapper = await mountManager()
      expect(wrapper.find('[data-testid="vein-fleet-names-error"]').text()).toContain('乗務員の名前を取得できませんでした')
      expect(warn).toHaveBeenCalledWith('[vein-fleet] 名前の取得に失敗', 'Error: API エラー (401)')
      expect(wrapper.find('[data-testid="vein-fleet-row"]').text()).toContain('(名前不明 e1)')

      await wrapper.find('[data-testid="vein-fleet-names-retry"]').trigger('click')
      await flushPromises()
      expect(getEmployees).toHaveBeenCalledTimes(2)
      expect(wrapper.find('[data-testid="vein-fleet-names-error"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="vein-fleet-row"]').text()).toContain('山田')
    })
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

    it('★ 読み取りの失敗 (study_failed) は「未対応」と分けて、理由と「もう一度」を出す (Refs ippoan/alc-app#813)', async () => {
      requestVeinStudyCheck.mockResolvedValue({ id: 'cmd-1' })
      getVeinStudyCheck.mockResolvedValue({ payload: { done: true, ok: true, result: { id: 10, error: 'study_failed', reason: 'TIMEOUT' } } })
      const wrapper = await mountManager()
      await clickAndPoll(wrapper, 1)
      expect(message(wrapper)).toBe('覚えを読めませんでした (TIMEOUT)。もう一度試してください')
      getVeinStudyCheck.mockResolvedValue({ payload: { done: true, ok: true, result: { id: 10, error: 'study_failed' } } })
      const again = await mountManager()
      await clickAndPoll(again, 1)
      expect(message(again)).toBe('覚えを読めませんでした (理由不明)。もう一度試してください')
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

    it('★ 端末が受けなかった (not_accepted) なら画面の版を添えて出す', async () => {
      requestVeinStudyCheck.mockResolvedValue({ id: 'cmd-1' })
      getVeinStudyCheck.mockResolvedValueOnce({ payload: { done: true, ok: false, op: 'vein_study_check', error: 'not_accepted', app_version: 'v0.0.640' } })
      const wrapper = await mountManager()
      await clickAndPoll(wrapper, 1)
      expect(message(wrapper)).toBe('この端末は受けませんでした (画面 v0.0.640)')
      getVeinStudyCheck.mockResolvedValueOnce({ payload: { done: true, ok: false, error: 'not_accepted' } })
      await wrapper.find('[data-testid="vein-fleet-study-check"]').trigger('click')
      await flushPromises()
      await vi.advanceTimersByTimeAsync(2_000)
      await flushPromises()
      expect(message(wrapper)).toBe('この端末は受けませんでした (画面 不明)')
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

  describe('覚えを消す (Refs ippoan/alc-app#813)', () => {
    afterEach(() => {
      vi.useRealTimers()
      vi.unstubAllGlobals()
    })
    const learned = (n: number, others: string[][] = []) => ({ payload: { done: true, ok: true, result: { id: 10, employee_id: 'e1', learned: n, entries: Array.from({ length: n }, (_, i) => ({ index: i, owner_pass: !others[i]?.length, others: others[i] ?? [] })) } } })
    const resetMessage = (w: Awaited<ReturnType<typeof mountManager>>) => w.find('[data-testid="vein-fleet-relearn-message"]').text()

    /** 1 行目 (ID 10) を確かめ終えた画面 */
    async function checked() {
      requestVeinStudyCheck.mockResolvedValue({ id: 'cmd-s' })
      getVeinStudyCheck.mockResolvedValueOnce(learned(3, [[], ['e2']]))
      const wrapper = await mountManager()
      vi.useFakeTimers()
      await wrapper.find('[data-testid="vein-fleet-study-check"]').trigger('click')
      await vi.advanceTimersByTimeAsync(2_000)
      await flushPromises()
      return wrapper
    }

    it('★ 確かめでキャンセルしたら送らない', async () => {
      const confirm = vi.fn(() => false)
      vi.stubGlobal('confirm', confirm)
      const wrapper = await checked()
      const btn = wrapper.find('[data-testid="vein-fleet-relearn-reset"]')
      expect(btn.text()).toBe('覚えを消す')
      await btn.trigger('click')
      await flushPromises()
      expect(confirm).toHaveBeenCalledWith('この枠の覚えを消して、山田 さんの記録で書き直します。よろしいですか？')
      expect(requestVeinRelearnReset).not.toHaveBeenCalled()
      expect(wrapper.find('[data-testid="vein-fleet-relearn-message"]').exists()).toBe(false)
    })

    it('★ OK で送り、返事を待ち、消せたら「覚えを消しました」を出して自動で確かめ直す (覚え 0 件)', async () => {
      vi.stubGlobal('confirm', vi.fn(() => true))
      const wrapper = await checked()
      requestVeinRelearnReset.mockResolvedValue({ id: 'cmd-r' })
      getVeinStudyCheck
        .mockResolvedValueOnce({ pending: true })
        .mockResolvedValueOnce({ payload: { done: true, ok: true, result: { id: 10, employee_id: 'e1', rewritten: true } } })
        .mockResolvedValueOnce(learned(0))
      await wrapper.find('[data-testid="vein-fleet-relearn-reset"]').trigger('click')
      await flushPromises()
      expect(resetMessage(wrapper)).toBe('覚えを消しています…')
      // 消している間はボタンを出さない
      expect(wrapper.find('[data-testid="vein-fleet-relearn-reset"]').exists()).toBe(false)
      await vi.advanceTimersByTimeAsync(4_000)
      await flushPromises()
      expect(requestVeinRelearnReset).toHaveBeenCalledWith('devaaaaa-bbbb', 10)
      expect(getVeinStudyCheck).toHaveBeenCalledWith('cmd-r')
      expect(resetMessage(wrapper)).toBe('覚えを消しました')
      await vi.advanceTimersByTimeAsync(2_000)
      await flushPromises()
      expect(requestVeinStudyCheck).toHaveBeenCalledTimes(2)
      expect(wrapper.find('[data-testid="vein-fleet-study-learned"]').text()).toBe('覚え 0 件')
      expect(resetMessage(wrapper)).toBe('覚えを消しました')
    })

    it.each([
      [{ done: true, ok: true, result: { id: 10, error: 'device_busy' } }, '端末が使用中です。少し待ってからもう一度'],
      [{ done: true, ok: true, result: { id: 10, error: 'no_owner' } }, 'この枠には持ち主がいません'],
      [{ done: true, ok: true, result: { id: 10, error: 'no_record' } }, 'この人の承認済みの記録をサーバーから取れませんでした'],
      [{ done: true, ok: true, result: { id: 10, error: 'zzz' } }, '端末で書き直せませんでした (zzz)'],
      [{ done: true, ok: true, result: { id: 10 } }, '端末で書き直せませんでした (理由不明)'],
      [{ done: true, ok: false, error: 'WRITE_SEQ' }, '端末で書き直せませんでした (WRITE_SEQ)'],
      [{ done: true, ok: false }, '端末で書き直せませんでした (理由不明)'],
    ])('端末の返事 %j を文言で出し、確かめ直さない', async (payload, text) => {
      vi.stubGlobal('confirm', vi.fn(() => true))
      const wrapper = await checked()
      requestVeinRelearnReset.mockResolvedValue({ id: 'cmd-r' })
      getVeinStudyCheck.mockResolvedValueOnce({ payload })
      await wrapper.find('[data-testid="vein-fleet-relearn-reset"]').trigger('click')
      await vi.advanceTimersByTimeAsync(2_000)
      await flushPromises()
      expect(resetMessage(wrapper)).toBe(text)
      expect(requestVeinStudyCheck).toHaveBeenCalledTimes(1)
    })

    it('返事が無い・命令を出せないときの文言', async () => {
      vi.stubGlobal('confirm', vi.fn(() => true))
      const wrapper = await checked()
      requestVeinRelearnReset.mockResolvedValueOnce({ id: 'cmd-r' })
      getVeinStudyCheck.mockResolvedValue({ pending: true })
      await wrapper.find('[data-testid="vein-fleet-relearn-reset"]').trigger('click')
      await vi.advanceTimersByTimeAsync(60_000)
      await flushPromises()
      expect(resetMessage(wrapper)).toBe('端末から返事がありません (画面が開いていない可能性)')
      requestVeinRelearnReset.mockRejectedValueOnce(new Error('API エラー (404): kiosk_not_connected'))
      await wrapper.find('[data-testid="vein-fleet-relearn-reset"]').trigger('click')
      await flushPromises()
      expect(resetMessage(wrapper)).toBe('API エラー (404): kiosk_not_connected')
      requestVeinRelearnReset.mockRejectedValueOnce('x')
      await wrapper.find('[data-testid="vein-fleet-relearn-reset"]').trigger('click')
      await flushPromises()
      expect(resetMessage(wrapper)).toBe('覚えを消せませんでした')
    })

    it('★ 端末が受けなかった (not_accepted) なら画面の版を添えて出し、確かめ直さない', async () => {
      vi.stubGlobal('confirm', vi.fn(() => true))
      const wrapper = await checked()
      requestVeinRelearnReset.mockResolvedValueOnce({ id: 'cmd-r' })
      getVeinStudyCheck.mockResolvedValueOnce({ payload: { done: true, ok: false, op: 'vein_relearn_reset', error: 'not_accepted', app_version: 'v0.0.638' } })
      await wrapper.find('[data-testid="vein-fleet-relearn-reset"]').trigger('click')
      await vi.advanceTimersByTimeAsync(2_000)
      await flushPromises()
      expect(resetMessage(wrapper)).toBe('この端末は受けませんでした (画面 v0.0.638)')
      expect(requestVeinStudyCheck).toHaveBeenCalledTimes(1)
    })
  })

  describe('全部の枠の覚えを確かめる (Refs ippoan/alc-app#813)', () => {
    afterEach(() => { vi.useRealTimers() })
    const ok = (id: number, entries: { owner_pass: boolean, others: string[] }[]) =>
      ({ payload: { done: true, ok: true, result: { id, employee_id: 'e', learned: entries.length, entries: entries.map((x, index) => ({ index, ...x })) } } })
    const three = () => dev({ entries: [
      { module_id: 12, employee_id: 'e2', approved: true },
      { module_id: 10, employee_id: 'e1', approved: true },
      { module_id: 11, employee_id: 'e3', approved: true },
    ] })
    const summary = (w: Awaited<ReturnType<typeof mountManager>>) => w.find('[data-testid="vein-fleet-study-all-message"]').text()

    it('★ 枠を ID 順に 1 つずつ送り (前の返事が出てから次)、各行に出し、見出しに集計を出す', async () => {
      listVeinFleet.mockResolvedValue({ devices: [three()] })
      let n = 0
      requestVeinStudyCheck.mockImplementation(async () => ({ id: `cmd-${++n}` }))
      const replies: Record<string, unknown> = {
        'cmd-1': ok(10, [{ owner_pass: true, others: [] }, { owner_pass: false, others: ['e9'] }]),
        'cmd-2': ok(11, []),
        'cmd-3': ok(12, [{ owner_pass: false, others: [] }]),
      }
      getVeinStudyCheck.mockImplementation(async (id: string) => replies[id])
      const wrapper = await mountManager()
      vi.useFakeTimers()
      await wrapper.find('[data-testid="vein-fleet-study-all"]').trigger('click')
      await flushPromises()
      expect(summary(wrapper)).toBe('1 / 3 枠目を確かめています…')
      expect(wrapper.find('[data-testid="vein-fleet-study-all"]').attributes('disabled')).toBeDefined()
      // 1 つ目の返事が出るまでは 2 つ目を送らない
      expect(requestVeinStudyCheck).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(2_000)
      await flushPromises()
      expect(requestVeinStudyCheck).toHaveBeenCalledTimes(2)
      expect(summary(wrapper)).toBe('2 / 3 枠目を確かめています…')
      await vi.advanceTimersByTimeAsync(4_000)
      await flushPromises()
      expect(requestVeinStudyCheck.mock.calls).toEqual([['devaaaaa-bbbb', 10], ['devaaaaa-bbbb', 11], ['devaaaaa-bbbb', 12]])
      expect(wrapper.findAll('[data-testid="vein-fleet-study-learned"]').map(x => x.text())).toEqual(['覚え 2 件', '覚え 0 件', '覚え 1 件'])
      expect(summary(wrapper)).toBe('覚えのある枠 2 / 3・他の人の指が入っている枠 1')
      expect(wrapper.find('[data-testid="vein-fleet-study-all"]').attributes('disabled')).toBeUndefined()
    })

    it('★ 使用中なら 5 秒待って 1 回だけやり直す。だめならその枠はエラーのまま次へ', async () => {
      listVeinFleet.mockResolvedValue({ devices: [three()] })
      requestVeinStudyCheck.mockResolvedValue({ id: 'c' })
      const busy = { payload: { done: true, ok: true, result: { id: 10, error: 'device_busy' } } }
      getVeinStudyCheck
        .mockResolvedValueOnce(busy) // 10: 使用中
        .mockResolvedValueOnce(ok(10, [{ owner_pass: true, others: [] }])) // 10: やり直しで読めた
        .mockResolvedValueOnce(busy) // 11: 使用中
        .mockResolvedValueOnce(busy) // 11: やり直しも使用中 → エラーで次へ
        .mockResolvedValueOnce({ payload: { done: true, ok: false, error: 'x' } }) // 12: 失敗 (やり直さない)
      const wrapper = await mountManager()
      vi.useFakeTimers()
      await wrapper.find('[data-testid="vein-fleet-study-all"]').trigger('click')
      await vi.advanceTimersByTimeAsync(2_000)
      await flushPromises()
      // 5 秒待つ間は送らない
      await vi.advanceTimersByTimeAsync(4_900)
      expect(requestVeinStudyCheck).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(100 + 2_000 + 2_000 + 5_000 + 2_000 + 2_000)
      await flushPromises()
      expect(requestVeinStudyCheck.mock.calls.map(c => c[1])).toEqual([10, 10, 11, 11, 12])
      expect(wrapper.findAll('[data-testid="vein-fleet-study-message"]').map(x => x.text())).toEqual([
        '端末が使用中です。少し待ってからもう一度',
        '端末で読めませんでした (x)',
      ])
      expect(summary(wrapper)).toBe('覚えのある枠 1 / 3・他の人の指が入っている枠 0・確かめられなかった枠 2')
    })

    it('誰も入っていない端末にはボタンを出さない', async () => {
      listVeinFleet.mockResolvedValue({ devices: [dev({ entries: [] })] })
      const wrapper = await mountManager()
      expect(wrapper.find('[data-testid="vein-fleet-study-all"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="vein-fleet-version-old"]').exists()).toBe(false)
    })
  })

  describe('合わない覚えを消す (Refs ippoan/alc-app#813)', () => {
    afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

    const PRUNE_VERSION = 'v0.0.686'
    const check = (n: number, others: string[][] = [], fail: number[] = []) => ({ payload: { done: true, ok: true, result: { id: 10, employee_id: 'e1', learned: n, entries: Array.from({ length: n }, (_, i) => ({ index: i, owner_pass: !fail.includes(i), others: others[i] ?? [] })) } } })
    const pruned = (result: Record<string, unknown>) => ({ payload: { done: true, ok: true, result: { id: 10, employee_id: 'e1', ...result } } })
    const message = (w: Awaited<ReturnType<typeof mountManager>>) => w.find('[data-testid="vein-fleet-relearn-message"]').text()

    /** 1 行目 (ID 10) を確かめ終えた画面 */
    async function checkedWith(reply: unknown, version = PRUNE_VERSION) {
      listVeinFleet.mockResolvedValue({ devices: [dev({ app_version: version })] })
      requestVeinStudyCheck.mockResolvedValue({ id: 'cmd-s' })
      getVeinStudyCheck.mockResolvedValueOnce(reply)
      const wrapper = await mountManager()
      vi.useFakeTimers()
      await wrapper.find('[data-testid="vein-fleet-study-check"]').trigger('click')
      await vi.advanceTimersByTimeAsync(2_000)
      await flushPromises()
      return wrapper
    }

    it('★ 確かめた覚えに持ち主の指でない件 (合格しない・他の人とも合う) があるときだけ行にボタンを出す', async () => {
      const clean = await checkedWith(check(2))
      expect(clean.find('[data-testid="vein-fleet-study-prune"]').exists()).toBe(false)
      vi.useRealTimers()
      const bad = await checkedWith(check(3, [[], ['e2']], [2]))
      expect(bad.find('[data-testid="vein-fleet-study-prune"]').text()).toBe('合わない覚えを消す')
      expect(bad.find('[data-testid="vein-fleet-study-prune"]').attributes('disabled')).toBeUndefined()
      vi.useRealTimers()
      const old = await checkedWith(check(1, [], [0]), 'v0.0.685')
      expect(old.find('[data-testid="vein-fleet-study-prune"]').attributes('disabled')).toBeDefined()
      expect(old.find('[data-testid="vein-fleet-prune-all"]').attributes('disabled')).toBeDefined()
    })

    it('★ 行: キャンセルなら送らない。OK で送り、消した件数を出して確かめ直す', async () => {
      const confirm = vi.fn(() => false)
      vi.stubGlobal('confirm', confirm)
      const wrapper = await checkedWith(check(3, [[], ['e2']], [2]))
      await wrapper.find('[data-testid="vein-fleet-study-prune"]').trigger('click')
      await flushPromises()
      expect(confirm).toHaveBeenCalledWith('この枠の覚えのうち、山田 さんの指でない件を消します。よろしいですか？')
      expect(requestVeinStudyPrune).not.toHaveBeenCalled()
      confirm.mockReturnValue(true)
      requestVeinStudyPrune.mockResolvedValue({ id: 'cmd-p' })
      getVeinStudyCheck
        .mockResolvedValueOnce(pruned({ kind: 'rewrote', wrote: 'study', bad: 2, kept: 1 }))
        .mockResolvedValueOnce(check(1))
      await wrapper.find('[data-testid="vein-fleet-study-prune"]').trigger('click')
      await flushPromises()
      expect(message(wrapper)).toBe('合わない覚えを消しています…')
      await vi.advanceTimersByTimeAsync(2_000)
      await flushPromises()
      expect(requestVeinStudyPrune).toHaveBeenCalledWith('devaaaaa-bbbb', 10)
      expect(message(wrapper)).toBe('合わない覚え 2 件を消しました (残した覚え 1 件)')
      await vi.advanceTimersByTimeAsync(2_000)
      await flushPromises()
      expect(wrapper.find('[data-testid="vein-fleet-study-learned"]').text()).toBe('覚え 1 件')
      expect(wrapper.find('[data-testid="vein-fleet-study-prune"]').exists()).toBe(false)
    })

    it('行: 端末の返事ごとの文言 (全部消えた・消す件なし・読めない・失敗・受けない・返事なし・送れない)', async () => {
      vi.stubGlobal('confirm', vi.fn(() => true))
      const cases: Array<[unknown, string]> = [
        [pruned({ kind: 'rewrote', wrote: 'relearn', bad: 3, kept: 0 }), '合わない覚え 3 件を消しました (残せる件が無いので覚えは 0 件)'],
        [pruned({ kind: 'rewrote', wrote: 'none' }), '合わない覚え 0 件を消しました (残した覚え 0 件)'],
        [pruned({ kind: 'clean', learned: 2 }), '消す覚えはありませんでした'],
        [pruned({ kind: 'skip', reason: 'failed' }), '覚えを読めませんでした (failed)'],
        [pruned({ kind: 'skip' }), '覚えを読めませんでした (理由不明)'],
        [pruned({ kind: 'failed', reason: 'no_record' }), 'この人の承認済みの記録をサーバーから取れませんでした'],
        [pruned({ kind: 'failed', reason: 'WRITE_SEQ' }), '端末で書き直せませんでした (WRITE_SEQ)'],
        [pruned({ error: 'device_busy' }), '端末が使用中です。少し待ってからもう一度'],
        [pruned({}), '端末で書き直せませんでした (理由不明)'],
        [{ payload: { done: true, ok: false, error: 'not_accepted', app_version: 'v0.0.600' } }, 'この端末は受けませんでした (画面 v0.0.600)'],
        [{ payload: { done: true, ok: false, error: 'boom' } }, '端末で書き直せませんでした (boom)'],
        [{ payload: { done: true, ok: false } }, '端末で書き直せませんでした (理由不明)'],
      ]
      const wrapper = await checkedWith(check(1, [], [0]))
      requestVeinStudyPrune.mockResolvedValue({ id: 'cmd-p' })
      for (const [i, [reply, text]] of cases.entries()) {
        getVeinStudyCheck.mockResolvedValueOnce(reply)
        // 消せた回 (先頭の 3 つ) だけ確かめ直す
        if (i < 3) getVeinStudyCheck.mockResolvedValueOnce(check(1, [], [0]))
        await wrapper.find('[data-testid="vein-fleet-study-prune"]').trigger('click')
        await vi.advanceTimersByTimeAsync(2_000)
        await flushPromises()
        expect(message(wrapper)).toBe(text)
        await vi.advanceTimersByTimeAsync(2_000)
        await flushPromises()
      }
      getVeinStudyCheck.mockResolvedValue({ pending: true })
      await wrapper.find('[data-testid="vein-fleet-study-prune"]').trigger('click')
      await vi.advanceTimersByTimeAsync(60_000)
      await flushPromises()
      expect(message(wrapper)).toBe('端末から返事がありません (画面が開いていない可能性)')
      requestVeinStudyPrune.mockRejectedValueOnce(new Error('403'))
      await wrapper.find('[data-testid="vein-fleet-study-prune"]').trigger('click')
      await flushPromises()
      expect(message(wrapper)).toBe('403')
      requestVeinStudyPrune.mockRejectedValueOnce('x')
      await wrapper.find('[data-testid="vein-fleet-study-prune"]').trigger('click')
      await flushPromises()
      expect(message(wrapper)).toBe('合わない覚えを消せませんでした')
    })

    it('★ 全部の枠: キャンセルなら送らない。ID 順に 1 つずつ送り、使用中は 5 秒待って 1 回やり直し、集計を出す', async () => {
      const confirm = vi.fn(() => false)
      vi.stubGlobal('confirm', confirm)
      listVeinFleet.mockResolvedValue({ devices: [dev({ app_version: PRUNE_VERSION, entries: [
        { module_id: 12, employee_id: 'e2', approved: true },
        { module_id: 10, employee_id: 'e1', approved: true },
        { module_id: 11, employee_id: 'e3', approved: true },
      ] })] })
      const wrapper = await mountManager()
      vi.useFakeTimers()
      await wrapper.find('[data-testid="vein-fleet-prune-all"]').trigger('click')
      await flushPromises()
      expect(confirm).toHaveBeenCalledWith('この端末の全部の枠で、覚えのうち持ち主の指でない件を消します。よろしいですか？')
      expect(requestVeinStudyPrune).not.toHaveBeenCalled()
      confirm.mockReturnValue(true)
      getVeinStudyCheck.mockReset()
      requestVeinStudyPrune.mockResolvedValue({ id: 'c' })
      const busy = pruned({ error: 'device_busy' })
      getVeinStudyCheck
        .mockResolvedValueOnce(busy) // 10: 使用中
        .mockResolvedValueOnce(pruned({ kind: 'rewrote', wrote: 'study', bad: 4, kept: 1 })) // 10: やり直しで消せた
        .mockResolvedValueOnce(pruned({ kind: 'clean', learned: 2 })) // 11: 消す件なし
        .mockResolvedValueOnce({ payload: { done: true, ok: false, error: 'x' } }) // 12: 失敗
      await wrapper.find('[data-testid="vein-fleet-prune-all"]').trigger('click')
      await flushPromises()
      expect(wrapper.find('[data-testid="vein-fleet-study-all-message"]').text()).toBe('1 / 3 枠目の合わない覚えを消しています…')
      await vi.advanceTimersByTimeAsync(2_000 + 5_000 + 2_000 + 2_000 + 2_000)
      await flushPromises()
      expect(requestVeinStudyPrune.mock.calls.map(c => c[1])).toEqual([10, 10, 11, 12])
      expect(wrapper.find('[data-testid="vein-fleet-study-all-message"]').text()).toBe('合わない覚えを消した枠 1 / 3 (消した覚え 4 件)・消せなかった枠 1')
      expect(wrapper.find('[data-testid="vein-fleet-prune-all"]').attributes('disabled')).toBeUndefined()
    })
  })

  describe('画面の版 (Refs ippoan/alc-app#813)', () => {
    afterEach(() => { vi.useRealTimers() })
    const OLD = '端末の画面の版が古い'

    it('★ 見出しに端末が報告した画面の版を出す (staging の commit SHA は頭 7 字)', async () => {
      listVeinFleet.mockResolvedValue({ devices: [
        dev({ device_id: 'd1', app_version: 'v0.0.640' }),
        dev({ device_id: 'd2', app_version: '027fa94f956cfae4b333a4c9fb22a7f44e6bdb14' }),
        dev({ device_id: 'd3', app_version: undefined }),
      ] })
      const wrapper = await mountManager()
      expect(wrapper.findAll('[data-testid="vein-fleet-app-version"]').map(s => s.text())).toEqual([
        '画面 v0.0.640', '画面 027fa94', '画面 不明',
      ])
    })

    it('★ 版が無い (報告に載らない古い画面) 端末はどのボタンも押せず、読み込み直しの文言', async () => {
      listVeinFleet.mockResolvedValue({ devices: [dev({ app_version: undefined })] })
      const wrapper = await mountManager()
      expect(wrapper.find('[data-testid="vein-fleet-version-old"]').text()).toBe(`${OLD} (不明)。端末の画面を読み込み直すと使えます`)
      expect(wrapper.find('[data-testid="vein-fleet-study-all"]').attributes('disabled')).toBeDefined()
      for (const b of wrapper.findAll('[data-testid="vein-fleet-study-check"]')) expect(b.attributes('disabled')).toBeDefined()
      await wrapper.find('[data-testid="vein-fleet-study-check"]').trigger('click')
      await wrapper.find('[data-testid="vein-fleet-study-all"]').trigger('click')
      await flushPromises()
      expect(requestVeinStudyCheck).not.toHaveBeenCalled()
    })

    it('★ v0.0.636 は確かめも押せない。v0.0.637・638 は 1 枠の確かめだけ押せ、全部の枠と覚えを消すは押せない', async () => {
      listVeinFleet.mockResolvedValue({ devices: [dev({ app_version: 'v0.0.636' })] })
      let wrapper = await mountManager()
      expect(wrapper.find('[data-testid="vein-fleet-study-check"]').attributes('disabled')).toBeDefined()
      expect(wrapper.find('[data-testid="vein-fleet-version-old"]').text()).toBe(`${OLD} (v0.0.636)。端末の画面を読み込み直すと使えます`)
      wrapper.unmount()

      listVeinFleet.mockResolvedValue({ devices: [dev({ app_version: 'v0.0.638' })] })
      requestVeinStudyCheck.mockResolvedValue({ id: 'cmd-s' })
      getVeinStudyCheck.mockResolvedValue({ payload: { done: true, ok: true, result: { id: 10, employee_id: 'e1', learned: 0, entries: [] } } })
      wrapper = await mountManager()
      expect(wrapper.find('[data-testid="vein-fleet-version-old"]').text()).toBe(`${OLD} (v0.0.638)。端末の画面を読み込み直すと使えます`)
      expect(wrapper.find('[data-testid="vein-fleet-study-all"]').attributes('disabled')).toBeDefined()
      expect(wrapper.find('[data-testid="vein-fleet-study-check"]').attributes('disabled')).toBeUndefined()
      vi.useFakeTimers()
      await wrapper.find('[data-testid="vein-fleet-study-check"]').trigger('click')
      await vi.advanceTimersByTimeAsync(2_000)
      await flushPromises()
      expect(requestVeinStudyCheck).toHaveBeenCalledWith('devaaaaa-bbbb', 10)
      // 確かめた後に出る「覚えを消す」も押せない
      expect(wrapper.find('[data-testid="vein-fleet-relearn-reset"]').attributes('disabled')).toBeDefined()
    })

    it('★ v0.0.639 以上 (と開発中の dev) なら全部押せて、古い版の文言は出ない', async () => {
      listVeinFleet.mockResolvedValue({ devices: [dev({ device_id: 'd1', app_version: 'v0.0.639' }), dev({ device_id: 'd2', app_version: 'dev' })] })
      const wrapper = await mountManager()
      expect(wrapper.find('[data-testid="vein-fleet-version-old"]').exists()).toBe(false)
      for (const b of wrapper.findAll('[data-testid="vein-fleet-study-all"], [data-testid="vein-fleet-study-check"]')) {
        expect(b.attributes('disabled')).toBeUndefined()
      }
    })
  })

  it('各枠に「本を見る」があり、その端末・その人で本の確認画面 (相手なし) を開く', async () => {
    const wrapper = await mountManager()
    const links = wrapper.findAll('[data-testid="vein-fleet-trim-view"]')
    expect(links).toHaveLength(2)
    const urls = links.map(l => new URL(l.attributes('href')!, 'https://x'))
    // 枠は module_id 順 (10 = e1、12 = e2)
    expect(urls.map(u => u.pathname)).toEqual(['/admin/vein-exclusions', '/admin/vein-exclusions'])
    expect(urls.map(u => Object.fromEntries(u.searchParams))).toEqual([
      { employee_id: 'e1', device_id: 'devaaaaa-bbbb' },
      { employee_id: 'e2', device_id: 'devaaaaa-bbbb' },
    ])
    expect(links[0]!.text()).toBe('本を見る')
  })

  it('端末ごとに「履歴」があり、その端末だけの指静脈の履歴を開く', async () => {
    const wrapper = await mountManager()
    const links = wrapper.findAll('[data-testid="vein-fleet-auth-log"]')
    expect(links).toHaveLength(1)
    const url = new URL(links[0]!.attributes('href')!, 'https://x')
    expect(url.pathname).toBe('/admin/vein-auth-log')
    expect(Object.fromEntries(url.searchParams)).toEqual({ device_id: 'devaaaaa-bbbb' })
    expect(links[0]!.text()).toBe('履歴')
  })

  it('見出しの横に「全端末の履歴」があり、端末を絞らずに指静脈の履歴を開く', async () => {
    const wrapper = await mountManager()
    const links = wrapper.findAll('[data-testid="vein-fleet-history-all"]')
    expect(links).toHaveLength(1)
    const url = new URL(links[0]!.attributes('href')!, 'https://x')
    expect(url.pathname).toBe('/admin/vein-auth-log')
    expect(url.searchParams.has('device_id')).toBe(false)
    expect(links[0]!.text()).toBe('全端末の履歴')
  })

  it('★ 端末ごとの「本の確認 (まとめて抜く)」で、承認済みの人の一覧を開き閉じできる', async () => {
    getVeinTrimCandidates.mockResolvedValue(null)
    const wrapper = await mountManager()
    expect(wrapper.find('[data-testid="vtl-root"]').exists()).toBe(false)
    const toggle = wrapper.find('[data-testid="vein-fleet-trim-list-toggle"]')
    await toggle.trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="vtl-root"]').exists()).toBe(true)
    // 承認済みの e1 だけ (承認待ちの e2 は取らない)
    expect(getVeinTrimCandidates.mock.calls.map(c => c[0])).toEqual(['e1'])
    expect(toggle.text()).toBe('本の確認を閉じる')
    await toggle.trigger('click')
    expect(wrapper.find('[data-testid="vtl-root"]').exists()).toBe(false)
  })

  describe('端末の絞り込み', () => {
    const A = dev({ device_id: 'alarm-0123456789abcdef', label: '事務所' })
    const B = dev({ device_id: 'devbbbbb-cccc', label: '倉庫' })
    const C = dev({ device_id: 'devccccc-dddd', label: '二階の事務室' })
    const names = (w: Awaited<ReturnType<typeof mountManager>>) => w.findAll('[data-testid="vein-fleet-device"] h3').map(h => h.text())

    it('★ 既定は「すべて」で全部の端末を出し、ドロップダウンで選ぶとその端末の節だけ。URL の device に書く (ほかの query は保つ)', async () => {
      listVeinFleet.mockResolvedValue({ devices: [A, B, C] })
      window.history.replaceState({}, '', '/?role=admin&tab=vein_fleet')
      const w = await mountManager()
      expect(names(w)).toEqual(['事務所', '倉庫', '二階の事務室'])
      expect(w.find('[data-testid="vein-fleet-filter-count"]').text()).toBe('3 / 3 台')
      await w.find('[data-testid="vein-fleet-filter-device"]').setValue('devbbbbb-cccc')
      expect(names(w)).toEqual(['倉庫'])
      expect(new URL(window.location.href).searchParams.get('device')).toBe('devbbbbb-cccc')
      expect(new URL(window.location.href).searchParams.get('tab')).toBe('vein_fleet')
      expect(new URL(window.location.href).searchParams.get('role')).toBe('admin')
      await w.find('[data-testid="vein-fleet-filter-device"]').setValue('')
      expect(names(w)).toHaveLength(3)
      expect(new URL(window.location.href).searchParams.has('device')).toBe(false)
    })

    it('★ URL の device で開くと最初から絞られる。コロン形で渡しても、ハイフン形で報告された同じ端末として扱う', async () => {
      listVeinFleet.mockResolvedValue({ devices: [A, B, C] })
      const w = await mountSuspended(VeinFleetManager, { route: '/?role=admin&tab=vein_fleet&device=alarm:0123456789abcdef' })
      await flushPromises()
      expect(names(w)).toEqual(['事務所'])
      expect(w.find('[data-testid="vein-fleet-filter-count"]').text()).toBe('1 / 3 台')
    })

    it('名前の文字列でも絞れる (端末 ID でも)。合う端末が無ければ案内。報告の無い端末を指定されても選択は消えない', async () => {
      listVeinFleet.mockResolvedValue({ devices: [A, B, C] })
      const w = await mountManager()
      await w.find('[data-testid="vein-fleet-filter-text"]').setValue('事務')
      expect(names(w)).toEqual(['事務所', '二階の事務室'])
      await w.find('[data-testid="vein-fleet-filter-text"]').setValue('devbbbbb')
      expect(names(w)).toEqual(['倉庫'])
      await w.find('[data-testid="vein-fleet-filter-text"]').setValue('該当なし')
      expect(w.find('[data-testid="vein-fleet-filter-empty"]').exists()).toBe(true)

      const w2 = await mountSuspended(VeinFleetManager, { route: '/?device=unknown-dev' })
      await flushPromises()
      expect(names(w2)).toEqual([])
      expect(w2.find('[data-testid="vein-fleet-filter-device"]').element).toHaveProperty('value', 'unknown-dev')
    })
  })
})
