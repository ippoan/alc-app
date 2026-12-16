import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { SESSION_INTERRUPTED_MESSAGE } from '~/utils/api'
import TenkoSessionMonitor from '~/components/TenkoSessionMonitor.vue'

// 「点呼記録」タブを廃止し、CSV 出力をここへ移植する (Refs #238, ippoan/alc-app-s3#135)
// 行クリックで開くセッション詳細 1 枚の中に動画・顔写真も表示する (Refs #238, #259, ippoan/alc-app-s3#135)

const listTenkoSessionsMock = vi.fn(async () => ({ sessions: [] as any[], total: 0, page: 1, per_page: 20 }))
const getEmployeesMock = vi.fn(async () => [] as any[])
const downloadTenkoRecordsCsvMock = vi.fn(async () => {})
const getMeasurementMock = vi.fn(async (_id: string) => ({}) as any)
const interruptTenkoSessionMock = vi.fn(async () => ({}) as any)
const resumeTenkoSessionMock = vi.fn(async () => ({}) as any)
const cancelTenkoSessionMock = vi.fn(async () => ({}) as any)
const findTenkoRecordForSessionMock = vi.fn(async (..._args: any[]) => null as any)

vi.mock('~/utils/api', async (orig) => {
  // 失敗の文言の読み方は実物 (409 session_interrupted の文言を確かめる)
  const { apiErrorMessage, SESSION_INTERRUPTED_MESSAGE } = await orig<typeof import('~/utils/api')>()
  return {
    apiErrorMessage,
    SESSION_INTERRUPTED_MESSAGE,
    listTenkoSessions: (...args: any[]) => listTenkoSessionsMock(...args),
    getEmployees: (...args: any[]) => getEmployeesMock(...args),
    downloadTenkoRecordsCsv: (...args: any[]) => downloadTenkoRecordsCsvMock(...args),
    getMeasurement: (...args: any[]) => getMeasurementMock(...args),
    interruptTenkoSession: (...args: any[]) => interruptTenkoSessionMock(...args),
    resumeTenkoSession: (...args: any[]) => resumeTenkoSessionMock(...args),
    cancelTenkoSession: (...args: any[]) => cancelTenkoSessionMock(...args),
    findTenkoRecordForSession: (...args: any[]) => findTenkoRecordForSessionMock(...args),
  }
})

// ログイン中の利用者 (実物の useAuth().user は readonly なのでテストでは差し替える)
const authUser = ref<{ name: string } | null>(null)
mockNuxtImport('useAuth', () => () => ({ user: authUser }))

const flush = () => new Promise(resolve => setTimeout(resolve, 0))

const SESSION_NORMAL = {
  id: 's-1', tenant_id: 't-1', employee_id: 'emp-1', tenko_type: 'normal', status: 'completed',
  responsible_manager_name: null, started_at: '2026-09-12T00:00:00Z', created_at: '2026-09-12T00:00:00Z',
  completed_at: '2026-09-12T00:05:00Z', measurement_id: null,
}

const SESSION_WITH_MEASUREMENT = {
  ...SESSION_NORMAL, id: 's-2', measurement_id: 'm-1',
}

async function mountMonitor() {
  const wrapper = await mountSuspended(TenkoSessionMonitor, {
    global: { stubs: { MeasurementFacePhoto: true, MeasurementVideo: true, TenkoCallRecordings: true } },
  })
  await flush()
  await wrapper.vm.$nextTick()
  return wrapper
}

describe('TenkoSessionMonitor — 点呼記録タブ統合後の CSV 出力と種別表示', () => {
  beforeEach(() => {
    listTenkoSessionsMock.mockClear()
    listTenkoSessionsMock.mockResolvedValue({ sessions: [SESSION_NORMAL], total: 1, page: 1, per_page: 20 })
    getEmployeesMock.mockClear()
    getEmployeesMock.mockResolvedValue([])
    downloadTenkoRecordsCsvMock.mockClear()
  })

  it('CSV 出力ボタンを押すと、今の絞り込みの値で downloadTenkoRecordsCsv を呼ぶ', async () => {
    const wrapper = await mountMonitor()
    const dateFromInput = wrapper.find('input[type="date"]')
    await dateFromInput.setValue('2026-09-01')
    const csvButton = wrapper.findAll('button').find(b => b.text().includes('CSV出力'))
    expect(csvButton).toBeTruthy()
    await csvButton!.trigger('click')
    await flush()
    expect(downloadTenkoRecordsCsvMock).toHaveBeenCalledTimes(1)
    expect(downloadTenkoRecordsCsvMock.mock.calls[0][0]).toMatchObject({ date_from: '2026-09-01' })
    wrapper.unmount()
  })

  it('種別 normal の行は「通常」と灰色バッジで出る', async () => {
    const wrapper = await mountMonitor()
    const row = wrapper.find('tbody > tr')
    expect(row.text()).toContain('通常')
    const badge = row.findAll('span').find(s => s.text() === '通常')
    expect(badge).toBeTruthy()
    expect(badge!.classes()).toContain('bg-gray-100')
    expect(badge!.classes()).toContain('text-gray-700')
    wrapper.unmount()
  })
})

describe('TenkoSessionMonitor — 行クリックのセッション詳細に動画・顔写真を表示', () => {
  beforeEach(() => {
    listTenkoSessionsMock.mockClear()
    listTenkoSessionsMock.mockResolvedValue({ sessions: [SESSION_WITH_MEASUREMENT], total: 1, page: 1, per_page: 20 })
    getEmployeesMock.mockClear()
    getEmployeesMock.mockResolvedValue([])
    downloadTenkoRecordsCsvMock.mockClear()
    getMeasurementMock.mockClear()
    getMeasurementMock.mockResolvedValue({ id: 'm-1', employee_id: 'emp-1' } as any)
  })

  it('行クリックで getMeasurement(id) が呼ばれ、詳細内に MeasurementFacePhoto と MeasurementVideo が出る', async () => {
    const wrapper = await mountMonitor()

    await wrapper.find('tbody > tr').trigger('click')
    await flush()
    await wrapper.vm.$nextTick()

    expect(getMeasurementMock).toHaveBeenCalledWith('m-1', 'tenko-monitor')
    expect(wrapper.text()).toContain('セッション詳細')
    expect(wrapper.findComponent({ name: 'MeasurementFacePhoto' }).exists()).toBe(true)
    expect(wrapper.findComponent({ name: 'MeasurementVideo' }).exists()).toBe(true)
    wrapper.unmount()
  })

  it('measurement_id が null の行をクリックしても getMeasurement は呼ばれず、2 部品も出ない', async () => {
    listTenkoSessionsMock.mockResolvedValue({ sessions: [SESSION_NORMAL], total: 1, page: 1, per_page: 20 })
    const wrapper = await mountMonitor()

    await wrapper.find('tbody > tr').trigger('click')
    await flush()
    await wrapper.vm.$nextTick()

    expect(getMeasurementMock).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('セッション詳細')
    expect(wrapper.findComponent({ name: 'MeasurementFacePhoto' }).exists()).toBe(false)
    expect(wrapper.findComponent({ name: 'MeasurementVideo' }).exists()).toBe(false)
    wrapper.unmount()
  })

  it('★ 通話の録画は measurement_id が無い点呼でも、選んだ点呼の id と tenko-monitor で出す (#870)', async () => {
    listTenkoSessionsMock.mockResolvedValue({ sessions: [SESSION_NORMAL], total: 1, page: 1, per_page: 20 })
    const wrapper = await mountMonitor()

    await wrapper.find('tbody > tr').trigger('click')
    await flush()
    await wrapper.vm.$nextTick()

    const rec = wrapper.findComponent({ name: 'TenkoCallRecordings' })
    expect(rec.exists()).toBe(true)
    expect(rec.props()).toMatchObject({ sessionId: SESSION_NORMAL.id, scope: 'tenko-monitor' })
    wrapper.unmount()
  })

  it('getMeasurement が reject するとエラー文言が出て、種別・アルコールの欄は出たまま', async () => {
    getMeasurementMock.mockRejectedValue(new Error('network error'))
    const wrapper = await mountMonitor()

    await wrapper.find('tbody > tr').trigger('click')
    await flush()
    await wrapper.vm.$nextTick()

    expect(wrapper.text()).toContain('動画・写真を取得できませんでした')
    expect(wrapper.text()).toContain('通常')
    expect(wrapper.findComponent({ name: 'MeasurementFacePhoto' }).exists()).toBe(false)
    wrapper.unmount()
  })

  it('一覧の行に「測定詳細」ボタンが無い', async () => {
    const wrapper = await mountMonitor()
    const button = wrapper.findAll('button').find(b => b.text().includes('測定詳細'))
    expect(button).toBeFalsy()
    wrapper.unmount()
  })

  it('応答前にセッション詳細を閉じる → 後から resolve しても 2 部品は出ない', async () => {
    let resolveGetMeasurement!: (v: any) => void
    getMeasurementMock.mockImplementation(() => new Promise(resolve => { resolveGetMeasurement = resolve }))
    const wrapper = await mountMonitor()

    await wrapper.find('tbody > tr').trigger('click')
    await wrapper.vm.$nextTick()
    // 閉じる (背景クリック相当): × ボタン
    const closeButton = wrapper.findAll('button').find(b => b.text() === '×')
    await closeButton!.trigger('click')
    await wrapper.vm.$nextTick()

    resolveGetMeasurement({ id: 'm-1', employee_id: 'emp-1' })
    await flush()
    await wrapper.vm.$nextTick()

    expect(wrapper.text()).not.toContain('セッション詳細')
    expect(wrapper.findComponent({ name: 'MeasurementFacePhoto' }).exists()).toBe(false)
    expect(wrapper.findComponent({ name: 'MeasurementVideo' }).exists()).toBe(false)
    wrapper.unmount()
  })

  it('閉じて同じ行を開き直す → 1 本目の遅れた応答で 2 本目の loading が消えず、2 本目の結果が出る', async () => {
    const resolvers: Array<(v: any) => void> = []
    getMeasurementMock.mockImplementation(() => new Promise(resolve => { resolvers.push(resolve) }))
    const wrapper = await mountMonitor()

    const row = wrapper.find('tbody > tr')
    await row.trigger('click')
    await wrapper.vm.$nextTick()
    const closeButton = wrapper.findAll('button').find(b => b.text() === '×')
    await closeButton!.trigger('click')
    await wrapper.vm.$nextTick()

    await row.trigger('click')
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('動画・写真を読み込み中…')

    // 1 本目 (古い世代) が遅れて解決しても loading は消えず、部品も出ない
    resolvers[0]!({ id: 'm-1', employee_id: 'emp-1' })
    await flush()
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('動画・写真を読み込み中…')
    expect(wrapper.findComponent({ name: 'MeasurementFacePhoto' }).exists()).toBe(false)

    // 2 本目 (今の世代) が解決すると結果が出る
    resolvers[1]!({ id: 'm-1', employee_id: 'emp-1' })
    await flush()
    await wrapper.vm.$nextTick()
    expect(wrapper.findComponent({ name: 'MeasurementFacePhoto' }).exists()).toBe(true)
    expect(wrapper.findComponent({ name: 'MeasurementVideo' }).exists()).toBe(true)
    wrapper.unmount()
  })

  it('種別フィルタに「通常」がある', async () => {
    const wrapper = await mountMonitor()
    // 乗務員フィルタは <select> から EmployeeSearchSelect へ移したので、残る select は
    // ステータス (0) と種別 (1) の 2 つ (Refs #333)
    const options = wrapper.findAll('select')[1]!.findAll('option')
    expect(options.some(o => o.attributes('value') === 'normal' && o.text() === '通常')).toBe(true)
    wrapper.unmount()
  })

  it('体温・血圧の列: 値があれば整形して出る', async () => {
    listTenkoSessionsMock.mockResolvedValue({
      sessions: [{ ...SESSION_WITH_MEASUREMENT, temperature: 36.7, systolic: 120, diastolic: 80 }],
      total: 1, page: 1, per_page: 20,
    })
    const wrapper = await mountMonitor()
    const row = wrapper.find('tbody > tr')
    expect(row.text()).toContain('36.7 ℃')
    expect(row.text()).toContain('120/80')
    wrapper.unmount()
  })

  it('区分の列: IT点呼 を対面で確定した行は対面点呼、遠隔点呼はそのまま出る', async () => {
    listTenkoSessionsMock.mockResolvedValue({
      sessions: [
        { ...SESSION_NORMAL, id: 's-it', tenko_method: 'IT点呼', manager_judgment_method: 'in_person' },
        { ...SESSION_NORMAL, id: 's-remote', tenko_method: '遠隔点呼' },
      ],
      total: 2, page: 1, per_page: 20,
    })
    const wrapper = await mountMonitor()
    const cells = wrapper.findAll('[data-testid="session-tenko-method"]')
    expect(cells.map(c => c.text())).toEqual(['対面点呼', '遠隔点呼'])
    wrapper.unmount()
  })

  it('体温・血圧の列: 値が null なら "-" になる', async () => {
    listTenkoSessionsMock.mockResolvedValue({
      sessions: [{ ...SESSION_NORMAL, temperature: null, systolic: null, diastolic: null }],
      total: 1, page: 1, per_page: 20,
    })
    const wrapper = await mountMonitor()
    const cells = wrapper.findAll('tbody > tr > td')
    expect(cells.map(c => c.text())).toContain('-')
    wrapper.unmount()
  })
})

// 車検の列・詳細 (Refs ippoan/alc-app-s3#110)
describe('TenkoSessionMonitor — 車検の一覧・詳細', () => {
  beforeEach(() => {
    listTenkoSessionsMock.mockClear()
    getEmployeesMock.mockClear()
    getEmployeesMock.mockResolvedValue([])
  })

  it('「車検」列のヘッダーがある', async () => {
    listTenkoSessionsMock.mockResolvedValue({ sessions: [SESSION_NORMAL], total: 1, page: 1, per_page: 20 })
    const wrapper = await mountMonitor()
    const headers = wrapper.findAll('th').map(h => h.text())
    expect(headers).toContain('車検')
    wrapper.unmount()
  })

  it('carins_matched_by が null なら列は "-" (番号を受け取っていない)', async () => {
    listTenkoSessionsMock.mockResolvedValue({
      sessions: [{ ...SESSION_NORMAL, carins_cert_no: null, carins_vehicle_id: null, carins_expires_on: null, carins_matched_by: null }],
      total: 1, page: 1, per_page: 20,
    })
    const wrapper = await mountMonitor()
    const row = wrapper.find('tbody > tr')
    const pill = row.findAll('span').find(s => s.text() === '未登録')
    expect(pill).toBeFalsy()
    expect(row.findAll('td').some(td => td.text() === '-')).toBe(true)
    wrapper.unmount()
  })

  it('matched_by="none" (carins に無い車) は灰 pill「未登録」', async () => {
    listTenkoSessionsMock.mockResolvedValue({
      sessions: [{ ...SESSION_NORMAL, carins_cert_no: '000000000001', carins_vehicle_id: null, carins_expires_on: null, carins_matched_by: 'none' }],
      total: 1, page: 1, per_page: 20,
    })
    const wrapper = await mountMonitor()
    const row = wrapper.find('tbody > tr')
    const pill = row.findAll('span').find(s => s.text() === '未登録')
    expect(pill).toBeTruthy()
    expect(pill!.classes()).toContain('bg-gray-100')
    wrapper.unmount()
  })

  it('期限切れは赤 pill「期限切れ」', async () => {
    listTenkoSessionsMock.mockResolvedValue({
      sessions: [{ ...SESSION_NORMAL, carins_cert_no: '000000000001', carins_vehicle_id: 'TESTCARID00001', carins_expires_on: '2020-01-01', carins_matched_by: 'cert_no' }],
      total: 1, page: 1, per_page: 20,
    })
    const wrapper = await mountMonitor()
    const row = wrapper.find('tbody > tr')
    const pill = row.findAll('span').find(s => s.text() === '期限切れ')
    expect(pill).toBeTruthy()
    expect(pill!.classes()).toContain('bg-red-100')
    wrapper.unmount()
  })

  it('詳細に管理番号・車両 ID・車検期限・照合を出す', async () => {
    listTenkoSessionsMock.mockResolvedValue({
      sessions: [{
        ...SESSION_NORMAL,
        carins_cert_no: '000000000001',
        carins_vehicle_id: 'TESTCARID00001',
        carins_expires_on: '2030-12-31',
        carins_matched_by: 'cert_no',
      }],
      total: 1, page: 1, per_page: 20,
    })
    const wrapper = await mountMonitor()

    await wrapper.find('tbody > tr').trigger('click')
    await flush()
    await wrapper.vm.$nextTick()

    expect(wrapper.text()).toContain('000000000001')
    expect(wrapper.text()).toContain('TESTCARID00001')
    expect(wrapper.text()).toContain('2030-12-31')
    expect(wrapper.text()).toContain('管理番号')
    wrapper.unmount()
  })

  it('carins の情報が無いセッションでは詳細に「車検証」ブロックが出ない', async () => {
    listTenkoSessionsMock.mockResolvedValue({
      sessions: [{ ...SESSION_NORMAL, carins_cert_no: null, carins_vehicle_id: null, carins_expires_on: null, carins_matched_by: null }],
      total: 1, page: 1, per_page: 20,
    })
    const wrapper = await mountMonitor()

    await wrapper.find('tbody > tr').trigger('click')
    await flush()
    await wrapper.vm.$nextTick()

    expect(wrapper.text()).not.toContain('車検証')
    wrapper.unmount()
  })
})

// 運行管理者席の PC (管理者ログインなし) から一覧の操作を送れるよう、一覧の取得と同じ 'tenko-monitor' で送る
describe('TenkoSessionMonitor — 取り消し・中断・再開は席の鍵 (tenko-monitor) で送る', () => {
  const RUNNING = { ...SESSION_NORMAL, id: 's-run', status: 'medical_pending' }
  const STOPPED = { ...SESSION_NORMAL, id: 's-stop', status: 'interrupted' }

  beforeEach(() => {
    listTenkoSessionsMock.mockClear()
    listTenkoSessionsMock.mockResolvedValue({ sessions: [RUNNING, STOPPED], total: 2, page: 1, per_page: 20 })
    getEmployeesMock.mockResolvedValue([])
    interruptTenkoSessionMock.mockClear()
    resumeTenkoSessionMock.mockClear()
    cancelTenkoSessionMock.mockClear()
  })

  const button = (row: any, label: string) => row.findAll('button').find((b: any) => b.text() === label)

  it('キャンセルの確定・中断・再開が tenko-monitor を渡す', async () => {
    const wrapper = await mountMonitor()
    const rows = () => wrapper.findAll('tbody > tr')

    await button(rows()[0], 'キャンセル').trigger('click')
    await button(rows()[0], '確定').trigger('click')
    await flush()
    expect(cancelTenkoSessionMock).toHaveBeenCalledWith('s-run', { reason: '' }, 'tenko-monitor')

    await button(rows()[0], '中断').trigger('click')
    await button(rows()[0], '中断').trigger('click')
    await flush()
    expect(interruptTenkoSessionMock).toHaveBeenCalledWith('s-run', { reason: undefined }, 'tenko-monitor')

    authUser.value = { name: '鈴木一郎' }
    await button(rows()[1], '再開').trigger('click')
    await rows()[1].find('input[placeholder="再開理由"]').setValue('確認済み')
    await button(rows()[1], '再開').trigger('click')
    await flush()
    expect(resumeTenkoSessionMock).toHaveBeenCalledWith('s-stop', { reason: '確認済み', resumed_by_name: '鈴木一郎' }, 'tenko-monitor')
    authUser.value = null
    wrapper.unmount()
  })

  it('一括キャンセルも tenko-monitor を渡す。中断の行は選べず、送らない (Refs yhonda-ohishi-alc/alc-app#676)', async () => {
    const wrapper = await mountMonitor()
    const rows = wrapper.findAll('tbody > tr')
    expect(rows[0]!.find('input[type="checkbox"]').exists()).toBe(true)
    expect(rows[1]!.find('input[type="checkbox"]').exists()).toBe(false)
    await wrapper.find('thead input[type="checkbox"]').setValue(true)
    const bulk = wrapper.findAll('button').find(b => b.text().includes('一括キャンセル'))
    expect(bulk).toBeTruthy()
    await bulk!.trigger('click')
    await flush()
    expect(cancelTenkoSessionMock).toHaveBeenCalledWith('s-run', { reason: '' }, 'tenko-monitor')
    expect(cancelTenkoSessionMock).not.toHaveBeenCalledWith('s-stop', expect.anything(), expect.anything())
    wrapper.unmount()
  })

  it('一括キャンセルは 1 件の失敗で残りを止めず、失敗の件数と理由を出す', async () => {
    const JUDGING = { ...SESSION_NORMAL, id: 's-judge', status: 'judgment_pending' }
    const RUNNING2 = { ...SESSION_NORMAL, id: 's-run2', status: 'alcohol_testing' }
    listTenkoSessionsMock.mockResolvedValue({ sessions: [RUNNING, JUDGING, RUNNING2], total: 3, page: 1, per_page: 20 })
    cancelTenkoSessionMock.mockImplementation((async (id: string) => {
      if (id === 's-run') throw new Error('API エラー (409): {"error":"session_interrupted"}')
      if (id === 's-judge') throw 'x'
      return {}
    }) as any)
    const wrapper = await mountMonitor()
    await wrapper.find('thead input[type="checkbox"]').setValue(true)
    await wrapper.findAll('button').find(b => b.text().includes('一括キャンセル'))!.trigger('click')
    await flush()
    expect(cancelTenkoSessionMock).toHaveBeenCalledTimes(3)
    expect(wrapper.text()).toContain(`2 件を取り消せませんでした: ${SESSION_INTERRUPTED_MESSAGE}`)
    cancelTenkoSessionMock.mockImplementation(async () => ({}) as any)
    wrapper.unmount()
  })

  it('一括キャンセルの失敗が Error でも本文が読めなければその文言、Error でなければ「一括キャンセルエラー」', async () => {
    cancelTenkoSessionMock.mockRejectedValueOnce(new Error('network down'))
    const wrapper = await mountMonitor()
    await wrapper.find('thead input[type="checkbox"]').setValue(true)
    await wrapper.findAll('button').find(b => b.text().includes('一括キャンセル'))!.trigger('click')
    await flush()
    expect(wrapper.text()).toContain('1 件を取り消せませんでした: network down')
    cancelTenkoSessionMock.mockRejectedValueOnce('x')
    await wrapper.find('thead input[type="checkbox"]').setValue(true)
    await wrapper.findAll('button').find(b => b.text().includes('一括キャンセル'))!.trigger('click')
    await flush()
    expect(wrapper.text()).toContain('1 件を取り消せませんでした: 一括キャンセルエラー')
    wrapper.unmount()
  })

  it('状態の札: 中断は段階の名前と色 (中断中・再開済みは橙、続けた・中断で終了は灰色)', async () => {
    listTenkoSessionsMock.mockResolvedValue({
      sessions: [
        { ...SESSION_NORMAL, id: 'p-a', status: 'interrupted' },
        { ...SESSION_NORMAL, id: 'p-b', status: 'interrupted', resumed_by_name: '鈴木', resume_identity_method: null },
        { ...SESSION_NORMAL, id: 'p-c', status: 'interrupted', child_session_id: 'child-1' },
        { ...SESSION_NORMAL, id: 'p-d', status: 'interrupted', interrupt_closed_at: '2026-12-15T01:00:00Z' },
        { ...SESSION_NORMAL, id: 'p-ok', status: 'completed' },
        { ...SESSION_NORMAL, id: 'p-x', status: 'cancelled' },
        { ...SESSION_NORMAL, id: 'p-r', status: 'medical_pending' },
      ],
      total: 7, page: 1, per_page: 20,
    })
    const wrapper = await mountMonitor()
    const badges = wrapper.findAll('tbody > tr').map(tr => tr.findAll('td')[5]!.find('span'))
    expect(badges.map(b => b.text())).toEqual(['中断中', '再開済み', '再開して続けた', '中断で終了', '完了', 'キャンセル', '医療測定待ち'])
    expect(badges.map(b => b.classes().find(c => c.startsWith('bg-')))).toEqual([
      'bg-orange-100', 'bg-orange-100', 'bg-gray-100', 'bg-gray-100', 'bg-green-100', 'bg-red-100', 'bg-yellow-100',
    ])
    wrapper.unmount()
  })
})


// 自己点検表の不足を埋める: 再開した運行管理者の氏名 / 代替措置 / 車両番号 / 保存の注記
describe('TenkoSessionMonitor — 再開の氏名・代替措置・車両番号', () => {
  const INTERRUPTED = { ...SESSION_NORMAL, id: 's-int', status: 'interrupted', interrupted_at: '2026-09-12T00:01:00Z' }
  const ACTIVE = { ...SESSION_NORMAL, id: 's-act', status: 'alcohol_testing' }

  beforeEach(() => {
    listTenkoSessionsMock.mockReset()
    resumeTenkoSessionMock.mockClear()
    cancelTenkoSessionMock.mockClear()
    getEmployeesMock.mockResolvedValue([])
  })

  async function mountWith(sessions: any[]) {
    listTenkoSessionsMock.mockResolvedValue({ sessions, total: sessions.length, page: 1, per_page: 20 })
    return mountMonitor()
  }
  const btn = (w: any, text: string) => w.findAll('button').find((b: any) => b.text() === text)

  it('記録の画面に保存期間の注記が出る', async () => {
    const w = await mountWith([SESSION_NORMAL])
    expect(w.find('[data-testid="retention-note"]').text()).toBe('記録は 1 年間以上保存され、修正・削除できません。')
    w.unmount()
  })

  it('再開は氏名が無い (ログインも確かめた運行管理者も無い) と押せない', async () => {
    authUser.value = null
    const w = await mountWith([INTERRUPTED])
    await btn(w, '再開')!.trigger('click')
    await w.find('input[placeholder="再開理由"]').setValue(' 復帰 ')
    expect(btn(w, '再開')!.attributes('disabled')).toBeDefined()
    await (w.findComponent({ name: 'TenkoSessionActions' }).vm as any).handleResume()
    expect(resumeTenkoSessionMock).not.toHaveBeenCalled()
    w.unmount()
  })

  it('ログイン中の利用者名を書き換えられない表示で出し (入力欄は無い)、resumed_by_name で送る', async () => {
    authUser.value = { name: ' 田中花子 ' }
    const w = await mountWith([INTERRUPTED])
    await btn(w, '再開')!.trigger('click')
    expect(w.find('[data-testid="resume-by-name"]').exists()).toBe(false)
    expect(w.find('[data-testid="resume-by-name-fixed"]').text()).toBe('運行管理者: 田中花子')
    await w.find('input[placeholder="再開理由"]').setValue(' 復帰 ')
    await btn(w, '再開')!.trigger('click')
    await flush()
    expect(resumeTenkoSessionMock).toHaveBeenCalledWith('s-int', { reason: '復帰', resumed_by_name: '田中花子' }, 'tenko-monitor')
    authUser.value = null
    w.unmount()
  })

  it('中断中の行にはキャンセルを出さない', async () => {
    const w = await mountWith([INTERRUPTED])
    expect(btn(w, 'キャンセル')).toBeUndefined()
    w.unmount()
  })

  it.each([['進行中', ACTIVE]])('%sのキャンセルで代替措置が alternative_measure で送られる (空なら載せない)', async (_n, sess) => {
    const w = await mountWith([sess])
    await btn(w, 'キャンセル')!.trigger('click')
    await w.find('[data-testid="cancel-alternative"]').setValue(' 代わりの乗務員を手配 ')
    await btn(w, '確定')!.trigger('click')
    await flush()
    expect(cancelTenkoSessionMock).toHaveBeenLastCalledWith(sess.id, { reason: '', alternative_measure: '代わりの乗務員を手配' }, 'tenko-monitor')
    await btn(w, 'キャンセル')!.trigger('click')
    await btn(w, '確定')!.trigger('click')
    await flush()
    expect(cancelTenkoSessionMock).toHaveBeenLastCalledWith(sess.id, { reason: '' }, 'tenko-monitor')
    w.unmount()
  })

  it('詳細に車両番号 (取得元つき)・再開した運行管理者・代替措置が出る', async () => {
    const full = {
      ...INTERRUPTED, vehicle_number: '品川 100 あ 12-34', vehicle_number_source: 'carins',
      resumed_at: '2026-09-12T00:02:00Z', resume_reason: '復帰', resumed_by_name: '鈴木一郎', alternative_measure: '配車を変更',
    }
    const w = await mountWith([full])
    await w.find('tbody > tr').trigger('click')
    expect(w.find('[data-testid="detail-vehicle-number"]').text()).toContain('品川100あ12-34')
    expect(w.find('[data-testid="detail-vehicle-number"]').text()).toContain('(車検証)')
    expect(w.find('[data-testid="detail-resumed-by"]').text()).toContain('鈴木一郎')
    expect(w.find('[data-testid="detail-alternative"]').text()).toContain('配車を変更')
    w.unmount()
  })

  it.each([['schedule', '(予定)'], ['manual', '(入力)'], [null, '']])('車両番号の取得元 %s の表示', async (src, label) => {
    const w = await mountWith([{ ...SESSION_NORMAL, vehicle_number: '1234', vehicle_number_source: src }])
    await w.find('tbody > tr').trigger('click')
    const t = w.find('[data-testid="detail-vehicle-number"]').text()
    expect(t).toContain('1234')
    if (label) expect(t).toContain(label); else expect(t).not.toContain('(')
    w.unmount()
  })

  it('詳細の安全判定に通常の値との差を出す (業務前 二十三 ヌ)。判定に差が無ければ出さない', async () => {
    const judged = {
      ...SESSION_NORMAL,
      safety_judgment: {
        status: 'fail', failed_items: ['systolic'], judged_at: '2026-09-12T00:01:00Z',
        medical_diffs: { temperature_diff: -0.2, systolic_diff: 30, diastolic_diff: null },
      },
    }
    const w = await mountWith([judged, { ...SESSION_NORMAL, id: 's-2', safety_judgment: { ...judged.safety_judgment, medical_diffs: null } }])
    await w.findAll('tbody > tr')[0]!.trigger('click')
    const diffs = w.find('[data-testid="medical-diffs"]').text()
    expect(diffs).toContain('体温の差: -0.2 ℃')
    expect(diffs).toContain('最高血圧の差: +30 mmHg')
    expect(diffs).not.toContain('最低血圧')
    w.unmount()
    const w2 = await mountWith([{ ...SESSION_NORMAL, id: 's-2', safety_judgment: { ...judged.safety_judgment, medical_diffs: null } }])
    await w2.find('tbody > tr').trigger('click')
    expect(w2.text()).toContain('安全判定')
    expect(w2.find('[data-testid="medical-diffs"]').exists()).toBe(false)
    w2.unmount()
  })

  it('★ 詳細に指示事項 (点呼の記録から) と判定した運行管理者を出す。運行報告は共用の部品の 1 か所だけ', async () => {
    getEmployeesMock.mockResolvedValue([{ id: 'mgr-1', name: '運行花子' }])
    findTenkoRecordForSessionMock.mockResolvedValueOnce({ id: 'r-1', session_id: 's-1', instruction: '雪道に注意' })
    const w = await mountWith([{
      ...SESSION_NORMAL, manager_judgment: 'ok', manager_judgment_by: 'mgr-1',
      report_submitted_at: '2026-09-12T09:00:00Z', report_no_report: true,
    }])
    await w.find('tbody > tr').trigger('click')
    await flush()
    expect(findTenkoRecordForSessionMock).toHaveBeenCalledWith(expect.objectContaining({ id: 's-1' }), 'tenko-monitor')
    expect(w.find('[data-testid="detail-instruction"]').text()).toContain('雪道に注意')
    expect(w.find('[data-testid="detail-manager-judgment"]').text()).toContain('運行花子')
    expect(w.findAll('h4').filter((h: any) => h.text() === '運行報告')).toHaveLength(1)
    expect(w.find('[data-testid="detail-report"]').text()).toContain('特記事項なし')
    w.unmount()
  })

  it('中断中の点呼は中断情報に理由を出し、取消 (中止でない) は「取消の理由」で出す', async () => {
    const w = await mountWith([
      { ...INTERRUPTED, cancel_reason: '体温が高い' },
      { ...SESSION_NORMAL, id: 's-c', status: 'cancelled', cancel_reason: '乗務員が最初からやり直した' },
    ])
    await w.findAll('tbody > tr')[0]!.trigger('click')
    expect(w.find('[data-testid="detail-interrupted"]').text()).toContain('理由: 体温が高い')
    expect(w.find('[data-testid="detail-cancel-reason"]').exists()).toBe(false)
    await w.find('button.text-xl').trigger('click')
    await w.findAll('tbody > tr')[1]!.trigger('click')
    expect(w.find('[data-testid="detail-cancel-reason"]').text()).toBe('取消の理由乗務員が最初からやり直した')
    w.unmount()
  })

  it('車両番号が無ければ詳細に欄を出さない', async () => {
    const w = await mountWith([SESSION_NORMAL])
    await w.find('tbody > tr').trigger('click')
    expect(w.find('[data-testid="detail-vehicle-number"]').exists()).toBe(false)
    w.unmount()
  })
})

describe('TenkoSessionMonitor — 運行報告の音声 (Refs yhonda-ohishi-alc/alc-app#676)', () => {
  const REPORTED = {
    ...SESSION_NORMAL, id: 's-r', tenko_type: 'post_operation', report_submitted_at: '2026-09-12T00:04:00Z',
    report_no_report: false,
  }

  async function openDetail(session: any) {
    listTenkoSessionsMock.mockResolvedValue({ sessions: [session], total: 1, page: 1, per_page: 20 })
    const w = await mountSuspended(TenkoSessionMonitor, {
      global: { stubs: { MeasurementFacePhoto: true, MeasurementVideo: true, TenkoCallRecordings: true, TenkoReportAudio: true } },
    })
    await flush()
    await w.find('tbody > tr').trigger('click')
    return w
  }

  it('音声で報告した項目は「音声報告あり」の文字の代わりに再生の部品を出す', async () => {
    const w = await openDetail({
      ...REPORTED,
      report_vehicle_road_status: '音声報告あり', report_vehicle_road_audio_url: 'r2://alc-media/t/report-audio/a.webm',
      report_driver_alternation: '音声報告あり', report_driver_alternation_audio_url: 'r2://alc-media/t/report-audio/b.webm',
    })
    for (const [id, kind] of [['report-vehicle-road', 'vehicle_road'], ['report-driver-alternation', 'driver_alternation']]) {
      const row = w.find(`[data-testid="${id}"]`)
      expect(row.text()).not.toContain('音声報告あり')
      const audio = row.find('tenko-report-audio-stub')
      expect(audio.attributes('sessionid')).toBe('s-r')
      expect(audio.attributes('kind')).toBe(kind)
      expect(audio.attributes('hasaudio')).toBe('true')
    }
    w.unmount()
  })

  it('文字で報告した項目は今のまま文字を出し、再生の部品は出さない', async () => {
    const w = await openDetail({
      ...REPORTED, report_vehicle_road_status: '渋滞あり', report_driver_alternation: '特になし',
    })
    expect(w.find('[data-testid="report-vehicle-road"]').text()).toContain('渋滞あり')
    expect(w.find('[data-testid="report-driver-alternation"]').text()).toContain('特になし')
    expect(w.find('tenko-report-audio-stub').exists()).toBe(false)
    w.unmount()
  })

  it('項目が空なら行を出さない', async () => {
    const w = await openDetail({ ...REPORTED })
    expect(w.find('[data-testid="report-vehicle-road"]').exists()).toBe(false)
    expect(w.find('[data-testid="report-driver-alternation"]').exists()).toBe(false)
    w.unmount()
  })
})
