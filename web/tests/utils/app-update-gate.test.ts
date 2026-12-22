import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  APP_UPDATE_NOTICE_MESSAGE,
  APP_UPDATE_NOTICE_MS,
  APP_UPDATE_RELOAD_REASON,
  APP_UPDATE_STUCK_WARN_MS,
  APP_UPDATE_TICK_MS,
  KIOSK_FIRST_STEP,
  createAppUpdateGate,
  isSafeToReload,
  type AppUpdateGateDeps,
  type KioskScreen,
  type ReloadContext,
} from '~/utils/app-update-gate'

/** キオスクが載っている画面の材料 (申告は無し)。 */
function onKiosk(screen: KioskScreen): ReloadContext {
  return { screen, safe: 0, blocked: 0 }
}

/** キオスクが載っていない画面の材料 (申告だけ)。 */
function offKiosk(safe: number, blocked: number): ReloadContext {
  return { screen: null, safe, blocked }
}

describe('utils/app-update-gate', () => {
  let context: ReloadContext
  let notice: ReturnType<typeof vi.fn>
  let clearNotice: ReturnType<typeof vi.fn>
  let beforeApply: ReturnType<typeof vi.fn>
  let apply: ReturnType<typeof vi.fn>
  let scheduled: Array<{ fn: () => void, ms: number }>
  let now: number
  let warnStuck: ReturnType<typeof vi.fn>

  function makeGate(overrides: Partial<AppUpdateGateDeps> = {}) {
    return createAppUpdateGate({
      context: () => context,
      noticeMs: APP_UPDATE_NOTICE_MS,
      notice,
      clearNotice,
      beforeApply,
      apply,
      schedule: (fn, ms) => { scheduled.push({ fn, ms }) },
      now: () => now,
      warnStuck,
      ...overrides,
    })
  }

  beforeEach(() => {
    context = onKiosk({ step: KIOSK_FIRST_STEP, busy: false })
    notice = vi.fn()
    clearNotice = vi.fn()
    beforeApply = vi.fn()
    apply = vi.fn()
    scheduled = []
    now = 1_000_000
    warnStuck = vi.fn()
  })

  it('定数は仕様どおり', () => {
    expect(KIOSK_FIRST_STEP).toBe('nfc')
    expect(APP_UPDATE_TICK_MS).toBe(30_000)
    expect(APP_UPDATE_NOTICE_MS).toBe(4_000)
    expect(APP_UPDATE_NOTICE_MESSAGE).toBe('新しいバージョンがあります。読み込み直します')
    expect(APP_UPDATE_RELOAD_REASON).toBe('pwa-update')
    expect(APP_UPDATE_STUCK_WARN_MS).toBe(30 * 60 * 1000)
  })

  describe('isSafeToReload', () => {
    it('最初の画面に居て、手が離せる状態なら安全', () => {
      expect(isSafeToReload(onKiosk({ step: KIOSK_FIRST_STEP, busy: false })).safe).toBe(true)
    })

    it('キオスクが載っていれば、安全の申告の有無に関わらず段と busy で決める', () => {
      // キオスク画面は自分で安全を申告しない。万一混ざっても判定が変わらないことを固定する
      expect(isSafeToReload({ screen: { step: KIOSK_FIRST_STEP, busy: false }, safe: 9, blocked: 0 }).safe).toBe(true)
      expect(isSafeToReload({ screen: { step: 'medical', busy: false }, safe: 9, blocked: 0 }).safe).toBe(false)
    })

    it('キオスクが最初の画面で手が離せても、拒否が 1 件でもあれば飛ばさない (待機中の端末が画面共有をしている)', () => {
      expect(isSafeToReload({ screen: { step: KIOSK_FIRST_STEP, busy: false }, safe: 0, blocked: 1 }).safe).toBe(false)
      expect(isSafeToReload({ screen: { step: KIOSK_FIRST_STEP, busy: false }, safe: 1, blocked: 2 }).safe).toBe(false)
      // 拒否が外れれば、今までどおり安全
      expect(isSafeToReload({ screen: { step: KIOSK_FIRST_STEP, busy: false }, safe: 0, blocked: 0 }).safe).toBe(true)
    })

    it.each([
      'face_auth', 'alcohol', 'medical', 'self_declaration', 'safety_result',
      'daily_inspection', 'carrying_items', 'instruction', 'report',
      'completed', 'interrupted', 'cancelled', 'schedule_select',
    ])('点呼が始まっている段 (%s) では飛ばさない', (step) => {
      expect(isSafeToReload(onKiosk({ step, busy: false })).safe).toBe(false)
    })

    it('最初の画面でも busy なら飛ばさない (入口で止まっている / 照会中)', () => {
      expect(isSafeToReload(onKiosk({ step: KIOSK_FIRST_STEP, busy: true })).safe).toBe(false)
    })

    it('キオスクが載っていない画面は、誰も申告しなければ従来どおり対象外 (fail-closed)', () => {
      // システム管理画面はここに落ちる — 未配線の component を巻き込まない
      expect(isSafeToReload(offKiosk(0, 0)).safe).toBe(false)
    })

    it('キオスクが載っていない画面は、安全の申告が 1 件以上あり拒否が 0 件なら安全', () => {
      expect(isSafeToReload(offKiosk(1, 0)).safe).toBe(true)
      expect(isSafeToReload(offKiosk(2, 0)).safe).toBe(true)
    })

    it('拒否が 1 件でもあれば、安全の申告があっても飛ばさない', () => {
      expect(isSafeToReload(offKiosk(1, 1)).safe).toBe(false)
      expect(isSafeToReload(offKiosk(2, 1)).safe).toBe(false)
    })

    it('拒否だけの画面も飛ばさない', () => {
      expect(isSafeToReload(offKiosk(0, 1)).safe).toBe(false)
    })

    it('安全でないときは、どの条件で止めたかを返す (Refs ippoan/alc-app#813)', () => {
      expect(isSafeToReload(offKiosk(1, 1))).toEqual({ safe: false, reason: 'blocked' })
      expect(isSafeToReload({ screen: { step: KIOSK_FIRST_STEP, busy: false }, safe: 0, blocked: 1 })).toEqual({ safe: false, reason: 'blocked' })
      expect(isSafeToReload(onKiosk({ step: 'medical', busy: false }))).toEqual({ safe: false, reason: 'screen=medical' })
      expect(isSafeToReload(onKiosk({ step: KIOSK_FIRST_STEP, busy: true }))).toEqual({ safe: false, reason: 'screen=nfc busy' })
      expect(isSafeToReload(offKiosk(0, 0))).toEqual({ safe: false, reason: 'no-safe' })
      expect(isSafeToReload(offKiosk(1, 0))).toEqual({ safe: true })
    })

    it('別のタブが使用中なら other-tab で止める。自分のタブの理由があればそちらを先に返す', () => {
      const other = (own: ReloadContext) => isSafeToReload({ ...own, otherTabInUse: true })
      expect(other(offKiosk(1, 0))).toEqual({ safe: false, reason: 'other-tab' })
      expect(other(onKiosk({ step: KIOSK_FIRST_STEP, busy: false }))).toEqual({ safe: false, reason: 'other-tab' })
      expect(other(offKiosk(1, 1))).toEqual({ safe: false, reason: 'blocked' })
      expect(other(onKiosk({ step: 'medical', busy: false }))).toEqual({ safe: false, reason: 'screen=medical' })
      expect(other(offKiosk(0, 0))).toEqual({ safe: false, reason: 'no-safe' })
      expect(isSafeToReload({ ...offKiosk(1, 0), otherTabInUse: false })).toEqual({ safe: true })
    })
  })

  it('新版が無ければ、最初の画面に居ても何もしない', () => {
    const gate = makeGate()

    expect(gate.tick()).toBe('no-update')
    expect(notice).not.toHaveBeenCalled()
    expect(scheduled).toHaveLength(0)
  })

  it('待機中の運行管理画面 (安全の申告あり) なら入れ替える (Refs #345)', () => {
    const gate = makeGate()
    gate.markUpdateAvailable()

    context = offKiosk(1, 0)
    expect(gate.tick()).toBe('applying')
    expect(notice).toHaveBeenCalledWith(APP_UPDATE_NOTICE_MESSAGE)
  })

  it('新版があっても、点呼が始まっている間は入れ替えない', () => {
    const gate = makeGate()
    gate.markUpdateAvailable()

    context = onKiosk({ step: 'medical', busy: false })
    expect(gate.tick()).toBe('not-safe')
    // 読み込み中は「最初の画面」に見えても手が離せない
    // 入口で止まっている状態を「最初の画面」と誤認しない (#339 の blockedFaceAuthResult)
    context = onKiosk({ step: 'face_auth', busy: true })
    expect(gate.tick()).toBe('not-safe')

    // 誰も安全と申告していない画面 (システム管理など) も対象外
    context = offKiosk(0, 0)
    expect(gate.tick()).toBe('not-safe')

    // 申告があっても、拒否が出ているあいだは飛ばさない (Refs #345)
    context = offKiosk(1, 1)
    expect(gate.tick()).toBe('not-safe')

    expect(notice).not.toHaveBeenCalled()
    expect(beforeApply).not.toHaveBeenCalled()
    expect(scheduled).toHaveLength(0)
  })

  it('新版があり最初の画面へ戻ってきたら、告知 → 猶予後に確かめ直して grace → 入れ替える', () => {
    const gate = makeGate()
    gate.markUpdateAvailable()

    context = onKiosk({ step: 'report', busy: false })
    expect(gate.tick()).toBe('not-safe')

    context = onKiosk({ step: KIOSK_FIRST_STEP, busy: false })
    expect(gate.tick()).toBe('applying')
    expect(notice).toHaveBeenCalledWith(APP_UPDATE_NOTICE_MESSAGE)
    expect(scheduled).toEqual([{ fn: expect.any(Function), ms: APP_UPDATE_NOTICE_MS }])

    // 告知だけでは grace も入れ替えもしない — 猶予が明けて確かめ直してから
    expect(beforeApply).not.toHaveBeenCalled()
    expect(apply).not.toHaveBeenCalled()
    scheduled[0]!.fn()
    expect(beforeApply).toHaveBeenCalledTimes(1)
    expect(apply).toHaveBeenCalledTimes(1)
    expect(clearNotice).not.toHaveBeenCalled()
  })

  it('予約中の tick は二重に告知も予約もしない', () => {
    const gate = makeGate()
    gate.markUpdateAvailable()
    expect(gate.tick()).toBe('applying')

    context = onKiosk({ step: 'face_auth', busy: false })
    expect(gate.tick()).toBe('already-applying')
    expect(gate.tick()).toBe('already-applying')
    expect(notice).toHaveBeenCalledTimes(1)
    expect(scheduled).toHaveLength(1)
  })

  it('告知の猶予の間に点呼が始まったら、入れ替えを取り消して告知を消し、次に安全になったらやり直す', () => {
    const gate = makeGate()
    gate.markUpdateAvailable()
    expect(gate.tick()).toBe('applying')

    // 告知で画面が覆われていても、機体の読み取りで点呼は始まる
    context = onKiosk({ step: 'face_auth', busy: false })
    scheduled[0]!.fn()
    expect(beforeApply).not.toHaveBeenCalled()
    expect(apply).not.toHaveBeenCalled()
    expect(clearNotice).toHaveBeenCalledTimes(1)

    // 待ちに戻る (新版ありは保ったまま)
    expect(gate.tick()).toBe('not-safe')
    expect(notice).toHaveBeenCalledTimes(1)

    // 最初の画面に戻れば、告知からやり直す
    context = onKiosk({ step: KIOSK_FIRST_STEP, busy: false })
    expect(gate.tick()).toBe('applying')
    expect(notice).toHaveBeenCalledTimes(2)
    expect(scheduled).toHaveLength(2)
    scheduled[1]!.fn()
    expect(beforeApply).toHaveBeenCalledTimes(1)
    expect(apply).toHaveBeenCalledTimes(1)
    expect(clearNotice).toHaveBeenCalledTimes(1)
  })

  it('運行管理者席で猶予の間に着信が来たら (拒否の申告)、入れ替えを取り消す', () => {
    const gate = makeGate()
    gate.markUpdateAvailable()
    context = offKiosk(1, 0)
    expect(gate.tick()).toBe('applying')

    context = offKiosk(1, 1)
    scheduled[0]!.fn()
    expect(apply).not.toHaveBeenCalled()
    expect(clearNotice).toHaveBeenCalledTimes(1)
  })

  it('猶予は deps で差し替えられる', () => {
    const gate = makeGate({ noticeMs: 5 })
    gate.markUpdateAvailable()

    expect(gate.tick()).toBe('applying')
    expect(scheduled[0]!.ms).toBe(5)
  })

  describe('applyNow — 管理者の「画面を更新」(Refs ippoan/alc-app#813)', () => {
    it('新版が無ければ no_update、安全でなければ not_safe を返して入れ替えない', () => {
      const gate = makeGate()
      expect(gate.applyNow(false)).toBe('no_update')
      gate.markUpdateAvailable()
      context = onKiosk({ step: 'medical', busy: false })
      expect(gate.applyNow(false)).toBe('not_safe')
      // どの画面も「安全」を申告していない (運行管理者の点呼タブなど) は画面が違う
      context = { screen: null, safe: 0, blocked: 0 }
      expect(gate.applyNow(false)).toBe('unsupported_screen')
      // 別のタブが使用中でも、画面が違うことを先に伝える。安全な画面なら使用中
      context = { screen: null, safe: 0, blocked: 0, otherTabInUse: true }
      expect(gate.applyNow(false)).toBe('unsupported_screen')
      context = { screen: null, safe: 1, blocked: 0, otherTabInUse: true }
      expect(gate.applyNow(false)).toBe('not_safe')
      // 拒否があれば、画面に関係なく使用中
      context = { screen: null, safe: 0, blocked: 1 }
      expect(gate.applyNow(false)).toBe('not_safe')
      expect(beforeApply).not.toHaveBeenCalled()
      expect(apply).not.toHaveBeenCalled()
    })

    it('判定だけ (dry) なら ready を返して入れ替えない', () => {
      const gate = makeGate()
      gate.markUpdateAvailable()
      expect(gate.applyNow(true)).toBe('ready')
      expect(apply).not.toHaveBeenCalled()
      expect(notice).not.toHaveBeenCalled()
    })

    it('★ 入れ替えられるなら告知と猶予を飛ばして grace → 入れ替えを 1 回。以後の tick は告知を重ねない', () => {
      const gate = makeGate()
      gate.markUpdateAvailable()
      expect(gate.applyNow(false)).toBe('applied')
      expect(beforeApply).toHaveBeenCalledTimes(1)
      expect(apply).toHaveBeenCalledTimes(1)
      expect(notice).not.toHaveBeenCalled()
      expect(scheduled).toHaveLength(0)
      expect(gate.tick()).toBe('already-applying')
    })
  })

  describe('入れ替えられない状態が続いたときの診断 (Refs ippoan/alc-app#813)', () => {
    it('新版があるのに入れ替えられない状態が 30 分続いたら、理由を 1 回だけ渡す', () => {
      const gate = makeGate()
      gate.markUpdateAvailable()
      context = offKiosk(0, 0)

      expect(gate.tick()).toBe('not-safe')
      now += APP_UPDATE_STUCK_WARN_MS - 1
      expect(gate.tick()).toBe('not-safe')
      expect(warnStuck).not.toHaveBeenCalled()

      // 理由は「いま」止めている条件
      context = offKiosk(1, 1)
      now += 1
      expect(gate.tick()).toBe('not-safe')
      expect(warnStuck).toHaveBeenCalledTimes(1)
      expect(warnStuck).toHaveBeenCalledWith('blocked')

      // 以後は何時間続いても二度と出さない
      now += APP_UPDATE_STUCK_WARN_MS * 10
      expect(gate.tick()).toBe('not-safe')
      expect(warnStuck).toHaveBeenCalledTimes(1)
    })

    it('新版が無いあいだは、どれだけ経っても出さない', () => {
      const gate = makeGate()
      context = offKiosk(0, 0)

      expect(gate.tick()).toBe('no-update')
      now += APP_UPDATE_STUCK_WARN_MS * 2
      expect(gate.tick()).toBe('no-update')
      expect(warnStuck).not.toHaveBeenCalled()
    })

    it('30 分経つ前に入れ替えられれば出さない', () => {
      const gate = makeGate()
      gate.markUpdateAvailable()
      context = onKiosk({ step: 'medical', busy: false })
      expect(gate.tick()).toBe('not-safe')

      context = onKiosk({ step: KIOSK_FIRST_STEP, busy: false })
      now += APP_UPDATE_STUCK_WARN_MS
      expect(gate.tick()).toBe('applying')
      expect(warnStuck).not.toHaveBeenCalled()
    })
  })
})
