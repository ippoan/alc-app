// 顔認証・顔の登録の結果の口 (Refs ippoan/alc-app#975)。本文をそのまま JSON で POST すること。社員は合成値
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { initApi, postFaceEvent, type FaceEvent } from '~/utils/api'
import { noteDeviceToken, type DeviceTokenKind } from '~/utils/token-selection'
import { plainDeviceJwt } from '../helpers/dummy-jwt'

const KINDS: DeviceTokenKind[] = ['kiosk', 'manager-device', 'bp-station']
let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 201, statusText: 'Created', text: async () => '{}', json: async () => ({}) })
  vi.stubGlobal('fetch', fetchMock)
  initApi('https://api.example.test', undefined, () => 'test-tenant', undefined, vi.fn(async () => plainDeviceJwt('kiosk')))
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  for (const kind of KINDS) noteDeviceToken(kind, null)
  localStorage.clear()
})

describe('postFaceEvent', () => {
  it('★ /api/vein/face-events へ本文を JSON で POST する', async () => {
    const event: FaceEvent = {
      kind: 'auth', result: 'nomatch', employee_id: 'emp-1', reason: 'low_similarity', best_similarity: 0.4,
      photo_url: 'https://example.test/face/1.jpg', screen: 'kiosk', page_url: '/', captured_at: '2026-12-13T00:00:00.000Z',
    }
    await postFaceEvent(event)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toContain('/vein/face-events')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body as string)).toEqual(event)
  })
})
