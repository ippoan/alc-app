// 通話の録画の口 (Refs ippoan/alc-app#870)。上げる・一覧・取り出しが、渡した scope の鍵で送られること。
// 席 (運行管理者) から上げるときに鍵を取り違えないよう、上げる関数は scope を取る。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { initApi, uploadCallRecording, listCallRecordings, fetchCallRecording } from '~/utils/api'
import { noteDeviceToken, type DeviceTokenKind } from '~/utils/token-selection'
import { plainDeviceJwt } from '../helpers/dummy-jwt'
import { UPLOAD_FETCH_TIMEOUT_MS } from '~/utils/fetch-timeout'

const API_BASE = 'https://api.example.test'
const PLAIN_MANAGER_JWT = plainDeviceJwt('manager')
const PLAIN_KIOSK_JWT = plainDeviceJwt('kiosk')
const KINDS: DeviceTokenKind[] = ['kiosk', 'manager-device', 'bp-station']

let fetchMock: ReturnType<typeof vi.fn>
let kioskGetter: ReturnType<typeof vi.fn>
let managerGetter: ReturnType<typeof vi.fn>

function res(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: 'X',
    text: async () => JSON.stringify(body),
    json: async () => body,
    blob: async () => new Blob(['x']),
  }
}

function sent(n = 0): { url: string, init: RequestInit, bearer: string | null } {
  const [url, init] = fetchMock.mock.calls[n] as [string, RequestInit]
  return { url, init, bearer: new Headers(init?.headers).get('Authorization') }
}

beforeEach(() => {
  fetchMock = vi.fn().mockResolvedValue(res({ name: 'driver-0.webm' }))
  vi.stubGlobal('fetch', fetchMock)
  kioskGetter = vi.fn(async () => PLAIN_KIOSK_JWT as string | null)
  managerGetter = vi.fn(async () => PLAIN_MANAGER_JWT as string | null)
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test/rec')
  initApi(API_BASE, undefined, () => 'test-tenant', undefined, kioskGetter, managerGetter)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  for (const kind of KINDS) noteDeviceToken(kind, null)
  localStorage.clear()
})

describe('uploadCallRecording', () => {
  it('★ 運転者の端末: キオスクの鍵で生の webm を POST し、side と seq を付ける', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    const blob = new Blob(['webm'], { type: 'video/webm' })

    expect(await uploadCallRecording('s/1', 'driver', 3, blob)).toEqual({ name: 'driver-0.webm' })

    const { url, init, bearer } = sent()
    expect(url).toBe('/api/proxy/tenko-call-recordings/s%2F1?side=driver&seq=3')
    expect(init.method).toBe('POST')
    expect(init.body).toBe(blob)
    expect(new Headers(init.headers).get('Content-Type')).toBe('video/webm')
    expect(bearer).toBe(`Bearer ${PLAIN_KIOSK_JWT}`)
    expect(managerGetter).not.toHaveBeenCalled()
    expect(timeout).toHaveBeenCalledWith(UPLOAD_FETCH_TIMEOUT_MS)
  })

  it("★ 運行管理者の席: 'manager-device' なら席の鍵で送る (キオスクの鍵を取り違えない)", async () => {
    await uploadCallRecording('s1', 'manager', 0, new Blob(['x']), 'manager-device')

    expect(sent().url).toBe('/api/proxy/tenko-call-recordings/s1?side=manager&seq=0')
    expect(sent().bearer).toBe(`Bearer ${PLAIN_MANAGER_JWT}`)
    expect(kioskGetter).not.toHaveBeenCalled()
  })

  it('口が失敗を返したら投げる', async () => {
    fetchMock.mockResolvedValue(res({}, 413))

    await expect(uploadCallRecording('s1', 'driver', 0, new Blob(['x']))).rejects.toThrow('通話の録画のアップロード失敗 (413)')
  })
})

describe('listCallRecordings / fetchCallRecording', () => {
  it("既定は 'tenko-monitor' で一覧を取る", async () => {
    const list = [{ name: 'driver-0.webm', side: 'driver', seq: 0, size: 10, uploaded: '2026-12-10T00:00:00Z' }]
    fetchMock.mockResolvedValue(res(list))

    expect(await listCallRecordings('s1')).toEqual(list)
    expect(sent().url).toBe('/api/proxy/tenko-call-recordings/s1')
  })

  it('1 区切りを取って object URL にする。名前は符号化する', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')

    expect(await fetchCallRecording('s1', 'a b.webm', 'manager-device')).toBe('blob:test/rec')
    expect(sent().url).toBe('/api/proxy/tenko-call-recordings/s1/a%20b.webm')
    expect(sent().bearer).toBe(`Bearer ${PLAIN_MANAGER_JWT}`)
    expect(timeout).toHaveBeenCalledWith(UPLOAD_FETCH_TIMEOUT_MS)
  })

  it('取れなければ null', async () => {
    fetchMock.mockResolvedValue(res({}, 404))

    expect(await fetchCallRecording('s1', 'x.webm')).toBeNull()
  })
})
