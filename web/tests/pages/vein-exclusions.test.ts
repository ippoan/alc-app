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
  createVeinRecordTrim: vi.fn(),
  revertVeinRecordTrim: vi.fn(),
  listVeinRecordTrims: vi.fn(),
  listVeinFleet: vi.fn(),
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
  api.createVeinRecordTrim.mockReset().mockResolvedValue({ id: 't-new', employee_id: B, device_id: DEV, removed_indexes: [1], created_at: '2026-12-02T00:00:00Z', created_by_user_id: null })
  api.revertVeinRecordTrim.mockReset().mockResolvedValue(undefined)
  api.listVeinRecordTrims.mockReset().mockResolvedValue([])
  api.listVeinFleet.mockReset().mockResolvedValue({ devices: [] })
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

describe('pages/admin/vein-exclusions — 紛れている本を抜く (Refs ippoan/alc-app#745)', () => {
  const checks = (w: VueWrapper) => w.findAll<HTMLInputElement>('[data-testid="vt-check"]')

  it('★ 本ごとに本人の点数と A との点数を並べ、勧める本に初めからチェック。「選んだ本を抜く」で抜いて案内を出す', async () => {
    api.getVeinTrimCandidates.mockResolvedValue(CANDIDATES)
    const wrapper = await mountPage()
    expect(api.getVeinTrimCandidates).toHaveBeenCalledWith(B, DEV, A, undefined)
    const section = wrapper.find('[data-testid="vt-trim"]')
    expect(section.text()).toContain('紛れている本を抜く')
    expect(section.text()).toContain(`試験 一郎 さんの指と一致する本を選んで、この端末 (${DEV}) の 試験 二郎 さんの記録から抜きます`)
    expect(section.text()).toContain('試験 一郎 さんとの点数')
    // 除外の節より上に出す。除外は逃げ道として残す
    const html = wrapper.html()
    expect(html.indexOf('data-testid="vt-trim"')).toBeLessThan(html.indexOf('data-testid="vx-target"'))
    expect(wrapper.find('[data-testid="vx-fallback"]').text()).toBe('本を抜いても登録できないときは、この端末で一時除外できます')
    expect(wrapper.find('[data-testid="vx-exclude"]').exists()).toBe(true)

    const rows = wrapper.findAll('[data-testid="vt-row"]')
    expect(rows.map(r => r.findAll('td').map(td => td.text()).join('|'))).toEqual([
      '|本 1|120 (一致)|10 (不一致)',
      '|本 2|40 (不一致)|150 (一致)',
      '|本 3|100 (一致)|-',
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
    await wrapper.findAll('button').find(b => b.text() === '選んだ本を抜く')!.trigger('click')
    await flushPromises()
    expect(api.createVeinRecordTrim).toHaveBeenCalledWith(B, DEV, [0, 1], undefined)
    expect(wrapper.find('[data-testid="vt-done"]').text()).toBe('試験 一郎 さんにもう一度登録してもらってください。通らなければ別の本を選ぶか元に戻してください')
    expect(wrapper.find('[data-testid="vt-active"]').text()).toContain('抜いています: 本 1, 本 2 (')
    expect(wrapper.find('[data-testid="vt-list-row"]').text()).toContain('試験 二郎')
  })

  it('★ リンクに pick=own があれば候補と抜くの両方に渡す', async () => {
    api.getVeinTrimCandidates.mockResolvedValue(CANDIDATES)
    const wrapper = await mountPage(`?employee_id=${B}&device_id=${encodeURIComponent(DEV)}&from=${A}&pick=own`)
    expect(api.getVeinTrimCandidates).toHaveBeenCalledWith(B, DEV, A, 'own')
    await wrapper.findAll('button').find(b => b.text() === '選んだ本を抜く')!.trigger('click')
    await flushPromises()
    expect(api.createVeinRecordTrim).toHaveBeenCalledWith(B, DEV, [1], 'own')
  })

  it('全部の本を選ぶと抜けない (案内を出してボタンを押せなくする)。何も選ばなくても押せない', async () => {
    api.getVeinTrimCandidates.mockResolvedValue(CANDIDATES)
    const wrapper = await mountPage()
    const button = () => wrapper.findAll('button').find(b => b.text() === '選んだ本を抜く')!
    expect(button().attributes('disabled')).toBeUndefined()
    await checks(wrapper)[0]!.setValue(true)
    await checks(wrapper)[2]!.setValue(true)
    expect(wrapper.find('[data-testid="vt-all"]').text()).toBe('全部の本は抜けません。残す本を選んでください')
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

  it('★ 抜いている本があれば出し、「元に戻す」で戻して取り直す。戻せなければ理由を出す', async () => {
    api.getVeinTrimCandidates.mockResolvedValue({ ...CANDIDATES, active_trim: { id: 't9', removed_indexes: [1], created_at: '2026-12-01T09:00:00Z' } })
    const wrapper = await mountPage()
    expect(wrapper.find('[data-testid="vt-active"]').text()).toContain('抜いています: 本 2 (')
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
    await wrapper.findAll('button').find(b => b.text() === '選んだ本を抜く')!.trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="vx-action-error"]').text()).toBe('本を抜けませんでした: API エラー (400): cannot_remove_all')
    expect(wrapper.find('[data-testid="vt-done"]').exists()).toBe(false)

    api.getVeinTrimCandidates.mockRejectedValue(new Error('API エラー (422): unreadable_record'))
    const broken = await mountPage()
    expect(broken.find('[data-testid="vt-load-error"]').text()).toBe('記録の本を読み込めませんでした: API エラー (422): unreadable_record')
    expect(broken.find('[data-testid="vt-row"]').exists()).toBe(false)
    expect(broken.find('[data-testid="vx-fallback"]').exists()).toBe(false)
  })

  it('古いサーバー (候補が null) では節を出さず、一時除外は今までどおり', async () => {
    const wrapper = await mountPage()
    expect(wrapper.find('[data-testid="vt-trim"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="vx-fallback"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="vx-exclude"]').exists()).toBe(true)
  })

  it('★ ページ下の一覧に本を抜いている記録を出し、行の「元に戻す」で戻す (リンク無しで開いても)。読めなければ理由', async () => {
    api.listVeinRecordTrims.mockResolvedValue([TRIM_ROW, { ...TRIM_ROW, id: 't2', name: undefined }])
    const wrapper = await mountPage('')
    expect(api.getVeinTrimCandidates).not.toHaveBeenCalled()
    const rows = wrapper.findAll('[data-testid="vt-list-row"]')
    expect(rows).toHaveLength(2)
    expect(rows[0]!.text()).toContain('試験 三郎')
    expect(rows[0]!.text()).toContain('alarm:ffff')
    expect(rows[0]!.text()).toContain('本 1, 本 3')
    expect(rows[1]!.text()).toContain('-')
    // その人の全端末の印を 1 回で戻す (同じ人の 2 件とも)
    api.listVeinRecordTrims.mockResolvedValueOnce([TRIM_ROW, { ...TRIM_ROW, id: 't2' }]).mockResolvedValue([])
    await wrapper.find('[data-testid="vt-list-revert"]').trigger('click')
    await flushPromises()
    expect(api.revertVeinRecordTrim.mock.calls).toEqual([['t1'], ['t2']])
    expect(api.getVeinTrimCandidates).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="vt-empty"]').text()).toBe('本を抜いている記録はありません')

    api.listVeinRecordTrims.mockRejectedValue(new Error('API エラー (500)'))
    const broken = await mountPage('')
    expect(broken.find('[data-testid="vt-list-error"]').text()).toBe('本を抜いている記録の一覧を読み込めませんでした: API エラー (500)')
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

  describe('相手なしモード (端末の枠一覧の「本を見る」から。from が無い)', () => {
    const query = `?employee_id=${B}&device_id=${encodeURIComponent(DEV)}`
    const NO_PARTNER = {
      ...CANDIDATES,
      partner_source: null,
      templates: [
        { index: 0, self: { scores: [80, 120], pass: true }, partner: null, suggested: false },
        { index: 1, self: { scores: [30, 40], pass: false }, partner: null, suggested: false },
        { index: 2, self: { scores: [0, 0], pass: false }, partner: null, suggested: false },
      ],
    }
    const VERIFIED = {
      ...NO_PARTNER,
      templates: [
        { index: 0, self: { scores: [62, 58, 78], pass: false, coarse: 41, verified: true, rule: 'B' }, partner: null, suggested: false },
        { index: 1, self: { scores: [40, 30, 50], pass: false, coarse: 60, verified: false, rule: null }, partner: null, suggested: false },
        { index: 2, self: { scores: [0, 0, 0], pass: false, coarse: 99, verified: false, rule: null }, partner: null, suggested: false },
        { index: 3, self: { scores: [70, 70, 80], pass: true, coarse: 20, verified: true, rule: 'A' }, partner: null, suggested: false },
      ],
    }
    const checks = (w: VueWrapper) => w.findAll<HTMLInputElement>('[data-testid="vt-check"]')

    it('★ partner 無しで候補を取り、本ごとの点数と記号 (○ × −) を出す。− は目立つ印。一時除外の節は出さない', async () => {
      api.getVeinTrimCandidates.mockResolvedValue(NO_PARTNER)
      const wrapper = await mountPage(query)
      expect(api.getVeinTrimCandidates).toHaveBeenCalledWith(B, DEV, undefined, undefined)
      expect(wrapper.find('h1').text()).toBe('指静脈の記録の本の確認')
      expect(wrapper.find('[data-testid="vt-note"]').text()).toBe('抜いた記録はこの端末にだけ配られ、元に戻すかこの端末で登録し直すと外れます')
      expect(wrapper.find('[data-testid="vt-no-partner"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="vx-target"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="vx-exclude"]').exists()).toBe(false)
      const rows = wrapper.findAll('[data-testid="vt-row"]')
      expect(rows.map(r => r.findAll('td').slice(1).map(td => td.text()).join('|'))).toEqual([
        '本 1|80 / 120|○|合格',
        '本 2|30 / 40|×|—',
        '本 3|0 / 0|−まったく似ていない|—',
      ])
      expect(rows[2]!.find('[data-testid="vt-mark"]').classes()).toContain('text-red-600')
      expect(rows[0]!.find('[data-testid="vt-mark"]').classes()).not.toContain('text-red-600')
      // verified の無い古い応答は初めからチェックしない
      expect(checks(wrapper).map(c => c.element.checked)).toEqual([false, false, false])
    })

    it('★ verified: 規則名つきの ○、合わない × と − は初めからチェック。「合わない本を選ぶ」で手で外した後も戻せる。日報の線は補助列', async () => {
      api.getVeinTrimCandidates.mockResolvedValue(VERIFIED)
      const wrapper = await mountPage(query)
      const rows = wrapper.findAll('[data-testid="vt-row"]')
      expect(rows.map(r => r.findAll('td').slice(1).map(td => td.text()).join('|'))).toEqual([
        '本 1|62 / 58 / 78|○規則 B|— / 粗い比較 41',
        '本 2|40 / 30 / 50|×|— / 粗い比較 60',
        '本 3|0 / 0 / 0|−まったく似ていない|— / 粗い比較 99',
        '本 4|70 / 70 / 80|○規則 A|合格 / 粗い比較 20',
      ])
      expect(wrapper.text()).not.toContain('不一致')
      expect(checks(wrapper).map(c => c.element.checked)).toEqual([false, true, true, false])
      await checks(wrapper)[1]!.setValue(false)
      await checks(wrapper)[0]!.setValue(true)
      expect(checks(wrapper).map(c => c.element.checked)).toEqual([true, false, true, false])
      await wrapper.find('[data-testid="vt-select-mismatch"]').trigger('click')
      expect(checks(wrapper).map(c => c.element.checked)).toEqual([false, true, true, false])
      expect(wrapper.find('[data-testid="vt-explain"]').text()).toContain('× と − を抜く候補として選んであります')
    })

    it('★ 合わない本が 3 本以上: 自動選択せず「登録し直しをおすすめします」を出す。手で選べ (2 本まで)、「合わない本を選ぶ」は悪い順 (− → s2 の低い × → 同点は粗い比較の大きい順) に 2 本', async () => {
      const t = (index: number, scores: number[], coarse: number) => ({ index, self: { scores, pass: false, coarse, verified: false, rule: null }, partner: null, suggested: false })
      api.getVeinTrimCandidates.mockResolvedValue({ ...NO_PARTNER, templates: [t(0, [40, 40, 60], 50), t(1, [40, 40, 50], 30), t(2, [40, 40, 50], 70), t(3, [0, 0, 0], 99)] })
      const wrapper = await mountPage(query)
      expect(checks(wrapper).map(c => c.element.checked)).toEqual([false, false, false, false])
      expect(wrapper.find('[data-testid="vt-reenroll"]').text()).toContain('合わない本が 4 本あります。登録し直しをおすすめします')
      await checks(wrapper)[0]!.setValue(true)
      await checks(wrapper)[1]!.setValue(true)
      expect(checks(wrapper).map(c => c.element.disabled)).toEqual([false, false, true, true])
      await wrapper.find('[data-testid="vt-select-mismatch"]').trigger('click')
      // − (本 4) → s2 同点 50 のうち粗い比較が大きい 本 3
      expect(checks(wrapper).map(c => c.element.checked)).toEqual([false, false, true, true])
    })

    it('合わない本が 2 本までなら登録し直しは出さず自動選択。verified の無い古い応答で 3 本以上なら上限の案内だけ', async () => {
      api.getVeinTrimCandidates.mockResolvedValue(VERIFIED)
      const w2 = await mountPage(query)
      expect(w2.find('[data-testid="vt-reenroll"]').exists()).toBe(false)
      expect(checks(w2).map(c => c.element.checked)).toEqual([false, true, true, false])
      const old = (index: number) => ({ index, self: { scores: [10, 10, 10], pass: false }, partner: null, suggested: false })
      api.getVeinTrimCandidates.mockResolvedValue({ ...NO_PARTNER, templates: [old(0), old(1), old(2)] })
      const w3 = await mountPage(query)
      expect(w3.find('[data-testid="vt-reenroll"]').exists()).toBe(false)
      expect(w3.find('[data-testid="vt-limit"]').text()).toBe('合わない本が 3 本あります。抜くのは 2 本までです')
    })

    it('★ 「選んだ本を抜く」は全端末へ: 確認に端末ごとの本を出し (選んだ本はこの端末だけその番号、他の端末はその端末の記録の判定)、OK で抜く。元に戻すはその人の全端末の印を戻す', async () => {
      const OTHER_DEV = 'dev-2'
      const verified = (bad: number) => ({
        ...NO_PARTNER,
        templates: [0, 1, 2].map(i => ({ index: i, self: { scores: [50, 50, 60], pass: false, coarse: 10, verified: i !== bad, rule: null }, partner: null, suggested: false })),
      })
      api.listVeinFleet.mockResolvedValue({ devices: [{ device_id: DEV, label: '事務所', entries: [], reported_at_ms: 0 }, { device_id: OTHER_DEV, label: '倉庫', entries: [], reported_at_ms: 0 }] })
      // 端末ごとに記録が違い、合わない本の番号が違う
      api.getVeinTrimCandidates.mockImplementation(async (_id: string, dev: string) => (dev === OTHER_DEV ? verified(0) : verified(1)))
      const wrapper = await mountPage(query)
      // 最初のチェックは本 2 (この端末の合わない本)。手で本 3 に替える
      await checks(wrapper)[1]!.setValue(false)
      await checks(wrapper)[2]!.setValue(true)
      await wrapper.findAll('button').find(b => b.text() === '選んだ本を抜く')!.trigger('click')
      await flushPromises()
      expect(wrapper.find('[data-testid="vtp-summary"]').text()).toContain('2 台の端末で抜きます')
      expect(wrapper.findAll('[data-testid="vtp-device"]').map(d => d.text())).toEqual(['事務所: 本 3', '倉庫: 本 1'])
      expect(api.createVeinRecordTrim).not.toHaveBeenCalled()
      api.getVeinTrimCandidates.mockResolvedValue({ ...NO_PARTNER, active_trim: { id: 't-new', removed_indexes: [2], created_at: '2026-12-02T00:00:00Z' } })
      await wrapper.find('[data-testid="vtp-ok"]').trigger('click')
      await flushPromises()
      expect(api.createVeinRecordTrim.mock.calls).toEqual([[B, DEV, [2], undefined], [B, OTHER_DEV, [0], undefined]])
      expect(wrapper.find('[data-testid="vt-done"]').text()).toContain('抜きました')
      expect(wrapper.find('[data-testid="vt-active"]').text()).toContain('抜いています: 本 3 (')

      api.getVeinTrimCandidates.mockResolvedValue(NO_PARTNER)
      api.listVeinRecordTrims.mockResolvedValueOnce([{ id: 't-new', employee_id: B, device_id: DEV }, { id: 't-new2', employee_id: B, device_id: OTHER_DEV }]).mockResolvedValue([])
      await wrapper.find('[data-testid="vt-revert-active"]').trigger('click')
      await flushPromises()
      expect(api.revertVeinRecordTrim.mock.calls).toEqual([['t-new'], ['t-new2']])
      expect(wrapper.find('[data-testid="vt-active"]').exists()).toBe(false)
    })

    it('「やめる」で何も抜かない。抜いている端末と合わない本が無い端末は飛ばす', async () => {
      api.listVeinFleet.mockResolvedValue({ devices: [{ device_id: DEV, label: '事務所', entries: [], reported_at_ms: 0 }, { device_id: 'dev-2', label: '倉庫', entries: [], reported_at_ms: 0 }, { device_id: 'dev-3', label: '二階', entries: [], reported_at_ms: 0 }] })
      const ok = { ...NO_PARTNER, templates: [0, 1].map(i => ({ index: i, self: { scores: [70, 70, 80], pass: true, coarse: 10, verified: true, rule: 'A' }, partner: null, suggested: false })) }
      api.getVeinTrimCandidates.mockImplementation(async (_id: string, dev: string) => (dev === 'dev-2' ? { ...NO_PARTNER, active_trim: { id: 'x', removed_indexes: [0], created_at: 'x' } } : dev === 'dev-3' ? ok : NO_PARTNER))
      const wrapper = await mountPage(query)
      await checks(wrapper)[2]!.setValue(true)
      await wrapper.findAll('button').find(b => b.text() === '選んだ本を抜く')!.trigger('click')
      await flushPromises()
      expect(wrapper.findAll('[data-testid="vtp-device"]').map(d => d.text())).toEqual(['事務所: 本 3', '倉庫: 飛ばす (抜き済み)', '二階: 飛ばす (合わない本なし)'])
      await wrapper.find('[data-testid="vtp-cancel"]').trigger('click')
      expect(api.createVeinRecordTrim).not.toHaveBeenCalled()
    })

    it('全部は抜けない。pick=own は渡す。1 本だけで比べる本が無ければ記号は空', async () => {
      api.getVeinTrimCandidates.mockResolvedValue({ ...NO_PARTNER, templates: [{ index: 0, self: { scores: [], pass: false }, partner: null, suggested: false }] })
      const wrapper = await mountPage(`${query}&pick=own`)
      expect(api.getVeinTrimCandidates).toHaveBeenCalledWith(B, DEV, undefined, 'own')
      expect(wrapper.find('[data-testid="vt-mark"]').text()).toBe('')
      await checks(wrapper)[0]!.setValue(true)
      expect(wrapper.find('[data-testid="vt-all"]').exists()).toBe(true)
      expect(wrapper.findAll('button').find(b => b.text() === '選んだ本を抜く')!.attributes('disabled')).toBeDefined()
    })

    it('★ 古いサーバー (partner 省略で 400/422) は「サーバーが未対応」の文言で出し、画面は壊れない', async () => {
      for (const status of [400, 422]) {
        api.getVeinTrimCandidates.mockRejectedValue(new Error(`API エラー (${status}): missing_partner_id`))
        const wrapper = await mountPage(query)
        expect(wrapper.find('[data-testid="vt-load-error"]').text()).toContain('サーバーがまだ相手なしの本の確認に対応していません')
        expect(wrapper.find('[data-testid="vt-row"]').exists()).toBe(false)
        expect(wrapper.find('[data-testid="vx-target"]').exists()).toBe(false)
      }
      // それ以外の失敗は今までの文言
      api.getVeinTrimCandidates.mockRejectedValue(new Error('API エラー (500)'))
      expect((await mountPage(query)).find('[data-testid="vt-load-error"]').text()).toBe('記録の本を読み込めませんでした: API エラー (500)')
    })

    it('記録が無い (候補が null) ときはそう出す', async () => {
      const wrapper = await mountPage(query)
      expect(wrapper.find('[data-testid="vt-none"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="vt-row"]').exists()).toBe(false)
    })

    it('重複の流れ (from あり) では今までどおり (相手の点数の列・一時除外・本を見る導線の文言は出ない)', async () => {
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
