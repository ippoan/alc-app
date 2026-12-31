// USB で最初のファームを書く手順。esptool-js は差し替え、「何を確かめてから・何を書くか」を固定する
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { confirmEnvFlash, flashEnvSensor, latestEnvVersion, loadEnvFirmware } from '~/utils/env-sensor-flash'

const loader = {
  main: vi.fn(), detectFlashSize: vi.fn(), writeFlash: vi.fn(), after: vi.fn(),
  chip: { CHIP_NAME: 'ESP32-S3', readMac: vi.fn(async () => 'AA:BB:CC:00:11:22') },
}
const disconnect = vi.fn()
vi.mock('esptool-js', () => ({
  ESPLoader: vi.fn(function () { return loader }),
  Transport: vi.fn(function () { return { disconnect } }),
}))
const FW = { version: 'v', parts: [{ data: new Uint8Array(100), address: 0 }, { data: new Uint8Array(300), address: 0x10000 }] }

/** `answer` を返す端末。null なら黙っている */
function fakePort(answer: string | null) {
  let ctl!: ReadableStreamDefaultController<Uint8Array>
  return {
    open: vi.fn(async () => {}), close: vi.fn(async () => {}),
    readable: new ReadableStream<Uint8Array>({ start(c) { ctl = c } }),
    writable: new WritableStream<Uint8Array>({ write() {
      // 行の途中で切れて届く
      if (answer !== null) for (const part of [answer.slice(0, 9), answer.slice(9)]) ctl.enqueue(new TextEncoder().encode(part))
    } }),
  }
}
type FakePort = ReturnType<typeof fakePort>
const run = (port: FakePort, confirm = vi.fn(() => true), progress = vi.fn()) =>
  ({ confirm, progress, done: flashEnvSensor(port as unknown as SerialPort, FW, confirm, progress) })

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  loader.chip.CHIP_NAME = 'ESP32-S3'
  loader.detectFlashSize.mockResolvedValue('8MB')
  loader.writeFlash.mockResolvedValue(undefined)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('flashEnvSensor', () => {
  it('★ 名乗りと MAC を確かめてから書き、全体の進みを出し、再起動して放す', async () => {
    loader.writeFlash.mockImplementation(async (o) => {
      o.reportProgress(0, 100, 100)
      o.reportProgress(1, 150, 300)
      o.reportProgress(1, 304, 304)
    })
    const port = fakePort('I (1) log\nDEVICE timecard VER=1 FLAVOR=timecard-vein-gps\n')
    const { done, confirm, progress } = run(port)
    expect(await done).toBe('aabbcc001122')
    expect(confirm).toHaveBeenCalledWith('aabbcc001122', 'timecard-vein-gps')
    expect(progress.mock.calls.flat()).toEqual([25, 62, 100])
    expect(loader.writeFlash).toHaveBeenCalledWith(expect.objectContaining({ fileArray: FW.parts, eraseAll: false }))
    expect(port.close).toHaveBeenCalled()
    expect(loader.after).toHaveBeenCalledWith('hard_reset')
    expect(disconnect).toHaveBeenCalled()
  })

  it('FLAVOR の無い古い名乗りは機種で、黙っている新品は null で確かめる', async () => {
    const old = run(fakePort('DEVICE alarm VER=1\n'))
    await old.done
    expect(old.confirm).toHaveBeenCalledWith(expect.anything(), 'alarm')
    const silent = run(fakePort(null))
    await vi.advanceTimersByTimeAsync(3000)
    await silent.done
    expect(silent.confirm).toHaveBeenCalledWith(expect.anything(), null)
  })

  it('★ 断られたら書かない。別の機種 (CoreS3・C6) は確かめる前に断る。どれも再起動して戻す', async () => {
    const answer = 'DEVICE env FLAVOR=env\n'
    expect(await run(fakePort(answer), vi.fn(() => false)).done).toBeNull()
    for (const [chip, size] of [['ESP32-S3', '16MB'], ['ESP32-C6', '8MB'], ['ESP32-S3', undefined]] as const) {
      loader.chip.CHIP_NAME = chip
      loader.detectFlashSize.mockResolvedValue(size)
      const { done, confirm } = run(fakePort(answer))
      await expect(done).rejects.toThrow('ではありません')
      expect(confirm).not.toHaveBeenCalled()
    }
    expect(loader.writeFlash).not.toHaveBeenCalled()
    expect(loader.after).toHaveBeenCalledTimes(4)
    expect(disconnect).toHaveBeenCalledTimes(4)
  })

  it('ほかの探索が開いている間は空くのを待ち、空かなければ諦める', async () => {
    const port = fakePort('DEVICE env FLAVOR=env\n')
    port.open.mockRejectedValueOnce(new Error('busy'))
    const { done } = run(port)
    await vi.advanceTimersByTimeAsync(1000)
    expect(await done).toBe('aabbcc001122')
    const stuck = fakePort(null)
    stuck.open.mockRejectedValue(new Error('busy'))
    const failed = expect(run(stuck).done).rejects.toThrow('busy')
    await vi.advanceTimersByTimeAsync(20_000)
    await failed
  })
})

it('★ 書く前に、いま何として動いている端末かを見せて確かめる', () => {
  const ask = vi.fn((_: string) => false)
  vi.stubGlobal('confirm', ask)
  expect(confirmEnvFlash('aabb', 'timecard-vein-gps')).toBe(false)
  expect(ask).toHaveBeenLastCalledWith(expect.stringMatching(/aabb[^]*timecard-vein-gps[^]*使えなくなります/))
  confirmEnvFlash('aabb', null)
  expect(ask).toHaveBeenLastCalledWith(expect.stringContaining('新品'))
  confirmEnvFlash('aabb', 'env')
  expect(ask).toHaveBeenLastCalledWith(expect.stringContaining('書き直します'))
})

describe('loadEnvFirmware', () => {
  const manifest = { version: '0.1.0+x', builds: [{ parts: [{ path: 'firmware/b.bin?v=1', offset: 0 }, { path: 'firmware/m.bin?v=1', offset: 65536 }] }] }
  const serve = (boot: number[]) => vi.stubGlobal('fetch', vi.fn(async (url: URL) =>
    url.pathname.endsWith('.json') ? Response.json(manifest) : new Response(new Uint8Array(url.pathname.endsWith('b.bin') ? boot : [1]))))

  it('配布元から取り、位置を付けて返す', async () => {
    serve([0xE9, 2])
    expect(await latestEnvVersion()).toBe('0.1.0+x')
    expect(await loadEnvFirmware()).toEqual({
      version: '0.1.0+x',
      parts: [{ data: new Uint8Array([0xE9, 2]), address: 0 }, { data: new Uint8Array([1]), address: 65536 }],
    })
    expect(vi.mocked(fetch).mock.calls[0]![0].toString()).toBe('https://ippoan.github.io/alc-app-s3/manifest-env.json')
  })
  it('イメージでないもの・取れないときは投げる', async () => {
    serve([0x3C])
    await expect(loadEnvFirmware()).rejects.toThrow('形が違います')
    manifest.builds[0]!.parts.shift()
    await expect(loadEnvFirmware()).rejects.toThrow('形が違います')
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })))
    await expect(loadEnvFirmware()).rejects.toThrow('404')
  })
})
