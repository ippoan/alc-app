// 旧アルコール検知機の .dat の復号と表への組み立て (Refs ippoan/alc-app#1114)
import { describe, it, expect } from 'vitest'
import {
  ALCOHOL_COLUMN, buildLegacyAlcTable, describeSkippedFiles, fillLegacyAlcNames, filterLegacyAlcRows, fitLegacyAlcRows,
  hasUnnamedLegacyAlcRow, isLegacyAlcoholAlert, LEGACY_ALC_COLUMNS, legacyAlcCell, legacyAlcDates, mergeLegacyAlcReplies, splitCsvLine, type LegacyAlcReply,
} from '~/utils/legacy-alc'
import { datFile, datLine, measureLine } from '../helpers/legacy-alc'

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
      '2026/12/18 08:05', '1001', '見本太郎', '見本営業所', '業務前', '0.000', 'OK', '08:10', '点呼花子', '速度注意,車間注意', 'IT点呼',
    ]])
    expect(rows[0]).toHaveLength(LEGACY_ALC_COLUMNS.length)
    expect(LEGACY_ALC_COLUMNS.find(c => c.index === ALCOHOL_COLUMN)!.label).toBe('アルコール値')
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

  it('★ 42 列でも 10 列でもない行と復号できないファイルは数える。ほかの行は出す。空行は数えない', () => {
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

describe('10 列の行 (対面)', () => {
  it('★ 日付のシリアル値と時刻の割合を日時にし、無い項目は空にする', () => {
    const { rows, unreadable } = build(datFile(measureLine({ time: '8.215278E-02', alcohol: '.062' })))
    expect(unreadable).toBe(0)
    expect(rows).toEqual([['2026/12/18 01:58:18', '2001', '', '', '', '0.062', '', '', '', '', '対面']])
  })

  it.each([['0', '00:00:00'], ['.999999', '23:59:59'], ['0.5', '12:00:00']])('時刻 %s → %s', (time, text) => {
    expect(build(datFile(measureLine({ time }))).rows[0]![0]).toBe(`2026/12/18 ${text}`)
  })

  it.each([
    ['コードが無い', { code: '' }], ['日付が数値でない', { day: 'x' }], ['日付が空', { day: '' }], ['日付が整数でない', { day: '46374.5' }],
    ['時刻が空', { time: '' }], ['時刻が 1 以上', { time: '1' }], ['時刻が負', { time: '-0.1' }], ['時刻が数値でない', { time: 'x' }],
  ])('★ %s行は読めなかった行に数える', (_name, over) => {
    expect(build(datFile(measureLine(over), measureLine()))).toMatchObject({ rows: [expect.anything()], unreadable: 1 })
  })

  it.each([['0', '0.000'], ['.062', '0.062'], ['.1', '0.100'], ['.0004', '0.0004'], ['', ''], ['測定不能', '測定不能']])(
    '★ アルコール値 %s → %s (3 桁にそろえるが、桁の落ちる値を 0 に見せない)', (alcohol, text) => {
      expect(build(datFile(measureLine({ alcohol }))).rows[0]![ALCOHOL_COLUMN]).toBe(text)
    })

  it('★ 同じ写真名が 42 列に在れば 42 列だけ残す (順番・フォルダ・大文字小文字に関係なく)。写真名は返さない', () => {
    const { rows } = build(
      datFile(measureLine({ photo: 'SAME.JPG', code: '1001' }), measureLine({ photo: 'other.jpg' }), measureLine({ photo: '' })),
      datFile(datLine({ 9: 'D:\\photo\\same.jpg' }), datLine({ 9: '', 6: '07:00' })),
    )
    expect(rows.map(r => `${r[1]} ${r[10]}`).sort()).toEqual(['1001 IT点呼', '1001 IT点呼', '2001 対面', '2001 対面'])
    expect(JSON.stringify(rows)).not.toMatch(/jpg/i)
  })

  it('★ 42 列どうしは写真名が同じでも両方残す。10 列の全く同じ行は 1 件に畳む', () => {
    const same = measureLine()
    const { rows } = build(datFile(datLine({ 8: '08:10' }), datLine({ 8: '08:20' }), same), datFile(same))
    expect(rows.map(r => `${r[10]} ${r[7]}`).sort()).toEqual(['IT点呼 08:10', 'IT点呼 08:20', '対面 '])
  })

  it('★ コード 99999999 はどちらの形でも、値に関係なく「点検」として出し、氏名は空', () => {
    const { rows, unreadable } = build(datFile(
      measureLine({ code: '99999999' }), measureLine({ code: '99999999', alcohol: '.25', photo: 'x' }), datLine({ 1: '99999999' }),
    ))
    expect(unreadable).toBe(0)
    expect(rows.map(r => `${r[10]} [${r[2]}] ${r[ALCOHOL_COLUMN]}`).sort()).toEqual(['点検 [] 0.000', '点検 [] 0.000', '点検 [] 0.250'])
  })
})

describe('legacyAlcCell', () => {
  it('★ 種別の無い行 (古い画面の返事) は IT点呼 (点検のコードなら点検)。ほかの足りない列は空', () => {
    expect(legacyAlcCell(['t', '1001'], 10)).toBe('IT点呼')
    expect(legacyAlcCell(['t', '99999999'], 10)).toBe('点検')
    expect(legacyAlcCell(['t', '1001'], 9)).toBe('')
    expect(legacyAlcCell(['t', '1001'], 1)).toBe('1001')
  })
})

describe('isLegacyAlcoholAlert', () => {
  const row = (alcohol: string, code = '1001') => ['t', code, '', '', '', alcohol]
  it.each([['0.000', false], ['0', false], ['0.001', true], ['0.15', true], ['', true], ['測定不能', true]])('%s → %s', (v, alert) => {
    expect(isLegacyAlcoholAlert(row(v))).toBe(alert)
  })
  it.each([['0.000', false], ['0.250', false], ['', true], ['測定不能', true]])('★ 点検は数値でないときだけ: %s → %s', (v, alert) => {
    expect(isLegacyAlcoholAlert(row(v, '99999999'))).toBe(alert)
  })
})

describe('氏名の補い', () => {
  const rows = [['t5', '1', ''], ['t4', '1', '新しい名'], ['t3', '1', '古い名'], ['t2', '2', ''], ['t1', '3', ''], ['t0', '99999999', '']]
  it('★ 同じコードの IT点呼 の氏名 (新しいほう) → 社員の一覧 → 空のまま。点検には補わない', () => {
    const names = new Map([['1', '一覧の名'], ['2', '対面の人'], ['99999999', '点検用']])
    expect(fillLegacyAlcNames(rows, names).map(r => r[2])).toEqual(['新しい名', '新しい名', '古い名', '対面の人', '', ''])
    expect(rows[0]![2]).toBe('')
  })
  it('氏名の無い人が残っているか (点検は数えない)', () => {
    expect(hasUnnamedLegacyAlcRow(rows)).toBe(true)
    expect(hasUnnamedLegacyAlcRow([['t', '1', '名'], ['t', '99999999', '']])).toBe(false)
  })
})

describe('filterLegacyAlcRows', () => {
  const { rows } = build(datFile(
    datLine({ 2: '見本　太郎' }), datLine({ 1: '2002', 2: '試験次郎', 5: '2026/12/17' }), measureLine({ code: '3003' }), measureLine({ code: '99999999' }),
  ))
  const codes = (by: Partial<Parameters<typeof filterLegacyAlcRows>[1]>) =>
    filterLegacyAlcRows(rows, { query: '', kind: '', date: '', ...by }).map(r => r[1]).sort()
  it.each([
    ['', ['1001', '2002', '3003', '99999999']], ['見本太郎', ['1001']], ['２００', ['2002']], ['居ない', []],
  ])('氏名・コード「%s」', (query, expected) => {
    expect(codes({ query })).toEqual(expected)
  })
  it('★ 種別と測定日で絞り、重ねて効く', () => {
    expect(codes({ kind: 'IT点呼' })).toEqual(['1001', '2002'])
    expect(codes({ kind: '対面' })).toEqual(['3003'])
    expect(codes({ kind: '点検' })).toEqual(['99999999'])
    expect(legacyAlcDates(rows)).toEqual(['2026/12/18', '2026/12/17'])
    expect(codes({ date: '2026/12/17' })).toEqual(['2002'])
    expect(codes({ date: '2026/12/17', kind: '対面' })).toEqual([])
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
      ok({ rows: [['2026/12/18 09:00']], unreadable: 2, dropped: 1, failures: ['2 つ目'] }),
      { done: true, ok: false, reason: 'だめ' },
      { done: false },
    ])).toEqual({
      result: { rows: [['2026/12/18 09:00'], ['2026/12/18 08:00']], unreadable: 3, skipped: ['x'], failures: ['2 つ目'], dropped: 3, read_at: '2026-12-19T01:00:00.000Z' },
      errors: ['だめ'],
    })
  })

  it('★ 別の返事に在る全く同じ行は 1 件に。1 つの返事の中の同じ行はそのまま', () => {
    const a = ['2026/12/18 09:00', '1'], b = ['2026/12/18 08:00', '2']
    expect(mergeLegacyAlcReplies([ok({ rows: [a, a] }), ok({ rows: [a, b] })]).result!.rows).toEqual([a, a, b])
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
