import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { nextTick, ref, shallowRef } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import KioskTestCall from '~/components/KioskTestCall.vue'
import { readReloadContext, resetReloadContext } from '~/composables/useKioskScreen'

const h = vi.hoisted(() => ({ rtc: null as any, sampleStop: vi.fn() }))
mockNuxtImport('useWebRtc', () => () => h.rtc)
vi.mock('~/utils/test-call-stream', async importOriginal => ({
  ...await importOriginal<typeof import('~/utils/test-call-stream')>(),
  createTestCallStream: () => ({ stream: { id: 'sample' }, stop: h.sampleStop }),
}))

describe('KioskTestCall', () => {
  let w: Awaited<ReturnType<typeof mountSuspended>>
  const track = { stop: vi.fn() }
  const camera = { getTracks: () => [track] }
  const getUserMedia = vi.fn()
  const find = (id: string) => w.find(`[data-testid="kiosk-test-call${id}"]`)
  const flush = async () => { for (let i = 0; i < 6; i++) { await nextTick(); await Promise.resolve() } }

  beforeEach(async () => {
    vi.resetAllMocks()
    vi.useFakeTimers()
    resetReloadContext()
    const rtc = h.rtc = {
      isConnected: ref(false), isPeerConnected: ref(false), remoteStream: shallowRef<unknown>(null), error: ref<string | null>(null),
      connect: vi.fn(async () => { rtc.isConnected.value = true }),
      startStreaming: vi.fn(async () => {}),
      disconnect: vi.fn(() => { rtc.isConnected.value = rtc.isPeerConnected.value = false }),
    }
    getUserMedia.mockResolvedValue(camera)
    vi.stubGlobal('navigator', { ...navigator, mediaDevices: { getUserMedia } })
    w = await mountSuspended(KioskTestCall, { props: { closeLabel: '戻る' }, global: { stubs: { RemoteCamera: true } } })
  })
  afterEach(() => {
    w.unmount()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  async function start() {
    await find('-start').trigger('click')
    await flush()
  }
  async function pickUp() {
    h.rtc.isPeerConnected.value = true
    await flush()
  }

  it('★ この端末のカメラ・マイクと鍵でかける (鍵は渡さず、本物と同じく useWebRtc に選ばせる)', async () => {
    await start()
    expect(getUserMedia).toHaveBeenCalledWith({ video: true, audio: true })
    expect(h.rtc.connect.mock.calls[0]).toEqual([expect.stringMatching(/^ws/), expect.stringMatching(/^device-test_it[0-9a-f]+$/)])
    expect(h.rtc.startStreaming).toHaveBeenCalledWith(camera)
    expect(find('-status').text()).toContain('呼び出しています')
    expect(readReloadContext().blocked).toBe(1)
    await pickUp()
    expect(find('-status').text()).toContain('席が出ました')
    h.rtc.remoteStream.value = {}
    await flush()
    expect(find('-status').text()).toBe('席と通話中')
  })

  it('遠隔点呼も選べる。カメラを開けなければ見本の映像で、そう出す', async () => {
    getUserMedia.mockRejectedValue(new Error('NotAllowed'))
    await w.find('input[value="remote"]').setValue()
    await start()
    expect(h.rtc.connect.mock.calls[0][1]).toMatch(/^device-test_[0-9a-f]+$/)
    expect(find('-sample').exists()).toBe(true)
    await find('-stop').trigger('click')
    expect(h.sampleStop).toHaveBeenCalled()
    expect(find('-start').exists()).toBe(true)
  })

  it('★ 端末の鍵が取れないときは、その理由を出す', async () => {
    h.rtc.connect.mockRejectedValue(new Error('鍵を確認できない'))
    await start()
    expect(find('-message').text()).toBe('発信できませんでした: 鍵を確認できない')
    expect(track.stop).toHaveBeenCalled()
  })

  it('★ 誰も出なければ 60 秒で切る。出た後は切らない', async () => {
    await start()
    vi.advanceTimersByTime(60_000)
    await flush()
    expect(find('-message').text()).toContain('どの席も出ませんでした')
    await start()
    await pickUp()
    vi.advanceTimersByTime(120_000)
    await flush()
    expect(find('-status').exists()).toBe(true)
  })

  it('★ 席が終えた・signaling が切ったら終わる', async () => {
    await start()
    await pickUp()
    h.rtc.isPeerConnected.value = false
    await flush()
    expect(find('-message').text()).toBe('席が通話を終えました')
    await start()
    h.rtc.error.value = 'シグナリングサーバー接続エラー'
    await flush()
    expect(find('-message').text()).toContain('シグナリングサーバー接続エラー')
  })

  it('カメラを待つあいだに画面を離れたら、開いたカメラを閉じてかけない', async () => {
    let give!: (s: unknown) => void
    getUserMedia.mockReturnValueOnce(new Promise((r) => { give = r }))
    await start()
    w.unmount()
    give(camera)
    await flush()
    expect(track.stop).toHaveBeenCalled()
    expect(h.rtc.connect).not.toHaveBeenCalled()
  })

  it('閉じるボタン', async () => {
    await find('-close').trigger('click')
    expect(w.emitted('close')).toHaveLength(1)
  })
})
