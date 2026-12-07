import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, h } from 'vue'
import { POLL_MS, RESEND_TOKEN_MIN_MS, useCamExtension } from '~/composables/useCamExtension'

// 拡張が「鍵なし」と答えたときに点呼の画面が鍵を渡し直すか (渡し直しの中身は useCamHostToken.test.ts)
const resendCamHostToken = vi.hoisted(() => vi.fn())
vi.mock('~/composables/useCamHostToken', () => ({ resendCamHostToken }))

const NOW = Date.parse('2026-12-07T00:00:00Z')

type Cb = (response?: unknown) => void
let tokenExp: number
let reply: () => unknown
let sendMessage: ReturnType<typeof vi.fn>

const status = () => ({
  ok: true,
  status: { version: '0.5.0', enabled: true, tokenLive: tokenExp > 0, tokenExp, tokenSub: '' },
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
  vi.setSystemTime(NOW)
  tokenExp = 0
  reply = status
  resendCamHostToken.mockReset()
  sendMessage = vi.fn((_id: string, _msg: unknown, cb: Cb) => cb(reply()))
  vi.stubGlobal('chrome', { runtime: { sendMessage, lastError: undefined } })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function mount() {
  await mountSuspended(defineComponent({
    setup() {
      useCamExtension()
      return () => h('div')
    },
  }))
  await flushPromises()
}

async function tick(ms = POLL_MS) {
  vi.advanceTimersByTime(ms)
  await flushPromises()
}

describe('useCamExtension の鍵の渡し直し', () => {
  it('拡張が「鍵なし」と答えたら渡し直す', async () => {
    await mount()
    expect(resendCamHostToken).toHaveBeenCalledTimes(1)
  })

  it('鍵なしが続いても 30 秒に 1 回まで', async () => {
    await mount()
    expect(resendCamHostToken).toHaveBeenCalledTimes(1)
    // 5 秒おきに聞いても 30 秒たつまでは送らない
    for (let t = POLL_MS; t < RESEND_TOKEN_MIN_MS; t += POLL_MS) await tick()
    expect(resendCamHostToken).toHaveBeenCalledTimes(1)
    await tick()
    expect(resendCamHostToken).toHaveBeenCalledTimes(2)
  })

  it('鍵ありなら送らない', async () => {
    tokenExp = Math.floor(NOW / 1000) + 600
    await mount()
    await tick()
    expect(resendCamHostToken).not.toHaveBeenCalled()
  })

  it('拡張が見つからない (返事が無い・古い拡張) ときは送らない', async () => {
    reply = () => ({ ok: false })
    await mount()
    await tick()
    expect(resendCamHostToken).not.toHaveBeenCalled()
  })
})
