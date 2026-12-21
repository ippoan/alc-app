import { describe, expect, it } from 'vitest'
import type { ManagerRoster, ManagerRosterEntry, ManagerShift } from '~/types'
import { dayGroupId, isOvernight, managerOnDuty, mergeRosters, monthDatesOn, monthRange, monthWeeks, personDayBlock, personPlan, rosterChunks, rosterLoss, shiftMonth, weekdayIndex } from '~/utils/manager-roster'

const shift = (id: string, start: string, end: string, sort_order = 1, deleted = false): ManagerShift =>
  ({ id, office_id: 'o1', group_id: null, name: id, start, end, sort_order, deleted })
const entry = (date: string, shift_id: string, name: string, short_name: string | null = null): ManagerRosterEntry =>
  ({ date, shift_id, employee_id: `e-${name}`, name, short_name })
/** 日本時間の `YYYY-MM-DD HH:MM` の ISO */
const at = (jst: string) => new Date(`${jst.replace(' ', 'T')}:00+09:00`).toISOString()

describe('点呼の時刻の運行管理者', () => {
  const day = shift('A', '08:00', '17:00', 1)
  const night = shift('B', '17:00', '08:00', 2)
  const roster: ManagerRoster = {
    groups: [],
    shifts: [day, night],
    entries: [
      entry('2026-12-01', 'B', '夜勤 一郎', '夜'),
      entry('2026-12-02', 'A', '日勤 花子', '日'),
      entry('2026-12-02', 'B', '遅番 次郎'),
    ],
  }
  it('★ 当日の日勤のシフトは始まり以後・終わりより前', () => {
    expect(managerOnDuty(roster, at('2026-12-02 08:00'))).toBe('日')
    expect(managerOnDuty(roster, at('2026-12-02 16:59'))).toBe('日')
  })
  it('★ 前日の夜勤が当日の朝に当たる (終わりより前まで)', () => {
    expect(managerOnDuty(roster, at('2026-12-02 00:00'))).toBe('夜')
    expect(managerOnDuty(roster, at('2026-12-02 07:59'))).toBe('夜')
  })
  it('★ 当日の夜勤は始まり以後 (日付が変わるまで)。略称が無い人は苗字', () => {
    expect(managerOnDuty(roster, at('2026-12-02 17:00'))).toBe('遅番')
    expect(managerOnDuty(roster, at('2026-12-02 23:59'))).toBe('遅番')
  })
  it('★ 勤務割が無い時刻は空 (前日の夜勤が終わった後・前日の日勤は翌日に掛からない)', () => {
    expect(managerOnDuty(roster, at('2026-12-01 10:00'))).toBe('')
    expect(managerOnDuty(roster, at('2026-12-03 09:00'))).toBe('')
    expect(managerOnDuty({ groups: [], shifts: [day], entries: [entry('2026-12-01', 'A', '日勤 花子')] }, at('2026-12-02 07:00'))).toBe('')
    expect(managerOnDuty({ groups: [], shifts: [], entries: [entry('2026-12-02', 'X', '不明 太郎')] }, at('2026-12-02 09:00'))).toBe('')
    expect(managerOnDuty({ groups: [], shifts: [], entries: [] }, at('2026-12-02 09:00'))).toBe('')
  })
  it('★ 重なれば並び順の小さい方 (削除済みのシフトも過去の勤務割として当てる)', () => {
    const r: ManagerRoster = {
      groups: [],
      shifts: [shift('late', '09:00', '18:00', 5), shift('early', '06:00', '12:00', 2, true)],
      entries: [entry('2026-12-02', 'late', '遅い 人', '遅'), entry('2026-12-02', 'early', '早い 人', '早')],
    }
    expect(managerOnDuty(r, at('2026-12-02 10:00'))).toBe('早')
    expect(managerOnDuty(r, at('2026-12-02 13:00'))).toBe('遅')
    // 当日に当たれば前日の夜勤は見ない
    const both: ManagerRoster = { groups: [], shifts: [night, shift('C', '00:00', '09:00', 9)], entries: [entry('2026-12-01', 'B', '夜勤 一郎', '夜'), entry('2026-12-02', 'C', '朝 番', '朝')] }
    expect(managerOnDuty(both, at('2026-12-02 07:00'))).toBe('朝')
  })
  it('終わり <= 始まりは翌日まで', () => {
    expect([isOvernight(day), isOvernight(night), isOvernight({ start: '00:00', end: '00:00' })]).toEqual([false, true, true])
  })
})

describe('日のグループ', () => {
  const g1 = { id: 'g1', office_id: 'o1', name: '平日', sort_order: 1 }
  const roster = {
    groups: [g1],
    days: [{ date: '2026-12-01', group_id: 'g1' }, { date: '2026-12-02', group_id: 'gx' }],
    shifts: [{ ...shift('A', '08:00', '17:00'), group_id: 'g1' }, { ...shift('E', '09:00', '18:00'), group_id: 'g2' }, shift('N', '08:00', '17:00')],
    entries: [
      entry('2026-12-01', 'A', 'a'), entry('2026-12-01', 'E', 'e'), entry('2026-12-01', 'N', 'n'), entry('2026-12-01', 'X', 'x'),
      entry('2026-12-02', 'A', 'a'), entry('2026-12-03', 'N', 'n'), entry('2026-12-04', 'E', 'e'),
    ],
  }
  it('★ 日のグループの行から引く (勤務割からは推定しない)。行が無い日は undefined (未定)', () => {
    expect(dayGroupId(roster, '2026-12-01')).toBe('g1')
    expect(dayGroupId(roster, '2026-12-03')).toBeUndefined()
  })
  it('★ グループを替えると消えるのは、選んだ日のほかのグループ・グループなし・知らないシフトの行', () => {
    expect(rosterLoss(roster, ['2026-12-01', '2026-12-02'], 'g1')).toEqual({ days: 1, entries: 3 })
    expect(rosterLoss(roster, ['2026-12-01', '2026-12-04'], 'g2')).toEqual({ days: 1, entries: 3 })
    expect(rosterLoss(roster, ['2026-12-05'], 'g1')).toEqual({ days: 0, entries: 0 })
  })
  it('★ 未定に戻すと消えるのは、グループ付きのシフトの行 (グループなし・知らないシフトは残る)', () => {
    expect(rosterLoss(roster, ['2026-12-01', '2026-12-03', '2026-12-04'], null)).toEqual({ days: 2, entries: 3 })
  })
  it('★ 人からで押せないのは、未定の日と、ほかのグループの日 (名前の分からないグループも)', () => {
    expect(personDayBlock(roster, '2026-12-01', { group_id: 'g1' })).toBe('')
    expect(personDayBlock(roster, '2026-12-03', { group_id: 'g1' })).toBe('グループ未定')
    expect(personDayBlock(roster, '2026-12-01', { group_id: 'g2' })).toBe('平日の日')
    expect(personDayBlock(roster, '2026-12-02', { group_id: 'g1' })).toBe('ほかのグループの日')
  })
  it('★ 人からの保存の中身: その人が入っている日は外し、ほかは入れる (別の人が入っていれば上書き)。日は早い順', () => {
    const r = { entries: [entry('2026-12-01', 'A', 'm1'), entry('2026-12-02', 'A', 'm2'), entry('2026-12-03', 'B', 'm1')] }
    expect(personPlan(r, 'e-m1', 'A', ['2026-12-03', '2026-12-02', '2026-12-01', '2026-12-04'])).toEqual({
      add: ['2026-12-02', '2026-12-03', '2026-12-04'], remove: ['2026-12-01'], overwrite: 1,
    })
  })
})

describe('読む範囲とカレンダー', () => {
  it('★ 62 日ずつに分ける', () => {
    expect(rosterChunks('2026-12-01', '2026-12-01')).toEqual([['2026-12-01', '2026-12-01']])
    expect(rosterChunks('2026-01-01', '2026-03-03')).toEqual([['2026-01-01', '2026-03-03']])
    expect(rosterChunks('2026-01-01', '2026-03-04')).toEqual([['2026-01-01', '2026-03-03'], ['2026-03-04', '2026-03-04']])
  })
  it('分けて読んだ勤務割を 1 つにする (グループ・シフトは同じ id を 1 つ)', () => {
    const a = shift('A', '08:00', '17:00')
    const g = { id: 'g1', office_id: 'o1', name: '平日', sort_order: 1, deleted: false }
    const m = mergeRosters([
      { groups: [g], shifts: [a], days: [{ date: '2026-12-01', group_id: 'g1' }], entries: [entry('2026-12-01', 'A', 'x')] },
      { groups: [g], shifts: [a], days: [{ date: '2026-12-02', group_id: 'g1' }], entries: [entry('2026-12-02', 'A', 'y')] },
    ])
    expect(m.groups).toEqual([g])
    expect(m.days.map(d => d.date)).toEqual(['2026-12-01', '2026-12-02'])
    expect(m.shifts).toEqual([a])
    expect(m.entries.map(e => e.date)).toEqual(['2026-12-01', '2026-12-02'])
  })
  it('月の初日と末日・月の移動 (年をまたぐ)', () => {
    expect(monthRange('2026-02')).toEqual({ from: '2026-02-01', to: '2026-02-28' })
    expect(monthRange('2026-12')).toEqual({ from: '2026-12-01', to: '2026-12-31' })
    expect([shiftMonth('2026-12', 1), shiftMonth('2026-01', -1)]).toEqual(['2027-01', '2025-12'])
  })
  it('★ 月曜始まりの週の格子 (月の外は null)', () => {
    // 2026-12-01 は火曜、31 日は木曜
    const w = monthWeeks('2026-12')
    expect(w).toHaveLength(5)
    expect(w[0]).toEqual([null, '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06'])
    expect(w[4]).toEqual(['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', null, null, null])
    // 2026-06-01 は月曜
    expect(monthWeeks('2026-06')[0]![0]).toBe('2026-06-01')
  })
  it('★ 曜日 (月曜 = 0) と、月の中のその曜日の日', () => {
    expect([weekdayIndex('2026-12-07'), weekdayIndex('2026-12-13')]).toEqual([0, 6])
    expect(monthDatesOn('2026-12', [5, 6])).toEqual(['2026-12-05', '2026-12-06', '2026-12-12', '2026-12-13', '2026-12-19', '2026-12-20', '2026-12-26', '2026-12-27'])
    expect(monthDatesOn('2026-12', [0])).toEqual(['2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28'])
  })
})
