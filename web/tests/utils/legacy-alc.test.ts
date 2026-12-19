// 旧アルコール検知機の .dat の復号と表への組み立て (Refs ippoan/alc-app#1114)
import { describe, it, expect } from 'vitest'
import {
  buildLegacyAlcTable, filterLegacyAlcRecords, isLegacyAlcoholAlert, lastLegacyAlcUpload, splitCsvLine,
  type LegacyAlcStoredFile,
} from '~/utils/legacy-alc'
import { datFile, datLine } from '../helpers/legacy-alc'

const build = (...data: string[]) => buildLegacyAlcTable(data.map(d => ({ data: d })))

describe('splitCsvLine', () => {
  it.each([
    ['a,b,', ['a', 'b', '']],
    ['"a,b",c', ['a,b', 'c']],
    ['"a""b",c', ['a"b', 'c']],
    ['"",c', ['', 'c']],
    ['a"b,c', ['a"b', 'c']],
    ['"a"b,c', ['ab', 'c']],
  ])('%s', (line, cells) => {
    expect(splitCsvLine(line)).toEqual(cells)
  })
})

describe('buildLegacyAlcTable', () => {
  it('★ Shift_JIS の 42 列を列の番号どおりに読む (囲みの中のカンマは区切らない)', () => {
    const { records, unreadable } = build(datFile(datLine({ 42: '"速度注意,車間注意"' })))
    expect(unreadable).toBe(0)
    expect(records).toEqual([{
      key: expect.any(String),
      measuredAt: '2026/12/18 08:05', employeeCode: '1001', name: '見本太郎', office: '見本営業所', alcohol: '0.000',
      timing: '業務前', judgment: 'OK', tenkoTime: '08:10', tenkoManager: '点呼花子', instruction: '速度注意,車間注意',
    }])
  })

  it('後は業務後、知らない値はそのまま', () => {
    const { records } = build(datFile(datLine({ 6: '09:00', 32: '後' }), datLine({ 6: '08:00', 32: '中間' })))
    expect(records.map(r => r.timing)).toEqual(['業務後', '中間'])
  })

  it('★ 全ファイルを合わせ、行全体が同じものは 1 件に畳む。1 か所でも違えば別の記録', () => {
    const same = datLine()
    const { records } = build(datFile(same, datLine({ 1: '1002' })), datFile(same, datLine({ 4: '0.050' })))
    expect(records.map(r => `${r.employeeCode} ${r.alcohol}`).sort()).toEqual(['1001 0.000', '1001 0.050', '1002 0.000'])
  })

  it('測定日時の新しい順 (桁の揃わない時刻も)', () => {
    const { records } = build(datFile(
      datLine({ 6: '9:05' }), datLine({ 6: '10:00' }), datLine({ 5: '2026/12/19', 6: '0:01' }),
    ))
    expect(records.map(r => r.measuredAt)).toEqual(['2026/12/19 0:01', '2026/12/18 10:00', '2026/12/18 9:05'])
  })

  it('★ 42 列でない行と復号できないファイルは数える。ほかの行は出す。空行は数えない', () => {
    const { records, unreadable } = build(datFile('1001,途中まで', '', datLine(), `${datLine()},余り`), '***')
    expect(records).toHaveLength(1)
    expect(unreadable).toBe(3)
  })

  it('囲みの閉じ忘れは次の行に及ばない', () => {
    const { records, unreadable } = build(datFile(datLine({ 3: '"閉じ忘れ' }), datLine()))
    expect(records).toHaveLength(1)
    expect(unreadable).toBe(1)
  })
})

describe('isLegacyAlcoholAlert', () => {
  it.each([['0.000', false], ['0', false], ['0.001', true], ['0.15', true], ['', true], ['測定不能', true]])('%s → %s', (v, alert) => {
    expect(isLegacyAlcoholAlert(v)).toBe(alert)
  })
})

describe('filterLegacyAlcRecords', () => {
  const { records } = build(datFile(datLine({ 2: '見本　太郎' }), datLine({ 1: '2002', 2: '試験次郎' })))
  it.each([
    ['', ['1001', '2002']],
    ['見本太郎', ['1001']],
    ['２００', ['2002']],
    ['居ない', []],
  ])('「%s」', (q, codes) => {
    expect(filterLegacyAlcRecords(records, q).map(r => r.employeeCode).sort()).toEqual(codes)
  })
})

describe('lastLegacyAlcUpload', () => {
  const file = (uploaded_at: string): LegacyAlcStoredFile => ({ device_id: 'd', folder: 'tdata', date: '20261218', data: '', uploaded_at })
  it('一番新しい時刻。無ければ null', () => {
    expect(lastLegacyAlcUpload([])).toBeNull()
    expect(lastLegacyAlcUpload([file('2026-12-18T02:00:00Z'), file('2026-12-19T01:00:00Z'), file('2026-12-17T01:00:00Z')]))
      .toBe('2026-12-19T01:00:00Z')
  })
})
