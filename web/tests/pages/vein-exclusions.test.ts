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
  getVeinTrimCandidates: vi.fn(),
  getVeinBaseTrimCandidates: vi.fn(),
  createVeinBaseTrim: vi.fn(),
  revertVeinBaseTrim: vi.fn(),
  createVeinRecordTrim: vi.fn(),
  revertVeinRecordTrim: vi.fn(),
  listVeinRecordTrims: vi.fn(),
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
  // 既定は本を抜く口が無い古いサーバー (候補は null・一覧は空)
  api.getVeinTrimCandidates.mockReset().mockResolvedValue(null)
  api.getVeinBaseTrimCandidates.mockReset().mockResolvedValue(null)
  api.createVeinBaseTrim.mockReset().mockResolvedValue({})
  api.revertVeinBaseTrim.mockReset().mockResolvedValue(undefined)
  api.createVeinRecordTrim.mockReset().mockResolvedValue({ id: 't-new', employee_id: B, device_id: DEV, removed_indexes: [1], created_at: '2026-12-02T00:00:00Z', created_by_user_id: null })
  api.revertVeinRecordTrim.mockReset().mockResolvedValue(undefined)
  api.listVeinRecordTrims.mockReset().mockResolvedValue([])
})

/** B の記録の本 3 本。本 2 (index 1) が A と一致して勧められている */
const CANDIDATES = {
  employee_id: B,
  device_id: DEV,
  record_kind: 'composed',
  templates: [
    { index: 0, self: { scores: [80, 120], pass: true }, partner: { scores: [10], pass: false }, suggested: false },
    { index: 1, self: { scores: [30, 40], pass: false }, partner: { scores: [150, 90], pass: true }, suggested: true },
    { index: 2, self: { scores: [100], pass: true }, partner: null, suggested: false },
  ],
  partner_source: 'capture',
  active_trim: null,
}
const TRIM_ROW = { id: 't1', employee_id: 'emp-c', name: '試験 三郎', device_id: 'alarm:ffff', removed_indexes: [0, 2], created_at: '2026-12-01T00:00:00Z', created_by_user_id: null }

describe('pages/admin/vein-exclusions — 紛れている枚を外す (Refs ippoan/alc-app#745)', () => {
  const checks = (w: VueWrapper) => w.findAll<HTMLInputElement>('[data-testid="vt-check"]')

  it('★ 枚ごとに本人の点数と A との点数を並べ、勧める枚に初めからチェック。「選んだ枚を外す」で外して案内を出す', async () => {
    api.getVeinTrimCandidates.mockResolvedValue(CANDIDATES)
    const wrapper = await mountPage()
    expect(api.getVeinTrimCandidates).toHaveBeenCalledWith(B, DEV, A, undefined)
    const section = wrapper.find('[data-testid="vt-trim"]')
    expect(section.text()).toContain('紛れている枚を外す')
    expect(section.text()).toContain(`試験 一郎 さんの指と一致する枚を選んで、この端末 (${DEV}) の 試験 二郎 さんの記録から抜きます`)
    expect(section.text()).toContain('試験 一郎 さんとの点数')
    // 除外の節より上に出す。除外は逃げ道として残す
    const html = wrapper.html()
    expect(html.indexOf('data-testid="vt-trim"')).toBeLessThan(html.indexOf('data-testid="vx-target"'))
    expect(wrapper.find('[data-testid="vx-fallback"]').text()).toBe('枚を外しても登録できないときは、この端末で一時除外できます')
    expect(wrapper.find('[data-testid="vx-exclude"]').exists()).toBe(true)

    const rows = wrapper.findAll('[data-testid="vt-row"]')
    expect(rows.map(r => r.findAll('td').map(td => td.text()).join('|'))).toEqual([
      '|1 枚目|120 (一致)|10 (不一致)',
      '|2 枚目|40 (不一致)|150 (一致)',
      '|3 枚目|100 (一致)|-',
    ])
    expect(checks(wrapper).map(c => c.element.checked)).toEqual([false, true, false])
    expect(wrapper.find('[data-testid="vt-no-partner"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="vt-active"]').exists()).toBe(false)

    // 本 1 も足してから 本 1 を外す (並べ替えて送る)
    await checks(wrapper)[2]!.setValue(true)
    await checks(wrapper)[2]!.setValue(false)
    await checks(wrapper)[0]!.setValue(true)
    api.getVeinTrimCandidates.mockResolvedValue({ ...CANDIDATES, active_trim: { id: 't-new', removed_indexes: [0, 1], created_at: '2026-12-02T00:00:00Z' } })
    api.listVeinRecordTrims.mockResolvedValue([{ ...TRIM_ROW, id: 't-new', employee_id: B, name: '試験 二郎', device_id: DEV, removed_indexes: [0, 1] }])
    await wrapper.findAll('button').find(b => b.text() === '選んだ枚を外す')!.trigger('click')
    await flushPromises()
    expect(api.createVeinRecordTrim).toHaveBeenCalledWith(B, DEV, [0, 1], undefined)
    expect(wrapper.find('[data-testid="vt-done"]').text()).toBe('試験 一郎 さんにもう一度登録してもらってください。通らなければ別の枚を選ぶか元に戻してください')
    expect(wrapper.find('[data-testid="vt-active"]').text()).toContain('外しています: 1 枚目, 2 枚目 (')
    expect(wrapper.find('[data-testid="vt-list-row"]').text()).toContain('試験 二郎')
  })

  it('★ リンクに pick=own があれば候補と外すの両方に渡す', async () => {
    api.getVeinTrimCandidates.mockResolvedValue(CANDIDATES)
    const wrapper = await mountPage(`?employee_id=${B}&device_id=${encodeURIComponent(DEV)}&from=${A}&pick=own`)
    expect(api.getVeinTrimCandidates).toHaveBeenCalledWith(B, DEV, A, 'own')
    await wrapper.findAll('button').find(b => b.text() === '選んだ枚を外す')!.trigger('click')
    await flushPromises()
    expect(api.createVeinRecordTrim).toHaveBeenCalledWith(B, DEV, [1], 'own')
  })

  it('全部の枚を選ぶと抜けない (案内を出してボタンを押せなくする)。何も選ばなくても押せない', async () => {
    api.getVeinTrimCandidates.mockResolvedValue(CANDIDATES)
    const wrapper = await mountPage()
    const button = () => wrapper.findAll('button').find(b => b.text() === '選んだ枚を外す')!
    expect(button().attributes('disabled')).toBeUndefined()
    await checks(wrapper)[0]!.setValue(true)
    await checks(wrapper)[2]!.setValue(true)
    expect(wrapper.find('[data-testid="vt-all"]').text()).toBe('全部の枚は外せません。残す枚を選んでください')
    expect(button().attributes('disabled')).toBeDefined()
    for (const c of checks(wrapper)) await c.setValue(false)
    expect(wrapper.find('[data-testid="vt-all"]').exists()).toBe(false)
    expect(button().attributes('disabled')).toBeDefined()
  })

  it('A の指の記録が無ければそう出す。氏名が引けなければ「別の人」', async () => {
    api.getEmployeeById.mockRejectedValue(new Error('API エラー (404)'))
    api.getVeinTrimCandidates.mockResolvedValue({ ...CANDIDATES, partner_source: null, templates: CANDIDATES.templates.map(t => ({ ...t, partner: null, self: t.index === 0 ? { scores: [], pass: false } : t.self })) })
    const wrapper = await mountPage()
    expect(wrapper.find('[data-testid="vt-no-partner"]').text()).toBe('別の人の指の記録が無いため、点数は本人の分だけです')
    expect(wrapper.findAll('[data-testid="vt-self"]')[0]!.text()).toBe('-')
  })

  it('★ 外している枚があれば出し、「元に戻す」で戻して取り直す。戻せなければ理由を出す', async () => {
    api.getVeinTrimCandidates.mockResolvedValue({ ...CANDIDATES, active_trim: { id: 't9', removed_indexes: [1], created_at: '2026-12-01T09:00:00Z' } })
    const wrapper = await mountPage()
    expect(wrapper.find('[data-testid="vt-active"]').text()).toContain('外しています: 2 枚目 (')
    api.getVeinTrimCandidates.mockResolvedValue(CANDIDATES)
    await wrapper.find('[data-testid="vt-revert-active"]').trigger('click')
    await flushPromises()
    expect(api.revertVeinRecordTrim).toHaveBeenCalledWith('t9')
    expect(wrapper.find('[data-testid="vt-active"]').exists()).toBe(false)

    api.getVeinTrimCandidates.mockResolvedValue({ ...CANDIDATES, active_trim: { id: 't9', removed_indexes: [1], created_at: 'not-a-date' } })
    const again = await mountPage()
    expect(again.find('[data-testid="vt-active"]').text()).toContain('(not-a-date)')
    api.revertVeinRecordTrim.mockRejectedValue(new Error('API エラー (404): record_trim_not_found'))
    await again.find('[data-testid="vt-revert-active"]').trigger('click')
    await flushPromises()
    expect(again.find('[data-testid="vx-action-error"]').text()).toBe('元に戻せませんでした: API エラー (404): record_trim_not_found')
  })

  it('抜けなければ理由を出す。候補が読めなければ節の中に理由を出す', async () => {
    api.getVeinTrimCandidates.mockResolvedValue(CANDIDATES)
    api.createVeinRecordTrim.mockRejectedValue(new Error('API エラー (400): cannot_remove_all'))
    const wrapper = await mountPage()
    await wrapper.findAll('button').find(b => b.text() === '選んだ枚を外す')!.trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="vx-action-error"]').text()).toBe('枚を外せませんでした: API エラー (400): cannot_remove_all')
    expect(wrapper.find('[data-testid="vt-done"]').exists()).toBe(false)

    api.getVeinTrimCandidates.mockRejectedValue(new Error('API エラー (422): unreadable_record'))
    const broken = await mountPage()
    expect(broken.find('[data-testid="vt-load-error"]').text()).toBe('記録の枚を読み込めませんでした: API エラー (422): unreadable_record')
    expect(broken.find('[data-testid="vt-row"]').exists()).toBe(false)
    expect(broken.find('[data-testid="vx-fallback"]').exists()).toBe(false)
  })

  it('古いサーバー (候補が null) では節を出さず、一時除外は今までどおり', async () => {
    const wrapper = await mountPage()
    expect(wrapper.find('[data-testid="vt-trim"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="vx-fallback"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="vx-exclude"]').exists()).toBe(true)
  })

  it('★ ページ下の一覧に枚を外している記録を出し、行の「元に戻す」で戻す (リンク無しで開いても)。読めなければ理由', async () => {
    api.listVeinRecordTrims.mockResolvedValue([TRIM_ROW, { ...TRIM_ROW, id: 't2', name: undefined }])
    const wrapper = await mountPage('')
    expect(api.getVeinTrimCandidates).not.toHaveBeenCalled()
    const rows = wrapper.findAll('[data-testid="vt-list-row"]')
    expect(rows).toHaveLength(2)
    expect(rows[0]!.text()).toContain('試験 三郎')
    expect(rows[0]!.text()).toContain('alarm:ffff')
    expect(rows[0]!.text()).toContain('1 枚目, 3 枚目')
    expect(rows[1]!.text()).toContain('-')
    api.listVeinRecordTrims.mockResolvedValue([])
    await wrapper.find('[data-testid="vt-list-revert"]').trigger('click')
    await flushPromises()
    expect(api.revertVeinRecordTrim).toHaveBeenCalledWith('t1')
    expect(api.getVeinTrimCandidates).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="vt-empty"]').text()).toBe('枚を外している記録はありません')

    api.listVeinRecordTrims.mockRejectedValue(new Error('API エラー (500)'))
    const broken = await mountPage('')
    expect(broken.find('[data-testid="vt-list-error"]').text()).toBe('枚を外している記録の一覧を読み込めませんでした: API エラー (500)')
  })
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

  describe('相手なしモード (端末の枠一覧の「枚を見る」から。from が無い。基の記録で見て、基の記録から外す)', () => {
    const query = `?employee_id=${B}&device_id=${encodeURIComponent(DEV)}`
    const self = (scores: number[], verified: boolean, rule: string | null = null, coarse = 10) => ({ scores, pass: verified, coarse, verified, rule })
    const tpl = (index: number, s: ReturnType<typeof self>) => ({ index, self: s, partner: null, suggested: false })
    const OKB = (i: number) => tpl(i, self([70, 70, 80], true, 'A', 20))
    const BADB = (i: number) => tpl(i, self([40, 30, 50], false, null, 60))
    const NONEB = (i: number) => tpl(i, self([0, 0, 0], false, null, 99))
    const baseOf = (templates: unknown[], removed: number[] | null = null) => ({
      employee_id: B,
      record_kind: 'base',
      templates,
      partner_source: null,
      base_trim: removed ? { removed_indexes: removed, trimmed_at: '2026-12-02T00:00:00Z', trimmed_by_user_id: null } : null,
    })
    // 基の記録は 6 本: 本 2 (×)・本 3 (−) が合わない
    const SIX = [OKB(0), BADB(1), NONEB(2), OKB(3), OKB(4), OKB(5)]
    const checks = (w: VueWrapper) => w.findAll<HTMLInputElement>('[data-testid="vt-check"]')
    const trimButton = (w: VueWrapper) => w.findAll('button').find(b => b.text() === '選んだ枚を外す')!

    it('★ 基の記録の候補を取り (端末ごとの口は使わない)、枚ごとの点数と記号 (○ × −) を出す。合わない × と − は初めからチェック。一時除外の節は出さない', async () => {
      api.getVeinBaseTrimCandidates.mockResolvedValue(baseOf(SIX))
      const wrapper = await mountPage(query)
      expect(api.getVeinBaseTrimCandidates).toHaveBeenCalledWith(B)
      expect(api.getVeinTrimCandidates).not.toHaveBeenCalled()
      expect(wrapper.find('h1').text()).toBe('指静脈の記録の本の確認')
      expect(wrapper.find('[data-testid="vt-explain"]').text()).toContain('の基の記録の枚ごとの点数です')
      expect(wrapper.find('[data-testid="vt-note"]').text()).toContain('基の記録から外すので全端末に効きます')
      expect(wrapper.find('[data-testid="vx-target"]').exists()).toBe(false)
      const rows = wrapper.findAll('[data-testid="vt-row"]')
      expect(rows.map(r => r.findAll('td').slice(1).map(td => td.text()).join('|'))).toEqual([
        '1 枚目|70 / 70 / 80|○規則 A|合格 / 粗い比較 20',
        '2 枚目|40 / 30 / 50|×|— / 粗い比較 60',
        '3 枚目|0 / 0 / 0|−まったく似ていない|— / 粗い比較 99',
        '4 枚目|70 / 70 / 80|○規則 A|合格 / 粗い比較 20',
        '5 枚目|70 / 70 / 80|○規則 A|合格 / 粗い比較 20',
        '6 枚目|70 / 70 / 80|○規則 A|合格 / 粗い比較 20',
      ])
      expect(rows[2]!.find('[data-testid="vt-mark"]').classes()).toContain('text-red-600')
      expect(checks(wrapper).map(c => c.element.checked)).toEqual([false, true, true, false, false, false])
      // 手で外した後も「合わない本を選ぶ」で戻せる
      await checks(wrapper)[1]!.setValue(false)
      await checks(wrapper)[0]!.setValue(true)
      expect(checks(wrapper).map(c => c.element.checked)).toEqual([true, false, true, false, false, false])
      await wrapper.find('[data-testid="vt-select-mismatch"]').trigger('click')
      expect(checks(wrapper).map(c => c.element.checked)).toEqual([false, true, true, false, false, false])
    })

    it('★ 外す: 基の記録から 1 回 (外す枚は昇順・元の記録の番号)。端末ごとの口は使わない。外したら基の記録の外し済みを出し、「元に戻す」は base-trim/revert', async () => {
      api.getVeinBaseTrimCandidates.mockResolvedValue(baseOf(SIX))
      const wrapper = await mountPage(query)
      expect(wrapper.find('[data-testid="vt-active-base"]').exists()).toBe(false)
      api.getVeinBaseTrimCandidates.mockResolvedValue(baseOf(SIX, [1, 2]))
      await trimButton(wrapper).trigger('click')
      await flushPromises()
      expect(api.createVeinBaseTrim.mock.calls).toEqual([[B, [1, 2]]])
      expect(api.createVeinRecordTrim).not.toHaveBeenCalled()
      expect(wrapper.find('[data-testid="vt-done"]').text()).toContain('基の記録から外しました (全端末に効きます)')
      expect(wrapper.find('[data-testid="vt-active-base"]').text()).toContain('基の記録から外しています: 2,3枚目 (')
      // 抜き済みの本はチェックを出さず「抜き済み」のラベルだけ。残りの本は選ばない。上限に達したので理由を出す
      expect(wrapper.findAll('[data-testid="vt-removed"]')).toHaveLength(2)
      expect(checks(wrapper).map(c => c.element.checked)).toEqual([false, false, false, false])
      expect(checks(wrapper).every(c => c.element.disabled)).toBe(true)
      expect(wrapper.find('[data-testid="vt-limit-removed"]').text()).toBe('既に 2 枚外しています')
      api.getVeinBaseTrimCandidates.mockResolvedValue(baseOf(SIX))
      await wrapper.find('[data-testid="vt-revert-base"]').trigger('click')
      expect(wrapper.find('[data-testid="vt-revert-confirm"]').text()).toContain('外す前の 6 枚に戻します。全部の端末に次の同期で配られます')
      await wrapper.find('[data-testid="vt-revert-ok"]').trigger('click')
      await flushPromises()
      expect(api.revertVeinBaseTrim.mock.calls).toEqual([[B]])
      expect(api.revertVeinRecordTrim).not.toHaveBeenCalled()
      expect(wrapper.find('[data-testid="vt-active-base"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="vt-done"]').exists()).toBe(false)
    })

    it('★ 追加で外す: 外している枚 [2 枚目] に5 枚目 を足すと、送るのは「外し済み + 新しく選んだ枚」の [2 枚目, 5 枚目]。合計で上限を見る。残りの枚で判定する (外した × は数えない)', async () => {
      api.getVeinBaseTrimCandidates.mockResolvedValue(baseOf(SIX, [1]))
      const wrapper = await mountPage(query)
      expect(wrapper.findAll('[data-testid="vt-removed"]')).toHaveLength(1)
      expect(checks(wrapper).map(c => c.element.checked)).toEqual([false, false, false, false, false])
      expect(wrapper.find('[data-testid="vt-reenroll"]').exists()).toBe(false)
      await checks(wrapper)[3]!.setValue(true)
      expect(checks(wrapper).map(c => c.element.disabled)).toEqual([true, true, true, false, true])
      await trimButton(wrapper).trigger('click')
      await flushPromises()
      expect(api.createVeinBaseTrim.mock.calls).toEqual([[B, [1, 4]]])
    })

    it('★ 3 枚以上合わない: 自動選択せず登録し直しを出す。選べるのは 2 枚まで。「合わない枚を選ぶ」は悪い順 (− → s2 の低い × → 同点は粗い比較の大きい順) に 2 枚', async () => {
      const bad = (index: number, scores: number[], coarse: number) => tpl(index, self(scores, false, null, coarse))
      api.getVeinBaseTrimCandidates.mockResolvedValue(baseOf([bad(0, [40, 40, 60], 50), bad(1, [40, 40, 50], 30), bad(2, [40, 40, 50], 70), bad(3, [0, 0, 0], 99), OKB(4), OKB(5)]))
      const wrapper = await mountPage(query)
      expect(checks(wrapper).map(c => c.element.checked)).toEqual([false, false, false, false, false, false])
      expect(wrapper.find('[data-testid="vt-reenroll"]').text()).toContain('合わない枚が 4 枚あります。登録し直しをおすすめします')
      await checks(wrapper)[0]!.setValue(true)
      await checks(wrapper)[1]!.setValue(true)
      expect(checks(wrapper).map(c => c.element.disabled)).toEqual([false, false, true, true, true, true])
      await wrapper.find('[data-testid="vt-select-mismatch"]').trigger('click')
      expect(checks(wrapper).map(c => c.element.checked)).toEqual([false, false, true, true, false, false])
    })

    it('合わない枚が 2 枚までなら登録し直しは出さない。verified の無い古い応答は自動選択せず、3 枚以上なら上限の案内だけ', async () => {
      api.getVeinBaseTrimCandidates.mockResolvedValue(baseOf(SIX))
      const w2 = await mountPage(query)
      expect(w2.find('[data-testid="vt-reenroll"]').exists()).toBe(false)
      const old = (index: number) => ({ index, self: { scores: [10, 10, 10], pass: false }, partner: null, suggested: false })
      api.getVeinBaseTrimCandidates.mockResolvedValue(baseOf([0, 1, 2, 3, 4, 5].map(old)))
      const w3 = await mountPage(query)
      expect(checks(w3).map(c => c.element.checked)).toEqual([false, false, false, false, false, false])
      expect(w3.find('[data-testid="vt-reenroll"]').exists()).toBe(false)
      expect(w3.find('[data-testid="vt-limit"]').text()).toBe('合わない枚が 6 枚あります。外すのは 2 枚までです')
    })

    it('★ 元の枚が 4 枚以下なら画面では抜けない (残り 4 枚以上): 案内を出し、チェックもボタンも無効。5 枚なら 1 枚まで', async () => {
      api.getVeinBaseTrimCandidates.mockResolvedValue(baseOf([OKB(0), BADB(1), OKB(2), OKB(3)]))
      const wrapper = await mountPage(query)
      expect(wrapper.find('[data-testid="vt-too-few"]').text()).toContain('元の枚が 4 枚で、残りを 4 枚以上にできないため、画面では外せません')
      expect(checks(wrapper).map(c => c.element.checked)).toEqual([false, false, false, false])
      expect(checks(wrapper).every(c => c.element.disabled)).toBe(true)
      expect(trimButton(wrapper).attributes('disabled')).toBeDefined()
      // 5 本なら 1 本まで (2 本目は選べない)
      api.getVeinBaseTrimCandidates.mockResolvedValue(baseOf([OKB(0), BADB(1), OKB(2), OKB(3), OKB(4)]))
      const five = await mountPage(query)
      expect(checks(five).map(c => c.element.checked)).toEqual([false, true, false, false, false])
      expect(checks(five).map(c => c.element.disabled)).toEqual([true, false, true, true, true])
    })

    it('★ 抜けなければ、サーバーの理由を文言にして出す (409 は読み直しの案内)。戻せなければ理由を出す', async () => {
      api.getVeinBaseTrimCandidates.mockResolvedValue(baseOf(SIX))
      api.createVeinBaseTrim.mockRejectedValue(new Error('API エラー (409): base_changed'))
      const wrapper = await mountPage(query)
      await trimButton(wrapper).trigger('click')
      await flushPromises()
      expect(wrapper.find('[data-testid="vx-action-error"]').text()).toBe('枚を外せませんでした: 基の記録が変わっています。読み込み直してからやり直してください')
      expect(wrapper.find('[data-testid="vt-done"]').exists()).toBe(false)
      api.createVeinBaseTrim.mockRejectedValue(new Error('API エラー (422): too_few_remaining'))
      await trimButton(wrapper).trigger('click')
      await flushPromises()
      expect(wrapper.find('[data-testid="vx-action-error"]').text()).toContain('残す枚は 4 枚以上にしてください')

      api.getVeinBaseTrimCandidates.mockResolvedValue(baseOf(SIX, [1]))
      const again = await mountPage(query)
      api.revertVeinBaseTrim.mockRejectedValue(new Error('API エラー (404): base_trim_not_found'))
      await again.find('[data-testid="vt-revert-base"]').trigger('click')
      await again.find('[data-testid="vt-revert-ok"]').trigger('click')
      await flushPromises()
      expect(again.find('[data-testid="vx-action-error"]').text()).toBe('元に戻せませんでした: 外している記録がありません')
    })

    it('全部は抜けない (1 枚だけの記録)。1 枚だけで比べる枚が無ければ記号は空。端末ごとの記録の一覧の「元に戻す」は端末ごとの口のまま', async () => {
      api.getVeinBaseTrimCandidates.mockResolvedValue(baseOf([{ index: 0, self: { scores: [], pass: false }, partner: null, suggested: false }]))
      api.listVeinRecordTrims.mockResolvedValue([TRIM_ROW])
      const wrapper = await mountPage(query)
      expect(wrapper.find('[data-testid="vt-mark"]').text()).toBe('')
      await wrapper.find('[data-testid="vt-list-revert"]').trigger('click')
      await flushPromises()
      expect(api.revertVeinRecordTrim.mock.calls).toEqual([['t1']])
      expect(api.revertVeinBaseTrim).not.toHaveBeenCalled()
    })

    it('★ 読めなければ理由を出し画面は壊れない (422 unreadable_record は文言に)。それ以外はそのまま', async () => {
      api.getVeinBaseTrimCandidates.mockRejectedValue(new Error('API エラー (422): unreadable_record'))
      const wrapper = await mountPage(query)
      expect(wrapper.find('[data-testid="vt-load-error"]').text()).toBe('記録の枚を読み込めませんでした: 記録を読み取れませんでした (登録し直しが要ります)')
      expect(wrapper.find('[data-testid="vt-row"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="vx-target"]').exists()).toBe(false)
      api.getVeinBaseTrimCandidates.mockRejectedValue(new Error('API エラー (500)'))
      expect((await mountPage(query)).find('[data-testid="vt-load-error"]').text()).toBe('記録の枚を読み込めませんでした: API エラー (500)')
    })

    it('記録が無い (候補が null) ときはそう出す', async () => {
      const wrapper = await mountPage(query)
      expect(wrapper.find('[data-testid="vt-none"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="vt-row"]').exists()).toBe(false)
    })

    it('重複の流れ (from あり) では今までどおり (相手の点数の列・一時除外・枚を見る導線の文言は出ない)', async () => {
      api.getVeinTrimCandidates.mockResolvedValue(CANDIDATES)
      const wrapper = await mountPage()
      expect(wrapper.find('h1').text()).toBe('指静脈の登録の重複の対応')
      expect(wrapper.find('[data-testid="vt-mark"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="vt-note"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="vt-none"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="vx-exclude"]').exists()).toBe(true)
    })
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
