// 期限超過スケジュールの表から予定を消す (Refs ippoan/alc-app#785)。
// 予定管理と同じ deleteSchedule (運行管理者席の鍵で送る口) を使い、消したら表を読み直す。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'

const overdue = {
  id: 's1',
  tenant_id: 't1',
  employee_id: 'e1',
  tenko_type: 'pre_operation',
  responsible_manager_name: '管理者A',
  scheduled_at: '2026-07-15T08:00:00Z',
  instruction: null,
  consumed: false,
  consumed_by_session_id: null,
  overdue_notified_at: null,
  created_at: '2026-07-01T00:00:00Z',
  updated_at: '2026-07-01T00:00:00Z',
}

const dash = (schedules: unknown[]) => ({
  pending_schedules: 0, active_sessions: 0, interrupted_sessions: 0,
  completed_today: 0, cancelled_today: 0, overdue_schedules: schedules,
})

const m = vi.hoisted(() => ({
  getEmployees: vi.fn(),
  getTenkoDashboard: vi.fn(),
  deleteSchedule: vi.fn(),
}))

vi.mock('~/utils/api', async (orig) => ({ ...(await orig<object>()), ...m }))

const flush = () => new Promise(resolve => setTimeout(resolve, 0))

async function mountWithOverdue() {
  const { default: C } = await import('~/components/TenkoDashboardSummary.vue')
  const w = await mountSuspended(C)
  await flush()
  return w
}

describe('TenkoDashboardSummary 期限超過の予定の削除', () => {
  let confirmSpy: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.clearAllMocks()
    m.getEmployees.mockResolvedValue([{ id: 'e1', name: '山田' }])
    m.getTenkoDashboard.mockResolvedValue(dash([overdue]))
    m.deleteSchedule.mockResolvedValue(undefined)
    confirmSpy = vi.fn(() => true)
    vi.stubGlobal('confirm', confirmSpy)
  })

  afterEach(() => vi.unstubAllGlobals())

  it('確認でやめたら消さない', async () => {
    confirmSpy.mockReturnValue(false)
    const w = await mountWithOverdue()
    await w.get('[data-testid="overdue-delete"]').trigger('click')
    await flush()
    expect(confirmSpy).toHaveBeenCalledWith(expect.stringContaining('山田'))
    expect(m.deleteSchedule).not.toHaveBeenCalled()
    expect(m.getTenkoDashboard).toHaveBeenCalledTimes(1)
    w.unmount()
  })

  it('確認で OK なら消して表を読み直す', async () => {
    const w = await mountWithOverdue()
    m.getTenkoDashboard.mockResolvedValue(dash([]))
    await w.get('[data-testid="overdue-delete"]').trigger('click')
    await flush()
    expect(m.deleteSchedule).toHaveBeenCalledWith('s1')
    expect(m.getTenkoDashboard).toHaveBeenCalledTimes(2)
    expect(w.find('[data-testid="overdue-delete"]').exists()).toBe(false)
    w.unmount()
  })

  it('削除中は「削除中...」で押せない', async () => {
    let resolve!: () => void
    m.deleteSchedule.mockImplementation(() => new Promise<void>((r) => { resolve = r }))
    const w = await mountWithOverdue()
    const btn = w.get('[data-testid="overdue-delete"]')
    await btn.trigger('click')
    await w.vm.$nextTick()
    expect(btn.text()).toBe('削除中...')
    expect(btn.attributes('disabled')).toBeDefined()
    resolve()
    await flush()
    w.unmount()
  })

  it('消せなかったら理由を出す', async () => {
    m.deleteSchedule.mockRejectedValue(new Error('この席の端末を確認できませんでした'))
    const w = await mountWithOverdue()
    await w.get('[data-testid="overdue-delete"]').trigger('click')
    await flush()
    expect(w.text()).toContain('この席の端末を確認できませんでした')
    expect(w.get('[data-testid="overdue-delete"]').text()).toBe('削除')
    w.unmount()
  })

  it('Error でない失敗は「削除エラー」', async () => {
    m.deleteSchedule.mockRejectedValue('x')
    const w = await mountWithOverdue()
    await w.get('[data-testid="overdue-delete"]').trigger('click')
    await flush()
    expect(w.text()).toContain('削除エラー')
    w.unmount()
  })

  it('ダッシュボードが取れなければ理由を出す (Error でなければ「取得エラー」)', async () => {
    m.getTenkoDashboard.mockRejectedValueOnce(new Error('通信エラー'))
    const w = await mountWithOverdue()
    expect(w.text()).toContain('通信エラー')
    w.unmount()
    m.getTenkoDashboard.mockRejectedValueOnce('x')
    const w2 = await mountWithOverdue()
    expect(w2.text()).toContain('取得エラー')
    w2.unmount()
  })

  it('一覧に無い乗務員は id の頭 8 文字で出す', async () => {
    m.getTenkoDashboard.mockResolvedValue(dash([{ ...overdue, employee_id: 'abcdef0123456789' }]))
    const w = await mountWithOverdue()
    expect(w.text()).toContain('abcdef01')
    w.unmount()
  })
})
