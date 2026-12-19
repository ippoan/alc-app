import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import TenkoDeskLogin from '~/components/TenkoDeskLogin.vue'

const keptUntil = ref<number | null>(null)
const login = vi.fn()
const end = vi.fn()
const loginWithLineworks = vi.fn()
mockNuxtImport('useDeskLoginControls', () => () => ({ keptUntil, login, loginWithLineworks, end }))
const user = ref<{ name: string, email: string } | null>(null)
mockNuxtImport('useAuth', () => () => ({ user }))
const alarm = ref(false)
const vein = ref(false)
mockNuxtImport('useAlarmDevice', () => () => ({ isConnected: alarm }))
mockNuxtImport('useVeinSerial', () => () => ({ isConnected: vein }))

describe('TenkoDeskLogin', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    keptUntil.value = user.value = null
    alarm.value = vein.value = false
  })

  const icon = '[data-testid="tenko-desk-login-icon"]'
  const panel = '[data-testid="tenko-desk-login-panel"]'

  it('★ ふだんは小さなアイコンだけで、押すと説明とボタンを出す。機体のある席ではアイコンも出さない', async () => {
    const w = await mountSuspended(TenkoDeskLogin)
    expect(w.find(panel).exists()).toBe(false)
    expect(w.text()).toBe('')
    await w.find(icon).trigger('click')
    expect(w.find(panel).text()).toContain('共用のパソコンでは使わないでください')
    await w.find('[data-testid="tenko-desk-login-start"]').trigger('click')
    expect(login).toHaveBeenCalledTimes(1)
    await w.find(icon).trigger('click')
    expect(w.find(panel).exists()).toBe(false)
    vein.value = true
    await w.vm.$nextTick()
    expect(w.find(icon).exists()).toBe(false)
    w.unmount()
  })

  it('★ LINE WORKS でも始められる。会社は前回の値を出し、空なら始めない', async () => {
    localStorage.setItem('alc:lineworks-address', 'example')
    const w = await mountSuspended(TenkoDeskLogin)
    await w.find(icon).trigger('click')
    const input = w.find<HTMLInputElement>('[data-testid="tenko-desk-login-lw-address"]')
    expect(input.element.value).toBe('example')
    await input.setValue('  ')
    expect(w.find('[data-testid="tenko-desk-login-lw"]').attributes('disabled')).toBeDefined()
    await w.find('form').trigger('submit')
    expect(loginWithLineworks).not.toHaveBeenCalled()
    await input.setValue(' user@example ')
    await w.find('form').trigger('submit')
    expect(loginWithLineworks).toHaveBeenCalledWith('user@example')
    localStorage.clear()
    w.unmount()
  })

  it('★ 保っている間は機体があってもアイコンを出し、名前 (無ければメール)・期限 (日本時間) とやめるボタンを出す', async () => {
    keptUntil.value = Date.parse('2026-12-20T04:00:00+09:00')
    user.value = { name: 'テスト太郎', email: 't@example.com' }
    alarm.value = true
    const w = await mountSuspended(TenkoDeskLogin)
    expect(w.find(icon).attributes('title')).toBe('ログインを 12/20 4:00 まで保っています')
    await w.find(icon).trigger('click')
    expect(w.text()).toContain('テスト太郎さんのログインを 12/20 4:00 まで保っています')
    user.value = { name: '', email: 't@example.com' }
    await w.vm.$nextTick()
    expect(w.text()).toContain('t@example.com')
    await w.find('[data-testid="tenko-desk-login-end"]').trigger('click')
    expect(end).toHaveBeenCalledTimes(1)
    expect(w.find(panel).exists()).toBe(false)
    w.unmount()
  })
})
