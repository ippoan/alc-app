// api.ts — 環境センサーの口。一覧と Wi-Fi は管理者の JWT、USB の受け渡しは端末の鍵を先に使う
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { envSensorHistory, exchangeEnvSensorWifi, initApi, listEnvSensors, registerEnvSensor, renameEnvSensor, setEnvSensorWifi, updateEnvSensor } from '~/utils/api'
import { browserJwt, plainDeviceJwt } from '../helpers/dummy-jwt'

const ADMIN = browserJwt()
const KIOSK = plainDeviceJwt('alarm:kiosk')
const SEAT = plainDeviceJwt('alarm:seat')
let fetchMock: ReturnType<typeof vi.fn>
const reply = (body: unknown) => fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body)))
function sent() {
  const [url, init] = fetchMock.mock.lastCall as [string, RequestInit]
  return { url, bearer: new Headers(init.headers).get('Authorization'), body: init.body && JSON.parse(init.body as string) }
}

beforeEach(() => {
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => vi.unstubAllGlobals())

describe('環境センサー', () => {
  it('一覧と Wi-Fi は管理者の JWT で送る。ログインが無ければ送らない', async () => {
    initApi('https://api.example.test', () => ADMIN, () => 't', undefined, async () => KIOSK)
    reply({ devices: [{ id: 'a' }] })
    expect(await listEnvSensors()).toEqual([{ id: 'a' }])
    expect(sent()).toMatchObject({ url: '/api/env-sensor/devices', bearer: `Bearer ${ADMIN}` })
    reply({ rev: 2 })
    expect(await setEnvSensorWifi('a', 'AP', 'pw')).toBe(2)
    expect(sent()).toEqual({ url: '/api/env-sensor/wifi', bearer: `Bearer ${ADMIN}`, body: { id: 'a', ssid: 'AP', password: 'pw' } })
    reply({ ok: true })
    await registerEnvSensor('a', '釧路', 'k')
    expect(sent()).toEqual({ url: '/api/env-sensor/register', bearer: `Bearer ${ADMIN}`, body: { mac: 'a', name: '釧路', token: 'k' } })
    reply({ version: '1' })
    await updateEnvSensor('a')
    expect(sent()).toEqual({ url: '/api/env-sensor/update', bearer: `Bearer ${ADMIN}`, body: { id: 'a' } })
    reply({ ok: true })
    await renameEnvSensor('a', '帯広')
    expect(sent()).toEqual({ url: '/api/env-sensor/rename', bearer: `Bearer ${ADMIN}`, body: { id: 'a', name: '帯広' } })
    reply({ rows: [[1, 20, 50, null]] })
    expect(await envSensorHistory('a', 1, 2, 0)).toEqual([[1, 20, 50, null]])
    expect(sent()).toMatchObject({ url: '/api/env-sensor/history?id=a&from=1&to=2&step=0', bearer: `Bearer ${ADMIN}` })
    for (const token of [() => null, undefined]) {
      initApi('https://api.example.test', token, () => 't', undefined, async () => KIOSK)
      await expect(listEnvSensors()).rejects.toThrow('ログインが必要です')
      await expect(envSensorHistory('a', 1, 2, 0)).rejects.toThrow('ログインが必要です')
      await expect(updateEnvSensor('a')).rejects.toThrow('ログインが必要です')
      await expect(renameEnvSensor('a', 'b')).rejects.toThrow('ログインが必要です')
      await expect(registerEnvSensor('a', 'b', 'c')).rejects.toThrow('ログインが必要です')
      await expect(setEnvSensorWifi('a', 'AP', 'pw')).rejects.toThrow('ログインが必要です')
    }
    expect(fetchMock).toHaveBeenCalledTimes(6)
  })

  it('★ USB の受け渡しは管理者ログインがあっても端末の鍵が先。キオスク → 席 → 管理者の順', async () => {
    const offer = { rev: 1, wifi: { ssid: 'AP', password: '' } }
    initApi('https://api.example.test', () => ADMIN, () => 't', undefined, async () => KIOSK, async () => SEAT)
    reply({ offer })
    expect(await exchangeEnvSensorWifi('0123456789ab', { rev: 0, ok: true })).toEqual(offer)
    expect(sent()).toEqual({ url: '/api/env-sensor/usb', bearer: `Bearer ${KIOSK}`, body: { mac: '0123456789ab', result: { rev: 0, ok: true } } })
    for (const kiosk of [async () => null, undefined]) {
      initApi('https://api.example.test', () => ADMIN, () => 't', undefined, kiosk, async () => SEAT)
      reply({ offer: null })
      expect(await exchangeEnvSensorWifi('0123456789ab', null)).toBeNull()
      expect(sent().bearer).toBe(`Bearer ${SEAT}`)
    }
    initApi('https://api.example.test', () => ADMIN, () => 't')
    reply({ offer: null })
    await exchangeEnvSensorWifi('0123456789ab', null)
    expect(sent().bearer).toBe(`Bearer ${ADMIN}`)
    initApi('https://api.example.test')
    await expect(exchangeEnvSensorWifi('0123456789ab', null)).rejects.toThrow('ログインか端末の登録が必要です')
  })
})
