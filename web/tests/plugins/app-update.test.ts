import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { reactive, ref, type Ref } from 'vue'
import plugin from '~/plugins/app-update.client'
import { APP_UPDATE_NOTICE_MESSAGE, APP_UPDATE_NOTICE_MS, APP_UPDATE_STUCK_WARN_MS, APP_UPDATE_TICK_MS, KIOSK_FIRST_STEP, type KioskScreen, type ReloadContext } from '~/utils/app-update-gate'
import { RELOAD_REASON_KEY } from '~/utils/reload-reason'

const notifyIntentionalReload = vi.fn()
mockNuxtImport('useAlarmDevice', () => () => ({ notifyIntentionalReload }))

const context = vi.fn<() => ReloadContext>()
vi.mock('~/composables/useKioskScreen', () => ({ readReloadContext: () => context() }))

/** キオスクが載っている画面の材料 (申告は無し)。 */
function onKiosk(screen: KioskScreen): ReloadContext {
  return { screen, safe: 0, blocked: 0 }
}

/**
 * 本番 flip 後に開きっぱなしのキオスクを新版へ載せ替える plugin。
 * `setInterval` / `setTimeout` を spy して、登録されたものを直接呼ぶ。
 */
describe('plugins/app-update.client', () => {
  let tick: () => void
  let timers: Array<{ fn: () => void, ms: number }>
  let nuxtApp: { $pwa?: unknown, runWithContext: (fn: () => unknown) => unknown }
  let updateServiceWorker: ReturnType<typeof vi.fn>
  let needRefresh: Ref<boolean>
  let warn: ReturnType<typeof vi.spyOn>
  let provided: { provide: { appUpdate: { applyNow: (dry: boolean) => string } } }

  beforeEach(() => {
    vi.clearAllMocks()
    sessionStorage.clear()
    document.getElementById('app-update-notice')?.remove()

    timers = []
    tick = () => {}
    context.mockReturnValue(onKiosk({ step: KIOSK_FIRST_STEP, busy: false }))
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    vi.spyOn(window, 'setInterval').mockImplementation(((fn: () => void) => {
      tick = fn
      return 1
    }) as unknown as typeof window.setInterval)
    vi.spyOn(window, 'setTimeout').mockImplementation(((fn: () => void, ms: number) => {
      timers.push({ fn, ms })
      return 1
    }) as unknown as typeof window.setTimeout)

    updateServiceWorker = vi.fn()
    needRefresh = ref(false)
    // @vite-pwa/nuxt と同じ形で渡す — `$pwa` は `reactive({ needRefresh, … })` なので、
    // 読む側には ref が剥がれた真偽値に見える (Refs ippoan/alc-app#813)
    nuxtApp = {
      $pwa: reactive({ needRefresh, updateServiceWorker }),
      runWithContext: (fn: () => unknown) => fn(),
    }
    provided = (plugin as unknown as (app: typeof nuxtApp) => typeof provided)(nuxtApp)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('新版が出ていないかを定期的に見に行く', () => {
    expect(window.setInterval).toHaveBeenCalledWith(expect.any(Function), APP_UPDATE_TICK_MS)
  })

  it('新版が無ければ何も出さない', () => {
    tick()

    expect(document.getElementById('app-update-notice')).toBeNull()
    expect(timers).toHaveLength(0)
    expect(updateServiceWorker).not.toHaveBeenCalled()
  })

  it('新版があっても点呼が始まっていれば入れ替えない', () => {
    needRefresh.value = true
    context.mockReturnValue(onKiosk({ step: 'medical', busy: false }))
    tick()

    expect(document.getElementById('app-update-notice')).toBeNull()
    expect(updateServiceWorker).not.toHaveBeenCalled()
  })

  it('誰も安全と申告していない画面 (システム管理など) には広げない', () => {
    needRefresh.value = true
    context.mockReturnValue({ screen: null, safe: 0, blocked: 0 })
    tick()

    expect(document.getElementById('app-update-notice')).toBeNull()
    expect(timers).toHaveLength(0)
  })

  it('待機中と申告した画面 (運行管理者席) では入れ替える (Refs #345)', () => {
    needRefresh.value = true
    context.mockReturnValue({ screen: null, safe: 1, blocked: 0 })
    tick()

    expect(document.getElementById('app-update-notice')?.textContent).toBe(APP_UPDATE_NOTICE_MESSAGE)
    expect(timers).toHaveLength(1)
  })

  it('申告があっても拒否が出ていれば入れ替えない (Refs #345)', () => {
    needRefresh.value = true
    context.mockReturnValue({ screen: null, safe: 1, blocked: 1 })
    tick()

    expect(document.getElementById('app-update-notice')).toBeNull()
    expect(timers).toHaveLength(0)
  })

  it('最初の画面へ戻ってきたら告知を出し、猶予後に grace と理由を残してから入れ替える', () => {
    needRefresh.value = true
    context.mockReturnValue(onKiosk({ step: 'report', busy: false }))
    tick()
    expect(document.getElementById('app-update-notice')).toBeNull()

    context.mockReturnValue(onKiosk({ step: KIOSK_FIRST_STEP, busy: false }))
    tick()

    expect(document.getElementById('app-update-notice')?.textContent).toBe(APP_UPDATE_NOTICE_MESSAGE)

    // 告知だけでは飛ばない — 猶予が明けて確かめ直してから grace と skipWaiting
    expect(sessionStorage.getItem(RELOAD_REASON_KEY)).toBeNull()
    expect(notifyIntentionalReload).not.toHaveBeenCalled()
    expect(updateServiceWorker).not.toHaveBeenCalled()
    expect(timers).toEqual([{ fn: expect.any(Function), ms: APP_UPDATE_NOTICE_MS }])
    timers[0]!.fn()
    expect(sessionStorage.getItem(RELOAD_REASON_KEY)).toMatch(/^pwa-update at \d/)
    expect(notifyIntentionalReload).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[RELOAD-DETECT]'))
    expect(updateServiceWorker).toHaveBeenCalledTimes(1)
  })

  it('告知の猶予の間に点呼が始まったら、告知を消して入れ替えない', () => {
    needRefresh.value = true
    tick()
    expect(document.getElementById('app-update-notice')).not.toBeNull()

    context.mockReturnValue(onKiosk({ step: 'face_auth', busy: false }))
    timers[0]!.fn()

    expect(document.getElementById('app-update-notice')).toBeNull()
    expect(sessionStorage.getItem(RELOAD_REASON_KEY)).toBeNull()
    expect(notifyIntentionalReload).not.toHaveBeenCalled()
    expect(updateServiceWorker).not.toHaveBeenCalled()

    // 最初の画面に戻れば、また告知から始まる
    context.mockReturnValue(onKiosk({ step: KIOSK_FIRST_STEP, busy: false }))
    tick()
    expect(document.getElementById('app-update-notice')?.textContent).toBe(APP_UPDATE_NOTICE_MESSAGE)
    expect(timers).toHaveLength(2)
  })

  it('取り消すときに告知が既に無くても落ちない', () => {
    needRefresh.value = true
    tick()
    document.getElementById('app-update-notice')?.remove()

    context.mockReturnValue(onKiosk({ step: 'face_auth', busy: false }))
    expect(() => timers[0]!.fn()).not.toThrow()
    expect(updateServiceWorker).not.toHaveBeenCalled()
  })

  it('告知は二重に挿さず、以後の tick でも予約は増えない', () => {
    needRefresh.value = true
    tick()
    tick()

    expect(document.querySelectorAll('#app-update-notice')).toHaveLength(1)
    expect(timers).toHaveLength(1)
  })

  it('同じ id の告知が既にあれば二重に挿さない', () => {
    const existing = document.createElement('div')
    existing.id = 'app-update-notice'
    document.body.appendChild(existing)

    needRefresh.value = true
    tick()

    expect(document.querySelectorAll('#app-update-notice')).toHaveLength(1)
    expect(existing.textContent).toBe('')
  })

  it('PWA が無効な環境 ($pwa なし) では何もしない', () => {
    delete nuxtApp.$pwa
    tick()

    expect(document.getElementById('app-update-notice')).toBeNull()
    expect(timers).toHaveLength(0)
  })

  it('$pwa.needRefresh は ref ではなく真偽値として読む (reactive が ref を剥がす。Refs ippoan/alc-app#813)', () => {
    expect((nuxtApp.$pwa as { needRefresh: unknown }).needRefresh).toBe(false)
    needRefresh.value = true
    expect((nuxtApp.$pwa as { needRefresh: unknown }).needRefresh).toBe(true)
    tick()

    expect(timers).toHaveLength(1)
  })

  it('新版があるのに入れ替えられない状態が 30 分続いたら、理由を 1 回だけ [RELOAD-DETECT] で出す', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(0)
    needRefresh.value = true
    context.mockReturnValue({ screen: null, safe: 0, blocked: 0 })
    tick()
    now.mockReturnValue(APP_UPDATE_STUCK_WARN_MS)
    tick()
    tick()

    const stuck = warn.mock.calls.filter(c => String(c[0]).includes('waiting not-safe'))
    expect(stuck).toEqual([['[RELOAD-DETECT] pwa-update waiting not-safe no-safe']])
    expect(timers).toHaveLength(0)
  })

  it('予約後に $pwa が消えても落ちない', () => {
    needRefresh.value = true
    tick()
    delete nuxtApp.$pwa

    expect(() => timers[0]!.fn()).not.toThrow()
    expect(updateServiceWorker).not.toHaveBeenCalled()
  })

  describe('applyNow — 管理者の「画面を更新」(Refs ippoan/alc-app#813)', () => {
    const applyNow = (dry: boolean) => provided.provide.appUpdate.applyNow(dry)

    it('waiting の新版が無ければ no_update (SW の update 確認はしない)', () => {
      expect(applyNow(true)).toBe('no_update')
      expect(updateServiceWorker).not.toHaveBeenCalled()
    })

    it('tick を待たずに $pwa.needRefresh を読み、安全でなければ not_safe', () => {
      needRefresh.value = true
      context.mockReturnValue(onKiosk({ step: 'medical', busy: false }))
      expect(applyNow(true)).toBe('not_safe')
    })

    it('★ dry は判定だけ。dry でなければ告知なしで grace を残して updateServiceWorker を 1 回', () => {
      needRefresh.value = true
      expect(applyNow(true)).toBe('ready')
      expect(updateServiceWorker).not.toHaveBeenCalled()
      expect(applyNow(false)).toBe('applied')
      expect(updateServiceWorker).toHaveBeenCalledTimes(1)
      expect(notifyIntentionalReload).toHaveBeenCalledTimes(1)
      expect(sessionStorage.getItem(RELOAD_REASON_KEY)).toMatch(/^pwa-update at /)
      expect(document.getElementById('app-update-notice')).toBeNull()
      expect(timers).toHaveLength(0)
    })
  })
})
