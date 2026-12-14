import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import TenkoSessionFacts from '~/components/TenkoSessionFacts.vue'

// 点呼 1 件の記録の項目 (運行管理者の点呼の詳細と測定一覧で共用。Refs yhonda-ohishi-alc/alc-app#676)

const findTenkoRecordForSessionMock = vi.fn(async (..._args: any[]) => null as any)
vi.mock('~/utils/api', () => ({
  findTenkoRecordForSession: (...args: any[]) => findTenkoRecordForSessionMock(...args),
  fetchReportAudio: vi.fn(async () => null),
}))

const flush = () => new Promise(resolve => setTimeout(resolve, 0))

const BASE = {
  id: 's-1', tenant_id: 't-1', employee_id: 'emp-1', tenko_type: 'pre_operation', status: 'completed',
  created_at: '2026-12-13T00:00:00Z', updated_at: '2026-12-13T00:10:00Z', completed_at: '2026-12-13T00:10:00Z',
  self_declaration: null, safety_judgment: null, daily_inspection: null,
  interrupted_at: null, cancel_reason: null, alternative_measure: null, manager_judgment: null,
  report_submitted_at: null, instruction_confirmed_at: null,
}

/** 外から resolve / reject できる Promise */
function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe('TenkoSessionFacts', () => {
  beforeEach(() => {
    findTenkoRecordForSessionMock.mockReset()
    findTenkoRecordForSessionMock.mockResolvedValue(null)
  })

  it('項目の無い点呼は指示事項の節だけ (記録が無ければ「なし」)。既定の鍵は tenko-monitor', async () => {
    const pending = deferred<any>()
    findTenkoRecordForSessionMock.mockReturnValueOnce(pending.promise)
    const w = await mountSuspended(TenkoSessionFacts, { props: { session: BASE as any } })
    expect(w.find('[data-testid="detail-instruction"]').text()).toContain('読み込み中…')
    pending.resolve(null)
    await flush()
    expect(w.find('[data-testid="detail-instruction"]').text()).toBe('指示事項なし')
    expect(findTenkoRecordForSessionMock).toHaveBeenCalledWith(expect.objectContaining({ id: 's-1' }), 'tenko-monitor')
    for (const id of ['detail-vehicle-number', 'detail-self-declaration', 'detail-safety-judgment', 'detail-daily-inspection',
      'detail-escalation', 'detail-manager-judgment', 'detail-report', 'detail-interrupted', 'detail-cancel-reason', 'detail-alternative']) {
      expect(w.find(`[data-testid="${id}"]`).exists()).toBe(false)
    }
    w.unmount()
  })

  it('安全判定の不合格項目・遠隔への切替 (理由なし)・判定 (名前・理由なし)・運行報告「特記事項なし」', async () => {
    const w = await mountSuspended(TenkoSessionFacts, {
      props: {
        session: {
          ...BASE,
          safety_judgment: { status: 'fail', failed_items: ['illness', 'temperature'], judged_at: '2026-12-13T00:01:00Z', medical_diffs: null },
          escalated_to_remote_at: '2026-12-13T00:02:00Z', remote_escalation_reason: null,
          manager_judgment: 'ng', manager_judgment_reason: null,
          report_submitted_at: '2026-12-13T09:00:00Z', report_no_report: true,
        } as any,
        scope: 'default',
        withReport: true,
      },
    })
    await flush()
    expect(w.find('[data-testid="detail-safety-judgment"]').text()).toContain('不合格項目: 疾病, temperature')
    expect(w.find('[data-testid="detail-escalation"]').text()).not.toContain('理由')
    expect(w.find('[data-testid="detail-manager-judgment"]').text()).toBe('運行管理者の判定NG')
    expect(w.find('[data-testid="detail-report"]').text()).toContain('特記事項なし')
    expect(findTenkoRecordForSessionMock).toHaveBeenCalledWith(expect.anything(), 'default')
    w.unmount()
  })

  it('運行報告の交替運転を音声で報告していれば再生の部品 (車両/道路は文字)', async () => {
    const w = await mountSuspended(TenkoSessionFacts, {
      props: {
        session: {
          ...BASE, report_submitted_at: '2026-12-13T09:00:00Z', report_no_report: false,
          report_vehicle_road_status: '渋滞あり', report_driver_alternation: '音声報告あり', report_driver_alternation_audio_url: 'r2://x/b.webm',
        } as any,
        withReport: true,
      },
    })
    expect(w.find('[data-testid="report-vehicle-road"]').text()).toContain('渋滞あり')
    expect(w.find('[data-testid="report-driver-alternation"]').text()).not.toContain('音声報告あり')
    const audio = w.findComponent({ name: 'TenkoReportAudio' })
    expect([audio.props('kind'), audio.props('scope')]).toEqual(['driver_alternation', 'tenko-monitor'])
    w.unmount()
  })

  it('★ 運行報告の音声に点呼の日付 (日本時間。開始、無ければ作成の時刻から) を渡す', async () => {
    const report = {
      ...BASE, report_submitted_at: '2026-12-13T09:00:00Z', report_no_report: false,
      report_vehicle_road_status: '音声報告あり', report_vehicle_road_audio_url: 'r2://x/a.webm',
      report_driver_alternation: '音声報告あり', report_driver_alternation_audio_url: 'r2://x/b.webm',
    }
    // UTC 12-13 15:30 = 日本時間 12-14 00:30 (UTC の日付にしない)
    const w = await mountSuspended(TenkoSessionFacts, {
      props: { session: { ...report, started_at: '2026-12-13T15:30:00Z', created_at: '2026-12-12T00:00:00Z' } as any, withReport: true },
    })
    expect(w.findAllComponents({ name: 'TenkoReportAudio' }).map(a => a.props('tenkoDate'))).toEqual(['2026-12-14', '2026-12-14'])
    w.unmount()

    const w2 = await mountSuspended(TenkoSessionFacts, {
      props: { session: { ...report, started_at: null, created_at: '2026-12-12T23:00:00Z' } as any, withReport: true },
    })
    expect(w2.findComponent({ name: 'TenkoReportAudio' }).props('tenkoDate')).toBe('2026-12-13')
    w2.unmount()
  })

  it('運行報告の項目が空なら行を出さない', async () => {
    const w = await mountSuspended(TenkoSessionFacts, {
      props: { session: { ...BASE, report_submitted_at: '2026-12-13T09:00:00Z', report_no_report: false, report_vehicle_road_status: null, report_driver_alternation: null } as any, withReport: true },
    })
    expect(w.find('[data-testid="detail-report"]').text()).toBe('運行報告')
    w.unmount()
  })

  it('★ 点呼が変わったら引き直し、前の点呼の遅れた応答 (成功・失敗とも) で上書きしない', async () => {
    const first = deferred<any>()
    const second = deferred<any>()
    findTenkoRecordForSessionMock.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const w = await mountSuspended(TenkoSessionFacts, { props: { session: BASE as any } })
    await w.setProps({ session: { ...BASE, id: 's-2' } as any })
    second.resolve({ id: 'r-2', session_id: 's-2', instruction: '二件目' })
    await flush()
    first.resolve({ id: 'r-1', session_id: 's-1', instruction: '一件目' })
    await flush()
    expect(w.find('[data-testid="detail-instruction"]').text()).toContain('二件目')

    const third = deferred<any>()
    const fourth = deferred<any>()
    findTenkoRecordForSessionMock.mockReturnValueOnce(third.promise).mockReturnValueOnce(fourth.promise)
    await w.setProps({ session: { ...BASE, id: 's-3' } as any })
    await w.setProps({ session: { ...BASE, id: 's-4' } as any })
    fourth.resolve({ id: 'r-4', session_id: 's-4', instruction: '' })
    await flush()
    third.reject(new Error('403'))
    await flush()
    // 空の指示事項は「なし」。遅れた失敗で「取得できませんでした」にしない
    expect(w.find('[data-testid="detail-instruction"]').text()).toBe('指示事項なし')
    w.unmount()
  })
})
