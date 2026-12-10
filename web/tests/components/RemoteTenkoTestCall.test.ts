import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import RemoteTenkoTestCall from '~/components/RemoteTenkoTestCall.vue'

// 運行管理者席へのテスト着信。選んだ席を宛先にした部屋 (seat-test-) へ乗務員の端末役で入る

const rtc = vi.hoisted(() => ({
  connect: vi.fn(),
  startStreaming: vi.fn(),
  disconnect: vi.fn(),
}))
const rtcState = {
  isConnected: ref(false),
  isPeerConnected: ref(false),
  remoteStream: ref<MediaStream | null>(null),
}
mockNuxtImport('useWebRtc', () => () => ({ ...rtc, ...rtcState }))

const api = vi.hoisted(() => ({ listDevices: vi.fn() }))
vi.mock('~/utils/api', () => ({ listDevices: api.listDevices }))

const streamUtil = vi.hoisted(() => ({ stop: vi.fn(), stream: { id: 'sample' } }))
vi.mock('~/utils/test-call-stream', () => ({
  seatTestRoomId: (seat: string) => `seat-test-${seat}_r`,
  createTestCallStream: () => ({ stream: streamUtil.stream, stop: streamUtil.stop }),
}))

const SEAT = { id: 'seat-1', device_name: '本社の運行管理者席', status: 'active', device_type: 'kiosk', is_dev_device: false, last_login_employee_name: null }
const DEV_SEAT = { id: 'seat-3', device_name: '点呼 1', status: 'active', device_type: 'android', is_dev_device: true, last_login_employee_name: '山田 太郎' }
const DISABLED = { id: 'seat-2', device_name: '止めた席', status: 'disabled' }

const find = (w: Awaited<ReturnType<typeof mountSuspended>>, id: string) => w.find(`[data-testid="${id}"]`)

async function mountReady() {
  const w = await mountSuspended(RemoteTenkoTestCall)
  await flushPromises()
  return w
}

async function startCall(w: Awaited<ReturnType<typeof mountSuspended>>) {
  await find(w, 'test-call-seat').setValue('seat-1')
  await find(w, 'test-call-start').trigger('click')
  await flushPromises()
}

beforeEach(() => {
  vi.clearAllMocks()
  api.listDevices.mockResolvedValue([SEAT, DISABLED, DEV_SEAT])
  rtc.connect.mockResolvedValue(undefined)
  rtc.startStreaming.mockResolvedValue(undefined)
  rtcState.isConnected.value = false
  rtcState.isPeerConnected.value = false
  vi.unstubAllGlobals()
})

describe('RemoteTenkoTestCall', () => {
  it('使える端末だけを宛先に並べ、選ぶまで発信できない', async () => {
    const w = await mountReady()
    expect(api.listDevices).toHaveBeenCalledWith('tenko-monitor')
    const options = find(w, 'test-call-seat').findAll('option').map(o => o.text())
    expect(options).toEqual([
      '選んでください',
      '本社の運行管理者席 / ブラウザ / ID seat-1',
      '点呼 1 / [開発用] / Android / 最後に入った人: 山田 太郎 / ID seat-3',
    ])
    expect(find(w, 'test-call-start').attributes('disabled')).toBeDefined()
  })

  it('★ 選んだ席を宛先にした部屋へ端末役で入り、見本の映像を送る。応答で状態が変わり、切ると抜ける', async () => {
    const w = await mountReady()
    await startCall(w)

    expect(rtc.connect).toHaveBeenCalledWith('ws://localhost:8787', 'seat-test-seat-1_r', 'room')
    expect(rtc.startStreaming).toHaveBeenCalledWith(streamUtil.stream)
    expect(w.text()).toContain('seat-test-seat-1_r')
    expect(find(w, 'test-call-status').text()).toBe('接続中...')

    rtcState.isConnected.value = true
    await flushPromises()
    expect(find(w, 'test-call-status').text()).toBe('本社の運行管理者席 に着信中 (応答待ち)')
    rtcState.isPeerConnected.value = true
    await flushPromises()
    expect(find(w, 'test-call-status').text()).toBe('本社の運行管理者席 と通話中')

    await find(w, 'test-call-stop').trigger('click')
    expect(rtc.disconnect).toHaveBeenCalled()
    expect(streamUtil.stop).toHaveBeenCalledTimes(1)
    expect(find(w, 'test-call-start').exists()).toBe(true)
  })

  it('カメラ・マイクを使うを入れると本物を送り、切ると止める', async () => {
    const track = { stop: vi.fn() }
    const camStream = { getTracks: () => [track] }
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn().mockResolvedValue(camStream) } })
    const w = await mountReady()
    await find(w, 'test-call-use-camera').setValue(true)
    await startCall(w)

    expect(rtc.startStreaming).toHaveBeenCalledWith(camStream)
    w.unmount()
    expect(track.stop).toHaveBeenCalled()
    expect(streamUtil.stop).not.toHaveBeenCalled()
  })

  it('カメラ・マイクを開けなければ、その旨を出して見本で発信する', async () => {
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn().mockRejectedValue(new Error('denied')) } })
    const w = await mountReady()
    await find(w, 'test-call-use-camera').setValue(true)
    await startCall(w)

    expect(rtc.startStreaming).toHaveBeenCalledWith(streamUtil.stream)
    expect(find(w, 'test-call-error').text()).toContain('見本の映像で発信します')
  })

  it('signaling に繋げなければ映像を止めて元に戻す', async () => {
    rtc.connect.mockRejectedValue(new Error('ws'))
    const w = await mountReady()
    await startCall(w)

    expect(streamUtil.stop).toHaveBeenCalledTimes(1)
    expect(rtc.disconnect).toHaveBeenCalled()
    expect(find(w, 'test-call-error').text()).toBe('シグナリングサーバーへの接続に失敗しました')
    expect(find(w, 'test-call-start').exists()).toBe(true)
  })

  it('端末の一覧を読めなければその旨を出す', async () => {
    api.listDevices.mockRejectedValue(new Error('403'))
    const w = await mountReady()
    expect(find(w, 'test-call-error').text()).toBe('端末の一覧を読めませんでした')
  })
})
