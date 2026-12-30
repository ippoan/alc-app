// 離れた所から、点呼受付の席の「いまの運行管理者」をログアウトさせる
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  SEAT_LOGOUT_POLL_MAX, SEAT_LOGOUT_POLL_MS, logoutSeatManager, readSeatManager, registerSeatManagerScreen, runSeatManagerLogout, seatManagerLogoutText,
} from '~/utils/seat-manager-logout'

const api = vi.hoisted(() => ({ requestSeatManagerLogout: vi.fn(), requestSeatManagerInfo: vi.fn(), getEmployeeById: vi.fn(), getVeinStudyCheck: vi.fn() }))
vi.mock('~/utils/api', () => api)

const KEY = 'alc_it_tenko_manager_id'

beforeEach(() => {
  localStorage.clear()
  api.requestSeatManagerLogout.mockReset().mockResolvedValue({ id: 'cmd-1' })
  api.getVeinStudyCheck.mockReset()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('logoutSeatManager', () => {
  it('受け画面を開いていなければ、保存された登録だけを消す', () => {
    expect(logoutSeatManager()).toBe('none')
    localStorage.setItem(KEY, 'm1')
    expect(logoutSeatManager()).toBe('done')
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it('★ 受け画面が開いていれば画面の口で消し、使用中なら何もしない', () => {
    localStorage.setItem(KEY, 'm1')
    let busy = true
    const clear = vi.fn()
    const off = registerSeatManagerScreen({ busy: () => busy, clear })
    expect(logoutSeatManager()).toBe('busy')
    expect(clear).not.toHaveBeenCalled()
    busy = false
    expect(logoutSeatManager()).toBe('done')
    expect(clear).toHaveBeenCalledTimes(1)
    off()
  })

  it('古い画面の取り下げは、後から預けた画面の口を消さない', () => {
    const off1 = registerSeatManagerScreen({ busy: () => false, clear: vi.fn() })
    const clear2 = vi.fn()
    const off2 = registerSeatManagerScreen({ busy: () => false, clear: clear2 })
    off1()
    logoutSeatManager()
    expect(clear2).toHaveBeenCalledTimes(1)
    off2()
    logoutSeatManager()
    expect(clear2).toHaveBeenCalledTimes(1)
  })

  it('localStorage が読めなくても投げない', () => {
    const deny = () => { throw new Error('SecurityError') }
    vi.stubGlobal('localStorage', { getItem: deny, setItem: deny, removeItem: deny })
    expect(logoutSeatManager()).toBe('none')
    vi.unstubAllGlobals()
  })
})

describe('seatManagerLogoutText', () => {
  it('返事を文言に直す', () => {
    const text = (p: object) => seatManagerLogoutText({ done: true, ...p } as never)
    expect(text({ ok: true, result: { cleared: true } })).toContain('ログアウトしました')
    expect(text({ ok: true, result: { cleared: false } })).toContain('いませんでした')
    expect(text({ ok: true })).toContain('いませんでした')
    expect(text({ ok: false, error: 'device_busy' })).toContain('点呼か通話の途中です')
    expect(text({ ok: false, error: 'not_accepted', app_version: 'v0.0.1' })).toContain('画面 v0.0.1')
    expect(text({ ok: false, error: 'not_accepted' })).toContain('画面 不明')
    expect(text({ ok: false, error: 'x' })).toBe('ログアウトできませんでした (x)')
    expect(text({ ok: false })).toBe('ログアウトできませんでした (理由不明)')
  })
})

describe('runSeatManagerLogout', () => {
  it('命令を出して返事を文言で返す', async () => {
    vi.useFakeTimers()
    api.getVeinStudyCheck.mockResolvedValue({ pending: false, payload: { done: true, ok: true, result: { cleared: true } } })
    const p = runSeatManagerLogout('alarm-x')
    await vi.advanceTimersByTimeAsync(SEAT_LOGOUT_POLL_MS)
    expect(await p).toContain('ログアウトしました')
    expect(api.requestSeatManagerLogout).toHaveBeenCalledWith('alarm-x')
  })

  it('返事が来なければ、その旨を返す', async () => {
    vi.useFakeTimers()
    api.getVeinStudyCheck.mockResolvedValue({ pending: true })
    const p = runSeatManagerLogout('alarm-x')
    await vi.advanceTimersByTimeAsync(SEAT_LOGOUT_POLL_MS * SEAT_LOGOUT_POLL_MAX)
    expect(await p).toContain('返事がありません')
  })

  it('失敗は投げずに文言にする (席がつながっていなければ 404)', async () => {
    api.requestSeatManagerLogout.mockRejectedValueOnce(Object.assign(new Error('x'), { status: 404 }))
    expect(await runSeatManagerLogout('a')).toContain('つながりません')
    api.requestSeatManagerLogout.mockRejectedValueOnce(new Error('ログインが必要です'))
    expect(await runSeatManagerLogout('a')).toBe('ログインが必要です')
    api.requestSeatManagerLogout.mockRejectedValueOnce(null)
    expect(await runSeatManagerLogout('a')).toBe('ログアウトできませんでした')
  })
})

describe('readSeatManager (いまの運行管理者)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    api.requestSeatManagerInfo.mockReset().mockResolvedValue({ id: 'cmd-2' })
    api.getEmployeeById.mockReset().mockResolvedValue({ id: 'm1', name: '運行 管理' })
  })
  const read = async (payload: object) => {
    api.getVeinStudyCheck.mockResolvedValue({ pending: false, payload: { done: true, ...payload } })
    const p = readSeatManager('alarm-x')
    await vi.advanceTimersByTimeAsync(SEAT_LOGOUT_POLL_MS)
    return p
  }

  it('★ 席が返した社員の id から名前を出す。未登録は「なし」', async () => {
    expect(await read({ ok: true, result: { employee_id: 'm1' } })).toEqual({ manager: '運行 管理' })
    expect(api.getEmployeeById).toHaveBeenCalledWith('m1')
    expect(await read({ ok: true, result: { employee_id: null } })).toEqual({ manager: 'なし (未登録)' })
    expect(await read({ ok: true })).toEqual({ manager: 'なし (未登録)' })
  })

  it('★ 拡張の版を一緒に返す (無ければ null、返さない古い画面は欄なし)。名前を引けなくても版は残す', async () => {
    expect(await read({ ok: true, result: { employee_id: 'm1', extension_version: '0.5.33' } })).toStrictEqual({ manager: '運行 管理', extensionVersion: '0.5.33' })
    expect(await read({ ok: true, result: { employee_id: null, extension_version: null } })).toStrictEqual({ manager: 'なし (未登録)', extensionVersion: null })
    expect((await read({ ok: true, result: { employee_id: 'm1' } })).extensionVersion).toBeUndefined()
    api.getEmployeeById.mockRejectedValueOnce(new Error('403'))
    expect(await read({ ok: true, result: { employee_id: 'm1', extension_version: '0.5.33' } })).toStrictEqual({ manager: '分かりません (403)', extensionVersion: '0.5.33' })
  })

  it('分からないときは理由を添える', async () => {
    expect((await read({ ok: false, error: 'not_accepted', app_version: 'v1' })).manager).toContain('画面が古いです v1')
    expect((await read({ ok: false, error: 'not_accepted' })).manager).toContain('画面が古いです')
    expect(await read({ ok: false, error: 'x' })).toEqual({ manager: '分かりません (x)' })
    expect(await read({ ok: false })).toEqual({ manager: '分かりません (理由不明)' })
    api.getVeinStudyCheck.mockResolvedValue({ pending: true })
    const p = readSeatManager('alarm-x')
    await vi.advanceTimersByTimeAsync(SEAT_LOGOUT_POLL_MS * SEAT_LOGOUT_POLL_MAX)
    expect((await p).manager).toContain('返事がありません')
    api.requestSeatManagerInfo.mockRejectedValueOnce(Object.assign(new Error('x'), { status: 404 }))
    expect((await readSeatManager('a')).manager).toContain('つながりません')
    api.requestSeatManagerInfo.mockRejectedValueOnce(new Error('ログインが必要です'))
    expect(await readSeatManager('a')).toEqual({ manager: '分かりません (ログインが必要です)' })
    api.requestSeatManagerInfo.mockRejectedValueOnce(null)
    expect(await readSeatManager('a')).toEqual({ manager: '分かりません (理由不明)' })
  })
})
