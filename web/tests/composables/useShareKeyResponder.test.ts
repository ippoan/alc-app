import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { forwardSharePointer, getShareKey, installShareKeyResponder, SHARE_POINTER_LOCK } from '~/composables/useShareKeyResponder'
import { SHARE_KEY_CHANNEL } from '~/utils/share-app'

// 開いている alc のウィンドウが、画面共有のアプリ (の中継の iframe) に端末の鍵を出す

const getters = vi.hoisted(() => ({
  manager: vi.fn(async (): Promise<string | null> => null),
  kiosk: vi.fn(async (): Promise<string | null> => null),
  bp: vi.fn(async (): Promise<string | null> => null),
}))
mockNuxtImport('useManagerDeviceToken', () => () => ({ getManagerJwt: getters.manager }))
mockNuxtImport('useDeviceToken', () => () => ({ getDeviceJwt: getters.kiosk }))
mockNuxtImport('useBpStationDeviceToken', () => () => ({ getBpStationJwt: getters.bp }))
const ext = vi.hoisted(() => ({ request: vi.fn(async () => ({ ok: true })) }))
vi.mock('~/utils/alc-cam-extension', () => ({ requestExtension: ext.request }))

class FakeChannel {
  static instances: FakeChannel[] = []
  onmessage: ((e: MessageEvent) => void | Promise<void>) | null = null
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

const original = globalThis.BroadcastChannel

beforeEach(() => {
  vi.clearAllMocks()
  getters.manager.mockImplementation(async () => null)
  getters.kiosk.mockImplementation(async () => null)
  getters.bp.mockImplementation(async () => null)
  FakeChannel.instances = []
  ;(globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = FakeChannel
})

afterEach(() => {
  ;(globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = original
})

async function ask(data: unknown) {
  const ch = FakeChannel.instances[0]!
  await ch.onmessage!({ data } as MessageEvent)
  return ch
}

describe('installShareKeyResponder', () => {
  it('★ 鍵を頼まれたら 運行管理者席 → キオスク → 測定台 の順に取り、最初に取れた鍵を返す', async () => {
    getters.kiosk.mockImplementation(async () => 'kiosk-jwt')
    getters.bp.mockImplementation(async () => 'bp-jwt')
    installShareKeyResponder()
    expect(FakeChannel.instances[0]!.name).toBe(SHARE_KEY_CHANNEL)

    const ch = await ask({ type: 'request', id: 'r1' })
    expect(getters.manager).toHaveBeenCalledTimes(1)
    expect(getters.bp).not.toHaveBeenCalled()
    expect(ch.posted).toEqual([{ type: 'token', id: 'r1', token: 'kiosk-jwt' }])
  })

  it('取る途中で投げた種類は飛ばして次を試す', async () => {
    getters.manager.mockImplementation(async () => { throw new Error('port busy') })
    getters.kiosk.mockImplementation(async () => { throw new Error('no device') })
    getters.bp.mockImplementation(async () => 'bp-jwt')
    installShareKeyResponder()
    const ch = await ask({ type: 'request', id: 'r2' })
    expect(ch.posted).toEqual([{ type: 'token', id: 'r2', token: 'bp-jwt' }])
  })

  it('★ どれも取れなければ返事をしない (同じ PC の別の alc のウィンドウに任せる)', async () => {
    installShareKeyResponder()
    const ch = await ask({ type: 'request', id: 'r3' })
    expect(ch.posted).toEqual([])
  })

  it('頼みでないもの・id の無いものには答えない', async () => {
    getters.manager.mockImplementation(async () => 'seat-jwt')
    installShareKeyResponder()
    await ask({ type: 'token', id: 'x', token: 'y' })
    await ask({ type: 'request' })
    const ch = await ask(null)
    expect(ch.posted).toEqual([])
    expect(getters.manager).not.toHaveBeenCalled()
  })

  it('★ 画面共有の管理者のリモートポインタは、この PC の拡張 alc-cam に cam_pointer で渡す (返事は待たない)', async () => {
    installShareKeyResponder()
    const ch = await ask({ type: 'pointer', pointer: { t: 'move', x: 0.5, y: 0.25 } })
    expect(ext.request).toHaveBeenCalledWith({ type: 'cam_pointer', viewer_id: 'screen-share', pointer: { t: 'move', x: 0.5, y: 0.25 } }, 1000)
    // 鍵は取らない・チャネルにも返さない
    expect(getters.manager).not.toHaveBeenCalled()
    expect(ch.posted).toEqual([])
    // 形の違うポインタは渡さない
    await ask({ type: 'pointer', pointer: { t: 'move', x: 'a', y: 0 } })
    expect(ext.request).toHaveBeenCalledTimes(1)
  })

  describe('拡張へ渡す alc のウィンドウを 1 つに絞る (Web Lock)', () => {
    type Grant = () => Promise<void>
    let queue: Grant[] = []
    const locks = {
      request: vi.fn((_name: string, cb: Grant) => {
        queue.push(cb)
        return Promise.resolve()
      }),
    }
    beforeEach(() => {
      queue = []
      Object.defineProperty(navigator, 'locks', { value: locks, configurable: true })
    })
    afterEach(() => {
      Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true })
    })
    const move = { type: 'pointer', pointer: { t: 'click', x: 0.5, y: 0.5 } }

    it('★ 錠を持つまでは渡さない (他の alc のウィンドウが渡している)。持ったら渡し、止めたら錠を返す', async () => {
      const stop = installShareKeyResponder()
      expect(locks.request).toHaveBeenCalledWith(SHARE_POINTER_LOCK, expect.any(Function))
      await ask(move)
      expect(ext.request).not.toHaveBeenCalled()

      let released = false
      void queue[0]!().then(() => { released = true })
      await ask(move)
      expect(ext.request).toHaveBeenCalledTimes(1)

      stop()
      await Promise.resolve()
      expect(released).toBe(true)
    })

    it('止めた後に錠が回ってきたら、すぐ次へ返す', async () => {
      const stop = installShareKeyResponder()
      stop()
      await expect(queue[0]!()).resolves.toBeUndefined()
    })
  })

  it('止めるとチャネルを閉じる', () => {
    const stop = installShareKeyResponder()
    stop()
    expect(FakeChannel.instances[0]!.closed).toBe(true)
  })

  it('BroadcastChannel が無いブラウザでは何もしない', () => {
    ;(globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = undefined
    const stop = installShareKeyResponder()
    expect(FakeChannel.instances).toHaveLength(0)
    expect(() => stop()).not.toThrow()
  })
})

describe('getShareKey — 全画面の右下の「画面共有 システム管理者」が使う端末の鍵', () => {
  it('運行管理者席 → キオスク → 測定台 の順に取り、最初に取れたものを返す', async () => {
    getters.kiosk.mockImplementation(async () => 'kiosk-jwt')
    getters.bp.mockImplementation(async () => 'bp-jwt')
    expect(await getShareKey()).toBe('kiosk-jwt')
    expect(getters.bp).not.toHaveBeenCalled()
  })

  it('失敗した種類は飛ばし、どれも取れなければ null', async () => {
    getters.manager.mockImplementation(async () => { throw new Error('port busy') })
    expect(await getShareKey()).toBeNull()
    expect(getters.bp).toHaveBeenCalledTimes(1)
  })
})

describe('forwardSharePointer — alc のウィンドウで共有しているときの管理者のマウス', () => {
  it('画面共有のアプリから届いたときと同じチャネルに流して閉じる (拡張へ渡すのは Web Lock を持つウィンドウ)', () => {
    const pointer = { t: 'move', x: 0.5, y: 0.5 }
    forwardSharePointer(pointer)
    const ch = FakeChannel.instances[0]!
    expect(ch.name).toBe(SHARE_KEY_CHANNEL)
    expect(ch.posted).toEqual([{ type: 'pointer', pointer }])
    expect(ch.closed).toBe(true)
  })

  it('ホイール (携帯の共有だけのもの) は PC の拡張へ渡さない', () => {
    forwardSharePointer({ t: 'wheel', x: 0.5, y: 0.5, d: 1 })
    expect(FakeChannel.instances).toHaveLength(0)
  })

  it('BroadcastChannel が無いブラウザでは何もしない', () => {
    ;(globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = undefined
    forwardSharePointer({ t: 'hide' })
    expect(FakeChannel.instances).toHaveLength(0)
  })
})
