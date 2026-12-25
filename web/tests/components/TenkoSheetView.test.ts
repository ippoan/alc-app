import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IDBFactory } from 'fake-indexeddb'
import { ref } from 'vue'
import { DOMWrapper, flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { strFromU8, unzipSync } from 'fflate'
import { openTenkoBook } from '~/utils/tenko-sheet'
import TenkoSheetView from '~/components/TenkoSheetView.vue'
import PhoneCallTenkoKinds from '~/components/PhoneCallTenkoKinds.vue'
import PhoneCallPositions from '~/components/PhoneCallPositions.vue'
import type { PhoneCall } from '~/types'
import { everyTenMinutes, fakeBook, fakeCall, fakeFile, onVehicle } from '../helpers/tenko-book'

const h = vi.hoisted(() => ({
  list: vi.fn(), save: vi.fn(), load: vi.fn(), store: vi.fn(), employees: vi.fn(), offices: vi.fn(), sessions: vi.fn(), lookup: vi.fn(), mark: vi.fn(), legacy: vi.fn(),
  places: vi.fn(), storePlaces: vi.fn(), saveCall: vi.fn(), setting: vi.fn(), storeSetting: vi.fn(), positions: vi.fn(), managers: vi.fn(), saveManager: vi.fn(), shifts: vi.fn(), roster: vi.fn(), ops: vi.fn(), importOps: vi.fn(), logs: vi.fn(), current: vi.fn(), backfill: vi.fn(), cached: vi.fn(), order: vi.fn(), storeOrder: vi.fn(), forget: vi.fn(), kept: vi.fn(), runs: vi.fn(), run: vi.fn(),
}))
const changes = ref(0)
mockNuxtImport('usePhoneCallChanges', () => () => changes)
mockNuxtImport('useManagerDeviceToken', () => () => ({ managerJwtRecoveredCount: ref(0) }))
const legacyPresent = ref(false)
mockNuxtImport('useLegacyAlcPresence', () => () => legacyPresent)
vi.mock('~/utils/legacy-alc-read', () => ({ readLegacyAlc: h.legacy }))
vi.mock('~/utils/api', async o => ({
  ...await o<object>(), listPhoneCalls: h.list, getEmployees: h.employees, listOfficeShortNames: h.offices, listTenkoSessions: h.sessions, lookupMeasurementMarks: h.lookup, saveMeasurementMark: h.mark, savePhoneCall: h.saveCall, listPhoneCallPositions: h.positions,
  listManagerShortNames: h.managers, saveManagerShortName: h.saveManager, listManagerShifts: h.shifts, getManagerRoster: h.roster, listOperations: h.ops,
  listCurrentVehicles: h.current, listTenkoSheetRuns: h.runs, saveTenkoSheetRun: h.run,
}))
// 動態の使い回しは `vehicle-log-cache.test.ts` で見る。ここでは車ごとに `h.logs` を読み、手元に在った分は `h.cached`
vi.mock('~/utils/vehicle-log-cache', () => ({
  loadVehicleDay: async (day: string, cds: string[], onCached?: (logs: Map<string, unknown>) => void, force = false) => {
    const cached = force ? new Map() : h.cached()
    if (cached.size) onCached?.(cached)
    const read = await Promise.all(cds.map(async (cd) => {
      try {
        return [[cd, await h.logs(cd, day)]] as const
      }
      catch {
        return []
      }
    }))
    return new Map(read.flat())
  },
}))
vi.mock('~/utils/operations-import', async o => ({ ...await o<object>(), importOperations: h.importOps }))
vi.mock('~/utils/vehicle-log-backfill', async o => ({ ...await o<object>(), backfillVehicleLog: h.backfill }))
vi.mock('~/utils/tenko-forms', async o => ({ ...await o<object>(), saveBytes: h.save }))
// ハンドルの代わりは関数を持つので、IndexedDB には入らない
vi.mock('~/utils/tenko-sheet', async o => ({
  ...await o<object>(), loadSources: h.load, saveSources: h.store, loadPrefecturePlaces: h.places, savePrefecturePlaces: h.storePlaces,
  loadManagerSetting: h.setting, saveManagerSetting: h.storeSetting, loadVehicleMemory: h.order, rememberVehicles: h.storeOrder, forgetVehicles: h.forget, loadRememberedBooks: h.kept,
}))

const w = window as unknown as { showDirectoryPicker?: unknown, showOpenFilePicker?: unknown }
// 46357 = 2026-12-01
const book = fakeFile('架空.xlsx', fakeBook([
  { name: '㈱26.12.1', rows: [[1234, '架空 太郎', '運行'], [56]] }, { name: '㈱26.12.1支店', a3: '46358', rows: [[78]] }, { name: '㈱26.12.2', a3: '46358', rows: [[90]] },
]))
const other = fakeFile('別.xlsx', fakeBook([{ name: '㈱26.12.2', a3: '46358', rows: [[5]] }]))
const at = (id: string, time: string, extra: Partial<PhoneCall> = {}) => fakeCall(id, `2026-12-01T${time}:00Z`, extra)
/** 日本時間 8〜12 時は「管理 一郎」(略称なし)、12 時〜翌 8 時は「監」 */
const ROSTER = {
  groups: [],
  shifts: [
    { id: 'A', office_id: 'o1', group_id: null, name: 'A', start: '08:00', end: '12:00', sort_order: 1, deleted: false },
    { id: 'B', office_id: 'o1', group_id: null, name: 'B', start: '12:00', end: '08:00', sort_order: 2, deleted: false },
  ],
  entries: [
    { date: '2026-12-01', shift_id: 'A', employee_id: 'm1', name: '管理 一郎', short_name: null },
    { date: '2026-12-01', shift_id: 'B', employee_id: 'm2', name: '監督　花子', short_name: '監' },
  ],
}

describe('TenkoSheetView', () => {
  let c: Awaited<ReturnType<typeof mountSuspended>>
  const all = (id: string) => c.findAll(`[data-testid="${id}"]`)
  const texts = (id: string) => all(id).map(e => e.text().replace(/\s+/g, ' '))
  const click = async (id: string, i = 0) => {
    await all(id)[i]!.trigger('click')
    await vi.waitFor(() => {
      if (all('sheet-busy').length) throw new Error('busy')
    })
    await flushPromises()
  }
  // 印の切り替え・日付の移動・動態の取り直しのボタンの字は除く
  const cells = (i: number) => all('sheet-row')[i]!.findAll('td').map(t => t.text().replace(/始中終×|前の日へ次の日へ|\s*動態を取り直す/g, ''))

  async function mount(sources: unknown[], calls: PhoneCall[] = []) {
    h.load.mockResolvedValue(sources)
    h.list.mockResolvedValue({ calls, phones: [] })
    c = await mountSuspended(TenkoSheetView)
    await flushPromises()
  }

  beforeEach(() => {
    vi.resetAllMocks()
    vi.useFakeTimers({ now: new Date('2026-12-01T08:00:00Z'), toFake: ['Date', 'setInterval', 'clearInterval'] })
    globalThis.indexedDB = new IDBFactory()
    localStorage.removeItem('tenko-sheet-graph-hidden')
    // 自動の振り分けは「自動で振り分ける」の中だけで入れる
    localStorage.setItem('tenko-sheet-auto-kinds', '0')
    legacyPresent.value = false
    h.employees.mockResolvedValue([
      { id: 'e1', code: '9001', name: '架空 太郎', role: ['driver'] }, { id: 'e2', code: '9002', name: '架空 次郎', role: ['driver'] },
      { id: 'm1', code: '8001', name: '管理 一郎', role: ['manager'] }, { id: 'm2', code: '8002', name: '監督　花子', role: ['manager', 'admin'] },
      { id: 'm3', code: '8003', name: '管理 退職', role: ['manager'], retire_date: '2026-01-01' },
    ])
    h.offices.mockResolvedValue({ offices: [] })
    h.sessions.mockResolvedValue({ sessions: [], total: 0, page: 1, per_page: 100 })
    h.lookup.mockImplementation(async ({ rows }: { rows: unknown[] }) => ({ marks: [], vehicles: rows.map(() => null) }))
    h.legacy.mockResolvedValue(undefined)
    h.places.mockResolvedValue([])
    h.order.mockResolvedValue([])
    h.storeOrder.mockImplementation(async (now: { source: string }[], add: { source: string }) => [...now.filter(m => m.source !== add.source), { ...add, hasExcel: true }])
    h.forget.mockImplementation(async (now: { source: string }[], source: string) => now.filter(m => m.source !== source))
    h.setting.mockResolvedValue({ on: false, office_id: '', offices: {} })
    h.shifts.mockResolvedValue({ offices: [{ id: 'o1', name: '本社', company_name: '架空運輸' }, { id: 'o2', name: '支店', company_name: null }], groups: [], shifts: [] })
    h.roster.mockResolvedValue(ROSTER)
    h.ops.mockResolvedValue([])
    h.logs.mockResolvedValue([])
    h.cached.mockReturnValue(new Map())
    h.current.mockResolvedValue([])
    h.runs.mockRejectedValue(new Error('404'))
    h.managers.mockResolvedValue({ managers: [{ employee_id: 'm1', name: '管理 一郎', short_name: null }, { employee_id: 'm2', name: '監督　花子', short_name: '監' }] })
    w.showDirectoryPicker = vi.fn()
  })
  afterEach(() => {
    c.unmount()
    vi.useRealTimers()
    delete w.showDirectoryPicker
    delete w.showOpenFilePicker
  })

  it('使えないブラウザではそう出す', async () => {
    delete w.showDirectoryPicker
    await mount([])
    expect(all('sheet-unsupported')).toHaveLength(1)
    expect(h.load).not.toHaveBeenCalled()
  })

  it('★ ファイルとフォルダを足し、1 つずつ外せて、その都度覚える。失敗は画面に出す', async () => {
    const rows = () => all('sheet-source').map(r => r.find('div').text().replace(/\s+/g, ' ').replace(/ ?未記憶.*$/, ''))
    await mount([])
    expect(all('sheet-check')[0]!.attributes('disabled')).toBeDefined()
    w.showOpenFilePicker = vi.fn(async () => [book, other, book])
    await click('sheet-add-file')
    expect(rows()).toEqual(['ファイル架空.xlsx', 'ファイル別.xlsx'])
    await click('sheet-remove')
    expect(rows()).toEqual(['ファイル別.xlsx'])
    expect(h.store.mock.calls.map(([s]) => s)).toEqual([[book, other], [other]])
    w.showDirectoryPicker = vi.fn(async () => { throw new Error('だめ') })
    await click('sheet-add-dir')
    expect(texts('sheet-error')).toEqual(['だめ'])
  })

  it('★ 登録ごとの「照合」とタブで、その表だけを出す。タブは Excel・電話を読み直さず、まだの車の動態だけを読む。ほかの表の車に当たる電話は「当たらなかった」に出さない', async () => {
    const two = fakeFile('別.xlsx', fakeBook([{ name: '㈱26.12.1', rows: [[5]] }]))
    h.current.mockResolvedValue([{ VehicleCD: 5, VehicleName: '架空100か5' }, { VehicleCD: 56, VehicleName: '架空100か56' }])
    await mount([book, two], [at('p', '01:00', { ...onVehicle('架空100か56'), tenko_kinds: ['pre'] }), at('q', '02:00', { ...onVehicle('架空100か5'), tenko_kinds: ['pre'] })])
    const tables = () => all('sheet-heading').map(t => t.text().match(/\S+\.xlsx/)![0])
    const tabs = () => all('sheet-tab').map(t => `${t.text()}${t.attributes('aria-pressed') === 'true' ? '*' : ''}`)
    const read = () => h.logs.mock.calls.map(([cd]) => cd)
    await click('sheet-check-one', 1)
    expect([tables(), tabs(), read()]).toEqual([['別.xlsx'], ['全部', '架空', '別*'], ['5']])
    expect(all('sheet-rest')).toHaveLength(0)
    await click('sheet-tab', 1)
    expect([tables(), tabs(), read()]).toEqual([['架空.xlsx', '架空.xlsx'], ['全部', '架空*', '別'], ['5', '56']])
    await click('sheet-tab', 0)
    expect([tables(), read()]).toEqual([['架空.xlsx', '架空.xlsx', '別.xlsx'], ['5', '56']])
    expect(h.list).toHaveBeenCalledTimes(1)
    // ふつうの照合は全部。読み直す
    await click('sheet-tab', 2)
    await click('sheet-check')
    expect([tabs(), h.list.mock.calls.length, read().length]).toEqual([['全部*', '架空', '別'], 2, 4])
    // 絞ったまま別の登録を外しても絞ったまま、その登録を外すと全部に戻る
    await click('sheet-tab', 2)
    await click('sheet-remove', 0)
    expect(tabs()).toEqual(['全部', '別*'])
    await click('sheet-remove', 0)
    expect(tabs()).toEqual([])
  })

  describe('登録ごとに車番と Excel を記憶する (Refs #1214)', () => {
    const memory = (source: string, keys: string[], extra: object = {}) =>
      ({ source, date: '2026-12-01', hasExcel: true, sheets: [{ book: source, company: '架空運輸', name: '', keys }], ...extra })
    const two = fakeFile('別.xlsx', fakeBook([{ name: '㈱26.12.1', rows: [[5]] }]))
    const vehicles = () => all('sheet-row').map(r => r.find('td div').text())
    const call = () => at('p', '01:00', { ...onVehicle('架空100か56'), tenko_kinds: ['pre'] })

    it('★ 押した登録だけを取り込み (同じ車番は 1 行)、記憶した分の表をすぐ出す。どれを記憶しているかが行で分かる', async () => {
      const twice = fakeFile('架空.xlsx', fakeBook([{ name: '㈱26.12.1', rows: [[56, '架空 太郎', '運行'], [1234], [56]] }, { name: '㈱26.12.1支店', rows: [[78]] }]))
      const v = onVehicle('架空100か56')
      const read = vi.spyOn(two, 'getFile')
      await mount([twice, two], [at('p', '01:00', { ...v, tenko_kinds: ['pre'] }), at('q', '02:00', { ...v, tenko_kinds: ['post'] }), at('r', '03:00', { ...v, tenko_kinds: ['pre'] })])
      expect(all('sheet-row')).toHaveLength(0)
      expect(texts('sheet-source-memory')).toEqual(['未記憶', '未記憶'])
      expect(texts('sheet-vehicles-import')).toEqual(['12/1 を取り込む', '12/1 を取り込む'])
      expect(all('tips-new')).toHaveLength(1)
      await click('sheet-vehicles-import')
      expect(read).not.toHaveBeenCalled()
      expect(texts('sheet-source-memory')).toEqual(['記憶済み 3 台 (12/1)', '未記憶'])
      const [, saved, books] = h.storeOrder.mock.calls[0]!
      expect([saved.source, saved.date, saved.sheets.map((x: { name: string, keys: string[] }) => [x.name, x.keys])]).toEqual(['架空.xlsx', '2026-12-01', [['(株)', ['56', '1234']], ['(株)支店', ['78']]]])
      expect(books.map((b: { name: string }) => b.name)).toEqual(['架空.xlsx'])
      // 2 つ目の運行は行を足して出す。乗務員・運行状況は無い
      expect(vehicles()).toEqual(['56', '次の運行', '1234', '78'])
      expect(texts('sheet-row-inserted')).toEqual(['次の運行'])
      expect(cells(0).slice(1, 3)).toEqual(['', ''])
      // 「照合」は、記憶していない登録だけ Excel を読む
      await click('sheet-check')
      expect(read).toHaveBeenCalledTimes(1)
      expect(vehicles()).toEqual(['56', '次の運行', '1234', '78', '5'])
      read.mockRestore()
    })

    it('★ 開くだけで記憶した登録の表が出て、ファイルは読まない。タブと行の「照合」で切り替えられ、ほかの日も同じ並び', async () => {
      const read = [book, two].map(f => vi.spyOn(f, 'getFile'))
      h.order.mockResolvedValue([memory('別.xlsx', ['5']), memory('架空.xlsx', ['56', '1234'])])
      await mount([book, two], [call()])
      // 登録の順
      expect(vehicles()).toEqual(['56', '1234', '5'])
      expect(all('sheet-tab').map(t => t.text())).toEqual(['全部', '架空', '別'])
      await click('sheet-tab', 2)
      expect(vehicles()).toEqual(['5'])
      await click('sheet-check-one', 0)
      expect(vehicles()).toEqual(['56', '1234'])
      await click('sheet-next')
      expect(vehicles()).toEqual(['56', '1234'])
      expect(read.map(r => r.mock.calls.length)).toEqual([0, 0])
      read.forEach(r => r.mockRestore())
    })

    it('★ ダウンロードは、記憶した登録は中身から、中身の無い登録・未記憶の登録はファイルから作る', async () => {
      const files = [book, two, fakeFile('三.xlsx', fakeBook([{ name: '㈱26.12.1', rows: [[7]] }]))]
      const read = files.map(f => vi.spyOn(f, 'getFile'))
      h.order.mockResolvedValue([memory('架空.xlsx', ['56']), memory('別.xlsx', ['5'], { hasExcel: false })])
      h.kept.mockResolvedValue([openTenkoBook('架空.xlsx', fakeBook([{ name: '㈱26.12.1', rows: [[56]] }]))])
      await mount(files, [call(), at('q', '02:00', { ...onVehicle('架空100か5'), tenko_kinds: ['pre'] }), at('r', '03:00', { ...onVehicle('架空100か7'), tenko_kinds: ['pre'] })])
      expect(h.kept).not.toHaveBeenCalled()
      await click('sheet-download')
      expect(h.kept.mock.calls).toEqual([['架空.xlsx']])
      expect(read.map(r => r.mock.calls.length)).toEqual([0, 1, 1])
      expect(h.save.mock.calls.map(([, name]) => name)).toEqual(['架空_2026-12-01.xlsx', '別_2026-12-01.xlsx', '三_2026-12-01.xlsx'])
      expect(strFromU8(unzipSync(h.save.mock.calls[0]![0])['xl/worksheets/sheet1.xml']!)).toContain('10:00')
      read.forEach(r => r.mockRestore())
    })

    it('★ 「記憶を消す」「外す」は、その登録の記憶と表だけを消す。Excel から出した表は残る', async () => {
      h.order.mockResolvedValue([memory('架空.xlsx', ['56']), memory('別.xlsx', ['5'])])
      await mount([book, two])
      await click('sheet-tab', 1)
      await click('sheet-vehicles-forget', 0)
      expect(h.forget).toHaveBeenLastCalledWith(expect.anything(), '架空.xlsx')
      expect([vehicles(), texts('sheet-source-memory')]).toEqual([['5'], ['未記憶', '記憶済み 1 台 (12/1)']])
      await click('sheet-remove', 1)
      expect(h.forget).toHaveBeenLastCalledWith(expect.anything(), '別.xlsx')
      expect(all('sheet-tables')).toHaveLength(0)
      // 記憶の表に出ていない登録の記憶を消しても、表は変わらない
      c.unmount()
      h.kept.mockResolvedValue([openTenkoBook('架空.xlsx', fakeBook([{ name: '㈱26.12.1', rows: [[56]] }]))])
      await mount([book])
      await click('sheet-download')
      await click('sheet-vehicles-forget')
      expect(vehicles()).toEqual(['56'])
    })

    it('★ 取り込めないとき (読めない・その日のシートが無い・同じ名前の登録が 2 つ) は、前の記憶を残して理由を出す', async () => {
      h.order.mockResolvedValue([memory('壊れ.xlsx', ['9'])])
      await mount([fakeFile('壊れ.xlsx', new Error('だめ')), other, book, fakeFile('架空.xlsx', new Error('別の場所'))])
      await click('sheet-vehicles-import', 0)
      expect(texts('sheet-error')).toEqual(['「壊れ.xlsx」を読めないので、取り込んでいません'])
      expect(all('sheet-source')[0]!.findAll('[data-testid="sheet-source-error"]')).toHaveLength(1)
      await click('sheet-vehicles-import', 1)
      expect(texts('sheet-error')).toEqual(['「別.xlsx」に 12/1 の車番が無いので、取り込んでいません'])
      await click('sheet-vehicles-import', 2)
      expect(texts('sheet-error')[0]).toContain('という名前の登録が 2 つある')
      expect(h.storeOrder).not.toHaveBeenCalled()
      expect(texts('sheet-source-memory')[0]).toBe('記憶済み 1 台 (12/1)')
    })

    it('読んでいる間に画面を離れたら照合しない', async () => {
      h.load.mockResolvedValue([book])
      h.order.mockResolvedValue([memory('架空.xlsx', ['56'])])
      c = await mountSuspended(TenkoSheetView)
      c.unmount()
      await flushPromises()
      expect(h.list).not.toHaveBeenCalled()
      c = await mountSuspended(TenkoSheetView)
    })
  })

  it('★ 「グラフを消す」で全部の行の帯グラフと凡例を消し、開き直しても覚えている。消していても ↓ で選べる', async () => {
    const calls = [at('p', '01:00', { ...onVehicle('架空100か56'), tenko_kinds: ['pre'] })]
    const shown = () => [all('sheet-row-timeline').length, all('tenko-timeline-legend').length, texts('sheet-graph-toggle')[0]]
    await mount([book], calls)
    await click('sheet-check')
    expect(shown()).toEqual([1, 2, 'グラフを消す'])
    await click('sheet-graph-toggle')
    expect(shown()).toEqual([0, 0, 'グラフを出す'])
    expect(all('sheet-row')[1]!.find('td').attributes('rowspan')).toBe('1')
    c.unmount()
    await mount([book], calls)
    await click('sheet-check')
    expect(shown()).toEqual([0, 0, 'グラフを出す'])
    await all('sheet-tables')[0]!.trigger('keydown', { code: 'ArrowDown' })
    await flushPromises()
    expect(all('sheet-marked')[0]!.attributes('data-selected')).toBe('true')
    await click('sheet-graph-toggle')
    expect(shown()).toEqual([1, 2, 'グラフを消す'])
  })

  it('★ 運行のデータで行を決め、車番の下にその日の運行を出す。運行は照合・日付の変更で読み、60 秒ごとには読まない (Refs #1214)', async () => {
    const op = (unko_no: string, extra: object) => ({ unko_no, crew_role: 1, driver_id: 'e1', driver_name: '架空 太郎', vehicle_name: '架空100か56', departure_at: null, return_at: null, total_distance: null, ...extra })
    h.ops.mockResolvedValue([
      // 日本時間 12/1 07:01〜19:00 (位置は 1234 だが、運行で 56 の行へ)
      op('u1', { departure_at: '2026-12-01T07:01:00Z', return_at: '2026-12-01T19:00:00Z' }),
      // 前の日に出て次の日に帰る・乗務員名なし
      op('u2', { driver_id: 'e2', driver_name: null, vehicle_name: '架空100か1234', departure_at: '2026-11-30T19:00:00Z', return_at: '2026-12-02T01:00:00Z' }),
      // 帰着なし
      op('u3', { driver_id: 'e2', driver_name: '架空 次郎', vehicle_name: '架空100か78', departure_at: '2026-12-01T10:00:00Z' }),
    ])
    await mount([book], [at('p', '00:05', { ...onVehicle('架空100か1234'), tenko_kinds: ['pre'], employee_id: 'e1', employee_name: '架空 太郎' })])
    expect(h.ops).not.toHaveBeenCalled()
    await click('sheet-check')
    // 前の日〜14 日後だが、今日 (12/1) を超えない
    expect(h.ops).toHaveBeenCalledWith('2026-11-30', '2026-12-01')
    expect(cells(0).slice(0, 4)).toEqual(['1234日報 11/30 19:00〜12/2 01:00', '架空 太郎', '運行', ''])
    expect(cells(1).slice(0, 4)).toEqual(['56日報 架空 太郎 07:01〜19:00', '', '', '09:05架空 太郎'])
    expect(texts('sheet-row-operation')).toEqual(['日報 11/30 19:00〜12/2 01:00', '日報 架空 太郎 07:01〜19:00', '日報 架空 次郎 10:00〜'])
    expect(all('sheet-operations-error')).toHaveLength(0)
    // 60 秒ごとの読み直しには入れない
    vi.advanceTimersByTime(60_000)
    await flushPromises()
    expect(h.list).toHaveBeenCalledTimes(2)
    expect(h.ops).toHaveBeenCalledTimes(1)
    // 日付を変えると読み直す (前の日〜14 日後。今日まで)
    h.ops.mockResolvedValue([])
    await click('sheet-prev')
    expect(h.ops).toHaveBeenLastCalledWith('2026-11-29', '2026-12-01')
    c.find<HTMLInputElement>('[data-testid="sheet-date"]').element.value = '2026-11-01'
    await c.find('[data-testid="sheet-date"]').trigger('change')
    await flushPromises()
    // 11/1 なら 14 日後の 11/15 まで
    expect(h.ops).toHaveBeenLastCalledWith('2026-10-31', '2026-11-15')
    expect(all('sheet-row-operation')).toHaveLength(0)
  })

  it('★ 運行の時刻は日本時間の壁時計で読み、空の運行 (0 km) は出さない (Refs #1214)', async () => {
    vi.setSystemTime(new Date('2026-12-20T10:00:00Z'))
    const op = (unko_no: string, extra: object) => ({ unko_no, crew_role: 1, driver_id: 'e1', driver_name: '架空 太郎', vehicle_name: '架空100か2536', total_distance: 100.2, ...extra })
    h.ops.mockResolvedValue([
      // 本番の実測と同じ形: 2536 が 03:56〜09:29 (JST)、3728 が 09:45〜17:19 (JST)
      op('2612200356540000002536', { departure_at: '2026-12-20T03:56:54Z', return_at: '2026-12-20T09:29:41Z' }),
      op('2612200945090000003728', { vehicle_name: '架空100か3728', departure_at: '2026-12-20T09:45:09Z', return_at: '2026-12-20T17:19:35Z' }),
      // 10/19 からカードを読むまでの、乗務員名なし・0 km の空の運行
      op('2610190818010000002536', { driver_name: '', total_distance: 0, departure_at: '2026-10-19T17:18:01Z', return_at: '2026-12-20T09:27:00Z' }),
    ])
    const dayBook = fakeFile('架空.xlsx', fakeBook([{ name: '㈱26.12.20', a3: '46376', rows: [[3728], [2536]] }]))
    const call = (id: string, started_at: string) => fakeCall(id, started_at, { employee_id: 'e1', employee_name: '架空 太郎', tenko_kinds: ['mid'], position: null })
    await mount([dayBook], [call('a', '2026-12-20T03:38:25Z'), call('b', '2026-12-20T05:08:04Z'), call('c', '2026-12-20T06:53:13Z')])
    await click('sheet-check')
    expect(texts('sheet-row-operation')).toEqual(['日報 架空 太郎 09:45〜17:19', '日報 架空 太郎 03:56〜09:29'])
    // 12:38・14:08・15:53 (JST) の電話は 3728 の行。2536 の行には無い
    expect(cells(0).slice(0, 6)).toEqual(['3728日報 架空 太郎 09:45〜17:19', '', '', '', '12:38架空 太郎2536 へ14:08架空 太郎2536 へ15:53架空 太郎2536 へ', ''])
    expect(cells(1).slice(0, 6)).toEqual(['2536日報 架空 太郎 03:56〜09:29', '', '', '', '', ''])
  })

  describe('電話・測定を選んで、キーで印を付ける (Refs #1214)', () => {
    const box = () => all('sheet-tables')[0]!
    const press = async (code: string, init: KeyboardEventInit = {}) => {
      const e = new KeyboardEvent('keydown', { code, key: code, bubbles: true, cancelable: true, ...init })
      box().element.dispatchEvent(e)
      await flushPromises()
      return e
    }
    const selected = () => c.findAll('[data-selected="true"]').map(e => e.text().match(/\d\d:\d\d/)![0])
    const v = { ...onVehicle('架空100か1234') }
    // 日本時間 10:00 (印なし)・12:00 (始業) は 1234、11:00 (印なし) は 56
    const three = () => [
      at('b', '03:00', { ...v, tenko_kinds: ['pre'] }), at('a', '01:00', { ...v, tenko_kinds: [] }), at('z', '02:00', { ...onVehicle('架空100か56'), tenko_kinds: [] }),
    ]

    it('★ ↑↓ で車の順・時刻の順に選び、端で止まる。帯グラフの名札も目立つ。電話が無ければ何も起きない', async () => {
      const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView')
      await mount([book], three())
      await click('sheet-check')
      for (const [code, time] of [['ArrowDown', '10:00'], ['ArrowDown', '12:00'], ['ArrowDown', '11:00'], ['ArrowDown', '11:00'], ['ArrowUp', '12:00']] as const) {
        expect((await press(code)).defaultPrevented).toBe(true)
        // 表と、帯グラフの名札
        expect(selected()).toEqual([time, time])
      }
      // その車の帯グラフ → 選んだ電話の順に、見える所まで動かす
      const targets = scroll.mock.contexts.map(e => (e as HTMLElement).dataset.timelineOf ?? (e as HTMLElement).dataset.testid)
      expect(targets).toEqual(['1234', 'sheet-unmarked', '1234', 'sheet-marked', '56', 'sheet-unmarked', '56', 'sheet-unmarked', '1234', 'sheet-marked'])
      scroll.mockRestore()
      // Shift・Ctrl と一緒では動かない
      await press('ArrowUp', { shiftKey: true })
      await press('ArrowUp', { ctrlKey: true })
      expect(selected()).toEqual(['12:00', '12:00'])
      h.list.mockResolvedValue({ calls: [], phones: [] })
      await click('sheet-next')
      await press('ArrowDown')
      expect(selected()).toEqual([])
    })

    it('★ 押して選び、S・D・F で印を付けて次へ移る。選んでいない・押しっぱなし・保存の途中では付けない', async () => {
      await mount([book], three())
      await click('sheet-check')
      await press('KeyS')
      expect(h.saveCall).not.toHaveBeenCalled()
      h.saveCall.mockReturnValue(new Promise(() => {}))
      const focus = vi.spyOn(box().element as HTMLElement, 'focus')
      all('sheet-unmarked')[0]!.element.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
      await flushPromises()
      expect(selected()).toEqual(['10:00', '10:00'])
      expect(focus).toHaveBeenCalledWith({ preventScroll: true })
      await press('KeyS', { repeat: true })
      await press('KeyS')
      await press('KeyF')
      await press('KeyD')
      expect(h.saveCall.mock.calls.map(([body, id]) => [id, body.tenko_kinds])).toEqual([['a', ['pre']], ['b', ['post']], ['z', ['mid']]])
      expect(selected()).toEqual(['11:00', '11:00'])
      await press('KeyD')
      expect(h.saveCall).toHaveBeenCalledTimes(3)
      // 印の付いた物も押して選べる
      await all('sheet-marked')[0]!.trigger('click')
      expect(selected()).toEqual(['12:00', '12:00'])
    })

    it('★ 表の外の ↓ は、電話・測定が画面に入るまではスクロールのまま、入ったら一番上の物から選ぶ。一番上で ↑ を押すとスクロールに戻る', async () => {
      await mount([book], three())
      const page = async (init: KeyboardEventInit = {}, target: Element = document.body) => {
        const e = new KeyboardEvent('keydown', { code: 'ArrowDown', bubbles: true, cancelable: true, ...init })
        target.dispatchEvent(e)
        await flushPromises()
        return e.defaultPrevented
      }
      // まだ照合していない
      expect(await page()).toBe(false)
      await click('sheet-check')
      // 1 つ目 (10:00) は画面の上に出ていて、2 つ目 (12:00) から見えている
      const tops: Record<string, number> = { '1234 a': 5000, '1234 b': 5000, '56 z': 5000 }
      const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        const top = tops[this.dataset.entry ?? ''] ?? 0
        return { top, bottom: top + 40, height: 40 } as DOMRect
      })
      expect([await page(), selected()]).toEqual([false, []])
      Object.assign(tops, { '1234 a': -10, '1234 b': 100, '56 z': 300 })
      for (const init of [{ code: 'ArrowUp' }, { shiftKey: true }, { ctrlKey: true }]) expect(await page(init)).toBe(false)
      // 日付の欄・この画面の外の部品の ↓ は取らない
      const outside = document.body.appendChild(document.createElement('button'))
      expect(await page({}, outside)).toBe(false)
      outside.remove()
      expect([await page(), selected()]).toEqual([true, ['12:00', '12:00']])
      // 続きは表のキー。一番上でさらに ↑ なら選ぶのをやめ、スクロールに任せる
      await press('ArrowUp')
      expect(selected()).toEqual(['10:00', '10:00'])
      expect((await press('ArrowUp')).defaultPrevented).toBe(false)
      expect(selected()).toEqual([])
      // 窓を開いている間は取らない
      await all('sheet-manager-short-open')[0]!.trigger('click')
      expect(await page()).toBe(false)
      rect.mockRestore()
    })

    it('★ A で位置の地図を開き、開いている間は表のキーを効かせない。位置の無い電話では開かない', async () => {
      h.positions.mockResolvedValue({ points: [] })
      await mount([book], [...three(), at('n', '04:00', { employee_id: 'e1', position: null })])
      await click('sheet-check')
      expect((await press('KeyA')).defaultPrevented).toBe(false)
      await press('ArrowDown')
      expect((await press('KeyA')).defaultPrevented).toBe(true)
      const modal = () => c.findComponent(PhoneCallPositions)
      expect(modal().props('call')).toMatchObject({ id: 'a' })
      await press('ArrowDown')
      await press('KeyS')
      expect([selected(), h.saveCall.mock.calls.length]).toEqual([['10:00', '10:00'], 0])
      modal().vm.$emit('close')
      await flushPromises()
      expect(modal().exists()).toBe(false)
      await press('ArrowDown')
      expect(selected()).toEqual(['12:00', '12:00'])
    })
  })

  describe('車番の下の動態 (Refs #1214)', () => {
    /** 12/1 の `HH:mm` (日本時間) の点 */
    const log = (time: string, AllState: string) => ({ VehicleCD: 0, VehicleName: '', DataDateTime: `2026-12-01T${time}:00+09:00`, AllState, GPSLatitude: 0, GPSLongitude: 0, AddressDispP: null, AddressDispC: null, Speed: '' })
    const DAY_LOGS = [log('05:00', '運行外'), log('06:10', '運転'), log('08:00', '休憩'), log('08:10', '運転'), log('12:00', '休息'), log('12:10', '休息'), log('20:00', '運転'), log('21:00', '運行外')]
    const states = () => all('sheet-row-vehicle-state').map(e => [e.text(), e.classes().includes('text-purple-700')])

    it('★ 運行の CD、無ければ全車の現在地で 1 台だけ一致した車の動態を、範囲・休憩・休息 (目立つ色) で出す。2 台一致・読めない車は出さない', async () => {
      // 56 は運行の CD (補助番号つき)、1234 は現在地で 1 台、78 は現在地で 2 台
      h.ops.mockResolvedValue([{ unko_no: 'u1', crew_role: 1, driver_id: 'e1', driver_name: '架空 太郎', vehicle_name: '架空100か56', vehicle_cd: '10056', departure_at: '2026-12-01T07:01:00Z', return_at: '2026-12-01T19:00:00Z', total_distance: null }])
      h.current.mockResolvedValue([
        { VehicleCD: 1234, VehicleName: '架空100か1234' }, { VehicleCD: 56, VehicleName: '架空100か56' },
        { VehicleCD: 78, VehicleName: '架空100か78' }, { VehicleCD: 1078, VehicleName: '別100か78' },
      ])
      h.logs.mockImplementation(async (cd: string) => {
        if (cd === '1234') throw new Error('403')
        return DAY_LOGS
      })
      await mount([book])
      await click('sheet-check')
      expect(h.logs.mock.calls.map(([cd, day]) => [cd, day]).sort()).toEqual([['10056', '2026-12-01'], ['1234', '2026-12-01']])
      expect(states()).toEqual([
        ['動態 06:10〜20:00', false], ['休憩 08:00〜08:10', false], ['休息 12:00〜20:00', true],
      ])
      // 56 の行の、運行の下
      expect(cells(1)[0]).toBe('56日報 架空 太郎 07:01〜19:00動態 06:10〜20:00 休憩 08:00〜08:10 休息 12:00〜20:00 その日の動態を見る')
      expect(all('sheet-error')).toHaveLength(0)
    })

    it('★ 手元に在った動態を、読み終わる前に出す', async () => {
      h.current.mockResolvedValue([{ VehicleCD: 1056, VehicleName: '架空100か56' }])
      const log = (time: string) => ({ VehicleCD: 1056, VehicleName: '架空100か56', DataDateTime: `2026-12-01T${time}:00+09:00`, AllState: '運転' })
      h.cached.mockReturnValue(new Map([['1056', [log('08:00'), log('09:00')]]]))
      let done!: (v: unknown) => void
      h.logs.mockReturnValue(new Promise((resolve) => { done = resolve }))
      await mount([book])
      await click('sheet-check')
      const shown = () => all('sheet-row')[1]!.find('td').text()
      expect(shown()).toContain('08:00〜09:00')
      done([log('08:00'), log('10:00')])
      await flushPromises()
      expect(shown()).toContain('08:00〜10:00')
    })

    it('★ 「動態を全部読み直す」は、手元の分を使わずに読み直す。読んでいる間は押せない', async () => {
      h.current.mockResolvedValue([{ VehicleCD: 1056, VehicleName: '架空100か56' }])
      const log = (time: string) => ({ VehicleCD: 1056, VehicleName: '架空100か56', DataDateTime: `2026-12-01T${time}:00+09:00`, AllState: '運転' })
      h.cached.mockReturnValue(new Map([['1056', [log('08:00'), log('09:00')]]]))
      h.logs.mockResolvedValue([log('08:00'), log('10:00')])
      await mount([book])
      expect(all('sheet-logs-reload')).toHaveLength(0)
      await click('sheet-check')
      let done!: (v: unknown) => void
      h.logs.mockReturnValue(new Promise((resolve) => { done = resolve }))
      await click('sheet-logs-reload')
      expect(texts('sheet-logs-reload')).toEqual(['動態を読み直しています…'])
      expect(all('sheet-logs-reload')[0]!.attributes('disabled')).toBeDefined()
      const shown = () => all('sheet-row')[1]!.find('td').text()
      expect(shown()).not.toContain('09:00')
      done([log('08:00'), log('11:00')])
      await flushPromises()
      expect(shown()).toContain('08:00〜11:00')
      expect(texts('sheet-logs-reload')).toEqual(['動態を全部読み直す'])
    })

    it('全車の現在地が要らなければ読まず、読めなければ運行の CD の車だけ出す。日付を変えると読み直す', async () => {
      const opOf = (vehicle: string, cd: string) => ({ unko_no: cd, crew_role: 1, driver_id: 'e1', driver_name: null, vehicle_name: vehicle, vehicle_cd: cd, departure_at: '2026-12-01T07:01:00Z', return_at: '2026-12-01T19:00:00Z', total_distance: null })
      const dayBook = fakeFile('架空.xlsx', fakeBook([{ name: '㈱26.12.1', rows: [[1234], [56]] }, { name: '㈱26.11.30', a3: '46356', rows: [[56], [78]] }]))
      h.ops.mockResolvedValue([opOf('架空100か1234', '1234'), opOf('架空100か56', '56')])
      h.logs.mockResolvedValue(DAY_LOGS)
      await mount([dayBook])
      await click('sheet-check')
      expect(h.current).not.toHaveBeenCalled()
      expect(all('sheet-row-vehicle-state')).toHaveLength(6)
      // 11/30: 78 は運行が無く、現在地も読めない
      h.current.mockRejectedValue(new Error('403'))
      h.ops.mockResolvedValue([{ ...opOf('架空100か56', '56'), departure_at: '2026-11-30T07:01:00Z', return_at: '2026-11-30T19:00:00Z' }])
      h.logs.mockClear()
      await click('sheet-prev')
      await flushPromises()
      expect(h.current).toHaveBeenCalledTimes(1)
      expect(h.logs.mock.calls).toEqual([['56', '2026-11-30']])
      expect(all('sheet-row-vehicle-state')).toHaveLength(3)
    })

    it('★ 運行終了・運行開始の点も時刻順に出し、青で目立たせる (休息は紫・ほかは灰)', async () => {
      const dayBook = fakeFile('架空.xlsx', fakeBook([{ name: '㈱26.12.1', rows: [[56]] }]))
      h.current.mockResolvedValue([{ VehicleCD: 56, VehicleName: '架空100か56' }])
      h.logs.mockResolvedValue([
        log('09:45', '運転'), log('16:09', '休憩'), log('16:14', '運転'), log('17:18', '運行終了'), log('18:50', '運行開始'), log('19:58', '休息'), log('22:35', '運転'),
      ])
      await mount([dayBook])
      await click('sheet-check')
      const color = (e: ReturnType<typeof all>[number]) => ['text-blue-700', 'text-purple-700', 'text-gray-500'].find(c => e.classes().includes(c))
      expect(all('sheet-row-vehicle-state').map(e => [e.text(), color(e)])).toEqual([
        ['動態 09:45〜22:35', 'text-gray-500'], ['休憩 16:09〜16:14', 'text-gray-500'], ['運行終了 17:18', 'text-blue-700'],
        ['運行開始 18:50', 'text-blue-700'], ['休息 19:58〜22:35', 'text-purple-700'],
      ])
    })

    it('★ 日報の行には札「日報」、動態の頭には札「動態」+ 範囲。動態の行とボタン・取り直しは同じまとまり (縦線) の中', async () => {
      h.ops.mockResolvedValue([{ unko_no: 'u1', crew_role: 1, driver_id: 'e1', driver_name: '架空 太郎', vehicle_name: '架空100か56', vehicle_cd: '56', departure_at: '2026-12-01T07:01:00Z', return_at: '2026-12-01T19:00:00Z', total_distance: null }])
      h.logs.mockResolvedValue(DAY_LOGS)
      const dayBook = fakeFile('架空.xlsx', fakeBook([{ name: '㈱26.12.1', rows: [[56]] }]))
      await mount([dayBook])
      await click('sheet-check')
      expect(all('sheet-row-operation').map(e => e.find('[data-testid="sheet-row-operation-badge"]').text())).toEqual(['日報'])
      expect(all('sheet-row-vehicle-state-badge').map(e => e.text())).toEqual(['動態'])
      expect(all('sheet-row-vehicle-state')[0]!.text()).toBe('動態 06:10〜20:00')
      const group = all('sheet-row-vehicle-state-group')
      expect(group).toHaveLength(1)
      expect(group[0]!.classes()).toContain('border-l-2')
      expect(['sheet-row-vehicle-state', 'sheet-row-day-track', 'sheet-row-vehicle-log-backfill', 'sheet-row-operation'].map(id => group[0]!.findAll(`[data-testid="${id}"]`).length)).toEqual([3, 1, 1, 0])
    })

    it('★ 同じ車番の行が 2 つあれば、最初の行の下にだけ出す。運行外しか無い車は出さない', async () => {
      const dayBook = fakeFile('架空.xlsx', fakeBook([{ name: '㈱26.12.1', rows: [[56], [56], [78]] }]))
      h.current.mockResolvedValue([{ VehicleCD: 56, VehicleName: '架空100か56' }, { VehicleCD: 78, VehicleName: '架空100か78' }])
      h.logs.mockImplementation(async (cd: string) => cd === '56' ? DAY_LOGS : [log('05:00', '運行外')])
      await mount([dayBook])
      await click('sheet-check')
      expect(all('sheet-row')[0]!.findAll('[data-testid="sheet-row-vehicle-state"]')).toHaveLength(3)
      expect(all('sheet-row')[1]!.findAll('[data-testid="sheet-row-vehicle-state"]')).toHaveLength(0)
      expect(all('sheet-row')[2]!.findAll('[data-testid="sheet-row-vehicle-state"]')).toHaveLength(0)
    })

    it('★ 運行が行より多く挿入する行が出ても、動態とボタンは元の行の下にだけ出す', async () => {
      vi.setSystemTime(new Date('2026-12-20T10:00:00Z'))
      const dayBook = fakeFile('架空.xlsx', fakeBook([{ name: '㈱26.12.20', a3: '46376', rows: [[3728, '架空 太郎', '運行']] }]))
      const v = onVehicle('架空100か3728')
      const call = (id: string, time: string, tenko_kinds: ('pre' | 'post')[]) => fakeCall(id, new Date(`2026-12-20T${time}:00+09:00`).toISOString(), { ...v, tenko_kinds })
      h.current.mockResolvedValue([{ VehicleCD: 3728, VehicleName: '架空100か3728' }])
      h.logs.mockResolvedValue(DAY_LOGS)
      await mount([dayBook], [call('e', '17:22', ['post']), call('s', '18:47', ['pre'])])
      await click('sheet-check')
      expect(all('sheet-row').map(r => r.attributes('data-inserted'))).toEqual(['false', 'true'])
      expect(all('sheet-row').map(r => [r.findAll('[data-testid="sheet-row-vehicle-state"]').length, r.findAll('[data-testid="sheet-row-day-track"]').length])).toEqual([[3, 1], [0, 0]])
    })

    it('★ 電話の時刻と動態・日報を、車ごとに 1 つの帯グラフで行の下に出す。出す物の無い車・挿入する行には出さない', async () => {
      vi.setSystemTime(new Date('2026-12-20T10:00:00Z'))
      const dayBook = fakeFile('架空.xlsx', fakeBook([{ name: '㈱26.12.20', a3: '46376', rows: [[3728], [56]] }]))
      const v = onVehicle('架空100か3728')
      const call = (id: string, time: string, tenko_kinds: ('pre' | 'post')[]) => fakeCall(id, new Date(`2026-12-20T${time}:00+09:00`).toISOString(), { ...v, tenko_kinds })
      h.current.mockResolvedValue([{ VehicleCD: 3728, VehicleName: '架空100か3728' }])
      h.logs.mockResolvedValue(DAY_LOGS.map(l => ({ ...l, DataDateTime: l.DataDateTime.replace('12-01', '12-20') })))
      await mount([dayBook], [call('e', '12:00', ['post']), call('s', '18:00', ['pre'])])
      await click('sheet-check')
      expect(all('sheet-row').map(r => [r.attributes('data-inserted'), r.find('td').attributes('rowspan')])).toEqual([['false', '3'], ['true', undefined], ['false', '1']])
      // グラフは、挿入する行の下
      expect(c.findAll('tbody tr').map(r => r.attributes('data-testid'))).toEqual(['sheet-row', 'sheet-row', 'sheet-row-timeline', 'sheet-row'])
      expect(all('sheet-row-timeline')).toHaveLength(1)
      expect(all('tenko-timeline-mark').map(m => [m.text(), m.attributes('style')])).toEqual([['☎始18:00', 'left: 75%; top: 0px;'], ['☎終12:00', 'left: 50%; top: 0px;']])
      expect(all('tenko-timeline-state').map(b => b.attributes('title'))).toEqual(['運転 06:10〜08:00', '休憩 08:00〜08:10', '運転 08:10〜12:00', '休息 12:00〜20:00', '運転 20:00〜21:00'])
      expect(all('tenko-timeline-operation')).toHaveLength(0)
      expect(all('tenko-timeline-legend')).toHaveLength(1)
    })

    it('★ 押した行だけ、その乗務員の前の日・次の日の帯を出す。別の車に乗っていればその車で。先の日は押せない', async () => {
      vi.setSystemTime(new Date('2026-12-02T08:00:00Z'))
      h.current.mockResolvedValue([{ VehicleCD: 56, VehicleName: '架空100か56' }, { VehicleCD: 78, VehicleName: '架空100か78' }])
      h.logs.mockResolvedValue(DAY_LOGS)
      const mine = { employee_id: 'e1', employee_name: '架空 太郎' }
      await mount([book], [
        at('today', '01:00', { ...mine, ...onVehicle('架空100か56'), tenko_kinds: ['pre'] }),
        fakeCall('before', '2026-11-30T03:00:00Z', { ...mine, ...onVehicle('架空100か78'), tenko_kinds: ['post'] }),
      ])
      c.find<HTMLInputElement>('[data-testid="sheet-date"]').element.value = '2026-12-01'
      await c.find('[data-testid="sheet-date"]').trigger('change')
      await click('sheet-check')
      const row = () => all('sheet-row-timeline')[0]!
      const inRow = (id: string) => row().findAll(`[data-testid="${id}"]`)
      expect(inRow('sheet-neighbor').map(b => [b.text(), b.attributes('disabled')])).toEqual([['前の日のグラフ', undefined], ['次の日のグラフ', undefined]])
      expect(all('sheet-timeline-day')).toHaveLength(0)
      h.logs.mockClear()
      let done!: (v: unknown[]) => void
      h.logs.mockReturnValueOnce(new Promise((resolve) => { done = resolve }))
      await inRow('sheet-neighbor')[0]!.trigger('click')
      expect(inRow('tenko-neighbor-loading')).toHaveLength(1)
      done(DAY_LOGS.map(l => ({ ...l, DataDateTime: l.DataDateTime.replace('12-01', '11-30') })))
      await flushPromises()
      expect(h.logs.mock.calls).toEqual([['78', '2026-11-30']])
      expect(texts('tenko-neighbor-strip')[0]).toMatch(/^11\/30 78 ☎終12:00/)
      expect(all('tenko-neighbor-strip')[0]!.findAll('[data-testid="tenko-timeline-state"]')).toHaveLength(5)
      expect(texts('sheet-timeline-day')).toEqual(['12/1 56'])
      // 次の日: 記録の無い日は同じ車。動態を読めなければそう出す
      h.logs.mockRejectedValueOnce(new Error('500'))
      await inRow('sheet-neighbor')[1]!.trigger('click')
      await flushPromises()
      expect(h.logs).toHaveBeenLastCalledWith('56', '2026-12-02')
      expect(texts('tenko-neighbor-error')).toEqual(['動態を読めませんでした'])
      expect(all('tenko-neighbor-day')).toHaveLength(2)
      // もう一度押すと閉じる。日付を変えると全部閉じる
      await inRow('sheet-neighbor')[1]!.trigger('click')
      expect(all('tenko-neighbor-day')).toHaveLength(1)
      await click('sheet-next')
      await flushPromises()
      expect(all('tenko-neighbor-day')).toHaveLength(0)
    })

    it('前の日の車の CD が決まらなければ動態は読まず、空の帯を出す', async () => {
      h.current.mockRejectedValue(new Error('403'))
      await mount([book], [at('p', '01:00', { ...onVehicle('架空100か56'), tenko_kinds: ['pre'] })])
      await click('sheet-check')
      // 今日の点呼簿では、次の日は押せない
      expect(all('sheet-neighbor').map(b => b.attributes('disabled'))).toEqual([undefined, ''])
      await click('sheet-neighbor')
      expect(h.logs).not.toHaveBeenCalled()
      expect([all('tenko-neighbor-strip').length, all('tenko-neighbor-error').length, all('tenko-neighbor-loading').length]).toEqual([1, 0, 0])
    })

    it('★ 「その日の動態を見る」で、読んだ動態をそのまま (読み直さず) 窓に出し、閉じる。日付を変えると窓も閉じる', async () => {
      h.current.mockResolvedValue([{ VehicleCD: 56, VehicleName: '架空100か56' }])
      h.logs.mockResolvedValue(DAY_LOGS.map(l => ({ ...l, VehicleName: '架空100か56' })))
      await mount([book])
      await click('sheet-check')
      const body = new DOMWrapper(document.body)
      expect(all('sheet-row-day-track').map(b => b.text())).toEqual(['その日の動態を見る'])
      await click('sheet-row-day-track')
      expect(body.find('[data-testid="vehicle-day-track-title"]').text()).toBe('12/1 架空100か56 の動態')
      expect(body.findAll('[data-testid="phone-positions-row"]')).toHaveLength(DAY_LOGS.length)
      expect(h.logs).toHaveBeenCalledTimes(1)
      await body.find('[data-testid="vehicle-day-track-close"]').trigger('click')
      expect(body.find('[data-testid="vehicle-day-track-modal"]').exists()).toBe(false)
      await click('sheet-row-day-track')
      await click('sheet-prev')
      expect(body.find('[data-testid="vehicle-day-track-modal"]').exists()).toBe(false)
    })

    it('日付を変えている間に前の日の読み込みが終わっても、前の日の動態は出さない', async () => {
      h.current.mockResolvedValue([{ VehicleCD: 56, VehicleName: '架空100か56' }])
      let release!: () => void
      h.logs.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve(DAY_LOGS) }))
      await mount([book])
      await click('sheet-check')
      h.logs.mockResolvedValue([])
      await click('sheet-prev')
      release()
      await flushPromises()
      expect(all('sheet-row-vehicle-state')).toHaveLength(0)
    })
  })

  describe('動態を取り直す (Refs #1214)', () => {
    const log = (time: string, AllState: string) => ({ VehicleCD: 0, VehicleName: '', DataDateTime: `2026-12-01T${time}:00+09:00`, AllState, GPSLatitude: 0, GPSLongitude: 0, AddressDispP: null, AddressDispC: null, Speed: '' })
    const DAY_LOGS = [log('06:10', '運転'), log('20:00', '運転')]
    const MORE_LOGS = [log('05:40', '運転'), log('06:10', '運転'), log('20:00', '運転'), log('20:30', '運転')]
    const done = (extra: object = {}) => ({
      comp_id: 'a', read_date: '2026-12-01', vehicle_no: '56', requested_at: null, started_at: null, finished_at: null,
      vehicle_cd: '10056', vehicle_name: '架空100か56', points: 140, sent: 4, ...extra,
    })
    const buttons = () => all('sheet-row-vehicle-log-backfill')
    const deferred = <T>() => {
      let resolve!: (v: T) => void
      let reject!: (e: unknown) => void
      const promise = new Promise<T>((res, rej) => {
        resolve = res
        reject = rej
      })
      return { promise, resolve, reject }
    }
    /** 行: 56 (運行の CD 10056)・56 (同じ車番)・78 (運行も現在地も無い) */
    const dayBook = fakeFile('架空.xlsx', fakeBook([{ name: '㈱26.12.1', rows: [[56], [56], [78]] }]))
    beforeEach(() => {
      h.ops.mockResolvedValue([{ unko_no: 'u1', crew_role: 1, driver_id: 'e1', driver_name: null, vehicle_name: '架空100か56', vehicle_cd: '10056', departure_at: '2026-12-01T07:01:00Z', return_at: '2026-12-01T19:00:00Z', total_distance: null }])
      h.logs.mockImplementation(async (cd: string) => cd === '10056' ? DAY_LOGS : [])
    })

    it('★ 車番の最初の行にだけ出す。運行・動態の無い車にも出す', async () => {
      await mount([dayBook])
      await click('sheet-check')
      expect(all('sheet-row').map(r => r.findAll('[data-testid="sheet-row-vehicle-log-backfill"]').length)).toEqual([1, 0, 1])
      expect(buttons().map(b => b.text())).toEqual(['動態を取り直す', '動態を取り直す'])
      expect(all('sheet-row')[2]!.findAll('[data-testid="sheet-row-vehicle-state"]')).toHaveLength(0)
    })

    it('★ 押すと取り直し中 (その行だけ押せない)、終わるとその車の動態と電話だけ読み直して結果を出す。送るのは動態の車の CD', async () => {
      const job = deferred<unknown>()
      h.backfill.mockReturnValue(job.promise)
      await mount([dayBook])
      await click('sheet-check')
      expect(all('sheet-row-vehicle-state').map(e => e.text())).toEqual(['動態 06:10〜20:00'])
      h.logs.mockClear()
      h.list.mockClear()
      await click('sheet-row-vehicle-log-backfill')
      expect(h.backfill.mock.calls[0]!.slice(0, 2)).toEqual(['2026-12-01', '10056'])
      expect(buttons().map(b => [b.text(), b.attributes('disabled') !== undefined])).toEqual([['取り直しています', true], ['動態を取り直す', false]])
      h.logs.mockImplementation(async () => MORE_LOGS)
      job.resolve([done({ vehicle_no: '10056' })])
      await flushPromises()
      expect(h.logs.mock.calls).toEqual([['10056', '2026-12-01']])
      expect(h.list).toHaveBeenCalledTimes(1)
      expect(all('sheet-row-vehicle-state').map(e => e.text())).toEqual(['動態 05:40〜20:30'])
      expect(texts('sheet-row-vehicle-log-backfill-result')).toEqual(['架空100か56 の動態を 140 点 取り直しました'])
      expect(all('sheet-row-vehicle-log-backfill-result')[0]!.classes()).toContain('text-gray-700')
      expect(buttons().map(b => [b.text(), b.attributes('disabled') !== undefined])).toEqual([['動態を取り直す', false], ['動態を取り直す', false]])
    })

    it('★ CD の決まらない車は Excel の車番を送り、取り直せた車の CD で動態を読んで出す (次からはその CD を送る)', async () => {
      h.backfill.mockResolvedValue([done({ vehicle_no: '78', vehicle_cd: '1078', vehicle_name: '架空100か78', points: 8 })])
      await mount([dayBook])
      await click('sheet-check')
      h.logs.mockImplementation(async () => DAY_LOGS)
      await click('sheet-row-vehicle-log-backfill', 1)
      expect(h.backfill.mock.calls[0]!.slice(0, 2)).toEqual(['2026-12-01', '78'])
      expect(h.logs).toHaveBeenLastCalledWith('1078', '2026-12-01')
      expect(all('sheet-row')[2]!.findAll('[data-testid="sheet-row-vehicle-state"]').map(e => e.text())).toEqual(['動態 06:10〜20:00'])
      expect(texts('sheet-row-vehicle-log-backfill-result')).toEqual(['架空100か78 の動態を 8 点 取り直しました'])
      await click('sheet-row-vehicle-log-backfill', 1)
      expect(h.backfill.mock.calls[1]!.slice(0, 2)).toEqual(['2026-12-01', '1078'])
    })

    it('読み直した動態に出す行が無ければ消す。読めなければ前のまま', async () => {
      h.backfill.mockResolvedValue([done()])
      await mount([dayBook])
      await click('sheet-check')
      h.logs.mockRejectedValue(new Error('403'))
      await click('sheet-row-vehicle-log-backfill')
      expect(all('sheet-row-vehicle-state')).toHaveLength(1)
      h.logs.mockReset().mockResolvedValue([log('05:00', '運行外')])
      await click('sheet-row-vehicle-log-backfill')
      expect(all('sheet-row-vehicle-state')).toHaveLength(0)
    })

    it.each([
      ['全部の会社で見つからない', [done({ error: 'vehicle_not_found', vehicle_cd: null }), done({ comp_id: 'b', error: 'vehicle_not_found', vehicle_cd: null })], 'この車番の車が見つかりません', 'text-amber-700'],
      ['2 台以上当たった', [done({ error: 'vehicle_ambiguous: 候補 架空100か56, 別100か56', vehicle_cd: null })], 'この車番の車が 2 台以上あるので取り直せませんでした (候補 架空100か56, 別100か56)', 'text-red-700'],
    ])('★ %s → 動態は読み直さず、電話は読み直して、そう出す', async (_n, list, text, color) => {
      h.backfill.mockResolvedValue(list)
      await mount([dayBook])
      await click('sheet-check')
      h.logs.mockClear()
      h.list.mockClear()
      await click('sheet-row-vehicle-log-backfill')
      expect(h.logs).not.toHaveBeenCalled()
      expect(h.list).toHaveBeenCalledTimes(1)
      expect(texts('sheet-row-vehicle-log-backfill-result')).toEqual([text])
      expect(all('sheet-row-vehicle-log-backfill-result')[0]!.classes()).toContain(color)
    })

    it.each([
      ['頼めない', Object.assign(new Error('x'), { status: 403 }), '動態を取り直せるのは運行管理者か管理者だけです。ログインし直してください'],
      ['打ち切り', null, '動態を取り直せませんでした: 10 分たっても取り直しが終わりませんでした。しばらくしてから「照合」で読み直してください'],
    ])('★ %s → 1 行を赤で出し、また押せる', async (_n, e, text) => {
      const { VehicleLogBackfillTimeout } = await import('~/utils/vehicle-log-backfill')
      h.backfill.mockRejectedValue(e ?? new VehicleLogBackfillTimeout())
      await mount([dayBook])
      await click('sheet-check')
      await click('sheet-row-vehicle-log-backfill')
      expect(texts('sheet-row-vehicle-log-backfill-result')).toEqual([text])
      expect(all('sheet-row-vehicle-log-backfill-result')[0]!.classes()).toContain('text-red-700')
      expect(buttons()[0]!.attributes('disabled')).toBeUndefined()
    })

    it('押し直すと前の結果を消す。画面を離れて待つのをやめたら (null) 何も出さない', async () => {
      h.backfill.mockResolvedValueOnce([done()])
      await mount([dayBook])
      await click('sheet-check')
      await click('sheet-row-vehicle-log-backfill')
      expect(all('sheet-row-vehicle-log-backfill-result')).toHaveLength(1)
      h.backfill.mockResolvedValueOnce(null)
      h.list.mockClear()
      await click('sheet-row-vehicle-log-backfill')
      expect(all('sheet-row-vehicle-log-backfill-result')).toHaveLength(0)
      expect(h.list).not.toHaveBeenCalled()
      // 画面を離れたかを渡している
      expect(h.backfill.mock.calls[1]![2]()).toBe(false)
      c.unmount()
      expect(h.backfill.mock.calls[1]![2]()).toBe(true)
      c = await mountSuspended(TenkoSheetView)
    })

    it.each([
      ['取り直しの最中', 'job'],
      ['読み直しの最中', 'reload'],
      ['失敗', 'fail'],
    ])('★ %s に日付を変えたら、前の日の結果は出さない', async (_n, when) => {
      const job = deferred<unknown>()
      const reload = deferred<unknown>()
      h.backfill.mockReturnValue(job.promise)
      await mount([dayBook])
      await click('sheet-check')
      await click('sheet-row-vehicle-log-backfill')
      if (when === 'reload') {
        h.logs.mockReturnValue(reload.promise)
        job.resolve([done()])
        await flushPromises()
        await click('sheet-prev')
        h.logs.mockResolvedValue([])
        reload.resolve(MORE_LOGS)
      }
      else {
        await click('sheet-prev')
        if (when === 'job') job.resolve([done()])
        else job.reject(new Error('x'))
      }
      await flushPromises()
      expect(all('sheet-row-vehicle-log-backfill-result')).toHaveLength(0)
      expect(all('sheet-row-vehicle-state').map(e => e.text())).not.toContain('動態 05:40〜20:30')
    })
  })

  describe('運行を取り込む (Refs #1214)', () => {
    const importDate = () => c.find<HTMLInputElement>('[data-testid="sheet-operations-import-date"]')
    const button = () => c.find('[data-testid="sheet-operations-import"]')
    const summary = { finishedAt: '2026-12-01T03:05:00.000Z', uploaded: 3, failed: 0, failedComps: 0 }

    it('★ 初期値は点呼簿の日付で、上限は JST の今日。点呼簿の日付に付いて動き、今日より先は今日にする', async () => {
      await mount([book])
      expect(importDate().element.value).toBe('2026-12-01')
      expect(importDate().attributes('max')).toBe('2026-12-01')
      expect(button().text()).toBe('12/1 に読んだ運行を取り込む')
      expect(texts('sheet-operations-import-hint')).toEqual(['帰着が日付をまたいだ運行は、次の日に読んでいることがあります'])
      await click('sheet-prev')
      expect(importDate().element.value).toBe('2026-11-30')
      expect(button().text()).toBe('11/30 に読んだ運行を取り込む')
      await click('sheet-next')
      await click('sheet-next')
      // 点呼簿は 12/2 だが、まだ読んでいない日なので今日
      expect(importDate().element.value).toBe('2026-12-01')
      // 入力でも先の日は今日に、消したら今のまま
      importDate().element.value = '2026-11-20'
      await importDate().trigger('change')
      expect(button().text()).toBe('11/20 に読んだ運行を取り込む')
      importDate().element.value = '2026-12-05'
      await importDate().trigger('change')
      expect(importDate().element.value).toBe('2026-12-01')
      importDate().element.value = ''
      await importDate().trigger('change')
      expect(importDate().element.value).toBe('2026-12-01')
    })

    it.each([
      ['2026-12-01T14:59:59Z', '2026-12-01', '12/1'],
      ['2026-12-01T15:00:00Z', '2026-12-02', '12/2'],
    ])('★ JST の境界: %s なら今日は %s', async (now, today, md) => {
      vi.setSystemTime(new Date(now))
      await mount([book])
      expect(importDate().element.value).toBe(today)
      expect(importDate().attributes('max')).toBe(today)
      expect(button().text()).toBe(`${md} に読んだ運行を取り込む`)
    })

    it('★ 押すと取り込み中を出して押せなくし、終わったら運行だけ読み直して「HH:mm に N 件」を出す (Excel・電話は読み直さない)', async () => {
      let finish!: (v: unknown) => void
      h.importOps.mockReturnValue(new Promise((r) => { finish = r }))
      await mount([book])
      await click('sheet-check')
      const calls = h.list.mock.calls.length
      expect(h.ops).toHaveBeenCalledTimes(1)
      await button().trigger('click')
      await flushPromises()
      expect(h.importOps).toHaveBeenCalledWith('2026-12-01', expect.any(Function))
      expect(h.importOps.mock.calls[0]![1]()).toBe(false)
      expect(texts('sheet-operations-importing')).toEqual(['運行を取り込んでいます (数分かかります)'])
      expect(button().attributes('disabled')).toBeDefined()
      expect(importDate().attributes('disabled')).toBeDefined()
      finish(summary)
      await flushPromises()
      expect(h.ops).toHaveBeenCalledTimes(2)
      expect(h.ops).toHaveBeenLastCalledWith('2026-11-30', '2026-12-01')
      expect(h.list.mock.calls.length).toBe(calls)
      expect(all('sheet-operations-importing')).toHaveLength(0)
      expect(button().attributes('disabled')).toBeUndefined()
      const result = c.find('[data-testid="sheet-operations-import-result"]')
      expect(result.text()).toBe('12:05 に 3 件取り込みました (失敗 0 件)')
      expect(result.classes()).toContain('text-gray-700')
    })

    it.each([
      [{ ...summary, failed: 2 }, '12:05 に 3 件取り込みました (失敗 2 件)'],
      [{ ...summary, failedComps: 1 }, '12:05 に 3 件取り込みました (失敗 0 件)。取り込めなかった会社があります'],
    ])('★ 失敗が 1 件以上なら amber (%o)', async (s, text) => {
      h.importOps.mockResolvedValue(s)
      await mount([book])
      await button().trigger('click')
      await flushPromises()
      const result = c.find('[data-testid="sheet-operations-import-result"]')
      expect(result.text()).toBe(text)
      expect(result.classes()).toContain('text-amber-700')
    })

    it('★ 頼めない (404) は理由を 1 行、赤で出し、運行は読み直さない。押し直せる', async () => {
      h.importOps.mockRejectedValue(Object.assign(new Error('x'), { status: 404 }))
      await mount([book])
      await button().trigger('click')
      await flushPromises()
      const result = c.find('[data-testid="sheet-operations-import-result"]')
      expect(result.text()).toBe('この会社はデジタコの運行を取り込む設定がありません')
      expect(result.classes()).toContain('text-red-700')
      expect(h.ops).not.toHaveBeenCalled()
      expect(button().attributes('disabled')).toBeUndefined()
    })

    it('15 分で打ち切られたらそう出す', async () => {
      const { OperationsImportTimeout } = await import('~/utils/operations-import')
      h.importOps.mockRejectedValue(new OperationsImportTimeout())
      await mount([book])
      await button().trigger('click')
      await flushPromises()
      expect(texts('sheet-operations-import-result')).toEqual(['運行を取り込めませんでした: 15 分たっても取り込みが終わりませんでした。しばらくしてから「照合」で読み直してください'])
    })

    it('★ 画面を離れたら待つのをやめさせる。やめた (null) ときは何も出さない', async () => {
      let finish!: (v: unknown) => void
      h.importOps.mockReturnValue(new Promise((r) => { finish = r }))
      await mount([book])
      await button().trigger('click')
      await flushPromises()
      const stopped = h.importOps.mock.calls[0]![1] as () => boolean
      c.unmount()
      expect(stopped()).toBe(true)
      finish(null)
      await flushPromises()
      expect(h.ops).not.toHaveBeenCalled()
      c = await mountSuspended(TenkoSheetView)
    })
  })

  it('運行を読めなければ、位置で振ってそう出す。照合の前に日付を変えても運行は読まない', async () => {
    h.ops.mockRejectedValue(new Error('500'))
    await mount([book], [at('p', '00:05', { ...onVehicle('架空100か1234'), tenko_kinds: ['pre'], employee_id: 'e1' })])
    await click('sheet-next')
    await click('sheet-prev')
    expect(h.ops).not.toHaveBeenCalled()
    await click('sheet-check')
    expect(texts('sheet-operations-error')).toEqual(['運行を読めなかったので、デジタコの位置で振っています。'])
    expect(cells(0)[3]).toBe('09:05番号なし')
    expect(all('sheet-row-operation')).toHaveLength(0)
    // 次に読めたら消える
    h.ops.mockResolvedValue([])
    await click('sheet-check')
    expect(all('sheet-operations-error')).toHaveLength(0)
  })

  it('★ 照合すると、Excel の行の順に始業・中間・終業を並べる。印なしは行の端、当たらない電話は下の一覧。ダウンロードはしない', async () => {
    await mount([book, other], [
      at('p', '00:05', { ...onVehicle('架空100か1234'), tenko_kinds: ['pre'], employee_name: '架空 太郎' }),
      at('m', '03:00', { ...onVehicle('架空100か1234'), tenko_kinds: ['mid', 'post'], caller_name: '手入力' }),
      at('n', '04:00', { ...onVehicle('架空100か1234'), tenko_kinds: [], book_name: '架空 商店' }),
      at('r', '05:00', { ...onVehicle('架空100か9999'), tenko_kinds: ['pre'], caller_number: '0300000000' }),
      at('x', '06:00', { position: null, tenko_kinds: [] }),
    ])
    expect(h.list).not.toHaveBeenCalled()
    await click('sheet-check')
    expect(h.list).toHaveBeenCalledWith(1000, { from: '2026-11-25T15:00:00.000Z', to: '2026-12-02T15:00:00.000Z' })
    expect(cells(0).slice(0, 6)).toEqual(['1234', '架空 太郎', '運行', '09:05架空 太郎', '12:00手入力', '12:00手入力'])
    expect(cells(0)[6]).toContain('13:00 架空 商店')
    expect(cells(1)).toEqual(['56', '', '', '', '', '', ''])
    expect(texts('sheet-heading')).toEqual(['架空運輸 点呼記録簿 ㈱26.12.1 架空.xlsx', '架空運輸 点呼記録簿 ㈱26.12.1支店 架空.xlsxシートの日付は 12/2'])
    expect(texts('sheet-none')).toEqual(['別.xlsx: この日のシートがありません'])
    const restRows = () => all('sheet-rest-row').map(r => r.findAll('span').slice(0, 3).map(s => s.text()))
    expect(all('sheet-rest')[0]!.find('summary').text()).toContain('1 件')
    expect(restRows()).toEqual([['15:00', '番号なし', '車両が分かりません']])
    // Excel に無い車の物は「他」を選んだときだけ、表の代わりに出す
    expect(texts('sheet-others-tab')).toEqual(['他 (1)'])
    await click('sheet-others-tab')
    expect([all('sheet-rest').length, all('sheet-others').length, restRows()]).toEqual([0, 1, [['14:00', '0300000000', '架空100か9999']]])
    expect((all('sheet-tables')[0]!.element as HTMLElement).style.display).toBe('none')
    await click('sheet-tab')
    expect([all('sheet-others').length, (all('sheet-tables')[0]!.element as HTMLElement).style.display]).toEqual([0, ''])
    expect(h.save).not.toHaveBeenCalled()
    expect(all('sheet-no-position')).toHaveLength(0)
    // 印を付けたら読み直す
    c.findComponent(PhoneCallTenkoKinds).vm.$emit('saved')
    expect(h.list).toHaveBeenCalledTimes(2)
    // 照合した欄の電話にも印の切り替えがあり、外したら読み直す
    const marked = all('sheet-marked')
    expect(marked.map(m => m.findComponent(PhoneCallTenkoKinds).props('call').id)).toEqual(['p', 'm', 'm'])
    marked[0]!.findComponent(PhoneCallTenkoKinds).vm.$emit('saved')
    expect(h.list).toHaveBeenCalledTimes(3)
  })

  it('★ 印の無い電話にも場所を出し、押すと前後の位置の地図を開く。位置の無い電話・測定には出さない', async () => {
    h.positions.mockResolvedValue({ points: [] })
    await mount([book], [
      at('p', '00:05', { ...onVehicle('1234', '兵庫県神戸市中央区架空1'), tenko_kinds: [] }),
      at('q', '03:00', { ...onVehicle('1234'), tenko_kinds: ['skip'] }),
    ])
    await click('sheet-check')
    expect(all('sheet-unmarked')).toHaveLength(2)
    expect(texts('sheet-unmarked-place')).toEqual(['神戸市中央区'])
    await click('sheet-unmarked-place')
    expect(c.findComponent(PhoneCallPositions).props('call').id).toBe('p')
  })

  it('★ 電話の横に場所 (市区町村) を出し、県名で書く市区町村を足す・外すと、表と Excel の場所が県名になる。その都度覚える', async () => {
    h.places.mockResolvedValue(['兵庫県'])
    await mount([book], [
      at('p', '00:05', { ...onVehicle('1234', '架空市場大阪府大阪市北区架空1'), tenko_kinds: ['pre'] }),
      at('q', '03:00', { ...onVehicle('1234', '兵庫県神戸市中央区架空1'), tenko_kinds: ['mid'] }),
      at('r', '04:00', { ...onVehicle('1234'), tenko_kinds: ['post'] }),
    ])
    expect(texts('sheet-prefecture-place')).toEqual(['兵庫県 ×'])
    await click('sheet-check')
    expect(texts('sheet-place')).toEqual(['大阪市北区', '兵庫県'])
    // 場所を押すと、その電話の前後の位置の地図を開く
    h.positions.mockResolvedValue({ points: [] })
    expect(c.findComponent(PhoneCallPositions).exists()).toBe(false)
    await all('sheet-place')[1]!.trigger('click')
    expect(c.findComponent(PhoneCallPositions).props('call').id).toBe('q')
    c.findComponent(PhoneCallPositions).vm.$emit('close')
    await flushPromises()
    expect(c.findComponent(PhoneCallPositions).exists()).toBe(false)
    expect(all('sheet-prefecture-add')[0]!.attributes('disabled')).toBeDefined()
    await all('sheet-prefecture-input')[0]!.setValue(' 大阪市 ')
    await c.find('[data-testid="sheet-prefecture-places"] form').trigger('submit')
    await flushPromises()
    expect(texts('sheet-prefecture-place')).toEqual(['兵庫県 ×', '大阪市 ×'])
    expect((all('sheet-prefecture-input')[0]!.element as HTMLInputElement).value).toBe('')
    expect(texts('sheet-place')).toEqual(['大阪府', '兵庫県'])
    await click('sheet-prefecture-remove')
    expect(texts('sheet-prefecture-place')).toEqual(['大阪市 ×'])
    expect(h.storePlaces.mock.calls.map(([n]) => n)).toEqual([['兵庫県', '大阪市'], ['大阪市']])
    await click('sheet-download')
    const sheet = strFromU8(unzipSync(h.save.mock.calls[0]![0])['xl/worksheets/sheet1.xml']!)
    expect(sheet).toContain('<c r="E12" t="inlineStr"><is><t xml:space="preserve">大阪府</t>')
    expect(sheet).toContain('<c r="N12" t="inlineStr"><is><t xml:space="preserve">神戸市中央区</t>')
  })

  it('★ 表があるのに営業所を選んでいない登録を、記録が残らないと大きく知らせ、選ぶと消す', async () => {
    const other = fakeFile('別.xlsx', fakeBook([{ name: '㈱26.12.1', rows: [[5]] }]))
    await mount([book, other], [])
    await click('sheet-check')
    expect(texts('sheet-no-office')[0]).toContain('架空.xlsx、別.xlsx')
    await all('sheet-source-office')[0]!.setValue('o1')
    await flushPromises()
    expect(texts('sheet-no-office')[0]).toContain('点呼簿があります: 別.xlsx')
    await all('sheet-source-office')[1]!.setValue('o2')
    await flushPromises()
    expect(all('sheet-no-office')).toHaveLength(0)
  })

  const sheetXml = (n = 0) => strFromU8(unzipSync(h.save.mock.calls.at(n)![0])['xl/worksheets/sheet1.xml']!)

  it('★ 登録ごとの営業所と「点呼者を入れる」を選んで覚え、Excel の点呼者には、その登録の営業所の勤務割から、点呼の時刻のシフトの略称 (無ければ苗字) が入る', async () => {
    const today = fakeFile('別.xlsx', fakeBook([{ name: '㈱26.12.1', rows: [[5]] }]))
    await mount([book, today], [at('p', '00:05', { ...onVehicle('1234'), tenko_kinds: ['pre'] }), at('q', '05:00', { ...onVehicle('56'), tenko_kinds: ['pre'] }), at('r', '05:00', { ...onVehicle('5'), tenko_kinds: ['pre'] })])
    expect(all('sheet-source-office').map(e => e.findAll('option').map(o => o.text()))).toEqual([['(選んでください)', '本社 (架空運輸)', '支店'], ['(選んでください)', '本社 (架空運輸)', '支店']])
    expect(all('sheet-source-no-office')).toHaveLength(2)
    await all('sheet-manager-on')[0]!.setValue(true)
    await flushPromises()
    expect(h.storeSetting.mock.lastCall![0]).toEqual({ on: true, office_id: '', offices: {} })
    await all('sheet-source-office')[0]!.setValue('o1')
    await flushPromises()
    await all('sheet-source-office')[1]!.setValue('o2')
    await flushPromises()
    expect(h.storeSetting.mock.lastCall![0]).toEqual({ on: true, office_id: '', offices: { '架空.xlsx': 'o1', '別.xlsx': 'o2' } })
    expect(all('sheet-source-no-office')).toHaveLength(0)
    h.roster.mockImplementation(async (id: string) => id === 'o1' ? ROSTER : { ...ROSTER, entries: ROSTER.entries.map(e => ({ ...e, short_name: '支' })) })
    await click('sheet-download')
    expect(all('sheet-no-office')).toHaveLength(0)
    // 着信の日付の前の日から最後の日まで
    expect(h.roster.mock.calls).toEqual([['o1', '2026-11-30', '2026-12-01'], ['o2', '2026-11-30', '2026-12-01']])
    expect(sheetXml(0)).toContain('<c r="L12" t="inlineStr"><is><t xml:space="preserve">管理</t>')
    expect(sheetXml(0)).toContain('<c r="L13" t="inlineStr"><is><t xml:space="preserve">監</t>')
    expect(sheetXml(1)).toContain('<c r="L12" t="inlineStr"><is><t xml:space="preserve">支</t>')
    expect(all('sheet-roster-error')).toHaveLength(0)
  })

  it('★ 「点呼者を入れる」が外れている・営業所が無いときは勤務割を読まず、点呼者の欄は空。登録ごとに選ぶ前の営業所は、選ぶまで使う', async () => {
    h.setting.mockResolvedValue({ on: false, office_id: 'o1', offices: {} })
    await mount([book], [at('p', '00:05', { ...onVehicle('1234'), tenko_kinds: ['pre'] })])
    expect((all('sheet-source-office')[0]!.element as HTMLSelectElement).value).toBe('')
    await click('sheet-download')
    expect(sheetXml()).not.toContain('<c r="L12" t="inlineStr">')
    expect(h.roster).not.toHaveBeenCalled()
    await all('sheet-manager-on')[0]!.setValue(true)
    await flushPromises()
    await click('sheet-download')
    expect(sheetXml(-1)).toContain('<c r="L12" t="inlineStr"><is><t xml:space="preserve">管理</t>')
    h.roster.mockClear()
    await all('sheet-source-office')[0]!.setValue('o2')
    await flushPromises()
    await all('sheet-source-office')[0]!.setValue('')
    await flushPromises()
    await click('sheet-download')
    expect(sheetXml(-1)).not.toContain('<c r="L12" t="inlineStr">')
    expect(h.roster).not.toHaveBeenCalled()
  })

  it('照合した電話・測定が無ければ勤務割を読まない。覚えた営業所が一覧に無ければそう出す', async () => {
    h.setting.mockResolvedValue({ on: true, office_id: '', offices: { '架空.xlsx': 'gone' } })
    await mount([book])
    expect(all('sheet-source-office')[0]!.findAll('option').map(o => o.text())).toEqual(['(選んでください)', '(一覧にない営業所)', '本社 (架空運輸)', '支店'])
    await click('sheet-download')
    expect(h.roster).not.toHaveBeenCalled()
  })

  it('★ 勤務割を読めなかったら、点呼者は空で Excel を出し、読めなかったと出す', async () => {
    h.setting.mockResolvedValue({ on: true, office_id: '', offices: { '架空.xlsx': 'o1' } })
    h.roster.mockRejectedValue(new Error('500'))
    await mount([book], [at('p', '00:05', { ...onVehicle('1234'), tenko_kinds: ['pre'] })])
    await click('sheet-download')
    expect(h.save).toHaveBeenCalled()
    expect(sheetXml()).not.toContain('<c r="L12" t="inlineStr">')
    expect(c.find('[data-testid="sheet-roster-error"]').text()).toContain('勤務割を読めませんでした')
    h.roster.mockResolvedValue(ROSTER)
    await click('sheet-download')
    expect(all('sheet-roster-error')).toHaveLength(0)
  })

  it('★ 「勤務割」で窓を開き、閉じると営業所の一覧を読み直す。「運行管理者の略称」の窓も開ける', async () => {
    h.setting.mockResolvedValue({ on: true, office_id: '', offices: { '架空.xlsx': 'o2' } })
    await mount([book])
    const body = new DOMWrapper(document.body)
    expect(body.find('[data-testid="roster-modal"]').exists()).toBe(false)
    await click('sheet-manager-roster-open')
    expect(body.find('[data-testid="roster-modal"]').exists()).toBe(true)
    // 窓の初めの営業所は、登録に選んだ営業所
    expect((body.find('[data-testid="roster-office"]').element as HTMLSelectElement).value).toBe('o2')
    h.shifts.mockResolvedValue({ offices: [{ id: 'o3', name: '新営業所', company_name: null }], groups: [], shifts: [] })
    await body.find('[data-testid="roster-close"]').trigger('click')
    await flushPromises()
    expect(body.find('[data-testid="roster-modal"]').exists()).toBe(false)
    expect(all('sheet-source-office')[0]!.findAll('option').map(o => o.text())).toEqual(['(選んでください)', '(一覧にない営業所)', '新営業所'])
    await click('sheet-manager-short-open')
    expect(body.find('[data-testid="manager-short-modal"]').exists()).toBe(true)
    await body.find('[data-testid="manager-short-close"]').trigger('click')
    await flushPromises()
    expect(body.find('[data-testid="manager-short-modal"]').exists()).toBe(false)
  })

  it('営業所の一覧を読めなければ、そう出す', async () => {
    h.shifts.mockRejectedValue(new Error('500'))
    await mount([book])
    expect(all('sheet-source-office')[0]!.findAll('option').map(o => o.text())).toEqual(['(選んでください)'])
    expect(c.find('[data-testid="sheet-offices-error"]').text()).toBe('営業所の一覧を読めませんでした')
  })

  it('★ 古いサーバー (印も位置も無い応答) でも表は出て、電話は下の一覧に出る', async () => {
    await mount([book], [at('a', '00:05', { employee_name: '架空 太郎' })])
    await click('sheet-check')
    expect(all('sheet-row')).toHaveLength(3)
    expect(all('sheet-rest-row')).toHaveLength(1)
    expect(all('sheet-rest')[0]!.find('button').exists()).toBe(false)
  })

  it('★ 照合してダウンロード: 登録を読み直し、ファイルごとに 1 つ出す。出さないファイルは理由を出し、押し直せる', async () => {
    const quiet = fakeFile('静か.xlsx', fakeBook([{ name: '26.12.1', rows: [[3]] }]))
    await mount([book, other, quiet, fakeFile('拒否.xlsx', new Uint8Array(), 'denied')], [
      at('p', '00:05', { ...onVehicle('1234'), tenko_kinds: ['pre'] }), at('q', '01:05', { ...onVehicle('78'), tenko_kinds: ['post'] }),
    ])
    await click('sheet-download')
    expect(h.save).toHaveBeenCalledTimes(1)
    const [bytes, name, ext] = h.save.mock.calls[0]!
    expect([name, ext]).toEqual(['架空_2026-12-01.xlsx', 'xlsx'])
    const zip = unzipSync(bytes)
    expect(strFromU8(zip['xl/worksheets/sheet1.xml']!)).toContain('>09:05<')
    expect(strFromU8(zip['xl/worksheets/sheet2.xml']!)).toContain('>10:05<')
    expect(texts('sheet-output')).toEqual([
      '架空_2026-12-01.xlsx もう一度ダウンロード', '別.xlsx 出していません: この日のシートがありません', '静か.xlsx 出していません: 入れる時刻がありません',
    ])
    expect(texts('sheet-source-error')).toEqual(['読み取りが許可されませんでした'])
    await click('sheet-output-again')
    expect(h.save.mock.calls[1]).toEqual(h.save.mock.calls[0])
  })

  it('電話を読めなければ、表は出すが Excel は出さない', async () => {
    await mount([book])
    h.list.mockRejectedValue(new Error('圏外'))
    await click('sheet-download')
    expect(h.save).not.toHaveBeenCalled()
    expect(texts('sheet-calls-error')).toEqual(['電話の着信を読めませんでした: 圏外'])
    expect(texts('sheet-error')[0]).toContain('Excel は出していません')
    expect(all('sheet-row')).toHaveLength(3)
  })

  it('★ 日付を変えると、Excel を読み直さずにその日のシートと電話を出す。遅れて届いた前の日の電話は使わない', async () => {
    const getFile = vi.spyOn(book, 'getFile')
    await mount([book], [])
    await click('sheet-next')
    expect(h.list).not.toHaveBeenCalled()
    await click('sheet-prev')
    await click('sheet-check')
    let late!: (v: unknown) => void
    h.list.mockReturnValueOnce(new Promise((resolve) => { late = resolve }))
    await click('sheet-next')
    expect(all('sheet-row')).toHaveLength(1)
    expect(cells(0)[0]).toBe('90')
    const input = all('sheet-date')[0]!
    await input.setValue('2026-11-01')
    await flushPromises()
    late({ calls: [at('late', '00:00')], phones: [] })
    await flushPromises()
    expect(all('sheet-rest')).toHaveLength(0)
    expect(all('sheet-no-position')).toHaveLength(1)
    await input.setValue('')
    expect(texts('sheet-none')).toEqual(['架空.xlsx: この日のシートがありません'])
    expect(getFile).toHaveBeenCalledTimes(1)
  })

  it('★ 載せる日付で絞り、前の日へ・次の日へ移せる。移した物は「M/D から」と出し、戻せる', async () => {
    await mount([book], [
      at('p', '00:05', { ...onVehicle('1234'), tenko_kinds: ['pre'], caller_name: '架空 太郎' }),
      // 次の日 (12/2) の 0:56 の終業を、12/1 の点呼簿に載せてある
      fakeCall('late', '2026-12-01T15:56:00Z', { ...onVehicle('1234'), tenko_kinds: ['post'], sheet_date: '2026-12-01' }),
      // 12/1 の電話を 11/30 へ移してある / 載せる日付が違う前後の日の電話
      at('away', '01:00', { ...onVehicle('1234'), tenko_kinds: ['mid'], sheet_date: '2026-11-30' }),
      fakeCall('next', '2026-12-01T16:00:00Z', { ...onVehicle('1234'), tenko_kinds: ['mid'] }),
    ])
    await click('sheet-check')
    expect(cells(0).slice(3, 6)).toEqual(['09:05架空 太郎', '', '00:56番号なし12/2 から戻す'])
    expect(all('sheet-rest')).toHaveLength(0)
    await click('sheet-move-prev')
    expect(h.saveCall).toHaveBeenLastCalledWith(expect.objectContaining({ started_at: '2026-12-01T00:05:00Z', sheet_date: '2026-11-30' }), 'p')
    expect(h.list).toHaveBeenCalledTimes(2)
    await click('sheet-move-next')
    expect(h.saveCall.mock.lastCall![0].sheet_date).toBe('2026-12-02')
    // 着信の日へ戻すときは外す
    await click('sheet-move-back')
    expect(h.saveCall).toHaveBeenLastCalledWith(expect.objectContaining({ sheet_date: '' }), 'late')
    h.saveCall.mockRejectedValue(new Error('圏外'))
    await click('sheet-move-prev')
    expect(texts('sheet-error')).toEqual(['点呼簿の日付を移せませんでした: 圏外'])
  })

  it('★ 「×」(点呼簿に登録しない) を付けた電話は「印なし」に薄くして残し (外せる)、Excel には入れない', async () => {
    await mount([book], [at('x', '00:05', { ...onVehicle('1234'), tenko_kinds: ['skip'] }), at('n', '01:05', { ...onVehicle('1234'), tenko_kinds: [] })])
    await click('sheet-check')
    expect(all('sheet-unmarked').map(u => [u.attributes('data-skipped'), u.classes().includes('text-gray-400')])).toEqual([['true', true], ['false', false]])
    expect(cells(0).slice(3, 6)).toEqual(['', '', ''])
    expect(all('sheet-unmarked')[0]!.find('[data-testid="phone-kind-skip"]').attributes('aria-pressed')).toBe('true')
  })

  it('照合した後は 60 秒ごとと、この PC で着信が残ったときに電話を読み直す', async () => {
    await mount([book])
    vi.advanceTimersByTime(60_000)
    expect(h.list).not.toHaveBeenCalled()
    await click('sheet-check')
    vi.advanceTimersByTime(60_000)
    expect(h.list).toHaveBeenCalledTimes(2)
    changes.value++
    await flushPromises()
    expect(h.list).toHaveBeenCalledTimes(3)
  })

  it('★ 同じ車番の行が 2 つ以上あれば、印なしはその車番の全部の行に出す。印を付けると運行の分け方どおり 1 つの行にだけ出る。終業の後の始業・始業の後の始業はそれぞれ次の運行 (Refs #1214)', async () => {
    const two = fakeFile('二.xlsx', fakeBook([{ name: '㈱26.12.1', rows: [[56], [56], [1234]] }]))
    const v = onVehicle('架空100か56')
    const calls = [
      at('a', '00:00', { ...v, tenko_kinds: ['pre'] }), at('b', '01:00', { ...v, tenko_kinds: ['post'] }), at('n', '01:30', { ...v, tenko_kinds: [] }),
      at('c', '02:00', { ...v, tenko_kinds: ['pre'] }), at('d', '03:00', { ...v, tenko_kinds: ['post'] }), at('o', '04:00', { ...onVehicle('架空100か1234'), tenko_kinds: [] }),
    ]
    await mount([two], calls)
    await click('sheet-check')
    /** 行ごとの、始業・中間・終業・印なしの欄の電話 */
    const placed = () => all('sheet-row').map(r => r.findAll('td').slice(-4).map(td => td.findAllComponents(PhoneCallTenkoKinds).map(k => (k.props('call') as PhoneCall).id).join(',')))
    expect(placed()).toEqual([['a', '', 'b', 'n'], ['c', '', 'd', 'n'], ['', '', '', 'o']])
    // 下の行の始業に付ける
    h.list.mockResolvedValue({ calls: calls.map(x => x.id === 'n' ? { ...x, tenko_kinds: ['pre'] } : x), phones: [] })
    await all('sheet-row')[1]!.find('[data-testid="sheet-unmarked"] [data-testid="phone-kind-pre"]').trigger('click')
    await flushPromises()
    expect(h.saveCall).toHaveBeenCalledWith(expect.objectContaining({ tenko_kinds: ['pre'] }), 'n')
    expect(placed()).toEqual([['a', '', 'b', ''], ['n', '', '', ''], ['c', '', 'd', ''], ['', '', '', 'o']])
  })

  it('★ 1 台の運行が行より多ければ、Excel で挿入する行を最後の行の下に出す。1 つの行に、始業が終業より遅い組み合わせを並べない (Refs #1214)', async () => {
    vi.setSystemTime(new Date('2026-12-20T10:00:00Z'))
    const dayBook = fakeFile('架空.xlsx', fakeBook([{ name: '㈱26.12.20', a3: '46376', rows: [[3728, '架空 太郎', '運行'], [2536]] }]))
    const v = onVehicle('架空100か3728')
    // 本番の写しと同じ形 (日本時間): 12:38 中・14:08 中・15:53 中・17:22 終・18:47 始、印なし 19:57。3728 の行は 1 つ
    const call = (id: string, time: string, tenko_kinds: ('pre' | 'mid' | 'post')[]) => fakeCall(id, new Date(`2026-12-20T${time}:00+09:00`).toISOString(), { ...v, tenko_kinds })
    const calls = [call('m1', '12:38', ['mid']), call('m2', '14:08', ['mid']), call('m3', '15:53', ['mid']), call('e', '17:22', ['post']), call('s', '18:47', ['pre']), call('n', '19:57', [])]
    await mount([dayBook], calls)
    await click('sheet-check')
    /** 行ごとの、始業・中間・終業・印なしの欄の電話 */
    const placed = () => all('sheet-row').map(r => r.findAll('td').slice(-4).map(td => td.findAllComponents(PhoneCallTenkoKinds).map(k => (k.props('call') as PhoneCall).id).join(',')))
    expect(placed()).toEqual([['', 'm1,m2,m3', 'e', 'n'], ['s', '', '', 'n'], ['', '', '', '']])
    expect(all('sheet-row').map(r => r.attributes('data-inserted'))).toEqual(['false', 'true', 'false'])
    // 挿入する行は乗務員を写し、運行状況は空ける (Excel の写しと同じ)。車番の欄は上の行からぶち抜き
    expect(cells(1).slice(0, 2)).toEqual(['次の運行 (Excel では行を足して入れます)架空 太郎', ''])
    // グラフを消すと、車番の欄は行ごと
    await click('sheet-graph-toggle')
    expect(cells(1).slice(0, 3)).toEqual(['3728次の運行 (Excel では行を足して入れます)', '架空 太郎', ''])
    await click('sheet-graph-toggle')
    expect(texts('sheet-row-inserted')).toHaveLength(1)
    // Excel の写しも同じ分け方: 12 行目の下に 1 行挿入し、18:47 はその行の始業
    await click('sheet-download')
    const xml = strFromU8(unzipSync(h.save.mock.calls[0]![0])['xl/worksheets/sheet1.xml']!)
    expect(xml).toMatch(/<c r="D13"[^>]*>(?:(?!<\/c>).)*18:47/)
    expect(xml).not.toMatch(/<c r="D12"[^>]*>(?:(?!<\/c>).)*18:47/)
    expect(xml).toMatch(/<c r="S12"[^>]*>(?:(?!<\/c>).)*17:22/)
    expect(xml).toContain('<row r="14"')
  })

  it('★ 終業＋次の始業の次の始業は、乗り換えた車の行の始業に出し、ボタンには元の 1 件 (印は全部) を渡す (Refs #1214)', async () => {
    vi.setSystemTime(new Date('2026-12-20T10:00:00Z'))
    const op = (unko_no: string, extra: object) => ({ unko_no, crew_role: 1, driver_id: 'e1', driver_name: '架空 太郎', total_distance: 100.2, ...extra })
    // 本番の実測 (井上 卓) と同じ形: 2536 が 03:56〜09:29 (JST)、3728 が 09:45〜17:19 (JST)。壁時計 + Z
    h.ops.mockResolvedValue([
      op('2536', { vehicle_name: '架空100か2536', departure_at: '2026-12-20T03:56:54Z', return_at: '2026-12-20T09:29:41Z' }),
      op('3728', { vehicle_name: '架空100か3728', departure_at: '2026-12-20T09:45:09Z', return_at: '2026-12-20T17:19:35Z' }),
    ])
    const dayBook = fakeFile('架空.xlsx', fakeBook([{ name: '㈱26.12.20', a3: '46376', rows: [[3728], [2536]] }]))
    await mount([dayBook], [fakeCall('x', '2026-12-20T00:42:00Z', { ...onVehicle('架空100か2536'), employee_id: 'e1', tenko_kinds: ['post', 'pre'] })])
    await click('sheet-check')
    /** 行ごとの、始業・中間・終業・印なしの欄の電話と、ボタンに渡した印 */
    const placed = () => all('sheet-row').map(r => r.findAll('td').slice(-4).map(td => td.findAllComponents(PhoneCallTenkoKinds).map((k) => {
      const call = k.props('call') as PhoneCall
      return `${call.id} ${call.tenko_kinds!.join('+')}`
    }).join(',')))
    expect(placed()).toEqual([['x post+pre', '', '', ''], ['', '', 'x post+pre', '']])
    await click('sheet-download')
    const xml = strFromU8(unzipSync(h.save.mock.calls[0]![0])['xl/worksheets/sheet1.xml']!)
    expect(xml).toMatch(/<c r="D12"[^>]*>(?:(?!<\/c>).)*09:42/)
    // 2536 の行の始業の欄は空のまま
    expect(xml).toContain('<c r="D13" s="15"/>')
    expect(xml).toMatch(/<c r="S13"[^>]*>(?:(?!<\/c>).)*09:42/)
  })

  describe('自動で振り分ける (Refs #1214)', () => {
    const log = (day: string, time: string, AllState: string) => ({ VehicleCD: 56, VehicleName: '架空100か56', DriverName: '(9001)架空　太郎', DataDateTime: `2026-${day}T${time}:00+09:00`, AllState, GPSLatitude: 0, GPSLongitude: 0, AddressDispP: null, AddressDispC: null, Speed: '' })
    let logs: ReturnType<typeof log>[]
    const v = onVehicle('架空100か56')
    /** 日本時間の 12/1 */
    const jst = (id: string, time: string, extra: Partial<PhoneCall> = {}) => fakeCall(id, new Date(`2026-12-01T${time}:00+09:00`).toISOString(), { ...v, tenko_kinds: [], ...extra })
    const kindsOf = () => c.findAllComponents(PhoneCallTenkoKinds).map((k) => {
      const call = k.props('call') as PhoneCall
      return `${call.id} ${call.tenko_kinds!.join('+')}${call.tenko_auto ? ' 自動' : ''}`
    })
    const autoSaves = () => h.saveCall.mock.calls.filter(([x]) => x.tenko_auto).map(([x, id]) => [id, x])

    beforeEach(() => {
      localStorage.removeItem('tenko-sheet-auto-kinds')
      logs = [log('11-30', '20:00', '休息'), log('12-01', '05:50', '休息'), log('12-01', '06:00', '運転'), log('12-01', '14:00', '休憩'), log('12-01', '15:00', '休息'), log('12-01', '16:50', '休息')]
      h.current.mockResolvedValue([{ VehicleCD: 56, VehicleName: '架空100か56' }])
      h.logs.mockImplementation(async (_cd: string, day: string) => everyTenMinutes(logs).filter(l => l.DataDateTime.startsWith(day)))
    })

    it('★ 照合すると前の日の動態も読み、印の無い電話に印を付けて、自動の印として保存する。人の印は変えない。乗務員の名前を出す', async () => {
      const calls = [jst('a', '05:30'), jst('b', '10:00'), jst('h', '11:00', { tenko_kinds: ['mid'], memo: 'x' }), jst('p', '14:10'), jst('q', '16:00')]
      await mount([book], calls)
      await click('sheet-check')
      expect(h.logs.mock.calls).toEqual([['56', '2026-12-01'], ['56', '2026-11-30']])
      expect(kindsOf()).toEqual(['a pre 自動', 'h mid', 'p post 自動', 'b ', 'q '])
      expect(texts('sheet-auto-again')).toEqual(['もう一度振り分ける (自動 2 件・要確認 2 件)'])
      expect(texts('sheet-row-vehicle-driver')).toEqual(['架空 太郎'])
      expect(autoSaves()).toEqual([
        ['p', { started_at: calls[3]!.started_at, tenko_kinds: ['post'], tenko_auto: true }],
        ['a', { started_at: calls[0]!.started_at, tenko_kinds: ['pre'], tenko_auto: true }],
      ].sort((x, y) => String(x[0]).localeCompare(String(y[0]))))
      // 決められなかった物は振り分けず、印なしで目立たせる
      expect(texts('sheet-undecided')).toEqual(['要確認', '要確認'])
      expect(all('sheet-unmarked').map(e => e.classes().includes('bg-yellow-200'))).toEqual([true, true])
      // グラフの印も自動と人の物を分ける
      expect(all('tenko-timeline-mark').filter(m => m.find('[data-auto="true"]').exists()).map(m => m.text())).toEqual(['☎終14:10', '☎始05:30'])
      // 読み直しても、同じ印は 2 回送らない
      vi.advanceTimersByTime(60_000)
      await flushPromises()
      expect(autoSaves()).toHaveLength(2)
      await click('sheet-download')
      expect(strFromU8(unzipSync(h.save.mock.calls[0]![0])['xl/worksheets/sheet1.xml']!)).toMatch(/>05:30<.*>11:00<.*>14:10</)
    })

    it('★ 自動の印を押すと人の印になる。人が外すと、また自動の印を付けて送る', async () => {
      await mount([book], [jst('a', '05:30')])
      await click('sheet-check')
      h.list.mockResolvedValue({ calls: [jst('a', '05:30', { tenko_kinds: ['pre'] })], phones: [] })
      await all('phone-kind-pre')[0]!.trigger('click')
      await flushPromises()
      expect(h.saveCall.mock.lastCall![0]).toMatchObject({ tenko_kinds: ['pre'] })
      expect(h.saveCall.mock.lastCall![0].tenko_auto).toBeUndefined()
      expect(kindsOf()).toEqual(['a pre'])
      h.list.mockResolvedValue({ calls: [jst('a', '05:30')], phones: [] })
      await all('phone-kind-pre')[0]!.trigger('click')
      await flushPromises()
      expect(kindsOf()).toEqual(['a pre 自動'])
      expect(autoSaves()).toHaveLength(2)
    })

    it('★ 今日の動態は 5 分ごとに読み足して付け直す。もう付けない物は外す', async () => {
      // 日本時間 6:30
      vi.setSystemTime(new Date('2026-11-30T21:30:00Z'))
      logs = logs.slice(0, 3)
      h.saveCall.mockResolvedValue(undefined)
      await mount([book], [jst('a', '05:20', { tenko_kinds: ['pre'], tenko_auto: true }), jst('b', '05:30'), jst('c', '06:20')])
      await click('sheet-check')
      expect(autoSaves().map(([id, x]) => [id, x.tenko_kinds])).toEqual([['a', []], ['b', ['pre']], ['c', ['mid']]])
      logs.push(log('12-01', '06:25', '停車'), log('12-01', '06:40', '休息'))
      h.logs.mockClear()
      vi.advanceTimersByTime(5 * 60_000)
      await flushPromises()
      expect(h.logs.mock.calls).toEqual([['56', '2026-12-01']])
      expect(autoSaves().at(-1)).toMatchObject(['c', { tenko_kinds: ['post'] }])
      // 読めなければ前のまま
      h.logs.mockRejectedValue(new Error('500'))
      vi.advanceTimersByTime(5 * 60_000)
      await flushPromises()
      expect(kindsOf()).toContain('c post 自動')
      // 今日でない日は読み足さない。読んでいる間に日付を変えたら捨てる
      let done!: (x: unknown[]) => void
      h.logs.mockReturnValueOnce(new Promise((resolve) => { done = resolve }))
      vi.advanceTimersByTime(5 * 60_000)
      h.logs.mockResolvedValue([])
      await click('sheet-prev')
      done(logs)
      await flushPromises()
      expect(all('sheet-row-vehicle-state')).toHaveLength(0)
      h.logs.mockClear()
      vi.advanceTimersByTime(5 * 60_000)
      await flushPromises()
      expect(h.logs).not.toHaveBeenCalled()
    })

    it('★ 2 マンは 2 人とも付け、車両ごとに 1 行のまま並べる (Refs #1214)', async () => {
      await mount([book], [
        jst('h', '05:20', { employee_id: 'e1' }), jst('m', '05:30', { employee_id: 'e2' }), jst('x', '14:10', { employee_id: 'e1' }), jst('y', '14:20', { employee_id: 'e2' }),
      ])
      await click('sheet-check')
      expect(kindsOf()).toEqual(['h pre 自動', 'm pre 自動', 'x post 自動', 'y post 自動'])
      expect(all('sheet-row-inserted')).toHaveLength(0)
      await click('sheet-download')
      expect(strFromU8(unzipSync(h.save.mock.calls[0]![0])['xl/worksheets/sheet1.xml']!)).toMatch(/>05:20・05:30<.*>14:10・14:20</)
    })

    it('★ 照合し直している間は、前後の日の動態だけで決めて送らない', async () => {
      await mount([book], [jst('m', '10:00')])
      await click('sheet-check')
      const before = autoSaves().length
      let done!: (x: unknown[]) => void
      h.logs.mockImplementationOnce(() => new Promise((resolve) => { done = resolve }))
      await click('sheet-check')
      expect(autoSaves()).toHaveLength(before)
      expect(all('sheet-undecided')).toHaveLength(0)
      done(everyTenMinutes(logs))
      await flushPromises()
      expect(kindsOf()).toEqual(['m mid 自動'])
    })

    it('★ 過去の日に残りが無ければ、終わっていると出す。旧検知機を読めていなければ、まだ分からないと出す', async () => {
      await mount([book], [jst('a', '05:30')])
      await click('sheet-check')
      expect(texts('sheet-backlog-title')).toEqual(['過去の日の振り分けは終わっています'])
      expect(texts('sheet-backlog-day')).toEqual(['11/27 残りなし', '11/28 残りなし', '11/29 残りなし', '11/30 残りなし'])
      h.legacy.mockRejectedValue(new Error('つながりません'))
      legacyPresent.value = true
      await click('sheet-check')
      expect(texts('sheet-backlog-title')).toEqual(['電話か検知器の記録を読めていないので、残りはまだ分かりません'])
      expect(texts('sheet-backlog-day')[0]).toBe('11/27 0 件')
    })

    it('★ 振り分けるたびに実行の時刻と件数を残し、その日が終わってから実行していない日は「未実行」と出す', async () => {
      h.setting.mockResolvedValue({ on: false, office_id: '', offices: { '架空.xlsx': 'o1' } })
      const run = (sheet_date: string, ran_at: string) => ({ office_id: 'o1', sheet_date, ran_at, auto_count: 0, undecided_count: 0, unknown_count: 0 })
      // 11/29 は当日だけ、11/30 は記録なし。今は 12/1 17:00
      h.runs.mockResolvedValue([run('2026-11-27', '2026-11-30T00:00:00Z'), run('2026-11-28', '2026-11-28T15:00:00Z'), run('2026-11-29', '2026-11-29T14:59:59Z')])
      localStorage.setItem('tenko-sheet-auto-kinds', '0')
      const week = fakeFile('架空.xlsx', fakeBook([{ name: '㈱26.12.1', rows: [[56]] }, { name: '㈱26.11.30', a3: '46356', rows: [[56]] }]))
      await mount([week], [jst('a', '05:30')])
      await click('sheet-check')
      expect(h.runs).toHaveBeenCalledWith('2026-11-27', '2026-12-01')
      expect(texts('sheet-backlog-day')).toEqual(['11/27 残りなし11/30 09:00 実行', '11/28 残りなし11/29 00:00 実行', '11/29 残りなし未実行', '11/30 残りなし未実行'])
      expect(texts('sheet-backlog-title')).toEqual(['まだ振り分けを実行していない日があります'])
      // 自動を切っている間は残さない
      expect(h.run).not.toHaveBeenCalled()
      // 未実行の日を押すと、自動を入れて振り分け、残す
      h.run.mockRejectedValueOnce(new Error('offline'))
      await click('sheet-backlog-day', 3)
      await flushPromises()
      expect(h.run.mock.lastCall![0]).toEqual({ office_id: 'o1', sheet_date: '2026-11-30', auto_count: 0, undecided_count: 0, unknown_count: 0 })
      expect(texts('sheet-not-run')).toHaveLength(2)
      // 残せなかったら、次に読み直したときに残し直す
      const failed = h.run.mock.calls.length
      vi.advanceTimersByTime(60_000)
      await flushPromises()
      expect(h.run).toHaveBeenCalledTimes(failed + 1)
      expect(texts('sheet-not-run')).toHaveLength(1)
      expect(texts('sheet-last-run')).toEqual(['最後の実行 12/1 17:01'])
      // 同じ件数なら残し直さないが、「もう一度振り分ける」では残す
      vi.advanceTimersByTime(60_000)
      await flushPromises()
      expect(h.run).toHaveBeenCalledTimes(failed + 1)
      await click('sheet-auto-again')
      await flushPromises()
      expect(h.run).toHaveBeenCalledTimes(failed + 2)
    })

    it('★ 2 つの会社の点呼簿は、営業所ごとに実行を残す。片方のタブで実行すると、その会社だけが済む。営業所を選んでいない登録は残さない', async () => {
      const file = (name: string, car: number) => fakeFile(name, fakeBook([{ name: '㈱26.12.1', rows: [[car]] }, { name: '㈱26.11.30', a3: '46356', rows: [[car]] }]))
      h.setting.mockResolvedValue({ on: false, office_id: 'o1', offices: { '有.xlsx': 'o1', '株.xlsx': 'o2' } })
      h.runs.mockResolvedValue([])
      await mount([file('有.xlsx', 56), file('株.xlsx', 78), file('未.xlsx', 5)], [jst('a', '05:30'), jst('q', '19:30', onVehicle('架空100か78')), jst('u', '10:00', { position: null })])
      await click('sheet-check')
      const saved = () => h.run.mock.calls.map(([x]) => [x.office_id, x.sheet_date, x.auto_count, x.undecided_count, x.unknown_count])
      expect(saved()).toEqual([['o1', '2026-12-01', 1, 0, 1], ['o2', '2026-12-01', 0, 1, 1]])
      expect(texts('sheet-not-run')).toHaveLength(4)
      // 「株」のタブで 11/30 を実行
      await click('sheet-tab', 2)
      h.run.mockClear()
      await click('sheet-backlog-day', 3)
      await flushPromises()
      expect([...new Set(h.run.mock.calls.map(([x]) => `${x.office_id} ${x.sheet_date}`))]).toEqual(['o2 2026-11-30'])
      expect(all('sheet-backlog-day')[3]!.find('[data-testid="sheet-ran-at"]').text()).toBe('12/1 17:00 実行')
      // 「有」はまだ
      await click('sheet-tab', 1)
      await flushPromises()
      expect(h.run.mock.lastCall![0]).toMatchObject({ office_id: 'o1', sheet_date: '2026-11-30' })
      // 営業所を選んでいない登録だけなら、「未実行」とも言わず、残さない
      h.run.mockClear()
      await click('sheet-tab', 3)
      await flushPromises()
      expect([h.run.mock.calls.length, all('sheet-not-run').length, all('sheet-last-run').length]).toEqual([0, 0, 0])
    })

    it('★ 同じ営業所の登録が 2 つあるときは、片方のタブだけの実行は残さない', async () => {
      const file = (name: string, car: number) => fakeFile(name, fakeBook([{ name: '㈱26.12.1', rows: [[car]] }]))
      h.setting.mockResolvedValue({ on: false, office_id: '', offices: { 'a.xlsx': 'o1', 'b.xlsx': 'o1' } })
      await mount([file('a.xlsx', 56), file('b.xlsx', 78)], [jst('a', '05:30')])
      await click('sheet-check-one')
      expect(h.run).not.toHaveBeenCalled()
      await click('sheet-tab')
      await flushPromises()
      expect(h.run.mock.calls.map(([x]) => [x.office_id, x.auto_count])).toEqual([['o1', 1]])
    })

    it('★ 保存できなければそう出し、次に電話を読み直したときに送り直す', async () => {
      h.saveCall.mockRejectedValueOnce(new Error('offline'))
      await mount([book], [jst('a', '05:30')])
      await click('sheet-check')
      expect(texts('sheet-auto-error')).toEqual(['自動の印を保存できませんでした: offline'])
      h.list.mockResolvedValue({ calls: [jst('a', '05:30')], phones: [] })
      vi.advanceTimersByTime(60_000)
      await flushPromises()
      expect(autoSaves()).toHaveLength(2)
      expect(all('sheet-auto-error')).toHaveLength(0)
    })

    it('★ 切ると、保存済みの印だけを出して何も送らない (この PC が覚える)。入れると前後の日の動態を読んで付ける', async () => {
      localStorage.setItem('tenko-sheet-auto-kinds', '0')
      await mount([book], [jst('a', '05:30'), jst('s', '14:10', { tenko_kinds: ['post'], tenko_auto: true })])
      await click('sheet-check')
      expect(kindsOf()).toEqual(['s post 自動', 'a '])
      expect([h.logs.mock.calls.length, all('sheet-undecided').length, h.saveCall.mock.calls.length]).toEqual([1, 0, 0])
      const toggle = async (on: boolean) => {
        await c.find<HTMLInputElement>('[data-testid="sheet-auto"]').setValue(on)
        await flushPromises()
      }
      await toggle(true)
      expect([localStorage.getItem('tenko-sheet-auto-kinds'), kindsOf()]).toEqual(['1', ['a pre 自動', 's post 自動']])
      expect([all('sheet-auto-again').length, texts('sheet-sort-note')]).toEqual([1, ['']])
      await toggle(false)
      // 切れていることを出し、「もう一度振り分ける」は出さない
      expect([all('sheet-auto-again').length, texts('sheet-sort-note')]).toEqual([0, ['自動の振り分けは切れています (上の設定)']])
      expect([localStorage.getItem('tenko-sheet-auto-kinds'), kindsOf()]).toEqual(['0', ['s post 自動', 'a ']])
    })

    it('★ 今日を開くと過去の日の振り残しの件数を出す (3 日前が土日祝なら前の平日まで)。押すとその日を開いて自動で振り分け、件数が減る', async () => {
      // 12/1 は火曜: 3 日前の 11/28 は土曜なので、金曜の 11/27 まで
      localStorage.setItem('tenko-sheet-auto-kinds', '0')
      const past = (id: string, day: string, time: string, extra: Partial<PhoneCall> = {}) => fakeCall(id, new Date(`2026-${day}T${time}:00+09:00`).toISOString(), { ...v, tenko_kinds: [], ...extra })
      const calls = [
        past('old', '11-26', '10:00'), past('f', '11-27', '10:00'), past('a', '11-30', '05:30'), past('b', '11-30', '14:00'),
        past('k', '11-30', '12:00', { tenko_kinds: ['mid'] }), past('x', '11-29', '10:00', { tenko_kinds: ['skip'] }), jst('t', '05:30'),
        // 車両の分からない電話も、一番下の一覧に「要確認」で出るので数える
        past('z', '11-30', '09:00', { position: null }),
      ]
      logs = [log('11-30', '05:00', '休息'), log('11-30', '06:00', '運転'), log('11-30', '07:00', '休息')]
      await mount([fakeFile('架空.xlsx', fakeBook([{ name: '㈱26.12.1', rows: [[56]] }, { name: '㈱26.11.30', a3: '46356', rows: [[56]] }]))], calls)
      await click('sheet-check')
      expect(texts('sheet-backlog-day')).toEqual(['11/27 1 件を振り分ける', '11/28 残りなし', '11/29 残りなし', '11/30 3 件を振り分ける'])
      expect(texts('sheet-backlog-title')).toEqual(['まだ振り分けていない電話・旧検知があります'])
      // 残りの無い日を開いても、切ってある自動は入れない
      await click('sheet-backlog-day', 1)
      await flushPromises()
      expect([c.find<HTMLInputElement>('[data-testid="sheet-date"]').element.value, c.find<HTMLInputElement>('[data-testid="sheet-auto"]').element.checked]).toEqual(['2026-11-28', false])
      // 押すまでは、過去の日の印を付けない
      expect(h.saveCall).not.toHaveBeenCalled()
      await click('sheet-backlog-day', 3)
      await flushPromises()
      expect(c.find<HTMLInputElement>('[data-testid="sheet-date"]').element.value).toBe('2026-11-30')
      expect(c.find<HTMLInputElement>('[data-testid="sheet-auto"]').element.checked).toBe(true)
      expect(autoSaves().map(([id, x]) => [id, x.tenko_kinds])).toEqual([['a', ['pre']]])
      expect(texts('sheet-backlog-day')).toEqual(['11/27 1 件を振り分ける', '11/28 残りなし', '11/29 残りなし', '11/30 2 件をもう一度振り分ける'])
      // 出している日のボタンは、読み直してもう一度振り分ける。前に送った印も送り直せる
      h.logs.mockClear()
      h.ops.mockClear()
      await click('sheet-backlog-day', 3)
      await flushPromises()
      expect(h.ops).toHaveBeenCalledTimes(1)
      expect(h.logs.mock.calls.map(([, day]) => day)).toEqual(['2026-11-30', '2026-11-29', '2026-12-01'])
      expect(autoSaves()).toHaveLength(2)
      await click('sheet-auto-again')
      await flushPromises()
      expect(h.ops).toHaveBeenCalledTimes(2)
      expect(texts('sheet-auto-again')).toEqual(['もう一度振り分ける (自動 1 件・要確認 2 件)'])
      expect(texts('sheet-sort-note')).toEqual(['変わりませんでした'])
      // 残った物を選び、理由を出す
      expect(all('sheet-unmarked').filter(e => e.attributes('data-selected') === 'true').map(e => e.attributes('data-entry'))).toEqual(['56 b'])
      // 選んだ「要確認」は青にする (黄を残すと、CSS の順で黄が勝って選んだことが見えない)
      const undecided = all('sheet-unmarked').filter(e => e.find('[data-testid="sheet-undecided"]').exists())
      expect(undecided.map(e => [e.attributes('data-selected'), e.classes('ring-blue-400'), e.classes('bg-yellow-200'), e.classes('ring-yellow-500')])).toEqual([['true', true, false, false]])
      expect(texts('sheet-undecided-why')).toEqual(['運行の前後 4 時間より離れています'])
      // 動態が足されて決まれば、前の件数を出す
      logs.push(log('11-30', '14:20', '運転'), log('11-30', '14:40', '休息'))
      await click('sheet-auto-again')
      await flushPromises()
      expect(texts('sheet-sort-note')).toEqual(['振り分け直しました (要確認は 2 件でした)'])
      // 残りは一番下の一覧だけなので、開いて見せる
      expect(texts('sheet-auto-again')).toEqual(['もう一度振り分ける (自動 2 件・要確認 1 件)'])
      expect((all('sheet-rest')[0]!.element as HTMLDetailsElement).open).toBe(true)
      logs.splice(-2)
      await click('sheet-auto-again')
      await flushPromises()
      // 数えていない日を開いても変わらない
      await click('sheet-prev')
      await click('sheet-prev')
      await click('sheet-prev')
      await click('sheet-prev')
      await flushPromises()
      expect(texts('sheet-backlog-day')).toEqual(['11/27 1 件を振り分ける', '11/28 残りなし', '11/29 残りなし', '11/30 2 件を振り分ける'])
    })

    it('★ 片方の会社の表だけを出しているときは、その会社の「要確認」だけを数え、タブは変えない。途中で日付を変えたら結果は出さない', async () => {
      const second = fakeFile('別.xlsx', fakeBook([{ name: '㈱26.12.1', rows: [[5]] }]))
      await mount([book, second], [jst('q', '19:30')])
      await click('sheet-check')
      expect(texts('sheet-auto-again')).toEqual(['もう一度振り分ける (自動 0 件・要確認 1 件)'])
      await click('sheet-tab', 2)
      await click('sheet-auto-again')
      await flushPromises()
      expect(texts('sheet-auto-again')).toEqual(['もう一度振り分ける (自動 0 件・要確認 0 件)'])
      expect(all('sheet-tab').map(t => t.attributes('aria-pressed'))).toEqual(['false', 'false', 'true'])
      let done!: (x: unknown[]) => void
      h.ops.mockReturnValueOnce(new Promise((resolve) => { done = resolve }))
      await click('sheet-auto-again')
      await click('sheet-prev')
      done([])
      await flushPromises()
      expect(texts('sheet-sort-note')).toEqual([''])
    })

    it('★ 2 マンの 2 人目 (車両が分からない) は、日報が出るまで振り分けず、出たらその車の行に入れて振り分ける', async () => {
      const calls = [jst('a', '05:30', { employee_id: 'e1' }), jst('b', '05:40', { employee_id: 'e2', position: null }), jst('m', '10:00', { employee_id: 'e2', position: null })]
      await mount([book], calls)
      await click('sheet-check')
      expect(kindsOf()).toEqual(['a pre 自動', 'b ', 'm '])
      expect(texts('sheet-rest-why')).toEqual(['車両が分かりません。日報が出ると、その車に振り分けます', '車両が分かりません。日報が出ると、その車に振り分けます'])
      h.ops.mockResolvedValue([{ unko_no: 'u', crew_role: 2, driver_id: 'e2', driver_name: '架空 次郎', vehicle_name: '架空100か56', vehicle_cd: '56', departure_at: '2026-12-01T06:00:00Z', return_at: '2026-12-01T14:00:00Z', total_distance: 100 }])
      await click('sheet-check')
      expect(kindsOf()).toEqual(['a pre 自動', 'b pre 自動', 'm mid 自動'])
    })

    it('★ 車が分からないのに付いている自動の印は外す。運行を読めなかったとき・車の位置が引けない古い日は外さない', async () => {
      h.ops.mockRejectedValueOnce(new Error('500'))
      await mount([book], [jst('x', '05:20', { position: null, tenko_kinds: ['pre'], tenko_auto: true }), fakeCall('old', '2026-11-20T01:00:00Z', { tenko_kinds: ['pre'], tenko_auto: true, sheet_date: '2026-12-01' })])
      await click('sheet-check')
      expect(autoSaves()).toHaveLength(0)
      await click('sheet-check')
      expect(autoSaves().map(([id, x]) => [id, x.tenko_kinds])).toEqual([['x', []]])
    })

    it('★ 同じ日に 2 台に乗った人の測定を「78 へ」で移すと、移した先の車の動きで振り分け直す。「戻す」で戻せる', async () => {
      // 56 に 10:00 まで、78 に 10:10 から乗る。9:26 の測定は 78 の始業
      h.current.mockResolvedValue([{ VehicleCD: 56, VehicleName: '架空100か56' }, { VehicleCD: 78, VehicleName: '架空100か78' }])
      const of = (list: ReturnType<typeof log>[], driver: string) => everyTenMinutes(list).map(l => ({ ...l, DriverName: driver }))
      const days: Record<string, ReturnType<typeof log>[]> = {
        56: of([log('12-01', '05:00', '休息'), log('12-01', '06:30', '運転'), log('12-01', '10:00', '運行終了')], '(9002)架空　次郎'),
        78: of([log('12-01', '10:10', '運転'), log('12-01', '12:00', '運転')], '(9002)架空　次郎'),
      }
      h.logs.mockImplementation(async (cd: string, day: string) => day === '2026-12-01' ? days[cd] ?? [] : [])
      const ref = '9002 2026/12/01 09:26:00'
      const row = (extra: object) => ({ source: 'legacy', ref, employee_code: '9002', employee_name: '架空 次郎', measured_at: '2026-12-01T00:26:00Z', tenko_kinds: [], vehicle: { at: '', vehicle_name: '架空100か56' }, ...extra })
      h.lookup.mockResolvedValue({ marks: [row({})], vehicles: [] })
      await mount([book], [jst('p', '09:30', { employee_code: '9002', employee_id: 'e2' }), jst('o', '09:30', { employee_code: '9001', employee_id: 'e1' })])
      await click('sheet-check')
      expect(texts('sheet-undecided-why')).toEqual(['運行の途中の測定です'])
      // 1 台にしか乗っていない人には出さない
      expect(texts('sheet-vehicle-to')).toEqual(['78 へ', '78 へ'])

      h.lookup.mockResolvedValue({ marks: [row({ sheet_vehicle: '78' })], vehicles: [] })
      await all('sheet-unmarked')[0]!.find('[data-testid="sheet-vehicle-to"]').trigger('click')
      await flushPromises()
      expect(h.mark.mock.calls.map(([x]) => [x.tenko_kinds, x.sheet_vehicle, x.tenko_auto])).toEqual([[[], '78', undefined], [['pre'], undefined, true]])
      const moved = () => all('sheet-marked').find(e => e.attributes('data-entry') === `78 legacy ${ref}`)!
      expect(moved().find('[data-testid="sheet-vehicle-moved"]').text()).toBe('56 から')

      h.lookup.mockResolvedValue({ marks: [row({})], vehicles: [] })
      await moved().find('[data-testid="sheet-vehicle-back"]').trigger('click')
      await flushPromises()
      expect(h.mark.mock.calls[2]![0]).toMatchObject({ sheet_vehicle: '' })
      expect(texts('sheet-undecided-why')).toEqual(['運行の途中の測定です'])

      // 電話も移せる。失敗したら理由を出す
      h.saveCall.mockRejectedValueOnce(new Error('offline'))
      const phone = () => all('sheet-marked').find(e => e.attributes('data-entry') === '56 p')!
      await phone().find('[data-testid="sheet-vehicle-to"]').trigger('click')
      await flushPromises()
      expect(texts('sheet-error')).toEqual(['車番を変えられませんでした: offline'])
      await phone().find('[data-testid="sheet-vehicle-to"]').trigger('click')
      await flushPromises()
      expect(h.saveCall).toHaveBeenLastCalledWith(expect.objectContaining({ sheet_vehicle: '78' }), 'p')
      expect(h.saveCall.mock.lastCall![0]).not.toHaveProperty('tenko_kinds')
    })

    it('★ 「他」は保存しないので、Excel に車の行を足して取り込み直すと、表の行に移って自動の対象になる', async () => {
      h.current.mockResolvedValue([{ VehicleCD: 56, VehicleName: '架空100か56' }, { VehicleCD: 99, VehicleName: '架空100か99' }])
      let rows: [number][] = [[56]]
      const growing = { ...book, getFile: async () => new Blob([fakeBook([{ name: '㈱26.12.1', rows }]) as Uint8Array<ArrayBuffer>]) }
      await mount([growing], [jst('x', '05:20', onVehicle('架空100か99'))])
      await click('sheet-check')
      expect([texts('sheet-others-tab'), all('sheet-marked').length]).toEqual([['他 (1)'], 0])
      rows = [[56], [99]]
      await click('sheet-check')
      expect([all('sheet-others-tab').length, all('sheet-marked').map(e => e.attributes('data-entry'))]).toEqual([0, ['99 x']])
      expect(kindsOf()).toEqual(['x pre 自動'])
    })

    it('★ Excel に無い車の電話も、その車の動態を読んで振り分け、「他」にだけ出す。後から届いた電話の車も読む', async () => {
      h.current.mockResolvedValue([{ VehicleCD: 56, VehicleName: '架空100か56' }, { VehicleCD: 99, VehicleName: '架空100か99' }, { VehicleCD: 98, VehicleName: '架空100か98' }])
      const o = onVehicle('架空100か99')
      await mount([book], [jst('a', '05:30'), jst('x', '05:20', o), jst('y', '10:00', o), jst('z', '19:30', o)])
      await click('sheet-check')
      expect(h.logs.mock.calls.filter(([cd]) => cd === '99')).toHaveLength(2)
      expect(autoSaves().map(([id, x]) => [id, x.tenko_kinds[0]]).sort()).toEqual([['a', 'pre'], ['x', 'pre'], ['y', 'mid']])
      expect([texts('sheet-others-tab'), all('sheet-rest').length]).toEqual([['他 (3) 要確認 1 件'], 0])
      await click('sheet-others-tab')
      expect(texts('sheet-rest-why')).toEqual(['運行の前後 4 時間より離れています'])
      h.list.mockResolvedValue({ calls: [jst('w', '10:10', onVehicle('架空100か98'))], phones: [] })
      vi.advanceTimersByTime(60_000)
      await flushPromises()
      expect(h.logs.mock.calls.filter(([cd]) => cd === '98')).toHaveLength(2)
      expect(autoSaves().at(-1)).toMatchObject(['w', { tenko_kinds: ['mid'] }])
      expect(texts('sheet-others-tab')).toEqual(['他 (1)'])
    })

    it('★ 旧検知機の測定にも付けて、自動の印として保存する。車両の分からない電話は下の一覧で目立たせ、車両の分からない測定 (事務員など) は要確認にも件数にも入れない', async () => {
      const row = (code: string, time: string, kinds: string[], vehicle: object | null, extra = {}) => ({ source: 'legacy', ref: `${code} 2026/12/01 ${time}:00`, employee_code: code, employee_name: '架空 次郎', measured_at: new Date(`2026-12-01T${time}:00+09:00`).toISOString(), tenko_kinds: kinds, vehicle, ...extra })
      const car = { at: '2026-12-01T00:30:00Z', vehicle_name: '架空100か56' }
      h.lookup.mockResolvedValue({ marks: [row('9002', '14:20', ['pre'], car, { tenko_auto: true })], vehicles: [null, car, null] })
      legacyPresent.value = true
      h.legacy.mockImplementation(async (_d: unknown, _c: unknown, show: (r: unknown[], l: string) => void) => show([{ done: true, ok: true, result: { rows: [
        ['2026/11/30 14:20:00', '9002', '架空 次郎', '', '', '0.000'], ['2026/11/30 09:00:00', '7001', '架空 事務', '', '', '0.000'], ['2026/12/01 09:00:00', '7001', '架空 事務', '', '', '0.000'],
      ], unreadable: 0, skipped: [], dropped: 0, read_at: '' } }], ''))
      await mount([book], [fakeCall('r', '2026-12-01T01:00:00Z', { tenko_kinds: [] })])
      await click('sheet-check')
      expect(h.mark).toHaveBeenCalledWith(expect.objectContaining({ ref: '9002 2026/12/01 14:20:00', tenko_kinds: ['post'], tenko_auto: true }))
      expect(texts('sheet-rest-undecided')).toEqual(['要確認 1 件'])
      expect(all('sheet-rest-row').map(e => [e.text().includes('旧検知'), e.classes().includes('bg-yellow-200')])).toEqual([[true, false], [false, true]])
      expect(texts('sheet-backlog-day')).toEqual(['11/27 残りなし', '11/28 残りなし', '11/29 残りなし', '11/30 1 件を振り分ける'])
    })
  })

  describe('検知器の測定', () => {
    const car = (vehicle_name: string) => ({ at: '2026-12-01T00:30:00Z', vehicle_name })
    const mark = (code: string, time: string, kinds: string[], vehicle: object | null) => ({
      source: 'legacy', ref: `${code} 2026/12/01 ${time}:00`, employee_code: code, employee_name: '架空 次郎', measured_at: new Date(`2026-12-01T${time}:00+09:00`).toISOString(), tenko_kinds: kinds, vehicle,
    })
    const session = (id: string, time: string, value: number) => ({
      id, employee_id: 'e1', measurement_id: id, alcohol_value: value, alcohol_tested_at: `2026-12-01T${time}:00Z`, started_at: `2026-12-01T${time}:00Z`, created_at: '',
    })
    const sessions = (...list: object[]) => h.sessions.mockResolvedValue({ sessions: list, total: list.length, page: 1, per_page: 100 })

    it('★ 電話と同じ列に時刻を入れ、印の無い測定は行の端で付けられる。車両の分からない測定は下の一覧。アルコールの値は画面だけ', async () => {
      sessions(session('s1', '04:00', 0.12), session('s2', '05:00', 0))
      h.lookup.mockResolvedValue({ marks: [mark('9002', '08:30', ['pre'], car('架空100か1234'))], vehicles: [car('架空100か1234'), null] })
      await mount([book], [at('p', '00:05', { ...onVehicle('架空100か1234'), tenko_kinds: ['mid'], employee_name: '架空 太郎' })])
      expect(h.lookup).not.toHaveBeenCalled()
      await click('sheet-download')
      expect(h.lookup.mock.calls[0]![0]).toMatchObject({ from: '2026-11-25T15:00:00.000Z', to: '2026-12-02T15:00:00.000Z' })
      expect(cells(0).slice(3, 5)).toEqual(['08:30架空 次郎旧検知', '09:05架空 太郎'])
      expect(texts('sheet-unmarked')).toEqual(['13:00 架空 太郎新検知0.120始中終×'])
      expect(texts('sheet-rest-row')).toEqual(['14:00架空 太郎車両が分かりません新検知0.000始中終×'])
      expect(all('sheet-alcohol').map(a => a.classes().includes('text-red-600'))).toEqual([true, false])
      const xml = strFromU8(unzipSync(h.save.mock.calls[0]![0])['xl/worksheets/sheet1.xml']!)
      expect(xml).toMatch(/>08:30<.*>09:05</)
      expect(xml).not.toContain('0.120')

      h.lookup.mockResolvedValue({ marks: [mark('9002', '08:30', ['pre'], car('架空100か1234')), { ...mark('', '13:00', ['post'], car('架空100か1234')), source: 'session', ref: 's1' }], vehicles: [car('架空100か1234'), null] })
      await all('sheet-unmarked')[0]!.find('[data-testid="phone-kind-post"]').trigger('click')
      await flushPromises()
      expect(h.mark).toHaveBeenCalledWith({ source: 'session', ref: 's1', employee_code: '9001', measured_at: '2026-12-01T04:00:00Z', tenko_kinds: ['post'] })
      expect([all('sheet-unmarked').length, cells(0)[5]]).toEqual([0, '13:00架空 太郎新検知'])
      // 測定の印では、電話は読み直さない
      expect(h.list).toHaveBeenCalledTimes(1)
      await all('sheet-rest-row')[0]!.find('[data-testid="phone-kind-mid"]').trigger('click')
      await flushPromises()
      expect([h.mark.mock.calls.length, h.list.mock.calls.length]).toEqual([2, 1])
    })

    it('★ 旧検知機の PC につながらなくても、待っている間でも、印の付いた測定の時刻で Excel を出す。つながらないことは知らせる', async () => {
      legacyPresent.value = true
      let fail!: (e: Error) => void
      h.legacy.mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
      h.lookup.mockResolvedValue({ marks: [mark('9002', '08:30', ['pre'], car('1234'))], vehicles: [] })
      await mount([book])
      expect(h.legacy).not.toHaveBeenCalled()
      await click('sheet-download')
      expect(h.save).toHaveBeenCalledTimes(1)
      expect([all('sheet-legacy-loading').length, all('sheet-legacy-error').length]).toEqual([1, 0])
      fail(new Error('つながりません'))
      await flushPromises()
      expect(texts('sheet-legacy-error')[0]).toContain('つながりません')
      expect(all('sheet-legacy-loading')).toHaveLength(0)
      // 60 秒ごとには頼まず、押したときだけ頼む
      vi.advanceTimersByTime(60_000)
      await flushPromises()
      expect([h.legacy.mock.calls.length, h.sessions.mock.calls.length]).toEqual([1, 2])
      h.legacy.mockImplementation(async (_d: unknown, _c: unknown, show: (r: unknown[], l: string) => void) =>
        show([{ done: true, ok: true, result: { rows: [], unreadable: 1, skipped: [], dropped: 0, read_at: '' } }], ''))
      await click('sheet-check')
      expect(h.legacy).toHaveBeenCalledTimes(2)
      expect([all('sheet-legacy-error').length, all('sheet-legacy-partial').length]).toEqual([0, 1])
    })

    it('★ 印を読めなければ、理由を出して Excel は出さない。点呼の記録だけが読めないときは出す', async () => {
      h.lookup.mockRejectedValueOnce(new Error('403'))
      await mount([book], [at('p', '00:05', { ...onVehicle('1234'), tenko_kinds: ['pre'] })])
      await click('sheet-download')
      expect(h.save).not.toHaveBeenCalled()
      expect(texts('sheet-error')).toEqual(['検知器の測定の印を読めなかったので、Excel は出していません'])
      expect(texts('sheet-measures-error')).toEqual(['検知器の測定の印を読めませんでした: 403'])
      expect(cells(0)[3]).toContain('09:05')
      h.sessions.mockRejectedValueOnce(new Error('500'))
      await click('sheet-download')
      expect(h.save).toHaveBeenCalledTimes(1)
      expect(texts('sheet-measures-error')).toEqual(['検知器の測定を読めませんでした: 500'])
    })

    it('★ 測定も印を残したまま載せる日付を移せる', async () => {
      h.lookup.mockResolvedValue({ marks: [mark('9002', '08:30', ['pre'], car('架空100か1234'))], vehicles: [] })
      await mount([book])
      await click('sheet-check')
      // サーバーは移した日付を返す
      h.lookup.mockResolvedValue({ marks: [{ ...mark('9002', '08:30', ['pre'], null), sheet_date: '2026-12-02' }], vehicles: [] })
      await click('sheet-move-next')
      expect(h.mark).toHaveBeenLastCalledWith(expect.objectContaining({ ref: '9002 2026/12/01 08:30:00', tenko_kinds: ['pre'], sheet_date: '2026-12-02' }))
      // 移した測定は、この日の点呼簿から外れる
      expect(all('sheet-marked')).toHaveLength(0)
    })

    it('★ 日付を変えると、その日の測定を出す', async () => {
      sessions(session('s1', '04:00', 0))
      await mount([book])
      await click('sheet-check')
      expect(all('sheet-rest-row')).toHaveLength(1)
      await click('sheet-next')
      // 前後 1 日を読むので前の日の測定も読むが、載せる日付が違うので出さない
      expect(all('sheet-rest-row')).toHaveLength(0)
      expect(h.lookup.mock.lastCall![0]).toMatchObject({ from: '2026-11-30T15:00:00.000Z', to: '2026-12-03T15:00:00.000Z' })
    })
  })

})
