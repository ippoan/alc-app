import { beforeEach, describe, expect, it, vi } from 'vitest'
import { endDeskSession, fetchDeskToken, hasDeskLoginFlag, setDeskLoginFlag } from '~/utils/desk-session'

const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)
const URL_ = 'https://auth.example.com/'

describe('desk-session', () => {
  beforeEach(() => {
    localStorage.clear()
    fetchMock.mockReset()
  })

  it('★ cookie 付きで取り直す。401 は null、ほかの失敗は投げる', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 't', expires_in: 3600, session_expires_at: 2000 })))
    expect(await fetchDeskToken(URL_)).toEqual({ token: 't', ttlMs: 3_600_000, sessionExpiresAtMs: 2_000_000, seatId: null })
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 't', expires_in: 3600, session_expires_at: 2000, seat_id: 'desk-1' })))
    expect((await fetchDeskToken(URL_))?.seatId).toBe('desk-1')
    expect(fetchMock).toHaveBeenCalledWith('https://auth.example.com/desk-session/token', expect.objectContaining({ method: 'POST', credentials: 'include' }))
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 401 }))
    expect(await fetchDeskToken(URL_)).toBeNull()
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 502 }))
    await expect(fetchDeskToken(URL_)).rejects.toThrow('502')
  })

  it('★ 終えるのは印のある PC だけ。印を消し、通信が失敗しても投げない', async () => {
    endDeskSession(URL_)
    expect(fetchMock).not.toHaveBeenCalled()
    setDeskLoginFlag(true)
    fetchMock.mockRejectedValueOnce(new Error('offline'))
    endDeskSession(URL_)
    expect(hasDeskLoginFlag()).toBe(false)
    expect(fetchMock).toHaveBeenCalledWith('https://auth.example.com/desk-session/end', { method: 'POST', credentials: 'include', keepalive: true })
    await Promise.resolve()
  })

  it('localStorage が使えなくても投げない', () => {
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('x') })
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('x') })
    expect(hasDeskLoginFlag()).toBe(false)
    setDeskLoginFlag(true)
    get.mockRestore()
    set.mockRestore()
  })
})
