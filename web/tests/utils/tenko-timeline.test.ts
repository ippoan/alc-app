import { describe, expect, it } from 'vitest'
import type { DtakoOperation, DtakoVehicleLog } from '~/types'
import { neighborStrips, operationBars, stateBars, timelineMarks } from '~/utils/tenko-timeline'
import { fakeCall } from '../helpers/tenko-book'

const DAY = '2026-12-20'
const log = (at: string, AllState: string) => ({ DataDateTime: `2026-12-${at}:00+09:00`, AllState }) as DtakoVehicleLog
const op = (departure_at: string | null, return_at: string | null) => ({ departure_at, return_at }) as DtakoOperation
const entry = (id: string, at: string, extra: object = {}) => fakeCall(id, new Date(`2026-12-${at}:00+09:00`).toISOString(), extra)

describe('stateBars', () => {
  it('★ 運転・休憩・休息・その他を日本時間の 1 日の割合の帯にし、運行外・運行終了・状態なしの間は空ける', () => {
    const logs = [log('20T00:00', '休息'), log('20T06:00', '運転'), log('20T12:00', '積み'), log('20T15:00', '休憩'), log('20T18:00', '運行終了'), log('20T19:00', ''), log('20T20:00', '運行外'), log('20T21:00', '運転')]
    expect(stateBars(logs, DAY)).toEqual([
      { kind: 'rest', left: 0, width: 25, title: '休息 00:00〜06:00' }, { kind: 'drive', left: 25, width: 25, title: '運転 06:00〜12:00' },
      { kind: 'load', left: 50, width: 12.5, title: '積み 12:00〜15:00' }, { kind: 'break', left: 62.5, width: 12.5, title: '休憩 15:00〜18:00' },
    ])
  })
})

describe('stateBars の種類', () => {
  it('★ 開始の点はその状態、終了の点の後は停車など。高速道・専用道の出入りは運転、知らない状態は停車など', () => {
    const states = ['運転', '積み開始', '積み', '積み終了', '高速道開始', '高速道終了', '専用道開始', '停車', '降し開始', '降し', '降し終了', '休憩開始', '休息開始', '運行開始', '知らない']
    const logs = [...states, '運行外'].map((s, i) => log(`20T${String(i).padStart(2, '0')}:00`, s))
    expect(stateBars(logs, DAY).map(b => b.kind)).toEqual(['drive', 'load', 'load', 'work', 'drive', 'drive', 'drive', 'work', 'unload', 'unload', 'work', 'break', 'rest', 'work', 'work'])
  })
})

describe('operationBars', () => {
  it('★ 壁時計の時刻をその日の中に切って帯にする。出発・帰着が無い物・掛からない物は出さない', () => {
    expect(operationBars([
      op('2026-12-19T20:00:00Z', '2026-12-20T06:00:00Z'), op('2026-12-20T18:00:00Z', '2026-12-21T06:00:00Z'),
      op(null, '2026-12-20T06:00:00Z'), op('2026-12-20T06:00:00Z', null), op('2026-12-18T06:00:00Z', '2026-12-19T06:00:00Z'),
    ], DAY)).toEqual([{ left: 0, width: 25 }, { left: 75, width: 25 }])
  })
})

describe('timelineMarks', () => {
  const marks = (entries: Parameters<typeof timelineMarks>[0]) => timelineMarks(entries, DAY).map(m => [m.id, `${m.symbol}${m.kinds} ${m.time}`, m.left, m.lane, m.toLeft])

  it('★ 電話は ☎、測定は ◆。印の字を付け、「×」だけの物は出さない', () => {
    expect(marks([
      entry('a', '20T06:00', { tenko_kinds: ['pre'] }), entry('b', '20T12:00', { tenko_kinds: ['pre', 'post'] }), entry('c', '20T18:00', { source: 'session', tenko_kinds: ['mid'] }),
      entry('x', '20T09:00', { tenko_kinds: ['skip'] }), entry('n', '20T00:00'),
    ])).toEqual([['c', '◆中 18:00', 75, 0, false], ['b', '☎終始 12:00', 50, 0, false], ['a', '☎始 06:00', 25, 0, false], ['n', '☎ 00:00', 0, 0, false]])
  })

  it('★ 名札が重なれば段を分け、右の端は線の左に出す。早い物ほど (右の端は遅い物ほど) 上の段', () => {
    expect(marks([entry('a', '20T12:00'), entry('b', '20T12:30'), entry('c', '20T13:12'), entry('d', '20T22:48'), entry('e', '20T23:24')]).map(([id, , , lane, toLeft]) => [id, lane, toLeft]))
      .toEqual([['d', 0, true], ['e', 1, true], ['c', 0, false], ['b', 1, false], ['a', 2, false]])
  })

  it('別の日から移した物は、端に日付を付けて出す', () => {
    expect(marks([entry('p', '19T23:50'), entry('q', '21T00:10')])).toEqual([['q', '☎ 12/21 00:10', 100, 0, true], ['p', '☎ 12/19 23:50', 0, 0, false]])
  })
})

describe('neighborStrips', () => {
  const run = (driver_id: string, car: number, from: string, to: string) => ({ ...op(`2026-12-${from}:00Z`, `2026-12-${to}:00Z`), driver_id, vehicle_name: `架空100か${car}`, total_distance: 100 })
  const on = (car: number) => ({ position: { vehicle_name: `架空100か${car}`, at: '', address: null, speed: null } })
  const ops = [run('e1', 78, '19T06:00', '19T18:00'), run('e2', 56, '19T06:00', '19T18:00')]
  const strips = (people: string[], entries: Parameters<typeof neighborStrips>[3], operations = ops) =>
    neighborStrips('56', '2026-12-19', new Set(people), entries, operations).map(s => [s.key, s.entries.map(c => c.id), s.operations.length])

  it('★ その乗務員が、その日に乗っていた車ごとに出す。ほかの人・ほかの日の物は入れず、車の分からない電話は 1 本目に', () => {
    expect(strips(['e1'], [
      entry('a', '19T07:00', { employee_id: 'e1', ...on(56) }), entry('b', '19T20:00', { employee_id: 'e1', ...on(90) }), entry('c', '19T21:00', { employee_id: 'e1' }),
      entry('x', '19T07:00', { employee_id: 'e2', ...on(56) }), entry('n', '19T07:00', on(56)), entry('y', '20T07:00', { employee_id: 'e1', ...on(56) }),
    ])).toEqual([['78', ['a', 'c'], 1], ['90', ['b'], 0]])
  })

  it('乗務員が分からない行は同じ車の物を出し、何も無い日も同じ車の 1 本を出す', () => {
    expect(strips([], [entry('x', '19T07:00', { employee_id: 'e2', ...on(56) }), entry('z', '19T07:00', on(78))])).toEqual([['56', ['x'], 1]])
    expect(strips(['e9'], [])).toEqual([['56', [], 0]])
  })
})
