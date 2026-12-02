import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { withSetup } from '../helpers/with-setup'
import { useInstallPrompt, APP_NAME_CONFIRMED_KEY } from '~/composables/useInstallPrompt'

const savedMatchMedia = Object.getOwnPropertyDescriptor(window, 'matchMedia')

function installDisplayMode(standalone: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({ matches: standalone, media: query })),
  })
}

/** Chrome の beforeinstallprompt の代わり */
function promptEvent(outcome: 'accepted' | 'dismissed') {
  const e = new Event('beforeinstallprompt', { cancelable: true }) as Event & {
    prompt: ReturnType<typeof vi.fn>
    userChoice: Promise<{ outcome: string }>
  }
  e.prompt = vi.fn(async () => {})
  e.userChoice = Promise.resolve({ outcome })
  return e
}

describe('useInstallPrompt', () => {
  beforeEach(() => {
    localStorage.clear()
    installDisplayMode(false)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
    if (savedMatchMedia) Object.defineProperty(window, 'matchMedia', savedMatchMedia)
  })

  it('★ beforeinstallprompt を受けると既定の案内を止めて canInstall になり、install で Chrome の画面を開く', async () => {
    const [r, app] = withSetup(() => useInstallPrompt())
    expect(r.canInstall.value).toBe(false)
    const e = promptEvent('accepted')
    window.dispatchEvent(e)
    expect(e.defaultPrevented).toBe(true)
    expect(r.canInstall.value).toBe(true)

    await expect(r.install()).resolves.toBe(true)
    expect(e.prompt).toHaveBeenCalledTimes(1)
    // 合図は 1 回しか使えない
    expect(r.canInstall.value).toBe(false)
    app.unmount()
  })

  it('インストール画面で断られたら false', async () => {
    const [r, app] = withSetup(() => useInstallPrompt())
    window.dispatchEvent(promptEvent('dismissed'))
    await expect(r.install()).resolves.toBe(false)
    app.unmount()
  })

  it('合図が無いときの install は何もせず false', async () => {
    const [r, app] = withSetup(() => useInstallPrompt())
    await expect(r.install()).resolves.toBe(false)
    app.unmount()
  })

  it('★ アプリの窓かを mount 時に読む。名前の確認は端末に覚えていなければ未確認', () => {
    installDisplayMode(true)
    const [r, app] = withSetup(() => useInstallPrompt())
    expect(r.standalone.value).toBe(true)
    expect(r.nameConfirmed.value).toBe(false)
    app.unmount()
  })

  it('★ confirmName で端末に覚え、次からは確認済み', () => {
    const [r, app] = withSetup(() => useInstallPrompt())
    r.confirmName()
    expect(r.nameConfirmed.value).toBe(true)
    expect(localStorage.getItem(APP_NAME_CONFIRMED_KEY)).toBe('1')
    app.unmount()

    const [r2, app2] = withSetup(() => useInstallPrompt())
    expect(r2.nameConfirmed.value).toBe(true)
    app2.unmount()
  })

  it('★ appinstalled (新しく入れた) で合図を捨て、名前は確認済みにする', () => {
    const [r, app] = withSetup(() => useInstallPrompt())
    window.dispatchEvent(promptEvent('accepted'))
    window.dispatchEvent(new Event('appinstalled'))
    expect(r.canInstall.value).toBe(false)
    expect(r.nameConfirmed.value).toBe(true)
    expect(localStorage.getItem(APP_NAME_CONFIRMED_KEY)).toBe('1')
    app.unmount()
  })

  it('unmount したら合図を受けない', () => {
    const [r, app] = withSetup(() => useInstallPrompt())
    app.unmount()
    window.dispatchEvent(promptEvent('accepted'))
    expect(r.canInstall.value).toBe(false)
  })

  it('localStorage が読めない・書けない端末でも落ちない (読めなければ未確認、確認はこの表示の間だけ)', () => {
    localStorage.setItem(APP_NAME_CONFIRMED_KEY, '1')
    const getItem = vi.spyOn(localStorage, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    const [r, app] = withSetup(() => useInstallPrompt())
    expect(getItem).toHaveBeenCalled()
    // 覚えていても読めなければ未確認として扱う
    expect(r.nameConfirmed.value).toBe(false)
    r.confirmName()
    expect(setItem).toHaveBeenCalled()
    expect(r.nameConfirmed.value).toBe(true)
    app.unmount()
  })
})
