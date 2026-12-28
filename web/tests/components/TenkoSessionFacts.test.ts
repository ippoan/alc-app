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
  temperature: null, systolic: null, diastolic: null, pulse: null, medical_measured_at: null, medical_manual_input: null,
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

  it('車両番号は全角・半角の空白を詰めて出す (保存値はそのまま)', async () => {
    const session = { ...BASE, vehicle_number: '　長崎　１００ か　３７２８', vehicle_number_source: 'carins' }
    const w = await mountSuspended(TenkoSessionFacts, { props: { session: session as any } })
    await flush()
    expect(w.find('[data-testid="detail-vehicle-number"]').text()).toContain('車両番号: 長崎１００か３７２８')
    expect(session.vehicle_number).toBe('　長崎　１００ か　３７２８')
    w.unmount()
  })

  it('項目の無い点呼は健康状態 (未測定・未申告・未実施) と指示事項の節だけ (記録が無ければ「なし」)。既定の鍵は tenko-monitor', async () => {
    const pending = deferred<any>()
    findTenkoRecordForSessionMock.mockReturnValueOnce(pending.promise)
    const w = await mountSuspended(TenkoSessionFacts, { props: { session: BASE as any } })
    expect(w.find('[data-testid="detail-instruction"]').text()).toContain('読み込み中…')
    pending.resolve(null)
    await flush()
    expect(w.find('[data-testid="detail-instruction"]').text()).toBe('指示事項なし')
    expect(findTenkoRecordForSessionMock).toHaveBeenCalledWith(expect.objectContaining({ id: 's-1' }), 'tenko-monitor')
    const health = w.find('[data-testid="detail-health"]').text()
    expect(health).toContain('体温: 未測定')
    expect(health).toContain('血圧: 未測定')
    expect(health).toContain('脈拍: 未測定')
    expect(w.find('[data-testid="detail-self-declaration"]').text()).toBe('自己申告:未申告')
    expect(w.find('[data-testid="detail-daily-inspection"]').text()).toBe('日常点検:未実施')
    for (const id of ['detail-vehicle-number', 'detail-medical-measured-at', 'detail-safety-judgment',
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

  it('★ 遠隔点呼で始めた業務前は、記録がまだ無くても点呼に写した指示事項を出す。記録があれば記録の文 (Refs ippoan/alc-app#1317)', async () => {
    findTenkoRecordForSessionMock.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'r-9', session_id: 's-9', instruction: '記録の文' })
    const w = await mountSuspended(TenkoSessionFacts, { props: { session: { ...BASE, instruction: '点呼の文' } as any } })
    await flush()
    expect(w.find('[data-testid="detail-instruction"]').text()).toBe('指示事項点呼の文')
    await w.setProps({ session: { ...BASE, id: 's-9', instruction: '点呼の文' } as any })
    await flush()
    expect(w.find('[data-testid="detail-instruction"]').text()).toBe('指示事項記録の文')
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

  describe('健康状態', () => {
    const ALL_OK = { brakes: 'ok', tires: 'ok', lights: 'ok', steering: 'ok', wipers: 'ok', mirrors: 'ok', horn: 'ok', seatbelts: 'ng' }

    it('全部ある: 測定値・測定時刻・自己申告・日常点検を枠の中に 1 回だけ出す', async () => {
      const w = await mountSuspended(TenkoSessionFacts, {
        props: {
          session: {
            ...BASE, temperature: 36.45, systolic: 128, diastolic: 82, pulse: 71,
            medical_measured_at: '2026-12-13T00:03:00Z', medical_manual_input: false,
            self_declaration: { illness: false, fatigue: true, sleep_deprivation: false, declared_at: '2026-12-13T00:04:00Z' },
            daily_inspection: ALL_OK,
          } as any,
        },
      })
      const health = w.find('[data-testid="detail-health"]')
      expect(health.text()).toContain('体温: 36.5℃')
      expect(health.text()).toContain('血圧: 128/82 mmHg')
      expect(health.text()).toContain('脈拍: 71 回/分')
      expect(w.find('[data-testid="detail-medical-measured-at"]').text()).toContain('測定時刻:')
      expect(w.find('[data-testid="detail-medical-measured-at"]').text()).not.toContain('手入力')
      expect(health.find('[data-testid="detail-self-declaration"]').text()).toContain('疲労: あり')
      expect(health.find('[data-testid="detail-self-declaration"]').text()).toContain('疾病: なし')
      expect(health.find('[data-testid="detail-daily-inspection"]').text()).toContain('ブレーキ: OK')
      expect(health.find('[data-testid="detail-daily-inspection"]').text()).toContain('シートベルト: NG')
      expect(w.findAll('[data-testid="detail-self-declaration"]')).toHaveLength(1)
      expect(w.findAll('[data-testid="detail-daily-inspection"]')).toHaveLength(1)
      w.unmount()
    })

    it('体温だけある: 血圧・脈拍は未測定、自己申告は未申告、日常点検は未実施', async () => {
      const w = await mountSuspended(TenkoSessionFacts, {
        props: { session: { ...BASE, status: 'cancelled', temperature: 37.8, systolic: 120, diastolic: null } as any },
      })
      const health = w.find('[data-testid="detail-health"]').text()
      expect(health).toContain('体温: 37.8℃')
      expect(health).toContain('血圧: 未測定')
      expect(health).toContain('脈拍: 未測定')
      expect(w.find('[data-testid="detail-medical-measured-at"]').exists()).toBe(false)
      expect(w.find('[data-testid="detail-self-declaration"]').text()).toBe('自己申告:未申告')
      expect(w.find('[data-testid="detail-daily-inspection"]').text()).toBe('日常点検:未実施')
      w.unmount()
    })

    it('業務後点呼: 自己申告・日常点検は対象外と出す', async () => {
      const w = await mountSuspended(TenkoSessionFacts, {
        props: { session: { ...BASE, tenko_type: 'post_operation', temperature: 36, systolic: 118, diastolic: 76, pulse: 64 } as any },
      })
      const health = w.find('[data-testid="detail-health"]').text()
      expect(health).toContain('体温: 36.0℃')
      expect(health).toContain('血圧: 118/76 mmHg')
      expect(w.find('[data-testid="detail-self-declaration"]').text()).toBe('自己申告:(業務後点呼は対象外)')
      expect(w.find('[data-testid="detail-daily-inspection"]').text()).toBe('日常点検:(業務後点呼は対象外)')
      w.unmount()
    })

    it('手入力の測定値は測定時刻に「(手入力)」を添える', async () => {
      const w = await mountSuspended(TenkoSessionFacts, {
        props: { session: { ...BASE, temperature: 36.2, medical_measured_at: '2026-12-13T00:03:00Z', medical_manual_input: true } as any },
      })
      expect(w.find('[data-testid="detail-medical-measured-at"]').text()).toContain('(手入力)')
      w.unmount()
    })

    it('★ 血圧の測り方: 測定台の事前測定 (時刻が体温と違う) / 点呼時 (null・同じ時刻) / 欄が無ければ出さない', async () => {
      const bp = { ...BASE, temperature: 36.4, systolic: 130, diastolic: 85, medical_measured_at: '2026-12-13T00:05:00Z' }
      const source = async (extra: Record<string, unknown>) => {
        const w = await mountSuspended(TenkoSessionFacts, { props: { session: { ...bp, ...extra } as any } })
        const el = w.find('[data-testid="detail-bp-source"]')
        const text = el.exists() ? el.text() : null
        w.unmount()
        return text
      }
      // UTC 12-12 22:10 = 日本時間 12-13 07:10
      expect(await source({ bp_measured_at: '2026-12-12T22:10:00Z' })).toBe('測定台で事前測定 12/13 07:10')
      expect(await source({ bp_measured_at: null })).toBe('点呼時に測定')
      expect(await source({ bp_measured_at: '2026-12-13T00:05:00Z' })).toBe('点呼時に測定')
      expect(await source({})).toBeNull()
      // 血圧が無ければ測り方も出さない
      expect(await source({ systolic: null, bp_measured_at: null })).toBeNull()
    })
  })
})

describe('TenkoSessionFacts — 中断で終了 (Refs yhonda-ohishi-alc/alc-app#676)', () => {
  beforeEach(() => {
    findTenkoRecordForSessionMock.mockReset()
    findTenkoRecordForSessionMock.mockResolvedValue(null)
  })

  const interrupted = { ...BASE, status: 'interrupted', completed_at: null, interrupted_at: '2026-12-13T00:05:00Z' }

  it('運行管理者が終えた中断は、終了日時・終えた運行管理者・理由を中断情報に出す', async () => {
    const w = await mountSuspended(TenkoSessionFacts, {
      props: { session: { ...interrupted, interrupt_closed_at: '2026-12-13T01:00:00Z', interrupt_closed_by_name: '運行 次郎', interrupt_close_reason: '乗務せず帰宅' } as any },
    })
    await flush()
    const closed = w.find('[data-testid="detail-interrupt-closed"]').text()
    expect(closed).toContain('中断の終了日時:')
    expect(closed).toContain('中断を終えた運行管理者: 運行 次郎')
    // 中断した段が無ければ出さない
    expect(w.find('[data-testid="detail-interrupted-stage"]').exists()).toBe(false)
    expect(closed).toContain('終了の理由: 乗務せず帰宅')
    w.unmount()
  })

  it('氏名・理由が無ければその行を出さない (③ 中止で自動で終えたとき)。終えていなければ節ごと出さない', async () => {
    const w = await mountSuspended(TenkoSessionFacts, {
      props: { session: { ...interrupted, interrupt_closed_at: '2026-12-13T01:00:00Z', interrupt_closed_by_name: null, interrupt_close_reason: null } as any },
    })
    await flush()
    const closed = w.find('[data-testid="detail-interrupt-closed"]').text()
    expect(closed).toContain('中断の終了日時:')
    expect(closed).not.toContain('中断を終えた運行管理者')
    expect(closed).not.toContain('終了の理由')
    w.unmount()

    const open = await mountSuspended(TenkoSessionFacts, { props: { session: interrupted as any } })
    await flush()
    expect(open.find('[data-testid="detail-interrupted"]').exists()).toBe(true)
    expect(open.find('[data-testid="detail-interrupt-closed"]').exists()).toBe(false)
    open.unmount()
  })

  it('中断した段を段の表示名で中断情報に出す', async () => {
    const w = await mountSuspended(TenkoSessionFacts, { props: { session: { ...interrupted, interrupted_stage: 'medical_pending' } as any } })
    await flush()
    expect(w.find('[data-testid="detail-interrupted-stage"]').text()).toBe('中断した段: 体温・血圧の測定')
    w.unmount()
  })
})
