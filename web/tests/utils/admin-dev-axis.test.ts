// システム管理者の画面の「本番 / 開発用の記録」の状態 (Refs ippoan/alc-app#983)
import { describe, it, expect, vi, afterEach } from 'vitest'

afterEach(() => {
  vi.unstubAllGlobals()
  sessionStorage.clear()
  vi.resetModules()
})

describe('admin-dev-axis', () => {
  it('既定は本番。切り替えると sessionStorage に残り、読み直しても同じタブの間は残る', async () => {
    const m = await import('~/utils/admin-dev-axis')
    expect(m.isAdminDevAxisOn()).toBe(false)
    m.setAdminDevAxis(true)
    expect(m.isAdminDevAxisOn()).toBe(true)
    expect(sessionStorage.getItem('alc_admin_dev_axis')).toBe('1')

    vi.resetModules()
    const reloaded = await import('~/utils/admin-dev-axis')
    expect(reloaded.isAdminDevAxisOn()).toBe(true)
    reloaded.setAdminDevAxis(false)
    expect(sessionStorage.getItem('alc_admin_dev_axis')).toBeNull()
  })

  it('sessionStorage が使えなくても memory の値で動く', async () => {
    const broken = {
      getItem: () => { throw new Error('denied') },
      setItem: () => { throw new Error('denied') },
      removeItem: () => { throw new Error('denied') },
    }
    vi.stubGlobal('sessionStorage', broken)
    const m = await import('~/utils/admin-dev-axis')
    expect(m.isAdminDevAxisOn()).toBe(false)
    m.setAdminDevAxis(true)
    expect(m.isAdminDevAxisOn()).toBe(true)
    m.setAdminDevAxis(false)
    expect(m.isAdminDevAxisOn()).toBe(false)
  })
})
