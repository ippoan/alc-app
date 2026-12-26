// 「携帯で点呼」の口 (Refs ippoan/alc-app#1237): どの鍵で・どの道を通るか。値はすべて合成値
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MANAGER_DEVICE_AUTH_FAILED_MESSAGE, claimEmployeePhone, createEmployeePhoneCode, deleteEmployeePhone, getPhoneTenkoValues, initApi, listAllEmployeePhones, listEmployeePhones, verifyPhoneTenkoAnswers,
} from '~/utils/api'

const fetchSpy = vi.fn()
const json = (body: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status })
/** 管理者のログインが残った点呼端末 */
const init = (admin: string | null, kiosk: string | null) =>
  initApi('https://api.test', () => admin, () => 't1', async () => {}, async () => kiosk)
const sent = () => fetchSpy.mock.calls.map(([url, i]) => ({
  url: String(url).replace(/^https?:\/\/[^/]+/, ''), method: i?.method ?? 'GET', auth: new Headers(i?.headers).get('authorization'), body: i?.body ? JSON.parse(i.body) : undefined,
}))

beforeEach(() => {
  fetchSpy.mockReset()
  vi.stubGlobal('fetch', fetchSpy)
})
afterEach(() => { vi.unstubAllGlobals() })

describe('携帯で点呼の口', () => {
  it('★ 登録の QR・一覧・削除は、管理者のログインで送る', async () => {
    init('ADMIN', 'KIOSK')
    fetchSpy.mockResolvedValueOnce(json([])).mockResolvedValueOnce(json({ code: 'C' })).mockResolvedValueOnce(json(null, 204))
    expect(await listEmployeePhones('e/1')).toEqual([])
    expect(await createEmployeePhoneCode('e1')).toEqual({ code: 'C' })
    await deleteEmployeePhone('p1')
    expect(sent()).toMatchObject([
      { url: '/api/proxy/employee-phones?employee_id=e%2F1', method: 'GET', auth: 'Bearer ADMIN' },
      { url: '/api/proxy/employee-phones/register-codes', method: 'POST', auth: 'Bearer ADMIN', body: { employee_id: 'e1' } },
      { url: '/api/proxy/employee-phones/p1', method: 'DELETE', auth: 'Bearer ADMIN' },
    ])
  })

  it('★ 全員分の一覧は、運行管理者席の鍵で読める。キオスクの鍵には倒れない', async () => {
    initApi('https://api.test', () => null, () => 't1', async () => {}, async () => 'KIOSK', async () => 'SEAT')
    fetchSpy.mockResolvedValueOnce(json([]))
    expect(await listAllEmployeePhones()).toEqual([])
    expect(sent()).toMatchObject([{ url: '/api/proxy/employee-phones/overview', method: 'GET', auth: 'Bearer SEAT' }])
  })

  it('★ 値と検算は、管理者のログインが残っていても端末の鍵で送る', async () => {
    init('ADMIN', 'KIOSK')
    fetchSpy.mockResolvedValueOnce(json({ now_ms: 1, values: [] })).mockResolvedValueOnce(json({ results: [{ index: 0, status: 90 }] }))
    expect(await getPhoneTenkoValues()).toEqual({ now_ms: 1, values: [] })
    const answers = [{ value: 'v', status: 1, nonce: 'n', mac: 'm' }]
    expect(await verifyPhoneTenkoAnswers(answers)).toEqual([{ index: 0, status: 90 }])
    expect(sent()[1]!.body).toEqual({ answers })
    fetchSpy.mockResolvedValueOnce(json({ results: [] }))
    await verifyPhoneTenkoAnswers(answers, 'CARD')
    expect(sent()[2]!.body).toEqual({ answers, card_id: 'CARD' })
    expect(sent()).toMatchObject([
      { url: '/api/proxy/phone-tenko/values', auth: 'Bearer KIOSK' },
      { url: '/api/proxy/phone-tenko/verify', method: 'POST', auth: 'Bearer KIOSK', body: { answers } },
      { url: '/api/proxy/phone-tenko/verify' },
    ])
  })

  it('★ 席の値と検算は、ログインが残っていても席の鍵で送る。席の鍵が取れなければ、ほかの鍵へ落とさず投げる', async () => {
    const seat = vi.fn<() => Promise<string | null>>(async () => 'SEAT')
    initApi('https://api.test', () => 'ADMIN', () => 't1', async () => {}, async () => 'KIOSK', seat)
    fetchSpy.mockResolvedValueOnce(json({ now_ms: 1, values: [] })).mockResolvedValueOnce(json({ results: [] }))
    await getPhoneTenkoValues('seat')
    await verifyPhoneTenkoAnswers([], undefined, 'seat')
    expect(sent()).toMatchObject([
      { url: '/api/proxy/phone-tenko/values', method: 'GET', auth: 'Bearer SEAT' },
      { url: '/api/proxy/phone-tenko/verify', method: 'POST', auth: 'Bearer SEAT' },
    ])
    seat.mockResolvedValue(null)
    await expect(getPhoneTenkoValues('seat')).rejects.toThrow(MANAGER_DEVICE_AUTH_FAILED_MESSAGE)
    // 席の鍵の取り方が渡されていない画面
    init('ADMIN', 'KIOSK')
    await expect(getPhoneTenkoValues('seat')).rejects.toThrow(MANAGER_DEVICE_AUTH_FAILED_MESSAGE)
    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })

  it('★ 血圧測定台は測定台の鍵で送る。測定台の鍵の無い画面ではキオスクの鍵', async () => {
    initApi('https://api.test', () => null, () => 't1', async () => {}, async () => 'KIOSK', async () => 'SEAT', async () => 'BP')
    fetchSpy.mockResolvedValueOnce(json({ now_ms: 1, values: [] })).mockResolvedValueOnce(json({ results: [] }))
    await getPhoneTenkoValues('bp')
    await verifyPhoneTenkoAnswers([], undefined, 'bp')
    expect(sent().map(s => s.auth)).toEqual(['Bearer BP', 'Bearer BP'])
    init(null, 'KIOSK')
    fetchSpy.mockResolvedValueOnce(json({ now_ms: 1, values: [] }))
    await getPhoneTenkoValues('bp')
    expect(sent()[2]!.auth).toBe('Bearer KIOSK')
  })

  it('★ 携帯の受け取りは proxy も鍵も使わない。失敗は status を載せて投げる', async () => {
    init('ADMIN', 'KIOSK')
    fetchSpy.mockResolvedValueOnce(json({ tenant_id: 'T', phone_id: 'P', key: 'K' })).mockResolvedValueOnce(json('gone', 410))
    expect(await claimEmployeePhone('C', 'Model X')).toEqual({ tenant_id: 'T', phone_id: 'P', key: 'K' })
    expect(sent()).toEqual([{ url: '/api/employee-phones/claim', method: 'POST', auth: null, body: { code: 'C', label: 'Model X' } }])
    await expect(claimEmployeePhone('C', 'Model X')).rejects.toMatchObject({ status: 410 })
  })
})
