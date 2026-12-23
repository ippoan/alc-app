import { describe, it, expect, vi } from 'vitest'
import { containPos, createPointerSender, isPcPointer, isPhoneShareInfo, isRemotePointer, POINTER_GAP_MS, WHEEL_GAP_MS, type RemotePointer } from '~/utils/remote-pointer'

// 画面共有のリモートポインタ: 映像 (object-fit: contain) の上の位置 → 共有画面の割合、送る間隔の間引き

describe('isRemotePointer', () => {
  it('move / click は有限の x・y が要る。hide はそれだけ', () => {
    expect(isRemotePointer({ t: 'move', x: 0.5, y: 0.25 })).toBe(true)
    expect(isRemotePointer({ t: 'click', x: 0, y: 1 })).toBe(true)
    expect(isRemotePointer({ t: 'hide' })).toBe(true)
    expect(isRemotePointer({ t: 'move', x: '0.5', y: 0.5 })).toBe(false)
    expect(isRemotePointer({ t: 'click', x: Number.NaN, y: 0.5 })).toBe(false)
    expect(isRemotePointer({ t: 'wheel', x: 0.5, y: 0.5 })).toBe(false)
    expect(isRemotePointer({ t: 'wheel', x: 0.5, y: 0.5, d: 1 })).toBe(true)
    expect(isRemotePointer({ t: 'other', x: 0.5, y: 0.5 })).toBe(false)
    expect(isRemotePointer({ t: 'touch', a: 2, x: 0.5, y: 0.5 })).toBe(true)
    expect(isRemotePointer({ t: 'touch', a: 3, x: 0.5, y: 0.5 })).toBe(false)
    expect(isRemotePointer({ t: 'button', id: 'back' })).toBe(true)
    expect(isRemotePointer({ t: 'button' })).toBe(false)
    const input = { t: 'input', id: 'memo', text: 'x', secret: '' }
    expect(isRemotePointer(input)).toBe(true)
    for (const bad of [{ id: 'shell' }, { text: 1 }, { secret: undefined }, { text: 'x'.repeat(501) }]) expect(isRemotePointer({ ...input, ...bad })).toBe(false)
  })

  it('★ PC の拡張へ渡してよいのは move / click / hide だけ', () => {
    expect(['move', 'click', 'hide', 'wheel', 'touch', 'button'].filter(t => isPcPointer({ t }))).toEqual(['move', 'click', 'hide'])
    expect(isPcPointer(null)).toBe(false)
  })

  it('携帯の機種とボタンの形', () => {
    const ok = { model: 'SHV43', hint: '', ssid: '', phoneNumber: '', buttons: [{ id: 'back', label: '戻る' }] }
    expect(isPhoneShareInfo(ok)).toBe(true)
    for (const bad of [null, 'x', { ...ok, model: 1 }, { ...ok, hint: null }, { ...ok, buttons: {} }, { ...ok, buttons: [null] }, { ...ok, buttons: [{ id: 'a' }] }]) expect(isPhoneShareInfo(bad)).toBe(false)
    expect(isRemotePointer(null)).toBe(false)
    expect(isRemotePointer('move')).toBe(false)
  })
})

describe('containPos', () => {
  const rect = (width: number, height: number) => ({ left: 10, top: 20, width, height })

  it('★ 黒帯なし: 要素の中の位置がそのまま割合', () => {
    const v = { videoWidth: 1920, videoHeight: 1080 }
    expect(containPos(v, rect(640, 360), 10 + 320, 20 + 90)).toEqual({ x: 0.5, y: 0.25 })
    expect(containPos(v, rect(640, 360), 10 + 640, 20 + 360)).toEqual({ x: 1, y: 1 })
  })

  it('★ 上下の黒帯 (16:9 を 640x480): 黒帯の上は null', () => {
    const v = { videoWidth: 1920, videoHeight: 1080 }
    expect(containPos(v, rect(640, 480), 10 + 320, 20 + 60)).toEqual({ x: 0.5, y: 0 })
    expect(containPos(v, rect(640, 480), 10 + 320, 20 + 240)).toEqual({ x: 0.5, y: 0.5 })
    expect(containPos(v, rect(640, 480), 10 + 320, 20 + 59)).toBeNull()
    expect(containPos(v, rect(640, 480), 10 + 320, 20 + 421)).toBeNull()
  })

  it('★ 左右の黒帯 (4:3 を 1000x300): 黒帯の上は null。小数 4 桁に丸める', () => {
    const v = { videoWidth: 1024, videoHeight: 768 }
    expect(containPos(v, rect(1000, 300), 10 + 299, 20 + 150)).toBeNull()
    expect(containPos(v, rect(1000, 300), 10 + 701, 20 + 150)).toBeNull()
    expect(containPos(v, rect(1000, 300), 10 + 300 + 400 / 3, 20 + 100)).toEqual({ x: 0.3333, y: 0.3333 })
  })

  it('映像がまだ来ていない・要素が隠れているときは null', () => {
    expect(containPos({ videoWidth: 0, videoHeight: 0 }, rect(640, 360), 100, 100)).toBeNull()
    expect(containPos({ videoWidth: 1920, videoHeight: 1080 }, rect(0, 0), 100, 100)).toBeNull()
  })
})

describe('createPointerSender', () => {
  function setup() {
    let t = 0
    const sent: RemotePointer[] = []
    const queued: Array<{ fn: () => void, at: number, id: number }> = []
    let nextId = 1
    const timers = {
      set: (fn: () => void, ms: number) => {
        const id = nextId++
        queued.push({ fn, at: t + ms, id })
        return id
      },
      clear: vi.fn((id: unknown) => {
        const i = queued.findIndex(q => q.id === id)
        if (i >= 0) queued.splice(i, 1)
      }),
    }
    const sender = createPointerSender((p) => {
      sent.push(p)
      return true
    }, () => t, timers)
    const advance = (ms: number) => {
      t += ms
      for (const q of queued.filter(q => q.at <= t)) {
        queued.splice(queued.indexOf(q), 1)
        q.fn()
      }
    }
    return { sender, sent, advance, timers, queued }
  }

  it('★ move は 33ms に間引き、詰まった分は最後の位置だけを後で送る', () => {
    const { sender, sent, advance } = setup()
    sender.move({ x: 0.1, y: 0.1 })
    advance(10)
    sender.move({ x: 0.2, y: 0.2 })
    advance(10)
    sender.move({ x: 0.3, y: 0.3 })
    expect(sent).toEqual([{ t: 'move', x: 0.1, y: 0.1 }])
    advance(POINTER_GAP_MS)
    expect(sent).toEqual([{ t: 'move', x: 0.1, y: 0.1 }, { t: 'move', x: 0.3, y: 0.3 }])
    // 間が空いていればすぐ送る
    advance(100)
    sender.move({ x: 0.4, y: 0.4 })
    expect(sent.at(-1)).toEqual({ t: 'move', x: 0.4, y: 0.4 })
    expect(sent).toHaveLength(3)
  })

  it('★ click はすぐ送り、溜めていた move は捨てる', () => {
    const { sender, sent, advance, queued } = setup()
    sender.move({ x: 0.1, y: 0.1 })
    advance(5)
    sender.move({ x: 0.2, y: 0.2 })
    sender.click({ x: 0.7, y: 0.7 })
    expect(queued).toHaveLength(0)
    advance(100)
    expect(sent).toEqual([{ t: 'move', x: 0.1, y: 0.1 }, { t: 'click', x: 0.7, y: 0.7 }])
    // 黒帯の上の click は送らない
    sender.click(null)
    expect(sent).toHaveLength(2)
  })

  it('★ 黒帯・外へ出たら hide を 1 回だけ。出していないときは送らない', () => {
    const { sender, sent, advance } = setup()
    sender.hide()
    sender.move(null)
    expect(sent).toEqual([])
    sender.move({ x: 0.5, y: 0.5 })
    advance(5)
    sender.move({ x: 0.6, y: 0.6 }) // 溜まる
    sender.move(null)
    sender.hide()
    advance(100)
    expect(sent).toEqual([{ t: 'move', x: 0.5, y: 0.5 }, { t: 'hide' }])
  })

  it('溜めが無いときの時計の合図は何も送らない', () => {
    let fire: (() => void) | null = null
    const sent: RemotePointer[] = []
    const sender = createPointerSender((p) => {
      sent.push(p)
      return true
    }, () => 0, { set: (fn) => { fire = fn; return 1 }, clear: () => {} })
    sender.move({ x: 0.1, y: 0.1 })
    sender.move({ x: 0.2, y: 0.2 }) // 溜まって時計が立つ
    sender.click({ x: 0.3, y: 0.3 }) // 溜めを捨てる (clear が効かない時計でも)
    fire!()
    expect(sent).toEqual([{ t: 'move', x: 0.1, y: 0.1 }, { t: 'click', x: 0.3, y: 0.3 }])
  })

  it('既定の時計と timer でも動く', () => {
    vi.useFakeTimers()
    const sent: RemotePointer[] = []
    const sender = createPointerSender((p) => {
      sent.push(p)
      return true
    })
    sender.move({ x: 0.1, y: 0.1 })
    sender.move({ x: 0.2, y: 0.2 })
    vi.advanceTimersByTime(POINTER_GAP_MS + 1)
    sender.move({ x: 0.3, y: 0.3 })
    sender.hide()
    expect(sent.map(p => p.t)).toEqual(['move', 'move', 'hide'])
    vi.useRealTimers()
  })
})

describe('createPointerSender の wheel', () => {
  it('向きだけを送り、細かい分・黒帯の上・動きなしは捨てる', () => {
    let t = 0
    const send = vi.fn(() => true)
    const s = createPointerSender(send, () => t)
    const at = { x: 0.5, y: 0.5 }
    s.wheel(at, 120)
    s.wheel(at, 120)
    t = WHEEL_GAP_MS
    s.wheel(null, 120)
    s.wheel(at, 0)
    s.wheel(at, -3)
    expect(send.mock.calls).toEqual([[{ t: 'wheel', ...at, d: 1 }], [{ t: 'wheel', ...at, d: -1 }]])
  })
})
