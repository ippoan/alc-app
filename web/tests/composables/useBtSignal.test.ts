// 電波の強さを続けて測る (Refs ippoan/alc-app#1228)。アドレスはでたらめな値
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { withSetup } from '../helpers/with-setup'
import { BT_SIGNAL_MAX_ROWS, useBtSignal } from '~/composables/useBtSignal'

const bt = vi.hoisted(() => ({
  fetchBtLocal: vi.fn(), btSignalTarget: vi.fn(async () => 'target'), isBtProbing: vi.fn(() => false), isBtMeasuring: vi.fn(() => false), measureBtSignal: vi.fn(),
}))
vi.mock('~/utils/bt-login', async importOriginal => ({ ...await importOriginal<typeof import('~/utils/bt-login')>(), ...bt }))

const PHONE = 'AA:BB:CC:00:11:22'
const got = (median: number) => ({ kind: 'received', reachable: true, strength: { median, min: median, max: median, count: 1 }, screenOn: null, message: null, absent: false })
/** 1 回 12 秒かかる測定 */
const slow = (value: unknown, ms = 12_000) => () => new Promise((r) => { setTimeout(() => r(value), ms) })

let unmount: (() => void) | null = null
function mount() {
  const [res, app] = withSetup(() => useBtSignal(() => PHONE))
  unmount = () => app.unmount()
  return res
}
const wait = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); await flushPromises() }

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  bt.fetchBtLocal.mockResolvedValue({ ok: true, address: 'AA:BB:CC:00:11:99', name: 'PC' })
  bt.isBtProbing.mockReturnValue(false)
  bt.measureBtSignal.mockReset().mockImplementation(slow(got(-60)))
})
afterEach(() => {
  unmount?.()
  unmount = null
  vi.useRealTimers()
})

describe('useBtSignal', () => {
  it('★ 押すまで測らない。測っている間は 15 秒ごとに 1 回で、新しい順に並べる', async () => {
    const s = mount()
    await wait(60_000)
    expect(bt.fetchBtLocal).not.toHaveBeenCalled()
    await s.start()
    expect(s.running.value).toBe(true)
    expect(bt.btSignalTarget).toHaveBeenCalledWith('AA:BB:CC:00:11:99')
    expect(bt.measureBtSignal).toHaveBeenCalledWith(PHONE, 'target')
    bt.measureBtSignal.mockImplementation(slow(got(-70)))
    await wait(14_999)
    expect(bt.measureBtSignal).toHaveBeenCalledTimes(1)
    await wait(1)
    expect(bt.measureBtSignal).toHaveBeenCalledTimes(2)
    await wait(12_000)
    expect(s.rows.value.map(r => r.strength?.median)).toEqual([-70, -60])
    expect(s.rows.value[0]!.at - s.rows.value[1]!.at).toBe(15_000)
  })

  it('★ 場所のメモは、書いた後に測りはじめた行から付く', async () => {
    const s = mount()
    s.place.value = ' 机 '
    await s.start()
    s.place.value = '廊下'
    await wait(27_000)
    expect(s.rows.value.map(r => r.place)).toEqual(['廊下', '机'])
  })

  it('★ ログインの見張りが呼び出している途中なら、その回は測らない', async () => {
    const s = mount()
    bt.isBtProbing.mockReturnValueOnce(true)
    await s.start()
    await wait(14_999)
    expect(bt.measureBtSignal).not.toHaveBeenCalled()
    await wait(1)
    expect(bt.measureBtSignal).toHaveBeenCalledTimes(1)
  })

  it('★ 見張りが電波も測っている途中なら、その結果を使う', async () => {
    const s = mount()
    bt.isBtProbing.mockReturnValue(true)
    bt.isBtMeasuring.mockReturnValueOnce(true)
    await s.start()
    expect(bt.measureBtSignal).toHaveBeenCalledTimes(1)
  })

  it('長引いたら 1 秒空けて続け、履歴は 40 行まで', async () => {
    const s = mount()
    bt.measureBtSignal.mockImplementation(slow(got(-60), 20_000))
    await s.start()
    await wait(20_999)
    expect(bt.measureBtSignal).toHaveBeenCalledTimes(1)
    await wait(1)
    expect(bt.measureBtSignal).toHaveBeenCalledTimes(2)
    await wait(21_000 * 45)
    expect(s.rows.value).toHaveLength(BT_SIGNAL_MAX_ROWS)
    expect(new Set(s.rows.value.map(r => r.id)).size).toBe(BT_SIGNAL_MAX_ROWS)
  })

  it('★ 止めたら・離れたら続けず、待っていた結果も使わない。履歴は止めても残る', async () => {
    const s = mount()
    await s.start()
    await wait(15_000)
    s.stop()
    await wait(60_000)
    expect(s.running.value).toBe(false)
    expect(bt.measureBtSignal).toHaveBeenCalledTimes(2)
    expect(s.rows.value).toHaveLength(1)

    void s.start()
    s.stop()
    await wait(0)
    void s.start()
    await flushPromises()
    unmount!()
    unmount = null
    await wait(60_000)
    expect(bt.measureBtSignal).toHaveBeenCalledTimes(3)
  })

  it('★ 宛先を計算している間に止めたら測らない', async () => {
    let done!: (v: string) => void
    bt.btSignalTarget.mockReturnValueOnce(new Promise((r) => { done = r }))
    const s = mount()
    void s.start()
    await flushPromises()
    s.stop()
    done('target')
    await wait(0)
    expect(bt.measureBtSignal).not.toHaveBeenCalled()
  })

  it('PC のアドレスを読めなければ、理由を出して止まる', async () => {
    bt.fetchBtLocal.mockResolvedValueOnce({ ok: false, absent: false, message: 'Bluetooth がオフです' })
    const s = mount()
    await s.start()
    expect(s.error.value).toBe('Bluetooth がオフです')
    expect(s.running.value).toBe(false)
    await s.start()
    expect(s.error.value).toBeNull()
  })
})
