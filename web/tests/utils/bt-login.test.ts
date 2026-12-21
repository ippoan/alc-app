import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BT_EXTENSION_ABSENT_MESSAGE, BT_EXTENSION_OLD_MESSAGE, BT_EXTENSION_TIMEOUT_MESSAGE, BT_LOGIN_EXTENSION_ID, BT_LOGIN_STORAGE_KEY,
  btLoginUnsupportedMessage, endBtSession, fetchBtPaired, fetchBtPairUrl, fetchBtToken, loadBtSettings, parseBtPairQr, probeBtPhone, removePrototypeSettings, saveBtSettings, validateBtNumbers,
} from '~/utils/bt-login'

const { askExtension } = vi.hoisted(() => ({ askExtension: vi.fn() }))
vi.mock('~/utils/alc-cam-extension', () => ({ askExtension }))
const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)
const URL_ = 'https://auth.example.com/'
/** でたらめなアドレス */
const ADDRESS = 'AA:BB:CC:00:11:22'
const reply = (r: unknown) => askExtension.mockResolvedValueOnce({ kind: 'reply', reply: r })

beforeEach(() => {
  localStorage.clear()
  fetchMock.mockReset()
  askExtension.mockReset()
})

describe('bt-login 設定', () => {
  const initial = { phone: null, intervalSec: 60, maxMisses: 2 }

  it('★ 無い・読めないときは既定 (携帯なし・60 秒・2 回)', () => {
    expect(loadBtSettings()).toEqual(initial)
    localStorage.setItem(BT_LOGIN_STORAGE_KEY, '{')
    expect(loadBtSettings()).toEqual(initial)
  })

  it('保存した値を読める。範囲の外・形の違う値は既定にする', () => {
    const s = { phone: { address: ADDRESS, name: '携帯' }, intervalSec: 30, maxMisses: 5 }
    saveBtSettings(s)
    expect(loadBtSettings()).toEqual(s)
    localStorage.setItem(BT_LOGIN_STORAGE_KEY, JSON.stringify({ phone: { address: ADDRESS }, intervalSec: 1, maxMisses: '3' }))
    expect(loadBtSettings()).toEqual({ ...initial, phone: { address: ADDRESS, name: '' } })
  })

  it('保存できなくても投げない', () => {
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    expect(() => saveBtSettings(initial)).not.toThrow()
    set.mockRestore()
  })

  it.each([
    [30, 1, null], [180, 5, null],
    [29, 2, '間隔'], [181, 2, '間隔'], [60.5, 2, '間隔'],
    [60, 0, '回数'], [60, 6, '回数'],
  ])('間隔 %s 秒・%s 回の確かめ', (intervalSec, maxMisses, error) => {
    const got = validateBtNumbers({ intervalSec, maxMisses })
    if (error) expect(got).toContain(error)
    else expect(got).toBeNull()
  })
})

describe('bt-login QR でのペアリング', () => {
  it('★ この PC のアドレスと名前から QR の中身を作り、読み戻せる', async () => {
    reply({ ok: true, address: ADDRESS, name: '事務所 PC&1' })
    const got = await fetchBtPairUrl()
    expect(got).toEqual({ ok: true, url: `https://alc.ippoan.org/bt-pair?a=${ADDRESS}&n=${encodeURIComponent('事務所 PC&1')}` })
    expect(askExtension).toHaveBeenCalledWith({ type: 'bt_local' }, 10_000, BT_LOGIN_EXTENSION_ID)
    expect(parseBtPairQr((got as { url: string }).url)).toEqual({ address: ADDRESS })
    reply({ ok: true, address: ADDRESS })
    expect(await fetchBtPairUrl()).toEqual({ ok: true, url: `https://alc.ippoan.org/bt-pair?a=${ADDRESS}&n=` })
  })

  it('PC のアドレスが読めない・形が違うときは失敗にする', async () => {
    const message = 'この PC の Bluetooth を読めませんでした'
    reply({ ok: true })
    expect(await fetchBtPairUrl()).toEqual({ ok: false, absent: false, message })
    reply({ ok: true, address: 'aabbcc' })
    expect(await fetchBtPairUrl()).toMatchObject({ ok: false, message })
    reply({ ok: false, error: 'この PC の Bluetooth がオフです' })
    expect(await fetchBtPairUrl()).toMatchObject({ ok: false, message: 'この PC の Bluetooth がオフです' })
  })

  it.each([
    ['コードだけ', 'ABC123'],
    ['端末登録の QR', 'https://alc.ippoan.org/device-claim?token=x'],
    ['ほかのサイト', `https://example.com/bt-pair?a=${ADDRESS}`],
    ['http', `http://alc.ippoan.org/bt-pair?a=${ADDRESS}`],
    ['下の階層', `https://alc.ippoan.org/bt-pair/x?a=${ADDRESS}`],
  ])('★ %sはペアリング用と見ない', (_name, value) => {
    expect(parseBtPairQr(value)).toBeNull()
  })

  it.each(['', '?a=', '?a=aa:bb:cc:00:11:22', `?a=${ADDRESS}:33`, `?a=x${ADDRESS}`])('★ アドレスの形が違う (%s)', (query) => {
    expect(parseBtPairQr(`https://alc.ippoan.org/bt-pair${query}`)).toEqual({ address: null })
  })

  it('★ 試作の鍵を消す。今の設定は残す。localStorage が使えなくても投げない', () => {
    localStorage.setItem('ble-presence:v1', '{}')
    localStorage.setItem(BT_LOGIN_STORAGE_KEY, '{}')
    removePrototypeSettings()
    expect(localStorage.getItem('ble-presence:v1')).toBeNull()
    expect(localStorage.getItem(BT_LOGIN_STORAGE_KEY)).toBe('{}')
    const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('denied') })
    expect(() => removePrototypeSettings()).not.toThrow()
    remove.mockRestore()
  })
})

describe('bt-login 拡張', () => {
  it('ペアリング済みの機器を読む', async () => {
    const devices = [{ address: ADDRESS, name: '携帯' }]
    reply({ ok: true, devices })
    expect(await fetchBtPaired()).toEqual({ ok: true, devices })
    expect(askExtension).toHaveBeenCalledWith({ type: 'bt_paired' }, 10_000, BT_LOGIN_EXTENSION_ID)
    reply({ ok: true })
    expect(await fetchBtPaired()).toEqual({ ok: true, devices: [] })
    reply({ ok: false })
    expect(await fetchBtPaired()).toEqual({ ok: false, absent: false, message: 'ペアリング済みの機器を読めませんでした' })
  })

  it('★ 携帯を呼び出す。reachable が true のときだけ応答あり', async () => {
    reply({ ok: true, reachable: true, ms: 800 })
    expect(await probeBtPhone(ADDRESS)).toEqual({ ok: true, reachable: true })
    expect(askExtension).toHaveBeenCalledWith({ type: 'bt_probe', address: ADDRESS }, 20_000, BT_LOGIN_EXTENSION_ID)
    reply({ ok: true, reachable: false, ms: 7700 })
    expect(await probeBtPhone(ADDRESS)).toEqual({ ok: true, reachable: false })
    reply({ ok: true })
    expect(await probeBtPhone(ADDRESS)).toEqual({ ok: true, reachable: false })
  })

  it('★ 失敗を文言にする (拡張なし・時間切れ・古い拡張・host の文言・空の返事)', async () => {
    askExtension.mockResolvedValueOnce({ kind: 'absent' })
    expect(await probeBtPhone(ADDRESS)).toEqual({ ok: false, absent: true, message: BT_EXTENSION_ABSENT_MESSAGE })
    askExtension.mockResolvedValueOnce({ kind: 'timeout' })
    expect(await probeBtPhone(ADDRESS)).toEqual({ ok: false, absent: false, message: BT_EXTENSION_TIMEOUT_MESSAGE })
    reply({ ok: false, error: 'unknown' })
    expect(await probeBtPhone(ADDRESS)).toMatchObject({ message: BT_EXTENSION_OLD_MESSAGE })
    reply({ ok: false, error: 'ペアリングされていない機器です' })
    expect(await probeBtPhone(ADDRESS)).toMatchObject({ message: 'ペアリングされていない機器です' })
    reply(null)
    expect(await probeBtPhone(ADDRESS)).toMatchObject({ message: '携帯を呼び出せませんでした' })
  })

  it('Windows 7 では使えない', () => {
    expect(btLoginUnsupportedMessage('Mozilla/5.0 (Windows NT 6.1; Win64; x64) Chrome/109.0.0.0')).toBe('この PC では使えません')
    expect(btLoginUnsupportedMessage('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0.0.0')).toBeNull()
  })
})

describe('bt-login auth-worker', () => {
  it('★ cookie 付きで token を貰う (本文・独自ヘッダなし)。401 = 無い、404 = まだ使えない、ほかは投げる', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 't', expires_in: 600, session_expires_at: 2000 })))
    expect(await fetchBtToken(URL_)).toEqual({ kind: 'ok', token: 't', ttlMs: 600_000, sessionExpiresAtMs: 2_000_000 })
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('https://auth.example.com/bt-login/token')
    expect(init).toMatchObject({ method: 'POST', credentials: 'include' })
    expect(init.headers).toBeUndefined()
    expect(init.body).toBeUndefined()
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 401 }))
    expect(await fetchBtToken(URL_)).toEqual({ kind: 'none' })
    fetchMock.mockResolvedValueOnce(new Response('', { status: 404 }))
    expect(await fetchBtToken(URL_)).toEqual({ kind: 'unavailable' })
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 502 }))
    await expect(fetchBtToken(URL_)).rejects.toThrow('502')
  })

  it('終える。通信が失敗しても投げない', async () => {
    fetchMock.mockRejectedValueOnce(new Error('offline'))
    endBtSession(URL_)
    expect(fetchMock).toHaveBeenCalledWith('https://auth.example.com/bt-login/end', { method: 'POST', credentials: 'include', keepalive: true })
    await Promise.resolve()
  })
})
