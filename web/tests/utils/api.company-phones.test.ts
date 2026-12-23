// 会社の携帯の台帳と対処の記録の口: どの鍵で送るか。値はすべて合成値
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  addCompanyPhoneEvent, initApi, listCompanyPhoneEvents, listCompanyPhones, reportCompanyPhone, setPhoneShareKeyGetter,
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

describe('会社の携帯の口', () => {
  it('★ つないだ 1 台の読み書きは、ログインの無いキオスクの鍵で通る', async () => {
    init(null, 'KIOSK')
    fetchSpy.mockResolvedValueOnce(json({ id: 'p1' })).mockResolvedValueOnce(json([])).mockResolvedValueOnce(json(null, 204)).mockResolvedValueOnce(json(null, 204))
    const body = { device_key: 'a'.repeat(64), phone_number: null, model: 'M', os_version: '10', build: 'b', manager_version: '1', redirect_set: false, wifi_connected: true, connected: true }
    expect(await reportCompanyPhone(body)).toEqual({ id: 'p1' })
    expect(await listCompanyPhoneEvents('p1')).toEqual([])
    await addCompanyPhoneEvent('p1', 'memo', '画面割れ')
    await addCompanyPhoneEvent('p1', 'debugging_off')
    expect(sent()).toMatchObject([
      { url: '/api/proxy/company-phones', method: 'POST', auth: 'Bearer KIOSK', body },
      { url: '/api/proxy/company-phones/p1/events', method: 'GET', auth: 'Bearer KIOSK' },
      { url: '/api/proxy/company-phones/p1/events', method: 'POST', body: { kind: 'memo', detail: '画面割れ' } },
      { url: '/api/proxy/company-phones/p1/events', method: 'POST', body: { kind: 'debugging_off', detail: null } },
    ])
  })

  it('★ 一時鍵があれば、1 台の読み書きはその鍵で送る。一覧と管理画面の記録は管理者のログインのまま', async () => {
    init('ADMIN', 'KIOSK')
    setPhoneShareKeyGetter(() => 'TEMP')
    fetchSpy.mockImplementation(async () => json([]))
    await listCompanyPhoneEvents('p1')
    await addCompanyPhoneEvent('p1', 'synced')
    await listCompanyPhoneEvents('p1', 'admin')
    await listCompanyPhones()
    expect(sent().map(s => s.auth)).toEqual(['Bearer TEMP', 'Bearer TEMP', 'Bearer ADMIN', 'Bearer ADMIN'])
    setPhoneShareKeyGetter(() => null)
  })

  it('★ 電話番号の並ぶ一覧は、管理者のログインで読む', async () => {
    init('ADMIN', 'KIOSK')
    fetchSpy.mockResolvedValueOnce(json([]))
    expect(await listCompanyPhones()).toEqual([])
    expect(sent()).toMatchObject([{ url: '/api/proxy/company-phones', method: 'GET', auth: 'Bearer ADMIN' }])
  })
})
