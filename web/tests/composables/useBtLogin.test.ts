// 「スマホでログイン」の見張り。ログインの状態は実物の useAuth で見る (共有 cookie のログインが残らないことまで押さえるため)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { withSetup } from '../helpers/with-setup'
import { dummyJwt } from '../helpers/dummy-jwt'
import { useAuth } from '~/composables/useAuth'
import { BT_AWAY_IDLE_MS, BT_LOGIN_MESSAGES, useBtLogin, useBtLoginControls } from '~/composables/useBtLogin'
import { BT_EXTENSION_ABSENT_MESSAGE, BT_EXTENSION_SLOW_MESSAGE, BT_LOGIN_STORAGE_KEY, BT_SILENT_MESSAGE, loadBtSettings, measureBtSignal } from '~/utils/bt-login'

const { askExtension } = vi.hoisted(() => ({ askExtension: vi.fn() }))
vi.mock('~/utils/alc-cam-extension', () => ({ askExtension }))

const SEC = 1000
/** でたらめなアドレス */
const PHONE = { address: 'AA:BB:CC:00:11:22', name: 'テストの携帯' }
const jwt = (sub: string, n = 0) => dummyJwt({ sub, n, tenant_id: 't1', exp: Math.floor(Date.now() / 1000) + 3600 })

const here = { kind: 'reply', reply: { ok: true, reachable: true, ms: 800 } }
const away = { kind: 'reply', reply: { ok: true, reachable: false, ms: 7700 } }

const fetchMock = vi.fn()
const paths = () => fetchMock.mock.calls.map(c => new URL(c[0]).pathname)
const count = (path: string) => paths().filter(p => p === path).length
/** `/bt-login/token` の返事 (ほかは 200)。呼ぶたびに別の token */
let tokenReply: () => Promise<Response>
let issued = 0

let cookie = ''
let unmount: (() => void) | null = null
const active = ref(true)

function configure(over = {}) {
  localStorage.setItem(BT_LOGIN_STORAGE_KEY, JSON.stringify({ phone: PHONE, intervalSec: 60, maxMisses: 2, ...over }))
}
async function mount() {
  const [, app] = withSetup(() => useBtLogin(() => active.value))
  unmount = () => app.unmount()
  await vi.advanceTimersByTimeAsync(0)
}
const tick = (sec = 60) => vi.advanceTimersByTimeAsync(sec * SEC)
const auth = () => useAuth()
const controls = () => useBtLoginControls()

beforeEach(async () => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  localStorage.clear()
  cookie = ''
  Object.defineProperty(document, 'cookie', {
    configurable: true,
    get: () => cookie,
    set: (v: string) => { cookie = /Max-Age=0/.test(v) ? '' : v },
  })
  issued = 0
  tokenReply = async () => new Response(JSON.stringify({ access_token: jwt('owner', ++issued), expires_in: 600, session_expires_at: Math.floor(Date.now() / 1000) + 90 * 86400 }))
  fetchMock.mockImplementation((url: string) => url.endsWith('/bt-login/token') ? tokenReply() : Promise.resolve(new Response('')))
  askExtension.mockReset().mockResolvedValue(here)
  active.value = true
  // 前のテストの「手動でログアウトした」「入口を通った」を戻す (見張りが無いので呼び出しは起きない)
  await controls().resume()
  controls().setGatePassed(false)
})
afterEach(async () => {
  unmount?.()
  unmount = null
  cookie = ''
  fetchMock.mockImplementation(async () => new Response(''))
  await auth().logoutInPlace('phone_login')
  delete (document as { cookie?: string }).cookie
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('useBtLogin 開いたとき', () => {
  it('★ 設定が無い PC では、呼び出しも問い合わせもせず何も変わらない', async () => {
    await mount()
    await tick(600)
    expect(askExtension).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(auth().isAuthenticated.value).toBe(false)
    expect(controls().checking.value).toBe(false)
    expect(controls().message.value).toBeNull()
  })

  it('★ 運行管理者の画面でなければ (点呼受付など) 動かない', async () => {
    configure()
    active.value = false
    await mount()
    await tick(600)
    expect(askExtension).not.toHaveBeenCalled()
  })

  it('★ 携帯が応答したら token を貰い、この画面の中だけにログインを入れる (共有 cookie は書かない)', async () => {
    configure()
    let answer!: (v: unknown) => void
    askExtension.mockReturnValueOnce(new Promise((r) => { answer = r }))
    await mount()
    expect(controls().checking.value).toBe(true)
    expect(fetchMock).not.toHaveBeenCalled()
    answer(here)
    await tick(0)
    expect(controls().checking.value).toBe(false)
    expect(auth().user.value?.id).toBe('owner')
    expect(controls().keptUntil.value).not.toBeNull()
    expect(cookie).toBe('')
  })

  it('★ 応答しなければ token を貰いに行かず、間隔ごとに確認して、戻ったら入る。ふつうのログインは切らない', async () => {
    configure()
    cookie = `logi_auth_token=${jwt('owner')}`
    auth().consumeAuthCookie()
    askExtension.mockResolvedValue(away)
    await mount()
    expect(controls().message.value).toBe(BT_LOGIN_MESSAGES.unreachable)
    await tick(240)
    expect(askExtension).toHaveBeenCalledTimes(5)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(auth().user.value?.id).toBe('owner')
    askExtension.mockResolvedValue(here)
    await tick()
    expect(controls().keptUntil.value).not.toBeNull()
    expect(controls().message.value).toBeNull()
  })

  it('拡張が居ないことを知らせる', async () => {
    configure()
    askExtension.mockResolvedValue({ kind: 'absent' })
    await mount()
    expect(controls().extensionAbsent.value).toBe(true)
    expect(controls().message.value).toBe(BT_EXTENSION_ABSENT_MESSAGE)
    askExtension.mockResolvedValue(here)
    await tick()
    expect(controls().extensionAbsent.value).toBe(false)
  })

  it('★ サーバーの口がまだ無い (404) なら「まだ使えません」とし、それ以上は問い合わせない。ふつうのログインは残す', async () => {
    configure()
    cookie = `logi_auth_token=${jwt('owner')}`
    auth().consumeAuthCookie()
    tokenReply = async () => new Response('', { status: 404 })
    await mount()
    await tick(240)
    expect(count('/bt-login/token')).toBe(1)
    expect(controls().message.value).toBe('スマホでのログインはまだ使えません')
    expect(controls().checking.value).toBe(false)
    expect(loadBtSettings().phone).toEqual(PHONE)
    expect(count('/logout')).toBe(0)
  })

  it('★ 覚えたログインが無い (401) なら設定は残して確認を止め、LINE WORKS ログインを求める。やめれば消える', async () => {
    configure({ intervalSec: 90 })
    tokenReply = async () => new Response('{}', { status: 401 })
    await mount()
    await tick(600)
    expect(count('/bt-login/token')).toBe(1)
    expect(loadBtSettings()).toEqual({ phone: PHONE, deskMins: {}, intervalSec: 90, maxMisses: 2 })
    expect(controls().message.value).toBe(BT_LOGIN_MESSAGES.none)
    expect(controls().expired.value).toBe(true)
    controls().disable()
    expect(controls().expired.value).toBe(false)
    expect(controls().message.value).toBeNull()
  })

  it('★ 通信の失敗は次の間隔でやり直す', async () => {
    configure()
    const ok = tokenReply
    tokenReply = async () => { throw new Error('offline') }
    await mount()
    expect(controls().message.value).toBe(BT_LOGIN_MESSAGES.server)
    tokenReply = ok
    await tick()
    expect(auth().user.value?.id).toBe('owner')
  })

  it('★ ほかの人が入口を通った後は、携帯の持ち主のログインに替えない。同じ人のふつうのログインなら入れる', async () => {
    configure()
    controls().setGatePassed(true)
    await mount()
    expect(auth().isAuthenticated.value).toBe(false)
    expect(controls().message.value).toBe(BT_LOGIN_MESSAGES.otherPerson)
    cookie = `logi_auth_token=${jwt('owner')}`
    auth().consumeAuthCookie()
    await tick()
    expect(controls().keptUntil.value).not.toBeNull()
  })
})

describe('useBtLogin ログイン中', () => {
  it('★ 間隔ごとに呼び出し、token の残りが 300 秒より短いときだけ取り直す', async () => {
    configure()
    await mount()
    await tick(300)
    expect(askExtension).toHaveBeenCalledTimes(6)
    expect(count('/bt-login/token')).toBe(1)
    await tick()
    expect(count('/bt-login/token')).toBe(2)
    expect(auth().isAuthenticated.value).toBe(true)
  })

  it('★ 続けて 2 回応答が無ければログアウトし、共有 cookie のログインも残さない (/logout の返事を待つ間も)', async () => {
    configure()
    cookie = `logi_auth_token=${jwt('owner')}`
    auth().consumeAuthCookie()
    await mount()
    let loggedOut!: (r: Response) => void
    fetchMock.mockImplementation((url: string) => url.endsWith('/logout?reason=phone_login') ? new Promise((r) => { loggedOut = r }) : tokenReply())
    askExtension.mockResolvedValue(away)
    await tick()
    expect(auth().isAuthenticated.value).toBe(true)
    await tick()
    expect(auth().isAuthenticated.value).toBe(false)
    expect(controls().keptUntil.value).toBeNull()
    expect(controls().message.value).toBe(BT_LOGIN_MESSAGES.left)
    expect(count('/logout')).toBe(1)
    loggedOut(new Response(''))
    await tick(0)
    expect(cookie).toBe('')
    await expect(auth().refreshAccessToken()).rejects.toThrow()

    // 携帯が戻ったら自動で入る
    askExtension.mockResolvedValue(here)
    await tick()
    expect(auth().user.value?.id).toBe('owner')
  })

  it('★ 間に 1 回応答すれば数え直す。拡張が止まったのも応答なしに数える。回数と間隔は設定のとおり', async () => {
    configure({ intervalSec: 30 })
    await mount()
    askExtension.mockResolvedValueOnce(away).mockResolvedValueOnce(here).mockResolvedValueOnce(away)
    await tick(90)
    expect(auth().isAuthenticated.value).toBe(true)
    controls().saveNumbers({ intervalSec: 60, maxMisses: 3 })
    expect(loadBtSettings()).toEqual({ phone: PHONE, deskMins: {}, intervalSec: 60, maxMisses: 3 })
    askExtension.mockResolvedValue({ kind: 'absent' })
    await tick(30)
    expect(auth().isAuthenticated.value).toBe(true)
    await tick(60)
    expect(auth().isAuthenticated.value).toBe(false)
    // 理由も出す (一度入った画面では、拡張が居なくても案内を隠さない)
    expect(controls().message.value).toBe(BT_EXTENSION_ABSENT_MESSAGE + BT_LOGIN_MESSAGES.leftSuffix)
    expect(controls().extensionAbsent.value).toBe(false)
  })

  it('★ 携帯を確かめられない (PC の Bluetooth がオフ等・時間切れ) のも応答なしに数え、理由を出す', async () => {
    configure()
    await mount()
    askExtension.mockResolvedValueOnce({ kind: 'timeout' })
    await tick()
    askExtension.mockResolvedValueOnce({ kind: 'reply', reply: { ok: false, error: 'この PC の Bluetooth がオフです' } })
    await tick()
    expect(auth().isAuthenticated.value).toBe(false)
    expect(controls().message.value).toBe('この PC の Bluetooth がオフです。携帯を確かめられないためログアウトしました')
  })

  it('★ 電波を測っている間に確認の番が来たら、測定の呼び出しの結果を使う (呼び出しは 1 つ。電波の有無は見ない)', async () => {
    configure({ maxMisses: 1 })
    await mount()
    let answer!: (v: unknown) => void
    askExtension.mockImplementation((m: { type: string }) => m.type === 'ble_ping'
      ? Promise.resolve({ kind: 'reply', reply: { ok: true, responses: [] } })
      : new Promise((r) => { answer = r }))
    await tick(59)
    const measured = measureBtSignal(PHONE.address, 'x')
    await tick(5)
    expect(askExtension.mock.calls.filter(c => c[0].type === 'bt_probe')).toHaveLength(2)
    answer(here)
    expect((await measured).kind).toBe('silent')
    await tick(0)
    expect(auth().isAuthenticated.value).toBe(true)
    // 次の確認は、またいつもの間隔で
    askExtension.mockResolvedValue(away)
    await tick(60)
    expect(auth().isAuthenticated.value).toBe(false)
  })

  it('★ 無操作 5 分の自動ログアウトでは残る', async () => {
    configure()
    cookie = `logi_auth_token=${jwt('owner')}`
    auth().consumeAuthCookie()
    await mount()
    await tick(5 * 60)
    expect(cookie).toBe('')
    expect(auth().isAuthenticated.value).toBe(true)
  })

  it('★ 401 の取り直しは、携帯の呼び出しを通ってから新しい token にする (1 本にまとめる)', async () => {
    configure()
    await mount()
    const before = auth().accessToken.value
    await Promise.all([auth().refreshAccessToken(), auth().refreshAccessToken()])
    expect(askExtension).toHaveBeenCalledTimes(2)
    expect(count('/bt-login/token')).toBe(2)
    expect(auth().accessToken.value).not.toBe(before)
  })

  it('★ 401 の取り直しで携帯が応答しなければ延びない', async () => {
    configure()
    await mount()
    askExtension.mockResolvedValue(away)
    await expect(auth().refreshAccessToken()).rejects.toThrow('再ログイン')
    expect(count('/bt-login/token')).toBe(1)
  })

  it('★ ログイン中に覚えたログインが切れた (401) ら、共有 cookie も含めてログアウトする', async () => {
    configure()
    cookie = `logi_auth_token=${jwt('owner')}`
    auth().consumeAuthCookie()
    await mount()
    tokenReply = async () => new Response('{}', { status: 401 })
    await expect(auth().refreshAccessToken()).rejects.toThrow()
    await tick(0)
    expect(auth().isAuthenticated.value).toBe(false)
    expect(cookie).toBe('')
    expect(controls().message.value).toBe(BT_LOGIN_MESSAGES.none)
  })
})

describe('useBtLogin 離れる・止める', () => {
  it('★ ほかの役割へ移ったら手放してふつうのログインに戻し、戻ったら確認し直す', async () => {
    configure()
    cookie = `logi_auth_token=${jwt('shared')}`
    await mount()
    expect(auth().user.value?.id).toBe('owner')
    active.value = false
    await tick(240)
    expect(auth().user.value?.id).toBe('shared')
    expect(askExtension).toHaveBeenCalledTimes(1)
    expect(count('/logout')).toBe(0)
    active.value = true
    await tick(0)
    expect(askExtension).toHaveBeenCalledTimes(2)
  })

  it('★ 離れる前の返事 (呼び出し・token) は使わない', async () => {
    configure()
    let answer!: (v: unknown) => void
    askExtension.mockReturnValueOnce(new Promise((r) => { answer = r }))
    await mount()
    active.value = false
    await tick(0)
    answer(here)
    await tick(0)
    expect(fetchMock).not.toHaveBeenCalled()

    let give!: (r: Response) => void
    const late = await tokenReply()
    tokenReply = () => new Promise((r) => { give = r })
    active.value = true
    await tick(0)
    unmount!()
    unmount = null
    give(late)
    await tick(600)
    expect(auth().isAuthenticated.value).toBe(false)
    expect(controls().checking.value).toBe(false)
    expect(askExtension).toHaveBeenCalledTimes(2)
  })

  it('★ 手動のログアウトの後は、携帯が近くに在っても・役割を移って戻っても自動で入らない。「スマホで入る」で入る', async () => {
    configure()
    cookie = `logi_auth_token=${jwt('owner')}`
    await mount()
    controls().pause()
    await tick(600)
    expect(auth().isAuthenticated.value).toBe(false)
    expect(cookie).toBe('')
    active.value = false
    await tick(0)
    active.value = true
    await tick(600)
    expect(askExtension).toHaveBeenCalledTimes(1)
    await controls().resume()
    expect(auth().user.value?.id).toBe('owner')
  })

  it('携帯で入っていないときの手動のログアウトは、確認を止めるだけ', async () => {
    configure()
    askExtension.mockResolvedValue(away)
    await mount()
    controls().pause()
    await tick(600)
    expect(askExtension).toHaveBeenCalledTimes(1)
    expect(count('/logout')).toBe(0)
    unmount!()
    unmount = null
    controls().pause()
  })
})

describe('useBtLogin 机の上に限る', () => {
  const MIN = 60
  /** 机の上 / 隣の机 (基準 -55) */
  const DESK = -50
  const NEXT_DESK = -59
  /** 携帯の様子: 電波の強さ (null = 受けられない) と、呼び出しに応答するか */
  let rssi: number | null
  let answers: boolean
  const count1 = (type: string) => askExtension.mock.calls.filter(c => c[0].type === type).length
  const loggedIn = () => auth().isAuthenticated.value
  const operate = () => window.dispatchEvent(new Event('keydown'))
  const ok = (r: object) => ({ kind: 'reply', reply: { ok: true, ...r } })
  const phoneReply = async (m: { type: string }) => {
    if (m.type === 'bt_local') return ok({ address: 'AA:BB:CC:00:11:99', name: 'PC' })
    if (m.type === 'bt_probe') return ok({ reachable: answers })
    return ok({ responses: rssi === null ? [] : [{ t_ms: 1, address: 'x', rssi, data: `414c4350${'11'.repeat(8)}${'00'.repeat(8)}` }] })
  }
  function put(strength: number | null, responds = true) {
    rssi = strength
    answers = responds
  }

  beforeEach(() => {
    // 宛先の計算は本物の時間で進むので、その場で返す (SHA-256 = 全部 0)
    vi.spyOn(crypto.subtle, 'digest').mockResolvedValue(new ArrayBuffer(32))
    askExtension.mockImplementation(phoneReply)
    put(DESK)
    configure({ deskMins: { [PHONE.address]: -55 } })
  })

  it('★ 合わせていない人は動きが変わらない: 電波は測らず、応答すれば入れ、離れて無操作でも切れない', async () => {
    configure()
    put(NEXT_DESK)
    await mount()
    expect(loggedIn()).toBe(true)
    await tick(20 * MIN)
    expect(loggedIn()).toBe(true)
    expect(count1('ble_ping')).toBe(0)
    // 応答なしは確かめ直さずに数える
    put(null, false)
    const before = count1('bt_probe')
    await tick(MIN)
    expect(count1('bt_probe')).toBe(before + 1)
    await tick(MIN)
    expect(controls().message.value).toBe(BT_LOGIN_MESSAGES.left)
  })

  it('★ 弱い電波では入れない (自動も「スマホで入る」も)。机に置けば自動で入る', async () => {
    put(NEXT_DESK)
    await mount()
    await controls().resume()
    await tick(3 * MIN)
    expect(loggedIn()).toBe(false)
    expect(count('/bt-login/token')).toBe(0)
    expect(controls().message.value).toBe(BT_LOGIN_MESSAGES.placeOnDesk)
    put(null)
    await tick(MIN)
    expect(controls().message.value).toBe(BT_SILENT_MESSAGE)
    // 入っていない間は、応答なしを確かめ直さない
    put(null, false)
    const before = count1('bt_probe')
    await tick(MIN)
    expect(count1('bt_probe')).toBe(before + 1)
    expect(controls().message.value).toBe(BT_LOGIN_MESSAGES.unreachable)
    // 呼び出しに応答しなくても、受けた電波が強ければ机の上
    put(-55, false)
    await tick(MIN)
    expect(loggedIn()).toBe(true)
    expect(controls().message.value).toBeNull()
  })

  it('★ 机の上なら 5 分無操作でも切れない', async () => {
    await mount()
    await tick(30 * MIN)
    expect(loggedIn()).toBe(true)
    expect(count('/logout')).toBe(0)
  })

  it('★ 離しただけでは切れず、離したまま 5 分操作が無ければ切れる。理由は残り、机へ戻すと自動で入る', async () => {
    cookie = `logi_auth_token=${jwt('owner')}`
    await mount()
    put(NEXT_DESK)
    await tick(MIN)
    expect(controls().message.value).toBe(BT_LOGIN_MESSAGES.away)
    await tick(BT_AWAY_IDLE_MS / SEC - 1)
    expect(loggedIn()).toBe(true)
    await tick(1)
    expect(loggedIn()).toBe(false)
    expect(cookie).toBe('')
    expect(controls().message.value).toBe(BT_LOGIN_MESSAGES.idle)
    await tick(3 * MIN)
    expect(controls().message.value).toBe(BT_LOGIN_MESSAGES.idle)
    // 「スマホで入る」を押したら、いまの理由を出す
    await controls().resume()
    expect(controls().message.value).toBe(BT_LOGIN_MESSAGES.placeOnDesk)
    put(DESK)
    await tick(MIN)
    expect(loggedIn()).toBe(true)
    expect(controls().message.value).toBeNull()
  })

  it.each(['mousedown', 'keydown', 'touchstart', 'scroll'])('★ 離していても、途中で操作 (%s) すればそこから 5 分に延びる', async (event) => {
    await mount()
    put(NEXT_DESK)
    await tick(MIN)
    await tick(4 * MIN)
    window.dispatchEvent(new Event(event))
    await tick(5 * MIN - 1)
    expect(loggedIn()).toBe(true)
    await tick(1)
    expect(loggedIn()).toBe(false)
  })

  it('★ 離しても 5 分以内に机へ戻せば切れない (間隔の合間に戻しても、切る前に確かめる)', async () => {
    configure({ deskMins: { [PHONE.address]: -55 }, intervalSec: 180 })
    await mount()
    put(NEXT_DESK)
    await tick(180)
    // 次の確認 (180 秒後) の後に戻す
    await tick(200)
    put(DESK)
    await tick(20 * MIN)
    expect(loggedIn()).toBe(true)
  })

  it('★ 離している間も token は取り直す。不在・不明の間は取り直さない', async () => {
    await mount()
    put(NEXT_DESK)
    for (let i = 0; i < 8; i++) {
      await tick(MIN)
      operate()
    }
    expect(count('/bt-login/token')).toBe(2)
    expect(loggedIn()).toBe(true)
    configure({ deskMins: { [PHONE.address]: -55 }, maxMisses: 5 })
    unmount!()
    put(DESK)
    await mount()
    expect(loggedIn()).toBe(true)
    put(null, false)
    const before = count('/bt-login/token')
    await tick(4 * MIN)
    expect(loggedIn()).toBe(true)
    expect(count('/bt-login/token')).toBe(before)
  })

  it('★ 不在が続けば操作中でも切れる。1 回ごとに 5 秒後の確かめ直しも失敗したときだけ数える', async () => {
    await mount()
    put(null, false)
    await tick(MIN)
    const first = count1('bt_probe')
    operate()
    await tick(5)
    expect(count1('bt_probe')).toBe(first + 1)
    expect(controls().message.value).toBe(BT_LOGIN_MESSAGES.unreachable)
    // 2 回目は、確かめ直したら居た: 数えない
    await tick(MIN)
    put(DESK)
    await tick(5)
    expect(controls().message.value).toBeNull()
    put(null, false)
    for (const alive of [true, false]) {
      await tick(MIN)
      operate()
      await tick(5)
      expect(loggedIn()).toBe(alive)
    }
    expect(controls().message.value).toBe(BT_LOGIN_MESSAGES.leftDesk)
    await tick(2 * MIN)
    expect(controls().message.value).toBe(BT_LOGIN_MESSAGES.leftDesk)
    put(DESK)
    await tick(MIN)
    expect(loggedIn()).toBe(true)
  })

  it('★ 不在・不明の間も無操作の 5 分は数える', async () => {
    configure({ deskMins: { [PHONE.address]: -55 }, intervalSec: 180, maxMisses: 5 })
    await mount()
    put(null, false)
    await tick(180 + 5)
    await tick(5 * MIN - 1)
    expect(loggedIn()).toBe(true)
    await tick(1)
    expect(loggedIn()).toBe(false)
    expect(controls().message.value).toBe(BT_LOGIN_MESSAGES.idle)
  })

  it('★ 拡張が居なければ確かめ直さずに数え、理由を出す', async () => {
    await mount()
    askExtension.mockResolvedValue({ kind: 'absent' })
    await tick(MIN)
    const first = askExtension.mock.calls.length
    await tick(5)
    expect(askExtension.mock.calls.length).toBe(first)
    await tick(MIN)
    expect(loggedIn()).toBe(false)
    expect(controls().message.value).toBe(BT_EXTENSION_ABSENT_MESSAGE + BT_LOGIN_MESSAGES.leftSuffix)
  })

  it('★ 1 回だけの時間切れでは、拡張の入れ直しを案内しない', async () => {
    await mount()
    askExtension.mockResolvedValue({ kind: 'timeout' })
    await tick(MIN)
    askExtension.mockImplementation(phoneReply)
    await tick(5)
    expect(loggedIn()).toBe(true)
    expect(controls().message.value).toBeNull()
    configure()
    unmount!()
    await mount()
    askExtension.mockResolvedValueOnce({ kind: 'timeout' })
    await tick(MIN)
    expect(controls().message.value).toBe(BT_EXTENSION_SLOW_MESSAGE)
  })

  it('★ 手動のログアウトの後は、机の上でも自動で入らない', async () => {
    await mount()
    controls().pause()
    await tick(10 * MIN)
    expect(loggedIn()).toBe(false)
    await controls().resume()
    expect(loggedIn()).toBe(true)
  })

  it('★ 401 の取り直しは、直前の結果が新しければ測り直さない。離していても延び、不在なら延びない', async () => {
    await mount()
    const measured = count1('ble_ping')
    const before = auth().accessToken.value
    await Promise.all([auth().refreshAccessToken(), auth().refreshAccessToken()])
    expect(auth().accessToken.value).not.toBe(before)
    expect(count1('ble_ping')).toBe(measured)
    expect(count('/bt-login/token')).toBe(2)
    put(NEXT_DESK)
    await tick(MIN)
    await auth().refreshAccessToken()
    expect(count('/bt-login/token')).toBe(3)
    put(null, false)
    await tick(MIN + 5)
    const probes = count1('bt_probe')
    await expect(auth().refreshAccessToken()).rejects.toThrow('再ログイン')
    expect(count1('bt_probe')).toBe(probes)
    expect(count('/bt-login/token')).toBe(3)
  })

  it('★ 401 の取り直しは、直前の結果が古ければ確かめてから', async () => {
    configure({ deskMins: { [PHONE.address]: -55 }, intervalSec: 180 })
    await mount()
    await tick(100)
    const measured = count1('ble_ping')
    await auth().refreshAccessToken()
    expect(count1('ble_ping')).toBe(measured + 1)
    expect(count('/bt-login/token')).toBe(2)
  })

  it('★ 離している間の取り直しを待つうちに 5 分で切れたら、遅れて来た token で入れない', async () => {
    await mount()
    put(NEXT_DESK)
    await tick(MIN)
    await tick(5 * MIN - 1)
    let give!: (r: Response) => void
    const late = await tokenReply()
    tokenReply = () => new Promise((r) => { give = r })
    const refreshed = auth().refreshAccessToken().catch(() => 'だめ')
    await tick(1)
    expect(loggedIn()).toBe(false)
    give(late)
    expect(await refreshed).toBe('だめ')
    expect(loggedIn()).toBe(false)
  })

  it('★ 確かめ直しを待つ間に画面を離れたら、それ以上呼び出さない', async () => {
    await mount()
    put(null, false)
    await tick(MIN)
    const probes = count1('bt_probe')
    active.value = false
    await tick(MIN)
    expect(count1('bt_probe')).toBe(probes)
  })

  it('★ 基準は携帯 (その人) ごと: B に替えると B は合わせていない扱いで、A に戻すと A の基準が効く', async () => {
    const A = PHONE
    const B = { address: 'AA:BB:CC:00:11:33', name: 'B の携帯' }
    const original = window.location
    const choose = (phone: typeof A) => {
      Object.defineProperty(window, 'location', { configurable: true, value: { origin: 'https://alc.example.com', hostname: 'alc.example.com', href: '' } })
      controls().enable(phone, 'example')
      Object.defineProperty(window, 'location', { configurable: true, value: original })
    }
    localStorage.clear()
    put(NEXT_DESK)
    await mount()
    choose(A)
    controls().saveDeskMin(-55)
    await controls().resume()
    expect(loggedIn()).toBe(false)
    choose(B)
    expect(controls().deskMin.value).toBeNull()
    await controls().resume()
    expect(loggedIn()).toBe(true)
    controls().disable()
    choose(A)
    expect(controls().deskMin.value).toBe(-55)
    await controls().resume()
    expect(loggedIn()).toBe(false)
    // A だけが「机の上に限る」をやめる
    choose(B)
    controls().saveDeskMin(-60)
    choose(A)
    controls().saveDeskMin(null)
    expect(loadBtSettings().deskMins).toEqual({ [B.address]: -60 })
    await controls().resume()
    expect(loggedIn()).toBe(true)
  })

  it('★ 離している間に「机の上に限る」をやめたら、無操作では切らない', async () => {
    await mount()
    put(NEXT_DESK)
    await tick(5 * MIN + 50)
    controls().saveDeskMin(null)
    await tick(20 * MIN)
    expect(loggedIn()).toBe(true)
  })
})

describe('useBtLoginControls', () => {
  it('★ 有効にする: 携帯を控え、keep=bt_phone の LINE WORKS ログインへ行く', () => {
    const href = vi.fn()
    const original = window.location
    Object.defineProperty(window, 'location', { configurable: true, value: { origin: 'https://alc.example.com', hostname: 'alc.example.com', set href(v: string) { href(v) } } })
    try {
      controls().enable(PHONE, 'example')
    }
    finally {
      Object.defineProperty(window, 'location', { configurable: true, value: original })
    }
    expect(loadBtSettings().phone).toEqual(PHONE)
    expect(localStorage.getItem('alc:lineworks-address')).toBe('example')
    const url = new URL(href.mock.calls[0]![0])
    expect(url.pathname).toBe('/oauth/lineworks/redirect')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      address: 'example', redirect_uri: 'https://alc.example.com/?role=manager&tab=ble_presence', keep: 'bt_phone',
    })
  })

  it('★ やめる: サーバーの記録も終え、携帯で入ったログインを手放す', async () => {
    configure()
    await mount()
    controls().disable()
    expect(auth().isAuthenticated.value).toBe(false)
    expect(count('/bt-login/end')).toBe(1)
    expect(loadBtSettings().phone).toBeNull()
    await tick(600)
    expect(askExtension).toHaveBeenCalledTimes(1)
    // 携帯で入っていなければ、ログインには触らない
    unmount!()
    unmount = null
    cookie = `logi_auth_token=${jwt('shared')}`
    auth().consumeAuthCookie()
    controls().disable()
    expect(auth().user.value?.id).toBe('shared')
  })
})
