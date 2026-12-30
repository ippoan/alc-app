// 席が止まった・直ったことの合図 (Refs ippoan/alc-app#1340)。直ったと送るのは、席の鍵が取れたと分かったときだけ
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useSeatAlarmReport } from '~/composables/useSeatAlarmReport'
import { withSetup } from '../helpers/with-setup'

const mocks = vi.hoisted(() => ({
  warning: null as unknown as { value: string | null },
  enabled: null as unknown as { value: boolean | null },
  recovered: null as unknown as { value: number },
  getManagerJwt: vi.fn(),
}))
mockNuxtImport('useSeatWarning', () => () => ({ warning: mocks.warning }))
mockNuxtImport('useAlarmDeviceSetting', () => () => ({ enabled: mocks.enabled }))
mockNuxtImport('useManagerDeviceToken', () => () => ({
  getManagerJwt: mocks.getManagerJwt,
  managerJwtRecoveredCount: mocks.recovered,
}))

describe('useSeatAlarmReport', () => {
  const send = vi.fn()
  // 前のテストの購読に届かないよう、毎回作り直す
  let isConnected = ref(true)
  const sent = () => send.mock.calls.map(([m]) => m)
  const STOPPED = { type: 'seat_alarm', active: true }
  const RECOVERED = { type: 'seat_alarm', active: false }

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.warning = ref(null)
    mocks.enabled = ref(true)
    mocks.recovered = ref(0)
    mocks.getManagerJwt.mockResolvedValue('jwt')
    isConnected = ref(true)
    withSetup(() => useSeatAlarmReport({ isConnected, send }))
  })

  it('開いただけでは送らない', async () => {
    await flushPromises()
    expect(sent()).toEqual([])
  })

  it('★ 警告の始まりで 1 回だけ「止まった」。理由が変わっても、時間がたっても送り直さない', async () => {
    vi.useFakeTimers()
    try {
      mocks.warning.value = 'network'
      await nextTick()
      mocks.warning.value = 'device'
      await nextTick()
      await vi.advanceTimersByTimeAsync(60 * 60_000)
      expect(vi.getTimerCount()).toBe(0)
    }
    finally {
      vi.useRealTimers()
    }
    expect(sent()).toEqual([STOPPED])
    expect(mocks.getManagerJwt).not.toHaveBeenCalled()
  })

  it('★ 警告が消えて鍵も取れたら「直った」', async () => {
    mocks.warning.value = 'device'
    await flushPromises()
    mocks.warning.value = null
    await flushPromises()
    expect(sent()).toEqual([STOPPED, RECOVERED])
  })

  it.each([
    ['取れない', () => mocks.getManagerJwt.mockResolvedValue(null)],
    ['失敗', () => mocks.getManagerJwt.mockRejectedValue(new Error('x'))],
  ])('★ 警告が消えても、鍵が%s間は「直った」を送らない。後から取れたら送る', async (_name, noKey) => {
    noKey()
    mocks.warning.value = 'network'
    await flushPromises()
    mocks.warning.value = null
    await flushPromises()
    expect(sent()).toEqual([STOPPED])
    mocks.recovered.value += 1
    await flushPromises()
    expect(sent()).toEqual([STOPPED, RECOVERED])
  })

  it('★ 鍵を取っている間にまた止まったら「直った」を送らない', async () => {
    let done!: (jwt: string) => void
    mocks.getManagerJwt.mockReturnValue(new Promise<string>((r) => { done = r }))
    mocks.warning.value = 'device'
    await flushPromises()
    mocks.warning.value = null
    await flushPromises()
    mocks.warning.value = 'device'
    await flushPromises()
    done('jwt')
    await flushPromises()
    expect(sent()).toEqual([STOPPED, STOPPED])
  })

  it('★ 購読がつながるたびに「直った」。切れたときは送らない', async () => {
    isConnected.value = false
    await flushPromises()
    expect(sent()).toEqual([])
    isConnected.value = true
    await flushPromises()
    expect(sent()).toEqual([RECOVERED])
  })

  it('★ 警告デバイスを「使わない」にしたら「直った」を 1 回。鍵は取りに行かない', async () => {
    mocks.warning.value = 'device'
    await flushPromises()
    mocks.enabled.value = false
    mocks.warning.value = null
    await flushPromises()
    expect(sent()).toEqual([STOPPED, RECOVERED])
    expect(mocks.getManagerJwt).not.toHaveBeenCalled()
    mocks.enabled.value = true
    await flushPromises()
    expect(sent()).toHaveLength(2)
  })
})
