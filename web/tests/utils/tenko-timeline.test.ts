import { describe, expect, it } from 'vitest'
import type { DtakoOperation, DtakoVehicleLog } from '~/types'
import { operationBars, stateBars, timelineMarks } from '~/utils/tenko-timeline'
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
      { kind: 'work', left: 50, width: 12.5, title: '積み 12:00〜15:00' }, { kind: 'break', left: 62.5, width: 12.5, title: '休憩 15:00〜18:00' },
    ])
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
