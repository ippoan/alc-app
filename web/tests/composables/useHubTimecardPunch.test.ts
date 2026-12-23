import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { withSetup } from '../helpers/with-setup'
import type { UsbHubKind } from '~/composables/useUsbHub'

// --- useUsbHub のモック (NFC を読める機体の EVT を、どの機体から来たか付きで流す口だけ) ---
const { onEventMock, emitFrom, unsubscribeMock, clearHandlers, veinInfo } = vi.hoisted(() => {
  const handlers: Array<(name: string, args: string[], source: UsbHubKind) => void> = []
  const unsubscribeMock = vi.fn()
  return {
    onEventMock: vi.fn((cb: (name: string, args: string[], source: UsbHubKind) => void) => {
      handlers.push(cb)
      return unsubscribeMock
    }),
    emitFrom: (source: UsbHubKind, name: string, args: string[]) => handlers.forEach(h => h(name, args, source)),
    unsubscribeMock,
    // unmount の解除は mock なので、前の test の購読が残る。test ごとに捨てる
    clearHandlers: () => { handlers.length = 0 },
    // Vein Station の名乗り (`useVeinSerial().deviceInfo`)
    veinInfo: { value: null as { flavor: string | null } | null },
  }
})
mockNuxtImport('useUsbHub', () => () => ({ nfc: { onEvent: onEventMock } }))
mockNuxtImport('useVeinSerial', () => () => ({ deviceInfo: veinInfo }))

/** 既定は Vein Station 版 (LAN なし = 画面が打刻を書く構成) から来た行 */
const emitEvent = (name: string, args: string[]) => emitFrom('vein-station', name, args)

// --- useTimecardCardIndex のモック (台帳の引き当てだけ) ---
const resolveMock = vi.fn<(cardId: string) => string | null>()
const isFreshMock = vi.fn<() => boolean>()
const restoreMock = vi.fn(async () => {})
const startPeriodicRefreshMock = vi.fn()
const stopPeriodicRefreshMock = vi.fn()
mockNuxtImport('useTimecardCardIndex', () => () => ({
  resolve: resolveMock,
  isFresh: isFreshMock,
  restore: restoreMock,
  refresh: vi.fn(async () => {}),
  startPeriodicRefresh: startPeriodicRefreshMock,
  stopPeriodicRefresh: stopPeriodicRefreshMock,
}))

// --- サーバーへの持ち主の照会 (`lookupEmployeeByCard`) と、送るトークンの有無 ---
const { lookupMock, punchMock, verifyMock, getDeviceJwtMock, adminToken } = vi.hoisted(() => ({
  verifyMock: vi.fn(),
  lookupMock: vi.fn(),
  punchMock: vi.fn(),
  getDeviceJwtMock: vi.fn<() => Promise<string | null>>(),
  // 管理者のトークン (`useAuth().accessToken` の形)
  adminToken: { value: null as string | null },
}))
vi.mock('~/utils/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('~/utils/api')>()
  return { ...actual, lookupEmployeeByCard: lookupMock, punchTimecard: punchMock, verifyPhoneTenkoAnswers: verifyMock }
})
mockNuxtImport('useAuth', () => () => ({ accessToken: adminToken }))
mockNuxtImport('useDeviceToken', () => () => ({ getDeviceJwt: getDeviceJwtMock }))

import { useHubTimecardPunch, type PhoneNfcScreen } from '~/composables/useHubTimecardPunch'
import { isPhoneCard, rememberPhoneCard, PHONE_CARD_ONLY_MESSAGE, PHONE_NFC_AGAIN_MESSAGE, PHONE_NFC_FAILED_MESSAGE, PHONE_NFC_MISMATCH_MESSAGE } from '~/utils/phone-nfc'
import { readReloadContext, resetReloadContext } from '~/composables/useKioskScreen'

// USB の機体で読んだ IC カードを直接受けて、そのまま測定へ進める (Refs ippoan/rust-alc-api#644,
// ippoan/alc-app#436)。機体が自分で打刻を送らない構成では、画面が打刻を書く。

const NAMES: Record<string, string> = { 'emp-1': '山田太郎', 'emp-2': '佐藤花子' }
const resolveName = (id: string) => NAMES[id] ?? null

/** 測定を始める口 (`NormalMeasurement.startForEmployee` への配線)。既定は始められる */
const startIcMock = vi.fn<(employeeId: string, name: string, punchCardId: string | null) => Promise<boolean>>()

/** 携帯をかざして点呼の画面の側 (`NormalMeasurement`)。既定は設定がオフ */
const phoneOn = { enabled: false, ready: true }
const phoneScreen = {
  enabled: () => phoneOn.enabled,
  ready: () => phoneOn.ready,
  onRead: vi.fn(),
  start: vi.fn<PhoneNfcScreen['start']>(),
  notice: vi.fn(),
}

/** 測定を始める口を渡して composable を立てる */
function setup(names: (id: string) => string | null = resolveName) {
  return withSetup(() => useHubTimecardPunch(names, startIcMock, phoneScreen))
}

/** `navigator.onLine` を差し替える (test ごとに戻す) */
function setOnline(online: boolean) {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online)
}

/** HTTP の status を持つ失敗 (`request()` が投げる形) */
function httpError(status: number): Error {
  return Object.assign(new Error(`API エラー: ${status}`), { status })
}

/** 外から決着させる promise */
function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/** 照会の決着 (microtask) を流す */
const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0))

function resetMocks() {
  clearHandlers()
  onEventMock.mockClear()
  unsubscribeMock.mockClear()
  restoreMock.mockClear()
  startPeriodicRefreshMock.mockClear()
  stopPeriodicRefreshMock.mockClear()
  resolveMock.mockReset()
  resolveMock.mockReturnValue('emp-1')
  isFreshMock.mockReset()
  isFreshMock.mockReturnValue(true)
  lookupMock.mockReset()
  punchMock.mockReset()
  punchMock.mockResolvedValue({})
  startIcMock.mockReset()
  startIcMock.mockResolvedValue(true)
  veinInfo.value = { flavor: 'timecard-vein' }
  getDeviceJwtMock.mockReset()
  getDeviceJwtMock.mockResolvedValue('device-jwt')
  adminToken.value = null
  localStorage.clear()
  verifyMock.mockReset()
  phoneOn.enabled = false
  phoneOn.ready = true
  phoneScreen.onRead.mockReset()
  phoneScreen.start.mockReset()
  phoneScreen.notice.mockReset()
  resetReloadContext()
}

/** warn に出た行をまとめた文字列 (漏れの検査用) */
function captureWarn() {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  return {
    warn,
    text: () => warn.mock.calls.map(c => c.map(String).join(' ')).join('\n'),
  }
}

// オフライン = サーバーに照会せず、手元の写し (カード台帳 + 社員の一覧) で引く
describe('useHubTimecardPunch (オフライン: 手元の写しで引く)', () => {
  beforeEach(() => {
    resetMocks()
    setOnline(false)
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('機体の card_kind が知らない値なら、種別を渡さずに測定を始める', () => {
    setup()

    emitEvent('TIMECARD', ['card_id=AAAA', 'card_kind=mystery'])

    expect(startIcMock).toHaveBeenCalledWith('emp-1', '山田太郎', 'AAAA', undefined)
  })

  it('★ オフラインでは照会を呼ばない (端末の鍵も取りに行かない)', () => {
    const [, app] = setup()

    emitEvent('TIMECARD', ['card_id=AAAA', 'card_kind=felica_idm'])

    expect(lookupMock).not.toHaveBeenCalled()
    expect(getDeviceJwtMock).not.toHaveBeenCalled()
    expect(startIcMock).toHaveBeenCalledWith('emp-1', '山田太郎', 'AAAA', 'felica_idm')
    // 照会しない回は、自動リロードを止める申告も出さない
    expect(readReloadContext().blocked).toBe(0)
    app.unmount()
  })

  it('★★ 機体で読んだカードはすぐ測定へ進める (クラウドを待たない)', () => {
    const [, app] = setup()

    emitEvent('TIMECARD', ['card_id=AAAA', 'card_kind=nfca_uid'])

    expect(startIcMock).toHaveBeenCalledTimes(1)
    app.unmount()
  })

  it('★ 測定を始められず、オフラインなら打刻も見送る (キューは無い)', async () => {
    startIcMock.mockResolvedValue(false)
    const [, app] = setup()

    emitEvent('TIMECARD', ['card_id=AAAA', 'card_kind=felica_idm'])
    await settle()

    expect(punchMock).not.toHaveBeenCalled()
    app.unmount()
  })

  it('★ 台帳に無いカードでは測定を始めない (打刻もオフラインなので見送る)', async () => {
    captureWarn()
    resolveMock.mockReturnValue(null)
    const [, app] = setup()

    emitEvent('TIMECARD', ['card_id=UNKNOWN', 'card_kind=felica_idm'])
    await settle()

    expect(startIcMock).not.toHaveBeenCalled()
    expect(punchMock).not.toHaveBeenCalled()
    app.unmount()
  })

  it('★ 氏名が引けなければ測定を始めない', () => {
    captureWarn()
    resolveMock.mockReturnValue('emp-unknown')
    const [, app] = setup()

    emitEvent('TIMECARD', ['card_id=AAAA', 'card_kind=felica_idm'])

    expect(startIcMock).not.toHaveBeenCalled()
    app.unmount()
  })

  // -------------------------------------------------------------------------
  // 引けなかったことを 1 行残す (Refs ippoan/alc-app#387)
  // **カードの番号・社員の ID・氏名は出さない。**
  // -------------------------------------------------------------------------

  it('★ 台帳に無いカードは warn を 1 行出す (番号を含まない)', () => {
    const w = captureWarn()
    resolveMock.mockReturnValue(null)
    const [, app] = setup()

    emitEvent('TIMECARD', ['card_id=0A1B2C3D4E5F6071', 'card_kind=felica_idm'])

    expect(w.warn).toHaveBeenCalledTimes(1)
    expect(w.text()).toContain('手元の台帳で引けないカード')
    expect(w.text()).toContain('台帳に無い')
    expect(w.text().toLowerCase()).not.toContain('0a1b2c3d4e5f6071')
    app.unmount()
  })

  it('★ 台帳が古くて引かなかったときは、その理由を warn に出す (番号を含まない)', () => {
    const w = captureWarn()
    resolveMock.mockReturnValue(null)
    isFreshMock.mockReturnValue(false)
    const [, app] = setup()

    emitEvent('TIMECARD', ['card_id=0A1B2C3D4E5F6071', 'card_kind=felica_idm'])

    expect(w.warn).toHaveBeenCalledTimes(1)
    expect(w.text()).toContain('台帳が古い')
    expect(w.text().toLowerCase()).not.toContain('0a1b2c3d4e5f6071')
    app.unmount()
  })

  it('★ 氏名が引けないときも warn を 1 行出す (番号・社員の ID を含まない)', () => {
    const w = captureWarn()
    resolveMock.mockReturnValue('emp-unknown')
    const [, app] = setup()

    emitEvent('TIMECARD', ['card_id=0A1B2C3D4E5F6071', 'card_kind=felica_idm'])

    expect(w.warn).toHaveBeenCalledTimes(1)
    expect(w.text()).toContain('名前が無い')
    expect(w.text().toLowerCase()).not.toContain('0a1b2c3d4e5f6071')
    expect(w.text()).not.toContain('emp-unknown')
    app.unmount()
  })

  it('引けたときは warn を出さない', () => {
    const w = captureWarn()
    const [, app] = setup()

    emitEvent('TIMECARD', ['card_id=0A1B2C3D4E5F6071', 'card_kind=felica_idm'])

    expect(startIcMock).toHaveBeenCalledTimes(1)
    expect(w.warn).not.toHaveBeenCalled()
    app.unmount()
  })

  it('card_id が無い行は捨てる', () => {
    const [, app] = setup()
    emitEvent('TIMECARD', ['card_kind=felica_idm'])
    expect(startIcMock).not.toHaveBeenCalled()
    expect(resolveMock).not.toHaveBeenCalled()
    app.unmount()
  })

  it('★★ card_kind=license の TIMECARD は捨てる (免許証は NFC_LICENSE の流れが処理する)', () => {
    const [, app] = setup()
    emitEvent('TIMECARD', ['card_id=AAAA', 'card_kind=license'])
    expect(startIcMock).not.toHaveBeenCalled()
    expect(resolveMock).not.toHaveBeenCalled()
    app.unmount()
  })

  it('TIMECARD 以外の EVT は無視する', () => {
    const [, app] = setup()
    emitEvent('WS_CONNECTED', [])
    emitEvent('FC1200', ['WARMING'])
    expect(startIcMock).not.toHaveBeenCalled()
    app.unmount()
  })

  it('起動時に台帳を復元する', () => {
    const [, app] = setup()
    expect(restoreMock).toHaveBeenCalledTimes(1)
    app.unmount()
  })

  it('unmount で購読を解除する', () => {
    const [, app] = setup()
    expect(onEventMock).toHaveBeenCalledTimes(1)
    app.unmount()
    expect(unsubscribeMock).toHaveBeenCalledTimes(1)
  })

  it('★ 別の端末の打刻を受ける口を持たない (他の営業所の端末で反応させない)', () => {
    const [hub, app] = setup()
    // 外へ出すのは「別の入口が始まった」を受ける口だけ
    expect(Object.keys(hub)).toEqual(['supersede'])
    app.unmount()
  })

  it('★ 定期同期を start / stop する (取り消されたカードを消す経路)', () => {
    const [, app] = setup()
    expect(startPeriodicRefreshMock).toHaveBeenCalledTimes(1)
    expect(stopPeriodicRefreshMock).not.toHaveBeenCalled()
    app.unmount()
    expect(stopPeriodicRefreshMock).toHaveBeenCalledTimes(1)
  })
})

// 打刻を書くのは「機体が自分で送らないとき」だけ (Refs ippoan/alc-app#436)。
// 判定は deviceSendsPunch (表そのものは device-line.test.ts)
describe('useHubTimecardPunch (打刻を画面が書くか)', () => {
  const CARD = '0A1B2C3D4E5F6071'
  const EVT = [`card_id=${CARD}`, 'card_kind=felica_idm']
  const EMP_1 = { id: 'emp-1', name: '山田太郎' }

  beforeEach(() => {
    resetMocks()
    setOnline(true)
    lookupMock.mockResolvedValue(EMP_1)
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('★★ Vein Station 版 (timecard-vein): card_id を渡して測定を始める (打刻は測定と 1 対 1)', async () => {
    const [, app] = setup()

    emitEvent('TIMECARD', EVT)
    await settle()

    expect(startIcMock).toHaveBeenCalledWith('emp-1', '山田太郎', CARD, 'felica_idm')
    // 打刻は NormalMeasurement が測定の id 付きで書く。ここでは書かない
    expect(punchMock).not.toHaveBeenCalled()
    app.unmount()
  })

  it.each([
    ['CoreS3', 'cores3', { flavor: 'timecard-vein' }],
    ['LAN 版の打刻端末 (FLAVOR=timecard)', 'vein-station', { flavor: 'timecard' }],
  ] as const)('★★ %s: 測定だけ始め、画面は打刻を書かない (機体が送る)', async (_label, source, info) => {
    veinInfo.value = info
    const [, app] = setup()

    emitFrom(source, 'TIMECARD', EVT)
    await settle()

    expect(startIcMock).toHaveBeenCalledWith('emp-1', '山田太郎', null, 'felica_idm')
    expect(punchMock).not.toHaveBeenCalled()
    app.unmount()
  })

  it.each([
    ['FLAVOR が分からない Vein Station', 'vein-station', null],
    ['血圧測定台', 'bp-station', { flavor: 'timecard' }],
  ] as const)('★ %s: 画面が書く (消えた打刻は後から作れない)', async (_label, source, info) => {
    veinInfo.value = info
    const [, app] = setup()

    emitFrom(source, 'TIMECARD', EVT)
    await settle()

    expect(startIcMock).toHaveBeenCalledWith('emp-1', '山田太郎', CARD, 'felica_idm')
    app.unmount()
  })

  it('★★ 測定を始められない (測定中・IT点呼・別のタブ) → 打刻だけ書く (測定の id 無し)', async () => {
    startIcMock.mockResolvedValue(false)
    const [, app] = setup()

    emitEvent('TIMECARD', EVT)
    await settle()

    expect(punchMock).toHaveBeenCalledTimes(1)
    expect(punchMock).toHaveBeenCalledWith(CARD, null, 'felica_idm')
    app.unmount()
  })

  it('★ 機体が送る構成で測定を始められなくても、画面は打刻を書かない', async () => {
    startIcMock.mockResolvedValue(false)
    const [, app] = setup()

    emitFrom('cores3', 'TIMECARD', EVT)
    await settle()

    expect(punchMock).not.toHaveBeenCalled()
    app.unmount()
  })

  it.each([
    ['status 付き', () => httpError(403), 'http 403'],
    ['通信の失敗', () => new TypeError('Failed to fetch'), '通信の失敗'],
  ])('★ 打刻だけの書き込みが失敗 (%s) → 投げずに理由だけ warn (番号を含まない)', async (_label, makeError, reason) => {
    const w = captureWarn()
    startIcMock.mockResolvedValue(false)
    punchMock.mockRejectedValue(makeError())
    const [, app] = setup()

    emitEvent('TIMECARD', EVT)
    await settle()

    expect(w.text()).toContain(`打刻に失敗 (${reason})`)
    expect(w.text().toLowerCase()).not.toContain(CARD.toLowerCase())
    app.unmount()
  })

  it.each([404, 400])('★★ 持ち主が見つからない (%i) → 測定は始めず、打刻だけ書く', async (status) => {
    captureWarn()
    lookupMock.mockRejectedValue(httpError(status))
    const [, app] = setup()

    emitEvent('TIMECARD', EVT)
    await settle()

    expect(startIcMock).not.toHaveBeenCalled()
    expect(punchMock).toHaveBeenCalledWith(CARD, null, 'felica_idm')
    app.unmount()
  })

  it('★ 持ち主が見つからないカードでも、機体が送る構成なら画面は書かない', async () => {
    captureWarn()
    lookupMock.mockRejectedValue(httpError(404))
    const [, app] = setup()

    emitFrom('cores3', 'TIMECARD', EVT)
    await settle()

    expect(punchMock).not.toHaveBeenCalled()
    app.unmount()
  })

  it('★ 照会に失敗し手元の写しでも引けない → 打刻だけ書く', async () => {
    captureWarn()
    lookupMock.mockRejectedValue(httpError(500))
    resolveMock.mockReturnValue(null)
    const [, app] = setup()

    emitEvent('TIMECARD', EVT)
    await settle()

    expect(startIcMock).not.toHaveBeenCalled()
    expect(punchMock).toHaveBeenCalledWith(CARD, null, 'felica_idm')
    app.unmount()
  })

  it('★ 手元の写しで社員は引けたが氏名が無い → 打刻だけ書く', async () => {
    captureWarn()
    lookupMock.mockRejectedValue(httpError(500))
    resolveMock.mockReturnValue('emp-unknown')
    const [, app] = setup()

    emitEvent('TIMECARD', EVT)
    await settle()

    expect(startIcMock).not.toHaveBeenCalled()
    expect(punchMock).toHaveBeenCalledWith(CARD, null, 'felica_idm')
    app.unmount()
  })
})

// オンライン = まずサーバーに持ち主を照会する (Refs ippoan/alc-app#387)。
// リロードの直後は手元の写しが揃っておらず、直後のタッチが引けなかった。
describe('useHubTimecardPunch (カードの登録中は止める)', () => {
  beforeEach(() => {
    resetMocks()
    setOnline(true)
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('★ paused のあいだは照会も打刻も測定もせず、下りたら受ける', async () => {
    let paused = true
    lookupMock.mockResolvedValue({ id: 'emp-1', name: '山田太郎' })
    const [, app] = withSetup(() => useHubTimecardPunch(resolveName, startIcMock, phoneScreen, () => paused))
    emitEvent('TIMECARD', ['card_id=0A1B2C3D4E5F6071', 'card_kind=felica_idm'])
    await settle()
    expect(lookupMock).not.toHaveBeenCalled()
    expect(punchMock).not.toHaveBeenCalled()
    expect(startIcMock).not.toHaveBeenCalled()

    // かざした携帯も同じ
    phoneOn.enabled = true
    emitEvent('PHONE', ['0'.repeat(50)])
    await settle()
    expect(phoneScreen.onRead).not.toHaveBeenCalled()
    expect(phoneScreen.notice).not.toHaveBeenCalled()
    phoneOn.enabled = false

    paused = false
    emitEvent('TIMECARD', ['card_id=0A1B2C3D4E5F6071', 'card_kind=felica_idm'])
    await settle()
    expect(lookupMock).toHaveBeenCalledTimes(1)
    app.unmount()
  })
})

describe('useHubTimecardPunch (オンライン: まずサーバーに照会する)', () => {
  const CARD = '0A1B2C3D4E5F6071'
  const EVT = [`card_id=${CARD}`, 'card_kind=felica_idm']
  const EMP_1 = { id: 'emp-1', name: '山田太郎' }
  const EMP_2 = { id: 'emp-2', name: '佐藤花子' }

  beforeEach(() => {
    resetMocks()
    setOnline(true)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  /** console の全部の口をまとめて捕まえる (漏れの検査用) */
  function captureConsole() {
    const spies = (['warn', 'log', 'info', 'error', 'debug'] as const)
      .map(m => vi.spyOn(console, m).mockImplementation(() => {}))
    return {
      warn: spies[0]!,
      text: () => spies.flatMap(sp => sp.mock.calls.map(c => c.map(String).join(' '))).join('\n'),
    }
  }

  function expectNoLeak(text: string) {
    expect(text.toLowerCase()).not.toContain(CARD.toLowerCase())
    expect(text).not.toContain('emp-1')
    expect(text).not.toContain('山田太郎')
  }

  // --- 200 ---

  it('★★ 200 → 応答の社員で測定を始める (手元の台帳も社員の一覧も空でよい)', async () => {
    const c = captureConsole()
    resolveMock.mockReturnValue(null)
    lookupMock.mockResolvedValue(EMP_1)
    const [, app] = setup(() => null)

    emitEvent('TIMECARD', EVT)
    // 応答が返るまでは始めない
    expect(startIcMock).not.toHaveBeenCalled()
    await settle()

    expect(startIcMock).toHaveBeenCalledWith('emp-1', '山田太郎', CARD, 'felica_idm')
    // 番号は照会の引数にだけ渡る。口はキオスクの既定 (`'default'`)
    expect(lookupMock).toHaveBeenCalledTimes(1)
    expect(lookupMock).toHaveBeenCalledWith(CARD, 'default')
    // 手元の台帳は引かない
    expect(resolveMock).not.toHaveBeenCalled()
    expect(c.warn).not.toHaveBeenCalled()
    expectNoLeak(c.text())
    app.unmount()
  })

  // --- 404・400 ---

  it.each([404, 400])('★★ %i → 測定を始めない (手元の写しに在っても) + 警告 1 行', async (status) => {
    const c = captureConsole()
    // 手元の写しでは引ける状態
    resolveMock.mockReturnValue('emp-1')
    lookupMock.mockRejectedValue(httpError(status))
    const [, app] = setup()

    emitEvent('TIMECARD', EVT)
    await settle()

    expect(startIcMock).not.toHaveBeenCalled()
    expect(resolveMock).not.toHaveBeenCalled()
    expect(c.warn).toHaveBeenCalledTimes(1)
    expect(c.text()).toContain('持ち主が見つからないカード')
    expectNoLeak(c.text())
    app.unmount()
  })

  // --- それ以外の失敗 → 手元の写し ---

  it.each([
    ['403', () => httpError(403), 'http 403'],
    ['500', () => httpError(500), 'http 500'],
    ['通信の失敗', () => new TypeError('Failed to fetch'), '通信の失敗'],
  ])('★ %s → 手元の写しで引いて測定を始める + 警告 1 行', async (_label, makeError, reason) => {
    const c = captureConsole()
    lookupMock.mockRejectedValue(makeError())
    const [, app] = setup()

    emitEvent('TIMECARD', EVT)
    await settle()

    expect(resolveMock).toHaveBeenCalledWith(CARD)
    expect(startIcMock).toHaveBeenCalledWith('emp-1', '山田太郎', CARD, 'felica_idm')
    expect(c.warn).toHaveBeenCalledTimes(1)
    expect(c.text()).toContain(`サーバーに照会できない (${reason}`)
    expectNoLeak(c.text())
    app.unmount()
  })

  // --- 管理者のトークンで送る経路の失敗 ---
  // `createAuthFetch` (`@ippoan/auth-client`) が投げる Error は `.status` を持たず、
  // message が `API エラー (<status>): <本文>` の形になるだけ (`errorLabel` は `initApi` が渡す)

  it.each([404, 400])('★★ 管理者の経路の %i (status なし・message だけ) → 測定を始めない (手元の写しに在っても)', async (status) => {
    const c = captureConsole()
    adminToken.value = 'admin-token'
    resolveMock.mockReturnValue('emp-1')
    lookupMock.mockRejectedValue(new Error(`API エラー (${status}): Not Found`))
    const [, app] = setup()

    emitEvent('TIMECARD', EVT)
    await settle()

    expect(startIcMock).not.toHaveBeenCalled()
    expect(resolveMock).not.toHaveBeenCalled()
    expect(c.warn).toHaveBeenCalledTimes(1)
    expect(c.text()).toContain('持ち主が見つからないカード')
    app.unmount()
  })

  it.each([
    ['500', () => new Error('API エラー (500): Internal Server Error'), 'http 500'],
    // 本文の中の `(404)` は拾わない (先頭の 1 個だけを status と読む)
    ['本文に (404) を含む 500', () => new Error('API エラー (500): not found (404): x'), 'http 500'],
    ['message から読めない Error', () => new Error('リクエストがタイムアウトしました'), '通信の失敗'],
    ['Error でない値', () => 'boom', '通信の失敗'],
    ['null', () => null, '通信の失敗'],
  ])('★ 管理者の経路の %s → 手元の写しで引く', async (_label, makeError, reason) => {
    const c = captureConsole()
    adminToken.value = 'admin-token'
    lookupMock.mockRejectedValue(makeError())
    const [, app] = setup()

    emitEvent('TIMECARD', EVT)
    await settle()

    expect(startIcMock).toHaveBeenCalledWith('emp-1', '山田太郎', CARD, 'felica_idm')
    expect(c.warn).toHaveBeenCalledTimes(1)
    expect(c.text()).toContain(`サーバーに照会できない (${reason}`)
    app.unmount()
  })

  it('照会が失敗し、手元の写しでも引けなければ測定を始めない (警告は理由ごとに 1 行)', async () => {
    const c = captureConsole()
    resolveMock.mockReturnValue(null)
    lookupMock.mockRejectedValue(httpError(403))
    const [, app] = setup()

    emitEvent('TIMECARD', EVT)
    await settle()

    expect(startIcMock).not.toHaveBeenCalled()
    expect(c.warn).toHaveBeenCalledTimes(2)
    expect(c.text()).toContain('サーバーに照会できない')
    expect(c.text()).toContain('手元の台帳で引けないカード')
    expectNoLeak(c.text())
    app.unmount()
  })

  // --- 端末の鍵 ---

  it('★★ 端末の鍵が無ければ照会しない (無認証の要求を増やさない) → 手元の写し', async () => {
    const c = captureConsole()
    getDeviceJwtMock.mockResolvedValue(null)
    const [, app] = setup()

    emitEvent('TIMECARD', EVT)
    await settle()

    expect(lookupMock).not.toHaveBeenCalled()
    expect(startIcMock).toHaveBeenCalledWith('emp-1', '山田太郎', CARD, 'felica_idm')
    expect(c.text()).toContain('端末の鍵が無い')
    app.unmount()
  })

  it('端末の鍵の値は警告・ログに出ない', async () => {
    const c = captureConsole()
    lookupMock.mockRejectedValue(httpError(403))
    const [, app] = setup()

    emitEvent('TIMECARD', EVT)
    await settle()

    expect(getDeviceJwtMock).toHaveBeenCalledTimes(1)
    expect(c.text()).not.toContain('device-jwt')
    app.unmount()
  })

  it('端末の鍵の取得が投げても手元の写しへ倒れる', async () => {
    captureConsole()
    getDeviceJwtMock.mockRejectedValue(new Error('serial closed'))
    const [, app] = setup()

    emitEvent('TIMECARD', EVT)
    await settle()

    expect(lookupMock).not.toHaveBeenCalled()
    expect(startIcMock).toHaveBeenCalledWith('emp-1', '山田太郎', CARD, 'felica_idm')
    app.unmount()
  })

  it('管理者がログインしている端末は、端末の鍵を待たずに照会する', async () => {
    adminToken.value = 'admin-token'
    lookupMock.mockResolvedValue(EMP_1)
    const [, app] = setup()

    emitEvent('TIMECARD', EVT)
    await settle()

    expect(getDeviceJwtMock).not.toHaveBeenCalled()
    expect(lookupMock).toHaveBeenCalledTimes(1)
    expect(startIcMock).toHaveBeenCalledWith('emp-1', '山田太郎', CARD, 'felica_idm')
    app.unmount()
  })

  // --- 6 秒の上限 ---

  it.each([
    ['200', (d: ReturnType<typeof deferred<typeof EMP_2>>) => d.resolve(EMP_2)],
    ['404', (d: ReturnType<typeof deferred<typeof EMP_2>>) => d.reject(httpError(404))],
  ])('★★ 6 秒で決着しなければ手元の写し。その後に遅れて届いた %s は何も変えない', async (_label, finish) => {
    vi.useFakeTimers()
    const c = captureConsole()
    const d = deferred<typeof EMP_2>()
    lookupMock.mockReturnValue(d.promise)
    const [, app] = setup()

    emitEvent('TIMECARD', EVT)
    await vi.advanceTimersByTimeAsync(5_999)
    expect(startIcMock).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)

    expect(startIcMock).toHaveBeenCalledWith('emp-1', '山田太郎', CARD, 'felica_idm')
    expect(c.text()).toContain('上限切れ')

    finish(d)
    await vi.advanceTimersByTimeAsync(0)

    expect(startIcMock).toHaveBeenCalledTimes(1)
    expect(punchMock).not.toHaveBeenCalled()
    expect(c.warn).toHaveBeenCalledTimes(1)
    app.unmount()
  })

  it('★★ 端末の鍵の取得待ちも 6 秒の上限に含む。上限の後に遅れて取れた鍵では照会しない', async () => {
    vi.useFakeTimers()
    captureConsole()
    const key = deferred<string | null>()
    getDeviceJwtMock.mockReturnValue(key.promise)
    const [, app] = setup()

    emitEvent('TIMECARD', EVT)
    await vi.advanceTimersByTimeAsync(6_000)

    expect(lookupMock).not.toHaveBeenCalled()
    expect(startIcMock).toHaveBeenCalledTimes(1)

    key.resolve('device-jwt')
    await vi.advanceTimersByTimeAsync(0)

    expect(lookupMock).not.toHaveBeenCalled()
    expect(startIcMock).toHaveBeenCalledTimes(1)
    app.unmount()
  })

  it('★ 鍵待ちのあいだに新しい読み取りが来たら、前の読み取りのぶんは照会しない', async () => {
    const key = deferred<string | null>()
    getDeviceJwtMock.mockReturnValue(key.promise)
    lookupMock.mockResolvedValue(EMP_1)
    const [, app] = setup()

    emitEvent('TIMECARD', EVT)
    emitEvent('TIMECARD', EVT)
    key.resolve('device-jwt')
    await settle()

    // 2 回の読み取りのうち、照会して測定を始めるのは新しいほうの 1 回だけ
    expect(lookupMock).toHaveBeenCalledTimes(1)
    expect(startIcMock).toHaveBeenCalledTimes(1)
    app.unmount()
  })

  // --- 古い結果を捨てる ---

  it('★★ 連続タッチ: 2 回目の読み取りの後に届いた 1 回目の応答は捨てる', async () => {
    const first = deferred<typeof EMP_1>()
    const second = deferred<typeof EMP_2>()
    lookupMock.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const [, app] = setup()

    emitEvent('TIMECARD', EVT)
    // 1 回目の照会が飛んでから、2 回目の読み取りが来る
    await settle()
    emitEvent('TIMECARD', ['card_id=FFFF000011112222', 'card_kind=nfca_uid'])
    second.resolve(EMP_2)
    await settle()
    expect(startIcMock).toHaveBeenCalledWith('emp-2', '佐藤花子', 'FFFF000011112222', 'nfca_uid')

    first.resolve(EMP_1)
    await settle()

    expect(startIcMock).toHaveBeenCalledTimes(1)
    app.unmount()
  })

  it('★ オフラインの読み取りが挟まっても、前の照会の応答は捨てる', async () => {
    const first = deferred<typeof EMP_2>()
    lookupMock.mockReturnValue(first.promise)
    const [, app] = setup()

    emitEvent('TIMECARD', EVT)
    await settle()
    expect(lookupMock).toHaveBeenCalledTimes(1)
    expect(readReloadContext().blocked).toBe(1)
    setOnline(false)
    emitEvent('TIMECARD', EVT)
    expect(startIcMock).toHaveBeenCalledWith('emp-1', '山田太郎', CARD, 'felica_idm')
    // 世代が替わり、新しい読み取りは照会しない → 申告を下ろす
    expect(readReloadContext().blocked).toBe(0)

    first.resolve(EMP_2)
    await settle()

    expect(startIcMock).toHaveBeenCalledTimes(1)
    app.unmount()
  })

  it('★ unmount の後に届いた応答は何も変えない', async () => {
    const c = captureConsole()
    const d = deferred<typeof EMP_1>()
    lookupMock.mockReturnValue(d.promise)
    const [, app] = setup()

    emitEvent('TIMECARD', EVT)
    app.unmount()
    d.resolve(EMP_1)
    await settle()

    expect(startIcMock).not.toHaveBeenCalled()
    expect(punchMock).not.toHaveBeenCalled()
    expect(c.warn).not.toHaveBeenCalled()
  })

  it('unmount の後に上限が来ても、手元の写しで引かない', async () => {
    vi.useFakeTimers()
    const c = captureConsole()
    lookupMock.mockReturnValue(new Promise(() => {}))
    const [, app] = setup()

    emitEvent('TIMECARD', EVT)
    app.unmount()
    await vi.advanceTimersByTimeAsync(6_000)

    expect(startIcMock).not.toHaveBeenCalled()
    expect(resolveMock).not.toHaveBeenCalled()
    expect(c.warn).not.toHaveBeenCalled()
  })

  // --- 照会の応答待ちのあいだは、待機中の自動リロードを止める ---
  // 待つあいだに画面がリロードされると、この機体で読んだ回を失う

  it.each([
    ['200', () => lookupMock.mockResolvedValue(EMP_1)],
    ['404', () => lookupMock.mockRejectedValue(httpError(404))],
    ['失敗 (500)', () => lookupMock.mockRejectedValue(httpError(500))],
    ['端末の鍵が無い', () => getDeviceJwtMock.mockResolvedValue(null)],
  ])('★★ 照会中はリロードを止める申告が 1、%s で決着したら 0', async (_label, arrange) => {
    captureConsole()
    arrange()
    const [, app] = setup()
    expect(readReloadContext().blocked).toBe(0)

    emitEvent('TIMECARD', EVT)
    expect(readReloadContext().blocked).toBe(1)
    await settle()

    expect(readReloadContext().blocked).toBe(0)
    app.unmount()
  })

  it('★ 6 秒の上限で決着したら申告を下ろす', async () => {
    vi.useFakeTimers()
    captureConsole()
    lookupMock.mockReturnValue(new Promise(() => {}))
    const [, app] = setup()

    emitEvent('TIMECARD', EVT)
    await vi.advanceTimersByTimeAsync(5_999)
    expect(readReloadContext().blocked).toBe(1)
    await vi.advanceTimersByTimeAsync(1)

    expect(readReloadContext().blocked).toBe(0)
    app.unmount()
  })

  it('★ 世代が替わっても (連続タッチ)、新しい照会が決着するまで申告は 1 のまま', async () => {
    const first = deferred<typeof EMP_1>()
    const second = deferred<typeof EMP_2>()
    lookupMock.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const [, app] = setup()

    emitEvent('TIMECARD', EVT)
    await settle()
    emitEvent('TIMECARD', EVT)
    // 1 回目の応答が届いても、2 回目がまだ待っている
    first.resolve(EMP_1)
    await settle()
    expect(readReloadContext().blocked).toBe(1)

    second.resolve(EMP_2)
    await settle()
    expect(readReloadContext().blocked).toBe(0)
    app.unmount()
  })

  it('★ 照会中に unmount したら申告は残らない', async () => {
    lookupMock.mockReturnValue(new Promise(() => {}))
    const [, app] = setup()

    emitEvent('TIMECARD', EVT)
    expect(readReloadContext().blocked).toBe(1)
    app.unmount()

    expect(readReloadContext().blocked).toBe(0)
  })
})

// 携帯をかざして点呼 (Refs ippoan/alc-app#1250)。携帯の中の Suica も前後して読める
describe('useHubTimecardPunch (携帯をかざして点呼)', () => {
  const HEX = '0011223344556677' + '5a' + '01020304' + '1a664f74fa377b48d065d762'
  const PERSON = { employee_id: 'emp-1', name: '山田太郎', nfc_id: 'LICENSE-1', handle: 'h1' }
  const found = { index: 0, ...PERSON }
  const started = { punch: vi.fn(async () => {}), abort: vi.fn() }
  let app: ReturnType<typeof setup>[1]
  let hub: ReturnType<typeof setup>[0]
  let w: ReturnType<typeof captureWarn>
  const phoneRead = () => emitEvent('PHONE', [HEX])
  const card = (id: string) => emitEvent('TIMECARD', [`card_id=${id}`, 'card_kind=felica_idm'])
  /** 時計を進める。ハッシュの計算 (実時間) も流す */
  const wait = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms)
    for (let i = 0; i < 5; i++) {
      await crypto.subtle.digest('SHA-256', new Uint8Array(1))
      await new Promise<void>(r => setImmediate(r))
    }
    await vi.advanceTimersByTimeAsync(0)
  }
  /** サーバーが携帯の中のカードとして覚えている番号 */
  const known = new Set<string>()
  /** 携帯の中のカードとして、この PC もサーバーも覚えてある (別々の 2 回、一緒に読めた) */
  const learn = async (id: string) => {
    known.add(id)
    for (let i = 0; i < 2; i++) await rememberPhoneCard(id, Date.now())
  }
  const ANSWER = { value: '0011223344556677', status: 0x5A, nonce: '01020304', mac: '1a664f74fa377b48d065d762' }
  /** 台帳: カードの番号 → 社員。無ければ 404 */
  const ledger = (owners: Record<string, string>) => lookupMock.mockImplementation(async (id: string) => {
    if (!owners[id] && known.has(id)) throw new Error('API エラー (404): {"phone_card":true}')
    if (!owners[id]) throw httpError(404)
    return { id: owners[id], name: NAMES[owners[id]] }
  })

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    resetMocks()
    setOnline(true)
    w = captureWarn()
    phoneOn.enabled = true
    adminToken.value = 'admin'
    started.punch.mockClear()
    started.abort.mockClear()
    phoneScreen.start.mockResolvedValue(started)
    verifyMock.mockResolvedValue([found])
    known.clear()
    ledger({})
    ;[hub, app] = setup()
  })
  afterEach(() => {
    app.unmount()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('★ 携帯だけ: 検算が通ったらすぐ始め、カードを見きわめた 2 秒後に打刻する。それまでリロードを止める', async () => {
    phoneRead()
    expect(readReloadContext().blocked).toBe(1)
    await wait(0)
    expect(verifyMock.mock.calls).toEqual([[[{ value: '0011223344556677', status: 0x5A, nonce: '01020304', mac: '1a664f74fa377b48d065d762' }]]])
    expect(phoneScreen.start.mock.calls).toEqual([[found]])
    expect(started.punch).not.toHaveBeenCalled()
    await wait(1999)
    expect(readReloadContext().blocked).toBe(1)
    expect(started.punch).not.toHaveBeenCalled()
    await wait(1)
    expect(started.punch.mock.calls).toEqual([[null]])
    expect(readReloadContext().blocked).toBe(0)
    expect(startIcMock).not.toHaveBeenCalled()
    expect(punchMock).not.toHaveBeenCalled()
  })

  it('★ 携帯の後の Suica は無視して携帯の人で始め、その Suica を覚える。置いたまま何度届いても照会は 1 回', async () => {
    const reply = deferred<unknown[]>()
    verifyMock.mockReturnValue(reply.promise)
    phoneRead()
    card('SUICA')
    card('SUICA')
    await wait(100)
    reply.resolve([found])
    await wait(100)
    expect(phoneScreen.start).toHaveBeenCalledTimes(1)
    await wait(2000)
    expect(lookupMock).toHaveBeenCalledTimes(1)
    expect(startIcMock).not.toHaveBeenCalled()
    expect(started.punch.mock.calls).toEqual([[null]])
    // 1 回目から、未登録のカードの打刻は残さない (誰の打刻かは携帯で分かっている)
    expect(punchMock).not.toHaveBeenCalled()
    expect(await isPhoneCard('SUICA', Date.now())).toBe(false)
    // 別の回にもう一度一緒に読めたら覚える (それだけが読めた回にも見分けられる)
    verifyMock.mockResolvedValue([found])
    phoneRead()
    card('SUICA')
    await wait(2000)
    expect(punchMock).not.toHaveBeenCalled()
    expect(await isPhoneCard('SUICA', Date.now())).toBe(true)
    // 2 回目に、その携帯の中のカードとしてサーバーにも覚えさせる
    expect(verifyMock.mock.calls.filter(c => c.length > 1)).toEqual([[[ANSWER], 'SUICA']])
    // サーバーが覚えた後は、もう送らない
    known.add('SUICA')
    phoneRead()
    card('SUICA')
    await wait(2000)
    expect(verifyMock.mock.calls.filter(c => c.length > 1)).toHaveLength(1)
  })

  it('★ サーバーが覚えている携帯の中のカードだけが読めたら、どの端末でも打刻せずに案内する', async () => {
    known.add('SUICA')
    card('SUICA')
    await wait(0)
    phoneOn.enabled = false
    card('SUICA')
    await wait(0)
    expect(phoneScreen.notice.mock.calls).toEqual([[PHONE_NFC_AGAIN_MESSAGE], [PHONE_CARD_ONLY_MESSAGE]])
    // 照会の間に次のカードが来た回は、案内を出さない
    card('SUICA')
    card('SUICA')
    await wait(0)
    expect(phoneScreen.notice).toHaveBeenCalledTimes(3)
    expect(punchMock).not.toHaveBeenCalled()
    expect(startIcMock).not.toHaveBeenCalled()
  })

  it('★ 携帯の登録を消した後は、覚えていた Suica も普通のカードに戻る', async () => {
    await learn('SUICA')
    known.clear()
    card('SUICA')
    await wait(0)
    expect(phoneScreen.notice).not.toHaveBeenCalled()
    expect(punchMock.mock.calls).toEqual([['SUICA', null, 'felica_idm']])
    expect(await isPhoneCard('SUICA', Date.now())).toBe(false)
  })

  it('サーバーに覚えさせられなくても、打刻と測定は変わらない', async () => {
    await rememberPhoneCard('SUICA', Date.now())
    verifyMock.mockResolvedValueOnce([found]).mockRejectedValueOnce(httpError(500))
    phoneRead()
    card('SUICA')
    await wait(2000)
    expect(started.punch.mock.calls).toEqual([[null]])
    expect(punchMock).not.toHaveBeenCalled()
    expect(w.text()).not.toContain('SUICA')
  })

  it('★ Suica が携帯の答えより先に届いた回も、一緒に読めたものとして覚える', async () => {
    lookupMock.mockReturnValue(new Promise(() => {}))
    card('SUICA')
    await wait(100)
    phoneRead()
    await wait(0)
    expect(phoneScreen.start).toHaveBeenCalledTimes(1)
    // 照会の上限 (6 秒) で決着しない間は、見きわめを待つ
    await wait(2000)
    expect(started.punch).not.toHaveBeenCalled()
    await wait(4000)
    expect(started.punch).toHaveBeenCalledTimes(1)
    expect(punchMock).not.toHaveBeenCalled()

    ledger({})
    card('SUICA-2')
    await wait(0)
    expect(punchMock).toHaveBeenCalledTimes(1)
    phoneRead()
    await wait(2000)
    // もう書いた打刻は、見きわめの後にもう一度書かない
    expect(punchMock).toHaveBeenCalledTimes(1)
    card('SUICA-2')
    phoneRead()
    await wait(2000)
    expect(punchMock).toHaveBeenCalledTimes(1)
    expect(await isPhoneCard('SUICA-2', Date.now())).toBe(true)
  })

  it('★ Suica だけは今までどおり (登録済みなら測定、未登録なら打刻だけ)', async () => {
    ledger({ CARD: 'emp-2' })
    card('CARD')
    await wait(0)
    expect(startIcMock.mock.calls).toEqual([['emp-2', '佐藤花子', 'CARD', 'felica_idm']])
    card('SUICA')
    await wait(0)
    expect(punchMock.mock.calls).toEqual([['SUICA', null, 'felica_idm']])
    expect(phoneScreen.start).not.toHaveBeenCalled()
    expect(phoneScreen.notice).not.toHaveBeenCalled()
  })

  it.each([
    ['通らない', () => verifyMock.mockResolvedValue([]), 0],
    ['通信できない', () => verifyMock.mockRejectedValue(new Error('x')), 0],
  ])('★ 検算が%sとき: 預かったカードで今までどおり始める', async (_n, prepare, ms) => {
    prepare()
    ledger({ CARD: 'emp-2' })
    phoneRead()
    card('CARD')
    await wait(ms)
    expect(startIcMock.mock.calls).toEqual([['emp-2', '佐藤花子', 'CARD', 'felica_idm']])
    expect(phoneScreen.start).not.toHaveBeenCalled()
    expect(readReloadContext().blocked).toBe(0)
  })

  it('★ 検算が落ちてカードも無ければ、もう一度かざすよう案内する', async () => {
    verifyMock.mockResolvedValue([])
    phoneRead()
    await wait(0)
    expect(phoneScreen.notice.mock.calls).toEqual([[PHONE_NFC_FAILED_MESSAGE]])
    expect(readReloadContext().blocked).toBe(0)
  })

  it('★ 2 秒を過ぎた返事では始めない。検算中に来た次の人のカードは、その人で始まる', async () => {
    const reply = deferred<unknown[]>()
    verifyMock.mockReturnValue(reply.promise)
    ledger({ CARD: 'emp-2' })
    phoneRead()
    await wait(500)
    card('CARD')
    await wait(1499)
    expect(startIcMock).not.toHaveBeenCalled()
    await wait(1)
    expect(startIcMock.mock.calls).toEqual([['emp-2', '佐藤花子', 'CARD', 'felica_idm']])
    reply.resolve([found])
    await wait(3000)
    expect(phoneScreen.start).not.toHaveBeenCalled()
  })

  it('★ 預かったカードの照会が遅く、読んでから 3 秒を過ぎたら、始めずに打刻だけ書く', async () => {
    const slow = deferred<unknown>()
    lookupMock.mockReturnValue(slow.promise)
    verifyMock.mockReturnValue(new Promise(() => {}))
    phoneRead()
    card('CARD')
    await wait(3001)
    slow.resolve({ id: 'emp-2', name: '佐藤花子' })
    await wait(0)
    expect(startIcMock).not.toHaveBeenCalled()
    expect(punchMock.mock.calls).toEqual([['CARD', null, 'felica_idm']])
  })

  it('★ 検算が落ちた後、預かったカードの照会中に別の入口が始まったら、打刻だけ書く', async () => {
    const slow = deferred<unknown>()
    lookupMock.mockReturnValue(slow.promise)
    verifyMock.mockResolvedValue([])
    phoneRead()
    card('CARD')
    await wait(0)
    hub.supersede()
    slow.resolve({ id: 'emp-2', name: '佐藤花子' })
    await wait(0)
    expect(startIcMock).not.toHaveBeenCalled()
    expect(punchMock.mock.calls).toEqual([['CARD', null, 'felica_idm']])
  })

  it('★ 検算の前に別の人の登録済みカードと分かっていれば、始めずに案内する', async () => {
    const reply = deferred<unknown[]>()
    verifyMock.mockReturnValue(reply.promise)
    ledger({ CARD: 'emp-2' })
    phoneRead()
    card('CARD')
    await wait(100)
    reply.resolve([found])
    await wait(0)
    expect(phoneScreen.start).not.toHaveBeenCalled()
    expect(phoneScreen.notice.mock.calls).toEqual([[PHONE_NFC_MISMATCH_MESSAGE]])
    await wait(3000)
    expect(punchMock).not.toHaveBeenCalled()
    expect(readReloadContext().blocked).toBe(0)
    // すぐかざし直せば始まる (前のカードを引きずらない)
    phoneRead()
    await wait(0)
    expect(phoneScreen.start).toHaveBeenCalledTimes(1)
  })

  it('★ 始めた後 2 秒以内に別の人の登録済みカードが来たら取り消す。一緒の未登録カードも覚えない', async () => {
    ledger({ CARD: 'emp-2' })
    phoneRead()
    await wait(1000)
    card('SUICA')
    await wait(500)
    expect(started.abort).not.toHaveBeenCalled()
    card('CARD')
    await wait(0)
    expect(started.abort.mock.calls).toEqual([[PHONE_NFC_MISMATCH_MESSAGE]])
    await wait(3000)
    expect(started.punch).not.toHaveBeenCalled()
    expect(startIcMock).not.toHaveBeenCalled()
    expect(await isPhoneCard('SUICA', Date.now())).toBe(false)
  })

  it('★ 2 秒を過ぎてから来たカードは、今までどおりの別の読み取り', async () => {
    ledger({ CARD: 'emp-2' })
    phoneRead()
    await wait(2000)
    card('CARD')
    await wait(0)
    expect(started.abort).not.toHaveBeenCalled()
    expect(startIcMock).toHaveBeenCalledTimes(1)
  })

  it('★ 照会できないカードなら、携帯の人で進む (覚えもしない)', async () => {
    lookupMock.mockRejectedValue(httpError(503))
    phoneRead()
    card('CARD')
    await wait(2000)
    expect(started.abort).not.toHaveBeenCalled()
    expect(started.punch.mock.calls).toEqual([[null]])
    expect(await isPhoneCard('CARD', Date.now())).toBe(false)
  })

  describe('照会できないまま測定を続けた回のカード', () => {
    /** 手元の写し: カードの番号 → 社員 */
    const local = (owners: Record<string, string>) => resolveMock.mockImplementation(id => owners[id] ?? null)
    beforeEach(() => { lookupMock.mockRejectedValue(httpError(503)) })

    it('★ 別の人・写しに無いカードは打刻だけ残し、測定は止めない。本人のカードと覚えた Suica は書かない (新しくも覚えない)', async () => {
      await learn('SUICA')
      local({ OWN: 'emp-1', OTHER: 'emp-2' })
      phoneRead()
      for (const id of ['OWN', 'OTHER', 'UNKNOWN', 'SUICA']) card(id)
      await wait(2000)
      expect(started.punch.mock.calls).toEqual([[null]])
      expect(started.abort).not.toHaveBeenCalled()
      expect(punchMock.mock.calls.map(c => c[0])).toEqual(['OTHER', 'UNKNOWN'])
      expect(readReloadContext().blocked).toBe(0)
      phoneRead()
      card('UNKNOWN')
      await wait(2000)
      expect(await isPhoneCard('UNKNOWN', Date.now())).toBe(false)
    })

    it('★ 先に届いて打刻まで済んだカードは、もう書かない', async () => {
      local({})
      card('UNKNOWN')
      await wait(0)
      expect(punchMock).toHaveBeenCalledTimes(1)
      phoneRead()
      await wait(2000)
      expect(started.punch).toHaveBeenCalledTimes(1)
      expect(punchMock).toHaveBeenCalledTimes(1)
    })

    it('★ 始められなかった回は、本人のカードの打刻を 1 件だけ残す', async () => {
      phoneScreen.start.mockResolvedValue(null)
      local({ OWN: 'emp-1', OWN2: 'emp-1' })
      phoneRead()
      card('OWN')
      card('OWN2')
      await wait(2000)
      expect(punchMock.mock.calls).toEqual([['OWN', null, 'felica_idm']])
    })

    it('★ 始められず、登録済みと分かった本人のカードで打刻した回は、照会できない本人のカードを書かない', async () => {
      phoneScreen.start.mockResolvedValue(null)
      local({ OWN2: 'emp-1' })
      lookupMock.mockImplementation(async (id: string) => {
        if (id === 'OWN') return { id: 'emp-1', name: '山田太郎' }
        throw httpError(503)
      })
      phoneRead()
      card('OWN2')
      card('OWN')
      await wait(2000)
      expect(punchMock.mock.calls).toEqual([['OWN', null, 'felica_idm']])
    })

    it('★ 結果がまだ無いまま画面を離れたら、遅れて届く照会を待たずに決める', async () => {
      await learn('SUICA')
      local({ OWN: 'emp-1', OTHER: 'emp-2' })
      const slow = deferred<unknown>()
      lookupMock.mockReturnValue(slow.promise)
      phoneRead()
      await wait(0)
      for (const id of ['OWN', 'OTHER', 'UNKNOWN', 'SUICA']) card(id)
      const punching = deferred<void>()
      started.punch.mockReturnValueOnce(punching.promise)
      app.unmount()
      await wait(0)
      expect(started.punch.mock.calls).toEqual([[null]])
      // 本人の打刻を待つ間に遅れて届いても、決め方は変わらない
      slow.resolve({ id: 'emp-2', name: '佐藤花子' })
      await wait(0)
      punching.resolve()
      await wait(0)
      expect(punchMock.mock.calls.map(c => c[0])).toEqual(['OTHER', 'UNKNOWN'])
      await wait(0)
      expect(punchMock).toHaveBeenCalledTimes(2)
      expect(startIcMock).not.toHaveBeenCalled()
    })
  })

  it('★ 同じ人の登録済みカードなら、それで打刻する。機体が自分で送る構成では書かない', async () => {
    ledger({ CARD: 'emp-1' })
    phoneRead()
    card('CARD')
    await wait(2000)
    expect(started.punch.mock.calls).toEqual([[{ cardId: 'CARD', cardKind: 'felica_idm', deviceSends: false }]])
    started.punch.mockClear()
    veinInfo.value = { flavor: 'timecard' }
    phoneRead()
    card('CARD')
    await wait(2000)
    expect(started.punch).not.toHaveBeenCalled()
    expect(punchMock).not.toHaveBeenCalled()
  })

  it('★ 始められなかった (「始めますか」に応じなかった) 回: 同じ人のカードが在れば打刻だけ残す', async () => {
    phoneScreen.start.mockResolvedValue(null)
    phoneRead()
    await wait(2000)
    expect(punchMock).not.toHaveBeenCalled()
    ledger({ CARD: 'emp-1' })
    phoneRead()
    card('CARD')
    await wait(2000)
    expect(punchMock.mock.calls).toEqual([['CARD', null, 'felica_idm']])
    expect(readReloadContext().blocked).toBe(0)
  })

  it('★ 覚えた Suica だけなら、打刻せずに案内する。登録済みになっていれば今までどおり', async () => {
    await learn('SUICA')
    card('SUICA')
    await wait(0)
    expect(phoneScreen.notice.mock.calls).toEqual([[PHONE_NFC_AGAIN_MESSAGE]])
    expect(punchMock).not.toHaveBeenCalled()
    expect(startIcMock).not.toHaveBeenCalled()
    // 必ず台帳を先に見る
    ledger({ SUICA: 'emp-2' })
    card('SUICA')
    await wait(0)
    expect(startIcMock).toHaveBeenCalledTimes(1)
  })

  it('★ サーバーに照会できないとき: 手元の写しが新しければ覚えた Suica と見る。古ければ登録済みかもしれないので打刻する', async () => {
    await learn('SUICA')
    lookupMock.mockRejectedValue(httpError(503))
    resolveMock.mockReturnValue(null)
    card('SUICA')
    await wait(0)
    expect(phoneScreen.notice).toHaveBeenCalledTimes(1)
    expect(punchMock).not.toHaveBeenCalled()
    isFreshMock.mockReturnValue(false)
    card('SUICA')
    await wait(0)
    expect(phoneScreen.notice).toHaveBeenCalledTimes(1)
    expect(punchMock).toHaveBeenCalledTimes(1)
  })

  it('★ 次の携帯が来たら、前の携帯の返事では始めない', async () => {
    const first = deferred<unknown[]>()
    verifyMock.mockReturnValueOnce(first.promise)
    phoneRead()
    await wait(100)
    phoneRead()
    first.resolve([{ ...found, employee_id: 'emp-2' }])
    await wait(0)
    expect(phoneScreen.start.mock.calls).toEqual([[found]])
  })

  it('★ 別の入口が始まったら、検算中の携帯では始めない。照会中のカードは打刻だけ書く (覚えた Suica なら何もしない)', async () => {
    phoneRead()
    hub.supersede()
    await wait(3000)
    expect(phoneScreen.start).not.toHaveBeenCalled()
    expect(readReloadContext().blocked).toBe(0)

    ledger({ CARD: 'emp-2' })
    card('CARD')
    hub.supersede()
    await wait(0)
    expect(startIcMock).not.toHaveBeenCalled()
    expect(punchMock.mock.calls).toEqual([['CARD', null, 'felica_idm']])

    await learn('SUICA')
    card('SUICA')
    hub.supersede()
    // 打刻だけになったカードは、次の携帯と一緒に読めたものとはみなさない
    phoneRead()
    await wait(2000)
    expect(phoneScreen.notice).not.toHaveBeenCalled()
    expect(punchMock).toHaveBeenCalledTimes(1)
    expect(started.punch.mock.calls).toEqual([[null]])
  })

  // 免許証・手入力・BLE の「携帯で点呼」は、どれも `supersede` で届く (NormalMeasurement.phoneNfc.test.ts)
  it.each([
    ['別の入口 (免許証・手入力・BLE)', () => hub.supersede()],
    ['次の携帯', () => phoneRead()],
    ['画面を離れた', () => app.unmount()],
  ])('★ 検算中に割り込み (%s): 後から・先に届いたカードの打刻を 1 件ずつ残す。測定は始めず、覚えた Suica は書かない', async (_n, interrupt) => {
    await learn('SUICA')
    ledger({ BEFORE: 'emp-2', AFTER: 'emp-2' })
    const slow = deferred<void>()
    const reply = lookupMock.getMockImplementation()!
    lookupMock.mockImplementation(async (id: string) => {
      await slow.promise
      return reply(id)
    })
    verifyMock.mockReturnValue(new Promise(() => {}))
    card('BEFORE')
    phoneRead()
    card('AFTER')
    card('SUICA')
    card('UNKNOWN')
    await wait(100)
    interrupt()
    slow.resolve()
    await wait(0)
    expect(startIcMock).not.toHaveBeenCalled()
    expect(punchMock.mock.calls.map(c => c[0]).sort()).toEqual(['AFTER', 'BEFORE', 'UNKNOWN'])
    await wait(3000)
    expect(punchMock).toHaveBeenCalledTimes(3)
  })

  it('★ 照会が遅いカードの後、3 秒を過ぎて次の携帯が来ても、カードの打刻は残す', async () => {
    const slow = deferred<unknown>()
    lookupMock.mockReturnValue(slow.promise)
    card('CARD')
    await wait(3500)
    phoneRead()
    slow.resolve({ id: 'emp-2', name: '佐藤花子' })
    await wait(0)
    expect(startIcMock).not.toHaveBeenCalled()
    expect(punchMock.mock.calls).toEqual([['CARD', null, 'felica_idm']])
  })

  it('★ 2 枚預かって検算が落ちたら、新しい 1 枚で始め、もう 1 枚は打刻だけ書く', async () => {
    verifyMock.mockResolvedValue([])
    ledger({ A: 'emp-1', B: 'emp-2' })
    phoneRead()
    card('A')
    card('B')
    await wait(0)
    expect(startIcMock.mock.calls).toEqual([['emp-2', '佐藤花子', 'B', 'felica_idm']])
    expect(punchMock.mock.calls).toEqual([['A', null, 'felica_idm']])
  })

  it('★ 先に届いた Suica の照会中に検算が落ち、別の入口が始まっても、打刻は 1 件', async () => {
    const slow = deferred<unknown>()
    lookupMock.mockReturnValue(slow.promise)
    verifyMock.mockResolvedValue([])
    card('CARD')
    phoneRead()
    await wait(0)
    hub.supersede()
    slow.resolve({ id: 'emp-2', name: '佐藤花子' })
    await wait(0)
    expect(startIcMock).not.toHaveBeenCalled()
    expect(punchMock).toHaveBeenCalledTimes(1)
  })

  it('★ 検算が通った後は、別の入口が始まっても打刻を捨てない', async () => {
    phoneRead()
    await wait(0)
    hub.supersede()
    await wait(2000)
    expect(started.punch).toHaveBeenCalledTimes(1)
  })

  it('★ 画面を離れたら、始めた回の打刻は待たずに書く。検算中の回は捨てる', async () => {
    lookupMock.mockReturnValue(new Promise(() => {}))
    phoneRead()
    await wait(0)
    card('CARD')
    app.unmount()
    await wait(0)
    expect(started.punch.mock.calls).toEqual([[null]])
    clearHandlers()
    ;[hub, app] = setup()
    phoneScreen.start.mockClear()
    phoneRead()
    app.unmount()
    await wait(3000)
    expect(phoneScreen.start).not.toHaveBeenCalled()
  })

  it('★ 最初の段以外・オフライン・形の違う行は、検算せずに捨てる', async () => {
    phoneOn.ready = false
    phoneRead()
    phoneOn.ready = true
    emitEvent('PHONE', ['00'])
    setOnline(false)
    phoneRead()
    await wait(3000)
    expect(verifyMock).not.toHaveBeenCalled()
    expect(phoneScreen.onRead).not.toHaveBeenCalled()
  })

  it('★ 設定がオフなら検算は 0 件。この PC の控えも見ず、別の入口が始まっても今までどおり', async () => {
    await learn('SUICA')
    known.clear()
    phoneOn.enabled = false
    phoneRead()
    card('SUICA')
    await wait(0)
    expect(verifyMock).not.toHaveBeenCalled()
    expect(phoneScreen.notice).not.toHaveBeenCalled()
    expect(punchMock).toHaveBeenCalledTimes(1)
    ledger({ CARD: 'emp-2' })
    card('CARD')
    hub.supersede()
    await wait(0)
    expect(startIcMock).toHaveBeenCalledTimes(1)
  })

  it('★ カードと携帯のどちらの読み取りでも、選びかけの「携帯で点呼」をやめさせる', () => {
    card('CARD')
    expect(phoneScreen.onRead).toHaveBeenCalledTimes(1)
    phoneRead()
    expect(phoneScreen.onRead).toHaveBeenCalledTimes(2)
  })

  it('★ 警告に、値・署名・カードの番号・社員の ID・名前を出さない', async () => {
    verifyMock.mockResolvedValue([])
    lookupMock.mockRejectedValue(httpError(503))
    resolveMock.mockReturnValue(null)
    punchMock.mockRejectedValue(httpError(500))
    phoneRead()
    card('SUICA')
    await wait(0)
    expect(w.text()).not.toBe('')
    expect(w.text()).not.toMatch(/0011223344556677|01020304|1a664f74|SUICA|emp-1|山田/)
  })
})
