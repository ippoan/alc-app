import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ManagerDashboard from '~/components/ManagerDashboard.vue'
import { saveLegacyAlcDirs } from '~/utils/legacy-alc-source'
import { noteDeviceToken } from '~/utils/token-selection'
import { devDeviceJwt } from '../helpers/dummy-jwt'

// 「点呼」と「点呼記録」のタブを 1 つにまとめる (Refs #238, ippoan/alc-app-s3#135)。
// 既定タブ ('tenko') が使う TenkoDashboardSummary / TenkoSessionMonitor が呼ぶ分だけ mock する。

const getLegacyAlcSource = vi.hoisted(() => vi.fn(async (): Promise<{ present: boolean }> => ({ present: false })))
// 旧検知機のフォルダの設定は拡張に読ませる (ここでは返事なし)
vi.mock('~/utils/alc-cam-extension', async importOriginal => ({
  ...(await importOriginal<typeof import('~/utils/alc-cam-extension')>()), askExtension: async () => ({ kind: 'absent' }),
}))

vi.mock('~/utils/api', () => ({
  getTenkoDashboard: vi.fn(async () => ({
    pending_schedules: 0, active_sessions: 0, interrupted_sessions: 0, interrupt_closed_today: 0,
    completed_today: 0, cancelled_today: 0, overdue_schedules: [],
  })),
  getEmployees: vi.fn(async () => []),
  listTenkoSessions: vi.fn(async () => ({ sessions: [], total: 0, page: 1, per_page: 20 })),
  downloadTenkoRecordsCsv: vi.fn(async () => {}),
  interruptTenkoSession: vi.fn(),
  resumeTenkoSession: vi.fn(),
  cancelTenkoSession: vi.fn(),
  getLegacyAlcSource: () => getLegacyAlcSource(),
}))

const flush = () => new Promise(resolve => setTimeout(resolve, 0))

describe('ManagerDashboard — 点呼記録タブの廃止', () => {
  beforeEach(() => vi.clearAllMocks())

  it('「点呼記録」のタブが無い', async () => {
    const wrapper = await mountSuspended(ManagerDashboard)
    await flush()
    await wrapper.vm.$nextTick()
    const tabLabels = wrapper.findAll('button').map(b => b.text())
    expect(tabLabels).not.toContain('点呼記録')
    expect(wrapper.text()).not.toContain('点呼記録')
    wrapper.unmount()
  })

  it('「測定履歴」のタブが無い (点呼タブに統合、Refs ippoan/alc-app-s3#135)', async () => {
    const wrapper = await mountSuspended(ManagerDashboard)
    await flush()
    await wrapper.vm.$nextTick()
    const tabLabels = wrapper.findAll('button').map(b => b.text())
    expect(tabLabels).not.toContain('測定履歴')
    wrapper.unmount()
  })
})

// IT点呼 の受け画面 (`TenkoItAdminView`) は、ここのタブから画面最上段の役割タブ (`pages/index.vue`) へ
// 移した (Refs ippoan/alc-app#387)。入口を 2 つにしないよう、開発用の印がある席でもここには出さない。
// 役割タブの側のテストは `tests/pages/index.test.ts`
describe('ManagerDashboard — IT点呼 の受け画面はここには無い (最上段の役割タブへ移した)', () => {
  const ItViewStub = { name: 'TenkoItAdminView', template: '<div data-testid="it-admin-view" />' }
  const stubs = { TenkoItAdminView: ItViewStub }
  // ラベルでは絞らずに、タブ列 (`bg-blue-100` の帯) のボタンを全部集める
  const allTabLabels = (wrapper: Awaited<ReturnType<typeof mountSuspended>>) =>
    wrapper.findAll('div.bg-blue-100 > button').map(b => b.text())

  beforeEach(() => {
    vi.clearAllMocks()
    noteDeviceToken('manager-device', null)
    noteDeviceToken('kiosk', null)
    localStorage.clear()
  })

  it.each([
    ['印なし', false],
    ['印あり', true],
  ])('★ %s: タブに「IT点呼」が無く、TenkoItAdminView は描画されない', async (_name, marked) => {
    if (marked) noteDeviceToken('manager-device', devDeviceJwt('dev-manager'))
    const wrapper = await mountSuspended(ManagerDashboard, { global: { stubs } })
    await flush()
    await wrapper.vm.$nextTick()
    expect(allTabLabels(wrapper)).not.toContain('IT点呼')
    expect(wrapper.find('[data-testid="it-admin-view"]').exists()).toBe(false)
    // 既定のタブ (点呼) の描画は今までどおり
    expect(wrapper.text()).toContain('進行中セッション')
    wrapper.unmount()
  })

  it('印ありの席に initialTab="it_tenko" が渡っても TenkoItAdminView は描画されない', async () => {
    noteDeviceToken('manager-device', devDeviceJwt('dev-manager'))
    const wrapper = await mountSuspended(ManagerDashboard, { props: { initialTab: 'it_tenko' }, global: { stubs } })
    await flush()
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="it-admin-view"]').exists()).toBe(false)
    wrapper.unmount()
  })
})

// IT点呼 の手順書のタブ (Refs ippoan/alc-app#387)。**開発用の印の有無に関係なく常に**、最後に出す。
// ラベルで絞って集めると、新しいタブを足しても緑のまま (= 検知しない)。
// ここでは絞らずに全部のタブのボタンを集めて、並びを完全一致で固定する
describe('ManagerDashboard — IT点呼 の手順タブ (常に最後)', () => {
  const TABS_BEFORE = [
    '乗務員', '免許証', '点呼', '遠隔点呼', '指示事項', '電話の着信', '点呼簿 (Excel)', '画面共有', '予定管理',
    '健康基準', '故障記録', '携行品', '労働時間', 'タイムカード', 'デバイス管理',
    'カメラ一覧', '拠点カメラの録画', '録画データの取り出し', '同意の記録', '認証の履歴', '通知メール', 'LINE WORKS 通知', 'スマホでログイン',
  ]
  const GUIDE_LABEL = 'IT点呼 の手順'
  const GuideStub = { name: 'ItTenkoGuide', template: '<div data-testid="it-guide" />' }
  const stubs = {
    ItTenkoGuide: GuideStub,
    BiometricConsentList: { template: '<div data-testid="consent-list" />' },
    AuthLogView: { props: { scope: String }, template: '<div data-testid="auth-log" :data-scope="scope" />' },
    TenkoItAdminView: { template: '<div data-testid="it-admin-view" />' },
  }

  async function mountDashboard() {
    const wrapper = await mountSuspended(ManagerDashboard, { global: { stubs } })
    await flush()
    await wrapper.vm.$nextTick()
    return wrapper
  }
  // ラベルでは絞らずに、タブ列 (`bg-blue-100` の帯) のボタンを全部集める。
  // 帯の外のボタン (既定の「点呼」タブの中身など) は数えない
  const allTabLabels = (wrapper: Awaited<ReturnType<typeof mountDashboard>>) =>
    wrapper.findAll('div.bg-blue-100 > button').map(b => b.text())

  beforeEach(() => {
    vi.clearAllMocks()
    noteDeviceToken('manager-device', null)
    noteDeviceToken('kiosk', null)
    localStorage.clear()
  })

  // 開発用の印が在っても並びは同じ (IT点呼 の受け画面は最上段の役割タブへ移した)
  it.each([
    ['印なし', false],
    ['印あり', true],
  ])('★ %s: 全部のタブは既存の 23 個 (最後が「スマホでログイン」) のあとに「IT点呼 の手順」が 1 つ (計 23、IT点呼 は無い)', async (_name, marked) => {
    if (marked) noteDeviceToken('manager-device', devDeviceJwt('dev-manager'))
    const wrapper = await mountDashboard()
    expect(allTabLabels(wrapper)).toEqual([...TABS_BEFORE, GUIDE_LABEL])
    wrapper.unmount()
  })

  it.each([
    ['印なし', false],
    ['印あり', true],
  ])('%s: 押すと ItTenkoGuide が描画される (既定のタブでは描画されない)', async (_name, marked) => {
    if (marked) noteDeviceToken('manager-device', devDeviceJwt('dev-manager'))
    const wrapper = await mountDashboard()
    expect(wrapper.find('[data-testid="it-guide"]').exists()).toBe(false)

    await wrapper.findAll('button').find(b => b.text() === GUIDE_LABEL)!.trigger('click')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="it-guide"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('「点呼簿 (Excel)」を押すと TenkoSheetView が出る', async () => {
    const wrapper = await mountDashboard()
    expect(wrapper.find('[data-testid="tenko-sheet"]').exists()).toBe(false)
    await wrapper.findAll('button').find(b => b.text() === '点呼簿 (Excel)')!.trigger('click')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="tenko-sheet"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('★「同意の記録」を押すと同意の記録の表 (BiometricConsentList) が出る', async () => {
    const wrapper = await mountDashboard()
    expect(wrapper.find('[data-testid="consent-list"]').exists()).toBe(false)
    await wrapper.findAll('button').find(b => b.text() === '同意の記録')!.trigger('click')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="consent-list"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('★「認証の履歴」を押すと認証の履歴 (AuthLogView) を席の鍵の口 (scope=manager-device) で出す', async () => {
    const wrapper = await mountDashboard()
    expect(wrapper.find('[data-testid="auth-log"]').exists()).toBe(false)
    await wrapper.findAll('button').find(b => b.text() === '認証の履歴')!.trigger('click')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="auth-log"]').attributes('data-scope')).toBe('manager-device')
    wrapper.unmount()
  })

  it('別のタブへ移ると ItTenkoGuide は消える', async () => {
    const wrapper = await mountDashboard()
    await wrapper.findAll('button').find(b => b.text() === GUIDE_LABEL)!.trigger('click')
    await wrapper.vm.$nextTick()
    await wrapper.findAll('button').find(b => b.text() === '点呼')!.trigger('click')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="it-guide"]').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('ManagerDashboard — 拠点カメラのタブ (管理者の画面と同じ 2 つ)', () => {
  const stubs = {
    CamLiveGrid: { name: 'CamLiveGrid', props: { seat: Boolean }, template: '<div data-testid="grid" :data-seat="String(seat)" />' },
    CamClipEvents: { name: 'CamClipEvents', props: { seat: Boolean }, template: '<div data-testid="events" :data-seat="String(seat)" />' },
  }
  const clickTab = async (wrapper: Awaited<ReturnType<typeof mountSuspended>>, label: string) => {
    await wrapper.findAll('div.bg-blue-100 > button').find(b => b.text() === label)!.trigger('click')
  }

  beforeEach(() => vi.clearAllMocks())

  it('「カメラ一覧」は運行管理者席の口で全カメラを映す', async () => {
    const wrapper = await mountSuspended(ManagerDashboard, { global: { stubs } })
    await clickTab(wrapper, 'カメラ一覧')
    expect(wrapper.find('[data-testid="grid"]').attributes('data-seat')).toBe('true')
    wrapper.unmount()
  })

  it('「拠点カメラの録画」は管理者ログインが無くても運行管理者席の口で見るだけの一覧を出す', async () => {
    const wrapper = await mountSuspended(ManagerDashboard, { global: { stubs } })
    await clickTab(wrapper, '拠点カメラの録画')
    expect(wrapper.find('[data-testid="events"]').attributes('data-seat')).toBe('true')
    wrapper.unmount()
  })
})

// URL (`?role=manager&tab=…`) からタブを開く (Refs yhonda-ohishi-alc/alc-app#676)。
// URL への書き戻しは index.vue が `update:tab` を受けて行う
describe('ManagerDashboard — initialTab と update:tab', () => {
  const stubs = { HealthBaselineManager: { template: '<div data-testid="baselines" />' }, TenkoScheduleManager: { template: '<div data-testid="schedules" />' } }
  const activeLabel = (wrapper: Awaited<ReturnType<typeof mountSuspended>>) =>
    wrapper.findAll('div.bg-blue-100 > button').find(b => b.classes().includes('bg-white'))?.text()

  beforeEach(() => vi.clearAllMocks())

  it('★ 既知の値 (baselines) ならそのタブ (健康基準) で開く。開いただけでは update:tab を出さない', async () => {
    const wrapper = await mountSuspended(ManagerDashboard, { props: { initialTab: 'baselines' }, global: { stubs } })
    await flush()
    expect(activeLabel(wrapper)).toBe('健康基準')
    expect(wrapper.find('[data-testid="baselines"]').exists()).toBe(true)
    expect(wrapper.emitted('update:tab')).toBeUndefined()
    wrapper.unmount()
  })

  it.each([['知らない値', 'nope'], ['未指定', undefined]])('%s なら点呼で開く', async (_name, initialTab) => {
    const wrapper = await mountSuspended(ManagerDashboard, { props: { initialTab }, global: { stubs } })
    await flush()
    expect(activeLabel(wrapper)).toBe('点呼')
    wrapper.unmount()
  })

  it('★ タブを替えると update:tab にその key を出す', async () => {
    const wrapper = await mountSuspended(ManagerDashboard, { global: { stubs } })
    await flush()
    await wrapper.findAll('div.bg-blue-100 > button').find(b => b.text() === '予定管理')!.trigger('click')
    expect(wrapper.emitted('update:tab')).toEqual([['schedules']])
    wrapper.unmount()
  })

  it('★ ?tab=ble_presence なら「スマホでログイン」で開き、BtLoginTab を出す (Refs ippoan/alc-app#1228)', async () => {
    const wrapper = await mountSuspended(ManagerDashboard, {
      props: { initialTab: 'ble_presence' }, global: { stubs: { ...stubs, BtLoginTab: { template: '<div data-testid="bt-login" />' } } },
    })
    await flush()
    expect(activeLabel(wrapper)).toBe('スマホでログイン')
    expect(wrapper.find('[data-testid="bt-login"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('initialTab が後から変わったらそのタブへ移る', async () => {
    const wrapper = await mountSuspended(ManagerDashboard, { props: { initialTab: 'tenko' }, global: { stubs } })
    await flush()
    await wrapper.setProps({ initialTab: 'schedules' })
    expect(activeLabel(wrapper)).toBe('予定管理')
    expect(wrapper.find('[data-testid="schedules"]').exists()).toBe(true)
    wrapper.unmount()
  })
})

// 点呼タブのいちばん上に「運行管理者の確認待ちの中断」を置き、どちらで操作しても他を引き直す (Refs #676)
describe('ManagerDashboard — 点呼タブの確認待ちの中断', () => {
  const refreshes = { unconfirmed: vi.fn(), summary: vi.fn(), viewer: vi.fn() }
  const stub = (name: string, testid: string, refresh: () => void) => ({
    name,
    emits: ['changed'],
    setup(_p: unknown, { expose }: { expose: (e: Record<string, unknown>) => void }) { expose({ refresh }) },
    template: `<div data-testid="${testid}" />`,
  })
  const stubs = {
    TenkoUnconfirmedInterrupts: stub('TenkoUnconfirmedInterrupts', 'stub-unconfirmed', refreshes.unconfirmed),
    TenkoDashboardSummary: stub('TenkoDashboardSummary', 'stub-summary', refreshes.summary),
    HubMeasurementsViewer: stub('HubMeasurementsViewer', 'stub-viewer', refreshes.viewer),
  }

  beforeEach(() => vi.clearAllMocks())

  it('確認待ちの中断が要約より上にあり、操作すると要約と一覧を、一覧の操作では要約と確認待ちを引き直す', async () => {
    const wrapper = await mountSuspended(ManagerDashboard, { props: { initialTab: 'tenko' }, global: { stubs } })
    await flush()
    const order = wrapper.findAll('[data-testid^="stub-"]').map(e => e.attributes('data-testid'))
    expect(order).toEqual(['stub-unconfirmed', 'stub-summary', 'stub-viewer'])

    wrapper.findComponent({ name: 'TenkoUnconfirmedInterrupts' }).vm.$emit('changed')
    expect(refreshes.summary).toHaveBeenCalledTimes(1)
    expect(refreshes.viewer).toHaveBeenCalledTimes(1)
    expect(refreshes.unconfirmed).not.toHaveBeenCalled()

    wrapper.findComponent({ name: 'HubMeasurementsViewer' }).vm.$emit('changed')
    expect(refreshes.summary).toHaveBeenCalledTimes(2)
    expect(refreshes.unconfirmed).toHaveBeenCalledTimes(1)
    expect(refreshes.viewer).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })
})

// 点呼タブの右上に点呼の企業設定の開閉の部品を置く (Refs yhonda-ohishi-alc/alc-app#676)。
// 開閉の検査は TenkoSettingsToggle.test.ts、中身は TenkoSettingsPanel.test.ts
describe('ManagerDashboard — 点呼タブの設定マーク', () => {
  const stubs = { TenkoSettingsToggle: { name: 'TenkoSettingsToggle', template: '<div data-testid="tenko-settings-toggle-stub" />' } }

  beforeEach(() => vi.clearAllMocks())

  it('点呼タブに開閉の部品を置く', async () => {
    const wrapper = await mountSuspended(ManagerDashboard, { props: { initialTab: 'tenko' }, global: { stubs } })
    await flush()
    expect(wrapper.find('[data-testid="tenko-settings-toggle-stub"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('点呼タブ以外には置かない', async () => {
    const wrapper = await mountSuspended(ManagerDashboard, { props: { initialTab: 'it_guide' }, global: { stubs } })
    await flush()
    expect(wrapper.find('[data-testid="tenko-settings-toggle-stub"]').exists()).toBe(false)
    wrapper.unmount()
  })
})

// 旧検知機の無いテナントではタブを隠す (Refs ippoan/alc-app#1114)。出す条件 a〜c は ManagerDashboard.vue のタブの定義の所
describe('ManagerDashboard — 「旧検知機」タブは要る所にだけ出す', () => {
  const stubs = { LegacyAlcRecords: { template: '<div data-testid="legacy" />' } }
  type Wrapper = Awaited<ReturnType<typeof mountSuspended>>
  const labels = (w: Wrapper) => w.findAll('div.bg-blue-100 > button').map(b => b.text())
  const active = (w: Wrapper) => w.findAll('div.bg-blue-100 > button').find(b => b.classes().includes('bg-white'))?.text()
  async function open(initialTab?: string) {
    const w = await mountSuspended(ManagerDashboard, { props: { initialTab }, global: { stubs } })
    await flush()
    await w.vm.$nextTick()
    return w
  }
  beforeEach(async () => {
    localStorage.clear()
    await saveLegacyAlcDirs(['', ''])
    getLegacyAlcSource.mockReset().mockResolvedValue({ present: false })
  })

  it('★ どれでもなければ出ない。既定のタブは点呼のまま', async () => {
    const w = await open()
    expect(labels(w)).not.toContain('旧検知機')
    expect(active(w)).toBe('点呼')
    w.unmount()
  })

  it('★ a. テナントに旧検知機の PC が在れば、拠点カメラの録画の隣に出る。取れるまでは出さない', async () => {
    let answer!: (v: { present: boolean }) => void
    getLegacyAlcSource.mockReturnValue(new Promise((r) => { answer = r }))
    const w = await open()
    expect(labels(w)).not.toContain('旧検知機')
    answer({ present: true })
    await flush()
    expect(labels(w)[labels(w).indexOf('拠点カメラの録画') + 1]).toBe('旧検知機')
    expect(active(w)).toBe('点呼')
    w.unmount()
  })

  it('★ b. この PC にフォルダが保存してあれば出る', async () => {
    await saveLegacyAlcDirs(['', 'X:\\sample'])
    const w = await open()
    expect(labels(w)).toContain('旧検知機')
    w.unmount()
    await saveLegacyAlcDirs(['', ''])
  })

  it('★ c. URL の tab=legacy_alc で開けば出て、その中身で開く。ほかのタブへ移っても、この画面の間は残る', async () => {
    const w = await open('legacy_alc')
    expect(active(w)).toBe('旧検知機')
    expect(w.find('[data-testid="legacy"]').exists()).toBe(true)
    await w.findAll('div.bg-blue-100 > button').find(b => b.text() === '点呼')!.trigger('click')
    expect(labels(w)).toContain('旧検知機')
    w.unmount()
  })

  it('★ 開いている間にフォルダを消しても、ほかのタブへ移るまでは隠さない', async () => {
    await saveLegacyAlcDirs(['X:\\sample', ''])
    const w = await open()
    await w.findAll('div.bg-blue-100 > button').find(b => b.text() === '旧検知機')!.trigger('click')
    await saveLegacyAlcDirs(['', ''])
    await w.vm.$nextTick()
    expect(active(w)).toBe('旧検知機')
    await w.findAll('div.bg-blue-100 > button').find(b => b.text() === '点呼')!.trigger('click')
    expect(labels(w)).not.toContain('旧検知機')
    w.unmount()
  })
})

describe('ManagerDashboard — 遠隔点呼の指示事項 (Refs ippoan/alc-app#1317)', () => {
  it('★ 「指示事項」タブに、登録の枠 (履歴付き) と、伝えた指示事項の一覧を出す。「遠隔点呼」タブには出さない', async () => {
    const wrapper = await mountSuspended(ManagerDashboard, {
      props: { initialTab: 'remote_tenko' },
      global: { stubs: {
        TenkoRemoteAdminView: { template: '<div />' },
        RemoteInstructionCard: { name: 'RemoteInstructionCard', props: { history: Boolean }, template: '<div />' },
        DeliveredInstructions: { name: 'DeliveredInstructions', template: '<div />' },
      } },
    })
    expect(wrapper.findComponent({ name: 'RemoteInstructionCard' }).exists()).toBe(false)
    await wrapper.findAll('button').find(b => b.text() === '指示事項')!.trigger('click')
    expect(wrapper.findComponent({ name: 'RemoteInstructionCard' }).props('history')).toBe(true)
    expect(wrapper.findComponent({ name: 'DeliveredInstructions' }).exists()).toBe(true)
    expect(wrapper.emitted('update:tab')).toEqual([['instructions']])
    wrapper.unmount()
  })
})
