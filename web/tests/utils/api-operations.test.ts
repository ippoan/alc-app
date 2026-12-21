// api.ts — デジタコの運行一覧を全ページ読む (点呼簿の行の振り分け。Refs ippoan/alc-app#1214)。固定するのは:
//   1. 読取日の範囲と page・per_page=200 を付けて /api/proxy 経由で読む (鍵は電話の一覧と同じ席の鍵)
//   2. 読んだ件数が total に達するか、空のページが返るまで page を進めてつなぐ
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { initApi, listOperations } from '~/utils/api'
import { plainDeviceJwt } from '../helpers/dummy-jwt'

const MANAGER_JWT = plainDeviceJwt('manager')

let fetchMock: ReturnType<typeof vi.fn>
const okJson = (body: unknown) => ({
  ok: true, status: 200, statusText: 'OK',
  text: async () => JSON.stringify(body), json: async () => body,
})
const page = (ids: string[], total: number) => okJson({ operations: ids.map(unko_no => ({ unko_no })), total, page: 1, per_page: 200 })
const urls = () => fetchMock.mock.calls.map(c => c[0] as string)

beforeEach(() => {
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  initApi('https://api.example.test', () => null, () => 'tenant', undefined, async () => null, async () => MANAGER_JWT)
})
afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('listOperations', () => {
  it('★ total に達するまで page を進め、全部をつないで返す', async () => {
    fetchMock.mockResolvedValueOnce(page(['1', '2'], 3)).mockResolvedValueOnce(page(['3'], 3))
    expect((await listOperations('2026-12-20', '2026-12-21')).map(o => o.unko_no)).toEqual(['1', '2', '3'])
    expect(urls()).toEqual([
      '/api/proxy/operations?date_from=2026-12-20&date_to=2026-12-21&page=1&per_page=200',
      '/api/proxy/operations?date_from=2026-12-20&date_to=2026-12-21&page=2&per_page=200',
    ])
    expect(new Headers((fetchMock.mock.calls[0]![1] as RequestInit).headers).get('Authorization')).toBe(`Bearer ${MANAGER_JWT}`)
  })
  it('空のページが返ったら total に届かなくても止める', async () => {
    fetchMock.mockResolvedValueOnce(page(['1'], 5)).mockResolvedValueOnce(page([], 5))
    expect((await listOperations('2026-12-20', '2026-12-21')).map(o => o.unko_no)).toEqual(['1'])
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
  it('1 件も無ければ 1 回で空', async () => {
    fetchMock.mockResolvedValueOnce(page([], 0))
    expect(await listOperations('2026-12-20', '2026-12-20')).toEqual([])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
  it('読めなければ投げる', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500, statusText: 'x', text: async () => 'boom', json: async () => ({}) })
    await expect(listOperations('2026-12-20', '2026-12-21')).rejects.toThrow()
  })
})
