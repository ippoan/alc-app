// 「携帯で点呼」のビーコン (Refs ippoan/alc-app#1237)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { withSetup } from '../helpers/with-setup'
import { PHONE_TENKO_VALUES_MESSAGE, usePhoneTenkoBeacon } from '~/composables/usePhoneTenkoBeacon'
import { PHONE_TENKO_EXTENSION_MESSAGE } from '~/utils/phone-tenko'
import { ALC_CAM_EXTENSION_ID } from '~/utils/alc-cam-extension'

const api = vi.hoisted(() => ({ getPhoneTenkoValues: vi.fn() }))
vi.mock('~/utils/api', async o => ({ ...(await o() as object), ...api }))

const T0 = 1_800_000_000_000
/** サーバーの時計は PC より 7 秒進んでいる */
const AHEAD = 7000
const MIN = 60_000
/** 次の値が届くまで電波が途切れないよう、拡張に渡す期限だけ延ばしてある */
const GRACE = 5000

class Port {
  posted: any[] = []
  disconnected = false
  message: (m: unknown) => void = () => {}
  drop: () => void = () => {}
  postMessage = (m: unknown) => { this.posted.push(m) }
  disconnect = () => { this.disconnected = true }
  onMessage = { addListener: (l: (m: unknown) => void) => { this.message = l } }
  onDisconnect = { addListener: (l: () => void) => { this.drop = l } }
}
let ports: Port[]
const connect = vi.fn()
const active = ref(false)
const onHeard = vi.fn()
const onClockJump = vi.fn()
let unmount: (() => void) | null
function mount() {
  const [res, app] = withSetup(() => usePhoneTenkoBeacon(() => active.value, onHeard, onClockJump))
  unmount = () => app.unmount()
  return res
}
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
/** サーバーの、いまの分から n 分ぶん */
function serverValues(n = 5) {
  const now = Date.now() + AHEAD
  const first = Math.floor(now / MIN) * MIN
  return { now_ms: now, values: Array.from({ length: n }, (_, i) => ({ value: `v${(first - T0) / MIN + i}`, from_ms: first + i * MIN, until_ms: first + (i + 1) * MIN })) }
}
const last = () => ports.at(-1)!

beforeEach(() => {
  vi.useFakeTimers({ now: T0 })
  ports = []
  active.value = true
  onHeard.mockReset()
  onClockJump.mockReset()
  api.getPhoneTenkoValues.mockReset().mockImplementation(async () => serverValues())
  connect.mockReset().mockImplementation(() => { ports.push(new Port()); return last() })
  vi.stubGlobal('chrome', { runtime: { connect } })
})
afterEach(() => {
  unmount?.()
  unmount = null
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('usePhoneTenkoBeacon', () => {
  it('★ 使わない間は、値も取らず、拡張にもつながない。使い始めたらつなぎ、やめたら切る', async () => {
    active.value = false
    const b = mount()
    await wait(5 * MIN)
    expect(api.getPhoneTenkoValues).not.toHaveBeenCalled()
    expect(connect).not.toHaveBeenCalled()
    active.value = true
    await wait(0)
    expect(connect.mock.calls).toEqual([[ALC_CAM_EXTENSION_ID, { name: 'phone-tenko' }]])
    last().message({ type: 'state', on: true, message: null })
    expect(b.on.value).toBe(true)
    active.value = false
    await nextTick()
    expect(last().disconnected).toBe(true)
    expect(b.on.value).toBe(false)
    // 切った port から遅れて届いた分は捨てる
    last().message({ type: 'heard', answers: [{ mac: 'x' }] })
    last().drop()
    expect(onHeard).not.toHaveBeenCalled()
    expect(b.message.value).toBeNull()
    await wait(5 * MIN)
    expect(connect).toHaveBeenCalledTimes(1)
  })

  it('★ 時計のずれを直して渡し、分の境目で替え、残り 2 分を切ったら取り直す', async () => {
    mount()
    await wait(0)
    expect(last().posted).toEqual([{ type: 'beacon', value: 'v0', until_ms: T0 + MIN - AHEAD + GRACE }])
    await wait(MIN - AHEAD - 1000)
    expect(last().posted).toHaveLength(1)
    await wait(1000)
    expect(last().posted[1]).toEqual({ type: 'beacon', value: 'v1', until_ms: T0 + 2 * MIN - AHEAD + GRACE })
    expect(api.getPhoneTenkoValues).toHaveBeenCalledTimes(1)
    await wait(3 * MIN)
    expect(api.getPhoneTenkoValues).toHaveBeenCalledTimes(2)
    await wait(3 * MIN)
    expect(last().posted.map(p => p.value)).toEqual(['v0', 'v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7'].slice(0, last().posted.length))
    expect(last().posted.length).toBeGreaterThanOrEqual(7)
    expect(connect).toHaveBeenCalledTimes(1)
  })

  it('★ 答えの在る回だけを渡す。知らない知らせは捨てる', async () => {
    mount()
    await wait(0)
    last().message({ type: 'heard', answers: [] })
    last().message({ type: 'heard' })
    last().message({ type: 'other' })
    expect(onHeard).not.toHaveBeenCalled()
    last().message({ type: 'heard', answers: [{ mac: 'a' }] })
    expect(onHeard.mock.calls).toEqual([[[{ mac: 'a' }]]])
  })

  it('★ 値が取れない間は拡張につながず、間を空けて取り直す。期限の切れた値は出さない', async () => {
    api.getPhoneTenkoValues.mockRejectedValue(new Error('down'))
    const b = mount()
    await wait(0)
    expect(b.message.value).toBe(PHONE_TENKO_VALUES_MESSAGE)
    expect(connect).not.toHaveBeenCalled()
    await wait(MIN)
    const calls = api.getPhoneTenkoValues.mock.calls.length
    expect(calls).toBeGreaterThan(3)
    expect(calls).toBeLessThan(8)
    // 一度取れて、その後ずっと取れない: 出ている間は理由を出さず、最後の値の期限で止まる
    api.getPhoneTenkoValues.mockImplementationOnce(async () => serverValues(1))
    await wait(30_000)
    last().message({ type: 'state', on: true, message: null })
    const posted = last().posted.length
    await wait(3 * MIN)
    expect(last().posted).toHaveLength(posted)
    expect(b.message.value).toBeNull()
  })

  it('★ 切れたら理由を出し、間を空けてつなぎ直す。電波が出たら間は元に戻る', async () => {
    const b = mount()
    await wait(0)
    last().message({ type: 'state', on: false, message: 'Bluetooth がオフです' })
    expect(b.message.value).toBe('Bluetooth がオフです')
    last().drop()
    expect(b.message.value).toBe('Bluetooth がオフです')
    await wait(1000)
    expect(ports).toHaveLength(2)
    expect(last().posted).toHaveLength(1)
    last().drop()
    expect(b.message.value).toBe(PHONE_TENKO_EXTENSION_MESSAGE)
    await wait(1000)
    expect(ports).toHaveLength(2)
    await wait(1000)
    expect(ports).toHaveLength(3)
    last().message({ type: 'state', on: true })
    last().drop()
    await wait(1000)
    expect(ports).toHaveLength(4)
  })

  it.each([
    ['つなぐ口が無い', () => vi.stubGlobal('chrome', undefined)],
    ['つなぐと投げる', () => connect.mockImplementation(() => { throw new Error('x') })],
  ])('★ 拡張が無ければ (%s) 理由を出す', async (_n, setup) => {
    setup()
    const b = mount()
    await wait(0)
    expect(b.message.value).toBe(PHONE_TENKO_EXTENSION_MESSAGE)
  })

  it.each([['進む', 60 * MIN], ['戻る', -60 * MIN], ['少し進む', 20_000], ['少し戻る', -20_000]])('★ PC の時計が%sと、電波を止めて手元の値を捨て、すぐ取り直す', async (_n, jump) => {
    const b = mount()
    await wait(0)
    last().message({ type: 'state', on: true, message: null })
    const server = serverValues()
    api.getPhoneTenkoValues.mockImplementation(async () => server)
    vi.setSystemTime(T0 + jump)
    await wait(1000)
    expect(onClockJump).toHaveBeenCalledTimes(1)
    expect(api.getPhoneTenkoValues).toHaveBeenCalledTimes(2)
    expect(ports[0]!.disconnected).toBe(true)
    expect(b.on.value).toBe(false)
    expect(ports).toHaveLength(2)
    // 同じ値でも、期限は新しい時計で渡し直す
    expect(last().posted).toEqual([{ type: 'beacon', value: 'v0', until_ms: T0 + jump + 1000 + MIN - AHEAD + GRACE }])
  })

  it('★ 時計が変わる前に取りに行った値は使わない。取り直せるまで電波は出さない', async () => {
    let reply = (_: unknown) => {}
    api.getPhoneTenkoValues.mockImplementationOnce(() => new Promise((r) => { reply = r })).mockRejectedValue(new Error('down'))
    mount()
    const old = serverValues()
    vi.setSystemTime(T0 - 60 * MIN)
    await wait(1000)
    reply(old)
    await wait(MIN)
    expect(connect).not.toHaveBeenCalled()
  })

  it('時計が普通に進むだけなら (巡りが遅れても) やり直さない', async () => {
    mount()
    await wait(10 * MIN)
    expect(onClockJump).not.toHaveBeenCalled()
    expect(ports).toHaveLength(1)
  })

  it('★ 会社・ログインが変わったら、値から取り直す。使っていなければ何もしない', async () => {
    const b = mount()
    await wait(0)
    b.restart()
    await wait(0)
    expect(ports[0]!.disconnected).toBe(true)
    expect(ports).toHaveLength(2)
    expect(api.getPhoneTenkoValues).toHaveBeenCalledTimes(2)
    active.value = false
    await nextTick()
    b.restart()
    await wait(MIN)
    expect(ports).toHaveLength(2)
  })

  it('★ 待っている間にやめたら、返事 (成功も失敗も) を捨てる', async () => {
    const replies: { resolve: (v: unknown) => void, reject: (e: unknown) => void }[] = []
    api.getPhoneTenkoValues.mockImplementation(() => new Promise((resolve, reject) => { replies.push({ resolve, reject }) }))
    const b = mount()
    active.value = false
    await nextTick()
    active.value = true
    await nextTick()
    active.value = false
    await nextTick()
    replies[0]!.resolve(serverValues())
    replies[1]!.reject(new Error('x'))
    await wait(MIN)
    expect(replies).toHaveLength(2)
    expect(connect).not.toHaveBeenCalled()
    expect(b.message.value).toBeNull()
  })
})
