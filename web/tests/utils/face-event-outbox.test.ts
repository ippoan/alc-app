import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { effectScope, nextTick, ref, type EffectScope } from 'vue'
import { IDBFactory } from 'fake-indexeddb'
import { MANAGER_DEVICE_AUTH_FAILED_MESSAGE, type FaceEvent } from '~/utils/api'
import { openIdb } from '~/utils/idb'
import { reportFaceEvent } from '~/utils/face-event'
import { clearDevDeviceMark, noteDeviceToken } from '~/utils/token-selection'
import { KEEP_DAYS, MAX_KEPT, clearKeptSeatMatches, resendKeptSeatMatches, sendOrKeepSeatMatch, startSeatMatchResend } from '~/utils/face-event-outbox'

/** 運行管理者席の通った顔認証を溜めて後から送る (Refs ippoan/alc-app#1324)。社員・写真はすべて合成値 */

const api = vi.hoisted(() => ({ postFaceEvent: vi.fn(), uploadFacePhoto: vi.fn() }))
vi.mock('~/utils/api', async importOriginal => ({
  ...(await importOriginal<typeof import('~/utils/api')>()),
  ...api,
}))

const jwt = (claims: object) => `h.${btoa(JSON.stringify(claims))}.s`
/** 席の鍵 (テナント a) */
const SEAT_JWT = jwt({ sub: 'seat', tenant_id: 'tenant-a' })
const getManagerJwt = vi.fn(async (): Promise<string | null> => SEAT_JWT)
/** 管理者のログイン (既定は無し) */
let adminToken: string | null = null
const managerJwtRecoveredCount = ref(0)
const seat = { getManagerJwt, managerJwtRecoveredCount, getAdminToken: () => adminToken }

const PHOTO_URL = 'https://example.test/face/1.jpg'
const http = (status: number) => Object.assign(new Error(`API エラー (${status}): 本文`), { status })
const seatMatch = (id: string, capturedAt = new Date().toISOString()): FaceEvent =>
  ({ kind: 'auth', result: 'match', employee_id: id, captured_at: capturedAt })

async function settle() {
  for (let i = 0; i < 30; i++) await new Promise(r => setTimeout(r, 0))
}

/** 溜まっている中身 (古い順) */
async function kept(): Promise<{ id: number, event: FaceEvent, photo: unknown, tenant: string | null }[]> {
  const db = await openIdb('alc-face-event-outbox', 1, d => d.createObjectStore('events', { keyPath: 'id', autoIncrement: true }))
  try {
    return await new Promise((resolve) => {
      const req = db.transaction('events', 'readonly').objectStore('events').getAll()
      req.onsuccess = () => resolve(req.result)
    })
  }
  finally {
    db.close()
  }
}
const keptIds = async () => (await kept()).map(k => k.event.employee_id)
const sentIds = () => api.postFaceEvent.mock.calls.map(c => (c[0] as FaceEvent).employee_id)

/** 通信が落ちている間に 1 件溜める */
async function keepOne(event: FaceEvent, photo?: Blob) {
  const fail = photo ? api.uploadFacePhoto : api.postFaceEvent
  fail.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  await sendOrKeepSeatMatch(event, photo)
  api.postFaceEvent.mockClear()
  api.uploadFacePhoto.mockClear()
}

let warn: ReturnType<typeof vi.spyOn>
let scope: EffectScope
/** ほかのタブが鍵を持っているか */
let lockedElsewhere = false
const originalLocks = Object.getOwnPropertyDescriptor(navigator, 'locks')

function setLocks(value: unknown) {
  Object.defineProperty(navigator, 'locks', { value, configurable: true })
}

/** 画面を開いたのと同じ (送り直しの口を入れる) */
async function openPage() {
  scope.run(() => startSeatMatchResend(seat))
  await settle()
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory()
  api.postFaceEvent.mockReset().mockResolvedValue(undefined)
  api.uploadFacePhoto.mockReset().mockResolvedValue(PHOTO_URL)
  getManagerJwt.mockReset().mockResolvedValue(SEAT_JWT)
  adminToken = null
  localStorage.clear()
  // 前に席の鍵が取れたときに覚えたテナント
  localStorage.setItem('alc_seat_tenant_id', 'tenant-a')
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  scope = effectScope()
  lockedElsewhere = false
  setLocks({
    request: vi.fn(async (_name: string, _opts: unknown, cb: (lock: unknown) => unknown) => cb(lockedElsewhere ? null : {})),
  })
})

afterEach(() => {
  scope.stop()
  vi.restoreAllMocks()
  if (originalLocks) Object.defineProperty(navigator, 'locks', originalLocks)
  else delete (navigator as unknown as Record<string, unknown>).locks
})

describe('溜める条件', () => {
  it('送り直しを始めていない画面では送り直さない (このファイルの最初に見る)', async () => {
    await keepOne(seatMatch('a'))
    await resendKeptSeatMatches()
    expect(api.postFaceEvent).not.toHaveBeenCalled()
    expect(await keptIds()).toEqual(['a'])
  })

  it.each([
    ['席の鍵が取れない', new Error(MANAGER_DEVICE_AUTH_FAILED_MESSAGE), 1],
    ['通信の失敗', new TypeError('Failed to fetch'), 1],
    ['401', http(401), 1],
    ['403', http(403), 1],
    ['500', http(500), 1],
    ['管理者の経路の 503 (.status が無い)', new Error('API エラー (503): x'), 1],
    ['400', http(400), 0],
    ['422', http(422), 0],
    ['管理者の経路の 422 (.status が無い)', new Error('API エラー (422): x'), 0],
  ])('★ %s → %#', async (_name, error, count) => {
    api.postFaceEvent.mockRejectedValueOnce(error)
    reportFaceEvent({ kind: 'auth', result: 'match', employee_id: 'a' }, 'manager-device')
    await settle()
    expect(await kept()).toHaveLength(count)
    // 失敗は診断ログのタグで残り、サーバーの応答の本文は載せない
    expect(String(warn.mock.calls[0]![0])).toMatch(/^\[face-event\] /)
    expect(String(warn.mock.calls[0]![0])).not.toContain('本文')
  })

  it.each([
    ['席の不一致', { kind: 'auth', result: 'nomatch' }, 'manager-device'],
    ['席の登録', { kind: 'enroll', result: 'success' }, 'manager-device'],
    ['キオスクの一致', { kind: 'auth', result: 'match' }, 'default'],
    ['測定台の一致', { kind: 'auth', result: 'match' }, 'bp-station'],
  ] as const)('★ %s は溜めず、診断ログにだけ残す', async (_name, input, target) => {
    api.postFaceEvent.mockRejectedValueOnce(http(500))
    reportFaceEvent({ ...input, employee_id: 'a' }, target)
    await settle()
    expect(await kept()).toEqual([])
    expect(warn).toHaveBeenCalledWith(`[face-event] 送れませんでした kind=${input.kind} result=${input.result} HTTP 500`)
  })

  it('★ 後から送っても captured_at は認証した時刻のまま', async () => {
    const before = Date.now()
    api.postFaceEvent.mockRejectedValueOnce(http(503))
    reportFaceEvent({ kind: 'auth', result: 'match', employee_id: 'a' }, 'manager-device')
    const after = Date.now()
    await settle()
    const first = api.postFaceEvent.mock.calls[0]![0] as FaceEvent
    expect(Date.parse(first.captured_at)).toBeGreaterThanOrEqual(before)
    expect(Date.parse(first.captured_at)).toBeLessThanOrEqual(after)
    await openPage()
    expect(api.postFaceEvent).toHaveBeenCalledTimes(2)
    expect(api.postFaceEvent.mock.calls[1]).toEqual([first, 'manager-device'])
    expect(await kept()).toEqual([])
  })
})

describe('写真', () => {
  const photo = new Blob(['x'])

  it('★ 上がらなければ記録も送らずに写真ごと溜め、送り直しで写真 → 記録の順に送る', async () => {
    api.uploadFacePhoto.mockRejectedValueOnce(new Error('アップロード失敗 (503)'))
    await sendOrKeepSeatMatch(seatMatch('a'), Promise.resolve(photo))
    expect(api.postFaceEvent).not.toHaveBeenCalled()
    expect((await kept())[0]!.photo).not.toBeNull()
    await openPage()
    expect(api.uploadFacePhoto).toHaveBeenLastCalledWith(expect.anything(), 'manager-device')
    expect(api.postFaceEvent.mock.calls[0]![0].photo_url).toBe(PHOTO_URL)
    expect(await kept()).toEqual([])
  })

  it('★ 最初の送信で写真だけ上がったら、URL で溜めて写真を 2 度上げない', async () => {
    api.postFaceEvent.mockRejectedValueOnce(http(500))
    await sendOrKeepSeatMatch(seatMatch('a'), photo)
    expect((await kept())[0]).toMatchObject({ photo: null, event: { photo_url: PHOTO_URL } })
    await openPage()
    expect(api.uploadFacePhoto).toHaveBeenCalledTimes(1)
    expect(api.postFaceEvent).toHaveBeenCalledTimes(2)
  })

  it('★ 送り直しで写真だけ上がったら、URL を保存して写真を消す (次は写真を上げない)', async () => {
    await keepOne(seatMatch('a'), photo)
    api.postFaceEvent.mockRejectedValueOnce(http(500))
    await openPage()
    expect((await kept())[0]).toMatchObject({ photo: null, event: { photo_url: PHOTO_URL } })
    await resendKeptSeatMatches()
    expect(api.uploadFacePhoto).toHaveBeenCalledTimes(1)
    expect(await kept()).toEqual([])
  })

  it.each([401, 403])('写真が %i なら溜める', async (status) => {
    api.uploadFacePhoto.mockRejectedValueOnce(new Error(`アップロード失敗 (${status})`))
    await sendOrKeepSeatMatch(seatMatch('a'), photo)
    expect(await kept()).toHaveLength(1)
  })

  it('★ 写真が断られたら (4xx) 写真なしで記録を送る', async () => {
    api.uploadFacePhoto.mockRejectedValueOnce(new Error('アップロード失敗 (413)'))
    await sendOrKeepSeatMatch(seatMatch('a'), photo)
    expect(api.postFaceEvent).toHaveBeenCalledTimes(1)
    expect(api.postFaceEvent.mock.calls[0]![0].photo_url).toBeUndefined()
    expect(await kept()).toEqual([])
  })

  it('写真が撮れなくても記録は送る', async () => {
    await sendOrKeepSeatMatch(seatMatch('a'), Promise.reject(new Error('camera')))
    await sendOrKeepSeatMatch(seatMatch('b'), Promise.resolve(null))
    expect(api.uploadFacePhoto).not.toHaveBeenCalled()
    expect(sentIds()).toEqual(['a', 'b'])
  })
})

describe('送り直し', () => {
  it('★ 席の鍵が取れなければ 1 件も送らない。鍵が戻った合図で送る', async () => {
    await keepOne(seatMatch('a'))
    getManagerJwt.mockResolvedValue(null)
    await openPage()
    expect(api.postFaceEvent).not.toHaveBeenCalled()
    expect(await keptIds()).toEqual(['a'])

    getManagerJwt.mockResolvedValue(SEAT_JWT)
    managerJwtRecoveredCount.value++
    await nextTick()
    await settle()
    expect(sentIds()).toEqual(['a'])
    expect(await kept()).toEqual([])
  })

  it('溜まっていなければ席の鍵を取りに行かない (キオスクで署名を頼まない)', async () => {
    await openPage()
    expect(getManagerJwt).not.toHaveBeenCalled()
  })

  it('★ 古い順に送り、送り直せる失敗で止まって残す。通信が戻った合図で続きを送る', async () => {
    for (const id of ['a', 'b', 'c']) await keepOne(seatMatch(id))
    api.postFaceEvent.mockResolvedValueOnce(undefined).mockRejectedValueOnce(http(403))
    await openPage()
    expect(sentIds()).toEqual(['a', 'b'])
    expect(await keptIds()).toEqual(['b', 'c'])

    window.dispatchEvent(new Event('online'))
    await settle()
    expect(sentIds()).toEqual(['a', 'b', 'b', 'c'])
    expect(await kept()).toEqual([])
  })

  it('★ 400・422 はその 1 件を消して次へ進む', async () => {
    for (const id of ['a', 'b', 'c']) await keepOne(seatMatch(id))
    api.postFaceEvent.mockRejectedValueOnce(http(400)).mockRejectedValueOnce(http(422))
    await openPage()
    expect(sentIds()).toEqual(['a', 'b', 'c'])
    expect(await kept()).toEqual([])
  })

  it('★ 次の 1 件が送れた直後に、溜めてある分も送る', async () => {
    await openPage()
    await keepOne(seatMatch('a'))
    reportFaceEvent({ kind: 'auth', result: 'match', employee_id: 'b' }, 'manager-device')
    await settle()
    expect(sentIds()).toEqual(['b', 'a'])
    expect(await kept()).toEqual([])
  })

  it('画面が閉じた後は、通信が戻っても送り直さない', async () => {
    await openPage()
    await keepOne(seatMatch('a'))
    scope.stop()
    window.dispatchEvent(new Event('online'))
    await settle()
    expect(api.postFaceEvent).not.toHaveBeenCalled()
  })

  it('★ ほかのタブが送っている途中なら送らない', async () => {
    await keepOne(seatMatch('a'))
    lockedElsewhere = true
    await openPage()
    expect(navigator.locks.request).toHaveBeenCalledWith('alc-face-event-outbox', { ifAvailable: true }, expect.any(Function))
    expect(api.postFaceEvent).not.toHaveBeenCalled()
    expect(await keptIds()).toEqual(['a'])
  })

  it('★ 同じタブで合図が重なっても 1 回だけ送る (Web Locks が無い環境でも)', async () => {
    setLocks(undefined)
    await keepOne(seatMatch('a'))
    scope.run(() => startSeatMatchResend(seat))
    window.dispatchEvent(new Event('online'))
    await settle()
    expect(sentIds()).toEqual(['a'])
  })

  it('IndexedDB が使えなくても投げない', async () => {
    await openPage()
    vi.spyOn(indexedDB, 'open').mockImplementation(() => { throw new Error('idb') })
    await expect(resendKeptSeatMatches()).resolves.toBeUndefined()
    await expect(clearKeptSeatMatches()).resolves.toBeUndefined()
    api.postFaceEvent.mockRejectedValueOnce(http(500))
    reportFaceEvent({ kind: 'auth', result: 'match', employee_id: 'a' }, 'manager-device')
    await settle()
    expect(warn).toHaveBeenLastCalledWith('[face-event] 送れませんでした kind=auth result=match Error: idb')
  })
})

describe('置き場', () => {
  it('★ 読み込み直しても残り、開いた画面が送る', async () => {
    await keepOne(seatMatch('a'))
    vi.resetModules()
    const reloaded = await import('~/utils/face-event-outbox')
    scope.run(() => reloaded.startSeatMatchResend(seat))
    await settle()
    expect(sentIds()).toEqual(['a'])
    expect(await kept()).toEqual([])
  })

  it('★ 期限を過ぎた分は送らずに消す', async () => {
    const day = 24 * 60 * 60 * 1000
    await keepOne(seatMatch('fresh', new Date(Date.now() - (KEEP_DAYS - 1) * day).toISOString()))
    await keepOne(seatMatch('soon-old', new Date(Date.now() - KEEP_DAYS * day + 60_000).toISOString()))
    expect(await keptIds()).toEqual(['fresh', 'soon-old'])
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 120_000)
    await openPage()
    expect(sentIds()).toEqual(['fresh'])
    expect(await kept()).toEqual([])
  })

  it('★ 上限を超えたら古いものから消す', async () => {
    for (let i = 0; i < MAX_KEPT + 2; i++) await keepOne(seatMatch(`e${i}`))
    const ids = await keptIds()
    expect(ids).toHaveLength(MAX_KEPT)
    expect(ids[0]).toBe('e2')
    expect(ids.at(-1)).toBe(`e${MAX_KEPT + 1}`)
  })

  it('★ リセットで全部消える。写真を送っている途中に消えたら、書き戻さず記録も送らない', async () => {
    await keepOne(seatMatch('a'), new Blob(['x']))
    api.uploadFacePhoto.mockImplementationOnce(async () => {
      await clearKeptSeatMatches()
      return PHOTO_URL
    })
    await openPage()
    expect(api.uploadFacePhoto).toHaveBeenCalledTimes(1)
    expect(api.postFaceEvent).not.toHaveBeenCalled()
    expect(await kept()).toEqual([])
  })
})

describe('テナント (会社)', () => {
  const ADMIN_A = jwt({ sub: 'admin', tenant_id: 'tenant-a' })
  const ADMIN_B = jwt({ sub: 'admin', org: 'tenant-b' })
  const photo = new Blob(['x'])

  afterEach(() => clearDevDeviceMark('manager-device'))

  it('★ 席の鍵が切れている間に溜めた記録には、最後に取れた席の鍵のテナントが付く', async () => {
    localStorage.clear()
    await openPage()
    // 鍵が取れている間に 1 回送れて、テナントを覚える
    await sendOrKeepSeatMatch(seatMatch('a'))
    getManagerJwt.mockResolvedValue(null)
    await keepOne(seatMatch('b'))
    expect((await kept())[0]).toMatchObject({ tenant: 'tenant-a', event: { employee_id: 'b' } })
  })

  it('★ 席の鍵が戻った合図でも、テナントを覚える', async () => {
    localStorage.clear()
    await openPage()
    managerJwtRecoveredCount.value++
    await nextTick()
    await settle()
    getManagerJwt.mockResolvedValue(null)
    await keepOne(seatMatch('a'))
    expect((await kept())[0]!.tenant).toBe('tenant-a')
  })

  it('★ 別の会社の管理者がログインしている間は写真も記録も送らずに残し、同じ会社の鍵に戻ったら送る', async () => {
    await keepOne(seatMatch('a'), photo)
    adminToken = ADMIN_B
    await openPage()
    expect(api.uploadFacePhoto).not.toHaveBeenCalled()
    expect(api.postFaceEvent).not.toHaveBeenCalled()
    expect(await keptIds()).toEqual(['a'])
    expect(warn).toHaveBeenLastCalledWith(expect.stringContaining('[face-event] 席のテナントと送る鍵のテナントが違うので残します'))

    adminToken = null
    await resendKeptSeatMatches()
    expect(sentIds()).toEqual(['a'])
    expect(await kept()).toEqual([])
  })

  it('★ 同じ会社の管理者がログインしていれば送る', async () => {
    await keepOne(seatMatch('a'))
    adminToken = ADMIN_A
    await openPage()
    expect(sentIds()).toEqual(['a'])
  })

  it('★ 開発用の席は管理者のログインを使わないので、席の鍵のテナントと比べる', async () => {
    noteDeviceToken('manager-device', jwt({ tenant_id: 'tenant-a', dev_device: true }))
    await keepOne(seatMatch('a'))
    adminToken = ADMIN_B
    await openPage()
    expect(sentIds()).toEqual(['a'])
  })

  it('★ 席の鍵が別の会社のものに替わったら送らない。違う分を飛ばして次は送る', async () => {
    await keepOne(seatMatch('old'))
    getManagerJwt.mockResolvedValue(jwt({ tenant_id: 'tenant-b' }))
    await openPage()
    expect(sentIds()).toEqual([])
    await keepOne(seatMatch('new'))
    await resendKeptSeatMatches()
    expect(sentIds()).toEqual(['new'])
    expect(await keptIds()).toEqual(['old'])
  })

  it('★ 写真を上げている間に別の会社でログインされたら、記録は送らずに残す', async () => {
    await keepOne(seatMatch('a'), photo)
    api.uploadFacePhoto.mockImplementationOnce(async () => {
      adminToken = ADMIN_B
      return PHOTO_URL
    })
    await openPage()
    expect(api.postFaceEvent).not.toHaveBeenCalled()
    expect((await kept())[0]).toMatchObject({ photo: null, event: { photo_url: PHOTO_URL } })
  })

  it('★ 席のテナントが一度も分かっていなければ、溜めるが送らない', async () => {
    localStorage.clear()
    getManagerJwt.mockResolvedValue(null)
    await keepOne(seatMatch('a'))
    getManagerJwt.mockResolvedValue(SEAT_JWT)
    expect(warn).toHaveBeenCalledWith('[face-event] 席のテナントが分からないので、溜めた記録は送り直せません')
    await openPage()
    expect(api.postFaceEvent).not.toHaveBeenCalled()
    expect((await kept())[0]!.tenant).toBeNull()
  })

  it('テナントの無い鍵・localStorage が使えない環境では、分からない扱いにする', async () => {
    await openPage()
    getManagerJwt.mockResolvedValue(jwt({ sub: 'seat' }))
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('denied') } })
    await keepOne(seatMatch('a'))
    vi.unstubAllGlobals()
    expect((await kept())[0]!.tenant).toBeNull()
  })

  it('★ リセットで、覚えたテナントも消す', async () => {
    await clearKeptSeatMatches()
    expect(localStorage.getItem('alc_seat_tenant_id')).toBeNull()
  })
})
