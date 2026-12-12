// 拠点カメラ 1 台ぶんのライブ表示タイルと、全カメラのグリッド (カメラ一覧タブ)。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref, nextTick } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import CamLiveTile from '~/components/CamLiveTile.vue'
import CamLiveGrid from '~/components/CamLiveGrid.vue'
import TenkoCameraView from '~/components/TenkoCameraView.vue'

const api = vi.hoisted(() => ({ listCamClipsCameras: vi.fn(), listCamClipsCamerasForTenko: vi.fn() }))
vi.mock('~/utils/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/api')>()),
  ...api,
}))

const rtc = vi.hoisted(() => ({ instances: [] as Array<Record<string, any>> }))
const tokenRef = vi.hoisted(() => ({ v: 'jwt' as string | null }))
mockNuxtImport('useAuth', () => () => ({ accessToken: ref(tokenRef.v) }))
const seat = vi.hoisted(() => ({ getManagerJwt: vi.fn() }))
mockNuxtImport('useManagerDeviceToken', () => () => ({ getManagerJwt: seat.getManagerJwt }))
mockNuxtImport('useWebRtc', () => () => {
  const inst = {
    isConnected: ref(false),
    isPeerConnected: ref(false),
    remoteStream: ref<unknown>(null),
    error: ref<string | null>(null),
    ptzChannel: ref<unknown>(null),
    camAudioSender: ref<unknown>(null),
    capsWaiting: ref(false),
    connect: vi.fn(async () => { inst.isConnected.value = true }),
    disconnect: vi.fn(),
  }
  rtc.instances.push(inst)
  return inst
})

const t = (id: string) => `[data-testid="cam-tile-${id}"]`

beforeEach(() => {
  vi.clearAllMocks()
  rtc.instances.length = 0
  tokenRef.v = 'jwt'
  api.listCamClipsCameras.mockResolvedValue({
    can_edit_destination: false,
    cameras: [{ id: 'cam-1', name: '正門' }, { id: 'cam-2', name: '裏門' }],
  })
})

describe('CamLiveTile', () => {
  it('autoConnect で cam-room に roomId で繋ぎ、切るボタンで切れる', async () => {
    const w = await mountSuspended(CamLiveTile, { props: { roomId: 'cam-1', label: '正門', autoConnect: true } })
    await flushPromises()
    expect(rtc.instances[0]!.connect).toHaveBeenCalledWith(expect.any(String), 'cam-1', 'cam-room', 'jwt')
    expect(w.find(t('label')).text()).toBe('正門')
    expect(w.find(t('status')).text()).toBe('カメラ接続待ち...')
    rtc.instances[0]!.isPeerConnected.value = true
    await nextTick()
    expect(w.find(t('status')).text()).toBe('受信中')
    await w.find(t('disconnect')).trigger('click')
    expect(rtc.instances[0]!.disconnect).toHaveBeenCalled()
    expect(w.find(t('status')).text()).toBe('停止中')
    expect(w.emitted('update:active')).toEqual([[true], [false]])
  })

  it('settingsUrl があれば名前の右に設定画面への歯車リンクを出し、無ければ出さない (Refs ippoan/alc-app#836)', async () => {
    const w = await mountSuspended(CamLiveTile, { props: { roomId: 'cam-1', label: '正門', settingsUrl: 'https://cam-kitakyu.mtamaramu.com/' } })
    const a = w.find(t('settings'))
    expect(a.attributes('href')).toBe('https://cam-kitakyu.mtamaramu.com/')
    expect(a.attributes('target')).toBe('_blank')
    expect(a.attributes('rel')).toBe('noopener')
    expect(a.attributes('title')).toBe('カメラの設定画面')
    expect(a.attributes('aria-label')).toBe('カメラの設定画面')
    expect(a.find('svg').exists()).toBe(true)
    // 名前のすぐ右
    expect(w.find(t('label')).element.nextElementSibling).toBe(a.element)
    const none = await mountSuspended(CamLiveTile, { props: { roomId: 'cam-1', label: '正門' } })
    expect(none.find(t('settings')).exists()).toBe(false)
  })

  it('label が無ければ roomId を出し、接続ボタンで繋ぐ', async () => {
    const w = await mountSuspended(CamLiveTile, { props: { roomId: 'cam-9' } })
    expect(w.find(t('label')).text()).toBe('cam-9')
    expect(rtc.instances[0]!.connect).not.toHaveBeenCalled()
    await w.find(t('connect')).trigger('click')
    await flushPromises()
    expect(rtc.instances[0]!.connect).toHaveBeenCalledTimes(1)
  })

  it('繋ぐ途中に失敗したら文言を出し、繋ぎ直しを待つ (切るで止まる)', async () => {
    const w = await mountSuspended(CamLiveTile, { props: { roomId: 'cam-1' } })
    rtc.instances[0]!.connect.mockRejectedValueOnce(new Error('x'))
    await w.find(t('connect')).trigger('click')
    await flushPromises()
    expect(w.find(t('error')).text()).toBe('接続に失敗しました')
    expect(w.find(t('status')).text()).toBe('再接続待ち...')
    await w.find(t('disconnect')).trigger('click')
    expect(w.find(t('status')).text()).toBe('停止中')
    expect(w.find(t('connect')).exists()).toBe(true)
  })

  it('signaling に弾かれたら (409 等) 分かる文言を出して枠を畳み、繋ぎ直しを待つ', async () => {
    const w = await mountSuspended(CamLiveTile, { props: { roomId: 'cam-1', autoConnect: true } })
    await flushPromises()
    rtc.instances[0]!.isConnected.value = false
    rtc.instances[0]!.error.value = 'シグナリングサーバー接続エラー'
    await flushPromises()
    expect(w.find(t('error')).text()).toContain('他の人が視聴中')
    expect(rtc.instances[0]!.disconnect).toHaveBeenCalled()
    expect(w.find(t('status')).text()).toBe('再接続待ち...')
    expect(w.emitted('update:active')).toEqual([[true], [false]])
  })

  it('トークンが無ければ繋がずに文言を出す', async () => {
    tokenRef.v = null
    const w = await mountSuspended(CamLiveTile, { props: { roomId: 'cam-1' } })
    await w.find(t('connect')).trigger('click')
    expect(rtc.instances[0]!.connect).not.toHaveBeenCalled()
    expect(w.find(t('error')).text()).toContain('再ログイン')
    await w.find(t('disconnect')).trigger('click')
  })

  describe('切れたら繋ぎ直す', () => {
    beforeEach(() => vi.useFakeTimers())
    afterEach(() => vi.useRealTimers())

    it('P2P が切れたら畳んで 3 秒後に新しく繋ぎ、待ちは倍々 (映像が繋がったら最初に戻す)', async () => {
      const w = await mountSuspended(CamLiveTile, { props: { roomId: 'cam-1', autoConnect: true } })
      await flushPromises()
      const inst = rtc.instances[0]!
      expect(inst.connect).toHaveBeenCalledTimes(1)
      inst.isPeerConnected.value = true
      await flushPromises()

      const fail = async () => {
        inst.isPeerConnected.value = false
        inst.error.value = null
        await flushPromises()
        inst.error.value = 'P2P 接続が切断されました'
        await flushPromises()
      }
      await fail()
      expect(w.find(t('error')).text()).toBe('P2P 接続が切断されました')
      expect(inst.disconnect).toHaveBeenCalledTimes(1)
      expect(w.find(t('status')).text()).toBe('再接続待ち...')
      await vi.advanceTimersByTimeAsync(2_900)
      expect(inst.connect).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(200)
      expect(inst.connect).toHaveBeenCalledTimes(2)
      expect(w.find(t('status')).text()).toBe('カメラ接続待ち...')

      // 繋がらないまままた切れた: 次は 6 秒
      await fail()
      await vi.advanceTimersByTimeAsync(5_900)
      expect(inst.connect).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(200)
      expect(inst.connect).toHaveBeenCalledTimes(3)

      // 映像が繋がると文言を消して待ちを 3 秒に戻す
      inst.isPeerConnected.value = true
      await flushPromises()
      expect(w.find(t('error')).exists()).toBe(false)
      await fail()
      await vi.advanceTimersByTimeAsync(3_100)
      expect(inst.connect).toHaveBeenCalledTimes(4)
    })

    it('シグナリングが黙って閉じても繋ぎ直す。待ちには上限がある', async () => {
      const w = await mountSuspended(CamLiveTile, { props: { roomId: 'cam-1', autoConnect: true } })
      await flushPromises()
      const inst = rtc.instances[0]!
      inst.connect.mockRejectedValue(new Error('down'))
      inst.isConnected.value = false
      await flushPromises()
      expect(w.find(t('status')).text()).toBe('再接続待ち...')
      // 3 + 6 + 12 + 24 + 48 + 60 + 60 秒
      for (const ms of [3_000, 6_000, 12_000, 24_000, 48_000, 60_000, 60_000]) await vi.advanceTimersByTimeAsync(ms)
      expect(inst.connect).toHaveBeenCalledTimes(8)
      expect(w.find(t('error')).text()).toBe('接続に失敗しました')
    })

    it('待っている間に接続を押すと今すぐ繋ぐ。切る・autoConnect off・unmount では繋ぎ直さない', async () => {
      const w = await mountSuspended(CamLiveTile, { props: { roomId: 'cam-1', autoConnect: true } })
      await flushPromises()
      const inst = rtc.instances[0]!
      inst.error.value = 'P2P 接続が切断されました'
      await flushPromises()
      await w.setProps({ autoConnect: false })
      await vi.advanceTimersByTimeAsync(10_000)
      expect(inst.connect).toHaveBeenCalledTimes(1)
      expect(w.find(t('status')).text()).toBe('停止中')

      await w.find(t('connect')).trigger('click')
      await flushPromises()
      expect(inst.connect).toHaveBeenCalledTimes(2)
      inst.error.value = null
      await flushPromises()
      inst.error.value = 'P2P 接続が切断されました'
      await flushPromises()
      w.unmount()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(inst.connect).toHaveBeenCalledTimes(2)
    })
  })

  it('getToken を渡されたら、管理者ログインの JWT ではなくその戻り値で繋ぐ (繋ぐたびに呼ぶ)', async () => {
    tokenRef.v = null
    const getToken = vi.fn(async () => 'seat-jwt')
    const w = await mountSuspended(CamLiveTile, { props: { roomId: 'cam-1', autoConnect: true, getToken } })
    await flushPromises()
    expect(rtc.instances[0]!.connect).toHaveBeenCalledWith(expect.any(String), 'cam-1', 'cam-room', 'seat-jwt')
    await w.find(t('disconnect')).trigger('click')
    await w.find(t('connect')).trigger('click')
    await flushPromises()
    expect(getToken).toHaveBeenCalledTimes(2)
  })

  it('getToken が投げたら繋がずにその文言を出す (Error でなければ汎用の文言)', async () => {
    const getToken = vi.fn().mockRejectedValueOnce(new Error('席の鍵が取れません')).mockRejectedValueOnce('x')
    const w = await mountSuspended(CamLiveTile, { props: { roomId: 'cam-1', getToken } })
    await w.find(t('connect')).trigger('click')
    await flushPromises()
    expect(w.find(t('error')).text()).toBe('席の鍵が取れません')
    await w.find(t('disconnect')).trigger('click') // 繋ぎ直しを止めて、押し直す
    expect(w.find(t('connect')).attributes('disabled')).toBeUndefined()
    await w.find(t('connect')).trigger('click')
    await flushPromises()
    expect(w.find(t('error')).text()).toBe('接続に必要な認証情報を取得できませんでした')
    expect(rtc.instances[0]!.connect).not.toHaveBeenCalled()
  })

  it('getToken が null を返したら繋がずに文言を出す', async () => {
    const w = await mountSuspended(CamLiveTile, { props: { roomId: 'cam-1', getToken: async () => null } })
    await w.find(t('connect')).trigger('click')
    await flushPromises()
    expect(rtc.instances[0]!.connect).not.toHaveBeenCalled()
    expect(w.find(t('error')).exists()).toBe(true)
    expect(w.find(t('status')).text()).toBe('再接続待ち...')
    await w.find(t('disconnect')).trigger('click')
    expect(w.find(t('connect')).attributes('disabled')).toBeUndefined()
  })

  it('映像が届いたら video に付け、全画面を切り替え、unmount で切る', async () => {
    const w = await mountSuspended(CamLiveTile, { props: { roomId: 'cam-1', autoConnect: true }, attachTo: document.body })
    await flushPromises()
    const stream = new MediaStream()
    rtc.instances[0]!.remoteStream.value = stream
    await flushPromises()
    expect((w.find('video').element as HTMLVideoElement).srcObject).toBe(stream)
    const container = w.find('.group').element as HTMLElement
    container.requestFullscreen = vi.fn()
    document.exitFullscreen = vi.fn() as any
    await w.find(t('fullscreen')).trigger('click')
    expect(container.requestFullscreen).toHaveBeenCalled()
    Object.defineProperty(document, 'fullscreenElement', { value: container, configurable: true })
    document.dispatchEvent(new Event('fullscreenchange'))
    await nextTick()
    expect(w.find(t('fullscreen')).attributes('title')).toBe('全画面解除')
    // 全画面解除のマークは 4 つの角が内向きにそろう形 (#823)
    expect(w.find(t('fullscreen')).find('path').attributes('d')).toBe('M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5')
    await w.find(t('fullscreen')).trigger('click')
    expect(document.exitFullscreen).toHaveBeenCalled()
    Object.defineProperty(document, 'fullscreenElement', { value: null, configurable: true })
    document.dispatchEvent(new Event('fullscreenchange'))
    w.unmount()
    expect(rtc.instances[0]!.disconnect).toHaveBeenCalled()
  })

  it('autoConnect が false に戻ると切る', async () => {
    const w = await mountSuspended(CamLiveTile, { props: { roomId: 'cam-1', autoConnect: true } })
    await flushPromises()
    await w.setProps({ autoConnect: false })
    expect(rtc.instances[0]!.disconnect).toHaveBeenCalled()
    await w.setProps({ autoConnect: true })
    await flushPromises()
    expect(rtc.instances[0]!.connect).toHaveBeenCalledTimes(2)
  })
})

describe('CamLiveTile の首振り (データチャネル ptz)', () => {
  class FakeChannel {
    readyState = 'open'
    send = vi.fn()
    listeners: Record<string, Array<(ev: any) => void>> = {}
    addEventListener(type: string, fn: (ev: any) => void) { (this.listeners[type] ??= []).push(fn) }
    removeEventListener(type: string, fn: (ev: any) => void) { this.listeners[type] = (this.listeners[type] ?? []).filter(f => f !== fn) }
    emit(data: unknown) { for (const fn of this.listeners.message ?? []) fn({ data: JSON.stringify(data) }) }
    sent() { return this.send.mock.calls.map(c => JSON.parse(c[0])) }
  }
  const CAPS = { type: 'ptz', event: 'caps', dirs: ['up', 'down', 'left', 'right'], home: true, presets: [1, 2], zoom: false }

  async function mountWithStream() {
    const w = await mountSuspended(CamLiveTile, { props: { roomId: 'cam-1', autoConnect: true } })
    await flushPromises()
    const inst = rtc.instances[0]!
    inst.remoteStream.value = new MediaStream()
    const ch = new FakeChannel()
    inst.ptzChannel.value = ch
    await nextTick()
    return { w, ch }
  }

  it('古い host (チャネルが来ない・caps が来ない) ではボタンを出さない', async () => {
    const w = await mountSuspended(CamLiveTile, { props: { roomId: 'cam-1', autoConnect: true } })
    await flushPromises()
    rtc.instances[0]!.remoteStream.value = new MediaStream()
    await nextTick()
    expect(w.find(t('ptz')).exists()).toBe(false)
    rtc.instances[0]!.ptzChannel.value = new FakeChannel()
    await nextTick()
    expect(w.find(t('ptz')).exists()).toBe(false)
  })

  it('caps を待っている間だけ「操作ボタンを準備中…」を出し、caps が来たら方向キーに置き換わる (Refs ippoan/alc-app#827)', async () => {
    const w = await mountSuspended(CamLiveTile, { props: { roomId: 'cam-1', autoConnect: true } })
    await flushPromises()
    const inst = rtc.instances[0]!
    inst.capsWaiting.value = true
    await nextTick()
    // 映像が出るまでは出さない
    expect(w.find(t('caps-waiting')).exists()).toBe(false)
    inst.remoteStream.value = new MediaStream()
    await nextTick()
    expect(w.find(t('caps-waiting')).text()).toBe('操作ボタンを準備中…')
    expect(w.find(t('ptz')).exists()).toBe(false)
    // 諦めたら (古い host・首振りの無いカメラ) 消す
    inst.capsWaiting.value = false
    await nextTick()
    expect(w.find(t('caps-waiting')).exists()).toBe(false)

    inst.capsWaiting.value = true
    const ch = new FakeChannel()
    inst.ptzChannel.value = ch
    await nextTick()
    expect(w.find(t('caps-waiting')).exists()).toBe(true)
    // caps が来たら (capsWaiting が先に落ちなくても) 方向キーに置き換わる
    ch.emit(CAPS)
    await nextTick()
    expect(w.find(t('caps-waiting')).exists()).toBe(false)
    expect(w.find(t('ptz')).exists()).toBe(true)
  })

  it('caps が来たら方向・ホーム・プリセットを出し、押している間 move・離したら stop', async () => {
    const { w, ch } = await mountWithStream()
    ch.emit(CAPS)
    await nextTick()
    expect(w.find(t('ptz')).exists()).toBe(true)
    for (const id of ['up', 'down', 'left', 'right', 'home', 'preset-1', 'preset-2']) expect(w.find(t(`ptz-${id}`)).exists()).toBe(true)
    expect(w.find(t('ptz-zoom-in')).exists()).toBe(false)

    const left = w.find(t('ptz-left'))
    const capture = vi.fn()
    ;(left.element as any).setPointerCapture = capture
    await left.trigger('pointerdown', { pointerId: 7 })
    expect(capture).toHaveBeenCalledWith(7)
    expect(left.classes()).toContain('bg-blue-600/80')
    await left.trigger('pointerup')
    // setPointerCapture が無いブラウザでも動く
    await w.find(t('ptz-up')).trigger('pointerdown')
    await w.find(t('ptz-up')).trigger('pointercancel')
    await w.find(t('ptz-down')).trigger('pointerdown')
    await w.find(t('ptz-down')).trigger('lostpointercapture')
    await w.find(t('ptz-home')).trigger('pointerdown')
    await w.find(t('ptz-preset-2')).trigger('click')
    expect(ch.sent()).toEqual([
      { type: 'ptz', action: 'move', dir: 'left' },
      { type: 'ptz', action: 'stop' },
      { type: 'ptz', action: 'move', dir: 'up' },
      { type: 'ptz', action: 'stop' },
      { type: 'ptz', action: 'move', dir: 'down' },
      { type: 'ptz', action: 'stop' },
      { type: 'ptz', action: 'home' },
      { type: 'ptz', action: 'preset', preset: 2 },
    ])
  })

  it('caps に無いものは出さない。zoom があれば出す。失敗の文言を出す', async () => {
    const { w, ch } = await mountWithStream()
    ch.emit({ ...CAPS, dirs: ['left', 'right'], home: false, presets: [], zoom: true })
    await nextTick()
    expect(w.find(t('ptz-up')).exists()).toBe(false)
    expect(w.find(t('ptz-home')).exists()).toBe(false)
    expect(w.find(t('ptz-left')).exists()).toBe(true)
    expect(w.find(t('ptz-preset-1')).exists()).toBe(false)
    expect(w.find(t('ptz-zoom-in')).attributes('title')).toBe('ズームイン')
    expect(w.find(t('ptz-zoom-out')).attributes('title')).toBe('ズームアウト')
    await w.find(t('ptz-zoom-in')).trigger('click')
    await w.find(t('ptz-zoom-out')).trigger('click')
    expect(ch.sent()).toEqual([{ type: 'ptz', action: 'zoom', dir: 'in' }, { type: 'ptz', action: 'zoom', dir: 'out' }])
    expect(w.find(t('ptz-message')).exists()).toBe(false)
    ch.emit({ type: 'ptz', event: 'result', action: 'move', ok: false, message: 'カメラの認証に失敗しました' })
    await nextTick()
    expect(w.find(t('ptz-message')).text()).toBe('カメラの認証に失敗しました')
  })
})

describe('CamLiveTile の音声 (カメラのマイクとスピーカー)', () => {
  class FakeChannel {
    readyState = 'open'
    send = vi.fn()
    listeners: Record<string, Array<(ev: any) => void>> = {}
    addEventListener(type: string, fn: (ev: any) => void) { (this.listeners[type] ??= []).push(fn) }
    removeEventListener(type: string, fn: (ev: any) => void) { this.listeners[type] = (this.listeners[type] ?? []).filter(f => f !== fn) }
    emit(data: unknown) { for (const fn of this.listeners.message ?? []) fn({ data: JSON.stringify(data) }) }
    sent() { return this.send.mock.calls.map(c => JSON.parse(c[0])) }
  }
  const gum = vi.fn()
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: gum } })

  async function mountWithAudio(sender: unknown = { replaceTrack: vi.fn().mockResolvedValue(undefined) }) {
    const w = await mountSuspended(CamLiveTile, { props: { roomId: 'cam-1', autoConnect: true } })
    await flushPromises()
    const inst = rtc.instances[0]!
    inst.remoteStream.value = new MediaStream()
    inst.camAudioSender.value = sender
    const ch = new FakeChannel()
    inst.ptzChannel.value = ch
    await nextTick()
    return { w, ch }
  }

  it('音声の無い host ではどちらのボタンも出さない', async () => {
    const { w, ch } = await mountWithAudio(null)
    ch.emit({ type: 'talk', event: 'caps', speak: true })
    await nextTick()
    expect(w.find(t('sound')).exists()).toBe(false)
    expect(w.find(t('talk')).exists()).toBe(false)
  })

  it('カメラの音は既定でミュート、ボタンで鳴らす・消す', async () => {
    const { w } = await mountWithAudio()
    const video = () => w.find('video').element as HTMLVideoElement
    expect(video().muted).toBe(true)
    expect(w.find(t('sound')).text()).toContain('音なし')
    expect(w.find(t('talk')).exists()).toBe(false) // caps が来るまで出さない
    await w.find(t('sound')).trigger('click')
    expect(video().muted).toBe(false)
    expect(w.find(t('sound')).attributes('aria-pressed')).toBe('true')
    expect(w.find(t('sound')).text()).toContain('音あり')
    await w.find(t('sound')).trigger('click')
    expect(video().muted).toBe(true)
  })

  it('音ありの間だけ音量のスライダーを出し、video の音量に効かせてこのブラウザに覚える', async () => {
    localStorage.removeItem('alc_cam_volume')
    const { w } = await mountWithAudio()
    const video = () => w.find('video').element as HTMLVideoElement
    expect(video().volume).toBe(1) // 既定 100%
    expect(w.find(t('volume')).exists()).toBe(false)
    await w.find(t('sound')).trigger('click')
    const slider = w.find(t('volume'))
    expect((slider.element as HTMLInputElement).value).toBe('100')
    await slider.setValue('40')
    expect(video().volume).toBeCloseTo(0.4)
    expect(slider.attributes('title')).toBe('音量 40%')
    expect(localStorage.getItem('alc_cam_volume')).toBe('40')
    w.unmount()

    // 次に開いたタイルは覚えた音量。範囲外・読めない値は丸める / 既定に戻す
    rtc.instances.length = 0
    const again = await mountWithAudio()
    expect((again.w.find('video').element as HTMLVideoElement).volume).toBeCloseTo(0.4)
    again.w.unmount()
    for (const [saved, want] of [['250', 1], ['abc', 1], ['-5', 0]] as const) {
      localStorage.setItem('alc_cam_volume', saved)
      rtc.instances.length = 0
      const m = await mountWithAudio()
      expect((m.w.find('video').element as HTMLVideoElement).volume).toBeCloseTo(want)
      m.w.unmount()
    }
    localStorage.removeItem('alc_cam_volume')
  })

  it('localStorage が使えなくても音量は既定 100% で、変えれば効く', async () => {
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied') })
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied') })
    const { w } = await mountWithAudio()
    const video = w.find('video').element as HTMLVideoElement
    expect(video.volume).toBe(1)
    await w.find(t('sound')).trigger('click')
    await w.find(t('volume')).setValue('20')
    expect(video.volume).toBeCloseTo(0.2)
    get.mockRestore()
    set.mockRestore()
  })

  it('押して話す: 押している間だけ start、離したら stop。話している・他の人・失敗の表示', async () => {
    const { w, ch } = await mountWithAudio()
    ch.emit({ type: 'talk', event: 'caps', speak: true })
    await nextTick()
    const btn = () => w.find(t('talk'))
    expect(btn().text()).toContain('押して話す')
    const track = { stop: vi.fn() }
    gum.mockResolvedValue({ getTracks: () => [track], getAudioTracks: () => [track] })
    await btn().trigger('pointerdown')
    expect(btn().text()).toContain('接続中...')
    await flushPromises()
    ch.emit({ type: 'talk', event: 'state', talking: true, mine: true })
    await nextTick()
    expect(btn().text()).toContain('話しています')
    await btn().trigger('pointerup')
    expect(ch.sent()).toEqual([{ type: 'talk', action: 'start' }, { type: 'talk', action: 'stop' }])

    ch.emit({ type: 'talk', event: 'state', talking: true, mine: false })
    await nextTick()
    expect(w.find(t('talk-others')).text()).toBe('他の人が話しています')
    ch.emit({ type: 'talk', event: 'result', ok: false, message: '他の人がカメラで通話中です' })
    await nextTick()
    expect(w.find(t('talk-message')).text()).toBe('他の人がカメラで通話中です')
    for (const ev of ['pointercancel', 'lostpointercapture']) {
      await btn().trigger('pointerdown')
      await flushPromises()
      await btn().trigger(ev)
    }
    expect(ch.sent().filter(m => m.action === 'stop')).toHaveLength(3)
  })
})

describe('CamLiveTile の自己更新 (拠点 PC の host と拡張)', () => {
  class FakeChannel {
    readyState = 'open'
    send = vi.fn()
    listeners: Record<string, Array<(ev: any) => void>> = {}
    addEventListener(type: string, fn: (ev: any) => void) { (this.listeners[type] ??= []).push(fn) }
    removeEventListener(type: string, fn: (ev: any) => void) { this.listeners[type] = (this.listeners[type] ?? []).filter(f => f !== fn) }
    emit(data: unknown) { for (const fn of this.listeners.message ?? []) fn({ data: JSON.stringify(data) }) }
  }

  it('caps が来たら版と「更新を確認」を出し、押すと頼んで結果を出す。古い host では出さない', async () => {
    const w = await mountSuspended(CamLiveTile, { props: { roomId: 'cam-1', autoConnect: true } })
    await flushPromises()
    const ch = new FakeChannel()
    rtc.instances[0]!.ptzChannel.value = ch
    await nextTick()
    expect(w.find(t('update')).exists()).toBe(false)
    ch.emit({ type: 'update', event: 'caps', host: '0.4.5', extension: '0.4.5' })
    await nextTick()
    // host と拡張が同じ版なら短く 1 つ。全文はホバー (title)
    expect(w.find(t('update-versions')).text()).toBe('拠点 PC v0.4.5')
    expect(w.find(t('update-versions')).attributes('title')).toBe('拠点 PC: host v0.4.5・拡張 v0.4.5')
    await w.find(t('update-check')).trigger('click')
    expect(ch.send).toHaveBeenCalledWith(JSON.stringify({ type: 'update', action: 'check' }))
    expect(w.find(t('update-check')).attributes('disabled')).toBeDefined()
    expect(w.find(t('update-message')).text()).toBe('確認中...')
    ch.emit({ type: 'update', event: 'state', state: 'failed', message: 'v0.4.6 の alc-cam-host.exe の SHA256 が合わないので入れ替えません' })
    await nextTick()
    expect(w.find(t('update-message')).classes()).toContain('text-red-600')
    expect(w.find(t('update-message')).attributes('title')).toBe('v0.4.6 の alc-cam-host.exe の SHA256 が合わないので入れ替えません')
    ch.emit({ type: 'update', event: 'caps', host: '0.4.5', extension: null })
    await nextTick()
    expect(w.find(t('update-versions')).text()).toBe('host v0.4.5・拡張 (不明)')
    expect(w.find(t('update-versions')).attributes('title')).toBe('拠点 PC: host v0.4.5・拡張 (不明)')
    ch.emit({ type: 'update', event: 'caps', host: '0.4.7', extension: '0.4.6' })
    await nextTick()
    expect(w.find(t('update-versions')).text()).toBe('host v0.4.7・拡張 v0.4.6')
    expect(w.find(t('update-versions')).attributes('title')).toBe('拠点 PC: host v0.4.7・拡張 v0.4.6')
    expect(w.find(t('update-message')).classes()).toContain('text-red-600')
    ch.emit({ type: 'update', event: 'state', state: 'latest' })
    await nextTick()
    expect(w.find(t('update-message')).classes()).toContain('text-gray-600')
  })

  describe('強制で切り替える (拡張の入れ替えが後回し・版がずれている)', () => {
    afterEach(() => { vi.unstubAllGlobals() })

    async function mountWithCaps(host: string, extension: string | null) {
      const w = await mountSuspended(CamLiveTile, { props: { roomId: 'cam-1', autoConnect: true } })
      await flushPromises()
      const ch = new FakeChannel()
      rtc.instances[0]!.ptzChannel.value = ch
      await nextTick()
      ch.emit({ type: 'update', event: 'caps', host, extension })
      await nextTick()
      return { w, ch }
    }

    it('揃っている・拡張が不明なら出さない。後回し (deferred) になったら出す (文言が消えても残る)', async () => {
      vi.useFakeTimers()
      try {
        const { w, ch } = await mountWithCaps('0.4.8', '0.4.8')
        expect(w.find(t('update-force')).exists()).toBe(false)
        ch.emit({ type: 'update', event: 'caps', host: '0.4.8', extension: null })
        await nextTick()
        expect(w.find(t('update-force')).exists()).toBe(false)
        ch.emit({ type: 'update', event: 'caps', host: '0.4.8', extension: '0.4.8' })
        ch.emit({ type: 'update', event: 'state', state: 'deferred' })
        await nextTick()
        expect(w.find(t('update-force')).exists()).toBe(true)
        expect(w.find(t('update-force')).classes()).toEqual(expect.arrayContaining(['text-red-700', 'shrink-0']))
        vi.advanceTimersByTime(5_000)
        await nextTick()
        expect(w.find(t('update-message')).exists()).toBe(false)
        expect(w.find(t('update-force')).exists()).toBe(true)
      }
      finally {
        vi.useRealTimers()
      }
    })

    it('host と拡張の版が違えば出す。confirm で OK なら force:true を送り、確認中は押せない', async () => {
      const confirmFn = vi.fn(() => true)
      vi.stubGlobal('confirm', confirmFn)
      const { w, ch } = await mountWithCaps('0.4.9', '0.4.8')
      await w.find(t('update-force')).trigger('click')
      expect(confirmFn).toHaveBeenCalledWith('見ている人の映像が一度切れます。強制で切り替えますか？')
      expect(ch.send).toHaveBeenCalledWith(JSON.stringify({ type: 'update', action: 'check', force: true }))
      await nextTick()
      expect(w.find(t('update-force')).attributes('disabled')).toBeDefined()
    })

    it('confirm でキャンセルしたら送らない', async () => {
      vi.stubGlobal('confirm', vi.fn(() => false))
      const { w, ch } = await mountWithCaps('0.4.9', '0.4.8')
      await w.find(t('update-force')).trigger('click')
      expect(ch.send).not.toHaveBeenCalled()
    })
  })

  it('版と「更新を確認」は見出し (名前・状態・切る) と同じ 1 行に並び、折り返さない', async () => {
    const w = await mountSuspended(CamLiveTile, { props: { roomId: 'cam-1', autoConnect: true } })
    await flushPromises()
    const ch = new FakeChannel()
    rtc.instances[0]!.ptzChannel.value = ch
    await nextTick()
    ch.emit({ type: 'update', event: 'caps', host: '0.4.6', extension: '0.4.6' })
    await nextTick()
    const header = w.find(t('header'))
    expect(header.classes()).toContain('flex-nowrap')
    for (const id of ['label', 'status', 'update-versions', 'update-check', 'disconnect']) {
      expect(header.find(t(id)).exists()).toBe(true)
    }
    // 名前は縮めずに全部出す (ホバーでも全文)。縮むのは版の文字だけ、ボタンは縮まない
    expect(w.find(t('label')).classes()).not.toContain('truncate')
    expect(w.find(t('label')).classes()).toEqual(expect.arrayContaining(['shrink-0', 'whitespace-nowrap']))
    expect(w.find(t('label')).attributes('title')).toBe('cam-1')
    expect(w.find(t('update-versions')).classes()).toContain('truncate')
    expect(w.find(t('update-check')).classes()).toContain('shrink-0')
    expect(w.find(t('disconnect')).classes()).toContain('shrink-0')
    // 版は名前・状態と同じ左側の塊の中
    expect(w.find(t('label')).element.parentElement!.contains(w.find(t('update-check')).element)).toBe(true)
  })
})

describe('CamLiveTile の録画 (IDIS の録画機のチャンネル)', () => {
  class RecChannel {
    readyState = 'open'
    send = vi.fn()
    listeners: Record<string, Array<(ev: any) => void>> = {}
    addEventListener(type: string, fn: (ev: any) => void) { (this.listeners[type] ??= []).push(fn) }
    removeEventListener(type: string, fn: (ev: any) => void) { this.listeners[type] = (this.listeners[type] ?? []).filter(f => f !== fn) }
    emit(data: unknown) { for (const fn of this.listeners.message ?? []) fn({ data: JSON.stringify(data) }) }
  }

  it('rec の caps が来たら「録画を見る」を出し、再生中は映像の左上に「録画」と位置を出す', async () => {
    const w = await mountSuspended(CamLiveTile, { props: { roomId: 'cam-1', autoConnect: true } })
    await flushPromises()
    const inst = rtc.instances[0]!
    const ch = new RecChannel()
    inst.ptzChannel.value = ch
    inst.remoteStream.value = new MediaStream()
    await nextTick()
    expect(w.find('[data-testid="cam-rec"]').exists()).toBe(false)
    ch.emit({ type: 'rec', event: 'caps', channel: 2 })
    await nextTick()
    expect(w.find('[data-testid="cam-rec-toggle"]').text()).toBe('録画を見る (CH2)')
    expect(w.find(t('rec-badge')).exists()).toBe(false)
    ch.emit({ type: 'rec', event: 'state', state: 'playing', from: '2026-12-10 12:00:00' })
    await nextTick()
    expect(w.find(t('rec-badge')).text()).toBe('録画 2026-12-10 12:00:00')
    // 最初の映像の位置が来るまでは映像の上にくるくる (SD は読み込みの知らせを出す)
    expect(w.find(t('rec-loading')).text()).toBe('録画を読み込んでいます…')
    expect(w.find(t('rec-loading')).find('[data-testid="cam-spinner"]').exists()).toBe(true)
    ch.emit({ type: 'rec', event: 'note', message: 'カメラの SD から録画を読み込んでいます…' })
    await nextTick()
    expect(w.find(t('rec-loading')).text()).toBe('カメラの SD から録画を読み込んでいます…')
    ch.emit({ type: 'rec', event: 'pos', time: '2026-12-10 12:00:01' })
    await nextTick()
    expect(w.find(t('rec-loading')).exists()).toBe(false)
    ch.emit({ type: 'rec', event: 'state', state: 'live' })
    await nextTick()
    expect(w.find(t('rec-badge')).exists()).toBe(false)
  })
})

describe('CamLiveTile — recAt (指静脈の履歴のカメラのリンク)', () => {
  class RecCh {
    readyState = 'open'
    send = vi.fn()
    listeners: Record<string, Array<(ev: any) => void>> = {}
    addEventListener(type: string, fn: (ev: any) => void) { (this.listeners[type] ??= []).push(fn) }
    removeEventListener(type: string, fn: (ev: any) => void) { this.listeners[type] = (this.listeners[type] ?? []).filter(f => f !== fn) }
    emit(data: unknown) { for (const fn of this.listeners.message ?? []) fn({ data: JSON.stringify(data) }) }
  }

  it('録画が使えるようになったら 1 回だけ、その日と時刻を入れて開く (映像が出直しても入れ直さない・再生しない)', async () => {
    const w = await mountSuspended(CamLiveTile, { props: { roomId: 'cam-1', autoConnect: true, recAt: '2026-12-11T07:00:55' } })
    await flushPromises()
    const inst = rtc.instances[0]!
    const ch = new RecCh()
    inst.ptzChannel.value = ch
    inst.remoteStream.value = new MediaStream()
    await nextTick()
    ch.emit({ type: 'rec', event: 'caps', channel: 2 })
    await nextTick()
    await nextTick()
    expect(w.find('[data-testid="cam-rec-body"]').exists()).toBe(true)
    // 時刻の欄は日が読めた (day が来た) ら出る
    ch.emit({ type: 'rec', event: 'day', date: '2026-12-11', hours: Array.from({ length: 24 }, () => true) })
    await nextTick()
    expect((w.find('[data-testid="cam-rec-time"]').element as HTMLInputElement).value).toBe('07:00:55')
    const sent = () => ch.send.mock.calls.map(c => JSON.parse(c[0] as string))
    expect(sent()).toEqual([{ type: 'rec', action: 'days' }, { type: 'rec', action: 'day', date: '2026-12-11' }])
    // 映像が途切れてパネルが出直しても、もう一度は入れない
    inst.remoteStream.value = null
    await nextTick()
    inst.remoteStream.value = new MediaStream()
    await nextTick()
    expect(w.find('[data-testid="cam-rec-body"]').exists()).toBe(false)
    expect(sent()).toHaveLength(2)
    expect(sent().some(m => m.action === 'play')).toBe(false)
  })

  it('recAutoPlay を録画のパネルへそのまま渡す (既定は false)', async () => {
    const w = await mountSuspended(CamLiveTile, { props: { roomId: 'cam-1', autoConnect: true, recAt: '2026-12-11T07:00:55', recAutoPlay: true } })
    await flushPromises()
    const inst = rtc.instances[0]!
    const ch = new RecCh()
    inst.ptzChannel.value = ch
    inst.remoteStream.value = new MediaStream()
    await nextTick()
    ch.emit({ type: 'rec', event: 'caps', channel: 2 })
    await nextTick()
    await nextTick()
    expect(w.findComponent({ name: 'CamRecPanel' }).props('autoPlay')).toBe(true)
    const sent = ch.send.mock.calls.map(c => JSON.parse(c[0] as string))
    expect(sent).toContainEqual({ type: 'rec', action: 'play', from: '2026-12-11T07:00:55' })

    const plain = await mountSuspended(CamLiveTile, { props: { roomId: 'cam-2', autoConnect: true } })
    await flushPromises()
    const inst2 = rtc.instances[1]!
    inst2.ptzChannel.value = new RecCh()
    inst2.remoteStream.value = new MediaStream()
    await nextTick()
    ;(inst2.ptzChannel.value as RecCh).emit({ type: 'rec', event: 'caps', channel: 2 })
    await nextTick()
    await nextTick()
    expect(plain.findComponent({ name: 'CamRecPanel' }).props('autoPlay')).toBe(false)
  })

  it('update:noRec: 映像が出て caps を待ち終えても録画の口が無ければ true、口が来れば false', async () => {
    const w = await mountSuspended(CamLiveTile, { props: { roomId: 'cam-1', autoConnect: true } })
    await flushPromises()
    const inst = rtc.instances[0]!
    const ch = new RecCh()
    inst.capsWaiting.value = true
    inst.ptzChannel.value = ch
    inst.remoteStream.value = new MediaStream()
    await nextTick()
    // caps を待っている間は出さない
    expect(w.emitted('update:noRec')).toBeUndefined()
    inst.capsWaiting.value = false
    await nextTick()
    expect(w.emitted('update:noRec')).toEqual([[true]])
    ch.emit({ type: 'rec', event: 'caps', channel: 2 })
    await nextTick()
    expect(w.emitted('update:noRec')).toEqual([[true], [false]])
  })
})

describe('CamLiveGrid', () => {
  it('カメラ全部をタイルにして、それぞれ camera.id で繋ぐ。外れたら全部切る', async () => {
    const w = await mountSuspended(CamLiveGrid)
    await flushPromises()
    expect(w.findAll(t('label')).map(l => l.text())).toEqual(['正門', '裏門'])
    expect(rtc.instances.map(i => i.connect.mock.calls[0][1])).toEqual(['cam-1', 'cam-2'])
    w.unmount()
    expect(rtc.instances.every(i => i.disconnect.mock.calls.length > 0)).toBe(true)
  })
  it('一斉に更新を確認: 対応している拠点 PC の数を出し、押すとそれぞれに確認を頼む (古い・切れたものは対象外)', async () => {
    class Ch {
      readyState = 'open'
      send = vi.fn()
      listeners: Record<string, Array<(ev: any) => void>> = {}
      addEventListener(type: string, fn: (ev: any) => void) { (this.listeners[type] ??= []).push(fn) }
      removeEventListener(type: string, fn: (ev: any) => void) { this.listeners[type] = (this.listeners[type] ?? []).filter(f => f !== fn) }
      emit(data: unknown) { for (const fn of this.listeners.message ?? []) fn({ data: JSON.stringify(data) }) }
    }
    const w = await mountSuspended(CamLiveGrid)
    await flushPromises()
    const btn = () => w.find('[data-testid="cam-grid-update-all"]')
    expect(btn().text()).toBe('一斉に更新を確認 (0 台)')
    expect(btn().attributes('disabled')).toBeDefined()
    const [a, b] = [new Ch(), new Ch()]
    rtc.instances[0]!.ptzChannel.value = a
    rtc.instances[1]!.ptzChannel.value = b
    await nextTick()
    a.emit({ type: 'update', event: 'caps', host: '0.4.5', extension: '0.4.5' }) // 正門だけ 0.4.5
    await nextTick()
    expect(btn().text()).toBe('一斉に更新を確認 (1 台)')
    await btn().trigger('click')
    expect(a.send).toHaveBeenCalledWith(JSON.stringify({ type: 'update', action: 'check' }))
    expect(b.send).not.toHaveBeenCalled()
    expect(w.find('[data-testid="cam-grid-update-note"]').text()).toBe('1 台の拠点 PC に更新の確認を頼みました。結果は各カメラに出ます (繋がっていない・古い 1 台は対象外)')

    // 両方対応・片方の確認中は重ねない
    b.emit({ type: 'update', event: 'caps', host: '0.4.5', extension: null })
    await nextTick()
    await btn().trigger('click')
    expect(a.send).toHaveBeenCalledTimes(1)
    expect(b.send).toHaveBeenCalledTimes(1)
    expect(w.find('[data-testid="cam-grid-update-note"]').text()).toBe('2 台の拠点 PC に更新の確認を頼みました。結果は各カメラに出ます')
    // 切れたら数から外す
    a.listeners.close?.forEach(fn => fn({}))
    await nextTick()
    expect(btn().text()).toBe('一斉に更新を確認 (1 台)')
  })

  it('宛先を書ける管理者なら、設定画面の入口があるカメラのタイルにだけ設定画面の URL を渡す (Refs ippoan/alc-app#836)', async () => {
    api.listCamClipsCameras.mockResolvedValueOnce({
      can_edit_destination: true,
      cameras: [
        { id: 'cam-1', name: '北九州', vpc_binding: 'CAM_KITAKYU' },
        { id: 'cam-2', name: '未知', vpc_binding: 'CAM_UNKNOWN' },
        { id: 'cam-3', name: '宛先なし', vpc_binding: null },
      ],
    })
    const w = await mountSuspended(CamLiveGrid)
    await flushPromises()
    const links = w.findAll(t('settings'))
    expect(links.map(l => l.attributes('href'))).toEqual(['https://cam-kitakyu.mtamaramu.com/'])
    expect(w.findAll(t('label'))[0]!.element.nextElementSibling).toBe(links[0]!.element)
  })

  it('宛先を書けない管理者には設定画面のリンクを出さない', async () => {
    api.listCamClipsCameras.mockResolvedValueOnce({
      can_edit_destination: false,
      cameras: [{ id: 'cam-1', name: '北九州', vpc_binding: 'CAM_KITAKYU' }],
    })
    const w = await mountSuspended(CamLiveGrid)
    await flushPromises()
    expect(w.findAll(t('label'))).toHaveLength(1)
    expect(w.find(t('settings')).exists()).toBe(false)
  })

  it('0 件・失敗の文言', async () => {
    api.listCamClipsCameras.mockResolvedValueOnce({ can_edit_destination: false, cameras: [] })
    let w = await mountSuspended(CamLiveGrid)
    await flushPromises()
    expect(w.find('[data-testid="cam-grid-empty"]').exists()).toBe(true)
    api.listCamClipsCameras.mockRejectedValueOnce(new Error('boom'))
    w = await mountSuspended(CamLiveGrid)
    await flushPromises()
    expect(w.find('[data-testid="cam-grid-error"]').exists()).toBe(true)
  })
})

describe('CamLiveGrid (運行管理者の画面: seat)', () => {
  beforeEach(() => {
    api.listCamClipsCamerasForTenko.mockResolvedValue({ cameras: [{ id: 'cam-1', name: '正門', device_ids: [] }] })
  })

  it('一覧は運行管理者席の口で取り、管理者ログインが無ければ席の鍵で入室する。一斉更新は出さない', async () => {
    tokenRef.v = null
    seat.getManagerJwt.mockResolvedValue('seat-jwt')
    const w = await mountSuspended(CamLiveGrid, { props: { seat: true } })
    await flushPromises()
    expect(api.listCamClipsCamerasForTenko).toHaveBeenCalledTimes(1)
    expect(api.listCamClipsCameras).not.toHaveBeenCalled()
    expect(w.findAll(t('label')).map(l => l.text())).toEqual(['正門'])
    expect(rtc.instances[0]!.connect.mock.calls[0][3]).toBe('seat-jwt')
    expect(w.find('[data-testid="cam-grid-update-all"]').exists()).toBe(false)
    // 運行管理者席には設定画面のリンクを出さない
    expect(w.find(t('settings')).exists()).toBe(false)
  })

  it('席の鍵が取れなければ繋がず、0 件の文言に追加の案内を出さない', async () => {
    tokenRef.v = null
    seat.getManagerJwt.mockResolvedValue(null)
    const w = await mountSuspended(CamLiveGrid, { props: { seat: true } })
    await flushPromises()
    expect(rtc.instances[0]!.connect).not.toHaveBeenCalled()

    api.listCamClipsCamerasForTenko.mockResolvedValueOnce({ cameras: [] })
    const empty = await mountSuspended(CamLiveGrid, { props: { seat: true } })
    await flushPromises()
    expect(empty.find('[data-testid="cam-grid-empty"]').text()).toBe('カメラが登録されていません。')
    w.unmount()
  })
})

describe('TenkoCameraView', () => {
  it('site_id を入れて接続するとタイルが出て、視聴終了で消える', async () => {
    localStorage.removeItem('alc_camera_site_id')
    const w = await mountSuspended(TenkoCameraView)
    await w.find('input').setValue('  site-1 ')
    await w.find('input').trigger('keyup.enter')
    await flushPromises()
    expect(rtc.instances[0]!.connect).toHaveBeenCalledWith(expect.any(String), 'site-1', 'cam-room', 'jwt')
    expect(localStorage.getItem('alc_camera_site_id')).toBe('site-1')
    await w.find('button.bg-red-100').trigger('click')
    expect(w.find(t('label')).exists()).toBe(false)
    // 保存済みの値が次回の初期値になる。空では何も起きない
    const w2 = await mountSuspended(TenkoCameraView)
    expect((w2.find('input').element as HTMLInputElement).value).toBe('site-1')
    await w2.find('input').setValue('')
    await w2.find('input').trigger('keyup.enter')
    expect(w2.find(t('label')).exists()).toBe(false)
  })
})

describe('CamLiveGrid — ?cam=&at= (指静脈の履歴のカメラのリンク)', () => {
  const scroll = vi.fn()
  beforeEach(() => {
    scroll.mockReset()
    HTMLElement.prototype.scrollIntoView = scroll
  })

  it('?cam= のタイルまで scroll し、そのタイルにだけ recAt を渡す', async () => {
    const w = await mountSuspended(CamLiveGrid, { route: '/?cam=cam-2&at=2026-12-11T07:00:55' })
    await flushPromises()
    const tiles = w.findAllComponents(CamLiveTile)
    expect(tiles.map(t => t.props('recAt'))).toEqual([undefined, '2026-12-11T07:00:55'])
    expect(scroll).toHaveBeenCalledTimes(1)
    expect((scroll.mock.contexts[0] as HTMLElement).dataset.camId).toBe('cam-2')
  })

  it('?at= が無ければ scroll だけ。一覧に無いカメラ・一覧が読めないときは何もしない', async () => {
    let w = await mountSuspended(CamLiveGrid, { route: '/?cam=cam-1' })
    await flushPromises()
    expect(w.findAllComponents(CamLiveTile).map(t => t.props('recAt'))).toEqual([undefined, undefined])
    expect(scroll).toHaveBeenCalledTimes(1)
    w.unmount()
    w = await mountSuspended(CamLiveGrid, { route: '/?cam=cam-9&at=2026-12-11T07:00:55' })
    await flushPromises()
    expect(scroll).toHaveBeenCalledTimes(1)
    w.unmount()
    api.listCamClipsCameras.mockRejectedValueOnce(new Error('403'))
    w = await mountSuspended(CamLiveGrid, { route: '/?cam=cam-1&at=2026-12-11T07:00:55' })
    await flushPromises()
    expect(w.find(t('label')).exists()).toBe(false)
    expect(scroll).toHaveBeenCalledTimes(1)
  })
})
