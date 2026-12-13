import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import DevAxisToggle from '~/components/DevAxisToggle.vue'
import { isAdminDevAxisOn, setAdminDevAxis } from '~/utils/admin-dev-axis'

// 「本番 / 開発用の記録」の切替の部品 (システム管理者の画面と運行管理者の画面で共有。Refs ippoan/alc-app#983)

const DEVELOPER = 'm.tama.ramu@gmail.com'
const user = ref<{ email: string } | null>(null)
mockNuxtImport('useAuth', () => () => ({ user, logout: vi.fn() }))

beforeEach(() => {
  user.value = { email: DEVELOPER }
})

afterEach(() => {
  setAdminDevAxis(false)
  sessionStorage.clear()
  useState('admin-dev-axis').value = false
})

const DEV_BANNER = '開発用の記録を表示しています (見るだけです。変更はできません)'
const PROD_ONLY = 'このタブは本番の記録です (切替の対象外)'
const SHARED = '健康基準は本番と開発用で共通です (変更は両方に効きます)'

describe('DevAxisToggle', () => {
  it.each([
    { email: DEVELOPER, shown: true },
    { email: 'someone@example.com', shown: false },
    { email: null, shown: false },
  ])('$email → 出す: $shown', async ({ email, shown }) => {
    user.value = email ? { email } : null
    const w = await mountSuspended(DevAxisToggle)
    expect(w.find('[data-testid="admin-dev-axis-toggle"]').exists()).toBe(shown)
    w.unmount()
  })

  it('★ 押すと状態が変わり change が出る。開発用の帯は開発用のときだけ', async () => {
    const w = await mountSuspended(DevAxisToggle)
    expect(w.find('[data-testid="admin-dev-axis-banner"]').exists()).toBe(false)

    await w.find('[data-testid="admin-dev-axis-dev"]').trigger('click')
    expect(isAdminDevAxisOn()).toBe(true)
    expect(w.emitted('change')).toEqual([[true]])
    expect(w.find('[data-testid="admin-dev-axis-banner"]').text()).toBe(DEV_BANNER)
    expect(w.find('[data-testid="admin-dev-axis-prod-only"]').exists()).toBe(false)

    await w.find('[data-testid="admin-dev-axis-prod"]').trigger('click')
    expect(isAdminDevAxisOn()).toBe(false)
    expect(w.emitted('change')).toEqual([[true], [false]])
    expect(w.find('[data-testid="admin-dev-axis-banner"]').exists()).toBe(false)
    w.unmount()
  })

  it('★ prodOnly のタブでは開発用でも「このタブは本番の記録です」を出す (本番では何も出さない)', async () => {
    const w = await mountSuspended(DevAxisToggle, { props: { prodOnly: true } })
    expect(w.find('[data-testid="admin-dev-axis-prod-only"]').exists()).toBe(false)
    await w.find('[data-testid="admin-dev-axis-dev"]').trigger('click')
    expect(w.find('[data-testid="admin-dev-axis-prod-only"]').text()).toBe(PROD_ONLY)
    expect(w.find('[data-testid="admin-dev-axis-banner"]').exists()).toBe(false)
    w.unmount()
  })

  it('★ shared のタブ (健康基準) では開発用のとき「本番と開発用で共通です」を出す (本番では何も出さない)', async () => {
    const w = await mountSuspended(DevAxisToggle, { props: { shared: true } })
    expect(w.find('[data-testid="admin-dev-axis-shared"]').exists()).toBe(false)
    await w.find('[data-testid="admin-dev-axis-dev"]').trigger('click')
    expect(w.find('[data-testid="admin-dev-axis-shared"]').text()).toBe(SHARED)
    expect(w.find('[data-testid="admin-dev-axis-banner"]').exists()).toBe(false)
    expect(w.find('[data-testid="admin-dev-axis-prod-only"]').exists()).toBe(false)
    w.unmount()
  })
})
