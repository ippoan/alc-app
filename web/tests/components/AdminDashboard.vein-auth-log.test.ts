import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import AdminDashboard from '~/components/AdminDashboard.vue'

// 管理画面のタブ「指静脈の履歴」: 押すと全端末・今日の指静脈の履歴 (VeinAuthLogView) を出す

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

describe('AdminDashboard — 指静脈の履歴タブ', () => {
  it('★ タブ「指静脈の履歴」が「端末の指静脈」の直後にあり、押すと VeinAuthLogView を出す', async () => {
    const w = await mountDashboard()
    const labels = w.findAll('button').map(b => b.text())
    const i = labels.indexOf('指静脈の履歴')
    expect(i).toBeGreaterThan(-1)
    expect(labels[i - 1]).toBe('端末の指静脈')
    expect(w.findComponent({ name: 'VeinAuthLogView' }).exists()).toBe(false)
    await w.findAll('button')[i]!.trigger('click')
    expect(w.findComponent({ name: 'VeinAuthLogView' }).exists()).toBe(true)
    expect(w.emitted('update:tab')!.at(-1)).toEqual(['vein_auth_log'])
    w.unmount()
  })

  it('?tab=vein_auth_log で直接開ける', async () => {
    const w = await mountDashboard('vein_auth_log')
    expect(w.findComponent({ name: 'VeinAuthLogView' }).exists()).toBe(true)
    w.unmount()
  })

  it('同じ画面のまま initialTab (URL の ?tab=) が変わると、そのタブへ切り替わる', async () => {
    const w = await mountDashboard('vein_auth_log')
    await w.setProps({ initialTab: 'cam_live' })
    expect(w.findComponent({ name: 'VeinAuthLogView' }).exists()).toBe(false)
    expect(w.findComponent({ name: 'CamLiveGrid' }).exists()).toBe(true)
    expect(w.emitted('update:tab')!.at(-1)).toEqual(['cam_live'])
    w.unmount()
  })
})
