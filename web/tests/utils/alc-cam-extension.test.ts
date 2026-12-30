import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  ALC_CAM_EXTENSION_ID,
  askExtension,
  EXTENSION_REPLY_TIMEOUT_MS,
  extensionSendMessage,
  isDesktopChrome,
  knownExtensionVersion,
  noteExtensionVersion,
  readExtensionVersion,
  requestExtension,
  startExtensionUpdate,
  swallowLastError,
} from '~/utils/alc-cam-extension'

type Cb = (response?: unknown) => void

function stubRuntime(impl: (id: string, msg: unknown, cb: Cb) => void, lastError?: unknown) {
  const runtime = { sendMessage: vi.fn(impl), lastError }
  vi.stubGlobal('chrome', { runtime })
  return runtime
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('alc-cam-extension', () => {
  it('chrome.runtime.sendMessage が無ければ送る口は null・返事も null', async () => {
    vi.stubGlobal('chrome', undefined)
    expect(extensionSendMessage()).toBeNull()
    expect(await requestExtension({ type: 'cam_status' })).toBeNull()
    vi.stubGlobal('chrome', { runtime: {} })
    expect(extensionSendMessage()).toBeNull()
  })

  it('拡張 ID へ送り、返事をそのまま返す (this は runtime)', async () => {
    let self: unknown
    const runtime = stubRuntime(function (this: unknown, _id, _msg, cb) {
      self = this
      cb({ ok: true })
    })
    expect(await requestExtension({ type: 'cam_status' })).toEqual({ ok: true })
    expect(runtime.sendMessage).toHaveBeenCalledWith(ALC_CAM_EXTENSION_ID, { type: 'cam_status' }, expect.any(Function))
    expect(self).toBe(runtime)
  })

  it('別の拡張 ID を渡せばそこへ送る (askExtension・requestExtension とも)', async () => {
    const runtime = stubRuntime((_id, _msg, cb) => cb({ ok: true }))
    expect(await askExtension({ type: 'ble_status' }, 1_000, 'other-extension-id')).toEqual({ kind: 'reply', reply: { ok: true } })
    expect(await requestExtension({ type: 'ble_status' }, 1_000, 'other-extension-id')).toEqual({ ok: true })
    expect(runtime.sendMessage.mock.calls.map(c => c[0])).toEqual(['other-extension-id', 'other-extension-id'])
  })

  it('lastError・返事なし・送信の throw は null', async () => {
    stubRuntime((_id, _msg, cb) => cb({ ok: true }), { message: 'Could not establish connection' })
    expect(await requestExtension({})).toBeNull()
    stubRuntime((_id, _msg, cb) => cb())
    expect(await requestExtension({})).toBeNull()
    stubRuntime(() => {
      throw new Error('Invalid extension id')
    })
    expect(await requestExtension({})).toBeNull()
  })

  it('返事が来なければ時間切れで null', async () => {
    vi.useFakeTimers()
    stubRuntime(() => {})
    const p = requestExtension({})
    await vi.advanceTimersByTimeAsync(EXTENSION_REPLY_TIMEOUT_MS)
    expect(await p).toBeNull()
  })

  it('★ askExtension は、拡張が動いていない (待たずに分かる) のと時間切れを分ける', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('chrome', undefined)
    expect(await askExtension({})).toEqual({ kind: 'absent' })
    stubRuntime((_id, _msg, cb) => cb(), { message: 'Could not establish connection' })
    expect(await askExtension({})).toEqual({ kind: 'absent' })
    stubRuntime(() => { throw new Error('x') })
    expect(await askExtension({})).toEqual({ kind: 'absent' })
    stubRuntime((_id, _msg, cb) => cb({ ok: false }))
    expect(await askExtension({})).toEqual({ kind: 'reply', reply: { ok: false } })
    stubRuntime(() => {})
    const p = askExtension({}, 100)
    await vi.advanceTimersByTimeAsync(100)
    expect(await p).toEqual({ kind: 'timeout' })
  })

  it('★ readExtensionVersion: その場で聞いた版。拡張が無い・形が違うときは null', async () => {
    const runtime = stubRuntime((_id, _msg, cb) => cb({ ok: true, status: { version: '0.5.33' } }))
    expect(await readExtensionVersion()).toBe('0.5.33')
    expect(runtime.sendMessage).toHaveBeenCalledWith(ALC_CAM_EXTENSION_ID, { type: 'cam_status' }, expect.any(Function))
    for (const odd of [null, { ok: false }, { ok: true, status: null }, { ok: true, status: { version: 5 } }]) {
      stubRuntime((_id, _msg, cb) => cb(odd))
      expect(await readExtensionVersion()).toBeNull()
    }
    vi.stubGlobal('chrome', undefined)
    expect(await readExtensionVersion()).toBeNull()
  })

  it('★ startExtensionUpdate: 「確認を始めました」の返事だけ started。host の起動中は not_started', async () => {
    const run = (reply: unknown) => {
      const runtime = stubRuntime((_id, _msg, cb) => cb(reply))
      return startExtensionUpdate().then(outcome => ({ outcome, runtime }))
    }
    const first = await run({ ok: true, message: '確認を始めました (配信中の host: 事務所)' })
    expect(first.outcome).toBe('started')
    expect(first.runtime.sendMessage).toHaveBeenCalledWith(ALC_CAM_EXTENSION_ID, { type: 'cam_control', action: 'update_check' }, expect.any(Function))
    expect((await run({ ok: true, message: 'host の起動中です。次の回 (6 時間ごと) か、少し待ってもう一度' })).outcome).toBe('not_started')
    expect((await run({ ok: true })).outcome).toBe('not_started')
    expect((await run({ ok: false, message: '確認を始めました' })).outcome).toBe('failed')
    expect((await run(null)).outcome).toBe('failed')
    vi.stubGlobal('chrome', undefined)
    expect(await startExtensionUpdate()).toBe('absent')
    vi.useFakeTimers()
    stubRuntime(() => {})
    const p = startExtensionUpdate()
    await vi.advanceTimersByTimeAsync(EXTENSION_REPLY_TIMEOUT_MS)
    expect(await p).toBe('timeout')
  })

  it('最後に分かった拡張の版を覚える', () => {
    expect(knownExtensionVersion()).toBeNull()
    noteExtensionVersion('0.5.20')
    expect(knownExtensionVersion()).toBe('0.5.20')
    noteExtensionVersion(null)
  })

  it('swallowLastError は lastError を読むだけ (runtime が無くても落ちない)', () => {
    stubRuntime(() => {}, { message: 'x' })
    expect(() => swallowLastError()).not.toThrow()
    vi.stubGlobal('chrome', undefined)
    expect(() => swallowLastError()).not.toThrow()
  })
})

describe('isDesktopChrome', () => {
  const WIN_CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36'
  it('★ User-Agent Client Hints があればそれで見る (パソコンの Google Chrome だけ)', () => {
    expect(isDesktopChrome({ userAgent: '', userAgentData: { mobile: false, brands: [{ brand: 'Chromium' }, { brand: 'Google Chrome' }] } })).toBe(true)
    expect(isDesktopChrome({ userAgent: '', userAgentData: { mobile: true, brands: [{ brand: 'Google Chrome' }] } })).toBe(false)
    expect(isDesktopChrome({ userAgent: '', userAgentData: { mobile: false, brands: [{ brand: 'Microsoft Edge' }, { brand: 'Chromium' }] } })).toBe(false)
  })

  it('無ければ User-Agent の文字列で見る (スマホ・Android・Edge・Opera は false)', () => {
    expect(isDesktopChrome({ userAgent: WIN_CHROME })).toBe(true)
    expect(isDesktopChrome({ userAgent: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/143.0 Mobile Safari/537.36' })).toBe(false)
    expect(isDesktopChrome({ userAgent: `${WIN_CHROME} Edg/143.0.0.0` })).toBe(false)
    expect(isDesktopChrome({ userAgent: `${WIN_CHROME} OPR/110.0` })).toBe(false)
    expect(isDesktopChrome({ userAgent: 'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15' })).toBe(false)
  })

  it('引数を省けば navigator を見る (テストの happy-dom は Chrome ではない)', () => {
    expect(isDesktopChrome()).toBe(false)
  })
})
