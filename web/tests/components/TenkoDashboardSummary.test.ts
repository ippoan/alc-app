// 期限超過スケジュールの表から予定を片付ける (Refs ippoan/alc-app#785)。
// まだ始めていない予定は予定管理と同じ deleteSchedule、点呼を始めた予定は削除できない
// (worker が 404) ので cancelTenkoSession でその点呼を取り消す。どちらも運行管理者席の鍵で送り、
// 済んだら表を読み直す。失敗は押した表のすぐ上に出す (一番上は取得の失敗用)。
import { SESSION_INTERRUPTED_MESSAGE } from '~/utils/api'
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
  pending_schedules: 0, active_sessions: 0, interrupted_sessions: 0, interrupt_closed_today: 0,
  completed_today: 0, cancelled_today: 0, overdue_schedules: schedules,
})

const m = vi.hoisted(() => ({
  getEmployees: vi.fn(),
  getTenkoDashboard: vi.fn(),
  deleteSchedule: vi.fn(),
  cancelTenkoSession: vi.fn(),
  getTenkoSession: vi.fn(),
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
    expect(w.get('[data-testid="overdue-error"]').text()).toBe('この席の端末を確認できませんでした')
    expect(w.get('[data-testid="overdue-delete"]').text()).toBe('削除')
    w.unmount()
  })

  it('Error でない失敗は「削除エラー」', async () => {
    m.deleteSchedule.mockRejectedValue('x')
    const w = await mountWithOverdue()
    await w.get('[data-testid="overdue-delete"]').trigger('click')
    await flush()
    expect(w.get('[data-testid="overdue-error"]').text()).toBe('削除エラー')
    w.unmount()
  })

  it('ダッシュボードが取れなければ理由を出す (Error でなければ「取得エラー」)', async () => {
    m.getTenkoDashboard.mockRejectedValueOnce(new Error('通信エラー'))
    const w = await mountWithOverdue()
    expect(w.text()).toContain('通信エラー')
    expect(w.find('[data-testid="overdue-error"]').exists()).toBe(false)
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

describe('TenkoDashboardSummary 期限超過の始めた予定は点呼を取り消す', () => {
  const started = { ...overdue, consumed: true, consumed_by_session_id: 'sess-1' }
  let confirmSpy: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.clearAllMocks()
    m.getEmployees.mockResolvedValue([{ id: 'e1', name: '山田' }])
    m.getTenkoDashboard.mockResolvedValue(dash([started]))
    m.cancelTenkoSession.mockResolvedValue({})
    m.getTenkoSession.mockResolvedValue({ id: 'sess-1', status: 'judgment_pending' })
    confirmSpy = vi.fn(() => true)
    vi.stubGlobal('confirm', confirmSpy)
  })

  afterEach(() => vi.unstubAllGlobals())

  it('ボタンは「取消」', async () => {
    const w = await mountWithOverdue()
    expect(w.get('[data-testid="overdue-delete"]').text()).toBe('取消')
    w.unmount()
  })

  it('確認でやめたら取り消さない', async () => {
    confirmSpy.mockReturnValue(false)
    const w = await mountWithOverdue()
    await w.get('[data-testid="overdue-delete"]').trigger('click')
    await flush()
    expect(confirmSpy).toHaveBeenCalledWith(expect.stringMatching(/^この点呼を取り消しますか？\n山田 /))
    expect(m.cancelTenkoSession).not.toHaveBeenCalled()
    expect(m.deleteSchedule).not.toHaveBeenCalled()
    expect(m.getTenkoDashboard).toHaveBeenCalledTimes(1)
    w.unmount()
  })

  it('確認で OK なら点呼を取り消して表を読み直す (予定は消さない)', async () => {
    const w = await mountWithOverdue()
    m.getTenkoDashboard.mockResolvedValue(dash([]))
    await w.get('[data-testid="overdue-delete"]').trigger('click')
    await flush()
    expect(m.cancelTenkoSession).toHaveBeenCalledWith('sess-1', { reason: '期限超過のため取消' }, 'tenko-monitor')
    expect(m.deleteSchedule).not.toHaveBeenCalled()
    expect(m.getTenkoDashboard).toHaveBeenCalledTimes(2)
    expect(w.find('[data-testid="overdue-delete"]').exists()).toBe(false)
    w.unmount()
  })

  it('取消中は「取消中...」で押せない', async () => {
    let resolve!: () => void
    m.cancelTenkoSession.mockImplementation(() => new Promise<void>((r) => { resolve = r }))
    const w = await mountWithOverdue()
    const btn = w.get('[data-testid="overdue-delete"]')
    await btn.trigger('click')
    await w.vm.$nextTick()
    expect(btn.text()).toBe('取消中...')
    expect(btn.attributes('disabled')).toBeDefined()
    resolve()
    await flush()
    w.unmount()
  })

  it('取り消せなかったら理由を表のすぐ上に出し、一番上には出さない', async () => {
    m.cancelTenkoSession.mockRejectedValue(new Error('この点呼は既に終わっています'))
    const w = await mountWithOverdue()
    await w.get('[data-testid="overdue-delete"]').trigger('click')
    await flush()
    expect(w.get('[data-testid="overdue-error"]').text()).toBe('この点呼は既に終わっています')
    expect(w.findAll('.bg-red-50.text-red-700')).toHaveLength(0)
    expect(w.get('[data-testid="overdue-delete"]').text()).toBe('取消')
    w.unmount()
  })

  it('行き違いで中断された点呼の 409 session_interrupted は読める文言で出す (Refs yhonda-ohishi-alc/alc-app#676)', async () => {
    m.cancelTenkoSession.mockRejectedValue(new Error('API エラー (409): {"error":"session_interrupted"}'))
    const w = await mountWithOverdue()
    await w.get('[data-testid="overdue-delete"]').trigger('click')
    await flush()
    expect(w.get('[data-testid="overdue-error"]').text()).toBe(SESSION_INTERRUPTED_MESSAGE)
    w.unmount()
  })

  it('Error でない失敗は「取消エラー」、次に押したら前の失敗は消える', async () => {
    m.cancelTenkoSession.mockRejectedValueOnce('x')
    const w = await mountWithOverdue()
    await w.get('[data-testid="overdue-delete"]').trigger('click')
    await flush()
    expect(w.get('[data-testid="overdue-error"]').text()).toBe('取消エラー')
    await w.get('[data-testid="overdue-delete"]').trigger('click')
    await flush()
    expect(w.find('[data-testid="overdue-error"]').exists()).toBe(false)
    w.unmount()
  })

  it('始めた印があっても点呼の id が無ければ「削除」のまま', async () => {
    m.getTenkoDashboard.mockResolvedValue(dash([{ ...started, consumed_by_session_id: null }]))
    m.deleteSchedule.mockResolvedValue(undefined)
    const w = await mountWithOverdue()
    const btn = w.get('[data-testid="overdue-delete"]')
    expect(btn.text()).toBe('削除')
    await btn.trigger('click')
    await flush()
    expect(m.deleteSchedule).toHaveBeenCalledWith('s1')
    expect(m.cancelTenkoSession).not.toHaveBeenCalled()
    w.unmount()
  })
})

// 「中断中」(終わっていない中断) と「本日中断済み」(今日「中断で終了」した数) を分けて出す
describe('TenkoDashboardSummary 中断中と本日中断済み', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    m.getEmployees.mockResolvedValue([])
  })

  it('「中断中」の隣に「本日中断済み」のカードを出す', async () => {
    m.getTenkoDashboard.mockResolvedValue({ ...dash([]), interrupted_sessions: 1, interrupt_closed_today: 3 })
    const w = await mountWithOverdue()
    const labels = w.findAll('p.text-xs').map(p => p.text())
    expect(labels.indexOf('本日中断済み')).toBe(labels.indexOf('中断中') + 1)
    expect(w.find('[data-testid="tenko-interrupt-closed-today"]').text()).toBe('3')
    expect(w.text()).toContain('中断中1')
    w.unmount()
  })
})

// 期限超過の予定に、その予定を使っている点呼の今の状態を出す (Refs yhonda-ohishi-alc/alc-app#676)
describe('TenkoDashboardSummary 期限超過の予定の状態', () => {
  const started = { ...overdue, consumed: true, consumed_by_session_id: 'sess-1' }
  const state = (w: Awaited<ReturnType<typeof mountWithOverdue>>) => w.get('[data-testid="overdue-state"]')

  beforeEach(() => {
    vi.clearAllMocks()
    m.getEmployees.mockResolvedValue([{ id: 'e1', name: '山田' }])
  })

  it('始めていない予定は「未開始」で、点呼は取りに行かない', async () => {
    m.getTenkoDashboard.mockResolvedValue(dash([overdue]))
    const w = await mountWithOverdue()
    expect(state(w).text()).toBe('未開始')
    expect(state(w).classes()).toContain('text-red-800')
    expect(m.getTenkoSession).not.toHaveBeenCalled()
    w.unmount()
  })

  it('中断している点呼は段階の名前で出し、終わっていない中断 (中断中・再開済み) は橙 (Refs yhonda-ohishi-alc/alc-app#676)', async () => {
    const closed = { ...started, id: 's2', consumed_by_session_id: 'sess-2' }
    const judging = { ...started, id: 's3', consumed_by_session_id: 'sess-3' }
    const resumed = { ...started, id: 's4', consumed_by_session_id: 'sess-4' }
    m.getTenkoDashboard.mockResolvedValue(dash([started, closed, judging, resumed]))
    m.getTenkoSession.mockImplementation(async (id: string) => ({
      'sess-1': { id, status: 'interrupted', interrupt_closed_at: null },
      'sess-2': { id, status: 'interrupted', interrupt_closed_at: '2026-07-15T09:00:00Z' },
      'sess-3': { id, status: 'judgment_pending' },
      'sess-4': { id, status: 'interrupted', phase: 'resumed_waiting' },
    })[id])
    const w = await mountWithOverdue()
    const cells = w.findAll('[data-testid="overdue-state"]')
    expect(cells.map(c => c.text())).toEqual(['中断中', '中断で終了', '判定待ち', '再開済み'])
    expect(cells.map(c => c.classes().includes('text-orange-600'))).toEqual([true, false, false, true])
    expect(cells[1]!.classes()).toContain('text-red-800')
    expect(m.getTenkoSession).toHaveBeenCalledWith('sess-1', 'tenko-monitor')
    // 行ごとのボタン: 取消せる段階 (判定待ち) だけ「取消」。中断 (中断中・再開済み・中断で終了) は出さない — ユーザー決定 2026-12-16
    const buttons = w.findAll('tbody tr').map(tr => tr.find('[data-testid="overdue-delete"]'))
    expect(buttons.map(b => b.exists() ? b.text() : null)).toEqual([null, null, '取消', null])
    w.unmount()
  })

  it('終わった点呼・中断で終了した点呼の行には操作のボタンを出さない (行ごと)', async () => {
    const row = (n: number) => ({ ...started, id: `s${n}`, consumed_by_session_id: `sess-${n}` })
    m.getTenkoDashboard.mockResolvedValue(dash([
      row(1), row(2), row(3), row(4), row(5), row(6), { ...overdue, id: 's7' }, row(8),
    ]))
    m.getTenkoSession.mockImplementation(async (id: string) => {
      if (id === 'sess-5') throw new Error('404')
      return ({
        'sess-1': { id, status: 'completed' },
        'sess-2': { id, status: 'cancelled' },
        'sess-3': { id, status: 'interrupted', interrupt_closed_at: '2026-07-15T09:00:00Z' },
        'sess-4': { id, status: 'interrupted', interrupt_closed_at: null },
        'sess-6': { id, status: 'judgment_pending' },
        'sess-8': { id, status: 'medical_pending' },
      } as Record<string, unknown>)[id]
    })
    const w = await mountWithOverdue()
    const rows = w.findAll('tbody tr')
    expect(rows.map(tr => tr.get('[data-testid="overdue-state"]').text()))
      .toEqual(['完了', 'キャンセル', '中断で終了', '中断中', '—', '判定待ち', '未開始', '医療測定待ち'])
    // 中断中も取消さない (ユーザー決定 2026-12-16)。取れなかった点呼は今までどおり「取消」
    expect(rows.map((tr) => {
      const b = tr.find('[data-testid="overdue-delete"]')
      return b.exists() ? b.text() : null
    })).toEqual([null, null, null, null, '取消', '取消', '削除', '取消'])
    w.unmount()
  })

  it('点呼が取れなかったら — で、表は出したまま', async () => {
    m.getTenkoDashboard.mockResolvedValue(dash([started]))
    m.getTenkoSession.mockRejectedValue(new Error('404'))
    const w = await mountWithOverdue()
    expect(state(w).text()).toBe('—')
    expect(w.text()).toContain('山田')
    expect(w.text()).not.toContain('404')
    w.unmount()
  })
})
