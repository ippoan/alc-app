import { describe, it, expect, vi, afterEach } from 'vitest'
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
    // 押せるのは「戻る」だけ (点呼を始める導線は無い)
    const buttons = wrapper.findAll('button')
    expect(buttons).toHaveLength(1)
    expect(buttons[0]!.attributes('data-testid')).toBe('no-schedule-back')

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

// 予定が無いと先に進めないので、戻るボタンと 10 秒で最初の画面へ (ユーザー決定 2026-12-16。Refs yhonda-ohishi-alc/alc-app#676)
describe('TenkoScheduleSelect — 選べるものが無いときの「戻る」と 10 秒の秒読み', () => {
  afterEach(() => vi.useRealTimers())

  const back = (w: Awaited<ReturnType<typeof mountSuspended>>) => w.find('[data-testid="no-schedule-back"]')
  const countdown = (w: Awaited<ReturnType<typeof mountSuspended>>) => w.find('[data-testid="no-schedule-back-countdown"]')

  it('予定 0 件・続けられる点呼 0 件なら「戻る」と秒読みを出し、押すと back', async () => {
    const w = await mountSuspended(TenkoScheduleSelect, { props: { schedules: [], employeeName: '田中' } })
    expect(back(w).exists()).toBe(true)
    expect(countdown(w).text()).toBe('10 秒で最初の画面に戻ります (残り 10 秒)')
    await back(w).trigger('click')
    expect(w.emitted('back')).toHaveLength(1)
    // 押したら秒読みは止まる (二重に戻らない)
    expect(back(w).exists()).toBe(false)
    w.unmount()
  })

  it('★ 10 秒たつと back を 1 回だけ発火する', async () => {
    vi.useFakeTimers()
    const w = await mountSuspended(TenkoScheduleSelect, { props: { schedules: [], employeeName: '田中' } })
    await vi.advanceTimersByTimeAsync(3000)
    expect(countdown(w).text()).toContain('残り 7 秒')
    expect(w.emitted('back')).toBeUndefined()
    await vi.advanceTimersByTimeAsync(7000)
    expect(w.emitted('back')).toHaveLength(1)
    expect(back(w).exists()).toBe(false)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(w.emitted('back')).toHaveLength(1)
    w.unmount()
  })

  it('中断中 (再開待ち) だけのときも選べないので出す', async () => {
    const w = await mountSuspended(TenkoScheduleSelect, {
      props: { schedules: [], employeeName: '田中', interruptedSessions: [makeSession({ status: 'interrupted' })] },
    })
    expect(back(w).exists()).toBe(true)
    w.unmount()
  })

  it('開発用の端末でも出す (開発用のボタンと並ぶ)', async () => {
    const w = await mountSuspended(TenkoScheduleSelect, { props: { schedules: [], employeeName: '田中', devDevice: true } })
    expect(w.find('[data-testid="no-schedule-pre-operation"]').exists()).toBe(true)
    expect(back(w).exists()).toBe(true)
    w.unmount()
  })

  it('予定があれば出さない', async () => {
    const w = await mountSuspended(TenkoScheduleSelect, { props: { schedules: [makeSchedule()], employeeName: '田中' } })
    expect(back(w).exists()).toBe(false)
    expect(countdown(w).exists()).toBe(false)
    w.unmount()
  })

  it('続けられる点呼があれば出さない', async () => {
    const w = await mountSuspended(TenkoScheduleSelect, {
      props: { schedules: [], employeeName: '田中', resumableSessions: [makeSession()] },
    })
    expect(back(w).exists()).toBe(false)
    w.unmount()
  })

  it('★ 予定が入って選べるようになったら秒読みを止め、back は出ない', async () => {
    vi.useFakeTimers()
    const w = await mountSuspended(TenkoScheduleSelect, { props: { schedules: [], employeeName: '田中' } })
    await vi.advanceTimersByTimeAsync(5000)
    await w.setProps({ schedules: [makeSchedule()] })
    expect(back(w).exists()).toBe(false)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(w.emitted('back')).toBeUndefined()
    w.unmount()
  })

  it('画面を離れたら止める', async () => {
    vi.useFakeTimers()
    const w = await mountSuspended(TenkoScheduleSelect, { props: { schedules: [], employeeName: '田中' } })
    const emitted = w.emitted()
    w.unmount()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(emitted.back).toBeUndefined()
  })
})
