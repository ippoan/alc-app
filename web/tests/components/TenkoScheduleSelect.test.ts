import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import TenkoScheduleSelect from '~/components/TenkoScheduleSelect.vue'
import { noPendingSchedule } from '~/utils/employee-lookup-messages'
import type { TenkoSchedule, TenkoSession } from '~/types'

function makeSchedule(overrides?: Partial<TenkoSchedule>): TenkoSchedule {
  return {
    id: 'sched-1',
    tenant_id: 't-1',
    employee_id: 'emp-1',
    tenko_type: 'pre_operation',
    responsible_manager_name: '管理者',
    scheduled_at: '2026-03-31T08:00:00Z',
    instruction: null,
    consumed: false,
    consumed_by_session_id: null,
    overdue_notified_at: null,
    created_at: '2026-03-31T00:00:00Z',
    updated_at: '2026-03-31T00:00:00Z',
    ...overrides,
  }
}

function makeSession(overrides?: Partial<TenkoSession>): TenkoSession {
  return {
    id: 'sess-1',
    tenant_id: 't-1',
    employee_id: 'emp-1',
    schedule_id: null,
    tenko_type: 'pre_operation',
    status: 'medical_pending',
    identity_verified_at: null,
    identity_face_photo_url: null,
    measurement_id: null,
    alcohol_result: null,
    alcohol_value: null,
    alcohol_tested_at: null,
    alcohol_face_photo_url: null,
    temperature: null,
    systolic: null,
    diastolic: null,
    pulse: null,
    medical_measured_at: null,
    medical_manual_input: null,
    instruction_confirmed_at: null,
    report_vehicle_road_status: null,
    report_driver_alternation: null,
    report_no_report: null,
    report_submitted_at: null,
    location: null,
    responsible_manager_name: null,
    cancel_reason: null,
    interrupted_at: null,
    resumed_at: null,
    resume_reason: null,
    resumed_by_user_id: null,
    self_declaration: null,
    safety_judgment: null,
    daily_inspection: null,
    carrying_items_checked: null,
    started_at: null,
    completed_at: null,
    created_at: '2026-03-31T00:00:00Z',
    updated_at: '2026-03-31T00:00:00Z',
    ...overrides,
  }
}

// 業務後は予定が無くても進められる導線 (Refs ippoan/alc-app#322)
describe('TenkoScheduleSelect', () => {
  it('予定を選ぶと select が発火する (従来どおり)', async () => {
    const sched = makeSchedule()
    const wrapper = await mountSuspended(TenkoScheduleSelect, {
      props: { schedules: [sched], employeeName: '田中' },
    })

    const btn = wrapper.findAll('button').find(b => b.text().includes('管理者'))
    await btn!.trigger('click')
    expect(wrapper.emitted('select')![0]).toEqual([sched])

    wrapper.unmount()
  })

  it('予定 0 件 → noPendingSchedule() の文言を出す', async () => {
    const wrapper = await mountSuspended(TenkoScheduleSelect, {
      props: { schedules: [], employeeName: '田中' },
    })

    expect(wrapper.text()).toContain(noPendingSchedule())

    wrapper.unmount()
  })

  it('★ 本番の端末には「予定なしで業務後として進む」が無い (予定が無ければ点呼を始めない。Refs yhonda-ohishi-alc/alc-app#676)', async () => {
    for (const schedules of [[], [makeSchedule({ tenko_type: 'pre_operation' })]]) {
      const wrapper = await mountSuspended(TenkoScheduleSelect, { props: { schedules, employeeName: '田中' } })
      expect(wrapper.find('[data-testid="no-schedule-post-operation"]').exists()).toBe(false)
      expect(wrapper.text()).not.toContain('予定なしで業務後として進む')
      expect(wrapper.findAll('button').some(b => b.text().includes('予定なし'))).toBe(false)
      wrapper.unmount()
    }
  })

  it('開発用の端末だけ「予定なしで業務前として進む」が出て、押すと no-schedule に業務前が付く', async () => {
    const prod = await mountSuspended(TenkoScheduleSelect, { props: { schedules: [], employeeName: '田中' } })
    expect(prod.find('[data-testid="no-schedule-pre-operation"]').exists()).toBe(false)
    prod.unmount()
    const dev = await mountSuspended(TenkoScheduleSelect, { props: { schedules: [], employeeName: '田中', devDevice: true } })
    await dev.find('[data-testid="no-schedule-pre-operation"]').trigger('click')
    expect(dev.emitted('no-schedule')).toEqual([['pre_operation']])
    dev.unmount()
  })

  it('★ 予定 0 件の本番の端末は案内だけを出し、押せる導線が無い (Refs yhonda-ohishi-alc/alc-app#676)', async () => {
    const wrapper = await mountSuspended(TenkoScheduleSelect, {
      props: { schedules: [], employeeName: '田中' },
    })

    expect(wrapper.text()).toContain('自動点呼の予定がありません。運行管理者に予定を入れてもらってください')
    expect(wrapper.findAll('button')).toHaveLength(0)

    wrapper.unmount()
  })
  // --- 途中で止まった点呼の再開 (Refs ippoan/alc-app#343) ---

  it('resumableSessions を渡さなければ再開の導線は出ない (既定は今までどおり)', async () => {
    const wrapper = await mountSuspended(TenkoScheduleSelect, {
      props: { schedules: [makeSchedule()], employeeName: '田中' },
    })

    expect(wrapper.find('[data-testid="resume-session"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('続きから再開')

    wrapper.unmount()
  })

  it('★ 何がどこまで済んでいるかを出す (種別 / 状態 / 開始時刻)', async () => {
    const stuck = makeSession({ status: 'medical_pending', started_at: '2026-03-31T13:52:00Z' })
    const wrapper = await mountSuspended(TenkoScheduleSelect, {
      props: { schedules: [], employeeName: '田中', resumableSessions: [stuck] },
    })

    const btn = wrapper.find('[data-testid="resume-session"]')
    expect(btn.exists()).toBe(true)
    expect(btn.text()).toContain('業務前')
    expect(btn.text()).toContain('医療測定待ち')
    expect(btn.text()).toContain('開始')
    // 「再開できます」だけで済ませない — 時刻まで見せる
    expect(btn.text()).toMatch(/開始 .*\d/)

    wrapper.unmount()
  })

  it('started_at が無い行は「開始時刻 不明」と正直に出す', async () => {
    const wrapper = await mountSuspended(TenkoScheduleSelect, {
      props: { schedules: [], employeeName: '田中', resumableSessions: [makeSession({ started_at: null })] },
    })

    expect(wrapper.find('[data-testid="resume-session"]').text()).toContain('開始時刻 不明')

    wrapper.unmount()
  })

  it('押すと resume が そのセッションで発火する', async () => {
    const stuck = makeSession({ id: 'sess-stuck' })
    const wrapper = await mountSuspended(TenkoScheduleSelect, {
      props: { schedules: [], employeeName: '田中', resumableSessions: [stuck] },
    })

    await wrapper.find('[data-testid="resume-session"]').trigger('click')
    expect(wrapper.emitted('resume')![0]).toEqual([stuck])

    wrapper.unmount()
  })

  // --- 管理者が再開済みの点呼も出す (業務前 十三。self-resume は受ける) ---

  it('★ 管理者が再開済み (resumed_at あり) の行も「続きから再開」を描き、押せば resume が発火する', async () => {
    const managerResumed = makeSession({ id: 'resumed', resumed_at: '2026-03-31T23:05:00Z', status: 'daily_inspection_pending' })
    const wrapper = await mountSuspended(TenkoScheduleSelect, {
      props: { schedules: [], employeeName: '田中', resumableSessions: [managerResumed] },
    })

    const buttons = wrapper.findAll('[data-testid="resume-session"]')
    expect(buttons).toHaveLength(1)
    expect(wrapper.text()).toContain('指静脈で本人確認')
    await buttons[0]!.trigger('click')
    expect(wrapper.emitted('resume')![0]).toEqual([managerResumed])

    wrapper.unmount()
  })

  it('再開済みと未再開が混ざっていれば両方出る', async () => {
    const wrapper = await mountSuspended(TenkoScheduleSelect, {
      props: {
        schedules: [],
        employeeName: '田中',
        resumableSessions: [makeSession({ id: 'resumed', resumed_at: '2026-03-31T23:05:00Z' }), makeSession({ id: 'fresh' })],
      },
    })

    expect(wrapper.findAll('[data-testid="resume-session"]')).toHaveLength(2)

    wrapper.unmount()
  })

  it('再開の候補があっても、予定一覧はそのまま出る', async () => {
    const wrapper = await mountSuspended(TenkoScheduleSelect, {
      props: {
        schedules: [makeSchedule()],
        employeeName: '田中',
        resumableSessions: [makeSession({ status: 'carrying_items_pending' })],
      },
    })

    expect(wrapper.text()).toContain('管理者')
    expect(wrapper.text()).toContain('携行品確認待ち')
    expect(wrapper.find('[data-testid="no-schedule-post-operation"]').exists()).toBe(false)

    wrapper.unmount()
  })

  it('★ 再開待ちの中断中の点呼は「中断中 (運行管理者の再開待ち)」として押せない形で出す (Refs yhonda-ohishi-alc/alc-app#676)', async () => {
    const held = makeSession({ id: 'sess-held', status: 'interrupted', started_at: '2026-03-31T22:52:00Z' })
    const w = await mountSuspended(TenkoScheduleSelect, {
      props: { schedules: [], employeeName: '田中', interruptedSessions: [held] },
    })
    const row = w.find('[data-testid="interrupted-session"]')
    expect(row.exists()).toBe(true)
    expect(row.element.tagName).toBe('DIV')
    expect(row.attributes('aria-disabled')).toBe('true')
    expect(row.text()).toContain('中断中 (運行管理者の再開待ち)')
    expect(row.text()).toContain('中断')
    expect(w.text()).toContain('田中 さんの中断中の点呼')
    await row.trigger('click')
    expect(w.emitted('resume')).toBeUndefined()
    expect(w.emitted('select')).toBeUndefined()
    // 「続きから再開」には出さない
    expect(w.find('[data-testid="resume-session"]').exists()).toBe(false)
  })

  it('interruptedSessions を渡さなければ中断中の欄は出ない (既定は今までどおり)', async () => {
    const w = await mountSuspended(TenkoScheduleSelect, { props: { schedules: [], employeeName: '田中' } })
    expect(w.find('[data-testid="interrupted-session"]').exists()).toBe(false)
    expect(w.text()).not.toContain('中断中の点呼')
  })
})
