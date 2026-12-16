import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import TenkoUnconfirmedInterrupts from '~/components/TenkoUnconfirmedInterrupts.vue'
import { useManagerAuth } from '~/composables/useManagerAuth'

// 運行管理者の確認待ちの中断 (点呼タブのいちばん上。Refs #676)

const listTenkoSessionsMock = vi.fn()
const getEmployeesMock = vi.fn()
const resumeMock = vi.fn(async (..._a: any[]) => ({}))
const closeMock = vi.fn(async (..._a: any[]) => ({}))
vi.mock('~/utils/api', () => ({
  apiErrorMessage: () => null,
  listTenkoSessions: (...a: any[]) => listTenkoSessionsMock(...a),
  getEmployees: (...a: any[]) => getEmployeesMock(...a),
  interruptTenkoSession: vi.fn(),
  resumeTenkoSession: (...a: any[]) => resumeMock(...a),
  cancelTenkoSession: vi.fn(),
  closeInterruptedTenkoSession: (...a: any[]) => closeMock(...a),
}))

const flush = () => new Promise(resolve => setTimeout(resolve, 0))
const btn = (w: any, text: string) => w.findAll('button').find((b: any) => b.text() === text)

function session(over: Record<string, unknown> = {}) {
  return {
    id: 's1',
    employee_id: 'emp-1-xxxxxxxx',
    tenko_type: 'pre_operation',
    tenko_method: '自動点呼',
    manager_judgment_method: null,
    status: 'interrupted',
    cancel_reason: null,
    interrupted_at: '2026-12-15T00:30:00Z',
    created_at: '2026-12-15T00:00:00Z',
    resumed_by_name: null,
    resume_identity_method: null,
    child_session_id: null,
    safety_judgment: null,
    ...over,
  }
}
const res = (sessions: unknown[]) => ({ sessions, total: sessions.length, page: 1, per_page: 50 })

describe('TenkoUnconfirmedInterrupts', () => {
  beforeEach(() => {
    listTenkoSessionsMock.mockReset()
    getEmployeesMock.mockReset()
    resumeMock.mockReset()
    getEmployeesMock.mockResolvedValue([
      { id: 'emp-1-xxxxxxxx', name: '山田太郎', code: 'E01' },
      { id: 'emp-2-xxxxxxxx', name: '佐藤次郎', code: null },
    ])
  })
  afterEach(() => vi.useRealTimers())

  it('確認待ちが 0 件なら枠ごと出さない (確認済み・子を作った親・中断でないものは数えない)', async () => {
    listTenkoSessionsMock.mockResolvedValue(res([
      // 運行管理者が再開した (氏名あり・本人確認の方法なし) = 確認済み
      session({ id: 'a', resumed_by_name: '鈴木' }),
      // 再開の子を作った親
      session({ id: 'b', child_session_id: 'c1' }),
      session({ id: 'c', status: 'completed' }),
      // 運行管理者が中断のまま終えた (③ 中止で自動で終えたものは氏名なし)
      session({ id: 'd', interrupt_closed_at: '2026-12-15T01:00:00Z', interrupt_closed_by_name: '鈴木' }),
      session({ id: 'e', interrupt_closed_at: '2026-12-15T01:00:00Z', interrupt_closed_by_name: null }),
      // サーバーが段階を返せばそれに従う (子の id が応答に無くても、続けた親は出さない)
      session({ id: 'f', phase: 'continued' }),
    ]))
    const w = await mountSuspended(TenkoUnconfirmedInterrupts)
    await flush()
    // 段階で絞って引く (古いサーバーは無視するので画面でも選る)
    expect(listTenkoSessionsMock).toHaveBeenCalledWith({ status: 'interrupted', phase: 'interrupted', per_page: 50 }, 'tenko-monitor')
    expect(w.find('[data-testid="unconfirmed-interrupts"]').exists()).toBe(false)
    w.unmount()
  })

  it('1 件以上なら見出しに件数を出し、中断の古い順に乗務員・種別・区分・時刻・理由・不合格項目を出す', async () => {
    listTenkoSessionsMock.mockResolvedValue(res([
      session({
        id: 'new', employee_id: 'emp-2-xxxxxxxx', tenko_type: 'post_operation', tenko_method: 'IT点呼',
        manager_judgment_method: 'in_person', interrupted_at: '2026-12-15T02:00:00Z', interrupted_stage: 'report_pending',
      }),
      session({
        id: 'old', cancel_reason: '体温・血圧が平時の値の許容幅を超えた', interrupted_stage: 'identity_verified',
        safety_judgment: { status: 'fail', failed_items: ['temperature', 'systolic', 'unknown_item'], judged_at: '', medical_diffs: null },
      }),
      // 中断の時刻が無ければ作った時刻で並べる。乗務員が一覧に居なければ id の頭
      session({ id: 'nots', employee_id: 'zzzzzzzz-9999', interrupted_at: null, created_at: '2026-12-14T23:00:00Z' }),
      // 再開の子がまた中断した (氏名は親から写るが本人確認の方法も入っている) = 未確認
      session({ id: 'child', employee_id: 'emp-2-xxxxxxxx', resumed_by_name: '鈴木', resume_identity_method: 'face', interrupted_at: '2026-12-15T03:00:00Z' }),
    ]))
    const w = await mountSuspended(TenkoUnconfirmedInterrupts)
    await flush()
    expect(w.find('[data-testid="unconfirmed-interrupts-title"]').text()).toBe('運行管理者の確認待ちの中断 (4 件)')
    const rows = w.findAll('[data-testid="unconfirmed-interrupt-row"]')
    expect(rows.map(r => r.find('[data-testid="unconfirmed-employee"]').text())).toEqual(['zzzzzzzz', '山田太郎 (E01)', '佐藤次郎', '佐藤次郎'])
    expect(rows.map(r => r.find('[data-testid="unconfirmed-type"]').text())).toEqual(['業務前', '業務前', '業務後', '業務前'])
    expect(rows[2]!.find('[data-testid="unconfirmed-method"]').text()).toBe('対面点呼')
    expect(rows[1]!.find('[data-testid="unconfirmed-at"]').text()).toBe('中断 12/15 09:30')
    expect(rows[0]!.find('[data-testid="unconfirmed-at"]').text()).toBe('中断 —')
    // 中断した段は段の表示名で出す (アルコールの段は identity_verified)。サーバーが返さない (欄が無い・null) なら出さない
    expect(rows[1]!.find('[data-testid="unconfirmed-stage"]').text()).toBe('中断した段: アルコール測定')
    expect(rows[2]!.find('[data-testid="unconfirmed-stage"]').text()).toBe('中断した段: 運行の報告')
    expect(rows[0]!.find('[data-testid="unconfirmed-stage"]').exists()).toBe(false)
    expect(rows[1]!.find('[data-testid="unconfirmed-reason"]').text()).toBe('理由: 体温・血圧が平時の値の許容幅を超えた')
    expect(rows[1]!.find('[data-testid="unconfirmed-failed-items"]').text()).toBe('不合格項目: 体温, 収縮期血圧, unknown_item')
    expect(rows[0]!.find('[data-testid="unconfirmed-reason"]').exists()).toBe(false)
    expect(rows[0]!.find('[data-testid="unconfirmed-failed-items"]').exists()).toBe(false)
    // 行ごとに再開・キャンセルの操作
    expect(btn(rows[0], '再開')).toBeDefined()
    w.unmount()
  })

  it('再開したら引き直して消え、親へ changed を出す', async () => {
    listTenkoSessionsMock.mockResolvedValueOnce(res([session()]))
    const w = await mountSuspended(TenkoUnconfirmedInterrupts)
    await flush()
    expect(w.findAll('[data-testid="unconfirmed-interrupt-row"]')).toHaveLength(1)
    // 再開すると (c35 の作り) 親は interrupted のまま運行管理者の氏名が入る
    listTenkoSessionsMock.mockResolvedValueOnce(res([session({ resumed_by_name: '鈴木' })]))
    // 席の鍵だけでも、生体で確かめた運行管理者の名前で再開する
    useManagerAuth().setVerifiedManager({ id: 'mgr-1', name: '鈴木' })
    await btn(w, '再開').trigger('click')
    await w.find('input[placeholder="再開理由"]').setValue('体調が戻った')
    await btn(w, '再開').trigger('click')
    await flush()
    await flush()
    expect(resumeMock).toHaveBeenCalledWith('s1', { reason: '体調が戻った', resumed_by_name: '鈴木' }, 'tenko-monitor')
    expect(listTenkoSessionsMock).toHaveBeenCalledTimes(2)
    useManagerAuth().setManagerId(null)
    expect(w.emitted('changed')).toHaveLength(1)
    expect(w.find('[data-testid="unconfirmed-interrupts"]').exists()).toBe(false)
    w.unmount()
  })

  it('★ 中断で終了したら引き直して消え、親へ changed を出す (行に session を渡すので終了ボタンが出る)', async () => {
    listTenkoSessionsMock.mockResolvedValueOnce(res([session({ id: 's7' })]))
    const w = await mountSuspended(TenkoUnconfirmedInterrupts)
    await flush()
    useManagerAuth().setVerifiedManager({ id: 'mgr-1', name: '鈴木' })
    // 欄を開くと候補を引く (前回までの入力)
    listTenkoSessionsMock.mockResolvedValueOnce(res([]))
    await w.find('[data-testid="tenko-session-close"]').trigger('click')
    await flush()
    listTenkoSessionsMock.mockResolvedValueOnce(res([session({ id: 's7', interrupt_closed_at: '2026-12-15T01:00:00Z', interrupt_closed_by_name: '鈴木' })]))
    await w.find('[data-testid="close-reason"]').setValue('体温が許容外')
    await w.find('[data-testid="close-alternative"]').setValue('別の運転者に交代')
    await w.find('[data-testid="close-submit"]').trigger('click')
    await flush()
    await flush()
    expect(closeMock).toHaveBeenCalledWith('s7', { reason: '体温が許容外', alternative_measure: '別の運転者に交代', closed_by_name: '鈴木' }, 'tenko-monitor')
    useManagerAuth().setManagerId(null)
    expect(w.emitted('changed')).toHaveLength(1)
    expect(w.find('[data-testid="unconfirmed-interrupts"]').exists()).toBe(false)
    w.unmount()
  })

  it('行の操作の失敗は枠の中に出す', async () => {
    listTenkoSessionsMock.mockResolvedValue(res([session()]))
    resumeMock.mockRejectedValueOnce(new Error('再開できません'))
    const w = await mountSuspended(TenkoUnconfirmedInterrupts)
    await flush()
    useManagerAuth().setVerifiedManager({ id: 'mgr-1', name: '鈴木' })
    await btn(w, '再開').trigger('click')
    await w.find('input[placeholder="再開理由"]').setValue('x')
    await btn(w, '再開').trigger('click')
    await flush()
    expect(w.find('[data-testid="unconfirmed-interrupts-error"]').text()).toBe('再開できません')
    useManagerAuth().setManagerId(null)
    w.unmount()
  })

  it('取得の失敗は前の表示を残して枠に出し、次に取れたら消す。乗務員が取れなくても出す', async () => {
    getEmployeesMock.mockRejectedValue(new Error('x'))
    listTenkoSessionsMock.mockResolvedValueOnce(res([session()]))
    const w = await mountSuspended(TenkoUnconfirmedInterrupts)
    await flush()
    expect(w.find('[data-testid="unconfirmed-employee"]').text()).toBe('emp-1-xx')
    listTenkoSessionsMock.mockRejectedValueOnce(new Error('通信エラー'))
    await (w.vm as any).refresh()
    await flush()
    expect(w.find('[data-testid="unconfirmed-interrupts-error"]').text()).toBe('通信エラー')
    listTenkoSessionsMock.mockRejectedValueOnce('x')
    await (w.vm as any).refresh()
    await flush()
    expect(w.find('[data-testid="unconfirmed-interrupts-error"]').text()).toBe('取得エラー')
    listTenkoSessionsMock.mockResolvedValueOnce(res([session()]))
    await (w.vm as any).refresh()
    await flush()
    expect(w.find('[data-testid="unconfirmed-interrupts-error"]').exists()).toBe(false)
    w.unmount()
  })

  it('1 分ごとに引き直し、画面を離れたら止める', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    listTenkoSessionsMock.mockResolvedValue(res([]))
    const w = await mountSuspended(TenkoUnconfirmedInterrupts)
    await flush()
    expect(listTenkoSessionsMock).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(60_000)
    expect(listTenkoSessionsMock).toHaveBeenCalledTimes(2)
    w.unmount()
    vi.advanceTimersByTime(120_000)
    expect(listTenkoSessionsMock).toHaveBeenCalledTimes(2)
  })
})
