import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IDBFactory } from 'fake-indexeddb'
import { strFromU8, unzipSync, zipSync as zip } from 'fflate'
import { fakeBook, fakeCall, fakeFile, fakeFolder, onVehicle, type FakeSheet } from '../helpers/tenko-book'
import {
  addPrefecturePlace, addSources, dtakoVehicleKey, entryPlace, fillTenkoBook, filledBookName, loadPrefecturePlaces, loadSources, matchCalls,
  openTenkoBook, pickSheetDir, pickSheetFiles, placeName, readSources, readTenkoSheets, savePrefecturePlaces, saveSources, sheetVehicleKey,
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

describe('時刻を入れた写し', () => {
  const at = (id: string, time: string, v: string, ...tenko_kinds: ('pre' | 'mid' | 'post')[]) => fakeCall(id, `2026-12-01T${time}:30Z`, { ...onVehicle(v), tenko_kinds })
  const book = open([
    { name: '㈱26.12.1', rows: [[1234, '架空 太郎'], [56]] }, { name: '㈱26.12.1支店', rows: [[78], [90]] }, { name: '㈱26.12.2', selected: true, rows: [[1234]] },
    { name: '欠け', path: 'nowhere.xml' },
  ])
  const sheets = readTenkoSheets(book, DAY)
  const fill = (...calls: ReturnType<typeof at>[]) => fillTenkoBook(book, sheets, matchCalls(sheets, calls).byKey)

  it('★ 時刻の付いた欄だけを書式を残して置き換え、2 枚とも 1 冊に入れる。ほかのファイルは元と同じ', () => {
    const out = fill(at('a', '00:05', '1234', 'pre'), at('b', '01:05', '1234', 'pre', 'mid'), at('c', '09:00', '78', 'post'), at('d', '02:00', '56'))!
    const [before, after] = [unzipSync(book.bytes), unzipSync(out)]
    const text = (z: typeof before, n: number) => strFromU8(z[`xl/worksheets/sheet${n}.xml`]!)
    const cell = (ref: string, s: number, t: string) => `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${t}</t></is></c>`
    expect(text(after, 1)).toBe(text(before, 1).replace('<sheetView ', '<sheetView tabSelected="1" ')
      .replace('<c r="D12" s="15"/>', cell('D12', 15, '09:05・10:05')).replace('<c r="M12" s="16"/>', cell('M12', 16, '10:05')))
    expect(text(after, 2)).toBe(text(before, 2).replace('<c r="S12" s="17"/>', cell('S12', 17, '18:00')))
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
    const { books, errors } = await readSources(asSources([
      shared,
      fakeFolder('点呼', [good('c.XLSX'), shared, fakeFile('b.xlsx', new Uint8Array([1])), good('~$a.xlsx'), good('memo.txt')]),
      fakeFile('消えた.xlsx', new DOMException('x', 'NotFoundError') as unknown as Error),
      fakeFile('拒否.xlsx', new Uint8Array(), 'denied'),
      fakeFile('例外.xlsx', new Uint8Array(), new Error('だめ')),
      fakeFolder('空', []),
      good('z.xlsx'),
    ]))
    expect(books.map(b => b.name)).toEqual(['a.xlsx', 'c.XLSX', 'z.xlsx'])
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
  const fillOne = (sheet: Partial<FakeSheet>, entries: TimedEntry[], extra: Record<string, string> = { '[Content_Types].xml': CT }, byPref: string[] = []) => {
    const book = open([{ name: '26.12.1', rows: [[1234]], choices: true, ...sheet }], extra)
    const sheets = readTenkoSheets(book, DAY)
    const out = fillTenkoBook(book, sheets, matchCalls(sheets, entries).byKey, byPref)
    return out && Object.fromEntries(Object.entries(unzipSync(out)).map(([k, v]) => [k, strFromU8(v)]))
  }
  /** 楕円の [列, 列の中の左端 px, 行, 行の中の上端 px, 幅 px, 高さ px] */
  const ellipses = (drawing: string) => [...drawing.matchAll(/<xdr:from><xdr:col>(\d+)<\/xdr:col><xdr:colOff>(\d+)<\/xdr:colOff><xdr:row>(\d+)<\/xdr:row><xdr:rowOff>(\d+)<\/xdr:rowOff><\/xdr:from><xdr:to><xdr:col>\d+<\/xdr:col><xdr:colOff>(\d+)<\/xdr:colOff><xdr:row>\d+<\/xdr:row><xdr:rowOff>(\d+)</g)]
    .map(([, c, x, r, y, x2, y2]) => [Number(c), Number(x) / 9525, Number(r), Number(y) / 9525, (Number(x2) - Number(x)) / 9525, (Number(y2) - Number(y)) / 9525])
  const inline = (z: Record<string, string>, ref: string) => new RegExp(`<c r="${ref}"[^>]*><is><t xml:space="preserve">([^<]*)<`).exec(z['xl/worksheets/sheet1.xml']!)?.[1]

  it('★ 場所の欄に電話の市区町村 (県名で書くと登録した物は県名) を入れ、対面①電話②・検知器使用・酒気帯びに丸を付ける', () => {
    const z = fillOne({}, [
      phone('00:05', '架空100か1234', '架空市場長崎県諫早市架空町', 'pre'), phone('00:10', '架空100か1234', '長崎県諫早市架空町2', 'pre'),
      phone('03:00', '架空100か1234', '大阪府大阪市北区架空1', 'mid'), phone('03:30', '架空100か1234', null, 'mid'), measure('03:10', '1234', false, 'mid'),
      measure('09:00', '1234', true, 'post'),
    ], undefined, ['大阪市'])!
    expect([inline(z, 'E12'), inline(z, 'N12'), inline(z, 'T12')]).toEqual(['諫早市', '大阪府', undefined])
    expect(inline(z, 'M12')).toBe('12:00・12:10・12:30')
    const drawing = z['xl/drawings/drawing1.xml']!
    // F = 5 列目 (0 始まり) の「1 ・ 2」の 2、O・P の有・無、U の 1、V・W の有。既定の列の幅 9 = 72px、行の高さ 13.5pt = 18px
    expect(ellipses(drawing)).toEqual([
      [5, 72 / 2 + 15 - 6, 11, 1, 12, 16], [14, 36 - 12 - 9, 11, 1, 18, 16], [15, 36 + 12 - 9, 11, 1, 18, 16],
      [20, 36 - 15 - 6, 11, 1, 12, 16], [21, 36 - 12 - 9, 11, 1, 18, 16], [22, 36 - 12 - 9, 11, 1, 18, 16],
    ])
    expect([...drawing.matchAll(/cNvPr id="(\d+)" name="丸 \d+"/g)].map(m => m[1])).toEqual(['1', '2', '3', '4', '5', '6'])
    expect(drawing).toContain('prst="ellipse"')
    // 図形の置き場を作り、シート・rels・Content_Types に結ぶ
    expect(z['xl/worksheets/_rels/sheet1.xml.rels']).toContain('Id="rIdTenkoCircles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"')
    expect(z['xl/worksheets/sheet1.xml']).toMatch(/^<worksheet xmlns:r="[^"]+">.*<\/sheetData><drawing r:id="rIdTenkoCircles"\/><\/worksheet>$/)
    expect(z['[Content_Types].xml']).toContain('<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/></Types>')
  })

  it('★ 電話だけの点呼は対面①電話②の 2 だけ。検知器使用・酒気帯びには付けない (電話からは分からない)', () => {
    const z = fillOne({}, [phone('00:05', '1234', null, 'pre')])!
    expect(ellipses(z['xl/drawings/drawing1.xml']!).map(e => e[0])).toEqual([5])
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
