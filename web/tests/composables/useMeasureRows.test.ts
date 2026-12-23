import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { defineComponent, nextTick, ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { useMeasureRows } from '~/composables/useMeasureRows'

const h = vi.hoisted(() => ({ employees: vi.fn(), offices: vi.fn(), sessions: vi.fn(), lookup: vi.fn(), save: vi.fn(), legacy: vi.fn() }))
vi.mock('~/utils/api', async importOriginal => ({
  ...await importOriginal<object>(), getEmployees: h.employees, listOfficeShortNames: h.offices, listTenkoSessions: h.sessions, lookupMeasurementMarks: h.lookup, saveMeasurementMark: h.save,
}))
vi.mock('~/utils/legacy-alc-read', () => ({ readLegacyAlc: h.legacy }))
const present = ref(false)
const dirs = ref(['', ''])
mockNuxtImport('useLegacyAlcPresence', () => () => present)
mockNuxtImport('useLegacyAlcDirs', () => () => dirs)

const session = (id: string, at = '2026-12-20T00:00:00Z', extra = {}) =>
  ({ id, employee_id: 'e1', measurement_id: null, alcohol_value: 0, alcohol_tested_at: at, started_at: at, created_at: at, ...extra })
const page = (sessions: unknown[], total = sessions.length) => ({ sessions, total, page: 1, per_page: 100 })
const line = (time: string, code = '9001') => [time, code, '', '', '', '0.000', '', '', '', '', '対面']
const reply = (rows: string[][], over = {}) => ({ done: true, ok: true, result: { rows, unreadable: 0, skipped: [], dropped: 0, read_at: '2026-12-20T00:00:00Z', ...over } })
type Show = (replies: unknown[], label: string) => void

describe('useMeasureRows', () => {
  let m: ReturnType<typeof useMeasureRows>
  let w: Awaited<ReturnType<typeof mountSuspended>>
  let range: { from: string, to: string }
  const active = ref(true)
  const refs = () => m.rows.value.map(r => r.ref)
  const asked = (n = -1) => h.lookup.mock.calls.at(n)![0] as { from: string, to: string, rows: { employee_code: string | null, measured_at: string }[] }

  beforeEach(() => {
    vi.resetAllMocks()
    vi.useFakeTimers({ now: new Date('2026-12-20T08:00:00Z'), toFake: ['Date'] })
    active.value = true
    present.value = false
    dirs.value = ['', '']
    range = { from: '2026-12-19T00:00:00.000Z', to: '2026-12-20T09:00:00.000Z' }
    h.employees.mockResolvedValue([{ id: 'e1', code: '9001', name: '架空 太郎', department: '架空営業所' }])
    h.offices.mockResolvedValue({ offices: [{ source: 'ichiban_dept', code: '1', name: '架空営業所', short_name: '架' }] })
    h.sessions.mockResolvedValue(page([]))
    h.lookup.mockImplementation(async ({ rows }: { rows: unknown[] }) => ({ marks: [], vehicles: rows.map(() => null) }))
    h.save.mockResolvedValue(undefined)
    h.legacy.mockResolvedValue(undefined)
  })
  afterEach(() => {
    w.unmount()
    vi.useRealTimers()
  })
  async function mount() {
    w = await mountSuspended(defineComponent({ setup() { m = useMeasureRows(active, () => range); return () => null } }))
    await flushPromises()
  }

  it('★ 点呼の記録を全部のページから読み、印と車両を付けて出す。アルコールの値は送らない', async () => {
    await mount()
    h.sessions.mockImplementation(async ({ page: n }: { page: number }) => n === 1 ? page([session('s1'), session('s2', '2026-12-20T01:00:00Z', { alcohol_value: 0.1 })], 101) : page([session('s3', '2026-12-20T02:00:00Z', { employee_id: 'x' })], 101))
    const car = { at: '2026-12-20T00:05:00Z', vehicle_name: '車両1' }
    h.lookup.mockResolvedValue({ marks: [{ source: 'session', ref: 's1', employee_code: '9001', employee_name: '架空 太郎', measured_at: '2026-12-20T00:00:00Z', tenko_kinds: ['pre'], vehicle: car }], vehicles: [car, null, null] })
    expect(await m.refresh()).toBe(true)
    expect(h.sessions.mock.calls).toEqual([1, 2].map(n => [{ date_from: range.from, date_to: range.to, page: n, per_page: 100 }, 'manager-device']))
    expect(asked()).toEqual({ ...range, rows: [
      { employee_code: '9001', measured_at: '2026-12-20T00:00:00Z' }, { employee_code: '9001', measured_at: '2026-12-20T01:00:00Z' }, { employee_code: null, measured_at: '2026-12-20T02:00:00Z' },
    ] })
    expect(m.rows.value.map(r => [r.ref, r.tenko_kinds, r.position, r.employee_office, r.alcohol])).toEqual([
      ['s3', [], null, null, '0.000'], ['s2', [], null, '架', '0.100'], ['s1', ['pre'], car, '架', '0.000'],
    ])
    expect(m.error.value).toBe('')
  })

  it('★ 途中で数が減って空のページが返っても止まる。期間の外の測定は出さない', async () => {
    await mount()
    h.sessions.mockImplementation(async ({ page: n }: { page: number }) => n === 1 ? page([session('s1'), session('old', '2026-12-18T23:59:59Z'), session('next', '2026-12-20T09:00:00Z')], 500) : page([], 500))
    await m.refresh()
    expect(h.sessions).toHaveBeenCalledTimes(2)
    expect(refs()).toEqual(['s1'])
  })

  it('★ 2 回目からは、読んである期間の終わりの 1 日前からだけ読み、前の分は残す。離れた日・古い日へ移ったら全部読む', async () => {
    await mount()
    range = { from: '2026-12-14T00:00:00.000Z', to: '2026-12-20T09:00:00.000Z' }
    h.sessions.mockResolvedValue(page([session('s1', '2026-12-15T00:00:00Z')]))
    await m.refresh()
    h.sessions.mockResolvedValue(page([session('s2')]))
    const from = async (next: { from: string, to: string }) => {
      range = next
      await m.refresh()
      return h.sessions.mock.calls.at(-1)![0].date_from
    }
    expect(await from(range)).toBe('2026-12-19T08:00:00.000Z')
    expect(refs()).toEqual(['s2', 's1'])
    expect(await from({ from: '2026-12-20T00:00:00.000Z', to: range.to })).toBe('2026-12-20T00:00:00.000Z')
    expect(await from({ from: '2026-12-10T00:00:00.000Z', to: '2026-12-11T00:00:00.000Z' })).toBe('2026-12-10T00:00:00.000Z')
    expect(await from({ from: '2026-12-12T00:00:00.000Z', to: '2026-12-13T00:00:00.000Z' })).toBe('2026-12-12T00:00:00.000Z')
  })

  it('★ 車両は 500 件ずつ聞き、印は 1 回目だけ。その日が終わって 1 時間たつまで聞き直す', async () => {
    await mount()
    const many = Array.from({ length: 501 }, (_, i) => session(`n${i}`))
    h.sessions.mockResolvedValue(page([...many, session('y', '2026-12-19T14:00:00Z')]))
    await m.refresh()
    expect(h.lookup.mock.calls.map(([b]) => [b.from, b.to, b.rows.length])).toEqual([[range.from, range.to, 500], [range.from, range.from, 2]])
    await m.refresh()
    // 12/19 (日本時間) の 1 件はもう変わらない
    expect(asked().rows).toHaveLength(1)
    expect(h.lookup).toHaveBeenCalledTimes(4)
    expect(m.rows.value.every(r => r.tenko_kinds)).toBe(true)
  })

  it('★ 印を付けたら、読み直しを待たずに行へ出し、保存の前に読み始めた古い応答では戻らない', async () => {
    await mount()
    h.sessions.mockResolvedValue(page([session('s1')]))
    await m.refresh()
    let answer!: (v: unknown) => void
    h.lookup.mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
    const before = m.refresh()
    await flushPromises()
    h.lookup.mockResolvedValue({ marks: [{ source: 'session', ref: 's1', employee_code: '9001', employee_name: '架空 太郎', measured_at: '2026-12-20T00:00:00Z', tenko_kinds: ['mid'], vehicle: null }], vehicles: [null] })
    await m.saveKinds(m.rows.value[0]!, ['mid'])
    expect(h.save).toHaveBeenCalledWith({ source: 'session', ref: 's1', employee_code: '9001', measured_at: '2026-12-20T00:00:00Z', tenko_kinds: ['mid'] })
    expect(m.rows.value[0]!.tenko_kinds).toEqual(['mid'])
    answer({ marks: [], vehicles: [null] })
    expect(await before).toBe(true)
    expect(m.rows.value[0]!.tenko_kinds).toEqual(['mid'])
    h.save.mockRejectedValue(new Error('500'))
    await expect(m.saveKinds(m.rows.value[0]!, [])).rejects.toThrow('500')
    expect(m.rows.value[0]!.tenko_kinds).toEqual(['mid'])
  })

  it('★ 載せる日付は渡したときだけ替え、"" で外す。印は今のまま', async () => {
    await mount()
    h.sessions.mockResolvedValue(page([session('s1')]))
    await m.refresh()
    const answer = (sheet_date: string | null) => h.lookup.mockResolvedValue({
      marks: [{ source: 'session', ref: 's1', employee_code: '9001', employee_name: '架空 太郎', measured_at: '2026-12-20T00:00:00Z', tenko_kinds: ['post'], sheet_date, vehicle: null }], vehicles: [null],
    })
    answer('2026-12-19')
    await m.saveKinds(m.rows.value[0]!, ['post'], { sheet_date: '2026-12-19' })
    expect(h.save.mock.lastCall![0]).toMatchObject({ tenko_kinds: ['post'], sheet_date: '2026-12-19' })
    expect(m.rows.value[0]!.sheet_date).toBe('2026-12-19')
    await m.saveKinds(m.rows.value[0]!, ['post'])
    expect(h.save.mock.lastCall![0].sheet_date).toBeUndefined()
    expect(m.rows.value[0]!.sheet_date).toBe('2026-12-19')
    answer(null)
    await m.saveKinds(m.rows.value[0]!, ['post'], { sheet_date: '' })
    expect(h.save.mock.lastCall![0].sheet_date).toBe('')
    expect(m.rows.value[0]!.sheet_date).toBeNull()
    // 手で選んだ車番も同じ: 渡さなければ今のまま、"" で外す。印が空でも残る
    const picked = () => [m.rows.value[0]!.tenko_kinds, m.rows.value[0]!.sheet_vehicle]
    h.lookup.mockReturnValue(new Promise(() => {}))
    await m.saveKinds(m.rows.value[0]!, [], { sheet_vehicle: '3882' })
    expect(h.save).toHaveBeenLastCalledWith(expect.objectContaining({ tenko_kinds: [], sheet_vehicle: '3882' }))
    expect(picked()).toEqual([[], '3882'])
    await m.saveKinds(m.rows.value[0]!, ['pre'], { tenko_auto: true })
    expect(h.save.mock.lastCall![0]).not.toHaveProperty('sheet_vehicle')
    expect(picked()).toEqual([['pre'], '3882'])
    await m.saveKinds(m.rows.value[0]!, ['pre'], { sheet_vehicle: '' })
    expect(picked()).toEqual([['pre'], null])
  })

  it('★ 点呼の記録・印を読めなければ理由を出し、読めた分は残す。次に読めたら消える', async () => {
    await mount()
    h.sessions.mockResolvedValueOnce(page([session('s1')]))
    await m.refresh()
    h.sessions.mockRejectedValueOnce(new Error('500'))
    // 印は読めた
    expect(await m.refresh()).toBe(true)
    expect([m.error.value, refs()]).toEqual(['検知器の測定を読めませんでした: 500', ['s1']])
    h.lookup.mockRejectedValueOnce(new Error('403'))
    expect(await m.refresh()).toBe(false)
    expect([m.error.value, refs()]).toEqual(['検知器の測定の印を読めませんでした: 403', ['s1']])
    expect(await m.refresh()).toBe(true)
    expect(m.error.value).toBe('')
    // 追い越された古い失敗は出さず、新しいほうの結果になる
    let fail!: (e: Error) => void
    h.lookup.mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
    const before = m.refresh()
    await flushPromises()
    expect(await m.refresh()).toBe(true)
    fail(new Error('古い失敗'))
    expect(await before).toBe(true)
    expect(m.error.value).toBe('')
  })

  it('★ 点呼の記録の読み直しが重なったら、後のほうだけを使う', async () => {
    await mount()
    let answer!: (v: unknown) => void
    h.sessions.mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
    const before = m.refresh()
    await flushPromises()
    h.sessions.mockResolvedValue(page([session('s2')]))
    await m.refresh()
    answer(page([session('s1')]))
    await before
    expect(refs()).toEqual(['s2'])
  })

  it('社員・営業所を読めなくても行は出し、社員は次の回に読み直す', async () => {
    await mount()
    h.employees.mockRejectedValueOnce(new Error('500'))
    h.offices.mockRejectedValueOnce(new Error('500'))
    h.sessions.mockResolvedValue(page([session('s1')]))
    await m.refresh()
    expect(m.rows.value.map(r => [r.employee_name, r.employee_office])).toEqual([[null, null]])
    await m.refresh()
    expect(m.rows.value.map(r => [r.employee_name, r.employee_office])).toEqual([['架空 太郎', '架']])
    await m.refresh()
    expect(h.employees).toHaveBeenCalledTimes(2)
  })

  it('★ 旧検知機は、在るテナントで出したときと「更新」のときだけ読む。隠すと読むのをやめ、行も消える', async () => {
    h.legacy.mockImplementation(async (_d: unknown, _c: unknown, show: Show) => show([reply([line('2026/12/20 06:00:00')])], ''))
    await mount()
    await m.refresh()
    expect(h.legacy).not.toHaveBeenCalled()
    present.value = true
    await flushPromises()
    expect(refs()).toEqual(['9001 2026/12/20 06:00:00'])
    expect(m.rows.value[0]!.tenko_kinds).toEqual([])
    await m.refresh()
    expect(h.legacy).toHaveBeenCalledTimes(1)
    expect(await m.update()).toBe(true)
    expect([h.legacy.mock.calls.length, h.employees.mock.calls.length]).toEqual([2, 2])

    const isCancelled = h.legacy.mock.calls.at(-1)![1] as () => boolean
    expect(isCancelled()).toBe(false)
    active.value = false
    await nextTick()
    expect([isCancelled(), refs()]).toEqual([true, []])
    const before = h.sessions.mock.calls.length
    expect(await m.refresh()).toBe(true)
    expect(h.sessions).toHaveBeenCalledTimes(before)
  })

  it('フォルダを保存した PC では、テナントの印が無くても読む。「更新」は旧検知機の無いテナントでは頼まない', async () => {
    dirs.value = ['C:\\x', '']
    await mount()
    expect(h.legacy).toHaveBeenCalledTimes(1)
    dirs.value = ['', '']
    await nextTick()
    await m.update()
    expect(h.legacy).toHaveBeenCalledTimes(1)
  })

  it('★ 旧検知機を読めなければ理由を出し、印の付いた測定は出す。一部だけ読めたときも知らせる', async () => {
    h.legacy.mockRejectedValue(new Error('つながりません'))
    h.lookup.mockResolvedValue({ marks: [{ source: 'legacy', ref: '9001 2026/12/20 06:00:00', employee_code: '9001', employee_name: '架空 太郎', measured_at: '2026-12-19T21:00:00Z', tenko_kinds: ['pre'], vehicle: null }], vehicles: [] })
    present.value = true
    await mount()
    await m.refresh()
    expect([m.legacyError.value, m.legacyLoading.value, m.legacyPartial.value]).toEqual(['つながりません', false, false])
    expect(m.rows.value.map(r => [r.employee_id, r.alcohol, r.tenko_kinds])).toEqual([['e1', null, ['pre']]])

    const failed = { done: true, ok: false, reason: '拡張の更新を待ってください' }
    for (const [replies, partial, error] of [
      [[failed, failed], false, failed.reason], [[reply([]), failed], false, failed.reason], [[reply([])], false, ''],
      [[reply([], { failures: ['1 つ目のフォルダ'] })], true, ''], [[reply([line('読めない')])], true, ''],
    ] as [unknown[], boolean, string][]) {
      h.legacy.mockImplementation(async (_d: unknown, _c: unknown, show: Show) => show(replies, ''))
      await m.update()
      expect([m.legacyPartial.value, m.legacyError.value]).toEqual([partial, error])
    }
  })

  it('★ やめた後の失敗は出さない。画面を閉じたら待つのをやめる', async () => {
    let fail!: (e: Error) => void
    h.legacy.mockReturnValue(new Promise((_, reject) => { fail = reject }))
    present.value = true
    await mount()
    expect(m.legacyLoading.value).toBe(true)
    const isCancelled = h.legacy.mock.calls[0]![1] as () => boolean
    w.unmount()
    expect(isCancelled()).toBe(true)
    fail(new Error('つながりません'))
    await flushPromises()
    expect(m.legacyError.value).toBe('')
    await mount()
  })
})
