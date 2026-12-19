// 旧アルコール検知機の .dat の復号と表への組み立て (Refs ippoan/alc-app#1114)
import { describe, it, expect } from 'vitest'
import {
  ALCOHOL_COLUMN, buildLegacyAlcTable, describeSkippedFiles, filterLegacyAlcRows, fitLegacyAlcRows, isLegacyAlcoholAlert,
  LEGACY_ALC_HEADERS, mergeLegacyAlcReplies, splitCsvLine, type LegacyAlcReply,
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
    const { rows, unreadable } = build(datFile(datLine({ 42: '"速度注意,車間注意"' })))
    expect(unreadable).toBe(0)
    expect(rows).toEqual([[
      '2026/12/18 08:05', '1001', '見本太郎', '見本営業所', '業務前', '0.000', 'OK', '08:10', '点呼花子', '速度注意,車間注意',
    ]])
    expect(rows[0]).toHaveLength(LEGACY_ALC_HEADERS.length)
    expect(LEGACY_ALC_HEADERS[ALCOHOL_COLUMN]).toBe('アルコール値')
  })

  it('★ 写真名・動画名・確認項目・機種は行に入れない', () => {
    const line = datLine({ 9: 'photo.jpg', 10: 'movie.avi', 12: '確認', 37: 'MODEL' })
    expect(JSON.stringify(build(datFile(line)))).not.toMatch(/photo|movie|確認|MODEL/)
  })

  it('後は業務後、知らない値はそのまま', () => {
    const { rows } = build(datFile(datLine({ 6: '09:00', 32: '後' }), datLine({ 6: '08:00', 32: '中間' })))
    expect(rows.map(r => r[4])).toEqual(['業務後', '中間'])
  })

  it('★ 全ファイルを合わせ、行全体が同じものは 1 件に畳む。1 か所でも違えば別の記録', () => {
    const same = datLine()
    const { rows } = build(datFile(same, datLine({ 1: '1002' })), datFile(same, datLine({ 4: '0.050' })))
    expect(rows.map(r => `${r[1]} ${r[5]}`).sort()).toEqual(['1001 0.000', '1001 0.050', '1002 0.000'])
  })

  it('測定日時の新しい順 (桁の揃わない時刻も)', () => {
    const { rows } = build(datFile(
      datLine({ 6: '9:05' }), datLine({ 6: '10:00' }), datLine({ 5: '2026/12/19', 6: '0:01' }),
    ))
    expect(rows.map(r => r[0])).toEqual(['2026/12/19 0:01', '2026/12/18 10:00', '2026/12/18 9:05'])
  })

  it('★ 42 列でない行と復号できないファイルは数える。ほかの行は出す。空行は数えない', () => {
    const { rows, unreadable } = build(datFile('1001,途中まで', '', datLine(), `${datLine()},余り`), '***')
    expect(rows).toHaveLength(1)
    expect(unreadable).toBe(3)
  })

  it('囲みの閉じ忘れは次の行に及ばない', () => {
    const { rows, unreadable } = build(datFile(datLine({ 3: '"閉じ忘れ' }), datLine()))
    expect(rows).toHaveLength(1)
    expect(unreadable).toBe(1)
  })
})

describe('isLegacyAlcoholAlert', () => {
  it.each([['0.000', false], ['0', false], ['0.001', true], ['0.15', true], ['', true], ['測定不能', true]])('%s → %s', (v, alert) => {
    expect(isLegacyAlcoholAlert(v)).toBe(alert)
  })
})

describe('filterLegacyAlcRows', () => {
  const { rows } = build(datFile(datLine({ 2: '見本　太郎' }), datLine({ 1: '2002', 2: '試験次郎' })))
  it.each([
    ['', ['1001', '2002']],
    ['見本太郎', ['1001']],
    ['２００', ['2002']],
    ['居ない', []],
  ])('「%s」', (q, codes) => {
    expect(filterLegacyAlcRows(rows, q).map(r => r[1]).sort()).toEqual(codes)
  })
})

describe('fitLegacyAlcRows', () => {
  const rows = [['新しい', 'a'], ['中', 'b'], ['古い', 'c']]
  it('★ 収まらなければ古い行から落とし、落とした数を返す', () => {
    expect(fitLegacyAlcRows(rows, 1000)).toEqual({ rows, dropped: 0 })
    const max = JSON.stringify(rows.slice(0, 2)).length + 1
    const fitted = fitLegacyAlcRows(rows, max)
    expect(fitted).toEqual({ rows: rows.slice(0, 2), dropped: 1 })
    expect(JSON.stringify(fitted.rows).length).toBeLessThanOrEqual(max)
    expect(fitLegacyAlcRows(rows, 5)).toEqual({ rows: [], dropped: 3 })
  })
})

describe('mergeLegacyAlcReplies', () => {
  const ok = (over: Partial<Extract<LegacyAlcReply, { ok: true }>['result']>): LegacyAlcReply =>
    ({ done: true, ok: true, result: { rows: [], unreadable: 0, skipped: [], dropped: 0, read_at: '2026-12-19T01:00:00.000Z', ...over } })

  it('★ 2 台の表を新しい順に合わせ、読めなかった PC の理由は別に返す。時刻は古いほう', () => {
    expect(mergeLegacyAlcReplies([
      ok({ rows: [['2026/12/18 08:00']], unreadable: 1, skipped: ['x'], dropped: 2, read_at: '2026-12-19T01:00:05.000Z' }),
      ok({ rows: [['2026/12/18 09:00']], unreadable: 2, dropped: 1 }),
      { done: true, ok: false, reason: 'だめ' },
      { done: false },
    ])).toEqual({
      result: { rows: [['2026/12/18 09:00'], ['2026/12/18 08:00']], unreadable: 3, skipped: ['x'], dropped: 3, read_at: '2026-12-19T01:00:00.000Z' },
      errors: ['だめ'],
    })
  })

  it('どの PC も読めなければ表は無い', () => {
    expect(mergeLegacyAlcReplies([{ done: true, ok: false, reason: 'だめ' }])).toEqual({ result: null, errors: ['だめ'] })
  })
})

describe('describeSkippedFiles', () => {
  it('本数と理由 (同じ理由は 1 つ)。無ければ空', () => {
    expect(describeSkippedFiles([])).toBe('')
    expect(describeSkippedFiles(['a', 'b', 'a'])).toBe('読めなかったファイルが 3 本あります (a、b)')
  })
})
