import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import TenkoSettingsPanel from '~/components/TenkoSettingsPanel.vue'

// 点呼の企業設定 (予定超過の分数・体温・血圧が平時の範囲外のときの動き・③ 中止の理由と代替措置)。
// TenkoScheduleManager から部品に切り出した (Refs yhonda-ohishi-alc/alc-app#676)

vi.mock('~/utils/api', async importOriginal => ({
  // サーバーの 4xx のコードを画面の文言にする実物 (Refs #676)
  apiErrorMessage: (await importOriginal<typeof import('~/utils/api')>()).apiErrorMessage,
  getTenkoSettings: vi.fn(async () => ({ overdue_minutes: 60 })),
  updateTenkoSettings: vi.fn(async (d: { overdue_minutes: number }) => d),
}))

import { getTenkoSettings, updateTenkoSettings } from '~/utils/api'

// 「本番 / 開発用の記録」の切替 (Refs ippoan/alc-app#983)。既定は本番
const devAxisRef = ref(false)
mockNuxtImport('useAdminDevAxis', () => () => ({ available: ref(true), devAxis: devAxisRef, setDevAxis: vi.fn() }))
// 点呼タブの中断・再開ボタンの出し方 (useState で 1 回だけ読んだ値)。保存が通ったら読み直させる
const reloadVitalsAction = vi.fn(async () => {})
mockNuxtImport('useManagerVitalsAction', () => () => ({ load: reloadVitalsAction }))

// 業務後の予定の初期値 (応答に欄が無いときの既定。保存では毎回送る)
const POST_DEFAULTS = { post_operation_overdue_notify: true, post_operation_offset_minutes: 480 }

const flush = () => new Promise(resolve => setTimeout(resolve, 0))

describe('TenkoSettingsPanel — 予定超過の分数と体温・血圧の範囲外の動き', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getTenkoSettings).mockResolvedValue({ overdue_minutes: 60 })
    vi.mocked(updateTenkoSettings).mockImplementation(async d => d)
  })

  it('予定超過の分数は設定から読み込まれ、保存すると updateTenkoSettings に数値で送る', async () => {
    vi.mocked(getTenkoSettings).mockResolvedValue({ overdue_minutes: 90 })
    const wrapper = await mountSuspended(TenkoSettingsPanel)
    await flush()
    await wrapper.vm.$nextTick()
    const input = wrapper.find('[data-testid="overdue-minutes"]')
    expect((input.element as HTMLInputElement).value).toBe('90')
    await input.setValue('120')
    await wrapper.find('[data-testid="overdue-save"]').trigger('click')
    await flush()
    expect(updateTenkoSettings).toHaveBeenCalledWith({ overdue_minutes: 120, vitals_out_of_range_action: 'interrupt', ...POST_DEFAULTS })
    expect(wrapper.find('[data-testid="overdue-saved"]').exists()).toBe(true)
    await input.setValue('130')
    expect(wrapper.find('[data-testid="overdue-saved"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('★ 体温・血圧の範囲外の動き: 3 択を設定から読み込み、保存ボタンで分数と一緒に vitals_out_of_range_action だけを送る', async () => {
    vi.mocked(getTenkoSettings).mockResolvedValue({ overdue_minutes: 90, vitals_out_of_range_action: 'auto_remote' })
    vi.mocked(updateTenkoSettings).mockImplementation(async d => d)
    const wrapper = await mountSuspended(TenkoSettingsPanel)
    await flush()
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('体温・血圧が平時の範囲外のとき')
    expect(wrapper.text()).toContain('中断する')
    expect(wrapper.text()).toContain('自動で遠隔点呼に切り替える')
    expect(wrapper.text()).toContain('中止する')
    const radio = (v: string) => wrapper.find(`[data-testid="vitals-action-${v}"]`)
    expect((radio('auto_remote').element as HTMLInputElement).checked).toBe(true)
    expect((radio('interrupt').element as HTMLInputElement).checked).toBe(false)
    expect((radio('cancel').element as HTMLInputElement).checked).toBe(false)
    await radio('cancel').setValue(true)
    await wrapper.find('[data-testid="overdue-save"]').trigger('click')
    await flush()
    expect(updateTenkoSettings).toHaveBeenCalledWith({ overdue_minutes: 90, vitals_out_of_range_action: 'cancel', vitals_cancel_reason: '', vitals_cancel_alternative_measure: '', ...POST_DEFAULTS })
    expect(wrapper.find('[data-testid="overdue-saved"]').exists()).toBe(true)
    await radio('interrupt').setValue(true)
    expect(wrapper.find('[data-testid="overdue-saved"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('★ ③ 中止のときだけ「中止のときの理由・代替措置」を出し、空なら既定文をプレースホルダで見せる。保存に 2 項目が入る (空は空文字・③ 以外は送らない)', async () => {
    vi.mocked(getTenkoSettings).mockResolvedValue({ overdue_minutes: 90, vitals_out_of_range_action: 'cancel', vitals_cancel_reason: '平時と違うため中止', vitals_cancel_alternative_measure: null })
    vi.mocked(updateTenkoSettings).mockImplementation(async d => d)
    const wrapper = await mountSuspended(TenkoSettingsPanel)
    await flush()
    await wrapper.vm.$nextTick()
    const reason = () => wrapper.find('[data-testid="vitals-cancel-reason"]')
    const alt = () => wrapper.find('[data-testid="vitals-cancel-alternative"]')
    expect((reason().element as HTMLInputElement).value).toBe('平時と違うため中止')
    expect((alt().element as HTMLInputElement).value).toBe('')
    expect(reason().attributes('placeholder')).toBe('体温・血圧が平時の値から外れたため自動で中止')
    expect(alt().attributes('placeholder')).toBe('点呼を中止。必要な場合は新規に点呼を行う')
    expect(wrapper.text()).toContain('中止のときの理由')
    expect(wrapper.text()).toContain('中止のときの代替措置')
    await alt().setValue(' 別の運転者に交代 ')
    await reason().setValue('  ')
    await wrapper.find('[data-testid="overdue-save"]').trigger('click')
    await flush()
    // 入れていた文を消して空にすると、空文字で送って既定文へ戻す (null だとサーバーは今の値のままにする)
    expect(updateTenkoSettings).toHaveBeenCalledWith({ overdue_minutes: 90, vitals_out_of_range_action: 'cancel', vitals_cancel_reason: '', vitals_cancel_alternative_measure: '別の運転者に交代', ...POST_DEFAULTS })
    expect(wrapper.find('[data-testid="overdue-saved"]').exists()).toBe(true)
    await alt().setValue('x')
    expect(wrapper.find('[data-testid="overdue-saved"]').exists()).toBe(false)
    await reason().setValue('y')
    // ③ 以外では出さない
    await wrapper.find('[data-testid="vitals-action-interrupt"]').setValue(true)
    expect(wrapper.find('[data-testid="vitals-cancel-texts"]').exists()).toBe(false)
    // 欄を出していないときは 2 項目を送らない (サーバーは今の値のまま)
    await wrapper.find('[data-testid="overdue-save"]').trigger('click')
    await flush()
    expect(updateTenkoSettings).toHaveBeenLastCalledWith({ overdue_minutes: 90, vitals_out_of_range_action: 'interrupt', ...POST_DEFAULTS })
    wrapper.unmount()
  })

  it('応答に範囲外の動きの欄が無い (旧 bool だけ・サーバーが未対応) ときは ① 中断として出す', async () => {
    vi.mocked(getTenkoSettings).mockResolvedValue({ overdue_minutes: 60, vitals_auto_remote: true })
    vi.mocked(updateTenkoSettings).mockResolvedValue({ overdue_minutes: 60 })
    const wrapper = await mountSuspended(TenkoSettingsPanel)
    await flush()
    await wrapper.vm.$nextTick()
    const radio = (v: string) => wrapper.find(`[data-testid="vitals-action-${v}"]`)
    expect((radio('interrupt').element as HTMLInputElement).checked).toBe(true)
    await radio('auto_remote').setValue(true)
    await wrapper.find('[data-testid="overdue-save"]').trigger('click')
    await flush()
    await wrapper.vm.$nextTick()
    expect(updateTenkoSettings).toHaveBeenCalledWith({ overdue_minutes: 60, vitals_out_of_range_action: 'auto_remote', ...POST_DEFAULTS })
    expect((radio('interrupt').element as HTMLInputElement).checked).toBe(true)
    wrapper.unmount()
  })

  it.each(['0', '1441', '1.5', ''])('範囲外の分数 (%s) は保存ボタンが無効で送らない', async v => {
    const wrapper = await mountSuspended(TenkoSettingsPanel)
    await flush()
    await wrapper.find('[data-testid="overdue-minutes"]').setValue(v)
    expect(wrapper.find('[data-testid="overdue-save"]').attributes('disabled')).toBeDefined()
    await (wrapper.vm as any).saveOverdue()
    await flush()
    expect(updateTenkoSettings).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="overdue-error"]').text()).toContain('1 〜 1440')
    wrapper.unmount()
  })

  it('設定の取得・保存に失敗したら理由を出す (非 Error は既定文言)', async () => {
    vi.mocked(getTenkoSettings).mockRejectedValueOnce(new Error('取得できません'))
    const wrapper = await mountSuspended(TenkoSettingsPanel)
    await flush()
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="overdue-error"]').text()).toBe('取得できません')

    vi.mocked(updateTenkoSettings).mockRejectedValueOnce('x')
    await wrapper.find('[data-testid="overdue-minutes"]').setValue('30')
    await wrapper.find('[data-testid="overdue-save"]').trigger('click')
    await flush()
    expect(wrapper.find('[data-testid="overdue-error"]').text()).toBe('設定の保存エラー')

    vi.mocked(getTenkoSettings).mockRejectedValueOnce('x')
    await (wrapper.vm as any).loadSettings()
    await flush()
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="overdue-error"]').text()).toBe('設定の取得エラー')
    wrapper.unmount()
  })

  it('★ 保存が通ったら点呼タブの中断・再開の出し方を読み直す。失敗・未保存では読み直さない', async () => {
    vi.mocked(getTenkoSettings).mockResolvedValue({ overdue_minutes: 60, vitals_out_of_range_action: 'interrupt' })
    const wrapper = await mountSuspended(TenkoSettingsPanel)
    await flush()
    await wrapper.vm.$nextTick()
    expect(reloadVitalsAction).not.toHaveBeenCalled()
    vi.mocked(updateTenkoSettings).mockRejectedValueOnce(new Error('保存できません'))
    await wrapper.find('[data-testid="vitals-action-cancel"]').setValue(true)
    await wrapper.find('[data-testid="overdue-save"]').trigger('click')
    await flush()
    expect(reloadVitalsAction).not.toHaveBeenCalled()
    await wrapper.find('[data-testid="overdue-save"]').trigger('click')
    await flush()
    expect(reloadVitalsAction).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })
})

describe('TenkoSettingsPanel — 開発用の記録のときの超過の分数 (Refs ippoan/alc-app#983)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    devAxisRef.value = false
  })

  it.each([
    [false, false],
    [true, true],
  ])('★ 開発用=%s → 「この設定は本番と開発用で共通です」: %s', async (dev, shown) => {
    devAxisRef.value = dev
    const wrapper = await mountSuspended(TenkoSettingsPanel)
    await flush()
    const note = wrapper.find('[data-testid="overdue-shared-note"]')
    expect(note.exists()).toBe(shown)
    if (shown) expect(note.text()).toBe('この設定は本番と開発用で共通です (変更は両方に効きます)')
    wrapper.unmount()
    devAxisRef.value = false
  })
})

describe('TenkoSettingsPanel — 業務前と一緒に作る業務後の予定の初期値 (Refs yhonda-ohishi-alc/alc-app#676)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(updateTenkoSettings).mockImplementation(async d => d)
  })

  it('★ 応答に欄が無い・null なら「通知する」・8 時間後で出し、そのまま保存すると既定値を送る', async () => {
    vi.mocked(getTenkoSettings).mockResolvedValue({ overdue_minutes: 60, post_operation_overdue_notify: null, post_operation_offset_minutes: null })
    const wrapper = await mountSuspended(TenkoSettingsPanel)
    await flush()
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="post-operation-defaults"]').text()).toContain('業務後の予定超過を通知する')
    expect((wrapper.find('[data-testid="post-overdue-notify"]').element as HTMLInputElement).checked).toBe(true)
    expect((wrapper.find('[data-testid="post-offset-hours"]').element as HTMLInputElement).value).toBe('8')
    await wrapper.find('[data-testid="overdue-save"]').trigger('click')
    await flush()
    expect(updateTenkoSettings).toHaveBeenCalledWith(expect.objectContaining({ post_operation_overdue_notify: true, post_operation_offset_minutes: 480 }))
    wrapper.unmount()
  })

  it('★ 設定の値を読み込み、変えて保存すると 2 項目を分で送る (保存済みの表示は変えたら消える)', async () => {
    vi.mocked(getTenkoSettings).mockResolvedValue({ overdue_minutes: 60, post_operation_overdue_notify: false, post_operation_offset_minutes: 600 })
    const wrapper = await mountSuspended(TenkoSettingsPanel)
    await flush()
    await wrapper.vm.$nextTick()
    const notify = wrapper.find('[data-testid="post-overdue-notify"]')
    const hours = wrapper.find('[data-testid="post-offset-hours"]')
    expect((notify.element as HTMLInputElement).checked).toBe(false)
    expect((hours.element as HTMLInputElement).value).toBe('10')
    await notify.setValue(true)
    await hours.setValue('9.5')
    await wrapper.find('[data-testid="overdue-save"]').trigger('click')
    await flush()
    expect(updateTenkoSettings).toHaveBeenCalledWith(expect.objectContaining({ post_operation_overdue_notify: true, post_operation_offset_minutes: 570 }))
    expect(wrapper.find('[data-testid="overdue-saved"]').exists()).toBe(true)
    await notify.setValue(false)
    expect(wrapper.find('[data-testid="overdue-saved"]').exists()).toBe(false)
    await wrapper.find('[data-testid="overdue-save"]').trigger('click')
    await flush()
    expect(wrapper.find('[data-testid="overdue-saved"]').exists()).toBe(true)
    await hours.setValue('9')
    expect(wrapper.find('[data-testid="overdue-saved"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('サーバーが業務後の分数を 400 で拒んだら、コードを画面の文言にして出す', async () => {
    vi.mocked(getTenkoSettings).mockResolvedValue({ overdue_minutes: 60 })
    vi.mocked(updateTenkoSettings).mockRejectedValueOnce(new Error('API エラー (400): {"error":"invalid_post_operation_offset_minutes"}'))
    const wrapper = await mountSuspended(TenkoSettingsPanel)
    await flush()
    await wrapper.find('[data-testid="overdue-save"]').trigger('click')
    await flush()
    expect(wrapper.find('[data-testid="overdue-error"]').text()).toBe('業務後の予定の時刻は 24 時間以内 (1 分以上) で入力してください')
    wrapper.unmount()
  })

  it.each([[''], ['0'], ['25']])('業務後の時刻が範囲外 (%s 時間) なら保存ボタンを押せず、呼んでも送らずに理由を出す', async (v) => {
    vi.mocked(getTenkoSettings).mockResolvedValue({ overdue_minutes: 60 })
    const wrapper = await mountSuspended(TenkoSettingsPanel)
    await flush()
    await wrapper.find('[data-testid="post-offset-hours"]').setValue(v)
    expect(wrapper.find('[data-testid="overdue-save"]').attributes('disabled')).toBeDefined()
    await (wrapper.vm as any).saveOverdue()
    await flush()
    expect(updateTenkoSettings).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="overdue-error"]').text()).toBe('業務後の予定の時刻は 24 時間以内 (1 分以上) で入力してください')
    wrapper.unmount()
  })
})
