import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IDBFactory } from 'fake-indexeddb'
import type { DtakoVehicleLog } from '~/types'
import { loadVehicleDay } from '~/utils/vehicle-log-cache'

const h = vi.hoisted(() => ({ logs: vi.fn(), added: vi.fn() }))
vi.mock('~/utils/api', async o => ({ ...await o<object>(), listVehicleLogs: h.logs, listAddedVehicleLogs: h.added }))

const DAY = '2026-12-20'
const log = (cd: number, time: string, AllState = '運転') => ({ VehicleCD: cd, DataDateTime: `${DAY}T${time}:00+09:00`, AllState }) as DtakoVehicleLog
const times = (m: Map<string, DtakoVehicleLog[]>) => Object.fromEntries([...m].map(([cd, logs]) => [cd, logs.map(l => l.DataDateTime.slice(11, 16))]))

beforeEach(() => {
  vi.resetAllMocks()
  globalThis.indexedDB = new IDBFactory()
  vi.useFakeTimers({ now: new Date('2026-12-20T03:00:00Z'), toFake: ['Date'] })
  h.logs.mockImplementation(async (cd: string) => [log(Number(cd), '08:00')])
  h.added.mockResolvedValue({ until: 100, rows: [] })
})
afterEach(() => { vi.useRealTimers() })

describe('loadVehicleDay', () => {
  it('★ 初めは 1 台ずつ読んで置き、次は足された分だけを 1 回で読んで継ぎ足す。先に手元の分を渡す', async () => {
    const onCached = vi.fn()
    expect(times(await loadVehicleDay(DAY, ['1', '2'], onCached))).toEqual({ 1: ['08:00'], 2: ['08:00'] })
    expect(onCached).not.toHaveBeenCalled()
    expect(h.added).toHaveBeenLastCalledWith(DAY, undefined, [])
    h.logs.mockClear()
    // 後から入った過去の点 (取り直し) と、重なって返った点
    h.added.mockResolvedValue({ until: 200, rows: [log(2, '08:00', '休憩'), log(2, '07:30'), log(2, '09:00')] })
    expect(times(await loadVehicleDay(DAY, ['1', '2'], onCached))).toEqual({ 1: ['08:00'], 2: ['07:30', '08:00', '09:00'] })
    expect(times(onCached.mock.calls[0]![0])).toEqual({ 1: ['08:00'], 2: ['08:00'] })
    expect(h.added).toHaveBeenLastCalledWith(DAY, 100, ['1', '2'])
    expect(h.logs).not.toHaveBeenCalled()
    // 継ぎ足した分も置いてある。無い車だけ 1 日分を読み、聞く時刻は一番古い物に合わせる
    h.added.mockResolvedValue({ until: 300, rows: [] })
    expect(times(await loadVehicleDay(DAY, ['2', '3']))).toEqual({ 2: ['07:30', '08:00', '09:00'], 3: ['08:00'] })
    expect(h.logs.mock.calls).toEqual([['3', DAY]])
    await loadVehicleDay(DAY, ['1', '2', '3'])
    expect(h.added).toHaveBeenLastCalledWith(DAY, 200, ['1', '2', '3'])
  })

  it('★ 足された分を聞けなければ全部の車を読む (手元の分は、消さずに残す)。読めない車は入らず、置かない', async () => {
    await loadVehicleDay(DAY, ['1'])
    h.added.mockRejectedValueOnce(new Error('404'))
    h.logs.mockImplementation(async (cd: string) => {
      if (cd === '2') throw new Error('だめ')
      return [log(1, '10:00')]
    })
    expect(times(await loadVehicleDay(DAY, ['1', '2']))).toEqual({ 1: ['10:00'] })
    h.logs.mockClear()
    expect(times(await loadVehicleDay(DAY, ['1', '2']))).toEqual({ 1: ['08:00'] })
    expect(h.logs.mock.calls).toEqual([['2', DAY]])
  })

  it('★ 途中まで読んだ日がサーバーの表から無くなったら 1 日分を読み直し、その後は使い回す。取り直した分は入る', async () => {
    await loadVehicleDay(DAY, ['1'])
    vi.setSystemTime(new Date('2026-12-26T03:00:00Z'))
    await loadVehicleDay(DAY, ['1'])
    expect(h.logs).toHaveBeenCalledTimes(1)
    vi.setSystemTime(new Date('2026-12-27T03:00:00Z'))
    h.added.mockResolvedValue({ until: null, rows: [] })
    h.logs.mockResolvedValue([log(1, '08:00'), log(1, '18:00')])
    const onCached = vi.fn()
    expect(times(await loadVehicleDay(DAY, ['1'], onCached))).toEqual({ 1: ['08:00', '18:00'] })
    expect(onCached).not.toHaveBeenCalled()
    await loadVehicleDay(DAY, ['1'])
    expect(h.logs).toHaveBeenCalledTimes(2)
    h.added.mockResolvedValue({ until: 900, rows: [log(1, '19:00')] })
    expect(times(await loadVehicleDay(DAY, ['1']))).toEqual({ 1: ['08:00', '18:00', '19:00'] })
    expect(h.added).toHaveBeenLastCalledWith(DAY, 0, ['1'])
  })

  it('★ 強制なら手元の分を使わずに全部の車を読み、置き直す', async () => {
    await loadVehicleDay(DAY, ['1'])
    h.logs.mockResolvedValue([log(1, '12:00')])
    const onCached = vi.fn()
    expect(times(await loadVehicleDay(DAY, ['1'], onCached, true))).toEqual({ 1: ['12:00'] })
    expect(onCached).not.toHaveBeenCalled()
    h.logs.mockClear()
    expect(times(await loadVehicleDay(DAY, ['1']))).toEqual({ 1: ['12:00'] })
    expect(h.logs).not.toHaveBeenCalled()
  })

  it('1 日分を読むのは同時 4 台まで', async () => {
    let now = 0
    let most = 0
    h.logs.mockImplementation(async () => {
      most = Math.max(most, ++now)
      await new Promise(resolve => setTimeout(resolve, 1))
      now--
      return []
    })
    expect((await loadVehicleDay(DAY, ['1', '2', '3', '4', '5', '6', '7'])).size).toBe(7)
    expect(most).toBe(4)
  })

  it('31 日より古い日の分は消す', async () => {
    await loadVehicleDay(DAY, ['1'])
    vi.setSystemTime(new Date('2027-01-21T03:00:00Z'))
    await loadVehicleDay('2027-01-21', ['1'])
    const db = await new Promise<IDBDatabase>((resolve) => {
      const r = indexedDB.open('dtako-vehicle-logs', 1)
      r.onsuccess = () => resolve(r.result)
    })
    const keys = await new Promise(resolve => db.transaction('days').objectStore('days').getAllKeys().onsuccess = e => resolve((e.target as IDBRequest).result))
    expect(keys).toEqual(['2027-01-21 1'])
  })

  it('ブラウザに置けなくても読める。車が無ければ何も聞かない', async () => {
    globalThis.indexedDB = { open: () => { throw new Error('使えない') } } as unknown as IDBFactory
    expect(times(await loadVehicleDay(DAY, ['1']))).toEqual({ 1: ['08:00'] })
    h.added.mockClear()
    expect(await loadVehicleDay(DAY, [])).toEqual(new Map())
    expect(h.added).not.toHaveBeenCalled()
  })
})
