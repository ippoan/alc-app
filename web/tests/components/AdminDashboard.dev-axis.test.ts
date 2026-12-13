import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref, nextTick } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import AdminDashboard from '~/components/AdminDashboard.vue'
import { isAdminDevAxisOn, setAdminDevAxis } from '~/utils/admin-dev-axis'
import { noteDeviceToken, type DeviceTokenKind } from '~/utils/token-selection'
import { devDeviceJwt } from '../helpers/dummy-jwt'

// システム管理者の画面の「本番 / 開発用の記録」の切替 (Refs ippoan/alc-app#983)。
// 開発者の Google ログインのときだけ出し (端末は問わない)、開発用のときは目立つ帯を出してタブを作り直す

const DEVELOPER = 'm.tama.ramu@gmail.com'
const user = ref<{ email: string } | null>(null)
mockNuxtImport('useAuth', () => () => ({ user, logout: vi.fn() }))
mockNuxtImport('useWebRtc', () => () => ({
  isConnected: ref(false), isPeerConnected: ref(false), remoteStream: ref(null), error: ref(null),
  connect: vi.fn(), disconnect: vi.fn(),
}))
mockNuxtImport('useSysAdminScreenRooms', () => () => ({
  rooms: ref<string[]>([]), start: vi.fn(), stop: vi.fn(), reload: vi.fn(async () => true), token: () => 'admin-jwt',
}))

const KINDS: DeviceTokenKind[] = ['kiosk', 'manager-device', 'bp-station']

beforeEach(() => {
  user.value = { email: DEVELOPER }
})

afterEach(() => {
  setAdminDevAxis(false)
  for (const kind of KINDS) noteDeviceToken(kind, null)
  localStorage.clear()
  sessionStorage.clear()
  useState('admin-dev-axis').value = false
})

async function mountDashboard() {
  // 切替は部品 DevAxisToggle に切り出した (運行管理者の画面と共有)。shallow でも部品の中身は描く
  return mountSuspended(AdminDashboard, { props: { initialTab: 'employees' }, shallow: true, global: { stubs: { DevAxisToggle: false } } })
}

describe('AdminDashboard — 本番 / 開発用の記録の切替', () => {
  it.each([
    { kind: 'kiosk' as const, email: DEVELOPER, shown: true },
    { kind: 'manager-device' as const, email: DEVELOPER, shown: true },
    { kind: null, email: DEVELOPER, shown: true },
    { kind: 'bp-station' as const, email: DEVELOPER, shown: true },
    { kind: 'kiosk' as const, email: 'ohishi.yoshitaka.honda@ohishiunyusouko', shown: false },
    { kind: null, email: 'ohishi.yoshitaka.honda@ohishiunyusouko.com', shown: false },
    { kind: 'kiosk' as const, email: 'someone@example.com', shown: false },
    { kind: null, email: 'someone@example.com', shown: false },
  ])('端末の印=$kind × $email → 切替を出す: $shown', async ({ kind, email, shown }) => {
    if (kind) noteDeviceToken(kind, devDeviceJwt(kind))
    user.value = { email }
    const w = await mountDashboard()
    expect(w.find('[data-testid="admin-dev-axis-toggle"]').exists()).toBe(shown)
    w.unmount()
  })

  it('未ログインでは出さない', async () => {
    user.value = null
    const w = await mountDashboard()
    expect(w.find('[data-testid="admin-dev-axis-toggle"]').exists()).toBe(false)
    w.unmount()
  })

  it('★ 開発用を選ぶと帯が出て状態が api 側にも入り、タブを作り直す。本番に戻すと消える', async () => {
    noteDeviceToken('kiosk', devDeviceJwt('kiosk'))
    const w = await mountDashboard()
    expect(w.find('[data-testid="admin-dev-axis-banner"]').exists()).toBe(false)
    const before = w.findComponent({ name: 'EmployeeList' })
    expect(before.exists()).toBe(true)

    await w.find('[data-testid="admin-dev-axis-dev"]').trigger('click')
    expect(isAdminDevAxisOn()).toBe(true)
    expect(w.find('[data-testid="admin-dev-axis-banner"]').text())
      .toBe('開発用の記録を表示しています (見るだけです。変更はできません)')
    const after = w.findComponent({ name: 'EmployeeList' })
    expect(after.exists()).toBe(true)
    expect(after.vm).not.toBe(before.vm)

    await w.find('[data-testid="admin-dev-axis-prod"]').trigger('click')
    expect(isAdminDevAxisOn()).toBe(false)
    expect(w.find('[data-testid="admin-dev-axis-banner"]').exists()).toBe(false)
    w.unmount()
  })

  it('★ 本番の端末 (印なし) でも開発用を選べ、ログアウトしたら本番に戻す', async () => {
    const w = await mountDashboard()
    await w.find('[data-testid="admin-dev-axis-dev"]').trigger('click')
    expect(isAdminDevAxisOn()).toBe(true)

    user.value = null
    await nextTick()
    await nextTick()
    expect(isAdminDevAxisOn()).toBe(false)
    expect(w.find('[data-testid="admin-dev-axis-toggle"]').exists()).toBe(false)
    expect(w.find('[data-testid="admin-dev-axis-banner"]').exists()).toBe(false)
    w.unmount()
  })

  it('端末の印が外れても (Google の開発者ログインのまま) 開発用のまま', async () => {
    noteDeviceToken('kiosk', devDeviceJwt('kiosk'))
    const w = await mountDashboard()
    await w.find('[data-testid="admin-dev-axis-dev"]').trigger('click')
    noteDeviceToken('kiosk', null)
    await nextTick()
    expect(isAdminDevAxisOn()).toBe(true)
    expect(w.find('[data-testid="admin-dev-axis-toggle"]').exists()).toBe(true)
    w.unmount()
  })

  it('開発用が残ったまま開発者でないログインで開いたら本番に戻す', async () => {
    noteDeviceToken('kiosk', devDeviceJwt('kiosk'))
    setAdminDevAxis(true)
    useState('admin-dev-axis').value = true
    user.value = { email: 'someone@example.com' }
    const w = await mountDashboard()
    expect(isAdminDevAxisOn()).toBe(false)
    expect(w.find('[data-testid="admin-dev-axis-banner"]').exists()).toBe(false)
    w.unmount()
  })

  it.each([
    'someone@example.com',
    'ohishi.yoshitaka.honda@ohishiunyusouko',
  ])('★ ログインが Google の開発者でなくなったら (同じ画面のまま) 本番に戻す: %s', async (email) => {
    noteDeviceToken('kiosk', devDeviceJwt('kiosk'))
    const w = await mountDashboard()
    await w.find('[data-testid="admin-dev-axis-dev"]').trigger('click')
    user.value = { email }
    await nextTick()
    expect(isAdminDevAxisOn()).toBe(false)
    w.unmount()
  })
})
