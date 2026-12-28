import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import HubMeasurementsViewer from '~/components/HubMeasurementsViewer.vue'
import { resetDeviceNames } from '~/composables/useDeviceNames'
import { useManagerAuth } from '~/composables/useManagerAuth'

// 点呼タブ (システム管理者「点呼」) から測定詳細を開く (Refs #238, ippoan/alc-app-s3#135)。
// hub_measurements には PC 側の measurements への直接のキーが無いので、
// 「同じ乗務員・近い時刻」で getMeasurements を検索して当てる。

const listHubMeasurementsMock = vi.fn(async () => ({ items: [] as any[], limit: 50, offset: 0, has_more: false }))
const getEmployeesMock = vi.fn(async () => [] as any[])
const getMeasurementsMock = vi.fn(async () => ({ measurements: [] as any[], total: 0, page: 1, per_page: 20 }))
const getMeasurementMock = vi.fn(async (..._args: any[]) => ({}) as any)
const fetchFacePhotoMock = vi.fn(async () => null as string | null)
const fetchMeasurementVideoMock = vi.fn(async () => null as string | null)
const listCamHostKeysMock = vi.fn(async () => ({ keys: [] as any[], names: [] as any[] }))
const listDeviceLabelsMock = vi.fn(async () => ({ devices: [] as any[] }))
const excludeMeasurementBpMock = vi.fn(async (..._args: any[]) => ({}) as any)
const getTenkoOfficesMock = vi.fn(async (..._args: any[]) => ({ offices: [] as any[], vehicles: [], carins_bases: [] }))
const interruptTenkoSessionMock = vi.fn(async (..._args: any[]) => ({}) as any)
const listTenkoSessionsMock = vi.fn(async (..._args: any[]) => ({ sessions: [] as any[], total: 0, page: 1, per_page: 50 }))
const listTimePunchesMock = vi.fn(async (..._args: any[]) => ({ punches: [] as any[], total: 0, page: 1, per_page: 200 }))
const downloadTenkoRecordsCsvMock = vi.fn(async (..._args: any[]) => {})
const findTenkoRecordForSessionMock = vi.fn(async (..._args: any[]) => null as any)
const listTenkoIdentityClipsMock = vi.fn(async (..._args: any[]) => [] as any[])

vi.mock('~/utils/api', () => ({
  listHubMeasurements: (...args: any[]) => listHubMeasurementsMock(...args),
  getEmployees: (...args: any[]) => getEmployeesMock(...args),
  getMeasurements: (...args: any[]) => getMeasurementsMock(...args),
  getMeasurement: (...args: any[]) => getMeasurementMock(...args),
  fetchFacePhoto: (...args: any[]) => fetchFacePhotoMock(...args),
  fetchMeasurementVideo: (...args: any[]) => fetchMeasurementVideoMock(...args),
  listCamHostKeys: () => listCamHostKeysMock(),
  listDeviceLabels: () => listDeviceLabelsMock(),
  excludeMeasurementBp: (...args: any[]) => excludeMeasurementBpMock(...args),
  getTenkoOffices: (...args: any[]) => getTenkoOfficesMock(...args),
  interruptTenkoSession: (...args: any[]) => interruptTenkoSessionMock(...args),
  listTenkoSessions: (...args: any[]) => listTenkoSessionsMock(...args),
  listTimePunches: (...args: any[]) => listTimePunchesMock(...args),
  downloadTenkoRecordsCsv: (...args: any[]) => downloadTenkoRecordsCsvMock(...args),
  findTenkoRecordForSession: (...args: any[]) => findTenkoRecordForSessionMock(...args),
  listTenkoIdentityClips: (...args: any[]) => listTenkoIdentityClipsMock(...args),
  fetchIdentityFacePhoto: vi.fn(async () => null),
  fetchCamClip: vi.fn(async () => null),
  fetchReportAudio: vi.fn(async () => null),
  resumeTenkoSession: vi.fn(),
  cancelTenkoSession: vi.fn(),
}))

/** onMounted の await 群を流し切る */
const flush = () => new Promise(resolve => setTimeout(resolve, 0))

const EMPLOYEE = { id: 'emp-1', tenant_id: 't-1', nfc_id: 'nfc-1', name: '山田太郎', role: ['driver'], created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }

/** 乗務員が引ける行 (免許証あり、nfc_id が employee と一致)。 */
const ROW_WITH_EMPLOYEE = {
  id: 'hm-1', tenant_id: 't-1', device_id: 'dev-1', kind: 'license', seq: 1,
  session_id: 's-1', recorded_at: '2026-09-12T00:33:00.000Z', created_at: '2026-09-12T00:33:00.000Z',
  payload: { nfc_id: 'nfc-1', issue: '20200101', expiry: '20300101' },
}

/** 乗務員が引けない行 (免許証タップ無し = 単発のアルコール測定)。 */
const ROW_WITHOUT_EMPLOYEE = {
  id: 'hm-2', tenant_id: 't-1', device_id: 'dev-1', kind: 'alcohol', seq: 1,
  session_id: 's-2', recorded_at: '2026-09-12T01:00:00.000Z', created_at: '2026-09-12T01:00:00.000Z',
  payload: { value: 0.1, result: 'normal' },
}

function apiMeasurement(overrides: Record<string, unknown> = {}) {
  return {
    id: 'm-near', tenant_id: 't-1', employee_id: 'emp-1', alcohol_value: 0.1, result_type: 'normal',
    device_use_count: 1, measured_at: '2026-09-12T00:33:00.000Z', created_at: '2026-09-12T00:33:00.000Z',
    updated_at: '2026-09-12T00:33:00.000Z', status: 'completed',
    ...overrides,
  }
}

async function mountViewer() {
  const wrapper = await mountSuspended(HubMeasurementsViewer)
  await flush()
  await wrapper.vm.$nextTick()
  return wrapper
}

describe('HubMeasurementsViewer — 点呼タブから測定詳細を開く', () => {
  beforeEach(() => {
    listHubMeasurementsMock.mockClear()
    listHubMeasurementsMock.mockResolvedValue({ items: [ROW_WITH_EMPLOYEE, ROW_WITHOUT_EMPLOYEE], limit: 50, offset: 0, has_more: false })
    getEmployeesMock.mockClear()
    getEmployeesMock.mockResolvedValue([EMPLOYEE])
    getMeasurementsMock.mockClear()
    getMeasurementsMock.mockResolvedValue({ measurements: [], total: 0, page: 1, per_page: 20 })
    fetchFacePhotoMock.mockClear()
    fetchMeasurementVideoMock.mockClear()
  })

  it('乗務員が引けた行にだけ「測定詳細」ボタンを出す', async () => {
    const wrapper = await mountViewer()
    const rows = wrapper.findAll('tbody > tr').filter(tr => !tr.text().includes('端末計時'))
    expect(rows).toHaveLength(2)
    const buttonTexts = (tr: typeof rows[number]) => tr.findAll('button').map(b => b.text())

    expect(buttonTexts(rows[0]!)).toContain('測定詳細')
    expect(buttonTexts(rows[1]!)).not.toContain('測定詳細')
    wrapper.unmount()
  })

  it('一覧の読み込み時には getMeasurements を呼ばない (行ごとの N+1 を作らない)', async () => {
    await mountViewer()
    expect(getMeasurementsMock).not.toHaveBeenCalled()
  })

  it('押すと employee_id と ±15 分の ISO (UTC) で getMeasurements が 1 回呼ばれ、いちばん近い測定で開く', async () => {
    const near = apiMeasurement({ id: 'm-near', measured_at: '2026-09-12T00:30:00.000Z', alcohol_value: 0.111 })
    const far = apiMeasurement({ id: 'm-far', measured_at: '2026-09-12T00:20:00.000Z', alcohol_value: 0.222 })
    getMeasurementsMock.mockResolvedValueOnce({ measurements: [far, near], total: 2, page: 1, per_page: 20 })

    const wrapper = await mountViewer()
    const rows = wrapper.findAll('tbody > tr').filter(tr => !tr.text().includes('端末計時'))
    const btn = rows[0]!.findAll('button').find(b => b.text() === '測定詳細')!
    await btn.trigger('click')
    await flush()
    await wrapper.vm.$nextTick()

    expect(getMeasurementsMock).toHaveBeenCalledTimes(1)
    expect(getMeasurementsMock).toHaveBeenCalledWith({
      employee_id: 'emp-1',
      date_from: '2026-09-12T00:18:00.000Z',
      date_to: '2026-09-12T00:48:00.000Z',
    }, 'default')
    // いちばん近い (誤差 3 分) 側の測定値が開く
    expect(wrapper.text()).toContain('0.111')
    expect(wrapper.text()).not.toContain('0.222')
    wrapper.unmount()
  })

  it('詳細で血圧を外すと、開いている測定を外した後の測定に差し替える (Refs ippoan/alc-app#676)', async () => {
    const m = apiMeasurement({ systolic: 150, diastolic: 90 })
    getMeasurementsMock.mockResolvedValueOnce({ measurements: [m], total: 1, page: 1, per_page: 20 })
    excludeMeasurementBpMock.mockResolvedValueOnce({
      ...m, bp_excluded_at: '2026-09-12T01:00:00.000Z', bp_excluded_reason: 'テレコ', bp_excluded_by_name: '運行 太郎',
    })

    // 外した人の氏名は生体で確かめた運行管理者 (書き換えられない表示。useResponsibleManagerName)
    useManagerAuth().setVerifiedManager({ id: 'mgr-1', name: '運行 太郎' })
    const wrapper = await mountViewer()
    const rows = wrapper.findAll('tbody > tr').filter(tr => !tr.text().includes('端末計時'))
    await rows[0]!.findAll('button').find(b => b.text() === '測定詳細')!.trigger('click')
    await flush()
    await wrapper.vm.$nextTick()
    await wrapper.find('[data-testid="bp-exclude-open"]').trigger('click')
    await wrapper.find('[data-testid="bp-exclude-reason"]').setValue('テレコ')
    await wrapper.find('[data-testid="bp-exclude-submit"]').trigger('click')
    await flush()
    await wrapper.vm.$nextTick()

    expect(excludeMeasurementBpMock).toHaveBeenCalledWith('m-near', { reason: 'テレコ', excluded_by_name: '運行 太郎' })
    expect(wrapper.find('[data-testid="bp-excluded"]').text()).toContain('テレコ・運行 太郎')
    wrapper.unmount()
    useManagerAuth().setManagerId(null)
  })

  it('取得中はボタンを disabled にする', async () => {
    let resolveFn: ((v: any) => void) | undefined
    getMeasurementsMock.mockImplementationOnce(() => new Promise((resolve) => { resolveFn = resolve }))
    const wrapper = await mountViewer()
    const rows = wrapper.findAll('tbody > tr').filter(tr => !tr.text().includes('端末計時'))
    const btn = rows[0]!.findAll('button').find(b => b.text() === '測定詳細' || b.text() === '検索中…')!
    await btn.trigger('click')
    await wrapper.vm.$nextTick()

    const btnAfter = rows[0]!.findAll('button').find(b => b.text() === '検索中…')!
    expect(btnAfter.attributes('disabled')).toBeDefined()

    resolveFn!({ measurements: [], total: 0, page: 1, per_page: 20 })
    await flush()
    wrapper.unmount()
  })

  it('0 件なら「この点呼に対応する測定が見つかりません」を行内に出す', async () => {
    getMeasurementsMock.mockResolvedValueOnce({ measurements: [], total: 0, page: 1, per_page: 20 })
    const wrapper = await mountViewer()
    const rows = wrapper.findAll('tbody > tr').filter(tr => !tr.text().includes('端末計時'))
    const btn = rows[0]!.findAll('button').find(b => b.text() === '測定詳細')!
    await btn.trigger('click')
    await flush()
    await wrapper.vm.$nextTick()

    expect(rows[0]!.text()).toContain('この点呼に対応する測定が見つかりません')
    wrapper.unmount()
  })

  it('失敗したら「測定を取得できませんでした」を行内に出す', async () => {
    getMeasurementsMock.mockRejectedValueOnce(new Error('network error'))
    const wrapper = await mountViewer()
    const rows = wrapper.findAll('tbody > tr').filter(tr => !tr.text().includes('端末計時'))
    const btn = rows[0]!.findAll('button').find(b => b.text() === '測定詳細')!
    await btn.trigger('click')
    await flush()
    await wrapper.vm.$nextTick()

    expect(rows[0]!.text()).toContain('測定を取得できませんでした')
    wrapper.unmount()
  })
})

describe('HubMeasurementsViewer — 端末は名前 (ID はツールチップ)', () => {
  const NAMES = [
    { device_id: 'alarm:fp-1', label: '事務所の機体', revoked: false },
    { device_id: 'alarm:old', label: '旧機', revoked: true },
    { device_id: 'alarm:nolabel', label: null, revoked: false },
  ]

  beforeEach(() => {
    resetDeviceNames()
    listHubMeasurementsMock.mockClear()
    getEmployeesMock.mockResolvedValue([])
    listCamHostKeysMock.mockResolvedValue({ keys: [], names: NAMES })
    listDeviceLabelsMock.mockResolvedValue({ devices: [{ device_id: 'dev-1', label: '旧ハブ' }] })
  })

  it('★ 「端末」列は machine_id (鍵に畳んだ ID) から引いた名前。ID は title。machine_id が無い古い応答は device_id から引く', async () => {
    listHubMeasurementsMock.mockResolvedValue({
      items: [
        { ...ROW_WITHOUT_EMPLOYEE, id: 'a', session_id: 'sa', device_id: 'cores3-a', via_device_id: 'cores3-a', machine_id: 'alarm:fp-1' },
        { ...ROW_WITHOUT_EMPLOYEE, id: 'b', session_id: 'sb', device_id: 'dev-1' },
        { ...ROW_WITHOUT_EMPLOYEE, id: 'c', session_id: 'sc', device_id: 'dev-9', machine_id: null },
      ],
      limit: 50, offset: 0, has_more: false,
    })
    const wrapper = await mountViewer()
    const cells = wrapper.findAll('[data-testid="hub-device"]')
    expect(cells.map(c => c.text())).toEqual(['事務所の機体', '旧ハブ (鍵の ID 未登録)', '名前未登録の端末'])
    expect(cells.map(c => c.attributes('title'))).toEqual(['alarm:fp-1', 'dev-1', 'dev-9'])
    wrapper.unmount()
  })

  it('★ 絞り込みは名前の選択肢 (中身は鍵の ID)。選んで検索すると鍵の ID で絞る。名前が無い鍵・鍵でない ID は選択肢に出ない', async () => {
    listHubMeasurementsMock.mockResolvedValue({ items: [], limit: 50, offset: 0, has_more: false })
    const wrapper = await mountViewer()
    const select = wrapper.find('[data-testid="hub-device-filter"]')
    expect(select.findAll('option').map(o => [o.attributes('value'), o.text()])).toEqual([
      ['', 'すべて'], ['alarm:fp-1', '事務所の機体'],
    ])
    await select.setValue('alarm:fp-1')
    await wrapper.findAll('button').find(b => b.text() === '検索')!.trigger('click')
    await flush()
    expect(listHubMeasurementsMock).toHaveBeenLastCalledWith(expect.objectContaining({ device_id: 'alarm:fp-1' }), 'default')
    await wrapper.findAll('button').find(b => b.text() === '条件クリア')!.trigger('click')
    await flush()
    expect(listHubMeasurementsMock).toHaveBeenLastCalledWith(expect.objectContaining({ device_id: undefined }), 'default')
    wrapper.unmount()
  })

  it('★ 失効した端末は既定で選択肢から外す。「失効した端末を除く」を外すと出て、戻すと選んでいた失効の端末は「すべて」に戻る', async () => {
    listHubMeasurementsMock.mockResolvedValue({ items: [], limit: 50, offset: 0, has_more: false })
    const wrapper = await mountViewer()
    const select = wrapper.find('[data-testid="hub-device-filter"]')
    const optionIds = () => select.findAll('option').map(o => o.attributes('value'))
    const checkbox = wrapper.find('[data-testid="hub-device-hide-revoked"]')
    expect((checkbox.element as HTMLInputElement).checked).toBe(true)
    expect(optionIds()).toEqual(['', 'alarm:fp-1'])

    await checkbox.setValue(false)
    expect(optionIds()).toEqual(['', 'alarm:fp-1', 'alarm:old'])
    expect(select.findAll('option')[2]!.text()).toBe('旧機 (失効)')
    await select.setValue('alarm:old')

    await checkbox.setValue(true)
    await wrapper.vm.$nextTick()
    expect(optionIds()).toEqual(['', 'alarm:fp-1'])
    expect((select.element as HTMLSelectElement).value).toBe('')
    await wrapper.findAll('button').find(b => b.text() === '検索')!.trigger('click')
    await flush()
    expect(listHubMeasurementsMock).toHaveBeenLastCalledWith(expect.objectContaining({ device_id: undefined }), 'default')

    // 失効していない端末を選んでいれば、除く側に戻しても選択はそのまま
    await select.setValue('alarm:fp-1')
    await checkbox.setValue(false)
    await checkbox.setValue(true)
    await wrapper.vm.$nextTick()
    expect((select.element as HTMLSelectElement).value).toBe('alarm:fp-1')
    wrapper.unmount()
  })

  it('名前の表が取れなくても一覧は出る (選択肢は「すべて」だけ・名前は名前未登録の端末)', async () => {
    listCamHostKeysMock.mockRejectedValue(new Error('403'))
    listDeviceLabelsMock.mockRejectedValue(new Error('403'))
    listHubMeasurementsMock.mockResolvedValue({ items: [{ ...ROW_WITHOUT_EMPLOYEE, machine_id: 'alarm:fp-1' }], limit: 50, offset: 0, has_more: false })
    const wrapper = await mountViewer()
    expect(wrapper.find('[data-testid="hub-device-filter"]').findAll('option')).toHaveLength(1)
    expect(wrapper.find('[data-testid="hub-device"]').text()).toBe('名前未登録の端末')
    wrapper.unmount()
  })
})

describe('HubMeasurementsViewer — 点呼の区分と実施場所', () => {
  beforeEach(() => {
    getEmployeesMock.mockResolvedValue([EMPLOYEE])
    listHubMeasurementsMock.mockResolvedValue({
      items: [
        // 同じ点呼: 免許証の行には点呼が結ばれず、アルコールの行に結ばれている
        { ...ROW_WITH_EMPLOYEE, id: 'hm-a', kind: 'alcohol', payload: { value: 0, result: 'normal' }, tenko_method: 'IT点呼', manager_judgment_method: 'in_person', tenko_location: '本社営業所' },
        // 同じ点呼の古い測定に別の点呼が結ばれていても、新しい方 (先に来る行) を採る
        { ...ROW_WITH_EMPLOYEE, id: 'hm-b', kind: 'temperature', payload: { value: 36.5 }, tenko_method: '遠隔点呼', tenko_location: '別営業所' },
        ROW_WITH_EMPLOYEE,
        { ...ROW_WITHOUT_EMPLOYEE, tenko_method: 'IT点呼', manager_judgment_method: 'it', tenko_location: null },
        { ...ROW_WITHOUT_EMPLOYEE, id: 'hm-3', session_id: 's-3' },
      ],
      limit: 50, offset: 0, has_more: false,
    })
  })

  it('★ 束ねた測定のどれかに結ばれた点呼の区分 (IT点呼を対面で確定したら対面点呼) と実施場所を出す。無ければ — (ハブ測定値タブ)', async () => {
    const wrapper = await mountSuspended(HubMeasurementsViewer, { props: { scope: 'all' } })
    await flush()
    await wrapper.vm.$nextTick()
    expect(wrapper.findAll('thead th').map(th => th.text())).toEqual(expect.arrayContaining(['区分', '実施場所']))
    expect(wrapper.findAll('[data-testid="hub-tenko-method"]').map(td => td.text())).toEqual(['対面点呼', 'IT点呼', '—'])
    expect(wrapper.findAll('[data-testid="hub-tenko-location"]').map(td => td.text())).toEqual(['本社営業所', '—', '—'])
  })

  it('打刻タブ (scope=timecard) には区分・実施場所の列を出さない', async () => {
    const wrapper = await mountSuspended(HubMeasurementsViewer, { props: { scope: 'timecard' } })
    await flush()
    await wrapper.vm.$nextTick()
    const heads = wrapper.findAll('thead th').map(th => th.text())
    expect(heads).not.toContain('区分')
    expect(heads).not.toContain('実施場所')
  })

  it('JSON を開いた行は列数ぶん colspan を取る', async () => {
    listTenkoSessionsMock.mockResolvedValue({ sessions: [{ id: 'ts-1', employee_id: 'emp-1', status: 'completed', created_at: '2026-09-12T00:40:00.000Z' }], total: 1, page: 1, per_page: 50 })
    for (const [scope, span] of [['tenko', '13'], ['timecard', '9'], ['all', '11']] as const) {
      const wrapper = await mountSuspended(HubMeasurementsViewer, { props: { scope } })
      await flush()
      await wrapper.vm.$nextTick()
      await wrapper.find('tbody button').trigger('click')
      expect(wrapper.find('td[colspan]').attributes('colspan')).toBe(span)
    }
  })
})

describe('HubMeasurementsViewer — 点呼まで進まなかった回は「未完了」と理由', () => {
  beforeEach(() => {
    getEmployeesMock.mockResolvedValue([EMPLOYEE])
    listHubMeasurementsMock.mockResolvedValue({
      items: [
        // ① アルコールは届いたが測定が started のまま (2026-11-13 4:10 の実例)
        { ...ROW_WITHOUT_EMPLOYEE, id: 'u-1', session_id: 'u1', measurement_status: 'started' },
        // ② 体温だけで止まった
        { ...ROW_WITHOUT_EMPLOYEE, id: 'u-2', session_id: 'u2', kind: 'temperature', payload: { value: 36.8 }, measurement_status: 'started' },
        // ③ 完了して点呼もある
        { ...ROW_WITHOUT_EMPLOYEE, id: 'u-3', session_id: 'u3', measurement_status: 'completed', tenko_method: '通常点呼', tenko_location: '釧路営業所' },
        // ④ 完了したが点呼が無い / ⑤ 測定に結ばれない
        { ...ROW_WITHOUT_EMPLOYEE, id: 'u-4', session_id: 'u4', measurement_status: 'completed' },
        { ...ROW_WITH_EMPLOYEE, id: 'u-5', session_id: 'u5' },
      ],
      limit: 50, offset: 0, has_more: false,
    })
  })

  it('★ 測定が完了していない回は「未完了」とどこで止まったかを出す。完了・結ばれない行は従来どおり (ハブ測定値タブ)', async () => {
    const wrapper = await mountSuspended(HubMeasurementsViewer, { props: { scope: 'all' } })
    await flush()
    await wrapper.vm.$nextTick()
    const cells = wrapper.findAll('[data-testid="hub-tenko-method"]').map(td => td.text())
    expect(cells[0]).toBe('未完了アルコールは測ったが、画面で点呼が保存されていない')
    expect(cells[1]).toBe('未完了アルコールを測る前に止まった')
    expect(cells.slice(2)).toEqual(['通常点呼', '—', '—'])
    expect(wrapper.findAll('[data-testid="hub-tenko-incomplete-reason"]')).toHaveLength(2)
  })
})

describe('HubMeasurementsViewer — ハブ測定値タブの営業所の絞り込み・CSV・件数', () => {
  /** 点呼に結ばれた行と、結ばれていない行 */
  const HUB_ROWS = [
    {
      ...ROW_WITH_EMPLOYEE, id: 't-1', session_id: 'st1', kind: 'alcohol', machine_id: 'alarm:fp-1',
      payload: { value: 0.012, result: 'normal' },
      tenko_method: '通常点呼', tenko_location: '本社営業所', measurement_status: 'completed',
      tenko_session_id: 'sess-1', tenko_session_status: 'interrupted',
    },
    { ...ROW_WITH_EMPLOYEE, id: 't-2', session_id: 'st1', machine_id: 'alarm:fp-1' },
    {
      ...ROW_WITHOUT_EMPLOYEE, id: 't-3', session_id: 'st2', kind: 'temperature', payload: { value: 36.4 },
      measurement_status: 'started',
    },
    { ...ROW_WITHOUT_EMPLOYEE, id: 't-4', session_id: 'st3', kind: 'alcohol', payload: { result: 'error', value: 0 } },
  ]

  beforeEach(() => {
    resetDeviceNames()
    listCamHostKeysMock.mockReset()
    listCamHostKeysMock.mockResolvedValue({ keys: [], names: [{ device_id: 'alarm:fp-1', label: '事務所の機体' }] as any[] })
    listDeviceLabelsMock.mockReset()
    listDeviceLabelsMock.mockResolvedValue({ devices: [] })
    listHubMeasurementsMock.mockReset()
    listHubMeasurementsMock.mockResolvedValue({ items: HUB_ROWS, limit: 50, offset: 0, has_more: false })
    getEmployeesMock.mockReset()
    getEmployeesMock.mockResolvedValue([{ ...EMPLOYEE, code: 'E01' }])
    getTenkoOfficesMock.mockReset()
    getTenkoOfficesMock.mockResolvedValue({
      offices: [
        { id: 'off-1', name: '本社営業所', company_name: null },
        { id: 'off-2', name: '北営業所', company_name: '大石運輸' },
      ] as any[],
      vehicles: [], carins_bases: [],
    })
  })

  async function mountAll(props: Record<string, unknown> = {}) {
    const wrapper = await mountSuspended(HubMeasurementsViewer, { props: { scope: 'all', ...props } })
    await flush()
    await wrapper.vm.$nextTick()
    return wrapper
  }

  it('営業所を選んで検索すると office_id で絞り、条件クリアで外す。システム管理者は管理画面の口で引く', async () => {
    const wrapper = await mountAll()
    expect(getTenkoOfficesMock).toHaveBeenCalledWith('admin')
    const select = wrapper.find('[data-testid="hub-office-filter"]')
    expect(select.findAll('option').map(o => o.text())).toEqual(['すべて', '本社営業所', '大石運輸 北営業所'])
    await select.setValue('off-2')
    await wrapper.findAll('button').find(b => b.text() === '検索')!.trigger('click')
    await flush()
    expect(listHubMeasurementsMock).toHaveBeenLastCalledWith(expect.objectContaining({ office_id: 'off-2' }), 'default')
    await wrapper.findAll('button').find(b => b.text() === '条件クリア')!.trigger('click')
    await flush()
    expect(listHubMeasurementsMock).toHaveBeenLastCalledWith(expect.objectContaining({ office_id: undefined }), 'default')
    wrapper.unmount()
  })

  it('「本日」で受信日時を今日 (JST) の 00:00〜23:59 にして引き直す。他の絞り込みは残す', async () => {
    // UTC 2026-12-15 16:30 = JST 2026-12-16 01:30 (UTC の日付だと前日になる時間帯)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-15T16:30:00.000Z'))
    try {
      const wrapper = await mountAll()
      await wrapper.find('[data-testid="hub-office-filter"]').setValue('off-2')
      const inputs = wrapper.findAll('input[type="datetime-local"]')
      listHubMeasurementsMock.mockClear()
      await wrapper.find('[data-testid="hub-today"]').trigger('click')
      await flush()
      expect((inputs[0]!.element as HTMLInputElement).value).toBe('2026-12-16T00:00')
      expect((inputs[1]!.element as HTMLInputElement).value).toBe('2026-12-16T23:59')
      expect(listHubMeasurementsMock).toHaveBeenCalledTimes(1)
      expect(listHubMeasurementsMock).toHaveBeenLastCalledWith(expect.objectContaining({
        office_id: 'off-2',
        offset: 0,
        from: new Date('2026-12-16T00:00').toISOString(),
        to: new Date('2026-12-16T23:59').toISOString(),
      }), 'default')
      wrapper.unmount()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('営業所が取れなくても一覧は出る (選択肢は「すべて」だけ)。打刻の範囲では営業所を引かない', async () => {
    getTenkoOfficesMock.mockRejectedValue(new Error('403'))
    const wrapper = await mountAll()
    expect(wrapper.find('[data-testid="hub-office-filter"]').findAll('option')).toHaveLength(1)
    expect(wrapper.findAll('[data-testid="hub-tenko-method"]').length).toBeGreaterThan(0)
    wrapper.unmount()
    getTenkoOfficesMock.mockClear()
    const tc = await mountSuspended(HubMeasurementsViewer, { props: { scope: 'timecard' } })
    await flush()
    expect(getTenkoOfficesMock).not.toHaveBeenCalled()
    expect(tc.find('[data-testid="hub-office-filter"]').exists()).toBe(false)
    tc.unmount()
  })

  it('ハブ測定値タブには操作の列を出さない (運行管理者でも)', async () => {
    const wrapper = await mountAll({ manager: true })
    expect(wrapper.find('[data-testid="hub-tenko-actions"]').exists()).toBe(false)
    expect(wrapper.findAll('th').map(t => t.text())).not.toContain('操作')
    wrapper.unmount()
  })

  it('種別で絞れる (ハブ測定値タブだけ)', async () => {
    const wrapper = await mountAll()
    const select = wrapper.find('[data-testid="hub-kind-filter"]')
    await select.setValue('alcohol')
    await wrapper.findAll('button').find(b => b.text() === '検索')!.trigger('click')
    await flush()
    expect(listHubMeasurementsMock).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'alcohol' }), 'default')
    wrapper.unmount()
  })

  it('CSV は今の絞り込みの全ページを引き、1 回の点呼を 1 行にして保存する', async () => {
    const saved: string[] = []
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockImplementation((b: Blob | MediaSource) => {
      void (b as Blob).text().then(t => saved.push(t))
      return 'blob:csv'
    })
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const wrapper = await mountAll()
    listHubMeasurementsMock.mockReset()
    listHubMeasurementsMock
      .mockResolvedValueOnce({ items: HUB_ROWS.slice(0, 2), limit: 200, offset: 0, has_more: true })
      .mockResolvedValueOnce({ items: HUB_ROWS.slice(2), limit: 200, offset: 200, has_more: false })
    await wrapper.find('[data-testid="hub-csv"]').trigger('click')
    await flush()
    await flush()
    expect(listHubMeasurementsMock.mock.calls.map(c => [(c[0] as any).offset, (c[0] as any).limit])).toEqual([[0, 200], [200, 200]])
    expect(click).toHaveBeenCalledTimes(1)
    const lines = saved[0]!.replace(/^﻿/, '').trim().split('\r\n')
    expect(lines[0]).toBe('"受信日時","端末","乗務員","社員番号","区分","実施場所","免許 有効期限","アルコール (mg/L)","判定","体温 (℃)"')
    expect(lines).toHaveLength(4)
    // 過去の行で機体が正常 (normal) と送った値ありも、読み口で over に倒し「検知」(意図どおり。Refs #983)
    expect(lines[1]).toContain('"事務所の機体","山田太郎","E01","通常点呼","本社営業所","2030-01-01","0.012","検知"')
    expect(lines[2]).toContain('"","","未完了 (アルコールを測る前に止まった)","","","","","36.4"')
    // 吹込不良は値を出さない
    expect(lines[3]).toMatch(/,"",".+",""$/)
    createUrl.mockRestore()
    revoke.mockRestore()
    click.mockRestore()
    wrapper.unmount()
  })

  it('全体の件数と点呼の数を出す (API が返さない間はページの範囲だけ)。打刻を除く指定は送らない', async () => {
    listHubMeasurementsMock.mockResolvedValue({ items: HUB_ROWS, limit: 50, offset: 0, has_more: true, total: 135, total_sessions: 42 })
    const wrapper = await mountAll()
    expect(listHubMeasurementsMock).toHaveBeenLastCalledWith(expect.objectContaining({ per_session: true }), 'default')
    expect((listHubMeasurementsMock.mock.calls.at(-1)![0] as any).exclude_kind).toBeUndefined()
    expect(wrapper.text()).toContain('1〜3 点呼目 / 全 42 点呼 (測定 135 件)')
    // 取得に失敗したら件数も消す
    listHubMeasurementsMock.mockRejectedValueOnce(new Error('x'))
    await wrapper.findAll('button').find(b => b.text() === '検索')!.trigger('click')
    await flush()
    expect(wrapper.text()).not.toContain('全 42 点呼')
    // 古い API (total 無し) はページの範囲だけ
    listHubMeasurementsMock.mockResolvedValueOnce({ items: HUB_ROWS, limit: 50, offset: 0, has_more: false })
    await wrapper.findAll('button').find(b => b.text() === '検索')!.trigger('click')
    await flush()
    expect(wrapper.text()).toContain('1〜4 件目 (3 点呼)')
    expect(wrapper.text()).not.toContain('全 ')
    wrapper.unmount()
  })

  it('CSV の取得に失敗したら一覧の上に出す', async () => {
    const wrapper = await mountAll()
    listHubMeasurementsMock.mockRejectedValueOnce(new Error('CSV 取得失敗'))
    await wrapper.find('[data-testid="hub-csv"]').trigger('click')
    await flush()
    expect(wrapper.text()).toContain('CSV 取得失敗')
    listHubMeasurementsMock.mockRejectedValueOnce('x')
    await wrapper.find('[data-testid="hub-csv"]').trigger('click')
    await flush()
    expect(wrapper.text()).toContain('CSV の出力に失敗しました')
    wrapper.unmount()
  })
})

describe('HubMeasurementsViewer — 点呼タブは点呼 (tenko_sessions) 軸の一覧 (Refs #793)', () => {
  /** 北九州の形: ハブの測定が無い点呼 (値は点呼から) */
  const S_KITAKYUSHU = {
    id: 'ts-k', tenant_id: 't-1', employee_id: 'emp-1', tenko_type: 'pre_operation', status: 'completed',
    tenko_method: '通常点呼', manager_judgment_method: null, location: '北九州営業所',
    alcohol_value: 0, alcohol_result: 'normal', temperature: 36.2,
    started_at: '2026-12-02T00:10:00.000Z', created_at: '2026-12-02T00:12:00.000Z', device_id: 'alarm:fp-1',
  }
  /** 釧路の形: ハブの測定が明細に付く点呼 (中断中。アルコール・体温は点呼に無くハブから) */
  const S_KUSHIRO = {
    id: 'ts-r', tenant_id: 't-1', employee_id: 'emp-2', tenko_type: 'pre_operation', status: 'interrupted',
    tenko_method: 'IT点呼', manager_judgment_method: 'in_person', location: null,
    alcohol_value: null, alcohol_result: null, temperature: null,
    started_at: null, created_at: '2026-12-02T01:00:00.000Z', device_id: null,
  }
  const HUB = [
    { ...ROW_WITHOUT_EMPLOYEE, id: 'h-1', session_id: 'hs-1', kind: 'alcohol', payload: { value: 0.012, result: 'normal' }, tenko_session_id: 'ts-r', tenko_session_status: 'interrupted', tenko_location: '釧路営業所' },
    { ...ROW_WITHOUT_EMPLOYEE, id: 'h-2', session_id: 'hs-1', kind: 'temperature', payload: { value: 36.4 }, tenko_session_id: 'ts-r' },
    // 免許証の行は点呼に結ばれない。同じハブの点呼 (session_id) から引き当てる
    { ...ROW_WITH_EMPLOYEE, id: 'h-3', session_id: 'hs-1', payload: { nfc_id: 'nfc-2', issue: '20200101', expiry: '20300101' } },
    // 点呼に結ばれない測定 (どの点呼の明細にもしない)
    { ...ROW_WITHOUT_EMPLOYEE, id: 'h-4', session_id: 'hs-x' },
    { ...ROW_WITHOUT_EMPLOYEE, id: 'h-5', session_id: null },
  ]
  const EMP2 = { ...EMPLOYEE, id: 'emp-2', nfc_id: 'nfc-2', name: '佐藤次郎', code: 'E02' }

  function sessionsRes(sessions: any[], extra: Record<string, unknown> = {}) {
    return { sessions, total: sessions.length, page: 1, per_page: 50, ...extra }
  }

  beforeEach(() => {
    resetDeviceNames()
    listCamHostKeysMock.mockReset()
    listCamHostKeysMock.mockResolvedValue({ keys: [], names: [{ device_id: 'alarm:fp-1', label: '事務所の機体' }] as any[] })
    listDeviceLabelsMock.mockReset()
    listDeviceLabelsMock.mockResolvedValue({ devices: [] })
    listTenkoSessionsMock.mockReset()
    listTenkoSessionsMock.mockResolvedValue(sessionsRes([S_KITAKYUSHU, S_KUSHIRO]))
    listHubMeasurementsMock.mockReset()
    listHubMeasurementsMock.mockResolvedValue({ items: HUB, limit: 200, offset: 0, has_more: false })
    getEmployeesMock.mockReset()
    getEmployeesMock.mockResolvedValue([{ ...EMPLOYEE, code: 'E01' }, EMP2])
    getTenkoOfficesMock.mockReset()
    getTenkoOfficesMock.mockResolvedValue({ offices: [{ id: 'off-1', name: '本社営業所', company_name: null }] as any[], vehicles: [], carins_bases: [] })
    getMeasurementsMock.mockReset()
    getMeasurementsMock.mockResolvedValue({ measurements: [], total: 0, page: 1, per_page: 20 })
    localStorage.clear()
  })

  async function mountTenko(props: Record<string, unknown> = {}) {
    const wrapper = await mountSuspended(HubMeasurementsViewer, { props: { scope: 'tenko', ...props } })
    await flush()
    await flush()
    await wrapper.vm.$nextTick()
    return wrapper
  }

  const cellTexts = (w: any, id: string) => w.findAll(`[data-testid="${id}"]`).map((c: any) => c.text())
  const mainRows = (w: any) => w.findAll('tbody > tr').filter((tr: any) => !tr.text().includes('端末計時'))

  it('★ (a)(b) 1 行 = 1 点呼。ハブの測定が無い点呼 (北九州) も行に出し、値は点呼から。ハブの測定がある点呼 (釧路) は明細と免許証が付く', async () => {
    const wrapper = await mountTenko()
    expect(listTenkoSessionsMock).toHaveBeenCalledWith({
      device_id: undefined, office_id: undefined, date_from: undefined, date_to: undefined, page: 1, per_page: 50,
    }, 'default')
    // 明細はそのページの点呼の時間帯 (前後 1 時間の余白) でまとめて 1 回。打刻は除く
    expect(listHubMeasurementsMock).toHaveBeenCalledTimes(1)
    expect(listHubMeasurementsMock).toHaveBeenCalledWith({
      from: '2026-12-01T23:12:00.000Z', to: '2026-12-02T02:00:00.000Z', exclude_kind: 'timecard', limit: 200, offset: 0,
    }, 'default')
    expect(mainRows(wrapper)).toHaveLength(2)
    expect(cellTexts(wrapper, 'hub-device')).toEqual(['事務所の機体', '—'])
    expect(cellTexts(wrapper, 'hub-employee')).toEqual(['山田太郎 (E01)', '佐藤次郎 (E02)'])
    expect(cellTexts(wrapper, 'hub-tenko-method')).toEqual(['通常点呼業務前', '対面点呼業務前中断中'])
    // 実施場所は点呼の location。無ければ明細の点呼の場所
    expect(cellTexts(wrapper, 'hub-tenko-location')).toEqual(['北九州営業所', '釧路営業所'])
    const [k, r] = mainRows(wrapper)
    expect(k.text()).toContain('0.000 mg/L')
    expect(k.text()).toContain('36.2')
    expect(k.text()).toContain('JSON を表示 (0)')
    expect(r.text()).toContain('2030-01-01')
    expect(r.text()).toContain('交付 2020-01-01')
    expect(r.text()).toContain('0.012 mg/L')
    expect(r.text()).toContain('36.4')
    expect(r.findAll('span.rounded').map((b: any) => b.text())).toEqual(expect.arrayContaining(['alcohol', 'temperature', 'license']))
    expect(r.text()).toContain('JSON を表示 (3)')
    // 件数は点呼の数だけ (測定の件数は出さない)
    expect(wrapper.text()).toContain('1〜2 点呼目 / 全 2 点呼')
    expect(wrapper.text()).not.toContain('測定 ')
    // 打刻のカードの列は出さない
    expect(wrapper.findAll('thead th').map(th => th.text())).not.toContain('カード')
    wrapper.unmount()
  })

  it('★ 中断中・取消の点呼は区分に印と理由を出す (理由が無ければ印だけ)', async () => {
    listTenkoSessionsMock.mockResolvedValue(sessionsRes([
      { ...S_KUSHIRO, cancel_reason: '体調不良のため' },
      { ...S_KITAKYUSHU, id: 'ts-c', status: 'cancelled', cancel_reason: '乗務取りやめ' },
      { ...S_KITAKYUSHU, id: 'ts-n', status: 'interrupted', cancel_reason: null },
      S_KITAKYUSHU,
    ]))
    const wrapper = await mountTenko()
    expect(cellTexts(wrapper, 'hub-tenko-stopped')).toEqual(['中断中', '取消', '中断中'])
    expect(cellTexts(wrapper, 'hub-tenko-stop-reason')).toEqual(['理由: 体調不良のため', '理由: 乗務取りやめ'])
    wrapper.unmount()
  })

  it('★ 中断は段階の名前で出す: 再開済み・再開して続けた・中断で終了は控えめな色、中断中は橙 (Refs #676)', async () => {
    listTenkoSessionsMock.mockResolvedValue(sessionsRes([
      { ...S_KITAKYUSHU, id: 'ts-m', status: 'interrupted', resumed_by_name: '鈴木', resume_identity_method: null },
      // 再開の子がまた中断した (氏名は親から写るが本人確認の方法も入っている) = 未確認
      { ...S_KITAKYUSHU, id: 'ts-k', status: 'interrupted', resumed_by_name: '鈴木', resume_identity_method: 'face' },
      { ...S_KITAKYUSHU, id: 'ts-u', status: 'interrupted', resumed_by_name: null },
      { ...S_KITAKYUSHU, id: 'ts-c', status: 'interrupted', resumed_by_name: '鈴木', child_session_id: 'child-1' },
      { ...S_KITAKYUSHU, id: 'ts-d', status: 'interrupted', interrupt_closed_at: '2026-12-15T01:00:00Z' },
      // サーバーが段階を返せばそれに従う
      { ...S_KITAKYUSHU, id: 'ts-p', status: 'interrupted', phase: 'continued' },
    ]))
    const wrapper = await mountTenko()
    expect(cellTexts(wrapper, 'hub-tenko-stopped')).toEqual(['再開済み', '中断中', '中断中', '再開して続けた', '中断で終了', '再開して続けた'])
    const badges = wrapper.findAll('[data-testid="hub-tenko-stopped"]')
    expect(badges.map(b => b.classes().includes('bg-gray-100'))).toEqual([true, false, false, true, true, true])
    expect(badges[1]!.classes()).toContain('bg-orange-100')
    wrapper.unmount()
  })

  it('★ 取消のうち理由がアルコール検知・日常点検異常のものは「中止」と出し、それ以外の取消は「取消」のまま (Refs #983)', async () => {
    listTenkoSessionsMock.mockResolvedValue(sessionsRes([
      { ...S_KITAKYUSHU, id: 'ts-a', status: 'cancelled', cancel_reason: 'アルコール検知' },
      { ...S_KITAKYUSHU, id: 'ts-d', status: 'cancelled', cancel_reason: '日常点検異常' },
      { ...S_KITAKYUSHU, id: 'ts-r', status: 'cancelled', cancel_reason: '乗務員が最初からやり直した' },
      { ...S_KITAKYUSHU, id: 'ts-x', status: 'cancelled', cancel_reason: null },
    ]))
    const wrapper = await mountTenko()
    expect(cellTexts(wrapper, 'hub-tenko-stopped')).toEqual(['中止', '中止', '取消', '取消'])
    expect(cellTexts(wrapper, 'hub-tenko-stop-reason')).toEqual(['理由: アルコール検知', '理由: 日常点検異常', '理由: 乗務員が最初からやり直した'])
    wrapper.unmount()
  })

  it('乗務員が引けない点呼は「—」(免許証の明細があっても「未登録」にしない)', async () => {
    getEmployeesMock.mockResolvedValue([])
    const wrapper = await mountTenko()
    expect(cellTexts(wrapper, 'hub-employee')).toEqual(['—', '—'])
    wrapper.unmount()
  })

  it('★ ハブに免許証の無い点呼 (Vein Station) でも、本人確認が免許証なら乗務員の nfc_id (交付 + 有効期限) から免許証の欄を出す', async () => {
    const vein = { ...S_KITAKYUSHU, identity_method: 'license' }
    listTenkoSessionsMock.mockResolvedValue(sessionsRes([
      vein,
      // 免許証でない本人確認・nfc_id が免許証の形でない乗務員・乗務員が引けない点呼は出さない
      { ...S_KITAKYUSHU, id: 'ts-ic', identity_method: 'ic_card' },
      // 携帯で点呼した回は、免許証の代わりにそう出す (Refs ippoan/alc-app#1237)
      { ...S_KITAKYUSHU, id: 'ts-phone', identity_method: 'phone' },
      // 社員番号を打って始めた回は「ID 手入力」
      { ...S_KITAKYUSHU, id: 'ts-manual', identity_method: 'manual' },
      { ...vein, id: 'ts-card', employee_id: 'emp-2' },
      { ...vein, id: 'ts-x', employee_id: 'emp-x' },
      // ハブに免許証があればそちらを採る
      { ...S_KUSHIRO, identity_method: 'license' },
    ]))
    getEmployeesMock.mockResolvedValue([{ ...EMPLOYEE, nfc_id: '2023092620281116' }, EMP2])
    const wrapper = await mountTenko()
    const lic = mainRows(wrapper).map((tr: any) => tr.findAll('td')[8].text())
    expect(lic).toEqual(['2028-11-16 交付 2023-09-26', '—', '携帯で点呼', 'ID 手入力', '—', '—', '2030-01-01 交付 2020-01-01'])
    wrapper.unmount()
  })

  it('★ 点呼キオスクの点呼 (遠隔点呼・自動点呼) は免許証から始めるので、本人確認の方法が空でも乗務員の nfc_id から免許証の欄を出す', async () => {
    const kiosk = { ...S_KITAKYUSHU, identity_method: null }
    listTenkoSessionsMock.mockResolvedValue(sessionsRes([
      { ...kiosk, id: 'ts-remote', tenko_method: '遠隔点呼' },
      { ...kiosk, id: 'ts-auto', tenko_method: '自動点呼' },
      // 通常点呼・IT点呼で本人確認の方法が空のものは出さない (免許証から始めたか分からない)
      { ...kiosk, id: 'ts-normal', tenko_method: '通常点呼' },
      { ...kiosk, id: 'ts-it', tenko_method: 'IT点呼' },
    ]))
    getEmployeesMock.mockResolvedValue([{ ...EMPLOYEE, nfc_id: '2023092620281116' }, EMP2])
    const wrapper = await mountTenko()
    const lic = mainRows(wrapper).map((tr: any) => tr.findAll('td')[8].text())
    expect(lic).toEqual(['2028-11-16 交付 2023-09-26', '2028-11-16 交付 2023-09-26', '—', '—'])
  })

  it('★ 体温の段をスキップした点呼は、体温の欄に「スキップ」と出す (測っていれば値を出す)', async () => {
    listTenkoSessionsMock.mockResolvedValue(sessionsRes([
      { ...S_KITAKYUSHU, id: 'ts-skip', temperature: null, medical_skipped: true },
      { ...S_KITAKYUSHU, id: 'ts-none', temperature: null, medical_skipped: null },
      { ...S_KITAKYUSHU, id: 'ts-both', temperature: 36.6, medical_skipped: true },
    ]))
    const wrapper = await mountTenko()
    const rows = mainRows(wrapper)
    expect(rows[0].find('[data-testid="temperature-skipped"]').text()).toBe('スキップ')
    expect(rows[1].find('[data-testid="temperature-skipped"]').exists()).toBe(false)
    expect(rows[2].find('[data-testid="temperature-skipped"]').exists()).toBe(false)
    expect(rows[2].text()).toContain('36.6')
    wrapper.unmount()
  })

  it('★ (c) 端末・営業所・受信日時の絞り込みを点呼の一覧のクエリに載せる。ページは点呼の数で送る', async () => {
    listTenkoSessionsMock.mockResolvedValue(sessionsRes([S_KITAKYUSHU, S_KUSHIRO], { total: 120 }))
    const wrapper = await mountTenko()
    await wrapper.find('[data-testid="hub-device-filter"]').setValue('alarm:fp-1')
    await wrapper.find('[data-testid="hub-office-filter"]').setValue('off-1')
    const [fromInput, toInput] = wrapper.findAll('input[type="datetime-local"]')
    await fromInput!.setValue('2026-12-01T09:00')
    await toInput!.setValue('2026-12-04T18:00')
    await wrapper.findAll('button').find(b => b.text() === '検索')!.trigger('click')
    await flush()
    expect(listTenkoSessionsMock).toHaveBeenLastCalledWith({
      device_id: 'alarm:fp-1',
      office_id: 'off-1',
      date_from: new Date('2026-12-01T09:00').toISOString(),
      date_to: new Date('2026-12-04T18:00').toISOString(),
      page: 1,
      per_page: 50,
    }, 'default')
    // CSV にも一覧と同じ端末・営業所・期間を渡す (Refs #676)
    await wrapper.find('[data-testid="hub-csv"]').trigger('click')
    await flush()
    expect(downloadTenkoRecordsCsvMock).toHaveBeenLastCalledWith({
      device_id: 'alarm:fp-1',
      office_id: 'off-1',
      date_from: new Date('2026-12-01T09:00').toISOString(),
      date_to: new Date('2026-12-04T18:00').toISOString(),
    }, 'default')
    await flush()
    await wrapper.vm.$nextTick()
    // 全 120 点呼 → 次へで 2 ページ目
    expect(wrapper.text()).toContain('1〜2 点呼目 / 全 120 点呼')
    await wrapper.findAll('button').find(b => b.text() === '次へ')!.trigger('click')
    await flush()
    expect(listTenkoSessionsMock).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2, per_page: 50 }), 'default')
    await wrapper.findAll('button').find(b => b.text() === '前へ')!.trigger('click')
    await flush()
    expect(listTenkoSessionsMock).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1 }), 'default')
    wrapper.unmount()
  })

  it('★ (d) 種別の絞り込みは点呼タブに出さない (ハブ測定値タブには出る)', async () => {
    const wrapper = await mountTenko()
    expect(wrapper.find('[data-testid="hub-kind-filter"]').exists()).toBe(false)
    // 点呼タブの「種別」は点呼の種別 (業務前 / 業務後) の 1 つだけ
    expect(wrapper.findAll('label > span').filter(s => s.text() === '種別')).toHaveLength(1)
    expect(wrapper.find('[data-testid="hub-tenko-type-filter"]').exists()).toBe(true)
    wrapper.unmount()
    listHubMeasurementsMock.mockResolvedValue({ items: [], limit: 50, offset: 0, has_more: false })
    const all = await mountSuspended(HubMeasurementsViewer, { props: { scope: 'all' } })
    await flush()
    expect(all.find('[data-testid="hub-kind-filter"]').exists()).toBe(true)
    all.unmount()
  })

  it('★ (e) 明細の取得が失敗しても一覧は出る (明細だけ空)。途中のページで失敗したら取れたところまで', async () => {
    listHubMeasurementsMock.mockRejectedValue(new Error('500'))
    const wrapper = await mountTenko()
    expect(mainRows(wrapper)).toHaveLength(2)
    expect(wrapper.text()).not.toContain('500')
    expect(mainRows(wrapper)[1].text()).toContain('JSON を表示 (0)')
    wrapper.unmount()

    listHubMeasurementsMock.mockReset()
    listHubMeasurementsMock
      .mockResolvedValueOnce({ items: HUB.slice(0, 1), limit: 200, offset: 0, has_more: true })
      .mockResolvedValueOnce({ items: HUB.slice(1, 2), limit: 200, offset: 200, has_more: true })
      .mockRejectedValueOnce(new Error('500'))
    const w2 = await mountTenko()
    expect(listHubMeasurementsMock.mock.calls.map(c => (c[0] as any).offset)).toEqual([0, 200, 400])
    expect(mainRows(w2)[1].text()).toContain('JSON を表示 (2)')
    w2.unmount()
  })

  it('点呼が 0 件なら明細を引かず「該当する測定値がありません」。一覧の取得の失敗は上に出す', async () => {
    listTenkoSessionsMock.mockResolvedValue(sessionsRes([]))
    const wrapper = await mountTenko()
    expect(listHubMeasurementsMock).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('該当する測定値がありません')
    listTenkoSessionsMock.mockRejectedValueOnce(new Error('一覧エラー'))
    await wrapper.findAll('button').find(b => b.text() === '検索')!.trigger('click')
    await flush()
    expect(wrapper.text()).toContain('一覧エラー')
    wrapper.unmount()
  })

  it('★ (f) 運行管理者の画面は席の鍵で引き、行の操作は点呼の id で動く。操作が済めば引き直して知らせる', async () => {
    const wrapper = await mountTenko({ manager: true })
    expect(listTenkoSessionsMock).toHaveBeenLastCalledWith(expect.anything(), 'tenko-monitor')
    expect(listHubMeasurementsMock).toHaveBeenLastCalledWith(expect.anything(), 'tenko-monitor')
    const actions = wrapper.findAllComponents({ name: 'TenkoSessionActions' })
    expect(actions.map(a => [a.props('sessionId'), a.props('status')])).toEqual([['ts-k', 'completed'], ['ts-r', 'interrupted']])
    expect(wrapper.findAll('[data-testid="hub-tenko-actions"]')[1]!.text()).toContain('再開')
    // 展開した JSON の行も操作の列のぶん広げる
    await wrapper.findAll('button').find(b => b.text().includes('JSON を表示'))!.trigger('click')
    expect(wrapper.find('td[colspan="14"]').exists()).toBe(true)

    listTenkoSessionsMock.mockClear()
    actions[1]!.vm.$emit('done')
    await flush()
    expect(listTenkoSessionsMock).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('changed')).toHaveLength(1)
    await flush()
    wrapper.findComponent({ name: 'TenkoSessionActions' }).vm.$emit('error', '中断エラー')
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('中断エラー')
    wrapper.unmount()
  })

  it('測定詳細は点呼の乗務員と点呼の開始時刻で探す', async () => {
    const wrapper = await mountTenko()
    await mainRows(wrapper)[0].findAll('button').find((b: any) => b.text() === '測定詳細')!.trigger('click')
    await flush()
    expect(getMeasurementsMock).toHaveBeenCalledWith({
      employee_id: 'emp-1', date_from: '2026-12-01T23:55:00.000Z', date_to: '2026-12-02T00:25:00.000Z',
    }, 'default')
    wrapper.unmount()
  })

  it('★ 運行管理者席: 点呼に結ばれた測定は measurement_id で 1 件を席の鍵で引き、詳細の写真・動画も席の鍵で取る (一覧の口は席の鍵に開いていない)', async () => {
    listTenkoSessionsMock.mockResolvedValue(sessionsRes([{ ...S_KITAKYUSHU, measurement_id: 'm-linked' }, S_KUSHIRO]))
    getMeasurementMock.mockReset()
    getMeasurementMock.mockResolvedValueOnce(apiMeasurement({ id: 'm-linked', alcohol_value: 0.333 }))
    const wrapper = await mountTenko({ manager: true })
    await mainRows(wrapper)[0].findAll('button').find((b: any) => b.text() === '測定詳細')!.trigger('click')
    await flush()
    await wrapper.vm.$nextTick()
    expect(getMeasurementMock).toHaveBeenCalledWith('m-linked', 'tenko-monitor')
    expect(getMeasurementsMock).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('0.333')
    expect(wrapper.findComponent({ name: 'MeasurementDetail' }).props('scope')).toBe('tenko-monitor')
    wrapper.unmount()
  })

  it('運行管理者席: measurement_id で引けなければ行にエラーを出す', async () => {
    listTenkoSessionsMock.mockResolvedValue(sessionsRes([{ ...S_KITAKYUSHU, measurement_id: 'm-linked' }, S_KUSHIRO]))
    getMeasurementMock.mockReset()
    getMeasurementMock.mockRejectedValueOnce(new Error('403'))
    const wrapper = await mountTenko({ manager: true })
    await mainRows(wrapper)[0].findAll('button').find((b: any) => b.text() === '測定詳細')!.trigger('click')
    await flush()
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('測定を取得できませんでした')
    wrapper.unmount()
  })

  it('★ CSV は画面で列を組み立てず、点呼の記録の CSV (全項目) を今の期間と鍵で落とす', async () => {
    const createUrl = vi.spyOn(URL, 'createObjectURL')
    const wrapper = await mountTenko({ manager: true })
    listTenkoSessionsMock.mockClear()
    await wrapper.find('[data-testid="hub-csv"]').trigger('click')
    await flush()
    expect(downloadTenkoRecordsCsvMock).toHaveBeenLastCalledWith({ date_from: undefined, date_to: undefined }, 'tenko-monitor')
    expect(downloadTenkoRecordsCsvMock.mock.lastCall![0]).not.toHaveProperty('format')
    expect(listTenkoSessionsMock).not.toHaveBeenCalled()
    expect(createUrl).not.toHaveBeenCalled()

    // 期間は日時の形 (ISO) で渡す
    const [fromInput, toInput] = wrapper.findAll('input[type="datetime-local"]')
    await fromInput!.setValue('2026-12-13T00:00')
    await toInput!.setValue('2026-12-14T00:00')
    await wrapper.find('[data-testid="hub-csv"]').trigger('click')
    await flush()
    expect(downloadTenkoRecordsCsvMock).toHaveBeenLastCalledWith({
      date_from: new Date('2026-12-13T00:00').toISOString(), date_to: new Date('2026-12-14T00:00').toISOString(),
    }, 'tenko-monitor')

    downloadTenkoRecordsCsvMock.mockRejectedValueOnce(new Error('CSV ダウンロード失敗 (500)'))
    await wrapper.find('[data-testid="hub-csv"]').trigger('click')
    await flush()
    expect(wrapper.text()).toContain('CSV ダウンロード失敗 (500)')
    createUrl.mockRestore()
    wrapper.unmount()
  })

  it('★ 「日本語で出す」は点呼タブだけに出て、ON で format: \'ja\' を渡し、開き直しても戻る (Refs #676)', async () => {
    const wrapper = await mountTenko({ manager: true })
    const box = wrapper.find('[data-testid="hub-csv-ja-header"]')
    expect(box.exists()).toBe(true)
    expect(box.element.closest('label')!.textContent!.trim()).toBe('日本語で出す')
    expect((box.element as HTMLInputElement).checked).toBe(false)

    await box.setValue(true)
    await flush()
    expect(localStorage.getItem('alc.hubCsvJaHeader')).toBe('1')
    await wrapper.find('[data-testid="hub-csv"]').trigger('click')
    await flush()
    expect(downloadTenkoRecordsCsvMock).toHaveBeenLastCalledWith({ date_from: undefined, date_to: undefined, format: 'ja' }, 'tenko-monitor')
    wrapper.unmount()

    // 開き直すと前回の選択が戻る
    const again = await mountTenko({ manager: true })
    expect((again.find('[data-testid="hub-csv-ja-header"]').element as HTMLInputElement).checked).toBe(true)
    await again.find('[data-testid="hub-csv-ja-header"]').setValue(false)
    await flush()
    expect(localStorage.getItem('alc.hubCsvJaHeader')).toBe('0')
    again.unmount()

    // 打刻・ハブ測定値 (画面で組み立てる CSV) には出さない
    for (const scope of ['all', 'timecard']) {
      const other = await mountSuspended(HubMeasurementsViewer, { props: { scope } })
      await flush()
      expect(other.find('[data-testid="hub-csv-ja-header"]').exists()).toBe(false)
      other.unmount()
    }
  })

  it('localStorage が使えなくても既定 (OFF) で開き、切り替えも落ちない', async () => {
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied') })
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied') })
    const wrapper = await mountTenko()
    const box = wrapper.find('[data-testid="hub-csv-ja-header"]')
    expect((box.element as HTMLInputElement).checked).toBe(false)
    await box.setValue(true)
    await flush()
    await wrapper.find('[data-testid="hub-csv"]').trigger('click')
    await flush()
    expect(downloadTenkoRecordsCsvMock.mock.lastCall![0]).toMatchObject({ format: 'ja' })
    get.mockRestore()
    set.mockRestore()
    wrapper.unmount()
  })

  it('★ 実施場所は同じ名前を 1 つにまとめて出す (2 社の本社営業所を兼ねる拠点)', async () => {
    listTenkoSessionsMock.mockResolvedValue(sessionsRes([{ ...S_KITAKYUSHU, location: '本社営業所 (長崎)、本社営業所 (長崎)' }, S_KUSHIRO]))
    listHubMeasurementsMock.mockResolvedValue({ items: HUB.map(h => (h.tenko_location ? { ...h, tenko_location: '釧路営業所、釧路営業所' } : h)), limit: 200, offset: 0, has_more: false })
    const wrapper = await mountTenko()
    expect(cellTexts(wrapper, 'hub-tenko-location')).toEqual(['本社営業所 (長崎)', '釧路営業所'])
    wrapper.unmount()
  })

  it('★ 種別・区分で絞れる (点呼の一覧と CSV に tenko_type / tenko_method)。条件クリアで外す', async () => {
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x')
    const wrapper = await mountTenko()
    const typeSelect = wrapper.find('[data-testid="hub-tenko-type-filter"]')
    const methodSelect = wrapper.find('[data-testid="hub-tenko-method-filter"]')
    expect(typeSelect.findAll('option').map(o => [o.attributes('value'), o.text()])).toEqual([
      ['', 'すべて'], ['pre_operation', '業務前'], ['post_operation', '業務後'],
    ])
    expect(methodSelect.findAll('option').map(o => o.attributes('value'))).toEqual(['', '自動点呼', '遠隔点呼', 'IT点呼', '通常点呼'])

    await typeSelect.setValue('post_operation')
    await methodSelect.setValue('遠隔点呼')
    await wrapper.findAll('button').find(b => b.text() === '検索')!.trigger('click')
    await flush()
    expect(listTenkoSessionsMock).toHaveBeenLastCalledWith(expect.objectContaining({
      tenko_type: 'post_operation', tenko_method: '遠隔点呼', page: 1,
    }), 'default')

    await wrapper.find('[data-testid="hub-csv"]').trigger('click')
    await flush()
    expect(downloadTenkoRecordsCsvMock).toHaveBeenLastCalledWith({ tenko_type: 'post_operation', tenko_method: '遠隔点呼', date_from: undefined, date_to: undefined }, 'default')

    await wrapper.findAll('button').find(b => b.text() === '条件クリア')!.trigger('click')
    await flush()
    expect((typeSelect.element as HTMLSelectElement).value).toBe('')
    expect((methodSelect.element as HTMLSelectElement).value).toBe('')
    const last = listTenkoSessionsMock.mock.lastCall![0] as Record<string, unknown>
    expect(last.tenko_type).toBeUndefined()
    expect(last.tenko_method).toBeUndefined()
    createUrl.mockRestore()
    wrapper.unmount()
  })

  it('★ 状態で絞れる (一覧と CSV に status)。中止と取消は 1 つ。条件クリアで外す', async () => {
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x')
    const wrapper = await mountTenko()
    const statusSelect = wrapper.find('[data-testid="hub-tenko-status-filter"]')
    expect(statusSelect.findAll('option').map(o => [o.attributes('value'), o.text()])).toEqual([
      ['', 'すべて'], ['completed', '完了'], ['interrupted', '中断中'], ['cancelled', '中止・取消'],
    ])
    expect((listTenkoSessionsMock.mock.lastCall![0] as Record<string, unknown>).status).toBeUndefined()

    await statusSelect.setValue('cancelled')
    await wrapper.findAll('button').find(b => b.text() === '検索')!.trigger('click')
    await flush()
    expect(listTenkoSessionsMock).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'cancelled', page: 1 }), 'default')

    await wrapper.find('[data-testid="hub-csv"]').trigger('click')
    await flush()
    expect(downloadTenkoRecordsCsvMock.mock.lastCall![0]).toEqual(expect.objectContaining({ status: 'cancelled' }))

    await wrapper.findAll('button').find(b => b.text() === '条件クリア')!.trigger('click')
    await flush()
    expect((statusSelect.element as HTMLSelectElement).value).toBe('')
    expect((listTenkoSessionsMock.mock.lastCall![0] as Record<string, unknown>).status).toBeUndefined()
    createUrl.mockRestore()
    wrapper.unmount()
  })

  it('種別・区分の絞り込みは点呼タブだけ (ハブ測定値・打刻には出さない)', async () => {
    for (const scope of ['all', 'timecard']) {
      const w = await mountSuspended(HubMeasurementsViewer, { props: { scope } })
      await flush()
      expect(w.find('[data-testid="hub-tenko-type-filter"]').exists()).toBe(false)
      expect(w.find('[data-testid="hub-tenko-method-filter"]').exists()).toBe(false)
      expect(w.find('[data-testid="hub-tenko-status-filter"]').exists()).toBe(false)
      w.unmount()
    }
  })

  it('★ 「報告音声」の列: 業務後の点呼の報告の音声を再生の部品で出す (2 つあれば縦に 2 つ)。音声の無い業務後・業務前は —', async () => {
    const POST = { ...S_KITAKYUSHU, tenko_type: 'post_operation', report_vehicle_road_audio_url: null, report_driver_alternation_audio_url: null }
    listTenkoSessionsMock.mockResolvedValue(sessionsRes([
      { ...POST, id: 'ts-v', report_vehicle_road_audio_url: 'r2://v' },
      { ...POST, id: 'ts-both', report_vehicle_road_audio_url: 'r2://v', report_driver_alternation_audio_url: 'r2://d' },
      { ...POST, id: 'ts-none' },
      { ...S_KITAKYUSHU, id: 'ts-pre', report_vehicle_road_audio_url: 'r2://v' },
    ]))
    const wrapper = await mountTenko({ manager: true })
    expect(wrapper.findAll('thead th').map(th => th.text())).toContain('報告音声')
    const cells = wrapper.findAll('[data-testid="hub-tenko-report-audio"]')
    expect(cells).toHaveLength(4)
    const audios = (i: number) => cells[i]!.findAllComponents({ name: 'TenkoReportAudio' })
      .map(a => [a.props('sessionId'), a.props('kind'), a.props('hasAudio'), a.props('scope'), a.props('tenkoDate')])
    expect(audios(0)).toEqual([['ts-v', 'vehicle_road', true, 'tenko-monitor', '2026-12-02']])
    // 文字のラベルは付けず、色とツールチップで見分ける
    const vr = cells[0]!.find('[data-testid="hub-report-audio-vehicle_road"]')
    expect(vr.attributes('title')).toBe('運行の状況 (車両・道路)')
    expect(vr.classes()).toEqual(expect.arrayContaining(['bg-blue-50', 'border-blue-300']))
    expect(cells[0]!.find('[data-testid="hub-report-audio-driver_alternation"]').exists()).toBe(false)
    expect(audios(1)).toEqual([
      ['ts-both', 'vehicle_road', true, 'tenko-monitor', '2026-12-02'],
      ['ts-both', 'driver_alternation', true, 'tenko-monitor', '2026-12-02'],
    ])
    const da = cells[1]!.find('[data-testid="hub-report-audio-driver_alternation"]')
    expect(da.attributes('title')).toBe('交替する運転者への通告')
    expect(da.classes()).toEqual(expect.arrayContaining(['bg-amber-50', 'border-amber-300']))
    expect(cells[1]!.find('[data-testid="hub-report-audio-vehicle_road"]').exists()).toBe(true)
    // 列の中のボタンは文字なしのアイコンだけ (compact)
    for (const i of [0, 1]) {
      for (const a of cells[i]!.findAllComponents({ name: 'TenkoReportAudio' })) expect(a.props('compact')).toBe(true)
    }
    expect(cells[0]!.find('[data-testid="report-audio-play"]').text()).toBe('▶')
    expect(cells[0]!.find('[data-testid="report-audio-mp3"]').text()).toBe('')
    expect(audios(2)).toEqual([])
    expect(cells[2]!.text()).toBe('—')
    expect(audios(3)).toEqual([])
    expect(cells[3]!.text()).toBe('—')
    wrapper.unmount()
  })

  it('「報告音声」の列は点呼タブだけ (ハブ測定値・打刻には無い)', async () => {
    for (const scope of ['all', 'timecard']) {
      const w = await mountSuspended(HubMeasurementsViewer, { props: { scope } })
      await flush()
      expect(w.findAll('thead th').map(th => th.text())).not.toContain('報告音声')
      expect(w.find('[data-testid="hub-tenko-report-audio"]').exists()).toBe(false)
      w.unmount()
    }
  })

  it('★ 区分の横に点呼の種別 (業務前 / 業務後) を出す。通常の点呼とハブの行には出さない', async () => {
    listTenkoSessionsMock.mockResolvedValue(sessionsRes([
      { ...S_KITAKYUSHU, tenko_method: '自動点呼' },
      { ...S_KUSHIRO, tenko_type: 'post_operation', status: 'completed' },
      { ...S_KITAKYUSHU, id: 'ts-n', tenko_type: 'normal', tenko_method: '遠隔点呼' },
    ]))
    const wrapper = await mountTenko()
    expect(cellTexts(wrapper, 'hub-tenko-method')).toEqual(['自動点呼業務前', '対面点呼業務後', '遠隔点呼'])
    expect(cellTexts(wrapper, 'hub-tenko-type')).toEqual(['業務前', '業務後'])
    wrapper.unmount()

    // ハブ測定値タブの行は点呼の種別を持たない
    const hub = await mountSuspended(HubMeasurementsViewer, { props: { scope: 'all' } })
    await flush()
    await flush()
    await hub.vm.$nextTick()
    expect(hub.findAll('[data-testid="hub-tenko-method"]').length).toBeGreaterThan(0)
    expect(hub.find('[data-testid="hub-tenko-type"]').exists()).toBe(false)
    hub.unmount()
  })

  describe('車番と点呼の全項目 (Refs yhonda-ohishi-alc/alc-app#676)', () => {
    const FULL = {
      ...S_KITAKYUSHU,
      id: 'ts-full', measurement_id: 'm-linked', status: 'cancelled', cancel_reason: 'アルコール検知',
      vehicle_number: '　長崎　１００ あ　１２-３４', vehicle_number_source: 'carins',
      self_declaration: { illness: false, fatigue: true, sleep_deprivation: false, declared_at: '2026-12-02T00:11:00.000Z' },
      safety_judgment: { status: 'pass', failed_items: [], judged_at: '2026-12-02T00:11:00.000Z', medical_diffs: null },
      daily_inspection: { brakes: 'ok', tires: 'ng', lights: 'ok', steering: 'ok', wipers: 'ok', mirrors: 'ok', horn: 'ok', seatbelts: 'ok', inspected_at: '2026-12-02T00:12:00.000Z' },
      instruction_confirmed_at: '2026-12-02T00:13:00.000Z',
      interrupted_at: '2026-12-02T00:14:00.000Z', resumed_at: '2026-12-02T00:20:00.000Z', resume_reason: '体調を確認', resumed_by_name: '再開一郎',
      alternative_measure: '別の乗務員に交代',
      escalated_to_remote_at: '2026-12-02T00:12:30.000Z', remote_escalation_reason: '血圧計の故障',
      manager_judgment: 'ng', manager_judgment_reason: '顔色が悪い', manager_judgment_by: 'emp-2',
      report_submitted_at: '2026-12-02T09:00:00.000Z', report_no_report: false,
      report_vehicle_road_status: '音声報告あり', report_vehicle_road_audio_url: 'r2://alc-media/t/report-audio/a.webm',
      report_driver_alternation: '交替なし',
      updated_at: '2026-12-02T00:30:00.000Z', completed_at: null,
    }

    beforeEach(() => {
      listTenkoSessionsMock.mockResolvedValue(sessionsRes([FULL, S_KUSHIRO]))
      findTenkoRecordForSessionMock.mockReset()
      findTenkoRecordForSessionMock.mockResolvedValue({ id: 'r-1', session_id: 'ts-full', instruction: '雪道に注意' })
      listTenkoIdentityClipsMock.mockReset()
      listTenkoIdentityClipsMock.mockResolvedValue([])
    })

    it('★ 表に車番の列を出す (全角・半角の空白を詰めて左寄せ。無ければ「—」)', async () => {
      const wrapper = await mountTenko()
      const heads = wrapper.findAll('thead th').map((th: any) => th.text())
      expect(heads.indexOf('車番')).toBe(heads.indexOf('実施場所') + 1)
      expect(cellTexts(wrapper, 'hub-tenko-vehicle')).toEqual(['長崎１００あ１２-３４', '—'])
      wrapper.unmount()
    })

    it('★ 行の展開に点呼の全項目と本人確認の写真を出す (指示事項は点呼の記録から引く)', async () => {
      const wrapper = await mountTenko({ manager: true })
      await mainRows(wrapper)[0].findAll('button').find((b: any) => b.text() === '詳細・JSON を表示 (0)')!.trigger('click')
      await flush()
      const facts = wrapper.find('[data-testid="hub-tenko-facts"]')
      const t = facts.text()
      expect(t).toContain('車両番号: 長崎１００あ１２-３４')
      expect(t).toContain('(車検証)')
      expect(t).toContain('疲労: あり')
      expect(t).toContain('疾病: なし')
      expect(t).toContain('合格')
      expect(t).toContain('タイヤ: NG')
      expect(t).toContain('ブレーキ: OK')
      expect(facts.find('[data-testid="detail-instruction"]').text()).toContain('雪道に注意')
      expect(t).toContain('確認日時:')
      expect(facts.find('[data-testid="detail-escalation"]').text()).toContain('血圧計の故障')
      expect(facts.find('[data-testid="detail-manager-judgment"]').text()).toContain('NG')
      expect(facts.find('[data-testid="detail-manager-judgment"]').text()).toContain('佐藤次郎')
      expect(facts.find('[data-testid="detail-manager-judgment"]').text()).toContain('顔色が悪い')
      // 音声で報告した項目は再生の部品 (一覧の鍵で取る)、文字の項目は文字
      expect(facts.find('[data-testid="report-vehicle-road"]').text()).not.toContain('音声報告あり')
      const audio = facts.findComponent({ name: 'TenkoReportAudio' })
      expect([audio.props('sessionId'), audio.props('kind'), audio.props('hasAudio'), audio.props('scope')]).toEqual(['ts-full', 'vehicle_road', true, 'tenko-monitor'])
      expect(facts.find('[data-testid="report-driver-alternation"]').text()).toContain('交替なし')
      expect(facts.find('[data-testid="detail-resumed-by"]').text()).toContain('再開一郎')
      expect(t).toContain('再開理由: 体調を確認')
      expect(facts.find('[data-testid="detail-cancel-reason"]').text()).toBe('中止の理由アルコール検知')
      expect(facts.find('[data-testid="detail-interrupted"]').text()).not.toContain('理由: アルコール検知')
      expect(facts.find('[data-testid="detail-alternative"]').text()).toContain('別の乗務員に交代')
      expect(findTenkoRecordForSessionMock).toHaveBeenCalledWith(expect.objectContaining({ id: 'ts-full' }), 'tenko-monitor')
      expect(listTenkoIdentityClipsMock).toHaveBeenCalledWith('ts-full', 'tenko-monitor')
      expect(facts.find('[data-testid="identity-clips"]').exists()).toBe(true)
      wrapper.unmount()
    })

    it('★ 「測定詳細」にも点呼の全項目と本人確認の写真を出す', async () => {
      getMeasurementMock.mockReset()
      getMeasurementMock.mockResolvedValueOnce(apiMeasurement({ id: 'm-linked' }))
      const wrapper = await mountTenko()
      await mainRows(wrapper)[0].findAll('button').find((b: any) => b.text() === '測定詳細')!.trigger('click')
      await flush()
      await wrapper.vm.$nextTick()
      const section = wrapper.findComponent({ name: 'MeasurementDetail' }).find('[data-testid="measurement-detail-tenko"]')
      expect(section.exists()).toBe(true)
      expect(section.text()).toContain('雪道に注意')
      expect(section.text()).toContain('長崎１００あ１２-３４')
      expect(section.find('[data-testid="identity-clips"]').exists()).toBe(true)
      expect(section.findComponent({ name: 'TenkoReportAudio' }).props('scope')).toBe('default')
      expect(listTenkoIdentityClipsMock).toHaveBeenCalledWith('ts-full', 'default')
      wrapper.unmount()
    })

    it('ハブの測定タブの「測定詳細」(点呼に結ばれない行) には点呼の節を出さない', async () => {
      listHubMeasurementsMock.mockResolvedValue({ items: [ROW_WITH_EMPLOYEE], limit: 50, offset: 0, has_more: false })
      getEmployeesMock.mockResolvedValue([EMPLOYEE])
      getMeasurementsMock.mockResolvedValueOnce({ measurements: [apiMeasurement()], total: 1, page: 1, per_page: 20 })
      const wrapper = await mountSuspended(HubMeasurementsViewer)
      await flush()
      await wrapper.vm.$nextTick()
      await mainRows(wrapper)[0].findAll('button').find((b: any) => b.text() === '測定詳細')!.trigger('click')
      await flush()
      await wrapper.vm.$nextTick()
      expect(wrapper.findComponent({ name: 'MeasurementDetail' }).exists()).toBe(true)
      expect(wrapper.find('[data-testid="measurement-detail-tenko"]').exists()).toBe(false)
      expect(mainRows(wrapper)[0].text()).toContain('JSON を表示 (1)')
      expect(mainRows(wrapper)[0].text()).not.toContain('詳細・JSON')
      wrapper.unmount()
    })

    it('指示事項: 記録が無ければ「なし」、取れなければ「取得できませんでした」。判定者が一覧に居なければ名前を出さない', async () => {
      findTenkoRecordForSessionMock.mockResolvedValueOnce(null)
      listTenkoSessionsMock.mockResolvedValue(sessionsRes([{ ...FULL, manager_judgment: 'ok', manager_judgment_by: 'mgr-x', manager_judgment_reason: null }]))
      const wrapper = await mountTenko()
      await mainRows(wrapper)[0].findAll('button').find((b: any) => b.text().includes('JSON を表示'))!.trigger('click')
      await flush()
      expect(wrapper.find('[data-testid="detail-instruction"]').text()).toContain('なし')
      expect(wrapper.find('[data-testid="detail-manager-judgment"]').text()).toBe('運行管理者の判定OK')
      wrapper.unmount()

      findTenkoRecordForSessionMock.mockRejectedValueOnce(new Error('403'))
      const w2 = await mountTenko()
      await mainRows(w2)[0].findAll('button').find((b: any) => b.text().includes('JSON を表示'))!.trigger('click')
      await flush()
      expect(w2.find('[data-testid="detail-instruction"]').text()).toContain('指示事項: 取得できませんでした')
      w2.unmount()
    })
  })

  describe('点呼者の列 (Refs #983)', () => {
    /** 判定した運行管理者 (乗務員一覧にいる) */
    const MGR = { ...EMPLOYEE, id: 'mgr-1', nfc_id: 'nfc-m', name: '運行花子', code: 'M01', role: ['manager'] }
    const EXEC_SESSIONS = [
      // a. 判定した運行管理者 (再開・予定より先)
      { ...S_KITAKYUSHU, id: 'ts-a', manager_judgment_by: 'mgr-1', resumed_by_name: '再開一郎', responsible_manager_name: '予定三郎' },
      // a が一覧に無い UUID → b. 再開した運行管理者
      { ...S_KITAKYUSHU, id: 'ts-b', manager_judgment_by: 'mgr-x', resumed_by_name: '再開一郎', responsible_manager_name: '予定三郎' },
      // a が一覧に無く b も無い → c. 予定の運行管理者
      { ...S_KITAKYUSHU, id: 'ts-c', manager_judgment_by: 'mgr-x', resumed_by_name: null, responsible_manager_name: '予定三郎' },
      // d. どれも無い
      { ...S_KITAKYUSHU, id: 'ts-d', manager_judgment_by: null, resumed_by_name: null, responsible_manager_name: null },
    ]

    beforeEach(() => {
      listTenkoSessionsMock.mockResolvedValue(sessionsRes(EXEC_SESSIONS))
      getEmployeesMock.mockResolvedValue([{ ...EMPLOYEE, code: 'E01' }, EMP2, MGR])
    })

    const headers = (w: any) => w.findAll('thead th').map((th: any) => th.text())

    it('★ 判定した運行管理者 → 再開した運行管理者 → 予定の運行管理者 → 「—」の順に出す (区分の右)', async () => {
      const wrapper = await mountTenko()
      const h = headers(wrapper)
      expect(h.indexOf('点呼者')).toBe(h.indexOf('区分') + 1)
      expect(cellTexts(wrapper, 'hub-tenko-executor')).toEqual(['運行花子', '再開一郎', '予定三郎', '—'])
      wrapper.unmount()
    })

    it('判定者の名前は乗務員一覧が届いてから引く (届かなければ再開・予定に落ちる)', async () => {
      getEmployeesMock.mockRejectedValueOnce(new Error('x'))
      const wrapper = await mountTenko()
      expect(cellTexts(wrapper, 'hub-tenko-executor')).toEqual(['再開一郎', '再開一郎', '予定三郎', '—'])
      wrapper.unmount()
    })

    it('運行管理者の画面 (manager) でも列が出る', async () => {
      const wrapper = await mountTenko({ manager: true })
      const h = headers(wrapper)
      expect(h.indexOf('点呼者')).toBe(h.indexOf('区分') + 1)
      expect(h.at(-1)).toBe('操作')
      expect(cellTexts(wrapper, 'hub-tenko-executor')).toEqual(['運行花子', '再開一郎', '予定三郎', '—'])
      wrapper.unmount()
    })

    it('ハブの測定タブ・打刻のタブには出さない', async () => {
      for (const scope of ['all', 'timecard']) {
        const wrapper = await mountSuspended(HubMeasurementsViewer, { props: { scope } })
        await flush()
        await wrapper.vm.$nextTick()
        expect(headers(wrapper)).not.toContain('点呼者')
        expect(wrapper.findAll('[data-testid="hub-tenko-executor"]')).toHaveLength(0)
        wrapper.unmount()
      }
    })
  })
})

describe('HubMeasurementsViewer — 点呼タブの「中断・中止・取消の違い」の注意書き (Refs #983)', () => {
  beforeEach(() => {
    listTenkoSessionsMock.mockResolvedValue({ sessions: [], total: 0, page: 1, per_page: 50 })
    listHubMeasurementsMock.mockResolvedValue({ items: [], limit: 50, offset: 0, has_more: false })
  })

  async function mountWith(props: Record<string, unknown>) {
    const wrapper = await mountSuspended(HubMeasurementsViewer, { props })
    await flush()
    await wrapper.vm.$nextTick()
    return wrapper
  }

  it('★ 点呼タブ (運行管理者・システム管理者) では閉じた注意書きに 4 行を出す (0 件でも出る)', async () => {
    for (const props of [{ scope: 'tenko', manager: true }, { scope: 'tenko' }]) {
      const wrapper = await mountWith(props)
      const legend = wrapper.find('[data-testid="tenko-status-legend"]')
      expect(legend.exists()).toBe(true)
      expect(legend.element.tagName).toBe('DETAILS')
      expect(legend.attributes('open')).toBeUndefined()
      expect(legend.find('summary').text()).toBe('中断・中止・取消の違い')
      const items = legend.findAll('[data-testid="tenko-status-legend-item"]')
      expect(items.map(i => i.find('dt').text())).toEqual(['中断', '中断 (キャンセル)・中断 (画面を離れた)', '中止', '取消'])
      expect(items[0]!.find('dd').text()).toContain('「再開」すると、乗務員が本人確認して続きから進めます')
      expect(items[2]!.find('dd').text()).toContain('一覧では「中止」と表示され')
      expect(items[3]!.find('dd').text()).toContain('「最初からやり直す」')
      expect(wrapper.text()).toContain('該当する測定値がありません')
    }
  })

  it('ハブの測定タブ・打刻のタブには出さない', async () => {
    for (const scope of ['all', 'timecard']) {
      const wrapper = await mountWith({ scope })
      expect(wrapper.find('[data-testid="tenko-status-legend"]').exists()).toBe(false)
    }
  })
})

describe('HubMeasurementsViewer — 点呼タブに、点呼の記録ができる前にやめた測定も出す', () => {
  const session = (id: string, at: string) => ({
    id, tenant_id: 't-1', employee_id: 'emp-1', tenko_type: 'pre_operation', status: 'completed', tenko_method: 'IT点呼',
    manager_judgment_method: null, location: '大阪営業所', alcohol_value: 0, alcohol_result: 'normal', temperature: 36.2,
    started_at: at, created_at: at, device_id: 'alarm:fp-1',
  })
  const punch = (id: string, at: string, over: Record<string, unknown> = {}) => ({
    id, tenant_id: 't-1', employee_id: 'emp-2', device_name: 'alarm:fp-1', card_id: 'c', card_kind: 'license', kind: 'timecard',
    employee_name: '佐藤次郎', measurement_id: `m-${id}`, tenko_status: null, measurement_status: 'interrupted',
    measurement_interrupt_reason: 'cancel', punched_at: at, created_at: at, ...over,
  })
  const NEW = session('ts-new', '2026-12-27T22:16:00.000Z')
  const OLD = session('ts-old', '2026-12-27T18:04:00.000Z')

  beforeEach(() => {
    resetDeviceNames()
    listCamHostKeysMock.mockReset()
    listCamHostKeysMock.mockResolvedValue({ keys: [], names: [{ device_id: 'alarm:fp-1', label: 'vein-ohsaka' }] as any[] })
    listTenkoSessionsMock.mockReset()
    listTenkoSessionsMock.mockResolvedValue({ sessions: [NEW, OLD], total: 2, page: 1, per_page: 50 })
    listHubMeasurementsMock.mockReset()
    listHubMeasurementsMock.mockResolvedValue({ items: [], limit: 200, offset: 0, has_more: false })
    getEmployeesMock.mockReset()
    getEmployeesMock.mockResolvedValue([{ ...EMPLOYEE, code: 'E01' }, { ...EMPLOYEE, id: 'emp-2', nfc_id: '2023010420280227', name: '佐藤次郎', code: 'E02' }])
    getTenkoOfficesMock.mockReset()
    getTenkoOfficesMock.mockResolvedValue({
      offices: [
        { id: 'off-1', name: '大阪営業所', company_name: null, device_ids: ['alarm:fp-1'] },
        { id: 'off-2', name: '釧路営業所', company_name: null, device_ids: ['alarm:fp-9'] },
      ] as any[], vehicles: [], carins_bases: [],
    })
    getMeasurementMock.mockReset()
    getMeasurementMock.mockResolvedValue(apiMeasurement({ id: 'm-a', employee_id: 'emp-2', status: 'interrupted' }))
    listTimePunchesMock.mockReset()
    listTimePunchesMock.mockResolvedValue({ punches: [punch('a', '2026-12-27T21:55:59.000Z')], total: 1, page: 1, per_page: 200 })
  })

  async function settle(w: any) {
    await flush()
    await flush()
    await w.vm.$nextTick()
  }
  async function mountTenko(props: Record<string, unknown> = {}) {
    const wrapper = await mountSuspended(HubMeasurementsViewer, { props: { scope: 'tenko', ...props } })
    await settle(wrapper)
    return wrapper
  }
  const methods = (w: any) => w.findAll('[data-testid="hub-tenko-method"]').map((c: any) => c.text())
  const button = (w: any, text: string) => w.findAll('button').find((b: any) => b.text() === text)!

  it('★ 時刻の位置に「中断 (キャンセル)」の行を出す。点呼の数には入れない', async () => {
    const wrapper = await mountTenko({ manager: true })
    expect(methods(wrapper)).toEqual(['IT点呼業務前', '中断 (キャンセル)', 'IT点呼業務前'])
    const row = wrapper.findAll('tbody > tr')[1]!
    expect(row.text()).toContain('佐藤次郎 (E02)')
    expect(row.text()).toContain('vein-ohsaka')
    expect(row.text()).toContain('2028-02-27')
    // 点呼が無いので、展開と行の操作は出さない
    expect(row.text()).not.toContain('JSON')
    expect(row.find('[data-testid="hub-tenko-actions"]').text()).toBe('-')
    expect(wrapper.text()).toContain('1〜2 点呼目 / 全 2 点呼 (ほかに中断した測定 1 件)')
    expect(listTimePunchesMock.mock.calls[0]![1]).toBe('tenko-monitor')
    await row.findAll('button').find(b => b.text() === '測定詳細')!.trigger('click')
    await settle(wrapper)
    expect(getMeasurementMock).toHaveBeenCalledWith('m-a', 'tenko-monitor')
    wrapper.unmount()
  })

  it('点呼に進んだ打刻・測定に結ばれない打刻は出さず、同じ測定の打刻 2 つは 1 行にする。端末の無い打刻も出す', async () => {
    listTimePunchesMock.mockResolvedValue({
      punches: [
        punch('done', '2026-12-27T22:15:00.000Z', { tenko_status: 'completed', measurement_status: 'completed' }),
        punch('none', '2026-12-27T22:14:00.000Z', { measurement_id: null, measurement_status: null }),
        punch('b1', '2026-12-27T10:01:00.000Z', { measurement_id: 'm-b', device_name: null, card_kind: 'felica_idm', measurement_interrupt_reason: 'left' }),
        punch('b2', '2026-12-27T10:00:00.000Z', { measurement_id: 'm-b' }),
      ], total: 4, page: 1, per_page: 200,
    })
    const wrapper = await mountTenko()
    expect(methods(wrapper)).toEqual(['IT点呼業務前', 'IT点呼業務前', '中断 (画面を離れた)'])
    wrapper.unmount()
  })

  it('点呼が 0 件でも中断した測定は出す', async () => {
    listTenkoSessionsMock.mockResolvedValue({ sessions: [], total: 0, page: 1, per_page: 50 })
    const wrapper = await mountTenko()
    expect(methods(wrapper)).toEqual(['中断 (キャンセル)'])
    expect(wrapper.text()).toContain('全 0 点呼 (ほかに中断した測定 1 件)')
    wrapper.unmount()
  })

  it('端末・営業所で絞ると合う行だけ。状態・種別・区分で絞ると出さない (打刻も引かない)', async () => {
    const wrapper = await mountTenko()
    const count = async (id: string, value: string) => {
      const select = wrapper.find(`[data-testid="${id}"]`)
      await select.setValue(value)
      await button(wrapper, '検索').trigger('click')
      await settle(wrapper)
      const n = wrapper.findAll('[data-testid="hub-measurement-aborted"]').length
      await select.setValue('')
      return n
    }
    expect(await count('hub-office-filter', 'off-1')).toBe(1)
    expect(await count('hub-office-filter', 'off-2')).toBe(0)
    expect(await count('hub-device-filter', 'alarm:fp-1')).toBe(1)
    listTimePunchesMock.mockResolvedValue({ punches: [punch('a', '2026-12-27T21:55:59.000Z', { device_name: null })], total: 1, page: 1, per_page: 200 })
    expect(await count('hub-device-filter', 'alarm:fp-1')).toBe(0)
    expect(await count('hub-office-filter', 'off-1')).toBe(0)
    listTimePunchesMock.mockClear()
    expect(await count('hub-tenko-status-filter', 'cancelled')).toBe(0)
    expect(await count('hub-tenko-type-filter', 'pre_operation')).toBe(0)
    expect(await count('hub-tenko-method-filter', 'IT点呼')).toBe(0)
    expect(listTimePunchesMock).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('ページの境目は、前のページの一番古い点呼の時刻で切る', async () => {
    listTenkoSessionsMock.mockImplementation(async (f: any) => (f.page === 1
      ? { sessions: [NEW], total: 51, page: 1, per_page: 50 }
      : { sessions: [OLD], total: 51, page: 2, per_page: 50 }))
    const wrapper = await mountTenko()
    expect(listTimePunchesMock).toHaveBeenLastCalledWith({ date_from: NEW.created_at, date_to: undefined, page: 1, per_page: 200 }, 'default')
    await button(wrapper, '次へ').trigger('click')
    await settle(wrapper)
    expect(listTimePunchesMock).toHaveBeenLastCalledWith({ date_from: undefined, date_to: NEW.created_at, page: 1, per_page: 200 }, 'default')
    wrapper.unmount()
  })

  it('打刻が 200 件を超えたら次のページも引く。取れなくても点呼は出す', async () => {
    listTimePunchesMock.mockImplementation(async (f: any) => {
      if (f.page === 2) throw new Error('x')
      return { punches: [punch('a', '2026-12-27T21:55:59.000Z')], total: 201, page: 1, per_page: 200 }
    })
    const wrapper = await mountTenko()
    expect(listTimePunchesMock).toHaveBeenCalledTimes(2)
    expect(methods(wrapper)).toHaveLength(3)
    wrapper.unmount()
  })
})
