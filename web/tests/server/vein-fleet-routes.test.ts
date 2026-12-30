// `/api/vein-fleet{,/request,/report}` の route が、誰を通し、auth-worker と recorder へ
// **実際に何を送るか**を固定する (Refs ippoan/alc-app#436)。
//
// - report  … キオスクの端末の token だけ + 端末は token の sub + 登録簿との照合 (fail-closed)
// - list    … admin だけ (dev ログインの token も読める)
// - request … admin だけ (合図は何も書き込まないので dev ログインの token も通す)
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import {
  createError,
  createEvent,
  defineEventHandler,
  getHeader,
  getRequestURL,
  getResponseHeader,
  getResponseStatus,
  setResponseHeader,
  type H3Event,
} from 'h3'

const SECRET = 'test-internal-shared-secret-32!!'

/** 署名はダミー (route は署名を見ない。検証は introspect = auth-worker)。 */
function jwt(payload: Record<string, unknown>): string {
  const seg = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')
  return `${seg({ alg: 'HS256', typ: 'JWT' })}.${seg(payload)}.sig`
}

const KIOSK_JWT = jwt({ sub: 'k1', tenant_id: 't1', role: 'device-kiosk', aud: 'device' })
const ADMIN_JWT = jwt({ sub: 'u1', tenant_id: 't1', role: 'admin' })
const DEV_LOGIN_JWT = jwt({ sub: 'u1', tenant_id: 't1', role: 'admin', token_kind: 'dev' })

const KIOSK_CLAIMS = { active: true, tenant_id: 't1', role: 'device-kiosk', sub: 'k1' }
const ADMIN_CLAIMS = { active: true, tenant_id: 't1', role: 'admin', sub: 'u1' }

type Handler = (event: H3Event) => Promise<unknown>
let report: Handler
let list: Handler
let request: Handler
let studyCheck: Handler
let studyResult: Handler
let relearnReset: Handler
let studyPrune: Handler
let pageUpdate: Handler
let seatLogout: Handler
let pageReload: Handler
let seatInfo: Handler
let extensionUpdate: Handler
let windowsLog: Handler
let routerParams: Record<string, string>

let authWorkerFetch: ReturnType<typeof vi.fn>
let recorderFetch: ReturnType<typeof vi.fn>
let body: unknown
let readBodyFails: boolean

/** auth-worker の 2 つの口 (introspect / 登録簿) の応答。`labels` に関数を置くと例外も出せる。 */
let introspect: { claims: unknown, status: number }
let labels: (() => Response) | { json: unknown, status: number }

beforeAll(async () => {
  // server route は Nitro の auto-import に乗っているので、h3 の実物を global に置く
  // (setResponseStatus は Nuxt のテスト環境が自前の auto-import で解決するので置かない)。
  // readBody だけは差し替える (IncomingMessage に body を流し込む代わり)
  vi.stubGlobal('defineEventHandler', defineEventHandler)
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('getHeader', getHeader)
  vi.stubGlobal('getRequestURL', getRequestURL)
  vi.stubGlobal('setResponseHeader', setResponseHeader)
  vi.stubGlobal('readBody', async () => {
    if (readBodyFails) throw new Error('invalid json')
    return body
  })
  report = (await import('../../server/api/vein-fleet/report.post')).default as unknown as Handler
  list = (await import('../../server/api/vein-fleet/index.get')).default as unknown as Handler
  request = (await import('../../server/api/vein-fleet/request.post')).default as unknown as Handler
  studyCheck = (await import('../../server/api/vein-fleet/study-check.post')).default as unknown as Handler
  studyResult = (await import('../../server/api/vein-fleet/study-check/[commandId].get')).default as unknown as Handler
  relearnReset = (await import('../../server/api/vein-fleet/relearn-reset.post')).default as unknown as Handler
  studyPrune = (await import('../../server/api/vein-fleet/study-prune.post')).default as unknown as Handler
  seatInfo = (await import('../../server/api/vein-fleet/seat-manager-info.post')).default as unknown as Handler
  extensionUpdate = (await import('../../server/api/vein-fleet/extension-update.post')).default as unknown as Handler
  windowsLog = (await import('../../server/api/vein-fleet/windows-log.post')).default as unknown as Handler
  pageReload = (await import('../../server/api/vein-fleet/page-reload.post')).default as unknown as Handler
  seatLogout = (await import('../../server/api/vein-fleet/seat-manager-logout.post')).default as unknown as Handler
  pageUpdate = (await import('../../server/api/vein-fleet/page-update.post')).default as unknown as Handler
})

afterAll(() => {
  vi.unstubAllGlobals()
})

beforeEach(() => {
  body = undefined
  readBodyFails = false
  routerParams = {}
  introspect = { claims: KIOSK_CLAIMS, status: 200 }
  labels = { json: { devices: [{ device_id: 'k1', label: '事務所' }, { device_id: 'd2', label: null }] }, status: 200 }
  authWorkerFetch = vi.fn(async (url: string) => {
    if (new URL(url).pathname === '/auth/introspect') {
      return new Response(JSON.stringify(introspect.claims), { status: introspect.status })
    }
    if (typeof labels === 'function') return labels()
    return new Response(JSON.stringify(labels.json), { status: labels.status })
  })
  recorderFetch = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }))
})

function makeEvent(
  method: 'GET' | 'POST',
  path: string,
  opts: { bearer?: string, env?: Record<string, unknown>, headers?: Record<string, string> } = {},
): H3Event {
  const req = new IncomingMessage(new Socket())
  req.method = method
  req.url = path
  req.headers.host = 'alc.example.test'
  const bearer = 'bearer' in opts ? opts.bearer : KIOSK_JWT
  if (bearer) req.headers.authorization = `Bearer ${bearer}`
  Object.assign(req.headers, opts.headers)
  const event = createEvent(req, new ServerResponse(req))
  event.context.params = routerParams
  event.context.cloudflare = {
    env: opts.env ?? {
      INTERNAL_SHARED_SECRET: SECRET,
      AUTH_WORKER: { fetch: authWorkerFetch },
      RECORDER: { fetch: recorderFetch },
    },
  }
  return event
}

type Opts = Parameters<typeof makeEvent>[2]
const reportEvent = (opts?: Opts) => makeEvent('POST', '/api/vein-fleet/report', opts)
const listEvent = (opts?: Opts) => makeEvent('GET', '/api/vein-fleet', { bearer: ADMIN_JWT, ...opts })
const requestEvent = (opts?: Opts) => makeEvent('POST', '/api/vein-fleet/request', { bearer: ADMIN_JWT, ...opts })

/** RECORDER binding の fetch に届いた要求 (1 回だけ)。 */
function forwarded(): { method: string, pathname: string, headers: Record<string, string>, body: string | undefined } {
  expect(recorderFetch).toHaveBeenCalledTimes(1)
  const [url, init] = recorderFetch.mock.calls[0] as [string, { method: string, headers: Record<string, string>, body?: string }]
  return { method: init.method, pathname: new URL(url).pathname, headers: init.headers, body: init.body }
}

/** AUTH_WORKER binding の fetch に届いた登録簿への要求。 */
function labelsCalls(): Array<[string, RequestInit]> {
  return (authWorkerFetch.mock.calls as Array<[string, RequestInit]>).filter(
    ([url]) => new URL(url).pathname === '/internal/device-labels',
  )
}

function expectNoStore(event: H3Event) {
  expect(getResponseHeader(event, 'Content-Type')).toBe('application/json')
  expect(getResponseHeader(event, 'Cache-Control')).toBe('no-store')
}

describe('admin の口 (list / request)', () => {
  it('admin 以外は 403', async () => {
    introspect = { claims: KIOSK_CLAIMS, status: 200 }
    for (const [handler, event] of [[list, listEvent], [request, requestEvent]] as const) {
      await expect(handler(event())).rejects.toMatchObject({ statusCode: 403, statusMessage: '指静脈の一覧は管理者のみ見られます' })
    }
    introspect = { claims: { active: true, role: 'admin' }, status: 200 }
    await expect(list(listEvent())).rejects.toMatchObject({ statusCode: 401 })
    expect(recorderFetch).not.toHaveBeenCalled()
  })

  it('list: recorder の一覧に登録簿のラベルを足す (dev ログインの token も通す)', async () => {
    introspect = { claims: ADMIN_CLAIMS, status: 200 }
    recorderFetch.mockResolvedValueOnce(new Response(JSON.stringify({
      devices: [{ device_id: 'k1', entries: [], reported_at_ms: 1 }, { device_id: 'x', entries: [], reported_at_ms: 0 }],
    })))
    const event = listEvent({ bearer: DEV_LOGIN_JWT })
    expect(await list(event)).toEqual({
      devices: [
        { device_id: 'k1', entries: [], reported_at_ms: 1, label: '事務所' },
        { device_id: 'x', entries: [], reported_at_ms: 0, label: null },
      ],
    })
    const f = forwarded()
    expect(f.method).toBe('GET')
    expect(f.pathname).toBe('/tenants/t1/vein-list-status')
    expect(f.headers.Authorization).toBe(SECRET)
    expectNoStore(event)
  })

  it('list: recorder の 200 以外はそのまま返す', async () => {
    introspect = { claims: ADMIN_CLAIMS, status: 200 }
    recorderFetch.mockResolvedValueOnce(new Response('{"error":"x"}', { status: 500 }))
    const event = listEvent()
    expect(await list(event)).toBe('{"error":"x"}')
    expect(getResponseStatus(event)).toBe(500)
    expect(labelsCalls()).toHaveLength(0)
  })

  it('request: recorder の合図の口へ空の POST を送り、応答をそのまま返す', async () => {
    introspect = { claims: ADMIN_CLAIMS, status: 200 }
    recorderFetch.mockResolvedValueOnce(new Response('{"sent":2}'))
    const event = requestEvent({ bearer: DEV_LOGIN_JWT })
    expect(await request(event)).toBe('{"sent":2}')
    const f = forwarded()
    expect(f.method).toBe('POST')
    expect(f.pathname).toBe('/tenants/t1/vein-list-request')
    expect(f.body).toBe('{}')
    expect(getResponseStatus(event)).toBe(200)
    expectNoStore(event)
  })
})

describe('キオスクの口 (report)', () => {
  const entries = [{ module_id: 10, employee_id: 'e1', approved: true }]

  it('★ 端末は token の sub で決め、body の device_id は上書きする', async () => {
    body = { device_id: 'd2', entries, module_users: 1 }
    const event = reportEvent()
    expect(await report(event)).toBe('{"ok":true}')
    const f = forwarded()
    expect(f.pathname).toBe('/tenants/t1/vein-list-report')
    expect(JSON.parse(f.body!)).toEqual({ device_id: 'k1', entries, module_users: 1 })
    expectNoStore(event)
  })

  it('★ 運行管理者席の鍵 (device-tenko-manager) も通す (Refs ippoan/alc-app#862)', async () => {
    introspect = { claims: { ...KIOSK_CLAIMS, role: 'device-tenko-manager', sub: 'alarm:0123456789abcdef' }, status: 200 }
    body = { entries }
    const event = reportEvent()
    expect(await report(event)).toBe('{"ok":true}')
    expect(JSON.parse(forwarded().body!)).toEqual({ device_id: 'alarm-0123456789abcdef', entries })
  })

  it('キオスク・運行管理者席以外は 403、sub の形が外れていたら 400', async () => {
    for (const role of ['admin', 'member', 'viewer', 'device-tenko', 'device']) {
      introspect = { claims: { ...ADMIN_CLAIMS, role }, status: 200 }
      await expect(report(reportEvent())).rejects.toMatchObject({ statusCode: 403 })
    }
    introspect = { claims: { ...KIOSK_CLAIMS, sub: 'a b' }, status: 200 }
    await expect(report(reportEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: '端末の id がありません' })
    expect(recorderFetch).not.toHaveBeenCalled()
  })

  it('body が無い・配列・壊れていれば 400', async () => {
    for (const b of [undefined, [], 'x']) {
      body = b
      await expect(report(reportEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'body がありません' })
    }
    readBodyFails = true
    await expect(report(reportEvent())).rejects.toMatchObject({ statusCode: 400 })
    expect(recorderFetch).not.toHaveBeenCalled()
  })

  it('★ 登録簿が取れなければ 503 (fail-closed)、載っていない端末は 400', async () => {
    body = { entries }
    labels = { json: {}, status: 500 }
    await expect(report(reportEvent())).rejects.toMatchObject({ statusCode: 503 })
    labels = { json: { devices: [{ device_id: 'd2', label: null }] }, status: 200 }
    await expect(report(reportEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: '登録されていない端末です' })
    expect(recorderFetch).not.toHaveBeenCalled()
  })

  it('★ 鍵で取った端末の token (sub=alarm:<指紋>) は登録簿に照合せず、alarm-<指紋> を端末の id にする', async () => {
    introspect = { claims: { ...KIOSK_CLAIMS, sub: 'alarm:0123456789abcdef' }, status: 200 }
    labels = { json: {}, status: 500 }
    body = { entries }
    expect(await report(reportEvent())).toBe('{"ok":true}')
    expect(JSON.parse(forwarded().body!).device_id).toBe('alarm-0123456789abcdef')
    expect(labelsCalls()).toHaveLength(0)
  })

  it('alarm: の後ろが鍵の指紋の形でなければ、ふつうの sub として扱う (字種で 400)', async () => {
    introspect = { claims: { ...KIOSK_CLAIMS, sub: 'alarm:XYZ' }, status: 200 }
    body = { entries }
    await expect(report(reportEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: '端末の id がありません' })
    expect(recorderFetch).not.toHaveBeenCalled()
  })

  it('recorder の 400 はそのまま返す', async () => {
    body = { entries: [null] }
    recorderFetch.mockResolvedValueOnce(new Response('{"error":"invalid_entries"}', { status: 400 }))
    const event = reportEvent()
    expect(await report(event)).toBe('{"error":"invalid_entries"}')
    expect(getResponseStatus(event)).toBe(400)
  })
})

describe('覚えを確かめる (study-check。Refs ippoan/alc-app#813)', () => {
  const DEV = 'alarm-0123456789abcdef'
  const checkEvent = (opts?: Opts) => makeEvent('POST', '/api/vein-fleet/study-check', { bearer: ADMIN_JWT, ...opts })
  const resultEvent = (commandId: string, opts?: Opts) => {
    routerParams = { commandId }
    return makeEvent('GET', `/api/vein-fleet/study-check/${commandId}`, { bearer: ADMIN_JWT, ...opts })
  }

  it('admin 以外は 403 (POST・GET とも recorder へ送らない)', async () => {
    introspect = { claims: KIOSK_CLAIMS, status: 200 }
    body = { device_id: DEV, id: 12 }
    await expect(studyCheck(checkEvent())).rejects.toMatchObject({ statusCode: 403 })
    await expect(studyResult(resultEvent('c1'))).rejects.toMatchObject({ statusCode: 403 })
    introspect = { claims: { active: true, role: 'admin' }, status: 200 }
    await expect(studyCheck(checkEvent())).rejects.toMatchObject({ statusCode: 401 })
    expect(recorderFetch).not.toHaveBeenCalled()
  })

  it('★ op は vein_study_check に固定、tenant は introspect から (body の op・tenant_id は読まない)', async () => {
    introspect = { claims: ADMIN_CLAIMS, status: 200 }
    body = { device_id: DEV, id: 12, op: 'vein_clear', tenant_id: 'evil', args: { id: 99 } }
    recorderFetch.mockResolvedValueOnce(new Response('{"id":"cmd-1","sent":2}', { status: 202 }))
    const event = checkEvent()
    expect(await studyCheck(event)).toBe('{"id":"cmd-1","sent":2}')
    const f = forwarded()
    expect(f.method).toBe('POST')
    expect(f.pathname).toBe('/tenants/t1/kiosk-command')
    expect(f.headers.Authorization).toBe(SECRET)
    expect(JSON.parse(f.body!)).toEqual({ device_id: DEV, op: 'vein_study_check', args: { id: 12 } })
    expect(getResponseStatus(event)).toBe(202)
    expectNoStore(event)
  })

  it('端末が繋がっていない (recorder 404) はそのまま返す', async () => {
    introspect = { claims: ADMIN_CLAIMS, status: 200 }
    body = { device_id: DEV, id: 12 }
    recorderFetch.mockResolvedValueOnce(new Response('{"error":"kiosk_not_connected"}', { status: 404 }))
    const event = checkEvent()
    expect(await studyCheck(event)).toBe('{"error":"kiosk_not_connected"}')
    expect(getResponseStatus(event)).toBe(404)
  })

  it('★ device_id は 1 台だけ (* と空は不可)、id は整数 10〜100、body が無ければ 400', async () => {
    introspect = { claims: ADMIN_CLAIMS, status: 200 }
    for (const device_id of ['*', '', undefined, 'a b']) {
      body = { device_id, id: 12 }
      await expect(studyCheck(checkEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: '端末を 1 台選んでください' })
    }
    for (const id of [9, 101, 12.5, '12', undefined]) {
      body = { device_id: DEV, id }
      await expect(studyCheck(checkEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'id は 10〜100 で指定してください' })
    }
    for (const b of [undefined, [], 'x']) {
      body = b
      await expect(studyCheck(checkEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'body がありません' })
    }
    readBodyFails = true
    await expect(studyCheck(checkEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'body がありません' })
    expect(recorderFetch).not.toHaveBeenCalled()
  })

  it('GET: 返事があれば中身をそのまま返す (tenant は introspect から)', async () => {
    introspect = { claims: ADMIN_CLAIMS, status: 200 }
    const stored = '{"device_id":"' + DEV + '","received_at_ms":1,"payload":{"done":true}}'
    recorderFetch.mockResolvedValueOnce(new Response(stored))
    const event = resultEvent('cmd-abc-1')
    expect(await studyResult(event)).toBe(stored)
    const f = forwarded()
    expect(f.method).toBe('GET')
    expect(f.pathname).toBe('/tenants/t1/commands/cmd-abc-1/result')
    expect(f.headers.Authorization).toBe(SECRET)
    expect(getResponseStatus(event)).toBe(200)
    expectNoStore(event)
  })

  it('GET: recorder が 404 (まだ返事が無い) なら { pending: true } を 200 で返す。それ以外の失敗はそのまま', async () => {
    introspect = { claims: ADMIN_CLAIMS, status: 200 }
    recorderFetch.mockResolvedValueOnce(new Response('{"error":"not_found"}', { status: 404 }))
    const event = resultEvent('c1')
    expect(await studyResult(event)).toBe('{"pending":true}')
    expect(getResponseStatus(event)).toBe(200)
    expectNoStore(event)
    recorderFetch.mockResolvedValueOnce(new Response('x', { status: 500 }))
    const failed = resultEvent('c2')
    expect(await studyResult(failed)).toBe('x')
    expect(getResponseStatus(failed)).toBe(500)
  })

  it('GET: 命令の id の形が外れていれば 400 (recorder へ送らない)', async () => {
    introspect = { claims: ADMIN_CLAIMS, status: 200 }
    for (const id of ['a.b', '../x', '']) {
      await expect(studyResult(resultEvent(id))).rejects.toMatchObject({ statusCode: 400, statusMessage: '命令の id がありません' })
    }
    expect(recorderFetch).not.toHaveBeenCalled()
  })
})

describe('覚えを消す (relearn-reset。Refs ippoan/alc-app#813)', () => {
  const DEV = 'alarm-0123456789abcdef'
  const resetEvent = (opts?: Opts) => makeEvent('POST', '/api/vein-fleet/relearn-reset', { bearer: ADMIN_JWT, ...opts })

  it('admin 以外は 403、tenant の無い token は 401 (recorder へ送らない)', async () => {
    introspect = { claims: KIOSK_CLAIMS, status: 200 }
    body = { device_id: DEV, id: 11 }
    await expect(relearnReset(resetEvent())).rejects.toMatchObject({ statusCode: 403 })
    introspect = { claims: { active: true, role: 'admin' }, status: 200 }
    await expect(relearnReset(resetEvent())).rejects.toMatchObject({ statusCode: 401 })
    expect(recorderFetch).not.toHaveBeenCalled()
  })

  it('★ op は vein_relearn_reset に固定、tenant は introspect から (body の op・tenant_id・args は読まない)', async () => {
    introspect = { claims: ADMIN_CLAIMS, status: 200 }
    body = { device_id: DEV, id: 11, op: 'vein_clear', tenant_id: 'evil', args: { id: 99 } }
    recorderFetch.mockResolvedValueOnce(new Response('{"id":"cmd-9","sent":1}', { status: 202 }))
    const event = resetEvent()
    expect(await relearnReset(event)).toBe('{"id":"cmd-9","sent":1}')
    const f = forwarded()
    expect(f.method).toBe('POST')
    expect(f.pathname).toBe('/tenants/t1/kiosk-command')
    expect(f.headers.Authorization).toBe(SECRET)
    expect(JSON.parse(f.body!)).toEqual({ device_id: DEV, op: 'vein_relearn_reset', args: { id: 11 } })
    expect(getResponseStatus(event)).toBe(202)
    expectNoStore(event)
  })

  it('★ device_id は 1 台だけ (* は不可)、id は整数 10〜100、body が無ければ 400', async () => {
    introspect = { claims: ADMIN_CLAIMS, status: 200 }
    for (const device_id of ['*', '', undefined]) {
      body = { device_id, id: 11 }
      await expect(relearnReset(resetEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: '端末を 1 台選んでください' })
    }
    for (const id of [9, 101, 11.5, '11']) {
      body = { device_id: DEV, id }
      await expect(relearnReset(resetEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'id は 10〜100 で指定してください' })
    }
    readBodyFails = true
    await expect(relearnReset(resetEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'body がありません' })
    expect(recorderFetch).not.toHaveBeenCalled()
  })
})

describe('合わない覚えを消す (study-prune。Refs ippoan/alc-app#813)', () => {
  const DEV = 'alarm-0123456789abcdef'
  const pruneEvent = (opts?: Opts) => makeEvent('POST', '/api/vein-fleet/study-prune', { bearer: ADMIN_JWT, ...opts })

  it('admin 以外は 403 (recorder へ送らない)', async () => {
    introspect = { claims: KIOSK_CLAIMS, status: 200 }
    body = { device_id: DEV, id: 11 }
    await expect(studyPrune(pruneEvent())).rejects.toMatchObject({ statusCode: 403 })
    expect(recorderFetch).not.toHaveBeenCalled()
  })

  it('★ op は vein_study_prune に固定、tenant は introspect から (body の op・tenant_id・args は読まない)', async () => {
    introspect = { claims: ADMIN_CLAIMS, status: 200 }
    body = { device_id: DEV, id: 11, op: 'vein_clear', tenant_id: 'evil', args: { id: 99 } }
    recorderFetch.mockResolvedValueOnce(new Response('{"id":"cmd-9","sent":1}', { status: 202 }))
    const event = pruneEvent()
    expect(await studyPrune(event)).toBe('{"id":"cmd-9","sent":1}')
    const f = forwarded()
    expect(f.pathname).toBe('/tenants/t1/kiosk-command')
    expect(JSON.parse(f.body!)).toEqual({ device_id: DEV, op: 'vein_study_prune', args: { id: 11 } })
    expect(getResponseStatus(event)).toBe(202)
    expectNoStore(event)
  })

  it('device_id は 1 台だけ (* は不可)、id は整数 10〜100', async () => {
    introspect = { claims: ADMIN_CLAIMS, status: 200 }
    body = { device_id: '*', id: 11 }
    await expect(studyPrune(pruneEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: '端末を 1 台選んでください' })
    body = { device_id: DEV, id: 101 }
    await expect(studyPrune(pruneEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'id は 10〜100 で指定してください' })
    expect(recorderFetch).not.toHaveBeenCalled()
  })
})

describe('画面を更新 (page-update。Refs ippoan/alc-app#813)', () => {
  const DEV = 'alarm-0123456789abcdef'
  const updateEvent = (opts?: Opts) => makeEvent('POST', '/api/vein-fleet/page-update', { bearer: ADMIN_JWT, ...opts })

  it('admin 以外は 403、tenant の無い token は 401 (recorder へ送らない)', async () => {
    introspect = { claims: KIOSK_CLAIMS, status: 200 }
    body = { device_id: DEV }
    await expect(pageUpdate(updateEvent())).rejects.toMatchObject({ statusCode: 403 })
    introspect = { claims: { active: true, role: 'admin' }, status: 200 }
    await expect(pageUpdate(updateEvent())).rejects.toMatchObject({ statusCode: 401 })
    expect(recorderFetch).not.toHaveBeenCalled()
  })

  it('★ op は page_update に固定・args は空、tenant は introspect から (body の op・tenant_id・args は読まない)', async () => {
    introspect = { claims: ADMIN_CLAIMS, status: 200 }
    body = { device_id: DEV, op: 'vein_clear', tenant_id: 'evil', args: { id: 99 } }
    recorderFetch.mockResolvedValueOnce(new Response('{"id":"cmd-9","sent":1}', { status: 202 }))
    const event = updateEvent()
    expect(await pageUpdate(event)).toBe('{"id":"cmd-9","sent":1}')
    const f = forwarded()
    expect(f.method).toBe('POST')
    expect(f.pathname).toBe('/tenants/t1/kiosk-command')
    expect(f.headers.Authorization).toBe(SECRET)
    expect(JSON.parse(f.body!)).toEqual({ device_id: DEV, op: 'page_update', args: {} })
    expect(getResponseStatus(event)).toBe(202)
    expectNoStore(event)
  })

  it('★ device_id は 1 台だけ (* は不可)、body が無ければ 400', async () => {
    introspect = { claims: ADMIN_CLAIMS, status: 200 }
    for (const device_id of ['*', '', undefined]) {
      body = { device_id }
      await expect(pageUpdate(updateEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: '端末を 1 台選んでください' })
    }
    for (const b of [null, [DEV]]) {
      body = b
      await expect(pageUpdate(updateEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'body がありません' })
    }
    readBodyFails = true
    await expect(pageUpdate(updateEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'body がありません' })
    expect(recorderFetch).not.toHaveBeenCalled()
  })
})

describe('相手の運行管理者をログアウト (seat-manager-logout)', () => {
  const DEV = 'alarm-0123456789abcdef'
  const logoutEvent = () => makeEvent('POST', '/api/vein-fleet/seat-manager-logout', { bearer: ADMIN_JWT })

  it('admin 以外は 403、tenant の無い token は 401 (recorder へ送らない)', async () => {
    introspect = { claims: KIOSK_CLAIMS, status: 200 }
    body = { device_id: DEV }
    await expect(seatLogout(logoutEvent())).rejects.toMatchObject({ statusCode: 403, statusMessage: '席のログアウトは管理者のみ実行できます' })
    introspect = { claims: { active: true, role: 'admin' }, status: 200 }
    await expect(seatLogout(logoutEvent())).rejects.toMatchObject({ statusCode: 401 })
    expect(recorderFetch).not.toHaveBeenCalled()
  })

  it('★ op は seat_manager_logout に固定・args は空、tenant は introspect から (body の op・tenant_id は読まない)', async () => {
    introspect = { claims: ADMIN_CLAIMS, status: 200 }
    body = { device_id: DEV, op: 'vein_clear', tenant_id: 'evil', args: { id: 99 } }
    recorderFetch.mockResolvedValueOnce(new Response('{"id":"cmd-9","sent":1}', { status: 202 }))
    const event = logoutEvent()
    expect(await seatLogout(event)).toBe('{"id":"cmd-9","sent":1}')
    const f = forwarded()
    expect(f.pathname).toBe('/tenants/t1/kiosk-command')
    expect(JSON.parse(f.body!)).toEqual({ device_id: DEV, op: 'seat_manager_logout', args: {} })
    expect(getResponseStatus(event)).toBe(202)
    expectNoStore(event)
  })

  it('★ 全端末宛て (*)・body 無しは 400', async () => {
    introspect = { claims: ADMIN_CLAIMS, status: 200 }
    body = { device_id: '*' }
    await expect(seatLogout(logoutEvent())).rejects.toMatchObject({ statusCode: 400 })
    readBodyFails = true
    await expect(seatLogout(logoutEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'body がありません' })
    expect(recorderFetch).not.toHaveBeenCalled()
  })
})

describe('強制で開き直す (page-reload)', () => {
  const DEV = 'alarm-0123456789abcdef'
  const reloadEvent = () => makeEvent('POST', '/api/vein-fleet/page-reload', { bearer: ADMIN_JWT })

  it('admin 以外は 403、tenant の無い token は 401 (recorder へ送らない)', async () => {
    introspect = { claims: KIOSK_CLAIMS, status: 200 }
    body = { device_id: DEV }
    await expect(pageReload(reloadEvent())).rejects.toMatchObject({ statusCode: 403, statusMessage: '画面の開き直しは管理者のみ実行できます' })
    introspect = { claims: { active: true, role: 'admin' }, status: 200 }
    await expect(pageReload(reloadEvent())).rejects.toMatchObject({ statusCode: 401 })
    expect(recorderFetch).not.toHaveBeenCalled()
  })

  it('★ op は page_reload に固定・args は空、tenant は introspect から (body の op・tenant_id は読まない)', async () => {
    introspect = { claims: ADMIN_CLAIMS, status: 200 }
    body = { device_id: DEV, op: 'vein_clear', tenant_id: 'evil', args: { id: 99 } }
    recorderFetch.mockResolvedValueOnce(new Response('{"id":"cmd-9","sent":1}', { status: 202 }))
    const event = reloadEvent()
    expect(await pageReload(event)).toBe('{"id":"cmd-9","sent":1}')
    const f = forwarded()
    expect(f.pathname).toBe('/tenants/t1/kiosk-command')
    expect(JSON.parse(f.body!)).toEqual({ device_id: DEV, op: 'page_reload', args: {} })
    expect(getResponseStatus(event)).toBe(202)
    expectNoStore(event)
  })

  it('★ 全端末宛て (*)・body 無しは 400', async () => {
    introspect = { claims: ADMIN_CLAIMS, status: 200 }
    body = { device_id: '*' }
    await expect(pageReload(reloadEvent())).rejects.toMatchObject({ statusCode: 400 })
    readBodyFails = true
    await expect(pageReload(reloadEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'body がありません' })
    expect(recorderFetch).not.toHaveBeenCalled()
  })
})

describe('いまの運行管理者を聞く (seat-manager-info)', () => {
  const DEV = 'alarm-0123456789abcdef'
  const infoEvent = () => makeEvent('POST', '/api/vein-fleet/seat-manager-info', { bearer: ADMIN_JWT })

  it('admin 以外は 403、tenant の無い token は 401 (recorder へ送らない)', async () => {
    introspect = { claims: KIOSK_CLAIMS, status: 200 }
    body = { device_id: DEV }
    await expect(seatInfo(infoEvent())).rejects.toMatchObject({ statusCode: 403, statusMessage: '席の運行管理者は管理者のみ見られます' })
    introspect = { claims: { active: true, role: 'admin' }, status: 200 }
    await expect(seatInfo(infoEvent())).rejects.toMatchObject({ statusCode: 401 })
    expect(recorderFetch).not.toHaveBeenCalled()
  })

  it('★ op は seat_manager_info に固定・args は空、tenant は introspect から (body の op・tenant_id は読まない)', async () => {
    introspect = { claims: ADMIN_CLAIMS, status: 200 }
    body = { device_id: DEV, op: 'vein_clear', tenant_id: 'evil', args: { id: 99 } }
    recorderFetch.mockResolvedValueOnce(new Response('{"id":"cmd-9","sent":1}', { status: 202 }))
    const event = infoEvent()
    expect(await seatInfo(event)).toBe('{"id":"cmd-9","sent":1}')
    const f = forwarded()
    expect(f.pathname).toBe('/tenants/t1/kiosk-command')
    expect(JSON.parse(f.body!)).toEqual({ device_id: DEV, op: 'seat_manager_info', args: {} })
    expect(getResponseStatus(event)).toBe(202)
    expectNoStore(event)
  })

  it('★ 全端末宛て (*)・body 無しは 400', async () => {
    introspect = { claims: ADMIN_CLAIMS, status: 200 }
    body = { device_id: '*' }
    await expect(seatInfo(infoEvent())).rejects.toMatchObject({ statusCode: 400 })
    readBodyFails = true
    await expect(seatInfo(infoEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'body がありません' })
    expect(recorderFetch).not.toHaveBeenCalled()
  })
})

describe('拡張を更新 (extension-update。Refs ippoan/alc-app#1324)', () => {
  const DEV = 'alarm-0123456789abcdef'
  const updateEvent = () => makeEvent('POST', '/api/vein-fleet/extension-update', { bearer: ADMIN_JWT })

  it('admin 以外は 403、tenant の無い token は 401 (recorder へ送らない)', async () => {
    introspect = { claims: KIOSK_CLAIMS, status: 200 }
    body = { device_id: DEV }
    await expect(extensionUpdate(updateEvent())).rejects.toMatchObject({ statusCode: 403, statusMessage: '拡張の更新は管理者のみ行えます' })
    introspect = { claims: { active: true, role: 'admin' }, status: 200 }
    await expect(extensionUpdate(updateEvent())).rejects.toMatchObject({ statusCode: 401 })
    expect(recorderFetch).not.toHaveBeenCalled()
  })

  it('★ op は extension_update に固定・args は空、tenant は introspect から (body のほかの値は運ばない)', async () => {
    introspect = { claims: ADMIN_CLAIMS, status: 200 }
    body = { device_id: DEV, op: 'vein_clear', tenant_id: 'evil', args: { url: 'x' } }
    recorderFetch.mockResolvedValueOnce(new Response('{"id":"cmd-11","sent":1}', { status: 202 }))
    const event = updateEvent()
    expect(await extensionUpdate(event)).toBe('{"id":"cmd-11","sent":1}')
    const f = forwarded()
    expect(f.pathname).toBe('/tenants/t1/kiosk-command')
    expect(JSON.parse(f.body!)).toEqual({ device_id: DEV, op: 'extension_update', args: {} })
    expect(getResponseStatus(event)).toBe(202)
    expectNoStore(event)
  })

  it('★ 全端末宛て (*)・body 無しは 400', async () => {
    introspect = { claims: ADMIN_CLAIMS, status: 200 }
    body = { device_id: '*' }
    await expect(extensionUpdate(updateEvent())).rejects.toMatchObject({ statusCode: 400 })
    readBodyFails = true
    await expect(extensionUpdate(updateEvent())).rejects.toMatchObject({ statusCode: 400 })
    expect(recorderFetch).not.toHaveBeenCalled()
  })
})

describe('Windows のログを取る (windows-log。Refs ippoan/alc-app#1324)', () => {
  const DEV = 'alarm-0123456789abcdef'
  const HOUR = 60 * 60 * 1000
  const logEvent = () => makeEvent('POST', '/api/vein-fleet/windows-log', { bearer: ADMIN_JWT })

  it('admin 以外は 403、tenant の無い token は 401 (recorder へ送らない)', async () => {
    introspect = { claims: KIOSK_CLAIMS, status: 200 }
    body = { device_id: DEV, from_ms: 0, to_ms: HOUR }
    await expect(windowsLog(logEvent())).rejects.toMatchObject({ statusCode: 403, statusMessage: 'Windows のログは管理者のみ取れます' })
    introspect = { claims: { active: true, role: 'admin' }, status: 200 }
    await expect(windowsLog(logEvent())).rejects.toMatchObject({ statusCode: 401 })
    expect(recorderFetch).not.toHaveBeenCalled()
  })

  it('★ op は windows_log に固定・args は期間だけ、tenant は introspect から (body のほかの値は運ばない)', async () => {
    introspect = { claims: ADMIN_CLAIMS, status: 200 }
    body = { device_id: DEV, from_ms: 0, to_ms: 48 * HOUR, op: 'vein_clear', tenant_id: 'evil', args: { id: 99 }, provider: 'x' }
    recorderFetch.mockResolvedValueOnce(new Response('{"id":"cmd-10","sent":1}', { status: 202 }))
    const event = logEvent()
    expect(await windowsLog(event)).toBe('{"id":"cmd-10","sent":1}')
    const f = forwarded()
    expect(f.pathname).toBe('/tenants/t1/kiosk-command')
    expect(JSON.parse(f.body!)).toEqual({ device_id: DEV, op: 'windows_log', args: { from_ms: 0, to_ms: 48 * HOUR } })
    expect(getResponseStatus(event)).toBe(202)
    expectNoStore(event)
  })

  it('★ 期間が整数でない・逆・48 時間より長い、全端末宛て (*)、body 無しは 400', async () => {
    introspect = { claims: ADMIN_CLAIMS, status: 200 }
    for (const range of [{}, { from_ms: 0 }, { from_ms: '0', to_ms: 1 }, { from_ms: 0.5, to_ms: 1 }, { from_ms: 0, to_ms: 1.5 }, { from_ms: 1, to_ms: 1 }, { from_ms: 2, to_ms: 1 }]) {
      body = { device_id: DEV, ...range }
      await expect(windowsLog(logEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: '期間を指定してください' })
    }
    body = { device_id: DEV, from_ms: 0, to_ms: 48 * HOUR + 1 }
    await expect(windowsLog(logEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: '期間は 48 時間までです' })
    body = { device_id: '*', from_ms: 0, to_ms: 1 }
    await expect(windowsLog(logEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: '端末を 1 台選んでください' })
    readBodyFails = true
    await expect(windowsLog(logEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'body がありません' })
    expect(recorderFetch).not.toHaveBeenCalled()
  })
})
