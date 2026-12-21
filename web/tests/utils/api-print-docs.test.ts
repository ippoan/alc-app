// api.ts — 日報・ETC の印刷とプリンターの口 (Refs ippoan/alc-app#1191)。固定するのは:
//   1. 一覧・PDF は /api/proxy 経由 (キオスクはキオスクの鍵)
//   2. この端末のプリンターは管理者ログインがあっても**キオスクの鍵だけ**で読む
//   3. 管理画面の一覧・保存は管理者の JWT で same-origin の server route を叩く
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  initApi, getDeviceVehicles, listRecentPrintDocs, fetchPrintDocPdf, getDevicePrinter,
  requestRemotePrint, listDevicePrinters, saveDevicePrinter,
  requestPrinterInfo, getPrinterModelSetting, savePrinterModelSetting,
} from '~/utils/api'
import { browserJwt, plainDeviceJwt } from '../helpers/dummy-jwt'

const API_BASE = 'https://api.example.test'
const ADMIN_JWT = browserJwt()
const KIOSK_JWT = plainDeviceJwt('alarm:kiosk')

let fetchMock: ReturnType<typeof vi.fn>
const okJson = (body: unknown) => ({
  ok: true, status: 200, statusText: 'OK',
  text: async () => JSON.stringify(body), json: async () => body,
})

function sent(n = 0) {
  const [url, init] = fetchMock.mock.calls[n] as [string, RequestInit | undefined]
  return { url, method: init?.method, bearer: new Headers(init?.headers).get('Authorization'), body: init?.body }
}

beforeEach(() => {
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
})

const kioskOnly = () => initApi(API_BASE, () => null, () => 'tenant', undefined, async () => KIOSK_JWT)
const adminAndKiosk = () => initApi(API_BASE, () => ADMIN_JWT, () => 'tenant', undefined, async () => KIOSK_JWT)

describe('listRecentPrintDocs', () => {
  it('キオスクの鍵で /api/proxy/api/dtako/print-docs/recent?minutes=60 を読み docs を返す', async () => {
    kioskOnly()
    fetchMock.mockResolvedValue(okJson({ docs: [{ unko_no: '1' }] }))
    expect(await listRecentPrintDocs()).toEqual([{ unko_no: '1' }])
    expect(sent().url).toBe('/api/proxy/dtako/print-docs/recent?minutes=60')
    expect(sent().bearer).toBe(`Bearer ${KIOSK_JWT}`)
  })
  it('分数を渡せる', async () => {
    kioskOnly()
    fetchMock.mockResolvedValue(okJson({ docs: [] }))
    expect(await listRecentPrintDocs(30)).toEqual([])
    expect(sent().url).toBe('/api/proxy/dtako/print-docs/recent?minutes=30')
  })
  it('管理画面 (scope admin) は管理者の JWT で読む', async () => {
    adminAndKiosk()
    fetchMock.mockResolvedValue(okJson({ docs: [] }))
    expect(await listRecentPrintDocs(10080, 'admin')).toEqual([])
    expect(sent().url).toBe('/api/proxy/dtako/print-docs/recent?minutes=10080')
    expect(sent().bearer).toBe(`Bearer ${ADMIN_JWT}`)
  })
})

describe('getDeviceVehicles', () => {
  it('キオスクの鍵で /api/proxy/tenko/device-vehicles を読み登録番号を返す', async () => {
    kioskOnly()
    fetchMock.mockResolvedValue(okJson({ registration_numbers: ['佐賀100あ6572'] }))
    expect(await getDeviceVehicles()).toEqual(['佐賀100あ6572'])
    expect(sent().url).toBe('/api/proxy/tenko/device-vehicles')
    expect(sent().bearer).toBe(`Bearer ${KIOSK_JWT}`)
  })
})

describe('fetchPrintDocPdf', () => {
  it('PDF をバイト列で返す', async () => {
    kioskOnly()
    fetchMock.mockResolvedValue(new Response(new Uint8Array([0x25, 0x50]), { status: 200 }))
    expect(await fetchPrintDocPdf('123', 'etc')).toEqual(new Uint8Array([0x25, 0x50]))
    expect(sent().url).toBe('/api/proxy/dtako/print-docs/123/etc')
    expect(sent().bearer).toBe(`Bearer ${KIOSK_JWT}`)
  })
  it('管理画面 (scope admin) は管理者の JWT で読む', async () => {
    adminAndKiosk()
    fetchMock.mockResolvedValue(new Response(new Uint8Array([0x25]), { status: 200 }))
    expect(await fetchPrintDocPdf('123', 'daily', 'admin')).toEqual(new Uint8Array([0x25]))
    expect(sent().bearer).toBe(`Bearer ${ADMIN_JWT}`)
  })
  it('失敗は status 付きの Error', async () => {
    kioskOnly()
    fetchMock.mockResolvedValueOnce(new Response('x', { status: 404 }))
    await expect(fetchPrintDocPdf('123', 'daily')).rejects.toMatchObject({ status: 404, message: 'API エラー (404): x' })
    // 本文の error を理由にする。error が無い JSON・空の本文
    fetchMock.mockResolvedValueOnce(new Response('{"error":"not_found"}', { status: 404 }))
    await expect(fetchPrintDocPdf('123', 'daily')).rejects.toMatchObject({ status: 404, message: 'API エラー (404): not_found' })
    fetchMock.mockResolvedValueOnce(new Response('{"error":""}', { status: 502 }))
    await expect(fetchPrintDocPdf('123', 'daily')).rejects.toMatchObject({ message: 'API エラー (502): {"error":""}' })
    fetchMock.mockResolvedValueOnce(new Response('null', { status: 500 }))
    await expect(fetchPrintDocPdf('123', 'daily')).rejects.toMatchObject({ message: 'API エラー (500): null' })
    fetchMock.mockResolvedValueOnce(new Response('', { status: 503 }))
    await expect(fetchPrintDocPdf('123', 'daily')).rejects.toMatchObject({ message: 'API エラー (503)' })
    // 本文が読めなくても status だけで投げる
    const broken = new Response('x', { status: 504 })
    vi.spyOn(broken, 'text').mockRejectedValueOnce(new Error('aborted'))
    fetchMock.mockResolvedValueOnce(broken)
    await expect(fetchPrintDocPdf('123', 'daily')).rejects.toMatchObject({ status: 504, message: 'API エラー (504)' })
  })
})

describe('getDevicePrinter', () => {
  it('管理者ログインがあってもキオスクの鍵で読む', async () => {
    adminAndKiosk()
    fetchMock.mockResolvedValue(okJson({ printer: '192.168.1.20:631', sides: 'two-sided-short-edge', fit: false, auto: true, protocol: 'lpr' }))
    expect(await getDevicePrinter()).toEqual({ printer: '192.168.1.20:631', sides: 'two-sided-short-edge', fit: false, auto: true, protocol: 'lpr' })
    expect(sent().url).toBe('/api/proxy/device/printer')
    expect((fetchMock.mock.calls[0]![1] as RequestInit).credentials).toBe('omit')
    expect(sent().bearer).toBe(`Bearer ${KIOSK_JWT}`)
  })
  it('未設定・欄が無い は null、sides が無い・知らない値は片面、fit が無い (古い auth-worker) は縮小する・auto が無い・true でなければ自動印刷しない、protocol が無い・知らない値は IPP', async () => {
    kioskOnly()
    fetchMock.mockResolvedValueOnce(okJson({ printer: null, sides: 'x', fit: true, auto: 'yes', protocol: 'smb' })).mockResolvedValueOnce(okJson({}))
    expect(await getDevicePrinter()).toEqual({ printer: null, sides: 'one-sided', fit: true, auto: false, protocol: 'ipp' })
    expect(await getDevicePrinter()).toEqual({ printer: null, sides: 'one-sided', fit: true, auto: false, protocol: 'ipp' })
  })
  it('キオスクの鍵が無ければ投げる (getter 無し / null)', async () => {
    initApi(API_BASE, () => ADMIN_JWT)
    await expect(getDevicePrinter()).rejects.toThrow('端末の登録が必要です')
    initApi(API_BASE, () => ADMIN_JWT, undefined, undefined, async () => null)
    await expect(getDevicePrinter()).rejects.toThrow('端末の登録が必要です')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('listDevicePrinters / saveDevicePrinter', () => {
  it('管理者の JWT で /api/device-printers を読み devices を返す', async () => {
    adminAndKiosk()
    fetchMock.mockResolvedValue(okJson({ devices: [{ device_id: 'alarm:a', label: null, printer: null }] }))
    expect(await listDevicePrinters()).toEqual([{ device_id: 'alarm:a', label: null, printer: null }])
    expect(sent()).toMatchObject({ url: '/api/device-printers', method: 'GET', bearer: `Bearer ${ADMIN_JWT}` })
  })
  it('保存は POST {device_id, printer}', async () => {
    adminAndKiosk()
    fetchMock.mockResolvedValue(okJson({ ok: true }))
    await saveDevicePrinter('alarm:a', null, 'two-sided-long-edge', false, true, 'lpr')
    expect(sent()).toMatchObject({ url: '/api/device-printers', method: 'POST', bearer: `Bearer ${ADMIN_JWT}` })
    expect(JSON.parse(sent().body as string)).toEqual({ device_id: 'alarm:a', printer: null, sides: 'two-sided-long-edge', fit: false, auto: true, protocol: 'lpr' })
  })
  it('ログインが無ければ投げる', async () => {
    kioskOnly()
    await expect(listDevicePrinters()).rejects.toThrow('ログインが必要です')
    await expect(saveDevicePrinter('alarm:a', null, 'one-sided', true, false, 'ipp')).rejects.toThrow('ログインが必要です')
  })
})

describe('requestRemotePrint', () => {
  it('管理者の JWT で /api/printers/remote-print に命令を出し id を返す。ログインが無ければ投げる', async () => {
    adminAndKiosk()
    fetchMock.mockResolvedValue(okJson({ id: 'cmd1' }))
    expect(await requestRemotePrint('alarm:a', '12', 'etc', '佐賀100あ1')).toEqual({ id: 'cmd1' })
    expect(sent()).toMatchObject({ url: '/api/printers/remote-print', method: 'POST', bearer: `Bearer ${ADMIN_JWT}` })
    expect(JSON.parse(sent().body as string)).toEqual({ device_id: 'alarm:a', unko_no: '12', kind: 'etc', label: '佐賀100あ1' })
    kioskOnly()
    await expect(requestRemotePrint('alarm:a', '12', 'etc', 'x')).rejects.toThrow('ログインが必要です')
  })
})

describe('requestPrinterInfo', () => {
  it('管理者の JWT で /api/printers/printer-info に命令を出し id を返す (宛先は送らない)。ログインが無ければ投げる', async () => {
    adminAndKiosk()
    fetchMock.mockResolvedValue(okJson({ id: 'cmd2' }))
    expect(await requestPrinterInfo('alarm:a')).toEqual({ id: 'cmd2' })
    expect(sent()).toMatchObject({ url: '/api/printers/printer-info', method: 'POST', bearer: `Bearer ${ADMIN_JWT}` })
    expect(JSON.parse(sent().body as string)).toEqual({ device_id: 'alarm:a' })
    kioskOnly()
    await expect(requestPrinterInfo('alarm:a')).rejects.toThrow('ログインが必要です')
  })
})

describe('getPrinterModelSetting / savePrinterModelSetting (機種ごとの共有設定)', () => {
  it('★ 管理者の JWT で機種名を query に読み、端末の設定と同じ正規化で返す。無ければ null', async () => {
    adminAndKiosk()
    fetchMock
      .mockResolvedValueOnce(okJson({ model: 'iR-ADV C3530 III', setting: { protocol: 'lpr', sides: 'two-sided-long-edge', fit: false, updated_at: 'x' } }))
      .mockResolvedValueOnce(okJson({ model: 'x', setting: { protocol: 'smb', sides: 'x' } }))
      .mockResolvedValueOnce(okJson({ model: 'x', setting: null }))
    expect(await getPrinterModelSetting('iR-ADV C3530 III')).toEqual({ protocol: 'lpr', sides: 'two-sided-long-edge', fit: false })
    expect(sent()).toMatchObject({ url: '/api/printer-models?model=iR-ADV+C3530+III', method: 'GET', bearer: `Bearer ${ADMIN_JWT}` })
    expect(await getPrinterModelSetting('x')).toEqual({ protocol: 'ipp', sides: 'one-sided', fit: true })
    expect(await getPrinterModelSetting('x')).toBeNull()
  })
  it('保存は POST {model, protocol, sides, fit}', async () => {
    adminAndKiosk()
    fetchMock.mockResolvedValue(okJson({ ok: true }))
    await savePrinterModelSetting('M1', { protocol: 'lpr', sides: 'one-sided', fit: false })
    expect(sent()).toMatchObject({ url: '/api/printer-models', method: 'POST', bearer: `Bearer ${ADMIN_JWT}` })
    expect(JSON.parse(sent().body as string)).toEqual({ model: 'M1', protocol: 'lpr', sides: 'one-sided', fit: false })
  })
  it('ログインが無ければ投げる', async () => {
    kioskOnly()
    await expect(getPrinterModelSetting('M1')).rejects.toThrow('ログインが必要です')
    await expect(savePrinterModelSetting('M1', { protocol: 'ipp', sides: 'one-sided', fit: true })).rejects.toThrow('ログインが必要です')
  })
})
