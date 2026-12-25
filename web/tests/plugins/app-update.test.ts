import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { reactive, ref, type Ref } from 'vue'
import plugin, { appReload, APP_UPDATE_CHECK_MAX_MS, APP_UPDATE_CHECK_POLL_MS, APP_UPDATE_FRESH_LOAD_MS } from '~/plugins/app-update.client'
import { APP_UPDATE_CHANNEL, APP_UPDATE_NOTICE_MESSAGE, APP_UPDATE_NOTICE_MS, APP_UPDATE_OTHER_TAB_MS, APP_UPDATE_SIGNAL_THROTTLE_MS, APP_UPDATE_STUCK_WARN_MS, APP_UPDATE_TICK_MS, KIOSK_FIRST_STEP, type KioskScreen, type ReloadContext } from '~/utils/app-update-gate'
import { RELOAD_REASON_KEY } from '~/utils/reload-reason'

const notifyIntentionalReload = vi.fn()
mockNuxtImport('useAlarmDevice', () => () => ({ notifyIntentionalReload }))

const context = vi.fn<() => ReloadContext>()
vi.mock('~/composables/useKioskScreen', () => ({ readReloadContext: () => context() }))

/** キオスクが載っている画面の材料 (申告は無し)。 */
function onKiosk(screen: KioskScreen): ReloadContext {
  return { screen, safe: 0, blocked: 0 }
}

class FakeChannel {
  static instances: FakeChannel[] = []
  onmessage: ((e: MessageEvent) => void) | null = null
  posted: unknown[] = []
  constructor(public name: string) {
    FakeChannel.instances.push(this)
  }

  postMessage(data: unknown) {
    this.posted.push(data)
  }
}

const originalChannel = globalThis.BroadcastChannel
function setChannel(value: unknown) {
  ;(globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = value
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
  let provided: { provide: { appUpdate: { applyNow: (dry: boolean) => string, checkForUpdate: () => Promise<boolean>, reloadNow: () => void } } }

  beforeEach(() => {
    vi.clearAllMocks()
    sessionStorage.clear()
    document.getElementById('app-update-notice')?.remove()

    FakeChannel.instances = []
    setChannel(FakeChannel)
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
    // 既定は「読み込み直してから十分経った」画面として作る (読み込み直した直後の入れ替えは下の describe で見る)
    const loaded = vi.spyOn(Date, 'now').mockReturnValue(-1e12)
    provided = (plugin as unknown as (app: typeof nuxtApp) => typeof provided)(nuxtApp)
    loaded.mockRestore()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    setChannel(originalChannel)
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

  describe('読み込み直した直後の Service Worker の入れ替え', () => {
    /** 時刻 0 に読み込んだ画面を作り直す */
    function loadAt0() {
      const now = vi.spyOn(Date, 'now').mockReturnValue(0)
      provided = (plugin as unknown as (app: typeof nuxtApp) => typeof provided)(nuxtApp)
      return now
    }

    it('★ 直後に waiting になったら、告知なしでその場で入れ替える (画面はもう新しい版)', () => {
      const now = loadAt0()
      needRefresh.value = true
      now.mockReturnValue(APP_UPDATE_FRESH_LOAD_MS)
      tick()

      expect(updateServiceWorker).toHaveBeenCalledTimes(1)
      expect(document.getElementById('app-update-notice')).toBeNull()
      expect(timers).toHaveLength(0)
      expect(sessionStorage.getItem(RELOAD_REASON_KEY)).toMatch(/^pwa-update at /)
      expect(warn).toHaveBeenCalledWith('[RELOAD-DETECT] pwa-update applied right after load (page already fresh)')
    })

    it('直後でも新版が無ければ何もしない', () => {
      loadAt0()
      tick()

      expect(updateServiceWorker).not.toHaveBeenCalled()
      expect(timers).toHaveLength(0)
    })

    it('直後でも安全でなければ入れ替えず、いつもの流れ (告知) にも進まない', () => {
      loadAt0()
      needRefresh.value = true
      context.mockReturnValue(onKiosk({ step: 'medical', busy: false }))
      tick()

      expect(updateServiceWorker).not.toHaveBeenCalled()
      expect(document.getElementById('app-update-notice')).toBeNull()
    })

    it('直後を過ぎてから waiting になったら、いつも通り告知してから入れ替える', () => {
      const now = loadAt0()
      needRefresh.value = true
      now.mockReturnValue(APP_UPDATE_FRESH_LOAD_MS + 1)
      tick()

      expect(updateServiceWorker).not.toHaveBeenCalled()
      expect(document.getElementById('app-update-notice')?.textContent).toBe(APP_UPDATE_NOTICE_MESSAGE)
      expect(timers).toHaveLength(1)
    })
  })

  describe('別のタブが使用中の合図 (Refs ippoan/alc-app#1228)', () => {
    const IN_USE = { type: 'in-use' }
    const NO_SAFE: ReloadContext = { screen: null, safe: 0, blocked: 0 }
    const SAFE: ReloadContext = { screen: null, safe: 1, blocked: 0 }
    let now: ReturnType<typeof vi.spyOn>
    let channel: FakeChannel

    /** 時刻 0 に読み込んだタブを作り直す。起動時の問い合わせは数えない */
    function load() {
      provided = (plugin as unknown as (app: typeof nuxtApp) => typeof provided)(nuxtApp)
      channel = FakeChannel.instances.at(-1)!
    }
    const receive = (data: unknown) => channel.onmessage!({ data } as MessageEvent)
    /** 起動時の問い合わせより後に送ったもの */
    const sent = () => channel.posted.slice(1)

    beforeEach(() => {
      now = vi.spyOn(Date, 'now').mockReturnValue(0)
      load()
      context.mockReturnValue(SAFE)
    })

    it('専用のチャネルを開き、起動時に問い合わせを 1 回だけ送る', () => {
      expect(channel.name).toBe(APP_UPDATE_CHANNEL)
      expect(channel.posted).toEqual([{ type: 'query' }])
    })

    it('★ 合図から 5 分以内は tick も applyNow も入れ替えず、過ぎたら入れ替える', () => {
      needRefresh.value = true
      now.mockReturnValue(1000)
      receive(IN_USE)

      // 読み込み直した直後の入れ替え (告知なし) も止まる
      tick()
      now.mockReturnValue(1000 + APP_UPDATE_OTHER_TAB_MS)
      tick()
      expect(provided.provide.appUpdate.applyNow(false)).toBe('not_safe')
      expect(updateServiceWorker).not.toHaveBeenCalled()
      expect(timers).toHaveLength(0)

      now.mockReturnValue(1000 + APP_UPDATE_OTHER_TAB_MS + 1)
      expect(provided.provide.appUpdate.applyNow(true)).toBe('ready')
      tick()
      timers[0]!.fn()
      expect(updateServiceWorker).toHaveBeenCalledTimes(1)
    })

    it('告知の猶予の間に合図が来たら、告知を消して入れ替えない', () => {
      needRefresh.value = true
      now.mockReturnValue(APP_UPDATE_FRESH_LOAD_MS + 1)
      tick()
      expect(document.getElementById('app-update-notice')).not.toBeNull()

      receive(IN_USE)
      timers[0]!.fn()
      expect(document.getElementById('app-update-notice')).toBeNull()
      expect(updateServiceWorker).not.toHaveBeenCalled()
    })

    it.each<[string, ReloadContext]>([
      ['blocked', { screen: null, safe: 1, blocked: 1 }],
      ['screen=medical', onKiosk({ step: 'medical', busy: false })],
    ])('★ %s は操作が無くても tick のたびに送る (新版が無くても)', (_name, own) => {
      context.mockReturnValue(own)
      tick()
      tick()
      expect(sent()).toEqual([IN_USE, IN_USE])
    })

    it('★ no-safe は操作があったときだけ、10 秒に 1 回まで送る', () => {
      context.mockReturnValue(NO_SAFE)
      tick()
      expect(sent()).toEqual([])

      window.dispatchEvent(new Event('mousedown'))
      now.mockReturnValue(APP_UPDATE_SIGNAL_THROTTLE_MS - 1)
      window.dispatchEvent(new Event('keydown'))
      expect(sent()).toEqual([IN_USE])

      now.mockReturnValue(APP_UPDATE_SIGNAL_THROTTLE_MS)
      window.dispatchEvent(new Event('touchstart'))
      expect(sent()).toEqual([IN_USE, IN_USE])
    })

    it('表の中のスクロール (bubble しない) も操作に数える', () => {
      context.mockReturnValue(NO_SAFE)
      const table = document.createElement('div')
      document.body.appendChild(table)
      table.dispatchEvent(new Event('scroll', { bubbles: false }))
      table.remove()
      expect(sent()).toEqual([IN_USE])
    })

    it('★ 安全なタブは操作・tick・問い合わせ・合図のどれでも送らない (送り返して止め合わない)', () => {
      window.dispatchEvent(new Event('mousedown'))
      receive(IN_USE)
      tick()
      window.dispatchEvent(new Event('keydown'))
      receive({ type: 'query' })
      expect(sent()).toEqual([])
    })

    it('★ 問い合わせには、途中の仕事があるタブと 5 分以内に操作した安全でないタブが返す', () => {
      context.mockReturnValue(NO_SAFE)
      receive({ type: 'query' })
      expect(sent()).toEqual([])

      window.dispatchEvent(new Event('mousedown'))
      now.mockReturnValue(APP_UPDATE_OTHER_TAB_MS)
      receive({ type: 'query' })
      expect(sent()).toEqual([IN_USE, IN_USE])

      now.mockReturnValue(APP_UPDATE_OTHER_TAB_MS + 1)
      receive({ type: 'query' })
      expect(sent()).toHaveLength(2)

      context.mockReturnValue(onKiosk({ step: 'medical', busy: false }))
      receive({ type: 'query' })
      expect(sent()).toHaveLength(3)
    })

    it('知らない合図は無視する', () => {
      needRefresh.value = true
      receive(null)
      receive({ type: 'other' })
      expect(provided.provide.appUpdate.applyNow(true)).toBe('ready')
      expect(sent()).toEqual([])
    })

    it.each<[string, unknown]>([
      ['無い', undefined],
      ['作れない', class { constructor() { throw new Error('denied') } }],
    ])('BroadcastChannel が%s環境では今までどおり動く', (_name, value) => {
      setChannel(value)
      load()
      needRefresh.value = true
      window.dispatchEvent(new Event('mousedown'))
      tick()
      expect(updateServiceWorker).toHaveBeenCalledTimes(1)
    })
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
  describe('checkForUpdate — 「画面を更新」でその場で新しい版を見に行く (Refs ippoan/alc-app#813)', () => {
    const check = () => provided.provide.appUpdate.checkForUpdate()
    const stubSw = (sw: unknown) => vi.stubGlobal('navigator', { ...navigator, serviceWorker: sw })
    const flushAll = async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve()
    }
    afterEach(() => vi.unstubAllGlobals())

    it('Service Worker が無い・登録が無い・取れないなら false', async () => {
      stubSw(undefined)
      expect(await check()).toBe(false)
      stubSw({ getRegistration: vi.fn(async () => undefined) })
      expect(await check()).toBe(false)
      stubSw({ getRegistration: vi.fn(async () => { throw new Error('x') }) })
      expect(await check()).toBe(false)
    })

    it('見に行けなければ false', async () => {
      stubSw({ getRegistration: vi.fn(async () => ({ update: vi.fn(async () => { throw new Error('offline') }) })) })
      expect(await check()).toBe(false)
      expect(warn).toHaveBeenCalledWith('[RELOAD-DETECT] pwa-update check failed', expect.any(Error))
    })

    it('★ registration.update() を呼び、新しい版が waiting になる ($pwa.needRefresh が立つ) のを待って true', async () => {
      const update = vi.fn(async () => {})
      stubSw({ getRegistration: vi.fn(async () => ({ update })) })
      const done = check()
      await flushAll()
      expect(update).toHaveBeenCalledTimes(1)
      expect(timers.map(t => t.ms)).toEqual([APP_UPDATE_CHECK_POLL_MS])
      needRefresh.value = true
      timers.shift()!.fn()
      expect(await done).toBe(true)
    })

    it('既に waiting なら待たずに true', async () => {
      needRefresh.value = true
      stubSw({ getRegistration: vi.fn(async () => ({ update: vi.fn(async () => {}) })) })
      expect(await check()).toBe(true)
      expect(timers).toHaveLength(0)
    })

    it('20 秒待っても waiting にならなければ false', async () => {
      stubSw({ getRegistration: vi.fn(async () => ({ update: vi.fn(async () => {}) })) })
      const done = check()
      for (let i = 0; i < APP_UPDATE_CHECK_MAX_MS / APP_UPDATE_CHECK_POLL_MS; i++) {
        await flushAll()
        timers.shift()!.fn()
      }
      expect(await done).toBe(false)
    })
  })

  it('★ reloadNow (強制で開き直す): 理由を残し、警告デバイスを鳴らさない合図を出してから開き直す。安全かは見ない', () => {
    const run = vi.spyOn(appReload, 'run').mockImplementation(() => {})
    context.mockReturnValue({ screen: null, safe: 0, blocked: 1 })
    provided.provide.appUpdate.reloadNow()
    expect(run).toHaveBeenCalledTimes(1)
    expect(notifyIntentionalReload).toHaveBeenCalledTimes(1)
    expect(sessionStorage.getItem(RELOAD_REASON_KEY)).toContain('remote-reload at ')
  })
})
