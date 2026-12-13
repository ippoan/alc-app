// システム管理者の画面の「開発用の記録」(Refs ippoan/alc-app#983)。
//
// 開発用が選ばれていて、**ログインの鍵 (admin JWT) で送る要求だけ** に X-Dev-Axis: 1 が付く。
// 端末の鍵で送る要求・運行管理者席 / 測定台の scope には付けない。本番 (既定) では何も付かない。
// サーバーが開発用の間の書き込みを 403 dev_axis_read_only で断ったら案内の文言に置き換える。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  initApi, getEmployees, getFaceData, listSchedules, uploadFacePhoto, fetchFacePhoto, createSchedule,
  listCallRecordings, getTenkoSettings, updateTenkoSettings, batchCreateSchedules, updateSchedule, deleteSchedule,
  getSchedule, listBaselines, getBaseline, createBaseline, updateBaseline, deleteBaseline,
} from '~/utils/api'
import { DEV_AXIS_READ_ONLY_MESSAGE, setAdminDevAxis } from '~/utils/admin-dev-axis'
import { noteDeviceToken, type DeviceTokenKind } from '~/utils/token-selection'
import { browserJwt, devDeviceJwt, plainDeviceJwt } from '../helpers/dummy-jwt'

const API_BASE = 'https://api.example.test'
const ADMIN_JWT = browserJwt()
const DEV_KIOSK_JWT = devDeviceJwt('dev-kiosk')
const PLAIN_KIOSK_JWT = plainDeviceJwt('kiosk')
const KINDS: DeviceTokenKind[] = ['kiosk', 'manager-device', 'bp-station']

let fetchMock: ReturnType<typeof vi.fn>

function okJson(body: unknown = {}) {
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    text: async () => JSON.stringify(body),
    json: async () => body,
    blob: async () => new Blob(['x']),
  }
}

function errorRes(status: number, body: string) {
  return { ok: false, status, statusText: 'NG', text: async () => body, json: async () => ({}) }
}

/** n 番目の fetch の [url, Authorization, X-Dev-Axis]。 */
function sent(n = 0): { url: string, bearer: string | null, devAxis: string | null } {
  const [url, init] = fetchMock.mock.calls[n] as [string, RequestInit | undefined]
  const h = new Headers(init?.headers)
  return { url, bearer: h.get('Authorization'), devAxis: h.get('X-Dev-Axis') }
}

beforeEach(() => {
  fetchMock = vi.fn().mockResolvedValue(okJson({ url: 'https://files.example.test/x' }))
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:x') }))
})

afterEach(() => {
  vi.unstubAllGlobals()
  setAdminDevAxis(false)
  for (const kind of KINDS) noteDeviceToken(kind, null)
  localStorage.clear()
})

function initWithAdmin() {
  initApi(API_BASE, () => ADMIN_JWT, () => 'test-tenant', undefined,
    async () => PLAIN_KIOSK_JWT, async () => 'manager-jwt', async () => 'bp-jwt')
}

describe('request() — ログインの鍵の分岐', () => {
  it('★ 開発用を選ぶと admin JWT の要求に X-Dev-Axis: 1 が付く', async () => {
    initWithAdmin()
    setAdminDevAxis(true)
    await getEmployees()
    expect(sent().bearer).toBe(`Bearer ${ADMIN_JWT}`)
    expect(sent().devAxis).toBe('1')
  })

  it('★ 本番に戻すと付かない (既定の挙動は変わらない)', async () => {
    initWithAdmin()
    setAdminDevAxis(true)
    setAdminDevAxis(false)
    await getEmployees()
    expect(sent().bearer).toBe(`Bearer ${ADMIN_JWT}`)
    expect(sent().devAxis).toBeNull()
  })

  it('運行管理者席・測定台の scope には付けない (admin JWT で送っても)', async () => {
    initWithAdmin()
    setAdminDevAxis(true)
    await getTenkoSettings()
    await getFaceData()
    expect(sent(0).bearer).toBe(`Bearer ${ADMIN_JWT}`)
    expect(sent(0).devAxis).toBeNull()
    expect(sent(1).bearer).toBe(`Bearer ${ADMIN_JWT}`)
    expect(sent(1).devAxis).toBeNull()
  })

  it('★ 端末の鍵で送る要求 (開発用の端末) には付けない', async () => {
    noteDeviceToken('kiosk', DEV_KIOSK_JWT)
    initApi(API_BASE, () => ADMIN_JWT, () => 'test-tenant', undefined, async () => DEV_KIOSK_JWT)
    setAdminDevAxis(true)
    await getEmployees()
    expect(sent().bearer).toBe(`Bearer ${DEV_KIOSK_JWT}`)
    expect(sent().devAxis).toBeNull()
  })

  it('★ 403 dev_axis_read_only は「本番に切り替えてください」の案内にする', async () => {
    initWithAdmin()
    setAdminDevAxis(true)
    fetchMock.mockResolvedValueOnce(errorRes(403, '{"error":"dev_axis_read_only"}'))
    await expect(createSchedule({} as never)).rejects.toThrow(DEV_AXIS_READ_ONLY_MESSAGE)
  })

  it('★ 端末の鍵の経路の 403 dev_axis_read_only も同じ案内 (status も 403)', async () => {
    noteDeviceToken('kiosk', DEV_KIOSK_JWT)
    initApi(API_BASE, () => ADMIN_JWT, () => 'test-tenant', undefined, async () => DEV_KIOSK_JWT)
    fetchMock.mockResolvedValueOnce(errorRes(403, '{"error":"dev_axis_read_only"}'))
    await expect(getEmployees()).rejects.toMatchObject({ message: DEV_AXIS_READ_ONLY_MESSAGE, status: 403 })
  })

  it('他の 403・他の status はそのまま', async () => {
    initWithAdmin()
    fetchMock.mockResolvedValueOnce(errorRes(403, '{"error":"forbidden"}'))
    await expect(getEmployees()).rejects.toThrow('API エラー (403): {"error":"forbidden"}')
    fetchMock.mockResolvedValueOnce(errorRes(500, 'dev_axis_read_only'))
    await expect(getEmployees()).rejects.toThrow('API エラー (500): dev_axis_read_only')
  })

  it('message を持たない失敗はそのまま投げ直す', async () => {
    initWithAdmin()
    fetchMock.mockRejectedValueOnce('boom')
    await expect(getEmployees()).rejects.toBe('boom')
    fetchMock.mockRejectedValueOnce(null)
    await expect(getEmployees()).rejects.toBeNull()
  })
})

describe('運行管理者の画面 (切替は運行管理者の画面でも出す)', () => {
  it('★ 本番の席で開発用を選ぶと、ログインの鍵で送る \'tenko-monitor\' の要求に X-Dev-Axis: 1 が付く', async () => {
    initWithAdmin()
    setAdminDevAxis(true)
    await listCallRecordings('s1')
    expect(sent().bearer).toBe(`Bearer ${ADMIN_JWT}`)
    expect(sent().devAxis).toBe('1')
  })

  it('★ \'manager-device\' の口 (超過の分数の保存) には開発用を選んでいても付けない (本番の記録のまま)', async () => {
    initWithAdmin()
    setAdminDevAxis(true)
    await updateTenkoSettings({ overdue_minutes: 30 })
    expect(sent().bearer).toBe(`Bearer ${ADMIN_JWT}`)
    expect(sent().devAxis).toBeNull()
  })

  it('★ 管理者ログインの無い席の \'manager-device\' の口は席の鍵で送り、付けない', async () => {
    initApi(API_BASE, () => null, () => 'test-tenant', undefined,
      async () => PLAIN_KIOSK_JWT, async () => 'manager-jwt', async () => 'bp-jwt')
    setAdminDevAxis(true)
    await getTenkoSettings()
    expect(sent().bearer).toBe('Bearer manager-jwt')
    expect(sent().devAxis).toBeNull()
  })
})

describe('予定の口 (開発用の記録のときは開発用の予定を読み書きする)', () => {
  const SCHEDULE_CALLS: [string, () => Promise<unknown>][] = [
    ['listSchedules', () => listSchedules()],
    ['getSchedule', () => getSchedule('s1')],
    ['createSchedule', () => createSchedule({} as never)],
    ['batchCreateSchedules', () => batchCreateSchedules([])],
    ['updateSchedule', () => updateSchedule('s1', {} as never)],
    ['deleteSchedule', () => deleteSchedule('s1')],
  ]

  it.each(SCHEDULE_CALLS)('★ 開発用: %s はログインの鍵 + X-Dev-Axis: 1', async (_name, call) => {
    initWithAdmin()
    setAdminDevAxis(true)
    await call()
    expect(sent().url).toContain('/tenko/schedules')
    expect(sent().bearer).toBe(`Bearer ${ADMIN_JWT}`)
    expect(sent().devAxis).toBe('1')
  })

  it.each(SCHEDULE_CALLS)('★ 開発用の席 (席の鍵が dev) でも開発用を選べば %s はログインの鍵 + X-Dev-Axis: 1', async (_name, call) => {
    noteDeviceToken('manager-device', devDeviceJwt('dev-manager'))
    initApi(API_BASE, () => ADMIN_JWT, () => 'test-tenant', undefined,
      async () => PLAIN_KIOSK_JWT, async () => devDeviceJwt('dev-manager'), async () => 'bp-jwt')
    setAdminDevAxis(true)
    await call()
    expect(sent().bearer).toBe(`Bearer ${ADMIN_JWT}`)
    expect(sent().devAxis).toBe('1')
  })

  it.each(SCHEDULE_CALLS)('★ 本番: %s は今までどおり席の鍵 (管理者ログインが無い席) で、付けない', async (_name, call) => {
    initApi(API_BASE, () => null, () => 'test-tenant', undefined,
      async () => PLAIN_KIOSK_JWT, async () => 'manager-jwt', async () => 'bp-jwt')
    await call()
    expect(sent().bearer).toBe('Bearer manager-jwt')
    expect(sent().devAxis).toBeNull()
  })

  it.each([
    ['getTenkoSettings', () => getTenkoSettings()],
    ['updateTenkoSettings', () => updateTenkoSettings({ overdue_minutes: 30 })],
  ] as [string, () => Promise<unknown>][])('★ 開発用でも %s は席の鍵の口のまま (超過の分数は共通)', async (_name, call) => {
    initApi(API_BASE, () => null, () => 'test-tenant', undefined,
      async () => PLAIN_KIOSK_JWT, async () => 'manager-jwt', async () => 'bp-jwt')
    setAdminDevAxis(true)
    await call()
    expect(sent().bearer).toBe('Bearer manager-jwt')
    expect(sent().devAxis).toBeNull()
  })
})

describe('健康基準 (本番と開発用で共通の表)', () => {
  it.each([
    ['listBaselines', () => listBaselines()],
    ['listBaselines (tenko-monitor)', () => listBaselines('tenko-monitor')],
    ['getBaseline', () => getBaseline('e1')],
    ['createBaseline', () => createBaseline({} as never)],
    ['updateBaseline', () => updateBaseline('e1', {} as never)],
    ['deleteBaseline', () => deleteBaseline('e1')],
  ])('★ 開発用を選んでいても %s には X-Dev-Axis を付けない (ログインの鍵で送る)', async (_name, call) => {
    initWithAdmin()
    setAdminDevAxis(true)
    await call()
    expect(sent().bearer).toBe(`Bearer ${ADMIN_JWT}`)
    expect(sent().devAxis).toBeNull()
  })
})

describe('proxyRawFetch — 同じ規則', () => {
  it('★ 開発用を選ぶと admin JWT の raw fetch に X-Dev-Axis: 1 が付く / 本番では付かない', async () => {
    initWithAdmin()
    setAdminDevAxis(true)
    await uploadFacePhoto(new Blob(['x']))
    expect(sent(0).bearer).toBe(`Bearer ${ADMIN_JWT}`)
    expect(sent(0).devAxis).toBe('1')
    setAdminDevAxis(false)
    await uploadFacePhoto(new Blob(['x']))
    expect(sent(1).devAxis).toBeNull()
  })

  it('運行管理者席の scope には付けない', async () => {
    initWithAdmin()
    setAdminDevAxis(true)
    await fetchFacePhoto('m1', 'manager-device')
    expect(sent().bearer).toBe(`Bearer ${ADMIN_JWT}`)
    expect(sent().devAxis).toBeNull()
  })

  it('★ 端末の鍵で送る raw fetch には付けない', async () => {
    noteDeviceToken('kiosk', DEV_KIOSK_JWT)
    initApi(API_BASE, () => ADMIN_JWT, () => 'test-tenant', undefined, async () => DEV_KIOSK_JWT)
    setAdminDevAxis(true)
    await uploadFacePhoto(new Blob(['x']))
    expect(sent().bearer).toBe(`Bearer ${DEV_KIOSK_JWT}`)
    expect(sent().devAxis).toBeNull()
  })
})
