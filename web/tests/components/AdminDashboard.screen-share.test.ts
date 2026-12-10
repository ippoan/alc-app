import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import AdminDashboard from '~/components/AdminDashboard.vue'

// システム管理者タブに、画面共有のアプリ (alc-share.ippoan.org) から届いた画面共有を知らせる:
// どのタブを開いていても、タブのバッジ・上の帯・新しく届いたときの音で出す

mockNuxtImport('useAuth', () => () => ({ user: ref({ email: 'admin@example.com' }), logout: vi.fn() }))
mockNuxtImport('useWebRtc', () => () => ({
  isConnected: ref(false), isPeerConnected: ref(false), remoteStream: ref(null), error: ref(null),
  connect: vi.fn(), disconnect: vi.fn(),
}))

const activeRoomsRef = ref<string[]>([])
const startMock = vi.fn()
const stopMock = vi.fn()
const reloadMock = vi.fn(async () => true)
mockNuxtImport('useActiveRooms', () => () => ({
  activeRooms: activeRoomsRef,
  start: startMock,
  stop: stopMock,
  reload: reloadMock,
}))

const chime = vi.hoisted(() => ({ play: vi.fn() }))
vi.mock('~/utils/chime', () => ({ playChime: chime.play }))

type Wrapper = Awaited<ReturnType<typeof mountSuspended>>
const badge = (w: Wrapper) => w.find('[data-testid="admin-screen-share-badge"]')
const banner = (w: Wrapper) => w.find('[data-testid="admin-screen-share-banner"]')

async function mountDashboard(initialTab?: string) {
  return mountSuspended(AdminDashboard, { props: { initialTab }, shallow: true })
}

beforeEach(() => {
  vi.clearAllMocks()
  activeRoomsRef.value = []
})

describe('AdminDashboard — 画面共有の知らせ', () => {
  it('★ 部屋の一覧の購読を張り、外れるときに手放す', async () => {
    const w = await mountDashboard()
    expect(startMock).toHaveBeenCalledTimes(1)
    expect(reloadMock).toHaveBeenCalledTimes(1)
    w.unmount()
    expect(stopMock).toHaveBeenCalledTimes(1)
  })

  it('★ システム管理者向け (screen-sys-) が届いたら、バッジと帯を出し音を鳴らす。運行管理者席向けでは出さない', async () => {
    const w = await mountDashboard()
    expect(badge(w).exists()).toBe(false)
    expect(banner(w).exists()).toBe(false)

    activeRoomsRef.value = ['screen-a', 'session-1']
    await w.vm.$nextTick()
    expect(badge(w).exists()).toBe(false)
    expect(chime.play).not.toHaveBeenCalled()

    activeRoomsRef.value = ['screen-a', 'screen-sys-1']
    await w.vm.$nextTick()
    expect(badge(w).text()).toBe('1')
    expect(banner(w).text()).toContain('(1 件)')
    expect(chime.play).toHaveBeenCalledTimes(1)

    // 同じ部屋のままの更新では鳴らさない。消えたら鳴らさない
    activeRoomsRef.value = ['screen-sys-1', 'session-2']
    await w.vm.$nextTick()
    expect(chime.play).toHaveBeenCalledTimes(1)
    activeRoomsRef.value = []
    await w.vm.$nextTick()
    expect(chime.play).toHaveBeenCalledTimes(1)
    expect(badge(w).exists()).toBe(false)
    w.unmount()
  })

  it('★ 帯の「見る」で画面共有タブを開き、そこでは帯を出さない (バッジは残す)', async () => {
    activeRoomsRef.value = ['screen-sys-1']
    const w = await mountDashboard()
    await w.vm.$nextTick()
    await banner(w).find('button').trigger('click')
    expect(banner(w).exists()).toBe(false)
    expect(badge(w).text()).toBe('1')
    expect(w.findComponent({ name: 'ScreenShareAdminView' }).props('target')).toBe('sysadmin')
    expect(w.emitted('update:tab')!.at(-1)).toEqual(['screen_share'])
    w.unmount()
  })

  it('?tab=screen_share で画面共有タブを直接開ける', async () => {
    const w = await mountDashboard('screen_share')
    expect(w.findComponent({ name: 'ScreenShareAdminView' }).exists()).toBe(true)
    w.unmount()
  })
})
