import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { SHARE_KEY_CHANNEL, SHARE_KEY_REQUEST, SHARE_KEY_RESPONSE, SHARE_POINTER, shareAppOriginFor } from '~/utils/share-app'

/**
 * 画面共有のアプリが見えない iframe で開く中継 (`public/share-key.html` + `share-key.js`)。
 *
 * ★ この iframe は alc と同じサイトなので、ストレージ・ロックの区画が開いている alc のウィンドウと共通になる。
 *   Nuxt のアプリを読み込むと二重起動の検知のロック (alc-pwa:<役割>) や機体のシリアルを取り合うので、
 *   静的なページで、BroadcastChannel で頼んで親に返すことだけをする。
 */

const publicDir = resolve(import.meta.dirname!, '../../public')
const source = readFileSync(resolve(publicDir, 'share-key.js'), 'utf-8')
const html = readFileSync(resolve(publicDir, 'share-key.html'), 'utf-8')

/** share-key.js を、指定した窓の上で読み込み直す (iframe の中でなければ install しない) */
function load(win: Record<string, unknown>) {
  new Function('window', 'globalThis', source)(win, win)
  return win.alcShareKeyRelay as {
    install: (w: unknown) => string
    shareAppOrigin: (loc: { protocol: string, hostname: string, port: string }) => string
    WAIT_MS: number
  }
}

class FakeChannel {
  static instances: FakeChannel[] = []
  onmessage: ((e: { data: unknown }) => void) | null = null
  posted: unknown[] = []
  closed = false
  constructor(public name: string) {
    FakeChannel.instances.push(this)
  }

  postMessage(data: unknown) {
    this.posted.push(data)
  }

  close() {
    this.closed = true
  }
}

function fakeWindow(loc = { protocol: 'https:', hostname: 'alc.ippoan.org', port: '' }, withChannel = true) {
  const listeners: Array<(e: { origin: string, data: unknown }) => void> = []
  const parent = { postMessage: vi.fn() }
  const win: Record<string, unknown> = {
    location: loc,
    document: {},
    parent,
    BroadcastChannel: withChannel ? FakeChannel : undefined,
    addEventListener: (_t: string, l: (e: { origin: string, data: unknown }) => void) => listeners.push(l),
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
  }
  const send = (origin: string, data: unknown) => listeners.forEach(l => l({ origin, data }))
  return { win, parent, send, listeners }
}

afterEach(() => {
  FakeChannel.instances = []
  vi.useRealTimers()
})

describe('public/share-key.html', () => {
  it('★ share-key.js だけを読み込み、Nuxt のアプリは読み込まない', () => {
    expect(html.match(/<script[^>]*>/g)).toEqual(['<script src="/share-key.js">'])
    expect(html).not.toContain('_nuxt')
  })

  it('★ 中継はロック・シリアル・保存した値に触らない (二重起動の検知・機体の取り合いを起こさない)', () => {
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    for (const forbidden of ['navigator', 'locks', 'serial', 'localStorage', 'sessionStorage', 'indexedDB', 'document.cookie']) {
      expect(code).not.toContain(forbidden)
    }
  })

  it('チャネル名・メッセージの種類は share-app.ts と同じ値', () => {
    expect(source).toContain(`'${SHARE_KEY_CHANNEL}'`)
    expect(source).toContain(`'${SHARE_KEY_REQUEST}'`)
    expect(source).toContain(`'${SHARE_KEY_RESPONSE}'`)
    expect(source).toContain(`'${SHARE_POINTER}'`)
  })
})

describe('share-key.js', () => {
  it.each([
    [{ protocol: 'https:', hostname: 'alc.ippoan.org', port: '' }],
    [{ protocol: 'https:', hostname: 'alc-staging.ippoan.org', port: '' }],
    [{ protocol: 'http:', hostname: 'localhost', port: '3001' }],
  ])('★ 画面共有のアプリのオリジンは share-app.ts と同じ対応 (%o)', (loc) => {
    const relay = load({})
    const origin = `${loc.protocol}//${loc.hostname}${loc.port ? `:${loc.port}` : ''}`
    expect(relay.shareAppOrigin(loc)).toBe(shareAppOriginFor(origin))
  })

  it('iframe の中でなければ (親が自分) 受け口を立てない', () => {
    const { win, listeners } = fakeWindow()
    win.parent = win
    load(win)
    expect(listeners).toHaveLength(0)
  })

  it('★ 画面共有のアプリからの頼みだけを、開いている alc のウィンドウに頼み、返ってきた鍵を画面共有のアプリにだけ返す', () => {
    const { win, parent, send } = fakeWindow()
    load(win)
    const share = 'https://alc-share.ippoan.org'

    // 他のオリジン・違う type・id の無い頼みは無視する
    send('https://evil.example', { type: SHARE_KEY_REQUEST, id: 'a' })
    send(share, { type: 'other', id: 'a' })
    send(share, { type: SHARE_KEY_REQUEST })
    send(share, null)
    expect(FakeChannel.instances).toHaveLength(0)

    send(share, { type: SHARE_KEY_REQUEST, id: 'r1' })
    const ch = FakeChannel.instances[0]!
    expect(ch.name).toBe(SHARE_KEY_CHANNEL)
    expect(ch.posted).toEqual([{ type: 'request', id: 'r1' }])

    // 違う id・鍵の無い返事は無視する
    ch.onmessage!({ data: { type: 'token', id: 'other', token: 'x' } })
    ch.onmessage!({ data: { type: 'token', id: 'r1', token: '' } })
    ch.onmessage!({ data: null })
    expect(parent.postMessage).not.toHaveBeenCalled()

    ch.onmessage!({ data: { type: 'token', id: 'r1', token: 'device-jwt' } })
    expect(parent.postMessage).toHaveBeenCalledWith({ type: SHARE_KEY_RESPONSE, id: 'r1', token: 'device-jwt' }, share)
    expect(ch.closed).toBe(true)

    // 返事は 1 回だけ (別のウィンドウが遅れて返しても送らない)
    ch.onmessage!({ data: { type: 'token', id: 'r1', token: 'late' } })
    expect(parent.postMessage).toHaveBeenCalledTimes(1)
  })

  it('★ 開いている alc のウィンドウが返さなければ、待ち切って null を返す', () => {
    vi.useFakeTimers()
    const { win, parent, send } = fakeWindow()
    const relay = load(win)
    send('https://alc-share.ippoan.org', { type: SHARE_KEY_REQUEST, id: 'r2' })
    vi.advanceTimersByTime(relay.WAIT_MS)
    expect(parent.postMessage).toHaveBeenCalledWith({ type: SHARE_KEY_RESPONSE, id: 'r2', token: null }, 'https://alc-share.ippoan.org')
    expect(FakeChannel.instances[0]!.closed).toBe(true)
  })

  it('★ 画面共有のアプリからのリモートポインタを、開いている alc のウィンドウへ流す (チャネルは 1 本を使い回す)', () => {
    const { win, parent, send } = fakeWindow()
    load(win)
    const share = 'https://alc-share.ippoan.org'
    // 他のオリジン・中身の無いものは流さない
    send('https://evil.example', { type: SHARE_POINTER, pointer: { t: 'hide' } })
    send(share, { type: SHARE_POINTER })
    send(share, { type: SHARE_POINTER, pointer: 'move' })
    expect(FakeChannel.instances).toHaveLength(0)

    send(share, { type: SHARE_POINTER, pointer: { t: 'move', x: 0.5, y: 0.5 } })
    send(share, { type: SHARE_POINTER, pointer: { t: 'hide' } })
    expect(FakeChannel.instances).toHaveLength(1)
    const ch = FakeChannel.instances[0]!
    expect(ch.name).toBe(SHARE_KEY_CHANNEL)
    expect(ch.posted).toEqual([{ type: 'pointer', pointer: { t: 'move', x: 0.5, y: 0.5 } }, { type: 'pointer', pointer: { t: 'hide' } }])
    // 返事はしない
    expect(parent.postMessage).not.toHaveBeenCalled()
  })

  it('BroadcastChannel が無いブラウザではリモートポインタを捨てる', () => {
    const { win, parent, send } = fakeWindow(undefined, false)
    load(win)
    send('https://alc-share.ippoan.org', { type: SHARE_POINTER, pointer: { t: 'hide' } })
    expect(parent.postMessage).not.toHaveBeenCalled()
  })

  it('BroadcastChannel が無いブラウザでは、すぐ null を返す', () => {
    const { win, parent, send } = fakeWindow(undefined, false)
    load(win)
    send('https://alc-share.ippoan.org', { type: SHARE_KEY_REQUEST, id: 'r3' })
    expect(parent.postMessage).toHaveBeenCalledWith({ type: SHARE_KEY_RESPONSE, id: 'r3', token: null }, 'https://alc-share.ippoan.org')
  })
})
