import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IDBFactory } from 'fake-indexeddb'
import { saveHandle } from '~/utils/it-server-config'
import { strFromU8, unzipSync, zipSync as zip } from 'fflate'
import type { DtakoOperation, PhoneCall } from '~/types'
import { fakeBook, fakeCall, fakeFile, fakeFolder, onVehicle, type FakeSheet } from '../helpers/tenko-book'
import {
  addPrefecturePlace, addSources, dtakoVehicleKey, dtakoWallClockMs, isEmptyOperation, loadManagerSetting, saveManagerSetting, surname, entryDate, entryPlace, sheetDateOf, fillTenkoBook, filledBookName, loadPrefecturePlaces, loadSources, matchCalls, operationsOfDay,
  openTenkoBook, pickSheetDir, pickSheetFiles, placeName, readSources, readTenkoSheets, savePrefecturePlaces, saveSources, sheetVehicleKey, splitOperations, rowOperations,
  loadVehicleMemory, rememberVehicles, forgetVehicles, loadRememberedBooks, sheetsOfMemory, vehicleSheetsOf,
  type TenkoSource, type TimedEntry,
} from '~/utils/tenko-sheet'

// 46357 = 2026-12-01
const DAY = '2026-12-01'
const open = (sheets: FakeSheet[], extra?: Record<string, string>) => openTenkoBook('架空.xlsx', fakeBook(sheets, extra))
const hits = (names: string[], date: string) => readTenkoSheets(open(names.map(name => ({ name }))), date).map(s => s.name)
const asSources = (list: unknown[]) => list as TenkoSource[]

describe('車番', () => {
  it.each([['1234', '1234'], ['1234\n(90)', '1234'], ['０１２－３４(5)', '1234'], ['0', '0'], ['予備', ''], ['', '']])('Excel の %j は先頭の数字 %j', (a, key) => {
    expect(sheetVehicleKey(a)).toBe(key)
  })
  it.each([['架空100か1234', '1234'], ['架空100か12-34', '1234'], ['架空100か・・12', '12'], ['架空１００か００１２', '12'], ['架空', ''], ['', '']])('デジタコの %j は末尾の数字 %j', (name, key) => {
    expect(dtakoVehicleKey(name)).toBe(key)
  })
})

describe('覚えた車番の並び', () => {
  beforeEach(() => { globalThis.indexedDB = new IDBFactory() })
  const names = async (source: string) => (await loadRememberedBooks(source)).map(b => b.name)

  it('★ 登録ごとに、並びと Excel の中身を覚えて忘れる。同じ車番は最初の行の所に 1 つ。シートの名前の日付は除く', async () => {
    expect([await loadVehicleMemory(), await names('架空.xlsx')]).toEqual([[], []])
    const book = open([{ name: '㈱26.12.1', rows: [[56, '架空 太郎', '運行'], [1234], ['５６'], ['予備']] }, { name: '26.1201 支店', rows: [[78]] }, { name: '26.12.1(2)' }])
    const unused = openTenkoBook('別.xlsx', fakeBook([{ name: '26.12.2' }]))
    const sheets = vehicleSheetsOf(readTenkoSheets(book, DAY))
    const common = { book: '架空.xlsx', company: '架空運輸 点呼記録簿' }
    expect(sheets).toEqual([{ ...common, name: '(株)', keys: ['56', '1234'] }, { ...common, name: '支店', keys: ['78'] }])
    const one = await rememberVehicles([], { source: 'フォルダ', date: DAY, sheets }, [book, unused])
    const both = await rememberVehicles(one, { source: '架空.xlsx', date: DAY, sheets }, [book])
    expect(await loadVehicleMemory()).toEqual(both)
    expect(both.map(m => [m.source, m.hasExcel])).toEqual([['フォルダ', true], ['架空.xlsx', true]])
    expect(await loadRememberedBooks('フォルダ')).toEqual([book])
    expect(sheetsOfMemory(both[0]!).map(d => [d.book.name, d.sheets.map(s => s.rows.map(r => r.key))])).toEqual([['架空.xlsx', [['56', '1234'], ['78']]]])
    expect((await forgetVehicles(both, 'フォルダ')).map(m => m.source)).toEqual(['架空.xlsx'])
    expect([(await loadVehicleMemory()).length, await names('フォルダ'), await names('架空.xlsx')]).toEqual([1, [], ['架空.xlsx']])
  })

  it('★ 登録の全部をまとめて覚えていた頃の物を、ファイルごとに引き継ぐ。1 つを取り込み直す・忘れても、ほかは残る', async () => {
    const sheet = (book: string, keys: string[]) => ({ book, company: '架空運輸', name: '', keys })
    const old = { date: DAY, sheets: [sheet('有.xlsx', ['1']), sheet('株.xlsx', ['2']), sheet('有.xlsx', ['3'])] }
    await saveHandle(old, 'tenko-sheet-vehicle-order')
    expect((await loadVehicleMemory()).map(m => m.hasExcel)).toEqual([false, false])
    await saveHandle({ ...old, excelAt: '2026-12-01T08:00:00Z' }, 'tenko-sheet-vehicle-order')
    const bytes = fakeBook([{ name: '㈱26.12.1', rows: [[1]] }])
    await saveHandle(['有.xlsx', '株.xlsx'].map(name => ({ name, bytes })), 'tenko-sheet-remembered-books')
    const now = await loadVehicleMemory()
    expect(now.map(m => [m.source, m.date, m.hasExcel, m.sheets.map(s => s.keys)])).toEqual([['有.xlsx', DAY, true, [['1'], ['3']]], ['株.xlsx', DAY, true, [['2']]]])
    expect(await names('有.xlsx')).toEqual(['有.xlsx'])
    await forgetVehicles(now, '有.xlsx')
    expect([(await loadVehicleMemory()).map(m => m.source), await names('有.xlsx'), await names('株.xlsx')]).toEqual([['株.xlsx'], [], ['株.xlsx']])
  })
})

describe('シートの名前', () => {
  it('★ 書き方の違いと前後の印を受け、似た日付は拾わない。ブックの中の順に出す', () => {
    const names = ['㈱26.12.1', '（有）26.12.01', '26.1201支店', '(有) 26. 12.1 (2)', '２６．１２．１', '㈱26.12.10', '㈱26.12.11', '26.1.21', '㈱25.12.1', '原本1', '126.12.1']
    expect(hits(names, DAY)).toEqual(names.slice(0, 5))
    expect(hits(['26.1.2', '26.01.02', '26.0102', '26.12.2', '26.1.20'], '2026-01-02')).toEqual(['26.1.2', '26.01.02', '26.0102'])
  })
})

describe('シートを読む', () => {
  it('★ 12 行目から、A 列が数字で始まる行だけを Excel の順に読む', () => {
    const [s] = readTenkoSheets(open([
      { name: '原本' },
      { name: 'A&B26.12.1', rows: [[1234, '架空 太郎', '運行 & 待機'], ['', '番号なし'], ['56\n(90)'], ['予備'], [1234, '架空 次郎']] },
    ]), DAY)
    expect(s).toMatchObject({ name: 'A&B26.12.1', index: 1, company: '架空運輸 点呼記録簿', date: DAY })
    expect(s!.rows).toEqual([
      { row: 12, vehicle: '1234', key: '1234', driver: '架空 太郎', status: '運行 & 待機' },
      { row: 14, vehicle: '56\n(90)', key: '56', driver: '', status: '' },
      { row: 16, vehicle: '1234', key: '1234', driver: '架空 次郎', status: '' },
    ])
  })

  it('A3 が別の日ならその日付、日付でなければ null。場所が / で始まる目次も読み、実体の無いシートは飛ばす', () => {
    const sheets = readTenkoSheets(open([
      { name: '26.12.1', a3: '46358.5', path: '/xl/worksheets/sheet1.xml' }, { name: '26.12.1 (2)', a3: '-' }, { name: '26.12.1 (3)', path: 'nowhere.xml' },
    ]), DAY)
    expect(sheets.map(s => s.date)).toEqual(['2026-12-02', null])
  })

  it('場所の分からないシート・目次に無いシートは飛ばし、共有文字列の無いブックも読む', () => {
    const sheet = '<worksheet><sheetData><row r="12"><c r="A12"><v>12</v></c></row></sheetData></worksheet>'
    const book = open([], {
      'xl/workbook.xml': '<workbook><sheet name="26.12.1" r:id="a"/><sheet name="26.12.1" r:id="b"/><sheet name="26.12.1" r:id="none"/></workbook>',
      'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="a" Target="s.xml"/><Relationship Id="b"/></Relationships>',
      'xl/s.xml': sheet,
    })
    expect(readTenkoSheets(book, DAY)).toHaveLength(1)
    const files = unzipSync(book.bytes)
    delete files['xl/sharedStrings.xml']
    expect(openTenkoBook('x', zip(files)).shared).toEqual([])
  })

  it('Excel でない物は開かない', () => {
    expect(() => openTenkoBook('x', new Uint8Array([1, 2]))).toThrow()
    expect(() => openTenkoBook('x', zip({ 'a.txt': new Uint8Array(1) }))).toThrow('Excel のブックではありません')
    expect(() => openTenkoBook('x', zip({ 'xl/workbook.xml': new Uint8Array(1) }))).toThrow('Excel のブックではありません')
  })
})

describe('電話と照らす', () => {
  it('★ 同じ車番の 2 行には同じ電話を出し、当たらない電話は残りに入れる。どちらも早い順', () => {
    const sheets = readTenkoSheets(open([{ name: '26.12.1', rows: [[1234], [56], [1234]] }]), DAY)
    const calls = [
      fakeCall('late', '2026-12-01T01:00:00Z', onVehicle('架空100か1234')), fakeCall('early', '2026-12-01T00:00:00Z', onVehicle('架空100か12-34')),
      fakeCall('other', '2026-12-01T02:00:00Z', onVehicle('架空100か9999')), fakeCall('noname', '2026-12-01T03:00:00Z', onVehicle(null)),
      fakeCall('nopos', '2026-12-01T00:30:00Z', { position: null }), fakeCall('old', '2026-12-01T00:10:00Z'),
    ]
    const { byKey, rest } = matchCalls(sheets, calls)
    expect([...byKey].map(([k, v]) => [k, v.map(c => c.id)])).toEqual([['1234', ['early', 'late']], ['56', []]])
    expect(rest.map(c => c.id)).toEqual(['old', 'nopos', 'other', 'noname'])
  })
})

const op = (unko_no: string, extra: Partial<DtakoOperation> = {}): DtakoOperation => ({
  unko_no, crew_role: 1, driver_id: 'e1', driver_name: '架空 太郎', vehicle_name: '架空100か3728',
  departure_at: '2026-12-01T09:00:00Z', return_at: '2026-12-01T19:00:00Z', total_distance: null, ...extra,
})

describe('運行のデータで行を決める (Refs ippoan/alc-app#1214)', () => {
  const sheets = readTenkoSheets(open([{ name: '26.12.1', rows: [[3728], [2536]] }]), DAY)
  const ids = (r: ReturnType<typeof matchCalls>) => ({ byKey: [...r.byKey].map(([k, v]) => [k, v.map(c => c.id)]), rest: r.rest.map(c => c.id) })
  // 位置は 2536 を指しているが、運行は 3728
  const call = (id: string, at: string, extra: Partial<PhoneCall> = {}) => fakeCall(id, at, { employee_id: 'e1', ...onVehicle('架空100か2536'), ...extra })
  it('★ 手で選んだ車番が在れば、運行・位置より優先する。その車の行が無ければ残りへ', () => {
    const r = matchCalls(sheets, [call('a', '2026-12-01T05:00:00Z', { sheet_vehicle: '2536' }), call('b', '2026-12-01T05:00:00Z', { sheet_vehicle: '99' })], [op('u1')])
    expect(ids(r)).toEqual({ byKey: [['3728', []], ['2536', ['a']]], rest: ['b'] })
  })
  it('★ 位置の無い人は、日報の出発の前・帰着の後 2 時間以内なら、近い方の日報の車。位置が在ればそちら', () => {
    // 日本時間 9:00〜19:00 に 3728、21:00〜22:00 に 2536
    const list = [op('u1'), op('u2', { vehicle_name: '架空100か2536', departure_at: '2026-12-01T21:00:00Z', return_at: '2026-12-01T22:00:00Z' })]
    const at = (id: string, time: string, extra: Partial<PhoneCall> = {}) => call(id, new Date(`2026-12-01T${time}:00+09:00`).toISOString(), { position: null, ...extra })
    const r = matchCalls(sheets, [at('a', '07:00'), at('far', '06:59'), at('b', '19:30'), at('c', '20:30'), at('pos', '08:00', onVehicle('架空100か2536')), at('open', '08:00', { employee_id: 'e9' })], [...list, op('u3', { driver_id: 'e9', return_at: null })])
    expect(ids(r)).toEqual({ byKey: [['3728', ['a', 'b']], ['2536', ['pos', 'c']]], rest: ['far', 'open'] })
  })

  it('★ 乗務員の運行の出発〜帰着に入る電話・測定は、位置ではなく運行の車両の行へ', () => {
    const r = matchCalls(sheets, [call('a', '2026-12-01T05:00:00Z')], [op('u1')])
    expect(ids(r)).toEqual({ byKey: [['3728', ['a']], ['2536', []]], rest: [] })
  })
  it('出発・帰着のちょうどの時刻も運行に入る', () => {
    const r = matchCalls(sheets, [call('dep', '2026-12-01T00:00:00Z'), call('ret', '2026-12-01T10:00:00Z')], [op('u1')])
    expect(ids(r).byKey).toEqual([['3728', ['dep', 'ret']], ['2536', []]])
  })
  it('運行の車両の行が Excel に無ければ位置で振り、位置も無ければ残りへ', () => {
    const ops = [op('u1', { vehicle_name: '架空100か9999' })]
    const r = matchCalls(sheets, [call('a', '2026-12-01T05:00:00Z'), call('b', '2026-12-01T06:00:00Z', { position: null })], ops)
    expect(ids(r)).toEqual({ byKey: [['3728', []], ['2536', ['a']]], rest: ['b'] })
  })
  it('運行の車両名が無ければ位置で振る', () => {
    const r = matchCalls(sheets, [call('a', '2026-12-01T05:00:00Z')], [op('u1', { vehicle_name: null })])
    expect(ids(r).byKey).toEqual([['3728', []], ['2536', ['a']]])
  })
  it('出発より前・帰着より後の電話は位置で振る', () => {
    const r = matchCalls(sheets, [call('before', '2026-11-30T23:59:59Z'), call('after', '2026-12-01T10:00:01Z')], [op('u1')])
    expect(ids(r).byKey).toEqual([['3728', []], ['2536', ['before', 'after']]])
  })
  it('乗務員が違う運行は使わない', () => {
    const r = matchCalls(sheets, [call('a', '2026-12-01T05:00:00Z', { employee_id: 'e2' })], [op('u1')])
    expect(ids(r).byKey).toEqual([['3728', []], ['2536', ['a']]])
  })
  it('★ 複数の運行に当たれば、出発が一番遅い運行の車両', () => {
    const ops = [
      op('late', { vehicle_name: '架空100か2536', departure_at: '2026-12-01T13:00:00Z' }),
      op('early', { departure_at: '2026-12-01T10:00:00Z' }),
      op('earliest', { vehicle_name: '架空100か2536', departure_at: '2026-12-01T05:00:00Z' }),
    ]
    const r = matchCalls(sheets, [call('a', '2026-12-01T05:00:00Z', onVehicle('架空100か3728')), call('b', '2026-12-01T03:00:00Z', onVehicle('架空100か2536'))], ops)
    expect(ids(r).byKey).toEqual([['3728', ['b']], ['2536', ['a']]])
  })
  it('電話の乗務員・運行の乗務員・出発・帰着のどれかが分からなければ運行は使わない', () => {
    const calls = [call('noEmp', '2026-12-01T05:00:00Z', { employee_id: null })]
    expect(ids(matchCalls(sheets, calls, [op('u1', { driver_id: null })])).byKey).toEqual([['3728', []], ['2536', ['noEmp']]])
    for (const extra of [{ driver_id: null }, { departure_at: null }, { return_at: null }]) {
      const r = matchCalls(sheets, [call('a', '2026-12-01T05:00:00Z')], [op('u1', extra)])
      expect(ids(r).byKey).toEqual([['3728', []], ['2536', ['a']]])
    }
  })
  it('日付を移した物も、比べるのは着信・測定の時刻', () => {
    const r = matchCalls(sheets, [call('a', '2026-12-01T05:00:00Z', { sheet_date: '2026-11-30' })], [op('u1')])
    expect(ids(r).byKey).toEqual([['3728', ['a']], ['2536', []]])
  })
})

describe('デジタコの運行の時刻は日本時間の壁時計 (Refs ippoan/alc-app#1214)', () => {
  it('★ 末尾の Z を UTC と読まず、9 時間引いて本物の時刻にする', () => {
    expect(new Date(dtakoWallClockMs('2026-12-20T03:56:54Z')).toISOString()).toBe('2026-12-19T18:56:54.000Z')
  })

  // 本番の実測 (2026-12-20 の井上 卓) と同じ形: 2536 が 03:56〜09:29 (JST)、3728 が 09:45〜17:19 (JST)
  const ops = [
    op('2612200356540000002536', { vehicle_name: '架空100か2536', departure_at: '2026-12-20T03:56:54Z', return_at: '2026-12-20T09:29:41Z' }),
    op('2612200945090000003728', { vehicle_name: '架空100か3728', departure_at: '2026-12-20T09:45:09Z', return_at: '2026-12-20T17:19:35Z' }),
  ]
  it('★ 12:38・14:08・15:53 (JST) の電話は 3728 の行、03:40 (JST) の測定は 2536 の行', () => {
    const sheets = readTenkoSheets(open([{ name: '26.12.20', a3: '46376', rows: [[3728], [2536]] }]), '2026-12-20')
    const calls = [
      fakeCall('12:38', '2026-12-20T03:38:25Z', { employee_id: 'e1', position: null }),
      fakeCall('14:08', '2026-12-20T05:08:04Z', { employee_id: 'e1', position: null }),
      fakeCall('15:53', '2026-12-20T06:53:13Z', { employee_id: 'e1', position: null }),
      // 出発 (03:56) の前の測定。運行には入らず、位置の 2536 で振る
      fakeCall('03:40', '2026-12-19T18:40:00Z', { employee_id: 'e1', ...onVehicle('架空100か2536') }),
    ]
    const r = matchCalls(sheets, calls, ops)
    expect([...r.byKey].map(([k, v]) => [k, v.map(c => c.id)])).toEqual([['3728', ['12:38', '14:08', '15:53']], ['2536', ['03:40']]])
    expect(r.rest).toEqual([])
  })
  it('★ 03:56〜09:29 の 2536 の中の電話は 2536 の行 (UTC と読むと 12:56〜18:29 になり外れる)', () => {
    const sheets = readTenkoSheets(open([{ name: '26.12.20', a3: '46376', rows: [[3728], [2536]] }]), '2026-12-20')
    const r = matchCalls(sheets, [fakeCall('05:00', '2026-12-19T20:00:00Z', { employee_id: 'e1', position: null })], ops)
    expect([...r.byKey].map(([k, v]) => [k, v.map(c => c.id)])).toEqual([['3728', []], ['2536', ['05:00']]])
  })
  it('その日の運行も壁時計で日付に重ねる', () => {
    const keys = [...operationsOfDay(ops, '2026-12-20')].map(([k, v]) => [k, v.map(o => o.unko_no)])
    expect(keys).toEqual([['2536', ['2612200356540000002536']], ['3728', ['2612200945090000003728']]])
    expect([...operationsOfDay(ops, '2026-12-19')]).toEqual([])
    expect([...operationsOfDay(ops, '2026-12-21')]).toEqual([])
  })
})

describe('終業＋次の始業の次の始業は、乗り換えた車の行へ (Refs ippoan/alc-app#1214)', () => {
  // 本番の実測 (2026-12-20 の井上 卓) と同じ形: 2536 が 03:56〜09:29 (JST)、3728 が 09:45〜17:19 (JST)。壁時計 + Z
  const ops = [
    op('2536', { vehicle_name: '架空100か2536', departure_at: '2026-12-20T03:56:54Z', return_at: '2026-12-20T09:29:41Z' }),
    op('3728', { vehicle_name: '架空100か3728', departure_at: '2026-12-20T09:45:09Z', return_at: '2026-12-20T17:19:35Z' }),
  ]
  const book = open([{ name: '26.12.20', a3: '46376', rows: [[3728], [2536]] }])
  const sheets = readTenkoSheets(book, '2026-12-20')
  // 09:42 (JST) の旧検知の測定。2536 を降りて 3728 に乗る前。位置は 2536
  const at0942 = (extra: Partial<PhoneCall> = {}) => fakeCall('09:42', '2026-12-20T00:42:00Z', { employee_id: 'e1', tenko_kinds: ['post', 'pre'], ...onVehicle('架空100か2536'), ...extra })
  const kinds = (r: ReturnType<typeof matchCalls>) => [...r.byKey].map(([k, v]) => [k, v.map(c => `${c.id} ${c.tenko_kinds!.join('+')}`)])

  it('★ 2536 の行の終業と、3728 の行の始業に 09:42。2536 の始業には入らない', () => {
    const r = matchCalls(sheets, [at0942()], ops)
    expect(kinds(r)).toEqual([['3728', ['09:42 pre']], ['2536', ['09:42 post']]])
    const rows = rowOperations(sheets[0]!.rows, r.byKey)
    expect(rows.map(o => [o.row.key, o.list.map(c => c.tenko_kinds)])).toEqual([['3728', [['pre']]], ['2536', [['post']]]])
  })
  it('★ Excel の写しでも 3728 の行 (12 行目) の始業の欄 (D) に 09:42、2536 の行 (13 行目) は終業の欄 (S) だけ', () => {
    const xml = strFromU8(unzipSync(fillTenkoBook(book, sheets, matchCalls(sheets, [at0942()], ops).byKey)!)['xl/worksheets/sheet1.xml']!)
    const cell = (ref: string) => new RegExp(`<c r="${ref}"(?:\\s[^>]*?)?(?:/>|>([\\s\\S]*?)</c>)`).exec(xml)?.[1]?.replace(/<[^>]+>/g, '') ?? ''
    expect([cell('D12'), cell('S12'), cell('D13'), cell('S13')]).toEqual(['09:42', '', '', '09:42'])
    expect(xml).not.toContain('<row r="14"')
  })
  it('次の運行が同じ車両なら今まで通り (1 件のまま同じ行に入り、運行を分ける)', () => {
    const same = [ops[0]!, op('3728', { vehicle_name: '架空100か2536', departure_at: '2026-12-20T09:45:09Z', return_at: '2026-12-20T17:19:35Z' })]
    const r = matchCalls(sheets, [at0942()], same)
    expect(kinds(r)).toEqual([['3728', []], ['2536', ['09:42 post+pre']]])
  })
  it.each([
    ['次の運行が無い', [ops[0]!]],
    ['次の運行が 12 時間より後', [ops[0]!, { ...ops[1]!, departure_at: '2026-12-20T21:42:01Z' }]],
    ['次の運行が空 (0 km)', [ops[0]!, { ...ops[1]!, total_distance: 0 }]],
    ['次の運行の出発が分からない', [ops[0]!, { ...ops[1]!, departure_at: null }]],
    ['次の運行の乗務員が違う', [ops[0]!, { ...ops[1]!, driver_id: 'e2' }]],
    ['次の運行の車両の行が無い', [ops[0]!, { ...ops[1]!, vehicle_name: '架空100か9999' }]],
    ['次の運行の車両名が無い', [ops[0]!, { ...ops[1]!, vehicle_name: null }]],
  ])('%s なら今まで通り', (_, list) => {
    expect(kinds(matchCalls(sheets, [at0942()], list))).toEqual([['3728', []], ['2536', ['09:42 post+pre']]])
  })
  it('ちょうど 12 時間後の出発は次の運行', () => {
    const r = matchCalls(sheets, [at0942()], [ops[0]!, { ...ops[1]!, departure_at: '2026-12-20T21:42:00Z' }])
    expect(kinds(r)).toEqual([['3728', ['09:42 pre']], ['2536', ['09:42 post']]])
  })
  it('次の運行が 2 つあれば出発が一番早い方。終業だけ・始業だけの印や乗務員が分からない物は分けない', () => {
    const two = [ops[0]!, { ...ops[1]!, vehicle_name: '架空100か2536', departure_at: '2026-12-20T11:00:00Z' }, ops[1]!]
    expect(kinds(matchCalls(sheets, [at0942()], two))).toEqual([['3728', ['09:42 pre']], ['2536', ['09:42 post']]])
    const others = [at0942({ tenko_kinds: ['post'] }), { ...at0942({ tenko_kinds: ['pre'] }), id: 'pre' }, { ...at0942({ employee_id: null }), id: 'noEmp' }]
    expect(kinds(matchCalls(sheets, others, ops))).toEqual([['3728', []], ['2536', ['09:42 post', 'pre pre', 'noEmp post+pre']]])
  })
  it('元の 1 件がどの行にも当たらなければ分けずに残りへ', () => {
    const r = matchCalls(sheets, [at0942({ position: null, employee_id: null })], ops)
    expect(kinds(r)).toEqual([['3728', []], ['2536', []]])
    expect(r.rest.map(c => c.tenko_kinds)).toEqual([['post', 'pre']])
  })
})

describe('空の運行 (Refs ippoan/alc-app#1214)', () => {
  it.each([[0, true], [0.9, true], [1, false], [100.2, false], [null, false]])('走行距離 %j km は空 %j', (km, empty) => {
    expect(isEmptyOperation({ total_distance: km })).toBe(empty)
  })

  // 本番の実測と同じ形: カードを読み忘れた 10/19 から 12/20 09:27 に読むまでの 0 km・乗務員名なしの運行と、その日に走った 100.2 km の運行
  const ops = [
    op('2610190818010000002536', { vehicle_name: '架空100か2536', driver_name: '', total_distance: 0, departure_at: '2026-10-19T17:18:00Z', return_at: '2026-12-20T09:27:00Z' }),
    op('2612200356540000002536', { vehicle_name: '架空100か2536', total_distance: 100.2, departure_at: '2026-12-20T03:56:54Z', return_at: '2026-12-20T09:29:41Z' }),
  ]
  it('★ 0 km の運行は振り分けに使わず、100.2 km の運行は使う', () => {
    const sheets = readTenkoSheets(open([{ name: '26.12.20', a3: '46376', rows: [[3728], [2536]] }]), '2026-12-20')
    // 05:00 (JST) は両方の運行の中。空の運行は 3728 ではないが、走った運行の 2536 へ
    const inBoth = fakeCall('05:00', '2026-12-19T20:00:00Z', { employee_id: 'e1', ...onVehicle('架空100か3728') })
    expect([...matchCalls(sheets, [inBoth], ops).byKey].map(([k, v]) => [k, v.map(c => c.id)])).toEqual([['3728', []], ['2536', ['05:00']]])
    // 11/1 (空の運行だけの中) は運行に入らず位置で振る
    const onlyEmpty = fakeCall('11/1', '2026-11-01T03:00:00Z', { employee_id: 'e1', ...onVehicle('架空100か3728') })
    expect([...matchCalls(sheets, [onlyEmpty], ops).byKey].map(([k, v]) => [k, v.map(c => c.id)])).toEqual([['3728', ['11/1']], ['2536', []]])
  })
  it('★ 0 km の運行はその日の運行に出さず、100.2 km の運行は出す', () => {
    expect([...operationsOfDay(ops, '2026-12-20')].map(([k, v]) => [k, v.map(o => o.unko_no)])).toEqual([['2536', ['2612200356540000002536']]])
    expect([...operationsOfDay(ops, '2026-11-01')]).toEqual([])
  })
})

describe('その日の運行', () => {
  const keys = (m: Map<string, DtakoOperation[]>) => [...m].map(([k, v]) => [k, v.map(o => o.unko_no)])
  // 運行の時刻は日本時間の壁時計 + Z。2026-12-01 (JST) = 壁時計の 2026-12-01T00:00Z 〜 2026-12-02T00:00Z
  it('★ 点呼簿の日付 (日本時間) に少しでも重なる運行を、車番ごとに出発の早い順で返す', () => {
    const ops = [
      op('b', { departure_at: '2026-12-01T14:00:00Z', return_at: '2026-12-01T18:00:00Z' }),
      op('a', { departure_at: '2026-11-30T19:00:00Z', return_at: '2026-12-01T00:00:00Z' }), // 帰着がちょうど日付の 0 時
      op('c', { vehicle_name: '架空100か2536', departure_at: '2026-12-01T23:59:59Z', return_at: '2026-12-02T12:00:00Z' }),
      op('before', { departure_at: '2026-11-30T14:00:00Z', return_at: '2026-11-30T23:59:59Z' }),
      op('after', { departure_at: '2026-12-02T00:00:00Z', return_at: '2026-12-02T05:00:00Z' }),
    ]
    expect(keys(operationsOfDay(ops, DAY))).toEqual([['3728', ['a', 'b']], ['2536', ['c']]])
  })
  it('帰着が分からない運行は出発の時刻だけで見る。出発・車両が分からない運行は出さない', () => {
    const ops = [
      op('in', { return_at: null, departure_at: '2026-12-01T09:00:00Z' }),
      op('out', { return_at: null, departure_at: '2026-11-30T23:00:00Z' }),
      op('nodep', { departure_at: null }),
      op('novehicle', { vehicle_name: null }),
      op('noDigits', { vehicle_name: '架空' }),
    ]
    expect(keys(operationsOfDay(ops, DAY))).toEqual([['3728', ['in']]])
  })
})

describe('時刻を入れた写し', () => {
  const at = (id: string, time: string, v: string, ...tenko_kinds: ('pre' | 'mid' | 'post')[]) => fakeCall(id, `2026-12-01T${time}:30Z`, { ...onVehicle(v), tenko_kinds })
  const book = open([
    { name: '㈱26.12.1', rows: [[1234, '架空 太郎'], [56]] }, { name: '㈱26.12.1支店', rows: [[78], [90]] }, { name: '㈱26.12.2', selected: true, rows: [[1234]] },
    { name: '欠け', path: 'nowhere.xml' },
  ])
  const sheets = readTenkoSheets(book, DAY)
  const fill = (...calls: ReturnType<typeof at>[]) => fillTenkoBook(book, sheets, matchCalls(sheets, calls).byKey)

  it('★ 時刻の付いた欄だけを書式を残して置き換え、2 枚とも 1 冊に入れる。ほかのファイルは元と同じ', () => {
    const out = fill(at('a', '00:05', '1234', 'pre'), at('b', '01:05', '1234', 'mid'), at('c', '09:00', '78', 'post'), at('e', '09:30', '78', 'post'), at('d', '02:00', '56'))!
    const [before, after] = [unzipSync(book.bytes), unzipSync(out)]
    const text = (z: typeof before, n: number) => strFromU8(z[`xl/worksheets/sheet${n}.xml`]!)
    const cell = (ref: string, s: number, t: string) => `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${t}</t></is></c>`
    // ✓ の欄 (免許証・車検証・確認事項) は架空のシートに無いので、書式なしで足す
    const check = (...refs: string[]) => refs.map(ref => `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">✓</t></is></c>`).join('')
    expect(text(after, 1)).toBe(text(before, 1).replace('<sheetView ', '<sheetView tabSelected="1" ')
      .replace('<c r="D12" s="15"/>', cell('D12', 15, '09:05') + check('G12', 'H12', 'K12'))
      .replace('<c r="M12" s="16"/>', cell('M12', 16, '10:05') + check('Q12')))
    expect(text(after, 2)).toBe(text(before, 2).replace('<c r="S12" s="17"/>', cell('S12', 17, '18:00・18:30') + check('X12')))
    expect(text(after, 3)).toBe(text(before, 3).replace(' tabSelected="1"', ''))
    expect(strFromU8(after['xl/workbook.xml']!)).toContain('<workbookView firstSheet="0" activeTab="0"/>')
    expect(Object.keys(after)).toEqual(Object.keys(before))
    for (const p of ['xl/styles.xml', 'xl/sharedStrings.xml', 'xl/_rels/workbook.xml.rels', 'xl/worksheets/sheet4.xml']) expect(after[p]).toEqual(before[p])
  })

  it('開いたときに、時刻を入れた最初のシートが出る', () => {
    const z = unzipSync(fill(at('c', '15:00', '90', 'mid'))!)
    expect(strFromU8(z['xl/workbook.xml']!)).toContain('activeTab="1"')
    expect(strFromU8(z['xl/worksheets/sheet1.xml']!)).not.toContain('tabSelected')
    expect(strFromU8(z['xl/worksheets/sheet2.xml']!)).toContain('>00:00<')
  })

  it('入れる時刻が無ければ作らない', () => {
    expect(fill(at('d', '02:00', '1234'))).toBeNull()
    // 印を持たない古いサーバーの応答
    expect(fill(fakeCall('old', '2026-12-01T00:00:00Z', onVehicle('1234')))).toBeNull()
    expect(fillTenkoBook(book, [], new Map())).toBeNull()
    expect(fillTenkoBook(book, sheets, new Map())).toBeNull()
  })

  it('名前は元の名前に日付を付ける', () => {
    expect(filledBookName(book, DAY)).toBe('架空_2026-12-01.xlsx')
  })
})

describe('登録', () => {
  const w = window as unknown as { showDirectoryPicker?: unknown, showOpenFilePicker?: unknown }
  beforeEach(() => { globalThis.indexedDB = new IDBFactory() })
  afterEach(() => {
    delete w.showDirectoryPicker
    delete w.showOpenFilePicker
  })

  it('ファイルは複数、フォルダは読み取りだけで選ぶ。やめたら空', async () => {
    w.showOpenFilePicker = vi.fn(async () => ['f1', 'f2'])
    expect(await pickSheetFiles()).toEqual(['f1', 'f2'])
    expect(w.showOpenFilePicker).toHaveBeenCalledWith(expect.objectContaining({ multiple: true }))
    const pickDir = w.showDirectoryPicker = vi.fn(async () => 'd')
    expect(await pickSheetDir()).toEqual(['d'])
    expect(pickDir).toHaveBeenCalledWith({ id: 'tenko-sheet', mode: 'read' })
    w.showOpenFilePicker = w.showDirectoryPicker = vi.fn(async () => { throw new DOMException('x', 'AbortError') })
    expect([await pickSheetFiles(), await pickSheetDir()]).toEqual([[], []])
  })

  it('配列のまま覚える', async () => {
    expect(await loadSources()).toEqual([])
    await saveSources(asSources([{ name: 'a' }, { name: 'b' }]))
    expect(await loadSources()).toEqual([{ name: 'a' }, { name: 'b' }])
  })

  it('★ 同じ物は 2 回足さない', async () => {
    const [a, b] = [fakeFile('a.xlsx', new Uint8Array()), fakeFolder('b', [])]
    expect((await addSources(asSources([a]), asSources([a, b, b]))).map(s => s.name)).toEqual(['a.xlsx', 'b'])
  })

  it('★ 読めない物は理由を返し、ほかは進める。フォルダは直下の .xlsx だけを名前の順に読み、同じファイルは 1 回だけ', async () => {
    const good = (name: string) => fakeFile(name, fakeBook([{ name }]))
    const shared = good('a.xlsx')
    const { books, owners, errors } = await readSources(asSources([
      shared,
      fakeFolder('点呼', [good('c.XLSX'), shared, fakeFile('b.xlsx', new Uint8Array([1])), good('~$a.xlsx'), good('memo.txt')]),
      fakeFile('消えた.xlsx', new DOMException('x', 'NotFoundError') as unknown as Error),
      fakeFile('拒否.xlsx', new Uint8Array(), 'denied'),
      fakeFile('例外.xlsx', new Uint8Array(), new Error('だめ')),
      fakeFolder('空', []),
      good('z.xlsx'),
    ]))
    expect(books.map(b => b.name)).toEqual(['a.xlsx', 'c.XLSX', 'z.xlsx'])
    // ファイルとしてもフォルダの中にも在る物は、両方の登録に入る
    expect(owners.map(o => o.map(s => s.name))).toEqual([['a.xlsx', '点呼'], ['点呼'], ['z.xlsx']])
    expect(errors).toEqual([
      [], [expect.stringMatching(/^b\.xlsx: 開けませんでした \(.+\)$/)], ['見つかりません (移動したか、消した物です)'],
      ['読み取りが許可されませんでした'], ['開けませんでした (だめ)'], ['開けませんでした (フォルダの直下に .xlsx がありません)'], [],
    ])
  })
})

describe('場所', () => {
  const BY_PREF = ['大阪市', '兵庫県']
  it.each([
    ['架空市場長崎県諫早市架空町1', '諫早市'],
    ['福岡県福岡市博多区架空1丁目', '福岡市博多区'],
    // 県名で書くと登録した物: 市区町村の頭と一致 (政令市の区も)・都道府県の名前
    ['大阪府大阪市北区架空1', '大阪府'],
    ['兵庫県神戸市中央区架空1', '兵庫県'],
    ['大阪府堺市堺区架空1', '堺市堺区'],
    // 市区町村の分からない住所は都道府県、都道府県の分からない住所と住所なしは空
    ['北海道', '北海道'],
    ['架空市場', ''],
    [null, ''],
    [undefined, ''],
  ])('%j → %j', (address, want) => {
    expect(placeName(address, BY_PREF)).toBe(want)
  })

  it('測定には住所が無いので空', () => {
    expect(entryPlace(fakeCall('a', '', onVehicle('1', '長崎県諫早市架空町')), [])).toBe('諫早市')
    expect(entryPlace({ started_at: '', source: 'session', position: { vehicle_name: '1', address: '長崎県諫早市' } }, [])).toBe('')
  })

  it('★ 県名で書く市区町村は、空白を除いて足し、空と同じ物は足さない。配列のまま覚える', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    expect(addPrefecturePlace(['大阪市'], ' 兵庫県 ')).toEqual(['大阪市', '兵庫県'])
    expect(addPrefecturePlace(['大阪市'], '大阪市')).toEqual(['大阪市'])
    expect(addPrefecturePlace(['大阪市'], '  ')).toEqual(['大阪市'])
    expect(await loadPrefecturePlaces()).toEqual([])
    await savePrefecturePlaces(['大阪市'])
    expect(await loadPrefecturePlaces()).toEqual(['大阪市'])
    vi.unstubAllGlobals()
  })
})

describe('場所と丸を入れた写し', () => {
  const CT = '<Types><Default Extension="xml" ContentType="application/xml"/></Types>'
  const phone = (time: string, v: string, address: string | null, ...tenko_kinds: ('pre' | 'mid' | 'post')[]) =>
    fakeCall(`p${time}`, `2026-12-01T${time}:00Z`, { ...onVehicle(v, address), tenko_kinds })
  const measure = (time: string, v: string, alert: boolean, ...tenko_kinds: ('pre' | 'mid' | 'post')[]): TimedEntry =>
    ({ started_at: `2026-12-01T${time}:00Z`, source: 'session', alert, tenko_kinds, position: { vehicle_name: v } })
  const fillOne = (
    sheet: Partial<FakeSheet>, entries: TimedEntry[], extra: Record<string, string> = { '[Content_Types].xml': CT }, byPref: string[] = [], managerOf?: (startedAt: string) => string,
  ) => {
    const book = open([{ name: '26.12.1', rows: [[1234]], choices: true, ...sheet }], extra)
    const sheets = readTenkoSheets(book, DAY)
    const out = fillTenkoBook(book, sheets, matchCalls(sheets, entries).byKey, byPref, managerOf)
    return out && Object.fromEntries(Object.entries(unzipSync(out)).map(([k, v]) => [k, strFromU8(v)]))
  }
  /** 楕円の [列, 列の中の左端 px, 行, 行の中の上端 px, 幅 px, 高さ px] */
  const ellipses = (drawing: string) => [...drawing.matchAll(/<xdr:from><xdr:col>(\d+)<\/xdr:col><xdr:colOff>(\d+)<\/xdr:colOff><xdr:row>(\d+)<\/xdr:row><xdr:rowOff>(\d+)<\/xdr:rowOff><\/xdr:from><xdr:to><xdr:col>\d+<\/xdr:col><xdr:colOff>(\d+)<\/xdr:colOff><xdr:row>\d+<\/xdr:row><xdr:rowOff>(\d+)</g)]
    .map(([, c, x, r, y, x2, y2]) => [Number(c), Number(x) / 9525, Number(r), Number(y) / 9525, (Number(x2) - Number(x)) / 9525, (Number(y2) - Number(y)) / 9525])
  const inline = (z: Record<string, string>, ref: string) => new RegExp(`<c r="${ref}"[^>]*><is><t xml:space="preserve">([^<]*)<`).exec(z['xl/worksheets/sheet1.xml']!)?.[1]

  it('★ 場所の欄に電話の市区町村 (県名で書くと登録した物は県名) と測定の「S」を入れ、対面①電話②・検知器使用・酒気帯びに丸を付ける。中間は 1 つ目だけ', () => {
    const z = fillOne({}, [
      phone('00:05', '架空100か1234', '架空市場長崎県諫早市架空町', 'pre'), phone('00:10', '架空100か1234', '長崎県諫早市架空町2'),
      phone('03:00', '架空100か1234', '大阪府大阪市北区架空1', 'mid'), phone('03:30', '架空100か1234', null, 'mid'), measure('03:10', '1234', false, 'mid'),
      measure('09:00', '1234', true, 'post'),
    ], undefined, ['大阪市'])!
    expect([inline(z, 'E12'), inline(z, 'N12'), inline(z, 'T12')]).toEqual(['諫早市', '大阪府', 'S'])
    // 中間が複数なら 1 つ目 (一番早い物) だけ
    expect([inline(z, 'D12'), inline(z, 'M12')]).toEqual(['09:05', '12:00'])
    const drawing = z['xl/drawings/drawing1.xml']!
    // F = 5 列目 (0 始まり) の「1 ・ 2」の 2、I・J の有・無、O・P の有・無、U の 1、V・W の有。既定の列の幅 9 = 72px、行の高さ 13.5pt = 18px
    expect(ellipses(drawing)).toEqual([
      [5, 72 / 2 + 15 - 6, 11, 1, 12, 16], [8, 36 - 12 - 9, 11, 1, 18, 16], [9, 36 + 12 - 9, 11, 1, 18, 16], [14, 36 - 12 - 9, 11, 1, 18, 16], [15, 36 + 12 - 9, 11, 1, 18, 16],
      [20, 36 - 15 - 6, 11, 1, 12, 16], [21, 36 - 12 - 9, 11, 1, 18, 16], [22, 36 - 12 - 9, 11, 1, 18, 16],
    ])
    expect([...drawing.matchAll(/cNvPr id="(\d+)" name="丸 \d+"/g)].map(m => m[1])).toEqual(['1', '2', '3', '4', '5', '6', '7', '8'])
    expect(drawing).toContain('prst="ellipse"')
    // 図形の置き場を作り、シート・rels・Content_Types に結ぶ
    expect(z['xl/worksheets/_rels/sheet1.xml.rels']).toContain('Id="rIdTenkoCircles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"')
    expect(z['xl/worksheets/sheet1.xml']).toMatch(/^<worksheet xmlns:r="[^"]+">.*<\/sheetData><drawing r:id="rIdTenkoCircles"\/><\/worksheet>$/)
    expect(z['[Content_Types].xml']).toContain('<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/></Types>')
  })

  it('★ 電話は始業・中間・終業とも、検知器使用「有」・酒気帯び「無」にも丸を付ける', () => {
    const z = fillOne({}, [phone('00:05', '1234', null, 'pre'), phone('03:00', '1234', null, 'mid'), phone('09:00', '1234', null, 'post')])!
    expect(ellipses(z['xl/drawings/drawing1.xml']!).map(e => [e[0], e[1]])).toEqual([[5, 45], [8, 15], [9, 39], [14, 15], [15, 39], [20, 45], [21, 15], [22, 39]])
  })

  it('★ 点呼者は 1 つ目の点呼の時刻の運行管理者 (着信・測定の時刻を渡す)。点呼が無ければ入れない。既定は空', () => {
    const asked: string[] = []
    const managerOf = (at: string) => { asked.push(at); return at < '2026-12-01T03:00:00Z' ? '管理' : '監督' }
    // 終業は 2 件 (18:00・18:10) でも 1 つ目の時刻で、測定の点呼にも入れる
    const entries = [phone('00:05', '1234', null, 'pre'), measure('09:00', '1234', false, 'post'), phone('09:10', '1234', null, 'post')]
    const z = fillOne({}, entries, undefined, [], managerOf)!
    expect(['L12', 'R12', 'Y12'].map(ref => inline(z, ref))).toEqual(['管理', undefined, '監督'])
    expect(asked).toEqual(['2026-12-01T00:05:00Z', '2026-12-01T09:00:00Z'])
    expect(['L12', 'Y12'].map(ref => inline(fillOne({}, entries)!, ref))).toEqual([undefined, undefined])
  })

  it('★ 点呼があれば免許証・車検証 (始業だけ) と確認事項に ✓ を入れる', () => {
    const z = fillOne({}, [phone('00:05', '1234', null, 'pre'), measure('09:00', '1234', false, 'post')])!
    expect(['G12', 'H12', 'K12', 'Q12', 'X12'].map(ref => inline(z, ref))).toEqual(['✓', '✓', '✓', undefined, '✓'])
  })

  it('列の幅と行の高さはシートの値で測る。既に在る図形の置き場に足し、図形の番号は続きから', () => {
    const z = fillOne({
      root: ' xmlns:r="R"',
      head: '<sheetFormatPr defaultColWidth="10" defaultRowHeight="15"/><cols><col min="1" max="8" width="5"/><col min="9" max="9" width="6.5"/></cols>',
      rowAttrs: ' ht="24"',
      tail: '<drawing r:id="d"/><extLst/>',
    }, [measure('00:00', '1234', false, 'pre')], {
      'xl/worksheets/_rels/sheet1.xml.rels': '<Relationships><Relationship Id="v" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/vmlDrawing" Target="../drawings/v.vml"/>'
        + '<Relationship Id="d" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing7.xml"/></Relationships>',
      'xl/drawings/drawing7.xml': '<xdr:wsDr><xdr:pic><xdr:cNvPr id="4" name="図 1"/></xdr:pic></xdr:wsDr>',
    })!
    // F は 5×8 = 40px (1 の丸は左にはみ出すので 0 から)、I は 6.5×8 = 52px、J は既定の 10×8 = 80px。行は 24pt = 32px
    expect(ellipses(z['xl/drawings/drawing7.xml']!)).toEqual([[5, 0, 11, 8, 12, 16], [8, 26 - 12 - 9, 11, 8, 18, 16], [9, 40 + 12 - 9, 11, 8, 18, 16]])
    expect(z['xl/drawings/drawing7.xml']).toMatch(/^<xdr:wsDr><xdr:pic><xdr:cNvPr id="4" name="図 1"\/><\/xdr:pic><xdr:twoCellAnchor.*cNvPr id="5".*cNvPr id="6".*cNvPr id="7"/)
    expect(Object.keys(z).filter(k => k.startsWith('xl/drawings/'))).toEqual(['xl/drawings/drawing7.xml'])
  })

  it('置き場の場所は / で始まる絶対でも読む。rels は在るが図形が無ければ、rels に足して新しい番号で作り、extLst の前に結ぶ', () => {
    const abs = fillOne({ tail: '<drawing r:id="d"/>' }, [measure('00:00', '1234', false, 'pre')], {
      'xl/worksheets/_rels/sheet1.xml.rels': '<Relationships><Relationship Id="d" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="/xl/drawings/drawing2.xml"/></Relationships>',
      'xl/drawings/drawing2.xml': '<xdr:wsDr></xdr:wsDr>',
    })!
    expect(ellipses(abs['xl/drawings/drawing2.xml']!)).toHaveLength(3)
    const made = fillOne({ root: ' xmlns:r="R"', tail: '<extLst/>' }, [measure('00:00', '1234', false, 'pre')], {
      '[Content_Types].xml': CT,
      'xl/worksheets/_rels/sheet1.xml.rels': '<Relationships><Relationship Id="p" Type="printer" Target="../p.bin"/></Relationships>',
      'xl/drawings/drawing3.xml': '<xdr:wsDr></xdr:wsDr>',
    })!
    expect(made['xl/worksheets/_rels/sheet1.xml.rels']).toBe('<Relationships><Relationship Id="p" Type="printer" Target="../p.bin"/>'
      + '<Relationship Id="rIdTenkoCircles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing4.xml"/></Relationships>')
    // r の名前空間が在れば足さない
    expect(made['xl/worksheets/sheet1.xml']).toMatch(/^<worksheet xmlns:r="R">.*<\/sheetData><drawing r:id="rIdTenkoCircles"\/><extLst\/><\/worksheet>$/)
    expect(ellipses(made['xl/drawings/drawing4.xml']!)).toHaveLength(3)
    expect(made['xl/drawings/drawing3.xml']).toBe('<xdr:wsDr></xdr:wsDr>')
  })

  it('欄の文に字が無ければ (手で書き換えてあるなど) 丸は付けず、図形の置き場も作らない', () => {
    const z = fillOne({ choices: false }, [measure('00:00', '1234', true, 'pre'), phone('09:00', '1234', null, 'post')])!
    expect(Object.keys(z).some(k => k.includes('drawing'))).toBe(false)
    expect(inline(z, 'D12')).toBe('09:00')
  })
})

describe('運行ごとの行', () => {
  const e = (h: number, ...tenko_kinds: ('pre' | 'mid' | 'post')[]): TimedEntry => ({ started_at: `2026-12-01T${String(h).padStart(2, '0')}:00:00Z`, source: 'auto', tenko_kinds })
  const ids = (groups: TimedEntry[][]) => groups.map(g => g.map(c => c.started_at.slice(11, 13)))

  it.each([
    ['終業 → 始業 → 中間は 2 つ', [e(0, 'post'), e(1, 'pre'), e(2, 'mid')], [['00'], ['01', '02']]],
    ['始業 → 中間 → 終業は 1 つ', [e(0, 'pre'), e(1, 'mid'), e(2, 'post')], [['00', '01', '02']]],
    ['始業 → 終業 → 印なし → 始業 → 終業 → 始業は 3 つ', [e(0, 'pre'), e(1, 'post'), e(2), e(3, 'pre'), e(4, 'post'), e(5, 'pre')], [['00', '01', '02'], ['03', '04'], ['05']]],
    ['★ 始業 → 始業は 2 つ (終業が無くても)', [e(0, 'pre'), e(1, 'pre')], [['00'], ['01']]],
    ['★ 始業 → 終業 → 中間 (4713 の形) は 2 つ', [e(0, 'pre'), e(2, 'post'), e(10, 'mid')], [['00', '02'], ['10']]],
    ['★ 中間 → 始業は 2 つ', [e(0, 'mid'), e(1, 'pre'), e(2, 'post')], [['00'], ['01', '02']]],
    ['始業 → 中間 → 中間 → 終業は 1 つ', [e(0, 'pre'), e(1, 'mid'), e(2, 'mid'), e(3, 'post')], [['00', '01', '02', '03']]],
    ['印なしは区切りに使わない (始業 → 印なし → 中間 → 印なし → 終業 → 印なしは 1 つ)', [e(0, 'pre'), e(1), e(2, 'mid'), e(3), e(4, 'post'), e(5)], [['00', '01', '02', '03', '04', '05']]],
    ['★ 終業＋次の始業の後の中間・始業: 中間は同じ運行、始業は次', [e(0, 'pre'), e(1, 'post', 'pre'), e(2, 'mid'), e(3, 'pre')], [['00', '01'], ['01', '02'], ['03']]],
    ['無ければ空の 1 つ', [], [[]]],
  ])('%s', (_, list, want) => {
    expect(ids(splitOperations(list))).toEqual(want)
  })

  it('★ 2 マン (終わる前に別の乗務員が始業) は 1 つの運行のまま。同じ人・分からない人の 2 回目の始業と、終業の後の始業は次の運行', () => {
    const by = (hour: number, kind: 'pre' | 'mid' | 'post', employee_id: string | null) => ({ ...e(hour, kind), employee_id })
    expect(ids(splitOperations([by(5, 'pre', 'a'), by(6, 'pre', 'b'), by(9, 'mid', 'a'), by(10, 'post', 'a'), by(11, 'post', 'b'), by(12, 'pre', 'b')]))).toEqual([['05', '06', '09', '10', '11'], ['12']])
    expect(ids(splitOperations([by(5, 'pre', 'a'), by(6, 'pre', 'b'), by(7, 'pre', 'a')]))).toEqual([['05', '06'], ['07']])
    expect(ids(splitOperations([by(5, 'pre', null), by(6, 'pre', 'b'), by(7, 'pre', null)]))).toEqual([['05'], ['06'], ['07']])
    expect(ids(splitOperations([by(5, 'mid', 'a'), by(6, 'pre', 'b')]))).toEqual([['05'], ['06']])
    const both = { ...by(5, 'pre', 'a'), tenko_kinds: ['pre' as const, 'post' as const] }
    expect(ids(splitOperations([both, by(6, 'pre', 'b')]))).toEqual([['05'], ['05', '06']])
    expect(ids(splitOperations([{ ...both, employee_id: null }, by(6, 'pre', 'b')]))).toEqual([['05'], ['05'], ['06']])
  })

  it('★ 画面と写しの行: 同じ車番の行に上から運行を 1 つずつ。余った運行は最後の行の下に挿入する行、運行の無い行は空', () => {
    const row = (n: number, key: string) => ({ row: n, vehicle: key, key, driver: '', status: '' })
    const rows = [row(10, 'A'), row(11, 'A'), row(12, 'B'), row(13, 'B'), row(14, 'C'), row(15, 'D'), row(16, 'D'), row(17, 'D')]
    const byKey = new Map([
      ['A', [e(5, 'pre'), e(14, 'post', 'pre'), e(16), e(20, 'post')]],
      ['B', [e(6, 'pre'), e(7, 'post'), e(8, 'pre'), e(9, 'post'), e(10, 'pre')]],
      ['D', [e(3, 'pre')]],
    ])
    const lists = rowOperations(rows, byKey)
    expect(lists.map(l => [l.row.row, l.inserted, ids([l.list])[0]])).toEqual([
      [10, 0, ['05', '14']], [11, 0, ['14', '16', '20']], [12, 0, ['06', '07']], [13, 0, ['08', '09']], [13, 1, ['10']], [14, 0, []], [15, 0, ['03']], [16, 0, []], [17, 0, []],
    ])
    expect(lists[1]!.list[0]!.tenko_kinds).toEqual(['pre'])
  })

  it('★ 終業と始業の両方の印の 1 件は、終業だけの写しで運行を終え、始業だけの写しで次の運行を始める', () => {
    const groups = splitOperations([e(5, 'pre'), e(14, 'post', 'pre'), e(20, 'post')])
    expect(ids(groups)).toEqual([['05', '14'], ['14', '20']])
    expect(groups.map(g => g.map(c => c.tenko_kinds))).toEqual([[['pre'], ['post']], [['pre'], ['post']]])
  })

  const CT = '<Types><Override PartName="/xl/calcChain.xml" ContentType="calc"/><Override PartName="/xl/x.xml" ContentType="x"/></Types>'
  const T = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const insertBook = (sheet: Partial<FakeSheet>, extra: Record<string, string>) => open([{
    name: '26.12.1', rows: [[1234, '架空 太郎', '運行A'], [56], [1234, '架空 次郎', '運行B'], [78]], ...sheet,
  }], { '[Content_Types].xml': CT, ...extra })
  const fillInsert = (book: ReturnType<typeof insertBook>) => {
    const sheets = readTenkoSheets(book, DAY)
    const entries = [
      e(0, 'post'), e(1, 'pre'), e(2, 'post'), e(3, 'pre'), e(4, 'mid'),
    ].map(c => ({ ...c, position: { vehicle_name: '1234' } }))
      .concat([{ ...e(5, 'pre'), position: { vehicle_name: '78' } }, { ...e(6, 'post'), position: { vehicle_name: '56' } }, { ...e(7, 'pre'), position: { vehicle_name: '56' } }])
    return Object.fromEntries(Object.entries(unzipSync(fillTenkoBook(book, sheets, matchCalls(sheets, entries).byKey)!)).map(([k, v]) => [k, strFromU8(v)]))
  }
  const rowsOf = (xml: string) => [...xml.matchAll(/<row r="(\d+)"[^>]*>([\s\S]*?)<\/row>/g)].filter(([, r]) => Number(r) >= 12)
    .map(([, r, body]) => [Number(r), ...['A', 'B', 'C', 'D', 'M', 'S'].map(col => {
      const cell = new RegExp(`<c r="${col}${r}"(?:\\s[^>]*?)?(?:/>|>([\\s\\S]*?)</c>)`).exec(body!)
      return cell ? (cell[1] ?? '').replace(/<[^>]+>/g, '') : null
    })])

  it('★ 同じ車番の行が在ればそこへ上から順に入れ、足りなければ最後の行の下に挿入する。挿入した行は車番と乗務員を写し、運行状況は空ける', () => {
    const z = fillInsert(insertBook({}, {}))
    // 共有文字列: 1 架空 太郎 / 2 運行A / 3 架空 次郎 / 4 運行B
    expect(rowsOf(z['xl/worksheets/sheet1.xml']!)).toEqual([
      [12, '1234', '1', '2', '', '', '09:00'],
      [13, '56', '', '', '', '', '15:00'],
      [14, '56', '', '', '16:00', '', ''],
      [15, '1234', '3', '4', '10:00', '', '11:00'],
      [16, '1234', '3', '', '12:00', '13:00', ''],
      [17, '78', '', '', '14:00', '', ''],
    ])
    expect(z['xl/worksheets/sheet1.xml']).toContain('<c r="C16" s="3"/>')
    // 計算の順の記録は捨てる
    expect(z['xl/calcChain.xml']).toBeUndefined()
    expect(z['[Content_Types].xml']).toBe('<Types><Override PartName="/xl/x.xml" ContentType="x"/></Types>')
  })

  it('★ 下の行の番地・結合・改ページ・図形・印刷の範囲を動かす。列の改ページ・ほかのシートの名前・Y より右のセルは動かさない/写さない', () => {
    const book = insertBook({
      head: '<dimension ref="A1:AA15"/>',
      tail: '<mergeCells><mergeCell ref="A15:C15"/><mergeCell ref="A1:B2"/></mergeCells><dataValidations><dataValidation sqref="C5 A14:A15"/></dataValidations>'
        + '<rowBreaks><brk id="14" max="16383"/></rowBreaks><colBreaks><brk id="14" max="1048575"/></colBreaks><drawing r:id="d"/>',
    }, {
      'xl/worksheets/_rels/sheet1.xml.rels': `<Relationships><Relationship Id="p" Type="${T}/printerSettings" Target="../p.bin"/>`
        + `<Relationship Id="d" Type="${T}/drawing" Target="../drawings/drawing7.xml"/><Relationship Id="v" Type="${T}/vmlDrawing" Target="../drawings/v.vml"/>`
        + `<Relationship Id="x" Type="${T}/vmlDrawing" Target="../drawings/none.vml"/></Relationships>`,
      'xl/drawings/drawing7.xml': '<xdr:wsDr><xdr:from><xdr:row>2</xdr:row></xdr:from><xdr:to><xdr:row>13</xdr:row></xdr:to></xdr:wsDr>',
      'xl/drawings/v.vml': '<xml><x:Anchor>\n 1, 0, 14, 0, 2, 0, 15, 0</x:Anchor><x:Row>12</x:Row></xml>',
      'xl/workbook.xml': '<workbook><bookViews><workbookView activeTab="0"/></bookViews><sheets><sheet name="26.12.1" sheetId="1" r:id="rId1"/></sheets><definedNames>'
        + '<definedName name="_xlnm.Print_Area" localSheetId="0">\'26.12.1\'!$A$1:$Y$15</definedName><definedName name="a">26.12.1!$A$14</definedName>'
        + '<definedName name="b">別!$A$1:$A$20</definedName></definedNames></workbook>',
      'xl/_rels/workbook.xml.rels': `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="c" Type="${T}/calcChain" Target="calcChain.xml"/></Relationships>`,
      'xl/calcChain.xml': '<calcChain/>',
    })
    const z = fillInsert(book)
    const sheet = z['xl/worksheets/sheet1.xml']!
    expect(sheet).toContain('<dimension ref="A1:AA17"/>')
    expect(sheet).toContain('<mergeCell ref="A17:C17"/><mergeCell ref="A1:B2"/>')
    expect(sheet).toContain('<dataValidation sqref="C5 A15:A17"/>')
    expect(sheet).toContain('<rowBreaks><brk id="15" max="16383"/></rowBreaks><colBreaks><brk id="14" max="1048575"/></colBreaks>')
    expect(z['xl/drawings/drawing7.xml']).toBe('<xdr:wsDr><xdr:from><xdr:row>2</xdr:row></xdr:from><xdr:to><xdr:row>14</xdr:row></xdr:to></xdr:wsDr>')
    expect(z['xl/drawings/v.vml']).toBe('<xml><x:Anchor>\n 1, 0, 16, 0, 2, 0, 17, 0</x:Anchor><x:Row>12</x:Row></xml>')
    expect(z['xl/workbook.xml']).toContain('\'26.12.1\'!$A$1:$Y$17</definedName><definedName name="a">26.12.1!$A$15</definedName><definedName name="b">別!$A$1:$A$20</definedName>')
    expect(z['xl/_rels/workbook.xml.rels']).not.toContain('calcChain')
  })

  it('★ 4713 の形: 始業 → 終業 → 中間 の中間は次の運行で、行が 1 つなら挿入した行の中間の欄 (M) に入る', () => {
    const row = { row: 12, vehicle: '4713', key: '4713', driver: '', status: '' }
    const list = [e(0, 'pre'), e(2, 'post'), e(10, 'mid')]
    expect(rowOperations([row], new Map([['4713', list]])).map(l => [l.row.row, l.inserted, ids([l.list])[0]])).toEqual([[12, 0, ['00', '02']], [12, 1, ['10']]])
    const book = insertBook({ rows: [[4713, '架空 太郎', '運行A']] }, {})
    const sheets = readTenkoSheets(book, DAY)
    const out = fillTenkoBook(book, sheets, matchCalls(sheets, list.map(c => ({ ...c, position: { vehicle_name: '4713' } }))).byKey)!
    expect(rowsOf(strFromU8(unzipSync(out)['xl/worksheets/sheet1.xml']!))).toEqual([
      [12, '4713', '1', '2', '09:00', '', '11:00'],
      [13, '4713', '1', '', '', '19:00', ''],
    ])
  })

  it('運行より行が多ければ、残りの行は空のまま', () => {
    const book = insertBook({}, {})
    const sheets = readTenkoSheets(book, DAY)
    const out = fillTenkoBook(book, sheets, matchCalls(sheets, [{ ...e(1, 'pre'), position: { vehicle_name: '1234' } }]).byKey)!
    expect(rowsOf(strFromU8(unzipSync(out)['xl/worksheets/sheet1.xml']!)).map(r => r.slice(0, 2).concat(r[4]!))).toEqual([[12, '1234', '10:00'], [13, '56', ''], [14, '1234', ''], [15, '78', '']])
  })

  it('Y より右のセル (様式の右の注意書き) は挿入した行に写さない。図形の rels が無いシートにも挿入する', () => {
    const z = fillInsert(insertBook({ rows: [[56]], aa: '注意' }, {}))
    expect(z['xl/worksheets/sheet1.xml']).toMatch(/<row r="12">.*<c r="AA12" s="3" t="s">.*<\/row><row r="13">((?!AA13).)*<\/row>/)
  })
})

describe('載せる日付', () => {
  it('移していなければ着信・測定の日 (日本時間)、移していればその日', () => {
    const late = '2026-12-18T15:56:00Z'
    expect(entryDate({ started_at: late })).toBe('2026-12-19')
    expect([sheetDateOf({ started_at: late }), sheetDateOf({ started_at: late, sheet_date: null })]).toEqual(['2026-12-19', '2026-12-19'])
    expect(sheetDateOf({ started_at: late, sheet_date: '2026-12-18' })).toBe('2026-12-18')
  })
})

describe('点呼者の設定', () => {
  it.each([['架空 太郎', '架空'], ['監督　花子', '監督'], [' 前後 ', '前後'], ['ひとり', 'ひとり']])('%j の苗字は %j', (name, want) => {
    expect(surname(name)).toBe(want)
  })

  describe('覚えた点呼者の設定', () => {
    const saveOld = (old: unknown) => saveHandle(old, 'tenko-sheet-manager-slots')
    beforeEach(() => { vi.stubGlobal('indexedDB', new IDBFactory()) })
    afterEach(() => { vi.unstubAllGlobals() })

    it('保存が無ければ「入れる」は外れ、営業所は空', async () => {
      expect(await loadManagerSetting()).toEqual({ on: false, office_id: '', offices: {} })
    })
    it('★ 新しい形はそのまま読む', async () => {
      await saveManagerSetting({ on: true, office_id: 'o1', offices: { 'a.xlsx': 'o2' } })
      expect(await loadManagerSetting()).toEqual({ on: true, office_id: 'o1', offices: { 'a.xlsx': 'o2' } })
      await saveManagerSetting({ on: false, office_id: '', offices: {} })
      expect(await loadManagerSetting()).toEqual({ on: false, office_id: '', offices: {} })
    })
    it('★ 時間帯の表を覚えていた頃の { on, slots } からは「入れる」だけを引き継ぐ', async () => {
      await saveOld({ on: true, slots: [{ end: '06:00', employee_id: 'm1' }] })
      expect(await loadManagerSetting()).toEqual({ on: true, office_id: '', offices: {} })
      await saveOld({ on: false, slots: [] })
      expect(await loadManagerSetting()).toEqual({ on: false, office_id: '', offices: {} })
    })
    it('★ 時間帯ごとに「入れる」を覚えていた頃の配列は、人を選んだ時間帯のどれかに「入れる」があれば入れる (名前で覚えていた時間帯は数えない)', async () => {
      await saveOld([{ on: false, end: '06:00', employee_id: 'm1' }, { on: true, end: '', employee_id: 'm2' }])
      expect(await loadManagerSetting()).toEqual({ on: true, office_id: '', offices: {} })
      await saveOld([{ on: true, end: '06:00', name: '管理' }, { on: false, end: '', employee_id: 'm1' }])
      expect(await loadManagerSetting()).toEqual({ on: false, office_id: '', offices: {} })
    })
  })
})
