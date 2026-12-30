import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  createShareFileReceiver, createShareFileSender, formatFileSize, safeShareFileName, shareFileStatusText,
  SHARE_FILE_BUFFER_BYTES, SHARE_FILE_CHUNK_BYTES, SHARE_FILE_IDLE_SECONDS, SHARE_FILE_MAX_BYTES, SHARE_FILES_MAX_COUNT,
  type ShareFile, type ShareFileSend,
} from '~/utils/share-file'

function fakeChannel() {
  return {
    sent: [] as unknown[],
    send: vi.fn(function (this: { sent: unknown[] }, data: unknown) { this.sent.push(data) }),
    bufferedAmount: 0,
    bufferedAmountLowThreshold: 0,
    onbufferedamountlow: null as any,
    onmessage: null as any,
    binaryType: 'blob' as BinaryType,
  }
}
type Fake = ReturnType<typeof fakeChannel>
const messages = (ch: Fake) => ch.sent.filter(d => typeof d === 'string').map(d => JSON.parse(d as string))
const chunks = (ch: Fake) => ch.sent.filter(d => d instanceof ArrayBuffer) as ArrayBuffer[]
const pattern = (size: number) => Uint8Array.from({ length: size }, (_, i) => i % 251)
const fileOf = (size: number, name = 'log.txt') => ({ name, size, arrayBuffer: async () => pattern(size).buffer as ArrayBuffer })
const settleMicrotasks = () => vi.advanceTimersByTimeAsync(0)

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

function makeSender() {
  const ch = fakeChannel()
  const states: ShareFileSend[] = []
  const sender = createShareFileSender(ch as any, s => states.push(s))
  return { ch, sender, states, last: () => states.at(-1)! }
}
function makeReceiver() {
  const ch = fakeChannel()
  const files: ShareFile[] = []
  const onFull = vi.fn()
  const receiver = createShareFileReceiver(ch as any, { stored: () => files, onFile: f => files.push(f), onFull })
  const say = (m: unknown) => ch.onmessage?.({ data: JSON.stringify(m) })
  const bytes = (n: number) => ch.onmessage?.({ data: new ArrayBuffer(n) })
  return { ch, files, onFull, receiver, say, bytes }
}

describe('送る側と受ける側をつなぐ', () => {
  it.each([0, 1, SHARE_FILE_CHUNK_BYTES, SHARE_FILE_CHUNK_BYTES * 3 + 5])('★ %i バイトのファイルがそのまま届き、受け手の返事で「届きました」になる', async (size) => {
    const s = makeSender()
    const r = makeReceiver()
    s.ch.send.mockImplementation((data: unknown) => { r.ch.onmessage({ data }) })
    r.ch.send.mockImplementation((data: unknown) => { s.ch.onmessage({ data }) })
    await s.sender.send(fileOf(size))
    expect(r.ch.binaryType).toBe('arraybuffer')
    expect(r.files).toHaveLength(1)
    expect(r.files[0]!.name).toBe('log.txt')
    expect(Buffer.from(r.files[0]!.bytes).equals(Buffer.from(pattern(size)))).toBe(true)
    expect(s.last()).toEqual({ name: 'log.txt', size, percent: 100, status: 'done' })
    expect(r.ch.send).toHaveBeenCalledTimes(1)
  })
})

describe('createShareFileSender', () => {
  it('★ 16KB ごとに分け、返事が来るまで「届きました」にしない。番号の違う返事・壊れた返事は無視する', async () => {
    const { ch, sender, last } = makeSender()
    await sender.send(fileOf(SHARE_FILE_CHUNK_BYTES + 10))
    expect(chunks(ch).map(c => c.byteLength)).toEqual([SHARE_FILE_CHUNK_BYTES, 10])
    expect(messages(ch)).toEqual([{ type: 'start', id: 1, name: 'log.txt', size: SHARE_FILE_CHUNK_BYTES + 10 }, { type: 'end', id: 1 }])
    for (const data of ['not json', '3', JSON.stringify({ type: 'done', id: 9, ok: true }), JSON.stringify({ type: 'x', id: 1 }), new ArrayBuffer(1)]) ch.onmessage({ data })
    expect(last().status).toBe('sending')
    ch.onmessage({ data: JSON.stringify({ type: 'done', id: 1, ok: false }) })
    expect(last().status).toBe('failed')
    // 終わった後の返事では変わらない
    ch.onmessage({ data: JSON.stringify({ type: 'done', id: 1, ok: true }) })
    expect(last().status).toBe('failed')
  })

  it('★ 送り待ちがたまったら減るまで次を渡さず、進み具合は相手へ出ていった分だけ数える', async () => {
    const { ch, sender, last } = makeSender()
    const size = SHARE_FILE_CHUNK_BYTES * 4
    ch.send.mockImplementation(function (this: Fake, d: unknown) {
      this.sent.push(d)
      if (d instanceof ArrayBuffer) this.bufferedAmount = SHARE_FILE_BUFFER_BYTES + 1
    })
    void sender.send(fileOf(size))
    await settleMicrotasks()
    expect(ch.bufferedAmountLowThreshold).toBe(SHARE_FILE_BUFFER_BYTES)
    expect(chunks(ch)).toHaveLength(1)
    expect(last().percent).toBe(0)
    for (const n of [2, 3, 4]) {
      ch.bufferedAmount = 0
      ch.onbufferedamountlow()
      await settleMicrotasks()
      expect(chunks(ch)).toHaveLength(n)
      expect(last().percent).toBe((n - 1) * 25)
    }
    expect(messages(ch).at(-1)).toEqual({ type: 'end', id: 1 })
    // 送っていないときの通知では何も起きない
    sender.stop()
    ch.onbufferedamountlow()
  })

  it('★ 1 度に 1 つ。途中に頼まれた 2 つ目は送らない', async () => {
    const { ch, sender } = makeSender()
    await sender.send(fileOf(1))
    await sender.send(fileOf(1, 'b.txt'))
    expect(messages(ch).filter(m => m.type === 'start')).toHaveLength(1)
  })

  it('★ 全部渡してから 30 秒返事が無ければ失敗。その後の新しい送信はできる', async () => {
    const { ch, sender, last } = makeSender()
    await sender.send(fileOf(5))
    await vi.advanceTimersByTimeAsync(SHARE_FILE_IDLE_SECONDS * 1000)
    expect(last()).toMatchObject({ status: 'sending', percent: 100 })
    await vi.advanceTimersByTimeAsync(1000)
    expect(last().status).toBe('failed')
    await sender.send(fileOf(0))
    expect(messages(ch).at(-1)).toEqual({ type: 'end', id: 2 })
    await vi.advanceTimersByTimeAsync(1000)
    expect(last()).toMatchObject({ status: 'sending', percent: 0 })
  })

  it('★ 遅くても進んでいる間は失敗にせず、止まってから 30 秒で失敗にして待ちも解ける', async () => {
    const { ch, sender, last } = makeSender()
    let done = false
    void sender.send(fileOf(SHARE_FILE_BUFFER_BYTES * 4)).then(() => { done = true })
    ch.send.mockImplementation(function (this: Fake, d: unknown) { if (d instanceof ArrayBuffer) this.bufferedAmount += d.byteLength })
    await settleMicrotasks()
    for (let i = 0; i < 100; i++) {
      ch.bufferedAmount -= 10
      await vi.advanceTimersByTimeAsync(1000)
    }
    expect(last().status).toBe('sending')
    await vi.advanceTimersByTimeAsync(SHARE_FILE_IDLE_SECONDS * 1000)
    expect(last().status).toBe('failed')
    expect(done).toBe(true)
  })

  it('★ 止めると、待っている途中でも必ず終わる (読み込み中・送り待ち)', async () => {
    for (const waiting of ['read', 'buffer'] as const) {
      const { ch, sender, last } = makeSender()
      let release = (_: ArrayBuffer) => {}
      if (waiting === 'buffer') ch.bufferedAmount = SHARE_FILE_BUFFER_BYTES + 1
      const file = waiting === 'read' ? { ...fileOf(5), arrayBuffer: () => new Promise<ArrayBuffer>((r) => { release = r }) } : fileOf(5)
      const sending = sender.send(file)
      await settleMicrotasks()
      sender.stop()
      release(new ArrayBuffer(5))
      await sending
      expect(last().status).toBe('failed')
      expect(chunks(ch)).toHaveLength(0)
      sender.stop()
    }
  })

  it('読めないファイル・閉じたチャネルは失敗にする。止めた後の例外では二重に知らせない', async () => {
    const a = makeSender()
    await a.sender.send({ ...fileOf(5), arrayBuffer: async () => { throw new Error('gone') } })
    expect(a.last().status).toBe('failed')
    const b = makeSender()
    b.ch.send.mockImplementation(() => { throw new Error('closed') })
    await b.sender.send(fileOf(5))
    expect(b.last().status).toBe('failed')
    const c = makeSender()
    let reject = (_: Error) => {}
    const sending = c.sender.send({ ...fileOf(5), arrayBuffer: () => new Promise<ArrayBuffer>((_, r) => { reject = r }) })
    c.sender.stop()
    reject(new Error('gone'))
    await sending
    expect(c.states.filter(s => s.status === 'failed')).toHaveLength(1)
  })
})

describe('createShareFileReceiver', () => {
  it('★ 申告より多くても少なくても全体を捨てて、失敗を 1 通だけ返す', () => {
    const { ch, files, say, bytes } = makeReceiver()
    say({ type: 'start', id: 1, name: 'a', size: 10 })
    bytes(6)
    bytes(5)
    bytes(5)
    say({ type: 'end', id: 1 })
    expect(messages(ch)).toEqual([{ type: 'done', id: 1, ok: false }])
    say({ type: 'start', id: 2, name: 'a', size: 10 })
    bytes(9)
    say({ type: 'end', id: 2 })
    expect(messages(ch).at(-1)).toEqual({ type: 'done', id: 2, ok: false })
    expect(files).toEqual([])
  })

  it.each([-1, 1.5, '5', null, undefined, SHARE_FILE_MAX_BYTES + 1])('★ 大きさの申告が %s なら受け始めない', (size) => {
    const { ch, files, say, bytes } = makeReceiver()
    say({ type: 'start', id: 1, name: 'a', size })
    bytes(1)
    say({ type: 'end', id: 1 })
    expect(messages(ch)).toEqual([{ type: 'done', id: 1, ok: false }])
    expect(files).toEqual([])
  })

  it('申告の前の中身・終わり・想定外の形は捨てる', () => {
    const { ch, files, say, bytes } = makeReceiver()
    bytes(3)
    say({ type: 'end' })
    say({ type: 'other' })
    say(null)
    say({ type: 'start', id: 'x', name: 'a', size: 1 })
    ch.onmessage({ data: 'not json' })
    ch.onmessage({ data: new Blob(['x']) })
    expect(ch.sent).toEqual([])
    expect(files).toEqual([])
  })

  it('★ 途中で次の申告が来たら、前のものは失敗にして次を受ける', () => {
    const { ch, files, say, bytes } = makeReceiver()
    say({ type: 'start', id: 1, name: 'a', size: 4 })
    bytes(2)
    say({ type: 'start', id: 2, name: 'b', size: 2 })
    bytes(2)
    say({ type: 'end', id: 2 })
    expect(messages(ch)).toEqual([{ type: 'done', id: 1, ok: false }, { type: 'done', id: 2, ok: true }])
    expect(files.map(f => f.name)).toEqual(['b'])
  })

  it('★ ためるのは 20 件・合計 50 MB まで。超える分は断って知らせる', () => {
    const byCount = makeReceiver()
    for (let i = 0; i <= SHARE_FILES_MAX_COUNT; i++) {
      byCount.say({ type: 'start', id: i, name: 'a', size: 0 })
      byCount.say({ type: 'end', id: i })
    }
    expect(byCount.files).toHaveLength(SHARE_FILES_MAX_COUNT)
    expect(byCount.onFull).toHaveBeenCalledTimes(1)
    expect(messages(byCount.ch).at(-1)).toEqual({ type: 'done', id: SHARE_FILES_MAX_COUNT, ok: false })

    const bySize = makeReceiver()
    for (let i = 0; i < 5; i++) bySize.files.push({ name: 'x', bytes: new Uint8Array(SHARE_FILE_MAX_BYTES), at: 0 })
    bySize.say({ type: 'start', id: 1, name: 'a', size: 1 })
    expect(bySize.onFull).toHaveBeenCalledTimes(1)
  })

  it('途中で切れたら捨てる。返事が送れなくても例外にしない。閉じた後は受けない', () => {
    const { ch, files, say, bytes, receiver } = makeReceiver()
    ch.send.mockImplementation(() => { throw new Error('closed') })
    say({ type: 'start', id: 1, name: 'a', size: 2 })
    receiver.abort()
    bytes(2)
    say({ type: 'end', id: 1 })
    expect(files).toEqual([])
    receiver.close()
    expect(ch.onmessage).toBeNull()
  })
})

describe('safeShareFileName', () => {
  it.each([
    ['ログ 2026.txt', 'ログ 2026.txt'],
    ['../..\\a\u0000b\u0085.txt', '....ab.txt'],
    ['a\u202Etxt.exe\u2066', 'atxt.exe'],
    ['', '受け取ったファイル'],
    [' .. ', '受け取ったファイル'],
    [undefined, '受け取ったファイル'],
  ])('%j → %j', (name, safe) => {
    expect(safeShareFileName(name)).toBe(safe)
  })

  it('★ 長い名前は拡張子を残して切る。文字の途中では切らない', () => {
    expect(safeShareFileName(`${'あ'.repeat(200)}.log`)).toBe(`${'あ'.repeat(96)}.log`)
    expect(safeShareFileName('😀'.repeat(200))).toBe('😀'.repeat(100))
  })
})

it('大きさと様子の表示', () => {
  expect([0, 1023, 115 * 1024, SHARE_FILE_MAX_BYTES].map(formatFileSize)).toEqual(['0 B', '1023 B', '115.0 KB', '10.0 MB'])
  const text = (status: ShareFileSend['status']) => shareFileStatusText({ name: 'a', size: 1, percent: 40, status })
  expect((['sending', 'done', 'failed', 'too-large'] as const).map(text)).toEqual(['送っています... 40%', '届きました', '送れませんでした', '送れるのは 10 MB までです'])
})
