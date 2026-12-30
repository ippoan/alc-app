import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { bugReportAttachmentKind, bugReportForm, bugReportImageType, bugReportToken, imagesFromClipboard, sendBugReport, type BugReportInput } from '~/utils/bug-report'

// 不具合の報告の送り口。メールはログインの鍵 → 端末の鍵、LINE WORKS はログインの鍵だけ

const accessToken = ref<string | null>(null)
mockNuxtImport('useAuth', () => () => ({ accessToken }))
const shareKey = vi.hoisted(() => ({ get: vi.fn(async (): Promise<string | null> => null) }))
vi.mock('~/composables/useShareKeyResponder', () => ({ getShareKey: shareKey.get }))

const input = (over: Partial<BugReportInput> = {}): BugReportInput => ({
  channel: 'mail',
  text: '動かない',
  reporter: '山田',
  images: [],
  path: '/?tab=bp',
  version: '0.0.1',
  userAgent: 'UA',
  ...over,
})

beforeEach(() => {
  accessToken.value = null
  shareKey.get.mockReset().mockResolvedValue(null)
})
afterEach(() => vi.unstubAllGlobals())

describe('bugReportToken', () => {
  it('メール: ログインの鍵があればそれ、無ければ端末の鍵、どちらも無ければ null (取れなくても null)', async () => {
    accessToken.value = 'login'
    expect(await bugReportToken('mail')).toBe('login')
    accessToken.value = null
    shareKey.get.mockResolvedValueOnce('device')
    expect(await bugReportToken('mail')).toBe('device')
    expect(await bugReportToken('mail')).toBeNull()
    shareKey.get.mockRejectedValueOnce(new Error('x'))
    expect(await bugReportToken('mail')).toBeNull()
  })

  it('LINE WORKS: ログインの鍵だけ (端末の鍵には落ちない)', async () => {
    accessToken.value = 'login'
    expect(await bugReportToken('lineworks')).toBe('login')
    accessToken.value = null
    shareKey.get.mockResolvedValue('device')
    expect(await bugReportToken('lineworks')).toBeNull()
    expect(shareKey.get).not.toHaveBeenCalled()
  })
})

describe('bugReportForm', () => {
  it('欄を詰め、画像は 5 枚まで', () => {
    const img = new Blob(['a'], { type: 'image/png' })
    const f = bugReportForm(input({ images: Array.from({ length: 7 }, () => img) }))
    expect(f.get('channel')).toBe('mail')
    expect(f.get('text')).toBe('動かない')
    expect(f.get('reporter')).toBe('山田')
    expect(f.get('path')).toBe('/?tab=bp')
    expect(f.get('version')).toBe('0.0.1')
    expect(f.get('user_agent')).toBe('UA')
    expect(f.getAll('image')).toHaveLength(5)
    expect(f.getAll('file')).toHaveLength(0)
  })

  it('ファイルは元の名前で 5 個まで', () => {
    const f = bugReportForm(input({ files: Array.from({ length: 6 }, (_, i) => new File(['a'], `${i}.log`)) }))
    expect((f.getAll('file') as File[]).map(x => x.name)).toEqual(['0.log', '1.log', '2.log', '3.log', '4.log'])
  })
})

describe('bugReportAttachmentKind / bugReportImageType', () => {
  it('画像の 4 種は image、許可リストは file、ほかは null (大文字・二重の拡張子)', () => {
    const kind = (name: string, type = '') => bugReportAttachmentKind({ name, type })
    expect(kind('a', 'image/png')).toBe('image')
    expect(kind('a.bmp', 'image/bmp')).toBeNull()
    for (const name of ['a.txt', 'A.LOG', 'a.b.csv', 'a.evtx', 'a.etl', 'a.xlsx']) expect(kind(name), name).toBe('file')
    for (const name of ['a.exe', 'a.txt.exe', 'a.zip', 'txt', 'a.', '']) expect(kind(name), name).toBeNull()
  })

  it('名前だけのときは、画像の形式を拡張子から決める', () => {
    expect(bugReportImageType('a.JPG')).toBe('image/jpeg')
    expect(bugReportImageType('a.log')).toBe('')
  })
})

describe('sendBugReport', () => {
  it('鍵があれば Bearer を付けて /bug-report へ送る (末尾の / は詰める)', async () => {
    const fetchMock = vi.fn(async () => new Response('{"stored":"x"}', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    expect(await sendBugReport('https://rec.example/', 'tok', input())).toEqual({ ok: true })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://rec.example/bug-report')
    expect(init.headers).toEqual({ Authorization: 'Bearer tok' })
    await sendBugReport('https://rec.example', null, input())
    expect((fetchMock.mock.calls[1] as unknown as [string, RequestInit])[1].headers).toEqual({})
  })

  it('成功の mailed は真偽値のときだけ載せる (本文が JSON でなくても成功)', async () => {
    const run = async (text: string) => {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(text, { status: 200 })))
      return sendBugReport('u', null, input())
    }
    expect(await run('{"mailed":true}')).toEqual({ ok: true, mailed: true })
    expect(await run('{"mailed":false}')).toEqual({ ok: true, mailed: false })
    for (const text of ['{"mailed":"no"}', 'null', 'x']) expect(await run(text), text).toEqual({ ok: true })
  })

  it('断られたら理由を日本語に (知らない理由・本文なしはそのまま)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":"rate_limited"}', { status: 429 })))
    expect(await sendBugReport('u', null, input())).toEqual({ ok: false, reason: '続けて送りすぎです。1 分ほど待ってください' })
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":"odd"}', { status: 400 })))
    expect(await sendBugReport('u', null, input())).toEqual({ ok: false, reason: 'odd' })
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":"lineworks_login_required"}', { status: 400 })))
    expect(await sendBugReport('u', null, input({ channel: 'lineworks' }))).toEqual({ ok: false, reason: 'LINE WORKS でログインしてください' })
    vi.stubGlobal('fetch', vi.fn(async () => new Response('x', { status: 502 })))
    expect(await sendBugReport('u', null, input())).toEqual({ ok: false, reason: 'HTTP 502' })
  })

  it('通信の失敗は理由を返す', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    expect(await sendBugReport('u', null, input())).toEqual({ ok: false, reason: 'offline' })
    vi.stubGlobal('fetch', vi.fn(async () => { throw 'raw' }))
    expect(await sendBugReport('u', null, input())).toEqual({ ok: false, reason: 'raw' })
  })
})

describe('imagesFromClipboard', () => {
  it('画像のファイルだけ取り出す', () => {
    expect(imagesFromClipboard(null)).toEqual([])
    const png = new File(['a'], 'a.png', { type: 'image/png' })
    const txt = new File(['a'], 'a.txt', { type: 'text/plain' })
    expect(imagesFromClipboard({ files: [png, txt] } as unknown as DataTransfer)).toEqual([png])
  })
})
