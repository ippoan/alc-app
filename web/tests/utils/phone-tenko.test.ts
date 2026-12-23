// 「携帯で点呼」の計算と設定 (Refs ippoan/alc-app#1237)。値はすべて合成値
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PHONE_TENKO_EXTENSION_MESSAGE, PHONE_TENKO_STORAGE_KEY, fetchPhoneTenkoStatus, loadPhoneTenkoSettings, parsePhoneTenkoQr,
  phoneTenkoBridge, phoneTenkoDeskMin, phoneTenkoReason, readPhoneTenkoState, savePhoneTenkoSettings,
  toPcClock, verifyPhoneAnswers, type PhoneAnswer,
} from '~/utils/phone-tenko'

const m = vi.hoisted(() => ({ verify: vi.fn(), requestExtension: vi.fn() }))
vi.mock('~/utils/api', async o => ({ ...(await o() as object), verifyPhoneTenkoAnswers: m.verify }))
vi.mock('~/utils/alc-cam-extension', async o => ({ ...(await o() as object), requestExtension: m.requestExtension }))

beforeEach(() => {
  localStorage.clear()
  m.verify.mockReset()
  m.requestExtension.mockReset()
})
afterEach(() => {
  vi.restoreAllMocks()
  delete (window as any).Android
})

describe('設定', () => {
  it('★ 既定はオフ・合わせていない。両方そろうまで基準は出ない', () => {
    expect(loadPhoneTenkoSettings()).toEqual({ enabled: false, deskMin: null })
    expect(phoneTenkoDeskMin({ enabled: true, deskMin: null })).toBeNull()
    expect(phoneTenkoDeskMin({ enabled: false, deskMin: -55 })).toBeNull()
    expect(phoneTenkoDeskMin({ enabled: true, deskMin: -55 })).toBe(-55)
    savePhoneTenkoSettings({ enabled: true, deskMin: -55 })
    expect(loadPhoneTenkoSettings()).toEqual({ enabled: true, deskMin: -55 })
  })
  it.each([['{', false], ['{"enabled":1,"deskMin":5}', false], ['{"enabled":true,"deskMin":-101}', true], ['{"enabled":true,"deskMin":-5.5}', true]])('★ 壊れた値・範囲の外は使わない: %s', (saved, enabled) => {
    localStorage.setItem(PHONE_TENKO_STORAGE_KEY, saved)
    expect(loadPhoneTenkoSettings()).toEqual({ enabled, deskMin: null })
  })
  it('保存できない環境でも投げない', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full') })
    expect(() => savePhoneTenkoSettings({ enabled: true, deskMin: null })).not.toThrow()
  })
})

describe('登録の QR', () => {
  it('★ 出した QR だけを見分ける', () => {
    expect(parsePhoneTenkoQr('https://alc.ippoan.org/phone-tenko-register?c=a%2B%2Fb%3D')).toEqual({ code: 'a+/b=' })
    expect(parsePhoneTenkoQr('https://alc.ippoan.org/phone-tenko-register')).toEqual({ code: '' })
    for (const other of ['CODE', 'https://example.com/phone-tenko-register?c=x', 'https://alc.ippoan.org/device-claim?token=x']) expect(parsePhoneTenkoQr(other)).toBeNull()
  })
})

describe('アプリの橋', () => {
  const full = (state: string) => ({ setPhoneTenkoKey: vi.fn(), unregisterPhoneTenko: vi.fn(), getPhoneTenkoState: () => state })
  it('★ アプリでない・3 つそろわない古いアプリでは null', () => {
    expect(phoneTenkoBridge()).toBeNull()
    for (const missing of ['setPhoneTenkoKey', 'unregisterPhoneTenko', 'getPhoneTenkoState']) {
      ;(window as any).Android = { ...full('{}'), [missing]: undefined }
      expect(phoneTenkoBridge()).toBeNull()
    }
    ;(window as any).Android = full('{}')
    expect(phoneTenkoBridge()).not.toBeNull()
  })
  it('状態を読む。読めなければ登録なし扱いで理由を出す', () => {
    expect(readPhoneTenkoState(full('{"registered":true,"listening":true,"message":null}'))).toEqual({ registered: true, listening: true, message: null })
    expect(readPhoneTenkoState(full('{"message":"オフ"}'))).toEqual({ registered: false, listening: false, message: 'オフ' })
    expect(readPhoneTenkoState(full('x')).message).toContain('アプリを開き直して')
  })
})

describe('拡張', () => {
  it('★ 内部の部品の話は、することに言い換える', () => {
    expect(phoneTenkoReason('Bluetooth がオフです')).toBe('Bluetooth がオフです')
    for (const bad of ['host に繋がりません: x', null, '', 3]) expect(phoneTenkoReason(bad)).toBe(PHONE_TENKO_EXTENSION_MESSAGE)
  })
  it.each([
    [null, false, PHONE_TENKO_EXTENSION_MESSAGE],
    [{ ok: false, error: 'unknown' }, false, PHONE_TENKO_EXTENSION_MESSAGE],
    [{ ok: true, supported: false, message: 'Bluetooth がありません' }, false, 'Bluetooth がありません'],
    [{ ok: true, supported: false, message: null }, false, 'この PC では使えません'],
    [{ ok: true, supported: true, message: 'Bluetooth がオフです' }, true, 'Bluetooth がオフです'],
    [{ ok: true, supported: true, message: null }, true, null],
  ])('★ 使えるかを聞く: %j', async (reply, usable, message) => {
    m.requestExtension.mockResolvedValue(reply)
    expect(await fetchPhoneTenkoStatus()).toEqual({ usable, message })
    expect(m.requestExtension.mock.calls[0]![0]).toEqual({ type: 'phone_tenko_status' })
  })
})

it('サーバーの値の期間を PC の時計に直す', () => {
  expect(toPcClock([{ value: 'v', from_ms: 1000, until_ms: 2000 }], 1500, 9500)).toEqual([{ value: 'v', from_ms: 9000, until_ms: 10_000 }])
})

describe('検算', () => {
  const answer = (mac: string, prev: string | null = null): PhoneAnswer => ({ value: 'new', prev_value: prev, status: 200, nonce: 'n', mac, count: 1, rssi: -50, last_ms: 1 })
  const person = (id: string) => ({ employee_id: id, name: `社員${id}`, nfc_id: null, handle: `h${id}` })
  it('★ 値を替えた直後の答えは 2 通りを試し、通った分だけ返す', async () => {
    m.verify.mockResolvedValue([{ index: 1, ...person('A') }, { index: 9, ...person('X') }])
    const got = await verifyPhoneAnswers([answer('m1', 'old'), answer('m2')])
    expect(m.verify.mock.calls).toEqual([[[
      { value: 'new', status: 200, nonce: 'n', mac: 'm1' },
      { value: 'old', status: 200, nonce: 'n', mac: 'm1' },
      { value: 'new', status: 200, nonce: 'n', mac: 'm2' },
    ]]])
    expect([...got]).toEqual([['m1', person('A')]])
  })
  it('★ 100 件ずつに分ける。無ければ送らない', async () => {
    expect((await verifyPhoneAnswers([])).size).toBe(0)
    expect(m.verify).not.toHaveBeenCalled()
    m.verify.mockResolvedValueOnce([]).mockResolvedValueOnce([{ index: 0, ...person('B') }])
    const got = await verifyPhoneAnswers(Array.from({ length: 101 }, (_, i) => answer(`m${i}`)))
    expect(m.verify.mock.calls.map(c => c[0].length)).toEqual([100, 1])
    expect([...got.keys()]).toEqual(['m100'])
  })
})
