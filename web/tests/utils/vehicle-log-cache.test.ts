import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IDBFactory } from 'fake-indexeddb'
import type { DtakoVehicleLog } from '~/types'
import { loadVehicleDay } from '~/utils/vehicle-log-cache'

const h = vi.hoisted(() => ({ logs: vi.fn(), added: vi.fn() }))
vi.mock('~/utils/api', async o => ({ ...await o<object>(), listVehicleLogs: h.logs, listAddedVehicleLogs: h.added }))

const DAY = '2026-12-20'
const log = (cd: number, time: string, AllState = '運転') => ({ VehicleCD: cd, DataDateTime: `${DAY}T${time}:00+09:00`, AllState }) as DtakoVehicleLog
const times = (m: Map<string, DtakoVehicleLog[]>) => Object.fromEntries([...m].map(([cd, logs]) => [cd, logs.map(l => l.DataDateTime.slice(11, 16))]))

/** サーバーの表: 入った時刻と点 */
let table: [number, DtakoVehicleLog][]
const read = () => h.added.mock.calls.map(([, since, cds]) => [since, cds])

beforeEach(() => {
  vi.resetAllMocks()
  globalThis.indexedDB = new IDBFactory()
  vi.useFakeTimers({ now: new Date('2026-12-20T03:00:00Z'), toFake: ['Date'] })
  table = [[100, log(1, '08:00')], [100, log(2, '08:00')], [100, log(3, '08:00')]]
  h.logs.mockImplementation(async (cd: string) => [log(Number(cd), '12:00')])
  h.added.mockImplementation(async (_: string, since: number, cds: string[]) => ({
    until: table.length ? Math.max(...table.map(([at]) => at)) : null,
    rows: table.filter(([at, l]) => at > since && cds.includes(String(l.VehicleCD))).map(([, l]) => l),
  }))
})
afterEach(() => { vi.useRealTimers() })

describe('loadVehicleDay', () => {
  it('★ 初めは全部の車の 1 日分を 1 回で読んで置き、次は足された分だけを 1 回で読んで継ぎ足す。先に手元の分を渡す', async () => {
    const onCached = vi.fn()
    // 9 の行はサーバーに無い
    expect(times(await loadVehicleDay(DAY, ['1', '2', '9'], onCached))).toEqual({ 1: ['08:00'], 2: ['08:00'], 9: [] })
    expect(onCached).not.toHaveBeenCalled()
    expect(read()).toEqual([[0, ['1', '2', '9']]])
    h.added.mockClear()
    // 後から入った過去の点 (取り直し) と、重なって返った点
    table.push([200, log(2, '08:00', '休憩')], [200, log(2, '07:30')], [200, log(2, '09:00')])
    expect(times(await loadVehicleDay(DAY, ['1', '2', '9'], onCached))).toEqual({ 1: ['08:00'], 2: ['07:30', '08:00', '09:00'], 9: [] })
    expect(times(onCached.mock.calls[0]![0])).toEqual({ 1: ['08:00'], 2: ['08:00'], 9: [] })
    expect(read()).toEqual([[100, ['1', '2', '9']]])
    // 継ぎ足した分も置いてある。手元に無い車だけ 1 日分を読む
    h.added.mockClear()
    expect(times(await loadVehicleDay(DAY, ['2', '3']))).toEqual({ 2: ['07:30', '08:00', '09:00'], 3: ['08:00'] })
    expect(read()).toEqual([[200, ['2']], [0, ['3']]])
    // 聞く時刻は、読んだ時刻が一番古い車に合わせる
    table.push([300, log(3, '10:00')])
    await loadVehicleDay(DAY, ['3'])
    h.added.mockClear()
    await loadVehicleDay(DAY, ['1', '3'])
    expect(read()).toEqual([[200, ['1', '3']]])
    expect(h.logs).not.toHaveBeenCalled()
  })

  it('★ まとめて読めなければ 1 台ずつ読む (手元の分は残し、置き直さない)。読めない車は入らない', async () => {
    await loadVehicleDay(DAY, ['1'])
    h.added.mockRejectedValueOnce(new Error('404')).mockRejectedValueOnce(new Error('404'))
    h.logs.mockImplementation(async (cd: string) => {
      if (cd === '2') throw new Error('だめ')
      return [log(1, '10:00')]
    })
    expect(times(await loadVehicleDay(DAY, ['1', '2']))).toEqual({ 1: ['10:00'] })
    expect(times(await loadVehicleDay(DAY, ['1']))).toEqual({ 1: ['08:00'] })
  })

  it('★ 強制なら手元の分を使わずに全部の車の 1 日分を読み、置き直す', async () => {
    await loadVehicleDay(DAY, ['1'])
    table = [[150, log(1, '11:00')]]
    const onCached = vi.fn()
    expect(times(await loadVehicleDay(DAY, ['1'], onCached, true))).toEqual({ 1: ['11:00'] })
    expect(onCached).not.toHaveBeenCalled()
    h.added.mockClear()
    expect(times(await loadVehicleDay(DAY, ['1']))).toEqual({ 1: ['11:00'] })
    expect(read()).toEqual([[150, ['1']]])
  })

  it('1 台ずつ読むのは同時 4 台まで', async () => {
    let now = 0
    let most = 0
    h.added.mockRejectedValue(new Error('404'))
    h.logs.mockImplementation(async () => {
      most = Math.max(most, ++now)
      await new Promise(resolve => setTimeout(resolve, 1))
      now--
      return []
    })
    expect((await loadVehicleDay(DAY, ['1', '2', '3', '4', '5', '6', '7'])).size).toBe(7)
    expect(most).toBe(4)
  })

  it('★ 置くのは今日を入れて 7 日分。古い日の分は消し、読むときは毎回 1 台ずつ読む', async () => {
    const keys = async () => {
      const db = await new Promise<IDBDatabase>((resolve) => {
        const r = indexedDB.open('dtako-vehicle-logs', 1)
        r.onsuccess = () => resolve(r.result)
      })
      const all = await new Promise(resolve => db.transaction('days').objectStore('days').getAllKeys().onsuccess = e => resolve((e.target as IDBRequest).result))
      db.close()
      return all
    }
    // その日の行がまだ無い (until が null) ときは、次は初めから聞く
    table = []
    await loadVehicleDay(DAY, ['1'])
    vi.setSystemTime(new Date('2026-12-26T03:00:00Z'))
    await loadVehicleDay(DAY, ['1'])
    expect(h.added).toHaveBeenLastCalledWith(DAY, 0, ['1'])
    expect(h.logs).not.toHaveBeenCalled()
    vi.setSystemTime(new Date('2026-12-27T03:00:00Z'))
    h.added.mockClear()
    await loadVehicleDay(DAY, ['1'])
    await loadVehicleDay(DAY, ['1'])
    expect([h.logs.mock.calls.length, h.added.mock.calls.length]).toEqual([2, 0])
    await loadVehicleDay('2026-12-27', ['1'])
    expect(await keys()).toEqual(['2026-12-27 1'])
  })

  it('ブラウザに置けなくても読める。車が無ければ何も聞かない', async () => {
    globalThis.indexedDB = { open: () => { throw new Error('使えない') } } as unknown as IDBFactory
    expect(times(await loadVehicleDay(DAY, ['1']))).toEqual({ 1: ['08:00'] })
    h.added.mockClear()
    expect(await loadVehicleDay(DAY, [])).toEqual(new Map())
    expect(h.added).not.toHaveBeenCalled()
  })
})
