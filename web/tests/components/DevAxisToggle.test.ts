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
const SCHEDULES = '開発用の予定を表示しています (予定は作成・変更できます。作った予定は開発用の端末の点呼で使われます)'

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

  const BANNER_IDS = ['admin-dev-axis-banner', 'admin-dev-axis-prod-only', 'admin-dev-axis-shared', 'admin-dev-axis-schedules']

  it.each([
    ['prod-only', 'admin-dev-axis-prod-only', PROD_ONLY],
    ['shared', 'admin-dev-axis-shared', SHARED],
    ['schedules', 'admin-dev-axis-schedules', SCHEDULES],
    ['dev', 'admin-dev-axis-banner', DEV_BANNER],
  ] as const)('★ banner=%s: 開発用のときだけその帯 1 つを出す (本番では何も出さない)', async (banner, id, text) => {
    const w = await mountSuspended(DevAxisToggle, { props: { banner } })
    for (const other of BANNER_IDS) expect(w.find(`[data-testid="${other}"]`).exists()).toBe(false)
    await w.find('[data-testid="admin-dev-axis-dev"]').trigger('click')
    expect(w.find(`[data-testid="${id}"]`).text()).toBe(text)
    for (const other of BANNER_IDS.filter(x => x !== id)) expect(w.find(`[data-testid="${other}"]`).exists()).toBe(false)
    w.unmount()
  })
})
