import { describe, it, expect } from 'vitest'
import type { ApiEmployee, MeasurementMark, PhoneCall, TenkoSession } from '~/types'
import { buildMeasureRows, indexPeople, isMeasure, legacyMeasures, sessionMeasures } from '~/utils/measure-rows'
import { callName, callerKey, sortByCaller } from '~/utils/phone-call-nth'

const employee = (id: string, code: string | null, name: string, department: string | null = null) => ({ id, code, name, department }) as ApiEmployee
const people = indexPeople(
  [employee('e1', ' 9001 ', '架空 太郎', '架空営業所'), employee('e2', null, '架空 花子', '別の営業所')],
  [{ source: 'ichiban_dept', code: '1', name: '架空営業所', short_name: '架' }, { source: 'ichiban_dept', code: '2', name: '別の営業所', short_name: null }, { source: 'ichiban_dept', code: '3', name: null, short_name: '空' }],
)
const session = (extra: Partial<TenkoSession>) => ({
  id: 's1', employee_id: 'e1', measurement_id: 'm1', alcohol_value: 0, alcohol_tested_at: '2026-12-20T00:00:05Z', started_at: '2026-12-20T00:00:00Z', created_at: '2026-12-19T23:59:59Z', ...extra,
}) as TenkoSession
const legacy = (time: string, extra: { code?: string, name?: string, alcohol?: string, kind?: string } = {}) => {
  const { code, name, alcohol, kind } = { code: '9001', name: '', alcohol: '0.000', kind: '対面', ...extra }
  return [time, code, name, '', '', alcohol, '', '', '', '', kind]
}

describe('sessionMeasures', () => {
  it('★ アルコールの値の在る点呼だけを、社員番号と名前を付けて出す。0 でなければ赤', () => {
    const got = sessionMeasures([
      session({}),
      session({ id: 's2', measurement_id: 'm2', alcohol_value: 0.12 }),
      session({ id: 's3', measurement_id: 'm3', alcohol_value: null }),
      session({ id: 's4', measurement_id: null, employee_id: 'e2' }),
      session({ id: 's5', measurement_id: null, employee_id: 'gone', alcohol_tested_at: null }),
      session({ id: 's6', measurement_id: null, alcohol_tested_at: null, started_at: null }),
    ], people)
    expect(got.map(m => [m.id, m.ref, m.employee_code, m.employee_name, m.alcohol, m.alert, m.started_at])).toEqual([
      ['session s1', 's1', '9001', '架空 太郎', '0.000', false, '2026-12-20T00:00:05Z'],
      ['session s2', 's2', '9001', '架空 太郎', '0.120', true, '2026-12-20T00:00:05Z'],
      ['session s4', 's4', null, '架空 花子', '0.000', false, '2026-12-20T00:00:05Z'],
      ['session s5', 's5', null, null, '0.000', false, '2026-12-20T00:00:00Z'],
      ['session s6', 's6', '9001', '架空 太郎', '0.000', false, '2026-12-19T23:59:59Z'],
    ])
  })

  it('★ 中断から再開した点呼は、元の点呼の 1 行だけにする (渡される順によらない)', () => {
    const child = session({ id: 'child', started_at: '2026-12-20T01:00:00Z' })
    for (const list of [[child, session({})], [session({}), child]]) expect(sessionMeasures(list, people).map(m => m.ref)).toEqual(['s1'])
  })
})

describe('legacyMeasures', () => {
  it('★ 社員番号と時刻から鍵を作り、点検は除く。社員番号か時刻の読めない行は数える', () => {
    const { measures, unreadable } = legacyMeasures([
      legacy('2026/12/20 06:00:01'), legacy('2026/12/20 5:04', { code: '7777', name: '名簿に無い人', alcohol: '0.100' }), legacy('2026/12/20 04:00:00', { code: '7778' }),
      legacy('2026/12/20 03:00:00', { code: '99999999', kind: '点検' }), legacy('読めない'), legacy('2026/99/20 06:00:00'), legacy('2026/12/20 06:00:00', { code: '' }),
    ], people)
    expect(measures.map(m => [m.ref, m.started_at, m.employee_id, m.employee_code, m.employee_name, m.alcohol, m.alert])).toEqual([
      ['9001 2026/12/20 06:00:01', '2026-12-19T21:00:01.000Z', 'e1', '9001', '架空 太郎', '0.000', false],
      ['7777 2026/12/20 05:04:00', '2026-12-19T20:04:00.000Z', null, '7777', '名簿に無い人', '0.100', true],
      ['7778 2026/12/20 04:00:00', '2026-12-19T19:00:00.000Z', null, '7778', null, '0.000', false],
    ])
    expect(unreadable).toBe(3)
  })

  it('★ 1 回の測定に点呼が 2 つ付いた記録は 1 行。値が違えば、順によらず赤いほう', () => {
    const [ok, ng] = [legacy('2026/12/20 06:00:00'), legacy('2026/12/20 06:00:00', { alcohol: '0.100' })]
    for (const [rows, want] of [[[ok, ok], '0.000'], [[ok, ng], '0.100'], [[ng, ok], '0.100'], [[ng, ng], '0.100']] as const) {
      expect(legacyMeasures([...rows], people).measures.map(m => m.alcohol)).toEqual([want])
    }
  })
})

describe('buildMeasureRows', () => {
  const mark = (extra: Partial<MeasurementMark>): MeasurementMark => ({
    source: 'legacy', ref: '9001 2026/12/20 07:00:00', employee_code: '9001', employee_name: '架空 太郎', measured_at: '2026-12-19T22:00:00Z', tenko_kinds: ['pre'], vehicle: null, ...extra,
  })
  const car = { at: '2026-12-19T22:10:00Z', vehicle_name: '車両1' }

  it('★ 印・車両・営業所を付けて新しい順に並べる。読めていない測定も、印が在れば値なしで出す', () => {
    const measures = [
      ...legacyMeasures([legacy('2026/12/20 06:00:00'), legacy('2026/12/20 06:30:00'), legacy('2026/12/20 06:45:00', { code: '7777' })], people).measures,
      ...sessionMeasures([session({ employee_id: 'e2' })], people),
    ]
    const marks = new Map([
      mark({ ref: '9001 2026/12/20 06:00:00', measured_at: '2026-12-19T21:00:00Z', vehicle: car }), mark({}),
      mark({ source: 'session', ref: 'gone', employee_code: null, employee_name: null, measured_at: '2026-12-19T20:00:00Z', tenko_kinds: ['post'] }),
    ].map(m => [`${m.source} ${m.ref}`, m]))
    const rows = buildMeasureRows(measures, marks, new Map([['legacy 9001 2026/12/20 06:30:00', car], ['legacy 7777 2026/12/20 06:45:00', null]]), people)
    expect(rows.map(r => [r.ref, r.alcohol, r.tenko_kinds, r.position, r.employee_id, r.employee_department, r.employee_office])).toEqual([
      // まだ印を聞いていない測定には、印のボタンを出さない
      ['s1', '0.000', undefined, null, 'e2', '別の営業所', null],
      ['9001 2026/12/20 07:00:00', null, ['pre'], null, 'e1', '架空営業所', '架'],
      ['7777 2026/12/20 06:45:00', '0.000', [], null, null, null, null],
      ['9001 2026/12/20 06:30:00', '0.000', [], car, 'e1', '架空営業所', '架'],
      ['9001 2026/12/20 06:00:00', '0.000', ['pre'], car, 'e1', '架空営業所', '架'],
      ['gone', null, ['post'], null, null, null, null],
    ])
  })

  it('印の載せる日付を行に付ける (無ければ null)', () => {
    const marks = new Map([mark({ ref: 'a', sheet_date: '2026-12-19' }), mark({ ref: 'b', measured_at: '2026-12-19T21:00:00Z' })].map(m => [`${m.source} ${m.ref}`, m]))
    expect(buildMeasureRows([], marks, new Map(), people).map(r => [r.ref, r.sheet_date])).toEqual([['a', '2026-12-19'], ['b', null]])
  })

  it('★ 同じ人の着信と測定は同じ人とみなす。社員が決まらなければ社員番号、それも無ければ誰か分からない', () => {
    const call = { source: 'auto', id: 'c1', caller_number: '0300000000', employee_id: 'e1', employee_name: '架空 太郎' } as PhoneCall
    const rows = buildMeasureRows([
      ...legacyMeasures([legacy('2026/12/20 06:00:00'), legacy('2026/12/20 05:00:00', { code: '7777' })], people).measures,
      ...sessionMeasures([session({ employee_id: 'e2' })], people),
    ], new Map([['session x', mark({ source: 'session', ref: 'x', employee_code: null, employee_name: null, measured_at: '2026-12-19T19:00:00Z' })]]), new Map(), people)
    expect(rows.map(r => [callerKey(r), callName(r)])).toEqual([['employee e2', '架空 花子'], ['employee e1', '架空 太郎'], ['code 7777', '7777'], [null, '社員不明']])
    expect(callerKey(call)).toBe('employee e1')
    expect([call, ...rows].map(isMeasure)).toEqual([false, true, true, true, true])
    expect(sortByCaller([...rows, call], false).slice(-1)[0]).toBe(rows[3])
  })
})
