import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ManagerRoster from '~/components/ManagerRoster.vue'
import { readReloadContext, resetReloadContext } from '~/composables/useKioskScreen'
import type { ManagerRoster as Roster, ManagerShift, ManagerShiftGroup } from '~/types'

const h = vi.hoisted(() => ({
  shifts: vi.fn(), saveShift: vi.fn(), deleteShift: vi.fn(), saveGroup: vi.fn(), deleteGroup: vi.fn(), roster: vi.fn(), saveRoster: vi.fn(), managers: vi.fn(),
}))
vi.mock('~/utils/api', async importOriginal => ({
  ...await importOriginal<object>(),
  listManagerShifts: h.shifts, saveManagerShift: h.saveShift, deleteManagerShift: h.deleteShift,
  saveManagerShiftGroup: h.saveGroup, deleteManagerShiftGroup: h.deleteGroup,
  getManagerRoster: h.roster, saveManagerRoster: h.saveRoster, listManagerShortNames: h.managers,
}))

const shift = (id: string, group_id: string | null, start: string, end: string, sort_order: number, office_id = 'o1', deleted = false): ManagerShift =>
  ({ id, office_id, group_id, name: id, start, end, sort_order, deleted })
const group = (id: string, name: string, sort_order: number, office_id = 'o1', deleted = false): ManagerShiftGroup =>
  ({ id, office_id, name, sort_order, deleted })
const OFFICES = [{ id: 'o1', name: '本社', company_name: '架空運輸' }, { id: 'o2', name: '支店', company_name: null }]
/** 本社: 平日 = A・B、土日 = E (グループなしのシフトは無い)。支店: グループなしの Z だけ */
const GROUPS = [group('g2', '土日', 2), group('g1', '平日', 1)]
const SHIFTS = [shift('B', 'g1', '17:00', '08:00', 2), shift('A', 'g1', '08:00', '17:00', 1), shift('E', 'g2', '09:00', '18:00', 3), shift('Z', null, '09:00', '18:00', 1, 'o2')]
/** 本社にグループなしのシフト N を足したもの */
const WITH_NONE = [...SHIFTS, shift('N', null, '10:00', '19:00', 4)]
const MANAGERS = [{ employee_id: 'm1', name: '管理 一郎', short_name: null }, { employee_id: 'm2', name: '監督　花子', short_name: '監' }]
const entry = (date: string, shift_id: string, employee_id: string, name: string, short_name: string | null = null) =>
  ({ date, shift_id, employee_id, name, short_name })
const ROSTER: Roster = {
  groups: [group('g1', '平日', 1), group('g2', '土日', 2), group('gx', '旧', 0, 'o1', true)],
  shifts: [
    shift('A', 'g1', '08:00', '17:00', 1), shift('B', 'g1', '17:00', '08:00', 2), shift('E', 'g2', '09:00', '18:00', 3),
    shift('old', 'gx', '06:00', '09:00', 0, 'o1', true), shift('N', null, '10:00', '19:00', 4),
  ],
  entries: [
    entry('2026-12-01', 'B', 'm2', '監督　花子', '監'),
    entry('2026-12-01', 'A', 'm1', '管理 一郎'),
    entry('2026-12-02', 'old', 'm1', '管理 一郎'),
    entry('2026-12-03', 'A', 'gone', '退職 三郎'),
    entry('2026-12-04', 'unknown', 'm1', '管理 一郎'),
    entry('2026-12-05', 'E', 'm2', '監督　花子', '監'),
    entry('2026-12-07', 'N', 'm1', '管理 一郎'),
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
  const value = (id: string) => (find(id).element as HTMLSelectElement | HTMLInputElement).value
  const options = (id: string) => find(id).findAll('option').map(o => o.text())
  const dayGroup = (date: string) => day(date).findAll('[data-testid="roster-day-group"]').map(l => l.text())
  const groupNames = () => all('roster-group-name').map(g => g.text())
  const pickRows = () => all('roster-pick-row').map(r => r.find('span').text())
  const choose = async (id: string, v: string) => { await find(id).setValue(v); await flushPromises() }
  const submit = async (id: string) => { await find(id).trigger('submit'); await flushPromises() }

  beforeEach(() => {
    vi.resetAllMocks()
    resetReloadContext()
    vi.useFakeTimers({ now: new Date('2026-12-15T03:00:00Z'), toFake: ['Date'] })
    h.shifts.mockResolvedValue({ offices: OFFICES, groups: GROUPS, shifts: SHIFTS })
    h.managers.mockResolvedValue({ managers: MANAGERS })
    h.roster.mockResolvedValue(ROSTER)
    h.saveShift.mockResolvedValue({})
    h.deleteShift.mockResolvedValue(undefined)
    h.saveGroup.mockResolvedValue({})
    h.deleteGroup.mockResolvedValue(undefined)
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

  it('★ 営業所は渡された物から始め、その月の勤務割を 1 回で読む。シフトはグループの見出しごとに並び順で、終わり <= 始まりは「翌日まで」', async () => {
    await mount()
    expect(all('roster-office')[0]!.findAll('option').map(o => o.text())).toEqual(['本社 (架空運輸)', '支店'])
    expect((find('roster-office').element as HTMLSelectElement).value).toBe('o1')
    expect(h.roster.mock.calls).toEqual([['o1', '2026-12-01', '2026-12-31']])
    expect(groupNames()).toEqual(['平日', '土日'])
    expect(all('roster-group').map(g => g.findAll('[data-testid="roster-shift"]').map(r => r.text()))).toEqual([
      ['A表示順 108:00〜17:00直す消す', 'B表示順 217:00〜08:00翌日まで直す消す'],
      ['E表示順 309:00〜18:00直す消す'],
    ])
    // グループの見出しとシフトの行に表示順を出す
    expect(all('roster-group-order').map(g => g.text())).toEqual(['表示順 1', '表示順 2'])
    expect(all('roster-shift-order-label').map(r => r.text())).toEqual(['表示順 1', '表示順 2', '表示順 3'])
    // グループなしのシフトが無ければ「グループなし」の見出しは出さない
    expect(all('roster-group-edit')).toHaveLength(2)
    expect(all('roster-group-empty')).toHaveLength(0)
    expect(find('roster-month').text()).toBe('2026年12月')
    // 月曜始まり: 12/1 は火曜なので 2 つ目の枠
    expect(body.findAll('tbody tr')[0]!.findAll('td')[1]!.find('[data-date]').attributes('data-date')).toBe('2026-12-01')
    expect(all('roster-day')).toHaveLength(31)
  })

  it('★ グループなしのシフトがあれば最後に「グループなし」の見出し (直す・消すは無い) で出す。グループの無い営業所はそれだけ', async () => {
    h.shifts.mockResolvedValue({ offices: OFFICES, groups: GROUPS, shifts: WITH_NONE })
    await mount()
    expect(groupNames()).toEqual(['平日', '土日', 'グループなし'])
    expect(all('roster-group')[2]!.findAll('[data-testid="roster-shift"]').map(r => r.find('span').text())).toEqual(['N'])
    // グループなしの見出しには表示順を出さない (シフトの行には出す)
    expect(all('roster-group')[2]!.findAll('[data-testid="roster-group-order"]')).toHaveLength(0)
    expect(all('roster-group')[2]!.find('[data-testid="roster-shift-order-label"]').text()).toBe('表示順 4')
    expect(all('roster-group-edit')).toHaveLength(2)
    expect(all('roster-group-delete')).toHaveLength(2)
    expect(all('roster-shift-add')).toHaveLength(3)
    await choose('roster-office', 'o2')
    expect(groupNames()).toEqual(['グループなし'])
    expect(all('roster-group-edit')).toHaveLength(0)
  })

  it('★ 日の枠にその日のグループ名と、シフトごとの「シフト名: 略称 (無ければ苗字)」を並び順で出す。削除済みのシフト・グループは勤務割が残る日だけ「(削除済み)」', async () => {
    await mount()
    expect(lines('2026-12-01')).toEqual(['A: 管理', 'B: 監'])
    expect(dayGroup('2026-12-01')).toEqual(['平日'])
    expect(lines('2026-12-02')).toEqual(['old (削除済み): 管理'])
    expect(dayGroup('2026-12-02')).toEqual(['旧 (削除済み)'])
    expect(lines('2026-12-04')).toEqual([': 管理'])
    expect(dayGroup('2026-12-04')).toEqual([])
    expect(dayGroup('2026-12-05')).toEqual(['土日'])
    // 勤務割が無い日・グループなしのシフトだけの日はグループ名を出さない
    expect(lines('2026-12-06')).toEqual([])
    expect(dayGroup('2026-12-06')).toEqual([])
    expect(lines('2026-12-07')).toEqual(['N: 管理'])
    expect(dayGroup('2026-12-07')).toEqual([])
    // 削除済みのシフトは選んだ日の入力には出ない
    expect(all('roster-shift').map(r => r.find('span').text())).toEqual(['A', 'B', 'E'])
  })

  it('渡された営業所が無い・一覧に無ければ一覧の最初', async () => {
    await mount('')
    expect((find('roster-office').element as HTMLSelectElement).value).toBe('o1')
    w.unmount()
    await mount('gone')
    expect((find('roster-office').element as HTMLSelectElement).value).toBe('o1')
  })

  it('営業所が 1 つも無ければそう出し、勤務割は読まない。読めなければそう出す', async () => {
    h.shifts.mockResolvedValue({ offices: [], groups: [], shifts: [] })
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
    await press('roster-group-add')
    await find('roster-office').setValue('o2')
    await flushPromises()
    expect(h.roster.mock.lastCall).toEqual(['o2', '2026-11-01', '2026-11-30'])
    expect(all('roster-edit')).toHaveLength(0)
    expect(all('roster-group-form')).toHaveLength(0)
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
    h.roster.mockResolvedValueOnce({ ...ROSTER, entries: [entry('2027-03-01', 'A', 'm1', '管理 一郎')] })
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
    expect(all('roster-day-group')).toHaveLength(0)
  })

  it('★ 日を押すと選び、もう一度で外す。1 日だけならその日のグループと勤務割が初めから入り、一覧にいない人も出す', async () => {
    await mount()
    expect(readReloadContext().blocked).toBe(0)
    await day('2026-12-01').trigger('click')
    await flushPromises()
    expect(readReloadContext().blocked).toBe(1)
    expect(find('roster-selected').text()).toBe('12/1 (1 日)')
    expect(options('roster-edit-group')).toEqual(['平日', '土日'])
    expect(value('roster-edit-group')).toBe('g1')
    expect(pickRows()).toEqual(['A', 'B'])
    expect(all('roster-pick')[0]!.findAll('option').map(o => o.text())).toEqual(['(空ける)', '管理 (管理 一郎)', '監 (監督　花子)'])
    expect(picks()).toEqual(['m1', 'm2'])
    // 2 日選ぶと並びの先頭のグループで空から
    await day('2026-12-05').trigger('click')
    await flushPromises()
    expect(find('roster-selected').text()).toBe('12/1・12/5 (2 日)')
    expect(value('roster-edit-group')).toBe('g1')
    expect(picks()).toEqual(['', ''])
    await day('2026-12-01').trigger('click')
    await flushPromises()
    expect(value('roster-edit-group')).toBe('g2')
    expect(pickRows()).toEqual(['E'])
    expect(picks()).toEqual(['m2'])
    await day('2026-12-05').trigger('click')
    await day('2026-12-03').trigger('click')
    await flushPromises()
    expect(picks()).toEqual(['gone', ''])
    expect(all('roster-pick')[0]!.findAll('option').map(o => o.text())[1]).toBe('退職 (一覧にいない人)')
    await press('roster-unselect')
    expect(all('roster-edit')).toHaveLength(0)
  })

  it.each([
    ['2026-12-02', '削除済みのグループ'],
    ['2026-12-04', '知らないシフトだけ'],
    ['2026-12-06', '勤務割が無い'],
    ['2026-12-07', 'グループなしのシフトだけ (グループなしのシフトが今は無い)'],
  ])('★ 1 日だけ選んでも、その日のグループが選べないとき (%s: %s) は並びの先頭のグループ', async (date) => {
    await mount()
    await day(date).trigger('click')
    await flushPromises()
    expect(value('roster-edit-group')).toBe('g1')
    expect(pickRows()).toEqual(['A', 'B'])
  })

  it('★ 編集欄のグループを替えると、そのグループのシフトだけを出す。選んだ日の全部に、そのグループで 1 回で保存し (空けるは消す)、月を読み直す', async () => {
    await mount()
    for (const d of ['2026-12-10', '2026-12-08', '2026-12-09']) await day(d).trigger('click')
    await flushPromises()
    await pick(0, 'm1')
    await choose('roster-edit-group', 'g2')
    expect(pickRows()).toEqual(['E'])
    await pick(0, 'm2')
    await press('roster-save')
    expect(h.saveRoster).toHaveBeenCalledWith({
      office_id: 'o1', group_id: 'g2', dates: ['2026-12-08', '2026-12-09', '2026-12-10'],
      entries: [{ shift_id: 'E', employee_id: 'm2' }],
    })
    expect(h.roster).toHaveBeenCalledTimes(2)
    expect(all('roster-edit')).toHaveLength(0)
  })

  it('★ グループなしのシフトがあれば編集欄のグループに「グループなし」を出し、その日はそれで始めて null で保存する', async () => {
    h.shifts.mockResolvedValue({ offices: OFFICES, groups: GROUPS, shifts: WITH_NONE })
    await mount()
    await day('2026-12-07').trigger('click')
    await flushPromises()
    expect(options('roster-edit-group')).toEqual(['平日', '土日', 'グループなし'])
    expect(value('roster-edit-group')).toBe('')
    expect(pickRows()).toEqual(['N'])
    expect(picks()).toEqual(['m1'])
    await press('roster-save')
    expect(h.saveRoster).toHaveBeenCalledWith({ office_id: 'o1', group_id: null, dates: ['2026-12-07'], entries: [{ shift_id: 'N', employee_id: 'm1' }] })
  })

  it('★ 「前の日を写す」は選んだ日を早い順に前の日のグループと勤務割で上書きし (続けて選んだ日は写した後の物)、前の日が空 (削除済みのシフトだけを含む) の日は飛ばす', async () => {
    await mount()
    h.roster.mockResolvedValueOnce({
      ...ROSTER,
      entries: [entry('2026-12-01', 'A', 'm1', '管理 一郎'), entry('2026-12-05', 'E', 'm2', '監督　花子'), entry('2026-12-07', 'old', 'm1', '管理 一郎')],
    })
    for (const d of ['2026-12-03', '2026-12-02', '2026-12-06', '2026-12-08', '2026-12-10']) await day(d).trigger('click')
    await flushPromises()
    await press('roster-copy-prev')
    expect(h.roster.mock.calls[1]).toEqual(['o1', '2026-12-01', '2026-12-09'])
    expect(h.saveRoster.mock.calls.map(([b]) => b)).toEqual([
      { office_id: 'o1', group_id: 'g1', dates: ['2026-12-02'], entries: [{ shift_id: 'A', employee_id: 'm1' }, { shift_id: 'B', employee_id: null }] },
      { office_id: 'o1', group_id: 'g1', dates: ['2026-12-03'], entries: [{ shift_id: 'A', employee_id: 'm1' }, { shift_id: 'B', employee_id: null }] },
      { office_id: 'o1', group_id: 'g2', dates: ['2026-12-06'], entries: [{ shift_id: 'E', employee_id: 'm2' }] },
    ])
    expect(h.roster).toHaveBeenCalledTimes(3)
    expect(all('roster-edit')).toHaveLength(0)
  })

  it('「前の日を写す」は前の日がグループなしなら、グループなしのシフトに null で写す', async () => {
    h.shifts.mockResolvedValue({ offices: OFFICES, groups: GROUPS, shifts: WITH_NONE })
    await mount()
    await day('2026-12-08').trigger('click')
    await flushPromises()
    await press('roster-copy-prev')
    expect(h.saveRoster).toHaveBeenCalledWith({ office_id: 'o1', group_id: null, dates: ['2026-12-08'], entries: [{ shift_id: 'N', employee_id: 'm1' }] })
  })

  it.each([
    ['invalid_employee', '保存できませんでした'],
    ['invalid_group', 'グループが見つかりません。画面を閉じて開き直してください'],
  ])('勤務割の保存の 400 %s はそう出し、選んだ日は残す', async (code, text) => {
    await mount()
    await day('2026-12-01').trigger('click')
    h.saveRoster.mockRejectedValueOnce(new Error(`API エラー (400): {"error":"${code}"}`))
    await press('roster-save')
    expect(find('roster-error').text()).toBe(text)
    expect(all('roster-edit')).toHaveLength(1)
  })

  it('★ グループを足す (並び順は今の最大 + 1)・直す・やめる。編集中はほかの編集を押せない', async () => {
    await mount()
    await press('roster-group-add')
    expect(readReloadContext().blocked).toBe(1)
    expect(value('roster-group-form-order')).toBe('3')
    expect(find('roster-group-form-save').attributes('disabled')).toBeDefined()
    expect(find('roster-shift-add').attributes('disabled')).toBeDefined()
    expect(find('roster-group-add').attributes('disabled')).toBeDefined()
    await find('roster-group-form-name').setValue(' 夜間 ')
    await submit('roster-group-form')
    expect(h.saveGroup).toHaveBeenCalledWith({ office_id: 'o1', name: '夜間', sort_order: 3 }, undefined)
    expect(all('roster-group-form')).toHaveLength(0)
    expect(h.shifts).toHaveBeenCalledTimes(2)
    expect(h.roster).toHaveBeenCalledTimes(2)
    await press('roster-group-edit', 1)
    expect(value('roster-group-form-name')).toBe('土日')
    await find('roster-group-form-name').setValue('週末')
    await submit('roster-group-form')
    expect(h.saveGroup.mock.lastCall).toEqual([{ office_id: 'o1', name: '週末', sort_order: 2 }, 'g2'])
    await press('roster-group-edit', 0)
    await press('roster-group-form-cancel')
    expect(all('roster-group-form')).toHaveLength(0)
  })

  it('★ グループは「グループのシフトも消えます」と確かめてから消す (やめれば消さない)', async () => {
    await mount()
    const ask = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true)
    vi.stubGlobal('confirm', ask)
    await press('roster-group-delete', 0)
    expect(h.deleteGroup).not.toHaveBeenCalled()
    await press('roster-group-delete', 0)
    expect(ask.mock.lastCall![0]).toContain('グループ「平日」を消しますか')
    expect(ask.mock.lastCall![0]).toContain('グループのシフトも消えます')
    expect(h.deleteGroup).toHaveBeenCalledWith('g1')
    expect(h.shifts).toHaveBeenCalledTimes(2)
    expect(h.roster).toHaveBeenCalledTimes(2)
  })

  it('シフトの無いグループは案内を出し、その日のグループに選ぶと保存は押せない', async () => {
    h.shifts.mockResolvedValue({ offices: OFFICES, groups: [...GROUPS, group('g3', '祝日', 3)], shifts: SHIFTS })
    await mount()
    expect(all('roster-group-empty')).toHaveLength(1)
    expect(all('roster-group')[2]!.findAll('[data-testid="roster-group-empty"]')).toHaveLength(1)
    await day('2026-12-01').trigger('click')
    await flushPromises()
    await choose('roster-edit-group', 'g3')
    expect(all('roster-edit-no-shift')).toHaveLength(1)
    expect(find('roster-save').attributes('disabled')).toBeDefined()
  })

  it('★ シフトはグループの見出しの「シフトを足す」でそのグループに足し (並び順は今の最大 + 1)、直すときにグループを替えられる (グループなしにも)。終わり <= 始まりは入力中も「翌日まで」', async () => {
    await mount()
    await press('roster-shift-add', 1)
    expect(options('roster-shift-group')).toEqual(['平日', '土日', 'グループなし'])
    expect(value('roster-shift-group')).toBe('g2')
    expect(value('roster-shift-order')).toBe('4')
    expect(find('roster-shift-save').attributes('disabled')).toBeDefined()
    await find('roster-shift-name').setValue(' C ')
    await find('roster-shift-start').setValue('22:00')
    await find('roster-shift-end').setValue('06:00')
    expect(all('roster-shift-form-overnight')).toHaveLength(1)
    await submit('roster-shift-form')
    expect(h.saveShift).toHaveBeenCalledWith({ office_id: 'o1', group_id: 'g2', name: 'C', start: '22:00', end: '06:00', sort_order: 4 }, undefined)
    expect(all('roster-shift-form')).toHaveLength(0)
    expect(h.shifts).toHaveBeenCalledTimes(2)
    await press('roster-shift-edit', 1)
    expect(value('roster-shift-group')).toBe('g1')
    expect(all('roster-shift-form-overnight')).toHaveLength(1)
    await find('roster-shift-end').setValue('23:00')
    expect(all('roster-shift-form-overnight')).toHaveLength(0)
    await find('roster-shift-group').setValue('')
    await submit('roster-shift-form')
    expect(h.saveShift.mock.lastCall).toEqual([{ office_id: 'o1', group_id: null, name: 'B', start: '17:00', end: '23:00', sort_order: 2 }, 'B'])
    await press('roster-shift-edit', 0)
    await press('roster-shift-cancel')
    expect(all('roster-shift-form')).toHaveLength(0)
  })

  it('グループなしのシフトを直すときは「グループなし」から始まり、グループなしの見出しの「シフトを足す」もグループなしで足す', async () => {
    h.shifts.mockResolvedValue({ offices: OFFICES, groups: GROUPS, shifts: WITH_NONE })
    await mount()
    await press('roster-shift-edit', 3)
    expect(value('roster-shift-group')).toBe('')
    await choose('roster-shift-group', 'g1')
    await submit('roster-shift-form')
    expect(h.saveShift.mock.lastCall).toEqual([{ office_id: 'o1', group_id: 'g1', name: 'N', start: '10:00', end: '19:00', sort_order: 4 }, 'N'])
    await press('roster-shift-add', 2)
    expect(value('roster-shift-group')).toBe('')
  })

  it.each([
    ['invalid_time', '始まり・終わりの時刻を確かめてください'],
    ['invalid_text', '名前を確かめてください (空にはできません)'],
    ['invalid_group', 'グループが見つかりません。画面を閉じて開き直してください'],
    ['too_many', '保存できませんでした'],
  ])('シフトの保存の 400 %s はそう出し、入力は残す', async (code, text) => {
    await mount()
    await press('roster-shift-edit', 0)
    h.saveShift.mockRejectedValueOnce(new Error(`API エラー (400): {"error":"${code}"}`))
    await submit('roster-shift-form')
    expect(find('roster-error').text()).toBe(text)
    expect(all('roster-shift-form')).toHaveLength(1)
  })

  it('グループの保存の 400 invalid_text はそう出し、入力は残す。コードの無い失敗は「保存できませんでした」', async () => {
    await mount()
    await press('roster-group-edit', 0)
    h.saveGroup.mockRejectedValueOnce(new Error('API エラー (400): {"error":"invalid_text"}'))
    await submit('roster-group-form')
    expect(find('roster-error').text()).toBe('名前を確かめてください (空にはできません)')
    expect(all('roster-group-form')).toHaveLength(1)
    h.saveGroup.mockRejectedValueOnce(new Error('通信できません'))
    await submit('roster-group-form')
    expect(find('roster-error').text()).toBe('保存できませんでした')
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

  it('グループもシフトも無い営業所は案内を出し、選んだ日のグループは出さず、保存・写しは押せない', async () => {
    h.shifts.mockResolvedValue({ offices: OFFICES, groups: [], shifts: [] })
    await mount()
    expect(all('roster-shift-empty')).toHaveLength(1)
    expect(all('roster-group')).toHaveLength(0)
    await day('2026-12-01').trigger('click')
    await flushPromises()
    expect(all('roster-edit-group')).toHaveLength(0)
    expect(all('roster-edit-no-shift')).toHaveLength(1)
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
