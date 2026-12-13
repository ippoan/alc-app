import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { reportFaceEvent } from '~/utils/face-event'

/** 顔認証・顔の登録の結果をサーバーへ送る 1 か所 (Refs ippoan/alc-app#975)。社員はすべて合成値 */

const api = vi.hoisted(() => ({ postFaceEvent: vi.fn(), uploadFacePhoto: vi.fn() }))
vi.mock('~/utils/api', async importOriginal => ({
  ...(await importOriginal<typeof import('~/utils/api')>()),
  ...api,
}))

async function settle() {
  for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0))
}

let warn: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  api.postFaceEvent.mockReset().mockResolvedValue(undefined)
  api.uploadFacePhoto.mockReset().mockResolvedValue('https://example.test/face/1.jpg')
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('reportFaceEvent', () => {
  it('★ 時刻と URL を付けて画面の鍵で送る (写真が無ければ上げない)', async () => {
    reportFaceEvent({ kind: 'auth', result: 'match', employee_id: 'emp-1', best_similarity: 0.8, screen: 'bp' }, 'bp-station')
    await settle()
    expect(api.uploadFacePhoto).not.toHaveBeenCalled()
    expect(api.postFaceEvent).toHaveBeenCalledTimes(1)
    const [event, scope] = api.postFaceEvent.mock.calls[0]!
    expect(scope).toBe('bp-station')
    expect(event).toEqual({
      kind: 'auth', result: 'match', employee_id: 'emp-1', best_similarity: 0.8, screen: 'bp',
      page_url: (location.pathname + location.search).slice(0, 300),
      captured_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    })
  })

  it('★ 写真 (Promise) は点呼の顔写真と同じ置き場へ上げ、URL を photo_url に載せる', async () => {
    const blob = new Blob(['x'])
    reportFaceEvent({ kind: 'auth', result: 'nomatch', employee_id: 'emp-1', reason: 'cancelled' }, undefined, Promise.resolve(blob))
    await settle()
    expect(api.uploadFacePhoto).toHaveBeenCalledWith(blob, 'default')
    expect(api.postFaceEvent.mock.calls[0]![0].photo_url).toBe('https://example.test/face/1.jpg')
    expect(api.postFaceEvent.mock.calls[0]![1]).toBe('default')
  })

  it('写真を上げられなければ写真なしで送る', async () => {
    api.uploadFacePhoto.mockRejectedValueOnce(new Error('HTTP 403'))
    reportFaceEvent({ kind: 'auth', result: 'nomatch', employee_id: 'emp-1', reason: 'cancelled' }, 'default', new Blob(['x']))
    await settle()
    expect(api.postFaceEvent).toHaveBeenCalledTimes(1)
    expect(api.postFaceEvent.mock.calls[0]![0].photo_url).toBeUndefined()
    expect(warn).toHaveBeenCalled()
  })

  it('送れなくても投げない (流れを止めない)', async () => {
    api.postFaceEvent.mockRejectedValueOnce(new Error('HTTP 500'))
    expect(() => reportFaceEvent({ kind: 'enroll', result: 'success', employee_id: 'emp-1' })).not.toThrow()
    await settle()
    expect(warn).toHaveBeenCalled()
  })
})
