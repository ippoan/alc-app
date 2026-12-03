import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import type { VueWrapper } from '@vue/test-utils'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import BiometricConsentsPage from '~/pages/admin/biometric-consents.vue'
import BiometricConsentList from '~/components/BiometricConsentList.vue'
import { BIOMETRIC_CONSENT_VERSION } from '~/utils/biometric-consent'

/** 同意の記録の一覧 (管理者だけ)。社員はすべて合成値 */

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
  listBiometricConsents: vi.fn(),
  getEmployees: vi.fn(),
}))
vi.mock('~/utils/api', async importOriginal => ({
  ...(await importOriginal<typeof import('~/utils/api')>()),
  ...api,
}))

const ROWS = [
  { id: 'c2', employee_id: 'emp-a', code: 'D001', name: '試験 一郎', consent_version: '2026-12-03', agreed_at: '2026-12-03T03:22:57Z', device_id: 'alarm:0123' },
  { id: 'c1', employee_id: 'emp-b', code: null, name: '', consent_version: '2026-12-03', agreed_at: 'not-a-date', device_id: null },
]

/** emp-a・emp-b は同意済み。残る 3 人は同意がまだ (社員番号の順に並ぶ。番号の無い人は先頭)。emp-f・emp-g は名前に退職、emp-h は退職日が過去、emp-i は退職日が先 (在籍) */
const EMPLOYEES = [
  { id: 'emp-c', code: 'D010', name: '試験 三郎' },
  { id: 'emp-a', code: 'D001', name: '試験 一郎' },
  { id: 'emp-d', code: 'D002', name: '試験 四郎' },
  { id: 'emp-b', code: null, name: '' },
  { id: 'emp-e', code: null, name: '試験 五郎' },
  { id: 'emp-f', code: 'D003', name: '試験 六郎(2023.2.27退職)' },
  { id: 'emp-g', code: 'D004', name: '試験 七郎2022.10.2退職' },
  { id: 'emp-h', code: 'D005', name: '試験 八郎', retire_date: '2023-02-27' },
  { id: 'emp-i', code: 'D006', name: '試験 九郎', retire_date: '2999-12-31' },
]

async function mountPage(query = ''): Promise<VueWrapper> {
  const wrapper = await mountSuspended(BiometricConsentsPage, { route: `/admin/biometric-consents${query}` })
  await flushPromises()
  return wrapper as VueWrapper
}

beforeEach(() => {
  auth.isAuthenticated.value = true
  auth.user.value = { role: 'admin' }
  auth.loginWithGoogleRedirect.mockReset()
  api.listBiometricConsents.mockReset().mockResolvedValue(ROWS)
  api.getEmployees.mockReset().mockResolvedValue(EMPLOYEES)
})

describe('pages/admin/biometric-consents', () => {
  it('管理者には新しい順の表を出す (社員番号・氏名・端末が無ければ「-」、日時が読めなければそのまま)', async () => {
    const wrapper = await mountPage()
    expect(api.listBiometricConsents).toHaveBeenCalledWith({ employeeId: undefined, limit: 1000 })
    expect(wrapper.text()).toContain(BIOMETRIC_CONSENT_VERSION)
    expect(wrapper.find('[data-testid="bc-filtered"]').exists()).toBe(false)
    const rows = wrapper.findAll('[data-testid="bc-row"]')
    expect(rows).toHaveLength(2)
    const first = rows[0]!.findAll('td').map(td => td.text())
    expect(first.slice(1)).toEqual(['D001', '試験 一郎', '2026-12-03', 'alarm:0123'])
    expect(first[0]).toBe(new Date('2026-12-03T03:22:57Z').toLocaleString('ja-JP'))
    expect(rows[1]!.findAll('td').map(td => td.text())).toEqual(['not-a-date', '-', '-', '2026-12-03', '-'])
  })

  it('?employee_id= ならその人だけを読む', async () => {
    const wrapper = await mountPage('?employee_id=emp-a')
    expect(api.listBiometricConsents).toHaveBeenCalledWith({ employeeId: 'emp-a', limit: 1000 })
    expect(wrapper.find('[data-testid="bc-filtered"]').exists()).toBe(true)
  })

  it('記録が無ければその旨、読めなければ理由を出す', async () => {
    api.listBiometricConsents.mockResolvedValueOnce([])
    let wrapper = await mountPage()
    expect(wrapper.find('[data-testid="bc-empty"]').exists()).toBe(true)
    api.listBiometricConsents.mockRejectedValueOnce(new Error('API エラー (403)'))
    wrapper = await mountPage()
    expect(wrapper.find('[data-testid="bc-load-error"]').text()).toBe('同意の記録を読み込めませんでした: API エラー (403)')
    api.listBiometricConsents.mockRejectedValueOnce('boom')
    wrapper = await mountPage()
    expect(wrapper.find('[data-testid="bc-load-error"]').text()).toBe('同意の記録を読み込めませんでした: boom')
  })

  it('管理者でなければ読まずに断り、未ログインならログインへ送る', async () => {
    auth.user.value = { role: 'viewer' }
    let wrapper = await mountPage()
    expect(wrapper.find('[data-testid="bc-not-admin"]').text()).toBe('管理者でログインしてください')
    expect(api.listBiometricConsents).not.toHaveBeenCalled()
    auth.isAuthenticated.value = false
    wrapper = await mountPage()
    expect(wrapper.find('[data-testid="bc-login"]').exists()).toBe(true)
    expect(auth.loginWithGoogleRedirect).toHaveBeenCalledWith('/admin/biometric-consents')
  })
})

describe('BiometricConsentList (運行管理者の画面の「同意の記録」タブ)', () => {
  it('★ 管理者でログインしていない席 (席の鍵だけ) では読まずに断る。ログインへは送らない', async () => {
    auth.isAuthenticated.value = false
    const wrapper = await mountSuspended(BiometricConsentList)
    await flushPromises()
    expect(wrapper.find('[data-testid="bc-not-admin"]').text()).toBe('管理者でログインしてください')
    expect(api.listBiometricConsents).not.toHaveBeenCalled()
    expect(auth.loginWithGoogleRedirect).not.toHaveBeenCalled()
  })

  it('管理者なら絞らずに読んで表を出す', async () => {
    const wrapper = await mountSuspended(BiometricConsentList)
    await flushPromises()
    expect(api.listBiometricConsents).toHaveBeenCalledWith({ employeeId: undefined, limit: 1000 })
    expect(wrapper.findAll('[data-testid="bc-row"]')).toHaveLength(2)
  })
})

describe('同意がまだの人', () => {
  it('★ 同意の行が 1 つも無い社員を社員番号の順に並べる (番号が無ければ「-」。名前に「退職」とある人・退職日が過ぎた人は出さない)', async () => {
    const wrapper = await mountPage()
    expect(api.getEmployees).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="bc-pending"] h2').text()).toBe('同意がまだの人 (4 人)')
    const rows = wrapper.findAll('[data-testid="bc-pending-row"]').map(r => r.findAll('td').map(td => td.text()))
    // 退職日が過ぎた人 (D005) は出さない。退職日がまだ先の人 (D006) は在籍なので出す
    expect(rows).toEqual([['-', '試験 五郎'], ['D002', '試験 四郎'], ['D006', '試験 九郎'], ['D010', '試験 三郎']])
  })

  it('全員が同意していればその旨を出す', async () => {
    api.getEmployees.mockResolvedValueOnce(EMPLOYEES.filter(e => e.id === 'emp-a' || e.id === 'emp-b'))
    const wrapper = await mountPage()
    expect(wrapper.find('[data-testid="bc-pending-none"]').text()).toBe('全員が同意しています')
  })

  it('1 人に絞っているときは社員を読まず、同意がまだの人も出さない', async () => {
    const wrapper = await mountPage('?employee_id=emp-a')
    expect(api.getEmployees).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="bc-pending"]').exists()).toBe(false)
  })

  it('社員が読めなければ理由を出し、同意がまだの人は出さない', async () => {
    api.getEmployees.mockRejectedValueOnce(new Error('API エラー (500)'))
    const wrapper = await mountPage()
    expect(wrapper.find('[data-testid="bc-load-error"]').text()).toBe('同意の記録を読み込めませんでした: API エラー (500)')
    expect(wrapper.find('[data-testid="bc-pending"]').exists()).toBe(false)
  })
})
