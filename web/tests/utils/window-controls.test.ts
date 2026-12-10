import { describe, it, expect, vi } from 'vitest'
import { hasWindowControls, minimizeWindow, restoreWindow } from '~/utils/window-controls'

// インストールした PWA のウィンドウの最小化・元に戻す (Additional Windowing Controls)。
// API が無い端末 (2026-12 時点の Windows の Chrome) では何もせず false

function fakeWindow(overrides: Record<string, unknown> = {}) {
  return {
    minimize: vi.fn(async () => {}),
    restore: vi.fn(async () => {}),
    getScreenDetails: vi.fn(async () => ({})),
    focus: vi.fn(),
    ...overrides,
  }
}

describe('window-controls', () => {
  it('minimize と restore の両方があるときだけ使える', () => {
    expect(hasWindowControls(fakeWindow())).toBe(true)
    expect(hasWindowControls(fakeWindow({ minimize: undefined }))).toBe(false)
    expect(hasWindowControls(fakeWindow({ restore: undefined }))).toBe(false)
  })

  it('既定の window (テスト環境には API が無い) では false', async () => {
    expect(hasWindowControls()).toBe(false)
    await expect(minimizeWindow()).resolves.toBe(false)
    await expect(restoreWindow()).resolves.toBe(false)
  })

  it('★ 最小化: 許可 (ウィンドウの管理) を求めてから最小化し、できたら true', async () => {
    const w = fakeWindow()
    await expect(minimizeWindow(w)).resolves.toBe(true)
    expect(w.getScreenDetails).toHaveBeenCalled()
    expect(w.minimize).toHaveBeenCalled()
  })

  it('許可を求める口が無い・断られても、最小化そのものを試す', async () => {
    const noDetails = fakeWindow({ getScreenDetails: undefined })
    await expect(minimizeWindow(noDetails)).resolves.toBe(true)
    const denied = fakeWindow({ getScreenDetails: vi.fn(async () => { throw new Error('denied') }) })
    await expect(minimizeWindow(denied)).resolves.toBe(true)
  })

  it('★ 最小化に失敗したら false', async () => {
    const w = fakeWindow({ minimize: vi.fn(async () => { throw new Error('NotAllowed') }) })
    await expect(minimizeWindow(w)).resolves.toBe(false)
  })

  it('★ 元に戻す: 戻して前に出す。失敗したら false', async () => {
    const w = fakeWindow()
    await expect(restoreWindow(w)).resolves.toBe(true)
    expect(w.focus).toHaveBeenCalled()
    const bad = fakeWindow({ restore: vi.fn(async () => { throw new Error('NotAllowed') }) })
    await expect(restoreWindow(bad)).resolves.toBe(false)
    expect(bad.focus).not.toHaveBeenCalled()
  })
})
