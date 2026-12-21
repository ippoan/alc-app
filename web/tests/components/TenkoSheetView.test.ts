import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IDBFactory } from 'fake-indexeddb'
import { ref } from 'vue'
import { DOMWrapper, flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { strFromU8, unzipSync } from 'fflate'
import TenkoSheetView from '~/components/TenkoSheetView.vue'
import PhoneCallTenkoKinds from '~/components/PhoneCallTenkoKinds.vue'
import PhoneCallPositions from '~/components/PhoneCallPositions.vue'
import type { PhoneCall } from '~/types'
import { fakeBook, fakeCall, fakeFile, onVehicle } from '../helpers/tenko-book'

const h = vi.hoisted(() => ({
  list: vi.fn(), save: vi.fn(), load: vi.fn(), store: vi.fn(), employees: vi.fn(), offices: vi.fn(), sessions: vi.fn(), lookup: vi.fn(), mark: vi.fn(), legacy: vi.fn(),
  places: vi.fn(), storePlaces: vi.fn(), saveCall: vi.fn(), slots: vi.fn(), storeSlots: vi.fn(), positions: vi.fn(), managers: vi.fn(), saveManager: vi.fn(),
}))
const changes = ref(0)
mockNuxtImport('usePhoneCallChanges', () => () => changes)
mockNuxtImport('useManagerDeviceToken', () => () => ({ managerJwtRecoveredCount: ref(0) }))
const legacyPresent = ref(false)
mockNuxtImport('useLegacyAlcPresence', () => () => legacyPresent)
vi.mock('~/utils/legacy-alc-read', () => ({ readLegacyAlc: h.legacy }))
vi.mock('~/utils/api', async o => ({
  ...await o<object>(), listPhoneCalls: h.list, getEmployees: h.employees, listOfficeShortNames: h.offices, listTenkoSessions: h.sessions, lookupMeasurementMarks: h.lookup, saveMeasurementMark: h.mark, savePhoneCall: h.saveCall, listPhoneCallPositions: h.positions,
  listManagerShortNames: h.managers, saveManagerShortName: h.saveManager,
}))
vi.mock('~/utils/tenko-forms', async o => ({ ...await o<object>(), saveBytes: h.save }))
// ハンドルの代わりは関数を持つので、IndexedDB には入らない
vi.mock('~/utils/tenko-sheet', async o => ({
  ...await o<object>(), loadSources: h.load, saveSources: h.store, loadPrefecturePlaces: h.places, savePrefecturePlaces: h.storePlaces,
  loadManagerSlots: h.slots, saveManagerSlots: h.storeSlots,
}))

const w = window as unknown as { showDirectoryPicker?: unknown, showOpenFilePicker?: unknown }
// 46357 = 2026-12-01
const book = fakeFile('架空.xlsx', fakeBook([
  { name: '㈱26.12.1', rows: [[1234, '架空 太郎', '運行'], [56]] }, { name: '㈱26.12.1支店', a3: '46358', rows: [[78]] }, { name: '㈱26.12.2', a3: '46358', rows: [[90]] },
]))
const other = fakeFile('別.xlsx', fakeBook([{ name: '㈱26.12.2', a3: '46358', rows: [[5]] }]))
const at = (id: string, time: string, extra: Partial<PhoneCall> = {}) => fakeCall(id, `2026-12-01T${time}:00Z`, extra)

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
  // 印の切り替えと日付の移動のボタンの字は除く
  const cells = (i: number) => all('sheet-row')[i]!.findAll('td').map(t => t.text().replace(/始中終×|前の日へ次の日へ/g, ''))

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
    h.slots.mockResolvedValue({ on: false, slots: Array.from({ length: 4 }, () => ({ end: '', employee_id: '' })) })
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
    await mount([])
    expect(all('sheet-check')[0]!.attributes('disabled')).toBeDefined()
    w.showOpenFilePicker = vi.fn(async () => [book, other, book])
    await click('sheet-add-file')
    expect(texts('sheet-source')).toEqual(['ファイル架空.xlsx 外す', 'ファイル別.xlsx 外す'])
    await click('sheet-remove')
    expect(texts('sheet-source')).toEqual(['ファイル別.xlsx 外す'])
    expect(h.store.mock.calls.map(([s]) => s)).toEqual([[book, other], [other]])
    w.showDirectoryPicker = vi.fn(async () => { throw new Error('だめ') })
    await click('sheet-add-dir')
    expect(texts('sheet-error')).toEqual(['だめ'])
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
    expect(h.list).toHaveBeenCalledWith(1000, { from: '2026-11-29T15:00:00.000Z', to: '2026-12-02T15:00:00.000Z' })
    expect(cells(0).slice(0, 6)).toEqual(['1234', '架空 太郎', '運行', '09:05架空 太郎', '12:00手入力', '12:00手入力'])
    expect(cells(0)[6]).toContain('13:00 架空 商店')
    expect(cells(1)).toEqual(['56', '', '', '', '', '', ''])
    expect(texts('sheet-heading')).toEqual(['架空運輸 点呼記録簿 ㈱26.12.1 架空.xlsx', '架空運輸 点呼記録簿 ㈱26.12.1支店 架空.xlsxシートの日付は 12/2'])
    expect(texts('sheet-none')).toEqual(['別.xlsx: この日のシートがありません'])
    expect(all('sheet-rest')[0]!.find('summary').text()).toContain('2 件')
    expect(all('sheet-rest-row').map(r => r.findAll('span').slice(0, 3).map(s => s.text()))).toEqual([['14:00', '0300000000', '架空100か9999'], ['15:00', '番号なし', '車両が分かりません']])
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

  it('★ 時間帯ごとに終わりの時刻・運行管理者 (人) を選び、その都度覚える。「点呼者を入れる」は表の上に 1 つで、Excel の点呼者には略称、無ければ苗字が入る', async () => {
    h.slots.mockResolvedValue({ on: true, slots: [{ end: '12:00', employee_id: 'gone' }, ...Array.from({ length: 3 }, () => ({ end: '', employee_id: '' }))] })
    await mount([book], [at('p', '00:05', { ...onVehicle('1234'), tenko_kinds: ['pre'] }), at('q', '05:00', { ...onVehicle('56'), tenko_kinds: ['pre'] })])
    expect(all('sheet-manager-slot')).toHaveLength(4)
    expect(all('sheet-managers-error')).toHaveLength(0)
    // 「点呼者を入れる」は 1 つだけで、行の中には無い
    expect(all('sheet-manager-on')).toHaveLength(1)
    expect(all('sheet-manager-slot').every(row => !row.find('input[type="checkbox"]').exists())).toBe(true)
    expect((all('sheet-manager-on')[0]!.element as HTMLInputElement).checked).toBe(true)
    // 覚えた人が一覧に居なければ「一覧にいない人」を出す。表示は略称 (無ければ苗字) と氏名
    const names = (i: number) => all('sheet-manager-name')[i]!.findAll('option').map(o => o.text())
    expect([names(0), names(1)]).toEqual([['(選ばない)', '(一覧にいない人)', '管理 (管理 一郎)', '監 (監督　花子)'], ['(選ばない)', '管理 (管理 一郎)', '監 (監督　花子)']])
    await all('sheet-manager-name')[0]!.setValue('m1')
    await flushPromises()
    expect(names(0)).toEqual(['(選ばない)', '管理 (管理 一郎)', '監 (監督　花子)'])
    expect(texts('sheet-manager-from')).toEqual(['00:00 から', '12:00 から', '12:00 から', '12:00 から'])
    // 最後の時間帯は 24 時まで (終わりの時刻を選ばせない)
    expect([all('sheet-manager-end').length, texts('sheet-manager-last')]).toEqual([3, ['24:00 まで']])
    await all('sheet-manager-end')[1]!.setValue('18:00')
    await all('sheet-manager-end')[1]!.trigger('change')
    await flushPromises()
    expect(texts('sheet-manager-from')).toEqual(['00:00 から', '12:00 から', '18:00 から', '18:00 から'])
    await all('sheet-manager-name')[1]!.setValue('m2')
    await flushPromises()
    expect(h.storeSlots.mock.lastCall![0]).toEqual({ on: true, slots: [{ end: '12:00', employee_id: 'm1' }, { end: '18:00', employee_id: 'm2' }, { end: '', employee_id: '' }, { end: '', employee_id: '' }] })
    await click('sheet-download')
    const sheet = strFromU8(unzipSync(h.save.mock.calls[0]![0])['xl/worksheets/sheet1.xml']!)
    expect(sheet).toContain('<c r="L12" t="inlineStr"><is><t xml:space="preserve">管理</t>')
    expect(sheet).toContain('<c r="L13" t="inlineStr"><is><t xml:space="preserve">監</t>')
  })

  it('★ 「点呼者を入れる」を外すと覚え、Excel の点呼者の欄は全部空。付け直すと入る', async () => {
    h.slots.mockResolvedValue({ on: true, slots: [{ end: '', employee_id: 'm1' }, ...Array.from({ length: 3 }, () => ({ end: '', employee_id: '' }))] })
    await mount([book], [at('p', '00:05', { ...onVehicle('1234'), tenko_kinds: ['pre'] })])
    await all('sheet-manager-on')[0]!.setValue(false)
    await flushPromises()
    expect(h.storeSlots.mock.lastCall![0]).toEqual({ on: false, slots: [{ end: '', employee_id: 'm1' }, ...Array.from({ length: 3 }, () => ({ end: '', employee_id: '' }))] })
    await click('sheet-download')
    const unfilled = strFromU8(unzipSync(h.save.mock.calls[0]![0])['xl/worksheets/sheet1.xml']!)
    expect(unfilled).not.toContain('<c r="L12" t="inlineStr">')
    await all('sheet-manager-on')[0]!.setValue(true)
    await flushPromises()
    expect(h.storeSlots.mock.lastCall![0].on).toBe(true)
    await click('sheet-download')
    const filled = strFromU8(unzipSync(h.save.mock.lastCall![0])['xl/worksheets/sheet1.xml']!)
    expect(filled).toContain('<c r="L12" t="inlineStr"><is><t xml:space="preserve">管理</t>')
  })

  it('★ 「運行管理者の略称」の窓で略称を変えると、一覧を読み直して選択肢に出る', async () => {
    await mount([book])
    expect(all('sheet-manager-short-open')).toHaveLength(1)
    const body = new DOMWrapper(document.body)
    expect(body.find('[data-testid="manager-short-modal"]').exists()).toBe(false)
    await click('sheet-manager-short-open')
    expect(body.find('[data-testid="manager-short-modal"]').exists()).toBe(true)
    h.managers.mockResolvedValue({ managers: [{ employee_id: 'm1', name: '管理 一郎', short_name: '一' }] })
    const row = body.findAll('[data-testid="manager-short-row"]')[0]!
    await row.find('input').setValue('一')
    await row.find('form').trigger('submit')
    await flushPromises()
    expect(h.saveManager).toHaveBeenCalledWith('m1', '一')
    expect(all('sheet-manager-name')[0]!.findAll('option').map(o => o.text())).toEqual(['(選ばない)', '一 (管理 一郎)'])
    await body.find('[data-testid="manager-short-close"]').trigger('click')
    await flushPromises()
    expect(body.find('[data-testid="manager-short-modal"]').exists()).toBe(false)
  })

  it('運行管理者の一覧を読めなくても、点呼者の時間帯は出す (選べる人が無く、読めなかったと出る)', async () => {
    h.managers.mockRejectedValue(new Error('500'))
    await mount([book])
    expect(all('sheet-manager-name')[0]!.findAll('option').map(o => o.text())).toEqual(['(選ばない)'])
    expect(c.find('[data-testid="sheet-managers"] [data-testid="sheet-managers-error"]').text()).toBe('運行管理者の一覧を読めませんでした')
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
      await mount([book], [at('p', '00:05', { ...onVehicle('架空100か1234'), tenko_kinds: ['pre'], employee_name: '架空 太郎' })])
      expect(h.lookup).not.toHaveBeenCalled()
      await click('sheet-download')
      expect(h.lookup.mock.calls[0]![0]).toMatchObject({ from: '2026-11-29T15:00:00.000Z', to: '2026-12-02T15:00:00.000Z' })
      expect(cells(0)[3]).toBe('08:30架空 次郎旧検知09:05架空 太郎')
      expect(texts('sheet-unmarked')).toEqual(['13:00 架空 太郎新検知0.120始中終×'])
      expect(texts('sheet-rest-row')).toEqual(['14:00架空 太郎車両が分かりません新検知0.000始中終×'])
      expect(all('sheet-alcohol').map(a => a.classes().includes('text-red-600'))).toEqual([true, false])
      const xml = strFromU8(unzipSync(h.save.mock.calls[0]![0])['xl/worksheets/sheet1.xml']!)
      expect(xml).toContain('>08:30・09:05<')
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
