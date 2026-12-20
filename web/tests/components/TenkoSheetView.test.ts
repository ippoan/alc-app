import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IDBFactory } from 'fake-indexeddb'
import { ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { strFromU8, unzipSync } from 'fflate'
import TenkoSheetView from '~/components/TenkoSheetView.vue'
import PhoneCallTenkoKinds from '~/components/PhoneCallTenkoKinds.vue'
import type { PhoneCall } from '~/types'
import { fakeBook, fakeCall, fakeFile, onVehicle } from '../helpers/tenko-book'

const h = vi.hoisted(() => ({ list: vi.fn(), save: vi.fn(), load: vi.fn(), store: vi.fn() }))
const changes = ref(0)
mockNuxtImport('usePhoneCallChanges', () => () => changes)
mockNuxtImport('useManagerDeviceToken', () => () => ({ managerJwtRecoveredCount: ref(0) }))
vi.mock('~/utils/api', async o => ({ ...await o<object>(), listPhoneCalls: h.list }))
vi.mock('~/utils/tenko-forms', async o => ({ ...await o<object>(), saveBytes: h.save }))
// ハンドルの代わりは関数を持つので、IndexedDB には入らない
vi.mock('~/utils/tenko-sheet', async o => ({ ...await o<object>(), loadSources: h.load, saveSources: h.store }))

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
  const cells = (i: number) => all('sheet-row')[i]!.findAll('td').map(t => t.text())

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
    expect(h.list).toHaveBeenCalledWith(1000, { from: '2026-11-30T15:00:00.000Z', to: '2026-12-01T15:00:00.000Z' })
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
})
