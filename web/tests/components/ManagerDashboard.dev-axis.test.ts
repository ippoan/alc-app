import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import ManagerDashboard from '~/components/ManagerDashboard.vue'
import { isAdminDevAxisOn, setAdminDevAxis } from '~/utils/admin-dev-axis'

// 運行管理者の画面の「本番 / 開発用の記録」の切替 (Refs ippoan/alc-app#983)。
// システム管理者の画面と同じ部品・同じ状態。席の鍵で送るタブでは帯を「このタブは本番の記録です」にする

const DEVELOPER = 'm.tama.ramu@gmail.com'
const user = ref<{ email: string } | null>(null)
mockNuxtImport('useAuth', () => () => ({ user, logout: vi.fn() }))

const stubs = {
  TenkoDashboardSummary: { name: 'TenkoDashboardSummary', template: '<div data-testid="summary" />', methods: { refresh() {} } },
  HubMeasurementsViewer: { name: 'HubMeasurementsViewer', template: '<div />' },
  EmployeeList: { name: 'EmployeeList', template: '<div />' },
  TenkoScheduleManager: { name: 'TenkoScheduleManager', template: '<div />' },
  HealthBaselineManager: { name: 'HealthBaselineManager', template: '<div />' },
  AlertMailManager: { name: 'AlertMailManager', template: '<div />' },
  LineworksNoticeManager: { name: 'LineworksNoticeManager', template: '<div />' },
  CamLiveGrid: { name: 'CamLiveGrid', template: '<div />' },
  CamClipEvents: { name: 'CamClipEvents', template: '<div />' },
  LegacyAlcRecords: { name: 'LegacyAlcRecords', template: '<div />' },
  AuthLogView: { name: 'AuthLogView', template: '<div />' },
}

beforeEach(() => {
  user.value = { email: DEVELOPER }
})

afterEach(() => {
  setAdminDevAxis(false)
  sessionStorage.clear()
  useState('admin-dev-axis').value = false
})

async function mountDashboard(initialTab?: string) {
  return mountSuspended(ManagerDashboard, { props: { initialTab }, global: { stubs } })
}

describe('ManagerDashboard — 本番 / 開発用の記録の切替', () => {
  it.each([
    { email: DEVELOPER, shown: true },
    { email: 'someone@example.com', shown: false },
    { email: null, shown: false },
  ])('$email → 切替を出す: $shown', async ({ email, shown }) => {
    user.value = email ? { email } : null
    const w = await mountDashboard()
    expect(w.find('[data-testid="admin-dev-axis-toggle"]').exists()).toBe(shown)
    w.unmount()
  })

  it('★ 開発用を選ぶと状態が入り、帯が出て、タブの中身を作り直す', async () => {
    const w = await mountDashboard()
    const before = w.findComponent({ name: 'TenkoDashboardSummary' })
    expect(before.exists()).toBe(true)

    await w.find('[data-testid="admin-dev-axis-dev"]').trigger('click')
    expect(isAdminDevAxisOn()).toBe(true)
    expect(w.find('[data-testid="admin-dev-axis-banner"]').exists()).toBe(true)
    const after = w.findComponent({ name: 'TenkoDashboardSummary' })
    expect(after.exists()).toBe(true)
    expect(after.vm).not.toBe(before.vm)
    w.unmount()
  })

  it.each([
    ['employees', true],
    ['cam_live', true],
    ['cam_clips', true],
    ['legacy_alc', true],
    ['auth_log', true],
    ['alert_mail', true],
    ['lineworks_notice', true],
    ['tenko', false],
    ['license', false],
  ])('★ タブ %s → 本番のみの帯: %s', async (tab, prodOnly) => {
    setAdminDevAxis(true)
    useState('admin-dev-axis').value = true
    const w = await mountDashboard(tab)
    expect(w.find('[data-testid="admin-dev-axis-prod-only"]').exists()).toBe(prodOnly)
    expect(w.find('[data-testid="admin-dev-axis-banner"]').exists()).toBe(!prodOnly)
    expect(w.find('[data-testid="admin-dev-axis-shared"]').exists()).toBe(false)
    w.unmount()
  })

  it('★ 健康基準のタブは「本番と開発用で共通です」の帯 (開発用の帯・本番のみの帯は出さない)', async () => {
    setAdminDevAxis(true)
    useState('admin-dev-axis').value = true
    const w = await mountDashboard('baselines')
    expect(w.find('[data-testid="admin-dev-axis-shared"]').text())
      .toBe('健康基準は本番と開発用で共通です (変更は両方に効きます)')
    expect(w.find('[data-testid="admin-dev-axis-banner"]').exists()).toBe(false)
    expect(w.find('[data-testid="admin-dev-axis-prod-only"]').exists()).toBe(false)
    w.unmount()
  })

  it('★ 予定管理のタブは「開発用の予定を表示しています (予定は作成・変更できます…)」の帯', async () => {
    setAdminDevAxis(true)
    useState('admin-dev-axis').value = true
    const w = await mountDashboard('schedules')
    expect(w.find('[data-testid="admin-dev-axis-schedules"]').text())
      .toBe('開発用の予定を表示しています (予定は作成・変更できます。作った予定は開発用の端末の点呼で使われます)')
    expect(w.find('[data-testid="admin-dev-axis-banner"]').exists()).toBe(false)
    expect(w.find('[data-testid="admin-dev-axis-prod-only"]').exists()).toBe(false)
    w.unmount()
  })

  it('システム管理者の画面で選んだ状態がそのまま出る (状態は 1 つ)', async () => {
    setAdminDevAxis(true)
    useState('admin-dev-axis').value = true
    const w = await mountDashboard('tenko')
    expect(w.find('[data-testid="admin-dev-axis-dev"]').classes()).toContain('bg-amber-500')
    w.unmount()
  })
})
