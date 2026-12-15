import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import type { VueWrapper } from '@vue/test-utils'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import VeinAuthLogPage from '~/pages/admin/auth-log.vue'
import { jstToday } from '~/utils/vein-auth-log'

/** 認証の履歴 (全端末を 1 つの表。管理者だけ)。社員・端末はすべて合成値 */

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
  getVeinAuthLog: vi.fn(),
  listCamClipsCameras: vi.fn(),
}))
vi.mock('~/utils/api', async importOriginal => ({
  ...(await importOriginal<typeof import('~/utils/api')>()),
  ...api,
}))

const LOG = {
  day: '2026-12-11',
  device_id: null,
  more: false,
  entries: [
    { at: '2026-12-10T23:30:00Z', device_id: 'alarm:02', device_name: '車庫', employee_id: 'e-3', employee_name: null, module_result: 'NOMATCH' },
    { at: '2026-12-10T22:01:00Z', device_id: 'alarm:02', device_name: '車庫', employee_id: 'e-1', employee_name: '試験 一郎', module_result: 'IDENTIFIED' },
    { at: '2026-12-10T22:02:00Z', device_id: 'alarm:01', device_name: '事務所', employee_id: 'e-2', employee_name: '試験 二郎', module_result: 'IDENTIFIED' },
  ],
}

async function mountPage(query = ''): Promise<VueWrapper> {
  const wrapper = await mountSuspended(VeinAuthLogPage, { route: `/admin/auth-log${query}` })
  await flushPromises()
  return wrapper as VueWrapper
}

beforeEach(() => {
  auth.isAuthenticated.value = true
  auth.user.value = { role: 'admin' }
  auth.loginWithGoogleRedirect.mockReset()
  api.getVeinAuthLog.mockReset().mockResolvedValue(LOG)
  api.listCamClipsCameras.mockReset().mockResolvedValue({ can_edit_destination: false, cameras: [] })
})

describe('pages/admin/auth-log', () => {
  it('★ 今日の記録を全端末 1 つの表に、時刻 (日本時間)・端末・種類・名前・結果・補足で古い順に並べる (古い応答)', async () => {
    const wrapper = await mountPage()
    expect(api.getVeinAuthLog).toHaveBeenCalledWith({ day: jstToday(), deviceId: undefined }, 'admin')
    expect(wrapper.find('h1').text()).toBe('認証の履歴')
    expect(wrapper.find('[data-testid="val-filtered"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="val-count"]').text()).toBe('3 件')
    const cells = wrapper.findAll('[data-testid="val-row"]').map(r => r.findAll('td').map(td => td.text()))
    expect(cells).toEqual([
      ['07:01:00', '車庫', '-', '指静脈', '照合', '試験 一郎', '本人', '-', ''],
      ['07:02:00', '事務所', '-', '指静脈', '照合', '試験 二郎', '本人', '-', ''],
      ['08:30:00', '車庫', '-', '指静脈', '照合', '名簿に無い人 (e-3)', '不一致', '-', ''],
    ])
    expect(wrapper.find('[data-testid="val-more"]').exists()).toBe(false)
  })

  it('新しい応答: 登録・誰にも当たらなかった照合・指紋互換・他人に当たった回も同じ表に出る', async () => {
    api.getVeinAuthLog.mockResolvedValueOnce({
      ...LOG,
      entries: [
        { at: '2026-12-10T22:06:00Z', device_id: null, device_name: '', employee_id: 'e-3', employee_name: '試験 三郎', module_result: 'failure', kind: 'enroll', reason: '指の位置がずれています', shots: 4, kept: 0 },
        { at: '2026-12-10T22:05:00Z', device_id: 'kiosk-9', device_name: '', employee_id: null, employee_name: null, module_result: 'NOMATCH', kind: 'auth', mode: 'identify' },
        { at: '2026-12-10T22:03:00Z', device_id: 'alarm:01', device_name: '事務所', employee_id: 'e-2', employee_name: '試験 二郎', module_result: 'success', kind: 'enroll', shots: 6, kept: 3, outcome: 'pending' },
        { at: '2026-12-10T22:04:00Z', device_id: 'alarm:01', device_name: '事務所', employee_id: 'e-1', employee_name: '試験 一郎', module_result: 'IDENTIFIED', kind: 'auth', mode: 'verify', via: 'FP', hit_employee_id: 'e-2', hit_employee_name: '試験 二郎' },
      ],
    })
    const wrapper = await mountPage()
    expect(wrapper.find('[data-testid="val-count"]').text()).toBe('4 件')
    const cells = wrapper.findAll('[data-testid="val-row"]').map(r => r.findAll('td').map(td => td.text()))
    expect(cells).toEqual([
      ['07:03:00', '事務所', '-', '指静脈', '登録', '試験 二郎', '登録 成功', '-', '撮影 6 回 / 3 枚を残した / 承認待ち'],
      ['07:04:00', '事務所', '-', '指静脈', '照合', '試験 一郎', '本人', '-', '指紋互換で通過 / 試験 二郎 に当たった'],
      ['07:05:00', 'kiosk-9', '-', '指静脈', '照合', '誰か分からない', '不一致', '-', ''],
      ['07:06:00', '端末なし', '-', '指静脈', '登録', '試験 三郎', '登録 失敗', '-', '指の位置がずれています / 撮影 4 回 / 0 枚を残した'],
    ])
  })

  it('列「画面」: 照合を始めた画面の名前と、その下に URL を出す (登録の行は「-」)', async () => {
    api.getVeinAuthLog.mockResolvedValueOnce({
      ...LOG,
      entries: [
        { at: '2026-12-10T22:01:00Z', device_id: 'alarm:01', device_name: '事務所', employee_id: 'e-1', employee_name: '試験 一郎', module_result: 'IDENTIFIED', kind: 'auth', screen: 'bp', page_url: '/?role=driver&tab=bp&station=bp' },
        { at: '2026-12-10T22:02:00Z', device_id: 'alarm:01', device_name: '事務所', employee_id: 'e-1', employee_name: '試験 一郎', module_result: 'IDENTIFIED', kind: 'auth', screen: 'kiosk', page_url: null },
        { at: '2026-12-10T22:03:00Z', device_id: 'alarm:01', device_name: '事務所', employee_id: 'e-2', employee_name: '試験 二郎', module_result: 'success', kind: 'enroll', screen: 'kiosk', page_url: '/x' },
      ],
    })
    const wrapper = await mountPage()
    const screens = wrapper.findAll('[data-testid="val-screen"]')
    expect(screens[0]!.find('div').text()).toBe('血圧測定')
    expect(screens[0]!.find('[data-testid="val-page-url"]').text()).toBe('/?role=driver&tab=bp&station=bp')
    expect(screens[1]!.text()).toBe('点呼キオスク')
    expect(screens[1]!.find('[data-testid="val-page-url"]').exists()).toBe(false)
    expect(screens[2]!.text()).toBe('-')
  })

  it('?day= と ?device_id= で日付と端末を決めて開け、日付を変えると読み直す', async () => {
    const wrapper = await mountPage('?day=2026-12-01&device_id=alarm:01')
    expect(api.getVeinAuthLog).toHaveBeenCalledWith({ day: '2026-12-01', deviceId: 'alarm:01' }, 'admin')
    expect(wrapper.find('[data-testid="val-filtered"]').exists()).toBe(true)
    await wrapper.find('[data-testid="val-day"]').setValue('2026-12-02')
    await flushPromises()
    expect(api.getVeinAuthLog).toHaveBeenLastCalledWith({ day: '2026-12-02', deviceId: 'alarm:01' }, 'admin')
  })

  it('記録が無ければその旨、1000 件を超えたらその旨、読めなければ理由を出す', async () => {
    api.getVeinAuthLog.mockResolvedValueOnce({ ...LOG, entries: [] })
    let wrapper = await mountPage()
    expect(wrapper.find('[data-testid="val-empty"]').text()).toBe('この日の認証の履歴はありません')
    api.getVeinAuthLog.mockResolvedValueOnce({ ...LOG, more: true })
    wrapper = await mountPage()
    expect(wrapper.find('[data-testid="val-more"]').exists()).toBe(true)
    api.getVeinAuthLog.mockRejectedValueOnce(new Error('API エラー (400)'))
    wrapper = await mountPage()
    expect(wrapper.find('[data-testid="val-load-error"]').text()).toBe('認証の履歴を読み込めませんでした: API エラー (400)')
    api.getVeinAuthLog.mockRejectedValueOnce('boom')
    wrapper = await mountPage()
    expect(wrapper.find('[data-testid="val-load-error"]').text()).toBe('認証の履歴を読み込めませんでした: boom')
  })

  it('管理者でなければ読まずに断り (一覧も日付の入力も出さない)、未ログインならログインへ送る', async () => {
    auth.user.value = { role: 'viewer' }
    let wrapper = await mountPage()
    expect(wrapper.find('[data-testid="val-not-admin"]').text()).toBe('管理者でログインしてください')
    expect(api.getVeinAuthLog).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="val-day"]').exists()).toBe(false)
    auth.isAuthenticated.value = false
    wrapper = await mountPage()
    expect(wrapper.find('[data-testid="val-login"]').exists()).toBe(true)
    expect(auth.loginWithGoogleRedirect).toHaveBeenCalledWith('/admin/auth-log')
    expect(api.getVeinAuthLog).not.toHaveBeenCalled()
  })
})
