import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import TenkoDeskLogin from '~/components/TenkoDeskLogin.vue'

const keptUntil = ref<number | null>(null)
const login = vi.fn()
const end = vi.fn()
mockNuxtImport('useDeskLoginControls', () => () => ({ keptUntil, login, end }))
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
  afterEach(() => { vi.useRealTimers() })

  it('★ 機体の無い PC にだけ、少し待ってから案内を出す', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const w = await mountSuspended(TenkoDeskLogin)
    expect(w.find('[data-testid="tenko-desk-login"]').exists()).toBe(false)
    vi.advanceTimersByTime(5000)
    await w.vm.$nextTick()
    await w.find('[data-testid="tenko-desk-login-start"]').trigger('click')
    expect(login).toHaveBeenCalledTimes(1)
    vein.value = true
    await w.vm.$nextTick()
    expect(w.find('[data-testid="tenko-desk-login"]').exists()).toBe(false)
    w.unmount()
  })

  it('★ 保っている間は名前 (無ければメール) と期限 (日本時間) を出し、やめられる', async () => {
    keptUntil.value = Date.parse('2026-12-20T04:00:00+09:00')
    user.value = { name: 'テスト太郎', email: 't@example.com' }
    const w = await mountSuspended(TenkoDeskLogin)
    expect(w.text()).toContain('テスト太郎さんのログインを 12/20 4:00 まで保っています')
    user.value = { name: '', email: 't@example.com' }
    await w.vm.$nextTick()
    expect(w.text()).toContain('t@example.com')
    await w.find('[data-testid="tenko-desk-login-end"]').trigger('click')
    expect(end).toHaveBeenCalledTimes(1)
    w.unmount()
  })
})
