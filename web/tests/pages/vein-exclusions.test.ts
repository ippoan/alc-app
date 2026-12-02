import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import type { VueWrapper } from '@vue/test-utils'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import VeinExclusionsPage from '~/pages/admin/vein-exclusions.vue'

/**
 * 指静脈の端末ごとの一時除外の管理画面 (Refs ippoan/alc-app#745)。メールのリンクから開いて重複の相手を外す・
 * 除外中の一覧・取り消し。社員はすべて合成値
 */

const auth = vi.hoisted(() => ({
  isAuthenticated: { value: true },
  user: { value: { role: 'admin' } as { role: string } | null },
  loginWithGoogleRedirect: vi.fn(),
}))
mockNuxtImport('useAuth', () => () => ({
  isAuthenticated: ref(auth.isAuthenticated.value),
  user: ref(auth.user.value),
  accessToken: ref('admin-jwt'),
  deviceTenantId: ref('tenant-1'),
  refreshAccessToken: vi.fn(async () => {}),
  loginWithGoogleRedirect: auth.loginWithGoogleRedirect,
}))

const api = vi.hoisted(() => ({
  initApi: vi.fn(),
  listVeinDeviceExclusions: vi.fn(),
  createVeinDeviceExclusion: vi.fn(),
  deleteVeinDeviceExclusion: vi.fn(),
  getEmployeeById: vi.fn(),
}))
vi.mock('~/utils/api', async importOriginal => ({
  ...(await importOriginal<typeof import('~/utils/api')>()),
  ...api,
}))

const B = 'emp-b'
const A = 'emp-a'
const DEV = 'alarm:0123456789abcdef'
const ROW = { id: 'x1', employee_id: 'emp-c', name: '試験 三郎', device_id: 'alarm:ffff', excluded_at: '2026-12-01T00:00:00Z', excluded_by_user_id: null, reason: null }
const NAMES: Record<string, string> = { [A]: '試験 一郎', [B]: '試験 二郎' }

async function mountPage(query = `?employee_id=${B}&device_id=${encodeURIComponent(DEV)}&from=${A}`): Promise<VueWrapper> {
  const wrapper = await mountSuspended(VeinExclusionsPage, { route: `/admin/vein-exclusions${query}` })
  await flushPromises()
  return wrapper as VueWrapper
}

beforeEach(() => {
  auth.isAuthenticated.value = true
  auth.user.value = { role: 'admin' }
  auth.loginWithGoogleRedirect.mockReset()
  api.listVeinDeviceExclusions.mockReset().mockResolvedValue([ROW])
  api.createVeinDeviceExclusion.mockReset().mockResolvedValue({ ...ROW, id: 'x2', employee_id: B, device_id: DEV })
  api.deleteVeinDeviceExclusion.mockReset().mockResolvedValue(undefined)
  api.getEmployeeById.mockReset().mockImplementation(async (id: string) => ({ id, name: NAMES[id] }))
})

describe('pages/admin/vein-exclusions', () => {
  it('★ リンクの相手と端末を出し、「一時除外する」で除外して一覧を取り直す', async () => {
    const wrapper = await mountPage()
    expect(wrapper.find('[data-testid="vx-target"]').text()).toContain(
      `試験 一郎 さんの登録が 試験 二郎 さんの登録と一致しました。この端末 (${DEV}) で 試験 二郎 さんを一時除外しますか`,
    )
    expect(api.getEmployeeById).toHaveBeenCalledWith(B, 'admin')
    expect(wrapper.findAll('[data-testid="vx-row"]')).toHaveLength(1)
    expect(wrapper.find('[data-testid="vx-row"]').text()).toContain('試験 三郎')

    api.listVeinDeviceExclusions.mockResolvedValue([ROW, { ...ROW, id: 'x2', employee_id: B, name: '試験 二郎', device_id: DEV }])
    await wrapper.find('[data-testid="vx-exclude"]').trigger('click')
    await flushPromises()
    expect(api.createVeinDeviceExclusion).toHaveBeenCalledWith(B, DEV)
    expect(wrapper.find('[data-testid="vx-done"]').text()).toContain('一時除外しました')
    expect(wrapper.findAll('[data-testid="vx-row"]')).toHaveLength(2)
  })

  it('既に除外中なら、ボタンの代わりにそう出す', async () => {
    api.listVeinDeviceExclusions.mockResolvedValue([{ ...ROW, employee_id: B, device_id: DEV }])
    const wrapper = await mountPage()
    expect(wrapper.find('[data-testid="vx-already"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="vx-exclude"]').exists()).toBe(false)
  })

  it('氏名が引けなければ「別の人」「この人」。除外の失敗は理由を出す', async () => {
    api.getEmployeeById.mockRejectedValue(new Error('API エラー (404)'))
    api.createVeinDeviceExclusion.mockRejectedValue(new Error('API エラー (403): forbidden'))
    const wrapper = await mountPage()
    expect(wrapper.find('[data-testid="vx-target"]').text()).toContain('別の人の登録が この人の登録と一致しました')
    await wrapper.find('[data-testid="vx-exclude"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="vx-action-error"]').text()).toBe('一時除外できませんでした: API エラー (403): forbidden')
  })

  it('★ 行ごとの「取り消す」で除外を消し、一覧を取り直す。失敗は理由を出す', async () => {
    const wrapper = await mountPage('')
    expect(wrapper.find('[data-testid="vx-target"]').exists()).toBe(false)
    api.listVeinDeviceExclusions.mockResolvedValue([])
    await wrapper.find('[data-testid="vx-cancel"]').trigger('click')
    await flushPromises()
    expect(api.deleteVeinDeviceExclusion).toHaveBeenCalledWith('x1')
    expect(wrapper.find('[data-testid="vx-empty"]').text()).toBe('一時除外中の人はいません')

    api.listVeinDeviceExclusions.mockResolvedValue([ROW])
    const again = await mountPage('')
    api.deleteVeinDeviceExclusion.mockRejectedValue(new Error('API エラー (404)'))
    await again.find('[data-testid="vx-cancel"]').trigger('click')
    await flushPromises()
    expect(again.find('[data-testid="vx-action-error"]').text()).toBe('取り消せませんでした: API エラー (404)')
  })

  it('一覧が読めなければ理由を出す', async () => {
    api.listVeinDeviceExclusions.mockRejectedValue(new Error('API エラー (500)'))
    const wrapper = await mountPage('')
    expect(wrapper.find('[data-testid="vx-load-error"]').text()).toBe('一時除外の一覧を読み込めませんでした: API エラー (500)')
  })

  it('管理者でなければ「管理者でログインしてください」で、何も読まない', async () => {
    auth.user.value = { role: 'viewer' }
    const wrapper = await mountPage()
    expect(wrapper.find('[data-testid="vx-not-admin"]').text()).toBe('管理者でログインしてください')
    expect(api.listVeinDeviceExclusions).not.toHaveBeenCalled()
  })

  it('未ログインならこのページを戻り先にしてログインへ送る', async () => {
    auth.isAuthenticated.value = false
    auth.user.value = null
    await mountPage()
    const back = new URL(auth.loginWithGoogleRedirect.mock.calls[0]![0] as string, 'https://x')
    expect(back.pathname).toBe('/admin/vein-exclusions')
    expect(Object.fromEntries(back.searchParams)).toEqual({ employee_id: B, device_id: DEV, from: A })
    expect(api.listVeinDeviceExclusions).not.toHaveBeenCalled()
  })
})
