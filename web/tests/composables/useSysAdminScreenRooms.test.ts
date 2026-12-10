import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { withSetup } from '../helpers/with-setup'
import { useSysAdminScreenRooms } from '~/composables/useSysAdminScreenRooms'

// システム管理者に見せる画面共有の部屋の一覧を、システム管理者のログインの鍵で購読する

const accessToken = ref<string | null>('admin-jwt')
mockNuxtImport('useAuth', () => () => ({ accessToken }))

class FakeWs {
  static instances: FakeWs[] = []
  onopen: (() => void) | null = null
  onmessage: ((e: { data: unknown }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  sent: unknown[] = []
  closed = false
  constructor(public url: string) {
    FakeWs.instances.push(this)
  }

  send(data: unknown) {
    this.sent.push(data)
  }

  close() {
    this.closed = true
  }
}

const last = () => FakeWs.instances[FakeWs.instances.length - 1]!

beforeEach(() => {
  vi.useFakeTimers()
  FakeWs.instances = []
  accessToken.value = 'admin-jwt'
  vi.stubGlobal('WebSocket', FakeWs)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** 購読を張って返す (後片付けは呼び出し側で stop) */
function subscribe() {
  const [api] = withSetup(() => useSysAdminScreenRooms())
  api.start()
  return api
}

describe('useSysAdminScreenRooms', () => {
  it('★ 鍵を付けて /watch-rooms に繋ぎ、届いた一覧から screen-sys- の部屋だけを持つ', () => {
    const api = subscribe()
    expect(last().url).toBe('ws://localhost:8787/watch-rooms?token=admin-jwt')
    last().onmessage!({ data: JSON.stringify({ type: 'rooms_updated', rooms: ['screen-sys-a', 'screen-b', 'room-1'] }) })
    expect(api.rooms.value).toEqual(['screen-sys-a'])
    // 他の種類・壊れた frame は捨てる
    last().onmessage!({ data: JSON.stringify({ type: 'room_answered', roomId: 'x' }) })
    last().onmessage!({ data: 'not json' })
    expect(api.rooms.value).toEqual(['screen-sys-a'])
    expect(api.token()).toBe('admin-jwt')
    api.stop()
  })

  it('★ 購読は参照カウント。最後の 1 つが外れたら閉じる', () => {
    const a = subscribe()
    const b = subscribe()
    expect(FakeWs.instances).toHaveLength(1)
    a.stop()
    expect(last().closed).toBe(false)
    b.stop()
    expect(last().closed).toBe(true)
    // 余分な stop は何もしない
    b.stop()
  })

  it('開いたら生存確認を送り、切れたら張り直す', () => {
    const api = subscribe()
    const first = last()
    first.onopen!()
    vi.advanceTimersByTime(30000)
    expect(first.sent).toEqual(['ping'])

    first.onclose!()
    vi.advanceTimersByTime(3000)
    expect(FakeWs.instances).toHaveLength(2)
    // 閉じた後は生存確認を止めている
    vi.advanceTimersByTime(30000)
    expect(first.sent).toEqual(['ping'])
    api.stop()
  })

  it('エラーなら閉じる (閉じた後に張り直す)', () => {
    const api = subscribe()
    last().onerror!()
    expect(last().closed).toBe(true)
    api.stop()
  })

  it('★ ログインの鍵が無いあいだは繋がず、試し直す', () => {
    accessToken.value = null
    const api = subscribe()
    expect(FakeWs.instances).toHaveLength(0)
    accessToken.value = 'admin-jwt'
    vi.advanceTimersByTime(3000)
    expect(FakeWs.instances).toHaveLength(1)
    api.stop()
  })

  it('止めると、張り直しの予定も消える', () => {
    accessToken.value = null
    const api = subscribe()
    api.stop()
    accessToken.value = 'admin-jwt'
    vi.advanceTimersByTime(3000)
    expect(FakeWs.instances).toHaveLength(0)
  })

  describe('reload', () => {
    it('★ 鍵を付けて /active-rooms を引き、screen-sys- の部屋だけを持つ', async () => {
      const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ rooms: ['screen-sys-a', 'screen-b'] }) }))
      vi.stubGlobal('fetch', fetchMock)
      const [api] = withSetup(() => useSysAdminScreenRooms())
      await expect(api.reload()).resolves.toBe(true)
      expect(fetchMock).toHaveBeenCalledWith('http://localhost:8787/active-rooms?token=admin-jwt')
      expect(api.rooms.value).toEqual(['screen-sys-a'])
    })

    it('鍵が無い・応答が失敗・通信が落ちたら false', async () => {
      const [api] = withSetup(() => useSysAdminScreenRooms())
      accessToken.value = null
      await expect(api.reload()).resolves.toBe(false)

      accessToken.value = 'admin-jwt'
      vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })))
      await expect(api.reload()).resolves.toBe(false)
      vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
      await expect(api.reload()).resolves.toBe(false)
    })
  })
})
