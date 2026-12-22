// api.ts — デジタコの動態 (点呼簿の車番の下。Refs ippoan/alc-app#1214)。固定するのは:
//   1. 1 台の、日本時間のその日 00:00:00+09:00〜23:59:59+09:00 を vehicle_cd 付きで /api/proxy 経由・席の鍵で読む
//   2. 全車の現在地を同じ鍵で読む
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initApi, listAddedVehicleLogs, listCurrentVehicles, listVehicleLogs } from '~/utils/api'
import { plainDeviceJwt } from '../helpers/dummy-jwt'

const MANAGER_JWT = plainDeviceJwt('manager')

let fetchMock: ReturnType<typeof vi.fn>
const okJson = (body: unknown) => ({
  ok: true, status: 200, statusText: 'OK',
  text: async () => JSON.stringify(body), json: async () => body,
})
const auth = () => new Headers((fetchMock.mock.calls[0]![1] as RequestInit).headers).get('Authorization')

beforeEach(() => {
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  initApi('https://api.example.test', () => null, () => 'tenant', undefined, async () => null, async () => MANAGER_JWT)
})
afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('listVehicleLogs', () => {
  it('★ その日 (日本時間) の 1 台分を、vehicle_cd 付きで席の鍵で読む', async () => {
    const logs = [{ VehicleCD: 3728, VehicleName: '長崎100か3728', DataDateTime: '2026-12-20T10:09:00+09:00', AllState: '休息' }]
    fetchMock.mockResolvedValueOnce(okJson(logs))
    expect(await listVehicleLogs('3728', '2026-12-20')).toEqual(logs)
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/proxy/dtako-logs/by-date-range?start_date_time=2026-12-20T00%3A00%3A00%2B09%3A00&end_date_time=2026-12-20T23%3A59%3A59%2B09%3A00&vehicle_cd=3728')
    expect(auth()).toBe(`Bearer ${MANAGER_JWT}`)
  })
  it('読めなければ投げる', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 403, statusText: 'x', text: async () => 'no', json: async () => ({}) })
    await expect(listVehicleLogs('3728', '2026-12-20')).rejects.toThrow()
  })
})

describe('listAddedVehicleLogs', () => {
  it('★ 前に読んだ時刻より後に入った行を、車を絞って席の鍵で読む。時刻が無ければ次の時刻だけを聞く', async () => {
    fetchMock.mockResolvedValue(okJson({ until: 5, rows: [] }))
    expect(await listAddedVehicleLogs('2026-12-20', 3, ['1', '2'])).toEqual({ until: 5, rows: [] })
    await listAddedVehicleLogs('2026-12-20', undefined, [])
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/proxy/dtako-logs/added?date=2026-12-20&since=3&vehicle_cds=1%2C2', '/api/proxy/dtako-logs/added?date=2026-12-20'])
    expect(auth()).toBe(`Bearer ${MANAGER_JWT}`)
  })
})

describe('listCurrentVehicles', () => {
  it('★ 全車の現在地を席の鍵で読む', async () => {
    fetchMock.mockResolvedValueOnce(okJson([{ VehicleCD: 13181, VehicleName: '佐賀800か3181' }]))
    expect(await listCurrentVehicles()).toEqual([{ VehicleCD: 13181, VehicleName: '佐賀800か3181' }])
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/proxy/dtako-logs/current')
    expect(auth()).toBe(`Bearer ${MANAGER_JWT}`)
  })
})
