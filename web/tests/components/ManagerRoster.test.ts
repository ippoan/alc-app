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
/** 日のグループ: 12/1・3・8・9 = 平日、2 = 削除済みの旧、5 = 土日。ほかは未定 */
const DAYS = [['2026-12-01', 'g1'], ['2026-12-02', 'gx'], ['2026-12-03', 'g1'], ['2026-12-05', 'g2'], ['2026-12-08', 'g1'], ['2026-12-09', 'g1']]
  .map(([date, group_id]) => ({ date: date!, group_id: group_id! }))
const ROSTER: Roster = {
  groups: [group('g1', '平日', 1), group('g2', '土日', 2), group('gx', '旧', 0, 'o1', true)],
  days: DAYS,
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
  const setMode = async (m: string) => { await body.find(`[data-mode="${m}"]`).trigger('click'); await flushPromises() }
  const click = async (...dates: string[]) => { for (const d of dates) await day(d).trigger('click'); await flushPromises() }
  const disabled = (date: string) => day(date).attributes('disabled') !== undefined
  const block = (date: string) => day(date).findAll('[data-testid="roster-day-block"]').map(l => l.text())
  const texts = (id: string) => all(id).map(b => b.text())
  const sent = () => h.saveRoster.mock.calls.map(([b]) => b)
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
    expect(all('roster-assign')).toHaveLength(0)
  })

  it('★ 日の枠にその日のグループの札 (グループごとの色) と、そのグループの全シフトを「シフト名: 略称 (無ければ苗字)」で出す (居なければ「—」)', async () => {
    await mount()
    expect(dayGroup('2026-12-01')).toEqual(['平日'])
    expect(lines('2026-12-01')).toEqual(['A: 管理', 'B: 監'])
    expect(lines('2026-12-03')).toEqual(['A: 退職', 'B: —'])
    expect(lines('2026-12-08')).toEqual(['A: —', 'B: —'])
    expect(dayGroup('2026-12-05')).toEqual(['土日'])
    expect(lines('2026-12-05')).toEqual(['E: 監'])
    const cls = (date: string) => day(date).find('[data-testid="roster-day-group"]').classes()
    expect(cls('2026-12-01')).toContain('bg-blue-100')
    expect(cls('2026-12-05')).toContain('bg-amber-100')
    // 削除済みのグループは「(削除済み)」の灰色の札。削除済みのシフトは勤務割が残っていれば出す
    expect(dayGroup('2026-12-02')).toEqual(['旧 (削除済み)'])
    expect(cls('2026-12-02')).toContain('bg-gray-100')
    expect(lines('2026-12-02')).toEqual(['old (削除済み): 管理'])
    // 未定の日は札なしで、入っている行 (グループなしのシフト・知らないシフト) だけ
    expect(dayGroup('2026-12-04')).toEqual([])
    expect(lines('2026-12-04')).toEqual([': 管理'])
    expect(dayGroup('2026-12-07')).toEqual([])
    expect(lines('2026-12-07')).toEqual(['N: 管理'])
    expect(lines('2026-12-06')).toEqual([])
    // 削除済みのシフトは登録欄には出ない
    expect(all('roster-shift').map(r => r.find('span').text())).toEqual(['A', 'B', 'E'])
  })

  it('グループが 7 つ以上なら札の色は初めから繰り返す', async () => {
    const many = Array.from({ length: 7 }, (_, i) => group(`h${i}`, `G${i}`, i))
    h.shifts.mockResolvedValue({ offices: OFFICES, groups: many, shifts: [] })
    h.roster.mockResolvedValue({ groups: many, shifts: [], days: [{ date: '2026-12-01', group_id: 'h6' }], entries: [] })
    await mount()
    expect(day('2026-12-01').find('[data-testid="roster-day-group"]').classes()).toContain('bg-blue-100')
  })

  it('★ タブは「グループ」「人から」「日から」で、初めはグループ。タブを替えると選んだ日は外れる', async () => {
    await mount()
    expect(texts('roster-mode')).toEqual(['グループ', '人から', '日から'])
    expect(find('roster-group-mode').exists()).toBe(true)
    expect(body.find('[data-mode="group"]').attributes('aria-selected')).toBe('true')
    await click('2026-12-01')
    expect(all('roster-assign')).toHaveLength(1)
    await setMode('day')
    expect(body.find('[data-mode="day"]').attributes('aria-selected')).toBe('true')
    expect(all('roster-assign')).toHaveLength(0)
    expect(all('roster-edit')).toHaveLength(0)
    expect(all('roster-weekday')).toHaveLength(0)
    expect(find('roster-hint').text()).toBe('日を押すと選びます (もう一度押すと外れます)。')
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
    expect(all('roster-assign')).toHaveLength(1)
    await press('roster-target-group', 0)
    await press('roster-group-add')
    await find('roster-office').setValue('o2')
    await flushPromises()
    expect(h.roster.mock.lastCall).toEqual(['o2', '2026-11-01', '2026-11-30'])
    expect(all('roster-assign')).toHaveLength(0)
    // 営業所を替えると、選んだグループは外れる
    await press('roster-day', 0)
    expect(find('roster-group-save').attributes('disabled')).toBeDefined()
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
    h.roster.mockResolvedValueOnce({ ...ROSTER, days: [{ date: '2027-03-01', group_id: 'g1' }], entries: [entry('2027-03-01', 'A', 'm1', '管理 一郎')] })
    await press('roster-next-month')
    late(ROSTER)
    lateFail(new Error('遅れた失敗'))
    await flushPromises()
    expect(find('roster-month').text()).toBe('2027年3月')
    expect(lines('2027-03-01')).toEqual(['A: 管理', 'B: —'])
    expect(all('roster-error')).toHaveLength(0)
    h.roster.mockRejectedValueOnce(new Error('500'))
    await press('roster-prev-month')
    expect(find('roster-error').text()).toBe('勤務割を読めませんでした')
    expect(all('roster-day-line')).toHaveLength(0)
    expect(all('roster-day-group')).toHaveLength(0)
  })

  it('★ グループ: 日を押して選び (もう一度で外す)、曜日の見出しでその月の列を選ぶ (全部選んであれば外す)。「月〜金」「土日」も同じ', async () => {
    await mount()
    expect(readReloadContext().blocked).toBe(0)
    await click('2026-12-01', '2026-12-02', '2026-12-02')
    expect(readReloadContext().blocked).toBe(1)
    expect(find('roster-selected').text()).toBe('12/1 (1 日) をグループを選んでください')
    expect(find('roster-group-save').attributes('disabled')).toBeDefined()
    // 火曜の列 (12/1・8・15・22・29)。12/1 は選んであるので残りを足す
    await press('roster-weekday', 1)
    expect(find('roster-selected').text()).toBe('12/1・12/8・12/15・12/22・12/29 (5 日) をグループを選んでください')
    await press('roster-weekday', 1)
    expect(all('roster-assign')).toHaveLength(0)
    await press('roster-pick-weekend')
    expect(find('roster-selected').text()).toBe('12/5・12/6・12/12・12/13・12/19・12/20・12/26・12/27 (8 日) をグループを選んでください')
    await press('roster-pick-weekend')
    await press('roster-pick-weekdays')
    expect(find('roster-selected').text()).toContain('(23 日)')
    await press('roster-unselect')
    expect(all('roster-assign')).toHaveLength(0)
  })

  it('★ グループ: グループを選んで保存すると、選んだ日に group_id 付き・entries 0 件で 1 回送り、月を読み直す。勤務割が消えない日だけなら確かめない', async () => {
    await mount()
    const ask = vi.fn()
    vi.stubGlobal('confirm', ask)
    expect(texts('roster-target-group')).toEqual(['平日', '土日'])
    await click('2026-12-08', '2026-12-06')
    await press('roster-target-group', 0)
    expect(find('roster-target-group').classes()).toContain('bg-blue-600')
    expect(find('roster-selected').text()).toBe('12/6・12/8 (2 日) を「平日」にします')
    await press('roster-group-save')
    expect(ask).not.toHaveBeenCalled()
    expect(sent()).toEqual([{ office_id: 'o1', group_id: 'g1', dates: ['2026-12-06', '2026-12-08'], entries: [] }])
    expect(h.roster).toHaveBeenCalledTimes(2)
    expect(all('roster-assign')).toHaveLength(0)
  })

  it('★ グループ: 前のグループのシフトの勤務割が消える日を含むと「N 日ぶん M 件の勤務割が消えます」と確かめる (やめれば送らない)', async () => {
    await mount()
    const ask = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true)
    vi.stubGlobal('confirm', ask)
    await click('2026-12-01', '2026-12-05', '2026-12-08')
    await press('roster-target-group', 1)
    await press('roster-group-save')
    expect(ask.mock.lastCall![0]).toBe('1 日ぶん 2 件の勤務割が消えます。よろしいですか')
    expect(h.saveRoster).not.toHaveBeenCalled()
    expect(all('roster-assign')).toHaveLength(1)
    await press('roster-group-save')
    expect(sent()).toEqual([{ office_id: 'o1', group_id: 'g2', dates: ['2026-12-01', '2026-12-05', '2026-12-08'], entries: [] }])
  })

  it('★ グループ: 「未定に戻す」は group_id null で送り、グループ付きのシフトの勤務割が消える件数を確かめる', async () => {
    await mount()
    const ask = vi.fn().mockReturnValue(true)
    vi.stubGlobal('confirm', ask)
    await click('2026-12-01', '2026-12-05', '2026-12-07')
    await press('roster-target-none')
    expect(find('roster-target-none').classes()).toContain('bg-gray-600')
    expect(find('roster-selected').text()).toBe('12/1・12/5・12/7 (3 日) をグループ未定に戻します')
    await press('roster-group-save')
    expect(ask.mock.lastCall![0]).toBe('2 日ぶん 3 件の勤務割が消えます。よろしいですか')
    expect(sent()).toEqual([{ office_id: 'o1', group_id: null, dates: ['2026-12-01', '2026-12-05', '2026-12-07'], entries: [] }])
  })

  it('★ 人から: 人 (略称 ?? 苗字) とシフト (「グループ名: シフト名」。グループなしは出さない) を選ぶまで日は押せない', async () => {
    h.shifts.mockResolvedValue({ offices: OFFICES, groups: GROUPS, shifts: WITH_NONE })
    await mount()
    await setMode('person')
    expect(texts('roster-person')).toEqual(['管理', '監'])
    expect(texts('roster-person-shift')).toEqual(['平日: A', '平日: B', '土日: E'])
    expect(disabled('2026-12-08')).toBe(true)
    await press('roster-person', 1)
    expect(find('roster-person').classes()).not.toContain('bg-blue-600')
    expect(all('roster-person')[1]!.classes()).toContain('bg-blue-600')
    expect(disabled('2026-12-08')).toBe(true)
    await press('roster-person-shift', 0)
    expect(find('roster-person-shift').classes()).toContain('bg-blue-600')
    expect(disabled('2026-12-08')).toBe(false)
  })

  it('★ 人から: ほかのグループの日・グループ未定の日は薄くして押せず、枠に理由を出す。選んだシフトの行を強調する', async () => {
    await mount()
    await setMode('person')
    await press('roster-person', 1)
    await press('roster-person-shift', 0)
    expect([disabled('2026-12-05'), block('2026-12-05')]).toEqual([true, ['土日の日']])
    expect(day('2026-12-05').classes()).toContain('opacity-40')
    expect([disabled('2026-12-06'), block('2026-12-06')]).toEqual([true, ['グループ未定']])
    expect([disabled('2026-12-02'), block('2026-12-02')]).toEqual([true, ['旧の日']])
    expect([disabled('2026-12-01'), block('2026-12-01')]).toEqual([false, []])
    const strong = (date: string) => day(date).findAll('[data-testid="roster-day-line"]').filter(l => l.classes().includes('font-bold')).map(l => l.text())
    expect(strong('2026-12-01')).toEqual(['A: 管理'])
    await press('roster-person-shift', 2)
    expect(disabled('2026-12-05')).toBe(false)
    expect(disabled('2026-12-01')).toBe(true)
    expect(block('2026-12-01')).toEqual(['平日の日'])
  })

  it('★ 人から: もう入っている日は「入っている」色、押すと「外す」。別の人の日は「田中 → 佐藤」、空きは「— → 佐藤」。保存ボタンに日数と内訳', async () => {
    await mount()
    await setMode('person')
    await press('roster-person', 0)
    await press('roster-person-shift', 0)
    expect(day('2026-12-01').find('[data-testid="roster-day-on"]').text()).toBe('入っている')
    expect(day('2026-12-01').classes()).toContain('bg-green-50')
    expect(day('2026-12-03').findAll('[data-testid="roster-day-on"]')).toHaveLength(0)
    expect(day('2026-12-08').classes()).toContain('hover:bg-gray-50')
    await click('2026-12-01')
    expect(day('2026-12-01').findAll('[data-testid="roster-day-on"]')).toHaveLength(0)
    expect(lines('2026-12-01')).toEqual(['A: 管理 (外す)', 'B: 監'])
    expect(find('roster-person-save').text()).toBe('保存 (1 日 (うち外す 1 日))')
    await click('2026-12-03', '2026-12-08')
    expect(lines('2026-12-03')).toEqual(['A: 退職 → 管理', 'B: —'])
    expect(lines('2026-12-08')).toEqual(['A: — → 管理', 'B: —'])
    expect(find('roster-person-save').text()).toBe('保存 (3 日 (うち上書き 1 日・外す 1 日))')
    await click('2026-12-01')
    expect(find('roster-person-save').text()).toBe('保存 (2 日 (うち上書き 1 日))')
    await click('2026-12-03')
    expect(find('roster-person-save').text()).toBe('保存 (1 日)')
    await press('roster-unselect')
    expect(all('roster-person-edit')).toHaveLength(0)
  })

  it('★ 人から: 保存は group_id 無しで、入れる日 (その人) と外す日 (null) を分けて送る。保存の後も人とシフトは残り、人を替えると押した日は外れる', async () => {
    await mount()
    await setMode('person')
    await press('roster-person', 0)
    await press('roster-person-shift', 0)
    await click('2026-12-08', '2026-12-01', '2026-12-03')
    await press('roster-person-save')
    expect(sent()).toEqual([
      { office_id: 'o1', dates: ['2026-12-03', '2026-12-08'], entries: [{ shift_id: 'A', employee_id: 'm1' }] },
      { office_id: 'o1', dates: ['2026-12-01'], entries: [{ shift_id: 'A', employee_id: null }] },
    ])
    expect(sent()[0]).not.toHaveProperty('group_id')
    expect(h.roster).toHaveBeenCalledTimes(2)
    expect(all('roster-person-edit')).toHaveLength(0)
    expect(all('roster-person')[0]!.classes()).toContain('bg-blue-600')
    expect(find('roster-person-shift').classes()).toContain('bg-blue-600')
    // 外すだけ・入れるだけなら 1 回
    h.saveRoster.mockClear()
    await click('2026-12-01')
    await press('roster-person-save')
    expect(sent()).toEqual([{ office_id: 'o1', dates: ['2026-12-01'], entries: [{ shift_id: 'A', employee_id: null }] }])
    h.saveRoster.mockClear()
    await click('2026-12-09')
    await press('roster-person-save')
    expect(sent()).toEqual([{ office_id: 'o1', dates: ['2026-12-09'], entries: [{ shift_id: 'A', employee_id: 'm1' }] }])
    await click('2026-12-09')
    await press('roster-person', 1)
    expect(all('roster-person-edit')).toHaveLength(0)
  })

  it('★ 人から: 日のグループに無いシフトの 400 invalid_day_group はそう出し、押した日は残す', async () => {
    await mount()
    await setMode('person')
    await press('roster-person', 0)
    await press('roster-person-shift', 0)
    await click('2026-12-08')
    h.saveRoster.mockRejectedValueOnce(new Error('API エラー (400): {"error":"invalid_day_group"}'))
    await press('roster-person-save')
    expect(find('roster-error').text()).toBe('その日のグループに無いシフトです。グループを確かめてください')
    expect(all('roster-person-edit')).toHaveLength(1)
  })

  it('★ 日から: 日を押すと選び、もう一度で外す。選んだ日のグループのシフトを出し、1 日だけならその日の勤務割が初めから入る (一覧にいない人も)', async () => {
    await mount()
    await setMode('day')
    await click('2026-12-01')
    expect(readReloadContext().blocked).toBe(1)
    expect(find('roster-selected').text()).toBe('12/1 (1 日)平日')
    expect(pickRows()).toEqual(['A', 'B'])
    expect(all('roster-pick')[0]!.findAll('option').map(o => o.text())).toEqual(['(空ける)', '管理 (管理 一郎)', '監 (監督　花子)'])
    expect(picks()).toEqual(['m1', 'm2'])
    await click('2026-12-08')
    expect(find('roster-selected').text()).toBe('12/1・12/8 (2 日)平日')
    expect(picks()).toEqual(['', ''])
    await click('2026-12-01', '2026-12-08', '2026-12-05')
    expect(find('roster-edit-group').text()).toBe('土日')
    expect(pickRows()).toEqual(['E'])
    expect(picks()).toEqual(['m2'])
    await click('2026-12-05', '2026-12-03')
    expect(picks()).toEqual(['gone', ''])
    expect(all('roster-pick')[0]!.findAll('option').map(o => o.text())[1]).toBe('退職 (一覧にいない人)')
    // 削除済みのグループの日はシフトが無い
    await click('2026-12-03', '2026-12-02')
    expect(find('roster-edit-group').text()).toBe('旧 (削除済み)')
    expect(find('roster-edit-no-shift').text()).toBe('先にシフトを足してください。')
    await press('roster-unselect')
    expect(all('roster-edit')).toHaveLength(0)
  })

  it('★ 日から: グループの違う日 (未定も) を混ぜて選ぶと「グループが同じ日だけ選んでください」で保存を止める', async () => {
    await mount()
    await setMode('day')
    await click('2026-12-01', '2026-12-05')
    expect(find('roster-edit-mixed').text()).toBe('グループが同じ日だけ選んでください')
    expect(all('roster-edit-group')).toHaveLength(0)
    expect(all('roster-pick-row')).toHaveLength(0)
    expect(find('roster-save').attributes('disabled')).toBeDefined()
    await click('2026-12-05', '2026-12-06')
    expect(all('roster-edit-mixed')).toHaveLength(1)
  })

  it('★ 日から: 選んだ日の全部に group_id 無しで 1 回で保存し (空けるは null)、月を読み直す', async () => {
    await mount()
    await setMode('day')
    await click('2026-12-09', '2026-12-08')
    await pick(1, 'm2')
    await press('roster-save')
    expect(sent()).toEqual([{ office_id: 'o1', dates: ['2026-12-08', '2026-12-09'], entries: [{ shift_id: 'A', employee_id: null }, { shift_id: 'B', employee_id: 'm2' }] }])
    expect(sent()[0]).not.toHaveProperty('group_id')
    expect(h.roster).toHaveBeenCalledTimes(2)
    expect(all('roster-edit')).toHaveLength(0)
  })

  it('★ 日から: 未定の日はグループなしのシフトを出して保存する', async () => {
    h.shifts.mockResolvedValue({ offices: OFFICES, groups: GROUPS, shifts: WITH_NONE })
    await mount()
    await setMode('day')
    await click('2026-12-07')
    expect(find('roster-edit-group').text()).toBe('グループ未定')
    expect(pickRows()).toEqual(['N'])
    expect(picks()).toEqual(['m1'])
    await press('roster-save')
    expect(sent()).toEqual([{ office_id: 'o1', dates: ['2026-12-07'], entries: [{ shift_id: 'N', employee_id: 'm1' }] }])
  })

  it.each([
    ['invalid_employee', '保存できませんでした'],
    ['invalid_group', 'グループが見つかりません。画面を閉じて開き直してください'],
    ['invalid_day_group', 'その日のグループに無いシフトです。グループを確かめてください'],
  ])('日から: 勤務割の保存の 400 %s はそう出し、選んだ日は残す', async (code, text) => {
    await mount()
    await setMode('day')
    await click('2026-12-01')
    h.saveRoster.mockRejectedValueOnce(new Error(`API エラー (400): {"error":"${code}"}`))
    await press('roster-save')
    expect(find('roster-error').text()).toBe(text)
    expect(all('roster-edit')).toHaveLength(1)
  })

  it('★ 日から: 「前の日を写す」は選んだ日を早い順に、前の日のグループ (group_id 付き) と勤務割で上書きし (続けて選んだ日は写した後の物)、前の日が未定・削除済みのグループの日は飛ばす', async () => {
    await mount()
    await setMode('day')
    h.roster.mockResolvedValueOnce({
      ...ROSTER,
      days: [{ date: '2026-12-01', group_id: 'g1' }, { date: '2026-12-05', group_id: 'g2' }, { date: '2026-12-09', group_id: 'gx' }],
      entries: [entry('2026-12-01', 'A', 'm1', '管理 一郎'), entry('2026-12-05', 'E', 'm2', '監督　花子'), entry('2026-12-07', 'N', 'm1', '管理 一郎')],
    })
    await click('2026-12-03', '2026-12-02', '2026-12-06', '2026-12-08', '2026-12-10')
    await press('roster-copy-prev')
    expect(h.roster.mock.calls[1]).toEqual(['o1', '2026-12-01', '2026-12-09'])
    expect(sent()).toEqual([
      { office_id: 'o1', group_id: 'g1', dates: ['2026-12-02'], entries: [{ shift_id: 'A', employee_id: 'm1' }, { shift_id: 'B', employee_id: null }] },
      { office_id: 'o1', group_id: 'g1', dates: ['2026-12-03'], entries: [{ shift_id: 'A', employee_id: 'm1' }, { shift_id: 'B', employee_id: null }] },
      { office_id: 'o1', group_id: 'g2', dates: ['2026-12-06'], entries: [{ shift_id: 'E', employee_id: 'm2' }] },
    ])
    expect(h.roster).toHaveBeenCalledTimes(3)
    expect(all('roster-edit')).toHaveLength(0)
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
    await find('roster-group-form-order').setValue('2')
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

  it('シフトの無いグループは案内を出し、その日を日からで選ぶと保存は押せない', async () => {
    h.shifts.mockResolvedValue({ offices: OFFICES, groups: [...GROUPS, group('g3', '祝日', 3)], shifts: SHIFTS })
    h.roster.mockResolvedValue({ ...ROSTER, groups: [...ROSTER.groups, group('g3', '祝日', 3)], days: [{ date: '2026-12-01', group_id: 'g3' }] })
    await mount()
    expect(all('roster-group-empty')).toHaveLength(1)
    expect(all('roster-group')[2]!.findAll('[data-testid="roster-group-empty"]')).toHaveLength(1)
    await setMode('day')
    await click('2026-12-01')
    expect(find('roster-edit-no-shift').text()).toBe('先にシフトを足してください。')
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
    await find('roster-shift-order').setValue('2')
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

  it('グループもシフトも無い営業所は案内を出し、グループ・人から・日からとも入れられない', async () => {
    h.shifts.mockResolvedValue({ offices: OFFICES, groups: [], shifts: [] })
    await mount()
    expect(all('roster-shift-empty')).toHaveLength(1)
    expect(all('roster-group')).toHaveLength(0)
    expect(find('roster-group-mode-empty').text()).toBe('先にグループを足してください。')
    expect(all('roster-target-group')).toHaveLength(0)
    await setMode('person')
    expect(find('roster-person-no-shift').text()).toBe('先にグループとシフトを足してください。')
    await setMode('day')
    await click('2026-12-06')
    expect(find('roster-edit-no-shift').text()).toBe('グループ未定の日です。「グループ」で日にグループを割り当ててください。')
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
