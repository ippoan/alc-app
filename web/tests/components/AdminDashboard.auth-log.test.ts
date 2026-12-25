import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import AdminDashboard from '~/components/AdminDashboard.vue'

// 管理画面のタブ「認証の履歴」: 押すと全端末・今日の認証の履歴 (AuthLogView) を出す

mockNuxtImport('useAuth', () => () => ({ user: ref({ email: 'admin@example.com' }), logout: vi.fn() }))
mockNuxtImport('useWebRtc', () => () => ({
  isConnected: ref(false), isPeerConnected: ref(false), remoteStream: ref(null), error: ref(null),
  connect: vi.fn(), disconnect: vi.fn(),
}))
mockNuxtImport('useSysAdminScreenRooms', () => () => ({
  rooms: ref<string[]>([]),
  start: vi.fn(),
  stop: vi.fn(),
  reload: vi.fn(async () => true),
  token: () => 'admin-jwt',
}))

async function mountDashboard(initialTab?: string) {
  return mountSuspended(AdminDashboard, { props: { initialTab }, shallow: true })
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('AdminDashboard — 認証の履歴タブ', () => {
  it('★ タブ「認証の履歴」が「端末の指静脈」の直後にあり、押すと AuthLogView を出す', async () => {
    const w = await mountDashboard()
    const labels = w.findAll('button').map(b => b.text())
    const i = labels.indexOf('認証の履歴')
    expect(i).toBeGreaterThan(-1)
    expect(labels[i - 1]).toBe('端末の指静脈')
    expect(w.findComponent({ name: 'AuthLogView' }).exists()).toBe(false)
    await w.findAll('button')[i]!.trigger('click')
    expect(w.findComponent({ name: 'AuthLogView' }).exists()).toBe(true)
    expect(w.emitted('update:tab')!.at(-1)).toEqual(['auth_log'])
    w.unmount()
  })

  it('?tab=auth_log で直接開ける (URL は書き換えない)', async () => {
    const w = await mountDashboard('auth_log')
    expect(w.findComponent({ name: 'AuthLogView' }).exists()).toBe(true)
    expect(w.emitted('update:tab')).toBeUndefined()
    w.unmount()
  })

  it('★ 旧い ?tab=vein_auth_log で来たら認証の履歴を開き、URL も auth_log に直す', async () => {
    const w = await mountDashboard('vein_auth_log')
    expect(w.findComponent({ name: 'AuthLogView' }).exists()).toBe(true)
    expect(w.emitted('update:tab')!.at(-1)).toEqual(['auth_log'])
    w.unmount()
  })

  it('同じ画面のまま initialTab (URL の ?tab=) が変わると、そのタブへ切り替わる', async () => {
    const w = await mountDashboard('auth_log')
    await w.setProps({ initialTab: 'cam_live' })
    expect(w.findComponent({ name: 'AuthLogView' }).exists()).toBe(false)
    expect(w.findComponent({ name: 'CamLiveGrid' }).exists()).toBe(true)
    expect(w.emitted('update:tab')!.at(-1)).toEqual(['cam_live'])
    w.unmount()
  })
})

// アルコール検知メール・点呼の異常メールのタブを「通知メール」1 つに統合した
describe('AdminDashboard — 通知メールタブ', () => {
  it('★ タブは「通知メール」1 つで、旧い「アルコール検知メール」「点呼の異常メール」は無い', async () => {
    const w = await mountDashboard()
    const labels = w.findAll('button').map(b => b.text())
    expect(labels).toContain('通知メール')
    expect(labels).not.toContain('アルコール検知メール')
    expect(labels).not.toContain('点呼の異常メール')
    w.unmount()
  })

  it('すぐ右が「LINE WORKS 通知」で、?tab=lineworks_notice で開く (管理者の鍵)', async () => {
    const w = await mountDashboard('lineworks_notice')
    const labels = w.findAll('button').map(b => b.text())
    expect(labels[labels.indexOf('通知メール') + 1]).toBe('LINE WORKS 通知')
    // 名前の無い着信 (既定)・点呼簿の振り分け・不具合報告の 3 つ。どれも管理者の鍵
    expect(w.findAllComponents({ name: 'LineworksNoticeManager' }).map(c => [c.props('scope'), c.props('group')]))
      .toEqual([['admin', 'phone-unnamed'], ['admin', 'tenko-sheet'], ['admin', 'bug-report']])
    w.unmount()
  })

  it('★ 旧い ?tab=tenko_anomaly_mail で来たら通知メールを開き、URL も alert_mail に直す', async () => {
    const w = await mountDashboard('tenko_anomaly_mail')
    expect(w.findComponent({ name: 'AlertMailManager' }).exists()).toBe(true)
    expect(w.emitted('update:tab')!.at(-1)).toEqual(['alert_mail'])
    w.unmount()
  })
})
