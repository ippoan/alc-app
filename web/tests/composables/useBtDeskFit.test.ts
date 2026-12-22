// 「机の上に置いて合わせる」(Refs ippoan/alc-app#1228)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { withSetup } from '../helpers/with-setup'
import { useBtDeskFit } from '~/composables/useBtDeskFit'

const bt = vi.hoisted(() => ({ isBtProbing: vi.fn(() => false), isBtMeasuring: vi.fn(() => false), measureBtPhone: vi.fn() }))
vi.mock('~/utils/bt-login', async importOriginal => ({ ...await importOriginal<typeof import('~/utils/bt-login')>(), ...bt }))

const heard = (median: number) => ({ strength: { median }, message: null })
const missed = (message: string | null = null) => ({ strength: null, message })
let unmount: (() => void) | null = null
const onFit = vi.fn()
function mount() {
  const [res, app] = withSetup(() => useBtDeskFit(() => 'phone', onFit))
  unmount = () => app.unmount()
  return res
}
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  bt.isBtProbing.mockReturnValue(false)
  bt.measureBtPhone.mockReset().mockResolvedValue(heard(-50))
})
afterEach(() => {
  unmount?.()
  unmount = null
  vi.useRealTimers()
})

describe('useBtDeskFit', () => {
  it('★ 15 秒ごとに 4 回測り、一番低い中央値 − 3 dB に決める', async () => {
    bt.measureBtPhone.mockResolvedValueOnce(heard(-46)).mockResolvedValueOnce(heard(-52)).mockResolvedValueOnce(missed())
    const f = mount()
    f.start()
    await wait(0)
    expect(f.rounds.value).toBe(1)
    await wait(30_000)
    expect(f.running.value).toBe(true)
    expect(onFit).not.toHaveBeenCalled()
    await wait(15_000)
    expect(onFit.mock.calls).toEqual([[-55]])
    expect(f.running.value).toBe(false)
    await wait(60_000)
    expect(bt.measureBtPhone).toHaveBeenCalledTimes(4)
    expect(bt.measureBtPhone).toHaveBeenCalledWith('phone')
  })

  it.each([
    ['理由が無い', null, '携帯を机の上に置いたまま、もう一度お試しください'],
    ['理由が在る', 'Bluetooth がオフです', 'Bluetooth がオフです'],
  ])('★ 3 回受けられなければ合わせない (%s)。やり直せる', async (_name, message, shown) => {
    bt.measureBtPhone.mockResolvedValueOnce(heard(-46)).mockResolvedValueOnce(heard(-46)).mockResolvedValueOnce(missed(message)).mockResolvedValueOnce(missed(message))
    const f = mount()
    f.start()
    await wait(45_000)
    expect(onFit).not.toHaveBeenCalled()
    expect(f.error.value).toContain('4 回のうち 2 回しか')
    expect(f.error.value).toContain(shown)
    f.start()
    expect(f.error.value).toBeNull()
    await wait(45_000)
    expect(onFit).toHaveBeenCalledWith(-53)
  })

  it('★ 見張りが呼び出しだけをしている途中の回は数えない。電波も測っている途中なら使う', async () => {
    bt.isBtProbing.mockReturnValue(true)
    bt.isBtMeasuring.mockReturnValueOnce(false).mockReturnValueOnce(true)
    const f = mount()
    f.start()
    await wait(0)
    expect(f.rounds.value).toBe(0)
    await wait(15_000)
    expect(f.rounds.value).toBe(1)
  })

  it('★ 止めたら・離れたら、待っていた結果を使わない', async () => {
    bt.measureBtPhone.mockImplementation(() => new Promise((r) => { setTimeout(() => r(heard(-50)), 12_000) }))
    const f = mount()
    f.start()
    await wait(5000)
    f.stop()
    await wait(60_000)
    expect(f.running.value).toBe(false)
    expect(f.rounds.value).toBe(0)
    expect(bt.measureBtPhone).toHaveBeenCalledTimes(1)
  })
})
