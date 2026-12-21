import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ManagerRoster from '~/components/ManagerRoster.vue'
import { readReloadContext, resetReloadContext } from '~/composables/useKioskScreen'
import type { ManagerRoster as Roster, ManagerShift } from '~/types'

const h = vi.hoisted(() => ({
  shifts: vi.fn(), saveShift: vi.fn(), deleteShift: vi.fn(), roster: vi.fn(), saveRoster: vi.fn(), managers: vi.fn(),
}))
vi.mock('~/utils/api', async importOriginal => ({
  ...await importOriginal<object>(),
  listManagerShifts: h.shifts, saveManagerShift: h.saveShift, deleteManagerShift: h.deleteShift,
  getManagerRoster: h.roster, saveManagerRoster: h.saveRoster, listManagerShortNames: h.managers,
}))

const shift = (id: string, start: string, end: string, sort_order: number, office_id = 'o1', deleted = false): ManagerShift =>
  ({ id, office_id, name: id, start, end, sort_order, deleted })
const OFFICES = [{ id: 'o1', name: '本社', company_name: '架空運輸' }, { id: 'o2', name: '支店', company_name: null }]
const SHIFTS = [shift('B', '17:00', '08:00', 2), shift('A', '08:00', '17:00', 1), shift('Z', '09:00', '18:00', 1, 'o2')]
const MANAGERS = [{ employee_id: 'm1', name: '管理 一郎', short_name: null }, { employee_id: 'm2', name: '監督　花子', short_name: '監' }]
const entry = (date: string, shift_id: string, employee_id: string, name: string, short_name: string | null = null) =>
  ({ date, shift_id, employee_id, name, short_name })
const ROSTER: Roster = {
  shifts: [shift('A', '08:00', '17:00', 1), shift('B', '17:00', '08:00', 2), shift('old', '06:00', '09:00', 0, 'o1', true)],
  entries: [
    entry('2026-12-01', 'B', 'm2', '監督　花子', '監'),
    entry('2026-12-01', 'A', 'm1', '管理 一郎'),
    entry('2026-12-02', 'old', 'm1', '管理 一郎'),
    entry('2026-12-03', 'A', 'gone', '退職 三郎'),
    entry('2026-12-04', 'unknown', 'm1', '管理 一郎'),
  ],
}

describe('ManagerRoster', () => {
  let w: Awaited<ReturnType<typeof mountSuspended>>
  const body = new DOMWrapper(document.body)
  const find = (id: string) => body.find(`[data-testid="${id}"]`)
  const all = (id: string) => body.findAll(`[data-testid="${id}"]`)
  const day = (date: string) => body.find(`[data-date="${date}"]`)
  const lines = (date: string) => day(date).findAll('[data-testid="roster-day-line"]').map(l => l.text())
  const press = async (id: string, i = 0) => { await all(id)[i]!.trigger('click'); await flushPromises() }
  const pick = async (i: number, value: string) => { await all('roster-pick')[i]!.setValue(value); await flushPromises() }
  const picks = () => all('roster-pick').map(s => (s.element as HTMLSelectElement).value)

  beforeEach(() => {
    vi.resetAllMocks()
    resetReloadContext()
    vi.useFakeTimers({ now: new Date('2026-12-15T03:00:00Z'), toFake: ['Date'] })
    h.shifts.mockResolvedValue({ offices: OFFICES, shifts: SHIFTS })
    h.managers.mockResolvedValue({ managers: MANAGERS })
    h.roster.mockResolvedValue(ROSTER)
    h.saveShift.mockResolvedValue({})
    h.deleteShift.mockResolvedValue(undefined)
    h.saveRoster.mockResolvedValue(undefined)
  })
  afterEach(() => {
    w?.unmount()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  async function mount(officeId = 'o1') {
    w = await mountSuspended(ManagerRoster, { props: { officeId } })
    await flushPromises()
  }

  it('★ 営業所は渡された物から始め、その月の勤務割を 1 回で読む。シフトは並び順で、終わり <= 始まりは「翌日まで」', async () => {
    await mount()
    expect(all('roster-office')[0]!.findAll('option').map(o => o.text())).toEqual(['本社 (架空運輸)', '支店'])
    expect((find('roster-office').element as HTMLSelectElement).value).toBe('o1')
    expect(h.roster.mock.calls).toEqual([['o1', '2026-12-01', '2026-12-31']])
    expect(all('roster-shift').map(r => r.text())).toEqual(['A08:00〜17:00直す消す', 'B17:00〜08:00翌日まで直す消す'])
    expect(find('roster-month').text()).toBe('2026年12月')
    // 月曜始まり: 12/1 は火曜なので 2 つ目の枠
    expect(body.findAll('tbody tr')[0]!.findAll('td')[1]!.find('[data-date]').attributes('data-date')).toBe('2026-12-01')
    expect(all('roster-day')).toHaveLength(31)
  })

  it('★ 日の枠にシフトごとの「シフト名: 略称 (無ければ苗字)」を並び順で出し、削除済みのシフトは勤務割が残る日だけ「(削除済み)」を付ける', async () => {
    await mount()
    expect(lines('2026-12-01')).toEqual(['A: 管理', 'B: 監'])
    expect(lines('2026-12-02')).toEqual(['old (削除済み): 管理'])
    expect(lines('2026-12-04')).toEqual([': 管理'])
    expect(lines('2026-12-05')).toEqual([])
    // 削除済みのシフトは選んだ日の入力には出ない
    expect(all('roster-shift').map(r => r.find('span').text())).toEqual(['A', 'B'])
  })

  it('渡された営業所が無い・一覧に無ければ一覧の最初', async () => {
    await mount('')
    expect((find('roster-office').element as HTMLSelectElement).value).toBe('o1')
    w.unmount()
    await mount('gone')
    expect((find('roster-office').element as HTMLSelectElement).value).toBe('o1')
  })

  it('営業所が 1 つも無ければそう出し、勤務割は読まない。読めなければそう出す', async () => {
    h.shifts.mockResolvedValue({ offices: [], shifts: [] })
    await mount('')
    expect(find('roster-no-office').text()).toBe('点呼の営業所がありません')
    expect(h.roster).not.toHaveBeenCalled()
    w.unmount()
    h.shifts.mockRejectedValue(new Error('500'))
    await mount()
    expect(find('roster-error').text()).toBe('勤務割を読めませんでした')
    expect(find('roster-loading').text()).toBe('')
  })

  it('★ 前の月・次の月で読み直す (過去にも行ける)。営業所を替えても読み直し、選んだ日は外れる', async () => {
    await mount()
    await press('roster-prev-month')
    await press('roster-prev-month')
    expect(find('roster-month').text()).toBe('2026年10月')
    expect(h.roster.mock.lastCall).toEqual(['o1', '2026-10-01', '2026-10-31'])
    await press('roster-next-month')
    expect(h.roster.mock.lastCall).toEqual(['o1', '2026-11-01', '2026-11-30'])
    await press('roster-day', 0)
    expect(all('roster-edit')).toHaveLength(1)
    await find('roster-office').setValue('o2')
    await flushPromises()
    expect(h.roster.mock.lastCall).toEqual(['o2', '2026-11-01', '2026-11-30'])
    expect(all('roster-edit')).toHaveLength(0)
    expect(all('roster-shift').map(r => r.find('span').text())).toEqual(['Z'])
  })

  it('勤務割を読めなければそう出す。月を続けて替えたときは後の結果だけを使う', async () => {
    await mount()
    let late: (r: Roster) => void = () => {}
    let lateFail: (e: Error) => void = () => {}
    h.roster.mockReturnValueOnce(new Promise((resolve) => { late = resolve }))
    await press('roster-next-month')
    h.roster.mockReturnValueOnce(new Promise((_, reject) => { lateFail = reject }))
    await press('roster-next-month')
    h.roster.mockResolvedValueOnce({ shifts: ROSTER.shifts, entries: [entry('2027-03-01', 'A', 'm1', '管理 一郎')] })
    await press('roster-next-month')
    late(ROSTER)
    lateFail(new Error('遅れた失敗'))
    await flushPromises()
    expect(find('roster-month').text()).toBe('2027年3月')
    expect(lines('2027-03-01')).toEqual(['A: 管理'])
    expect(all('roster-error')).toHaveLength(0)
    h.roster.mockRejectedValueOnce(new Error('500'))
    await press('roster-prev-month')
    expect(find('roster-error').text()).toBe('勤務割を読めませんでした')
    expect(all('roster-day-line')).toHaveLength(0)
  })

  it('★ 日を押すと選び、もう一度で外す。1 日だけならその日の勤務割が初めから入り、一覧にいない人も出す', async () => {
    await mount()
    expect(readReloadContext().blocked).toBe(0)
    await day('2026-12-01').trigger('click')
    await flushPromises()
    expect(readReloadContext().blocked).toBe(1)
    expect(find('roster-selected').text()).toBe('12/1 (1 日)')
    expect(all('roster-pick-row').map(r => r.find('span').text())).toEqual(['A', 'B'])
    expect(all('roster-pick')[0]!.findAll('option').map(o => o.text())).toEqual(['(空ける)', '管理 (管理 一郎)', '監 (監督　花子)'])
    expect(picks()).toEqual(['m1', 'm2'])
    // 2 日選ぶと空から
    await day('2026-12-03').trigger('click')
    await flushPromises()
    expect(find('roster-selected').text()).toBe('12/1・12/3 (2 日)')
    expect(picks()).toEqual(['', ''])
    await day('2026-12-01').trigger('click')
    await flushPromises()
    expect(picks()).toEqual(['gone', ''])
    expect(all('roster-pick')[0]!.findAll('option').map(o => o.text())[1]).toBe('退職 (一覧にいない人)')
    await press('roster-unselect')
    expect(all('roster-edit')).toHaveLength(0)
  })

  it('★ 選んだ日の全部に、シフトごとの運行管理者を 1 回で保存し (空けるは消す)、月を読み直す', async () => {
    await mount()
    for (const d of ['2026-12-10', '2026-12-08', '2026-12-09']) await day(d).trigger('click')
    await flushPromises()
    await pick(0, 'm1')
    await press('roster-save')
    expect(h.saveRoster).toHaveBeenCalledWith({
      office_id: 'o1', dates: ['2026-12-08', '2026-12-09', '2026-12-10'],
      entries: [{ shift_id: 'A', employee_id: 'm1' }, { shift_id: 'B', employee_id: null }],
    })
    expect(h.roster).toHaveBeenCalledTimes(2)
    expect(all('roster-edit')).toHaveLength(0)
  })

  it('★ 「前の日を写す」は選んだ日を早い順に前の日の勤務割で上書きし (続けて選んだ日は写した後の物)、前の日が空 (削除済みのシフトだけを含む) の日は飛ばす', async () => {
    await mount()
    h.roster.mockResolvedValueOnce({
      shifts: ROSTER.shifts,
      entries: [entry('2026-12-01', 'A', 'm1', '管理 一郎'), entry('2026-12-02', 'B', 'm2', '監督　花子'), entry('2026-12-05', 'old', 'm1', '管理 一郎')],
    })
    for (const d of ['2026-12-03', '2026-12-02', '2026-12-06', '2026-12-08']) await day(d).trigger('click')
    await flushPromises()
    await press('roster-copy-prev')
    expect(h.roster.mock.calls[1]).toEqual(['o1', '2026-12-01', '2026-12-07'])
    expect(h.saveRoster.mock.calls.map(([b]) => b)).toEqual([
      { office_id: 'o1', dates: ['2026-12-02'], entries: [{ shift_id: 'A', employee_id: 'm1' }, { shift_id: 'B', employee_id: null }] },
      { office_id: 'o1', dates: ['2026-12-03'], entries: [{ shift_id: 'A', employee_id: 'm1' }, { shift_id: 'B', employee_id: null }] },
    ])
    expect(h.roster).toHaveBeenCalledTimes(3)
    expect(all('roster-edit')).toHaveLength(0)
  })

  it('保存に失敗したらそう出し、選んだ日は残す', async () => {
    await mount()
    await day('2026-12-01').trigger('click')
    h.saveRoster.mockRejectedValueOnce(new Error('API エラー (400): {"error":"invalid_employee"}'))
    await press('roster-save')
    expect(find('roster-error').text()).toBe('保存できませんでした')
    expect(all('roster-edit')).toHaveLength(1)
  })

  it('★ シフトを足す (並び順は今の最大 + 1)・直す・やめる。終わり <= 始まりは入力中も「翌日まで」', async () => {
    await mount()
    await press('roster-shift-add')
    expect((find('roster-shift-order').element as HTMLInputElement).value).toBe('3')
    expect(find('roster-shift-save').attributes('disabled')).toBeDefined()
    await find('roster-shift-name').setValue(' C ')
    await find('roster-shift-start').setValue('22:00')
    await find('roster-shift-end').setValue('06:00')
    expect(all('roster-shift-form-overnight')).toHaveLength(1)
    await find('roster-shift-form').trigger('submit')
    await flushPromises()
    expect(h.saveShift).toHaveBeenCalledWith({ office_id: 'o1', name: 'C', start: '22:00', end: '06:00', sort_order: 3 }, undefined)
    expect(all('roster-shift-form')).toHaveLength(0)
    expect(h.shifts).toHaveBeenCalledTimes(2)
    await press('roster-shift-edit', 1)
    expect(all('roster-shift-form-overnight')).toHaveLength(1)
    await find('roster-shift-end').setValue('23:00')
    expect(all('roster-shift-form-overnight')).toHaveLength(0)
    await find('roster-shift-form').trigger('submit')
    await flushPromises()
    expect(h.saveShift.mock.lastCall).toEqual([{ office_id: 'o1', name: 'B', start: '17:00', end: '23:00', sort_order: 2 }, 'B'])
    await press('roster-shift-edit', 0)
    await press('roster-shift-cancel')
    expect(all('roster-shift-form')).toHaveLength(0)
  })

  it.each([
    ['invalid_time', '始まり・終わりの時刻を確かめてください'],
    ['invalid_text', '名前を確かめてください (空にはできません)'],
    ['too_many', '保存できませんでした'],
  ])('シフトの保存の 400 %s はそう出し、入力は残す', async (code, text) => {
    await mount()
    await press('roster-shift-edit', 0)
    h.saveShift.mockRejectedValueOnce(new Error(`API エラー (400): {"error":"${code}"}`))
    await find('roster-shift-form').trigger('submit')
    await flushPromises()
    expect(find('roster-error').text()).toBe(text)
    expect(all('roster-shift-form')).toHaveLength(1)
  })

  it('★ シフトは確かめてから消す (やめれば消さない)', async () => {
    await mount()
    const ask = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true)
    vi.stubGlobal('confirm', ask)
    await press('roster-shift-delete', 0)
    expect(h.deleteShift).not.toHaveBeenCalled()
    await press('roster-shift-delete', 0)
    expect(ask.mock.lastCall![0]).toContain('シフト「A」を消しますか')
    expect(h.deleteShift).toHaveBeenCalledWith('A')
    expect(h.shifts).toHaveBeenCalledTimes(2)
    expect(h.roster).toHaveBeenCalledTimes(2)
  })

  it('シフトが無い営業所は案内を出し、選んだ日の保存・写しは押せない', async () => {
    h.shifts.mockResolvedValue({ offices: OFFICES, shifts: [] })
    await mount()
    expect(all('roster-shift-empty')).toHaveLength(1)
    await day('2026-12-01').trigger('click')
    await flushPromises()
    expect(find('roster-save').attributes('disabled')).toBeDefined()
    expect(find('roster-copy-prev').attributes('disabled')).toBeDefined()
  })

  it('閉じるボタン・外側・Esc で閉じる (変換中の Esc では閉じない)', async () => {
    await mount()
    await press('roster-close')
    await find('roster-modal').trigger('click')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true }))
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(w.emitted('close')).toHaveLength(3)
  })
})
