import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import type { VueWrapper } from '@vue/test-utils'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import EmployeeList from '~/components/EmployeeList.vue'

/**
 * 乗務員一覧の指静脈の承認・却下 (Refs ippoan/alc-app#436)。
 * 登録は管理者が承認するまで照合に使われない。従業員はすべて合成値。
 */

const user = ref<{ role: string } | null>({ role: 'admin' })
mockNuxtImport('useAuth', () => () => ({ user }))

const api = vi.hoisted(() => ({
  getEmployees: vi.fn(),
  getTenkoCallDrivers: vi.fn(),
  getPendingVeinTemplates: vi.fn(),
  getApprovedVeinTemplates: vi.fn(),
  approveVeinTemplate: vi.fn(),
  deleteVeinTemplate: vi.fn(),
  getPendingVeinModuleTemplates: vi.fn(),
  listCamHostKeys: vi.fn(),
  listDeviceLabels: vi.fn(),
}))

vi.mock('~/utils/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/api')>()),
  ...api,
}))

vi.mock('~/utils/face-db', () => ({
  getRawFaceDescriptor: vi.fn(),
  getAllDescriptorsWithTimestamp: vi.fn(async () => []),
}))

const EMP = {
  id: 'emp-test-1', code: '001', name: 'テスト太郎', role: ['driver'], nfc_id: null,
  face_approval_status: null, created_at: '2026-10-01T00:00:00Z',
}
const VERSION = '2026-10-20T00:00:00Z'

async function mountList(): Promise<VueWrapper> {
  const wrapper = await mountSuspended(EmployeeList, { shallow: true })
  await flushPromises()
  return wrapper as VueWrapper
}

function button(wrapper: VueWrapper, text: string) {
  return wrapper.findAll('button').find(x => x.text() === text)
}

describe('EmployeeList の指静脈の承認 (Refs ippoan/alc-app#436)', () => {
  beforeEach(() => {
    user.value = { role: 'admin' }
    api.getEmployees.mockReset().mockResolvedValue([EMP])
    api.getTenkoCallDrivers.mockReset().mockResolvedValue([])
    api.getPendingVeinTemplates.mockReset().mockResolvedValue([{ employee_id: EMP.id, updated_at: VERSION }])
    api.getApprovedVeinTemplates.mockReset().mockResolvedValue([])
    api.approveVeinTemplate.mockReset().mockResolvedValue(undefined)
    api.deleteVeinTemplate.mockReset().mockResolvedValue(undefined)
    api.getPendingVeinModuleTemplates.mockReset().mockResolvedValue([])
    api.listCamHostKeys.mockReset().mockRejectedValue(new Error('403'))
    api.listDeviceLabels.mockReset().mockRejectedValue(new Error('403'))
  })

  it('★ 端末ごとの記録の承認待ちは、承認済みの乗務員の行に「その端末の分」を承認するボタンで出し、端末を指して承認する', async () => {
    api.getPendingVeinTemplates.mockResolvedValue([])
    api.getApprovedVeinTemplates.mockResolvedValue([{ employee_id: EMP.id, updated_at: VERSION }])
    api.getPendingVeinModuleTemplates.mockResolvedValue([
      // 乗務員の記録の承認待ち (device_id 無し) は既存の「指静脈を承認」の側で扱うので、ここには出さない
      { employee_id: 'emp-other', name: '別人', updated_at: 'v0' },
      { employee_id: EMP.id, name: EMP.name, updated_at: 'v-dev', registered_device_id: 'alarm:0123456789abcdef', device_id: 'alarm:0123456789abcdef' },
    ])
    const wrapper = await mountList()
    expect(api.getPendingVeinModuleTemplates).toHaveBeenCalledWith('admin')
    expect(wrapper.text()).toContain('端末の分の指静脈の承認待ち: 1')
    const buttons = wrapper.findAll('[data-testid="vein-device-approve"]')
    expect(buttons).toHaveLength(1)
    expect(buttons[0]!.text()).toBe('指静脈を承認 (Vein Station 01234567 の分)')
    await buttons[0]!.trigger('click')
    await flushPromises()
    expect(api.approveVeinTemplate).toHaveBeenCalledWith(EMP.id, 'v-dev', 'alarm:0123456789abcdef')
  })

  it('端末ごとの記録の承認待ちが取れなくても、乗務員の一覧は出す', async () => {
    api.getPendingVeinModuleTemplates.mockRejectedValue(new Error('500'))
    const wrapper = await mountList()
    expect(wrapper.text()).toContain('テスト太郎')
    expect(wrapper.findAll('[data-testid="vein-device-approve"]')).toHaveLength(0)
  })

  it('管理者でなければ端末ごとの承認待ちは読まない', async () => {
    user.value = { role: 'manager' }
    await mountList()
    expect(api.getPendingVeinModuleTemplates).not.toHaveBeenCalled()
  })

  it('乗務員の一覧は既定で管理画面の口、scope を渡せばその鍵で読む (運行管理者の画面は席の鍵)', async () => {
    await mountList()
    expect(api.getEmployees).toHaveBeenCalledWith('admin')
    api.getEmployees.mockClear()
    await mountSuspended(EmployeeList, { shallow: true, props: { scope: 'manager-device' } })
    await flushPromises()
    expect(api.getEmployees).toHaveBeenCalledWith('manager-device')
  })

  it('承認待ちの乗務員の行に承認・却下を出し、件数を出す', async () => {
    const wrapper = await mountList()
    expect(button(wrapper, '指静脈を承認')).toBeDefined()
    expect(button(wrapper, '指静脈を却下')).toBeDefined()
    expect(wrapper.text()).toContain('指静脈の承認待ち: 1')
  })

  it('承認待ちでない乗務員の行には出さない', async () => {
    api.getPendingVeinTemplates.mockResolvedValue([])
    const wrapper = await mountList()
    expect(button(wrapper, '指静脈を承認')).toBeUndefined()
    expect(wrapper.text()).not.toContain('指静脈の承認待ち')
  })

  it('管理者でなければ承認待ちを取りに行かない', async () => {
    user.value = { role: 'viewer' }
    const wrapper = await mountList()
    expect(api.getPendingVeinTemplates).not.toHaveBeenCalled()
    expect(button(wrapper, '指静脈を承認')).toBeUndefined()
  })

  it('ログインしていなければ (端末の鍵の画面) 承認待ちを取りに行かない', async () => {
    user.value = null
    await mountList()
    expect(api.getPendingVeinTemplates).not.toHaveBeenCalled()
  })

  it('承認待ちが取れなくても乗務員の一覧は出す', async () => {
    api.getPendingVeinTemplates.mockRejectedValue(new Error('API エラー (500): boom'))
    const wrapper = await mountList()
    expect(wrapper.text()).toContain('テスト太郎')
    expect(button(wrapper, '指静脈を承認')).toBeUndefined()
  })

  it('承認は一覧で見た版で送り、一覧を取り直す', async () => {
    const wrapper = await mountList()
    api.getPendingVeinTemplates.mockResolvedValue([])
    await button(wrapper, '指静脈を承認')!.trigger('click')
    await flushPromises()
    expect(api.approveVeinTemplate).toHaveBeenCalledWith(EMP.id, VERSION)
    expect(api.getPendingVeinTemplates).toHaveBeenCalledTimes(2)
    expect(button(wrapper, '指静脈を承認')).toBeUndefined()
  })

  it('却下は登録を消し、一覧を取り直す', async () => {
    const wrapper = await mountList()
    await button(wrapper, '指静脈を却下')!.trigger('click')
    await flushPromises()
    expect(api.deleteVeinTemplate).toHaveBeenCalledWith(EMP.id)
    expect(api.getPendingVeinTemplates).toHaveBeenCalledTimes(2)
  })

  it('別の版に差し替わっていた (409) ら知らせて取り直す', async () => {
    const NEWER = '2026-10-20T01:00:00Z'
    // 管理者の経路の Error は status を持たず、文言だけ (failureStatus が読む)
    api.approveVeinTemplate.mockRejectedValueOnce(new Error('API エラー (409): stale'))
    const wrapper = await mountList()
    api.getPendingVeinTemplates.mockResolvedValue([{ employee_id: EMP.id, updated_at: NEWER }])
    await button(wrapper, '指静脈を承認')!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('登録が更新されました。もう一度確認してください')
    await button(wrapper, '指静脈を承認')!.trigger('click')
    await flushPromises()
    expect(api.approveVeinTemplate).toHaveBeenLastCalledWith(EMP.id, NEWER)
  })

  it('他の失敗は文言をそのまま出す', async () => {
    api.deleteVeinTemplate.mockRejectedValueOnce(new Error('API エラー (403): forbidden'))
    const wrapper = await mountList()
    await button(wrapper, '指静脈を却下')!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('API エラー (403): forbidden')
  })

  it('Error でない失敗は既定の文言を出す', async () => {
    api.deleteVeinTemplate.mockRejectedValueOnce('boom')
    const wrapper = await mountList()
    await button(wrapper, '指静脈を却下')!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('指静脈の承認エラー')
  })

  describe('承認済みの指静脈の削除', () => {
    const OTHER = { ...EMP, id: 'emp-test-2', code: '002', name: 'テスト次郎' }

    beforeEach(() => {
      api.getEmployees.mockResolvedValue([EMP, OTHER])
      api.getPendingVeinTemplates.mockResolvedValue([])
      api.getApprovedVeinTemplates.mockResolvedValue([{ employee_id: EMP.id, updated_at: VERSION }])
    })

    it('承認済みの乗務員の行にだけ「指静脈を削除」を出す', async () => {
      const wrapper = await mountList()
      const rows = wrapper.findAll('tr').filter(r => r.text().includes('テスト'))
      expect(rows.find(r => r.text().includes('テスト太郎'))!.text()).toContain('指静脈を削除')
      expect(rows.find(r => r.text().includes('テスト次郎'))!.text()).not.toContain('指静脈を削除')
    })

    it('1 段目では消さず、「本当に削除」で消して一覧を取り直す', async () => {
      const wrapper = await mountList()
      await button(wrapper, '指静脈を削除')!.trigger('click')
      await flushPromises()
      expect(api.deleteVeinTemplate).not.toHaveBeenCalled()
      api.getApprovedVeinTemplates.mockResolvedValue([])
      await button(wrapper, '本当に削除')!.trigger('click')
      await flushPromises()
      expect(api.deleteVeinTemplate).toHaveBeenCalledWith(EMP.id)
      expect(api.getApprovedVeinTemplates).toHaveBeenCalledTimes(2)
      expect(button(wrapper, '指静脈を削除')).toBeUndefined()
      expect(button(wrapper, '本当に削除')).toBeUndefined()
    })

    it('乗務員の削除の確認とは別に持つ', async () => {
      const wrapper = await mountList()
      await button(wrapper, '指静脈を削除')!.trigger('click')
      await flushPromises()
      // 乗務員の「削除」は 1 段目のまま (指静脈の確認が乗務員の確認に化けない)
      expect(wrapper.findAll('button').filter(x => x.text() === '本当に削除')).toHaveLength(1)
      expect(wrapper.findAll('button').filter(x => x.text() === '削除')).toHaveLength(2)
    })

    it('失敗は文言をそのまま出す', async () => {
      api.deleteVeinTemplate.mockRejectedValueOnce(new Error('API エラー (403): forbidden'))
      const wrapper = await mountList()
      await button(wrapper, '指静脈を削除')!.trigger('click')
      await flushPromises()
      await button(wrapper, '本当に削除')!.trigger('click')
      await flushPromises()
      expect(wrapper.text()).toContain('API エラー (403): forbidden')
      expect(button(wrapper, '指静脈を削除')).toBeDefined()
    })

    it('承認待ちにも居るときは承認待ちの表示を優先する', async () => {
      api.getPendingVeinTemplates.mockResolvedValue([{ employee_id: EMP.id, updated_at: VERSION }])
      const wrapper = await mountList()
      expect(button(wrapper, '指静脈を却下')).toBeDefined()
      expect(button(wrapper, '指静脈を削除')).toBeUndefined()
    })

    it('管理者でなければ承認済みを取りに行かず、ボタンも出さない', async () => {
      user.value = { role: 'viewer' }
      const wrapper = await mountList()
      expect(api.getApprovedVeinTemplates).not.toHaveBeenCalled()
      expect(button(wrapper, '指静脈を削除')).toBeUndefined()
    })

    it('ログインしていなければ承認済みを取りに行かない', async () => {
      user.value = null
      const wrapper = await mountList()
      expect(api.getApprovedVeinTemplates).not.toHaveBeenCalled()
      expect(button(wrapper, '指静脈を削除')).toBeUndefined()
    })

    it('承認済みが取れなくても乗務員の一覧は出す', async () => {
      api.getApprovedVeinTemplates.mockRejectedValue(new Error('API エラー (500): boom'))
      const wrapper = await mountList()
      expect(wrapper.text()).toContain('テスト太郎')
      expect(button(wrapper, '指静脈を削除')).toBeUndefined()
    })
  })
})

describe('EmployeeList の顔登録 (Refs ippoan/alc-app#975)', () => {
  beforeEach(() => {
    user.value = { role: 'admin' }
    api.getEmployees.mockReset().mockResolvedValue([EMP])
    api.getTenkoCallDrivers.mockReset().mockResolvedValue([])
    api.getPendingVeinTemplates.mockReset().mockResolvedValue([])
    api.getApprovedVeinTemplates.mockReset().mockResolvedValue([])
    api.getPendingVeinModuleTemplates.mockReset().mockResolvedValue([])
    api.listCamHostKeys.mockReset().mockRejectedValue(new Error('403'))
    api.listDeviceLabels.mockReset().mockRejectedValue(new Error('403'))
  })

  it('顔登録の「× 中止」で顔登録を閉じて一覧に戻る', async () => {
    const wrapper = await mountList()
    await button(wrapper, '顔登録')!.trigger('click')
    const face = wrapper.findComponent({ name: 'FaceAuth' })
    expect(face.props('employeeId')).toBe(EMP.id)
    face.vm.$emit('cancel')
    await flushPromises()
    expect(wrapper.findComponent({ name: 'FaceAuth' }).exists()).toBe(false)
    expect(wrapper.text()).not.toContain('顔登録: ')
  })
})

describe('EmployeeList の「携帯で点呼」(Refs ippoan/alc-app#1237)', () => {
  it('★ 管理者にだけ出し、押した乗務員の画面を開く', async () => {
    api.getEmployees.mockReset().mockResolvedValue([EMP])
    user.value = { role: 'manager' }
    const other = await mountList()
    expect(other.find('[data-testid="employee-phones-open"]').exists()).toBe(false)
    user.value = { role: 'admin' }
    const w = await mountList()
    await w.find('[data-testid="employee-phones-open"]').trigger('click')
    const dialog = w.findComponent({ name: 'EmployeePhones' })
    expect(dialog.props('employee')).toMatchObject({ id: EMP.id })
    dialog.vm.$emit('close')
    await flushPromises()
    expect(w.findComponent({ name: 'EmployeePhones' }).exists()).toBe(false)
  })
})
