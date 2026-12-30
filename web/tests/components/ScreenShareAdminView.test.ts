import { PHONE_GUIDE } from '~/utils/phone-share'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref, shallowRef } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import ScreenShareAdminView from '~/components/ScreenShareAdminView.vue'
import type { ShareFile } from '~/utils/share-file'

// 画面共有を見る部品 (Refs ippoan/alc-app#387)。運行管理者タブと IT点呼 の受け画面が置く。
// - 視聴を始めた時点で、その部屋だけを着信から外す (markHandled)。setJoined は使わない
// - 「視聴をやめる」= 自分が抜けるだけ / 「画面共有を終了」= 共有している側を止めさせる

// --- composable のモック ---

const activeRoomsRef = ref<string[]>([])
const startWatchingMock = vi.fn()
const stopWatchingMock = vi.fn()
const setJoinedMock = vi.fn()
const markHandledMock = vi.fn()
const reloadRoomsMock = vi.fn(async () => true)
mockNuxtImport('useActiveRooms', () => () => ({
  activeRooms: activeRoomsRef,
  start: startWatchingMock,
  stop: stopWatchingMock,
  setJoined: setJoinedMock,
  markHandled: markHandledMock,
  reload: reloadRoomsMock,
}))

// システム管理者向け (target=sysadmin) の一覧。システム管理者の鍵で購読する (screen-sys- だけが入る)
const sysRoomsRef = ref<string[]>([])
const sysStartMock = vi.fn()
const sysStopMock = vi.fn()
const sysReloadMock = vi.fn(async () => true)
const sysToken = { value: 'admin-jwt' as string | null }
mockNuxtImport('useSysAdminScreenRooms', () => () => ({
  rooms: sysRoomsRef,
  start: sysStartMock,
  stop: sysStopMock,
  reload: sysReloadMock,
  token: () => sysToken.value,
}))

const connectMock = vi.fn(async (..._args: unknown[]) => {})
const startStreamingMock = vi.fn(async (..._args: unknown[]) => {})
const disconnectMock = vi.fn()
const sendEndShareMock = vi.fn()
const remoteStreamRef = ref<unknown>(null)
const peerDeviceIdRef = ref<string | null>(null)
const isChatOpenRef = ref(true)
const sendTextMock = vi.fn((_text: string) => true)
const sendImageMock = vi.fn((_src: string) => true)
const phoneInfoRef = ref<unknown>(null)
const mediaConnectedRef = ref(false)
const peerConnectedRef = ref(false)
const sendPointerMock = vi.fn((_p: unknown) => true)
const receivedFilesRef = shallowRef<ShareFile[]>([])
const isFileStoreFullRef = ref(false)
const save = vi.hoisted(() => ({ bytes: vi.fn() }))
vi.mock('~/utils/tenko-forms', async o => ({ ...await o<object>(), saveBytes: save.bytes }))
const user = ref<{ name: string } | null>(null)
mockNuxtImport('useAuth', () => () => ({ user }))
const report = vi.hoisted(() => ({
  send: vi.fn(async (..._args: unknown[]): Promise<{ ok: true } | { ok: false, reason: string }> => ({ ok: true })),
}))
vi.mock('~/utils/bug-report', async o => ({ ...await o<object>(), sendBugReport: report.send, bugReportToken: async (c: string) => `tok-${c}` }))
// 画像の縮小 (canvas) は差し替える
const shrink = vi.hoisted(() => ({ fn: vi.fn(async (_b: Blob): Promise<string | null> => 'data:image/jpeg;base64,SMALL') }))
vi.mock('~/utils/share-image', () => ({ shrinkImage: shrink.fn }))
const webRtcRoles: string[] = []
const webRtcOptions: unknown[] = []
mockNuxtImport('useWebRtc', () => (role: string, options?: unknown) => {
  webRtcRoles.push(role)
  webRtcOptions.push(options)
  return {
    isConnected: ref(false),
    isPeerConnected: peerConnectedRef,
    isMediaConnected: mediaConnectedRef,
    remoteStream: remoteStreamRef,
    error: ref(null),
    connect: connectMock,
    startStreaming: startStreamingMock,
    sendEndShare: sendEndShareMock,
    isChatOpen: isChatOpenRef,
    sendText: sendTextMock,
    sendImage: sendImageMock,
    sendPointer: sendPointerMock,
    phoneInfo: phoneInfoRef,
    receivedFiles: receivedFilesRef,
    isFileStoreFull: isFileStoreFullRef,
    peerDeviceId: peerDeviceIdRef,
    disconnect: disconnectMock,
  }
})

// 共有している端末に紐づく拠点カメラ (中身は TenkoSiteCameras のテスト)。渡された端末 ID と積み方だけ見る
const siteCamerasStub = { name: 'TenkoSiteCameras', props: { deviceId: String, stacked: Boolean }, template: '<div :data-device="deviceId" :data-stacked="stacked" />' }

const flush = () => new Promise(resolve => setTimeout(resolve, 0))

type Wrapper = Awaited<ReturnType<typeof mountView>>

async function mountView(props: { 'disabled'?: boolean, 'target'?: 'manager' | 'sysadmin', 'onUpdate:viewing'?: (viewing: boolean) => void } = {}) {
  const wrapper = await mountSuspended(ScreenShareAdminView, { props, global: { stubs: { TenkoSiteCameras: siteCamerasStub } } })
  await flush()
  await wrapper.vm.$nextTick()
  return wrapper
}

const rooms = (w: Wrapper) => w.findAll('[data-testid="screen-room"]')
const stopButton = (w: Wrapper) => w.find('[data-testid="screen-stop-viewing"]')
const endButton = (w: Wrapper) => w.find('[data-testid="screen-end-share"]')
const endError = (w: Wrapper) => w.find('[data-testid="screen-end-error"]')
const viewingEvents = (w: Wrapper) => (w.emitted('update:viewing') ?? []).map(e => e[0])

async function click(el: { trigger: (e: string) => Promise<unknown> }, w: Wrapper) {
  await el.trigger('click')
  await flush()
  await w.vm.$nextTick()
}

function makeMic() {
  const track = { kind: 'audio', enabled: true, stop: vi.fn() }
  return { track, stream: { getTracks: () => [track], getAudioTracks: () => [track] } }
}

beforeEach(() => {
  vi.clearAllMocks()
  webRtcRoles.length = 0
  webRtcOptions.length = 0
  isChatOpenRef.value = true
  sendTextMock.mockImplementation(() => true)
  sendImageMock.mockImplementation(() => true)
  shrink.fn.mockImplementation(async () => 'data:image/jpeg;base64,SMALL')
  activeRoomsRef.value = []
  sysRoomsRef.value = []
  sysToken.value = 'admin-jwt'
  sysReloadMock.mockImplementation(async () => true)
  remoteStreamRef.value = null
  peerDeviceIdRef.value = null
  receivedFilesRef.value = []
  isFileStoreFullRef.value = false
  user.value = null
  phoneInfoRef.value = null
  connectMock.mockImplementation(async () => {})
  reloadRoomsMock.mockImplementation(async () => true)
  // 既定: マイクは断られたことにする (視聴だけで続ける経路)
  Object.defineProperty(navigator, 'mediaDevices', {
    value: { getUserMedia: vi.fn(async () => { throw new Error('denied') }) },
    configurable: true,
  })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('ScreenShareAdminView — 一覧', () => {
  it('一覧には screen- で始まる部屋だけが出る (admin の役で繋ぐ)', async () => {
    activeRoomsRef.value = ['session-9', 'screen-a', 'it-session-1', 'screen-b']
    const w = await mountView()

    expect(webRtcRoles).toEqual(['admin'])
    expect(rooms(w)).toHaveLength(2)
    expect(w.text()).toContain('(2件)')
    expect(w.text()).toContain('screen-a')
    expect(w.text()).toContain('screen-b')
    expect(w.text()).not.toContain('session-9')
    expect(w.text()).not.toContain('it-session-1')
    w.unmount()
  })

  it('部屋が無ければその旨を出す。取得に失敗したらエラー文', async () => {
    reloadRoomsMock.mockImplementation(async () => false)
    const w = await mountView()

    expect(w.text()).toContain('画面共有中の運行者はいません')
    expect(w.text()).toContain('画面共有一覧の取得に失敗しました')

    reloadRoomsMock.mockImplementation(async () => true)
    await click(w.findAll('button').find(b => b.text() === '更新')!, w)
    expect(w.text()).not.toContain('画面共有一覧の取得に失敗しました')
    w.unmount()
  })

  it('部屋の監視は mount で 1 回始め、unmount で 1 回だけ止める', async () => {
    const w = await mountView()
    expect(startWatchingMock).toHaveBeenCalledTimes(1)
    w.unmount()
    expect(stopWatchingMock).toHaveBeenCalledTimes(1)
  })
})

describe('ScreenShareAdminView — 視聴', () => {
  it('★ 見始めると、その部屋だけを markHandled に入れる (1 回)。setJoined は呼ばない', async () => {
    activeRoomsRef.value = ['screen-a', 'screen-b', 'it-session-1']
    const w = await mountView()

    await click(rooms(w)[1]!, w)

    expect(connectMock).toHaveBeenCalledTimes(1)
    expect(connectMock.mock.calls[0]![1]).toBe('screen-b')
    expect(markHandledMock).toHaveBeenCalledTimes(1)
    expect(markHandledMock).toHaveBeenCalledWith('screen-b')
    expect(setJoinedMock).not.toHaveBeenCalled()
    expect(viewingEvents(w)).toEqual([true])
    expect(stopButton(w).text()).toBe('視聴をやめる')
    expect(endButton(w).text()).toBe('画面共有を終了')

    w.unmount()
    expect(setJoinedMock).not.toHaveBeenCalled()
  })

  it('★ マイクが取れても既定は OFF (相手に声を送らない)。押すと ON、もう一度で OFF。見直すと OFF に戻る', async () => {
    const mic = makeMic()
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia: vi.fn(async () => mic.stream) },
      configurable: true,
    })
    activeRoomsRef.value = ['screen-a']
    const w = await mountView()
    await click(rooms(w)[0]!, w)

    expect(startStreamingMock).toHaveBeenCalledWith(mic.stream)
    expect(mic.track.enabled).toBe(false)
    const micButton = () => w.findAll('button').find(b => b.text().startsWith('マイク: '))!
    expect(micButton().text()).toBe('マイク: OFF')
    await click(micButton(), w)
    expect(mic.track.enabled).toBe(true)
    expect(micButton().text()).toBe('マイク: ON')
    await click(micButton(), w)
    expect(mic.track.enabled).toBe(false)
    await click(micButton(), w)

    await click(stopButton(w), w)
    expect(mic.track.stop).toHaveBeenCalled()
    // 見直すと OFF から
    mic.track.enabled = true
    await click(rooms(w)[0]!, w)
    expect(mic.track.enabled).toBe(false)
    expect(micButton().text()).toBe('マイク: OFF')
    w.unmount()
  })

  it('マイクが無いときのミュートは何もしない', async () => {
    activeRoomsRef.value = ['screen-a']
    const w = await mountView()
    await click(rooms(w)[0]!, w)

    const mute = w.findAll('button').find(b => b.text() === 'マイク未接続')!
    expect(mute.attributes('disabled')).toBeDefined()
    // disabled を越えて呼ばれても変わらない
    ;(mute.element as HTMLButtonElement).disabled = false
    await click(mute, w)
    expect(w.text()).toContain('マイク未接続')
    w.unmount()
  })

  it('接続に失敗したらエラー文を出し、印も付けず、視聴中にもならない', async () => {
    const mic = makeMic()
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia: vi.fn(async () => mic.stream) },
      configurable: true,
    })
    connectMock.mockImplementation(async () => { throw new Error('ws failed') })
    activeRoomsRef.value = ['screen-a']
    const w = await mountView()

    await click(rooms(w)[0]!, w)

    expect(w.text()).toContain('接続に失敗しました')
    expect(mic.track.stop).toHaveBeenCalled()
    expect(markHandledMock).not.toHaveBeenCalled()
    expect(viewingEvents(w)).toEqual([])
    expect(stopButton(w).exists()).toBe(false)
    w.unmount()
  })

  it('見ている最中に別の部屋を押すと、前の視聴を閉じてから切り替える', async () => {
    activeRoomsRef.value = ['screen-a', 'screen-b']
    const w = await mountView()
    await click(rooms(w)[0]!, w)
    disconnectMock.mockClear()

    await click(rooms(w)[1]!, w)

    expect(disconnectMock).toHaveBeenCalled()
    expect(connectMock.mock.calls.map(c => c[1])).toEqual(['screen-a', 'screen-b'])
    expect(markHandledMock.mock.calls.map(c => c[0])).toEqual(['screen-a', 'screen-b'])
    expect(viewingEvents(w)).toEqual([true, false, true])
    w.unmount()
  })

  it('届いた映像を video に流す', async () => {
    activeRoomsRef.value = ['screen-a']
    const w = await mountView()

    // 見ていないあいだ (video が無い) は何もしない
    remoteStreamRef.value = new MediaStream()
    await w.vm.$nextTick()

    await click(rooms(w)[0]!, w)
    const stream = new MediaStream()
    remoteStreamRef.value = stream
    await w.vm.$nextTick()

    expect((w.find('video').element as HTMLVideoElement).srcObject).toBe(stream)
    w.unmount()
  })
})

describe('ScreenShareAdminView — 視聴をやめる / 画面共有を終了', () => {
  it('「視聴をやめる」は自分が抜けるだけ (終了の合図は送らない)。一覧には残り、もう一度見られる', async () => {
    activeRoomsRef.value = ['screen-a']
    const w = await mountView()
    await click(rooms(w)[0]!, w)
    disconnectMock.mockClear()

    await click(stopButton(w), w)

    expect(disconnectMock).toHaveBeenCalled()
    expect(sendEndShareMock).not.toHaveBeenCalled()
    expect(viewingEvents(w)).toEqual([true, false])
    expect(stopButton(w).exists()).toBe(false)
    expect(rooms(w)).toHaveLength(1)

    await click(rooms(w)[0]!, w)
    expect(viewingEvents(w)).toEqual([true, false, true])
    w.unmount()
  })

  it('★「画面共有を終了」で終了の合図を送る。部屋が消えたら視聴を閉じ、失敗の文は出ない', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const flushFake = () => vi.advanceTimersByTimeAsync(0)
    activeRoomsRef.value = ['screen-a', 'screen-b']
    const w = await mountSuspended(ScreenShareAdminView)
    await flushFake()
    await rooms(w)[0]!.trigger('click')
    await flushFake()

    await endButton(w).trigger('click')
    expect(sendEndShareMock).toHaveBeenCalledTimes(1)
    // 待っているあいだは押し直せない
    expect(endButton(w).text()).toBe('終了しています...')
    expect(endButton(w).attributes('disabled')).toBeDefined()

    // 共有している側が止まり、部屋が一覧から消えた
    activeRoomsRef.value = ['screen-b']
    await flushFake()
    expect(stopButton(w).exists()).toBe(false)
    expect(viewingEvents(w)).toEqual([true, false])

    // 時間が過ぎても失敗の文は出ない (待ちは片付いている)
    await vi.advanceTimersByTimeAsync(10000)
    expect(endError(w).exists()).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    w.unmount()
  })

  it('★ 数秒たっても部屋が消えなければ「終了できませんでした」を出し、押し直せる', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const flushFake = () => vi.advanceTimersByTimeAsync(0)
    activeRoomsRef.value = ['screen-a']
    const w = await mountSuspended(ScreenShareAdminView)
    await flushFake()
    await rooms(w)[0]!.trigger('click')
    await flushFake()

    await endButton(w).trigger('click')
    await vi.advanceTimersByTimeAsync(4999)
    expect(endError(w).exists()).toBe(false)
    await vi.advanceTimersByTimeAsync(1)

    expect(endError(w).text()).toBe('終了できませんでした。もう一度お試しください')
    expect(endButton(w).text()).toBe('画面共有を終了')
    expect(endButton(w).attributes('disabled')).toBeUndefined()
    // 視聴は続いている
    expect(viewingEvents(w)).toEqual([true])

    // 押し直すと文が消え、もう一度送る
    await endButton(w).trigger('click')
    expect(endError(w).exists()).toBe(false)
    expect(sendEndShareMock).toHaveBeenCalledTimes(2)
    w.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('見ていない部屋が消えても、視聴は続く', async () => {
    activeRoomsRef.value = ['screen-a', 'screen-b']
    const w = await mountView()
    await click(rooms(w)[0]!, w)

    activeRoomsRef.value = ['screen-a']
    await w.vm.$nextTick()

    expect(stopButton(w).exists()).toBe(true)
    expect(viewingEvents(w)).toEqual([true])
    w.unmount()
  })
})

describe('ScreenShareAdminView — disabled / 後始末', () => {
  it('disabled の間は押しても見始めない (その旨を行に出す)', async () => {
    activeRoomsRef.value = ['screen-a']
    const w = await mountView({ disabled: true })

    expect(rooms(w)[0]!.text()).toContain('いまは視聴できません')
    expect(rooms(w)[0]!.text()).not.toContain('クリックして視聴')
    await click(rooms(w)[0]!, w)

    expect(connectMock).not.toHaveBeenCalled()
    expect(markHandledMock).not.toHaveBeenCalled()
    expect(viewingEvents(w)).toEqual([])

    await w.setProps({ disabled: false })
    expect(rooms(w)[0]!.text()).toContain('クリックして視聴')
    await click(rooms(w)[0]!, w)
    expect(connectMock).toHaveBeenCalledTimes(1)
    w.unmount()
  })

  it('見ている最中に画面が消えたら、接続を切り「もう見ていない」を知らせる', async () => {
    activeRoomsRef.value = ['screen-a']
    // unmount の後は emitted() の記録が取り直されるので、listener で受ける
    const onViewing = vi.fn()
    const w = await mountView({ 'onUpdate:viewing': onViewing })
    await click(rooms(w)[0]!, w)
    disconnectMock.mockClear()

    w.unmount()

    expect(disconnectMock).toHaveBeenCalled()
    expect(onViewing.mock.calls.map(c => c[0])).toEqual([true, false])
    expect(sendEndShareMock).not.toHaveBeenCalled()
  })

  it('全画面の切り替えを追い、unmount で listener を外す', async () => {
    const add = vi.spyOn(document, 'addEventListener')
    const remove = vi.spyOn(document, 'removeEventListener')
    activeRoomsRef.value = ['screen-a']
    const w = await mountView()
    const listener = add.mock.calls.find(c => c[0] === 'fullscreenchange')![1] as () => void

    // 見ていないあいだ (枠が無い) の全画面の操作は何もしない
    await click(rooms(w)[0]!, w)
    const fullscreenButton = w.find('button[title="全画面表示"]')
    const container = fullscreenButton.element.parentElement as HTMLElement
    container.requestFullscreen = vi.fn(async () => {})
    document.exitFullscreen = vi.fn(async () => {})

    Object.defineProperty(document, 'fullscreenElement', { value: null, configurable: true })
    await fullscreenButton.trigger('click')
    expect(container.requestFullscreen).toHaveBeenCalledTimes(1)

    Object.defineProperty(document, 'fullscreenElement', { value: container, configurable: true })
    listener()
    await w.vm.$nextTick()
    expect(w.find('button[title="全画面解除"]').exists()).toBe(true)
    await w.find('button[title="全画面解除"]').trigger('click')
    expect(document.exitFullscreen).toHaveBeenCalledTimes(1)

    Object.defineProperty(document, 'fullscreenElement', { value: null, configurable: true })
    listener()
    await w.vm.$nextTick()
    expect(w.find('button[title="全画面表示"]').exists()).toBe(true)

    w.unmount()
    expect(remove).toHaveBeenCalledWith('fullscreenchange', listener)
    add.mockRestore()
    remove.mockRestore()
  })
})

// 席の警告デバイスの更新を始めてよいかの材料 (Refs ippoan/alc-app#425)
describe('ScreenShareAdminView — 「機体を使用中」の申告', () => {
  it('★ 画面共有を見ている間だけ申告する (見始める → やめる)。unmount でも下りる', async () => {
    activeRoomsRef.value = ['screen-a']
    const w = await mountView()
    const { isDeviceBusy } = useKioskScreen()
    expect(isDeviceBusy.value).toBe(false)

    await click(rooms(w)[0]!, w)
    expect(isDeviceBusy.value).toBe(true)
    await click(stopButton(w), w)
    expect(isDeviceBusy.value).toBe(false)

    await click(rooms(w)[0]!, w)
    expect(isDeviceBusy.value).toBe(true)
    w.unmount()
    expect(isDeviceBusy.value).toBe(false)
  })
})

// システム管理者タブ (`AdminDashboard`) が `target="sysadmin"` で置く
describe('ScreenShareAdminView — システム管理者向け (target=sysadmin)', () => {
  it('★ screen-sys- の部屋だけを並べ、手順は画面共有のアプリからの始め方を出す', async () => {
    // 鍵なしの一覧 (運行管理者席向け) は見ない
    activeRoomsRef.value = ['screen-a', 'session-1']
    sysRoomsRef.value = ['screen-sys-b']
    const w = await mountView({ target: 'sysadmin' })
    expect(sysStartMock).toHaveBeenCalledTimes(1)
    expect(startWatchingMock).not.toHaveBeenCalled()
    expect(sysReloadMock).toHaveBeenCalledTimes(1)
    expect(reloadRoomsMock).not.toHaveBeenCalled()
    expect(rooms(w)).toHaveLength(1)
    expect(rooms(w)[0]!.text()).toContain('screen-sys-b')
    expect(w.find('[data-testid="screen-steps-sysadmin"]').text()).toContain('右下の「画面共有 システム管理者」を押す')
    expect(w.find('[data-testid="screen-steps-sysadmin"]').text()).toContain('「システム管理者に画面を見せる」でもよい')
    const link = w.find('[data-testid="screen-steps-sysadmin"] a')
    expect(link.attributes('href')).toBe('https://alc-share.ippoan.org')
    expect(link.text()).toBe('alc-share.ippoan.org')
    expect(w.text()).not.toContain('画面右下の「画面共有」ボタンを押す')
    // 見る画面はモーダルなので、ページは一覧だけ (左右に分けた空きの枠は出さない)
    expect(w.text()).not.toContain('右のリストから')
    expect(w.find('[data-testid="screen-viewing"]').exists()).toBe(false)

    // システム管理者の鍵を付けて入る (signaling がテナントの一致を見る)
    await click(rooms(w)[0]!, w)
    expect(connectMock).toHaveBeenCalledWith(expect.any(String), 'screen-sys-b', 'room', 'admin-jwt')
    expect(w.find('[data-testid="screen-viewing"]').exists()).toBe(true)
    w.unmount()
    expect(sysStopMock).toHaveBeenCalledTimes(1)
    expect(stopWatchingMock).not.toHaveBeenCalled()
  })

  it('★ 共有している端末の ID が届いたら、その端末に紐づく拠点カメラを映像の横に縦に積んで出す', async () => {
    sysRoomsRef.value = ['screen-sys-b']
    const w = await mountView({ target: 'sysadmin' })
    await click(rooms(w)[0]!, w)
    // 端末の ID が届くまでは出さない
    expect(w.find('[data-testid="screen-site-cameras"]').exists()).toBe(false)
    peerDeviceIdRef.value = 'alarm:abcd'
    await w.vm.$nextTick()
    const cams = w.find('[data-testid="screen-site-cameras"]')
    expect(cams.attributes('data-device')).toBe('alarm:abcd')
    expect(cams.attributes('data-stacked')).toBe('true')
    // モーダルは画面いっぱいで、映像の段が残りの高さを使う。共有画面 3 : 拠点カメラ 2 の幅で並べる
    expect(w.find('[data-testid="screen-modal-body"]').classes()).toEqual(expect.arrayContaining(['w-full', 'h-full']))
    expect(w.find('[data-testid="screen-media"]').classes()).toContain('flex-1')
    expect(cams.classes()).toContain('lg:flex-[2]')
    expect(w.find('[data-testid="screen-video"]').classes()).toContain('h-full')
    w.unmount()
  })

  it('運行管理者席向けの共有では拠点カメラを出さない', async () => {
    activeRoomsRef.value = ['screen-a']
    peerDeviceIdRef.value = 'kiosk-1'
    const w = await mountView()
    await click(rooms(w)[0]!, w)
    expect(w.find('[data-testid="screen-site-cameras"]').exists()).toBe(false)
    w.unmount()
  })

  it('ログインの鍵が無ければ空の鍵で入ろうとする (signaling が断る)', async () => {
    sysToken.value = null
    sysRoomsRef.value = ['screen-sys-b']
    const w = await mountView({ target: 'sysadmin' })
    await click(rooms(w)[0]!, w)
    expect(connectMock).toHaveBeenCalledWith(expect.any(String), 'screen-sys-b', 'room', '')
    w.unmount()
  })

  it('一覧が取れなければ失敗の文を出す', async () => {
    sysReloadMock.mockImplementation(async () => false)
    const w = await mountView({ target: 'sysadmin' })
    expect(w.text()).toContain('画面共有一覧の取得に失敗しました')
    w.unmount()
  })

  it('見ている部屋が一覧から消えたら視聴をやめる', async () => {
    sysRoomsRef.value = ['screen-sys-b']
    const w = await mountView({ target: 'sysadmin' })
    await click(rooms(w)[0]!, w)
    expect(viewingEvents(w)).toEqual([true])
    sysRoomsRef.value = []
    await w.vm.$nextTick()
    expect(viewingEvents(w)).toEqual([true, false])
    w.unmount()
  })

  it('★ 既定 (運行管理者席) では screen-sys- の部屋を並べない', async () => {
    activeRoomsRef.value = ['screen-a', 'screen-sys-b']
    const w = await mountView()
    expect(rooms(w)).toHaveLength(1)
    expect(rooms(w)[0]!.text()).toContain('screen-a')
    w.unmount()
  })

  it('部屋が無いときはシステム管理者向けの文を出す', async () => {
    activeRoomsRef.value = ['screen-a']
    const w = await mountView({ target: 'sysadmin' })
    expect(w.text()).toContain('システム管理者への画面共有はありません')
    w.unmount()
  })
})

// 見ている管理者から、共有している側の画面へ文字を送る
describe('ScreenShareAdminView — 相手の画面にメッセージを送る', () => {
  const input = (w: Wrapper) => w.find('[data-testid="screen-text-input"]')
  const send = (w: Wrapper) => w.find('[data-testid="screen-text-send"]')
  const sent = (w: Wrapper) => w.find('[data-testid="screen-sent-texts"]')

  async function viewing() {
    sysRoomsRef.value = ['screen-sys-a']
    const w = await mountView({ target: 'sysadmin' })
    await click(rooms(w)[0]!, w)
    return w
  }

  it('★ 文字の口 (chat) を開いて繋ぎ、送った文字を手元に並べて欄を空にする', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 10, 9, 5))
    const w = await viewing()
    expect(webRtcOptions).toEqual([{ chat: true }])
    expect(sent(w).exists()).toBe(false)

    await input(w).setValue('  右上の設定を\n押してください ')
    await w.find('form').trigger('submit')
    expect(sendTextMock).toHaveBeenCalledWith('  右上の設定を\n押してください ')
    expect(sent(w).text()).toContain('09:05')
    expect(sent(w).text()).toContain('右上の設定を\n押してください')
    expect((input(w).element as HTMLTextAreaElement).value).toBe('')
    w.unmount()
  })

  it('空のときと口が開いていないときは送信を押せない。空で送っても何もしない', async () => {
    const w = await viewing()
    expect(send(w).attributes('disabled')).toBeDefined()
    await w.find('form').trigger('submit')
    expect(sendTextMock).not.toHaveBeenCalled()

    await input(w).setValue('こんにちは')
    expect(send(w).attributes('disabled')).toBeUndefined()
    isChatOpenRef.value = false
    await w.vm.$nextTick()
    expect(send(w).attributes('disabled')).toBeDefined()
    w.unmount()
  })

  it('★ 送れなかったら案内を出し、文字は欄に残す。次に送れたら案内は消える', async () => {
    const w = await viewing()
    sendTextMock.mockImplementation(() => false)
    await input(w).setValue('こんにちは')
    await w.find('form').trigger('submit')
    expect(w.find('[data-testid="screen-text-error"]').text()).toContain('送れませんでした')
    expect((input(w).element as HTMLInputElement).value).toBe('こんにちは')

    sendTextMock.mockImplementation(() => true)
    await w.find('form').trigger('submit')
    expect(w.find('[data-testid="screen-text-error"]').exists()).toBe(false)
    w.unmount()
  })

  it('★ 欄は複数行。Enter では送らず Ctrl+Enter で送る。4,000 字を超えたら切らずに送信を止める', async () => {
    const w = await viewing()
    expect(input(w).element.tagName).toBe('TEXTAREA')
    await input(w).setValue('a'.repeat(4001))
    expect(send(w).attributes('disabled')).toBeDefined()
    expect(w.find('[data-testid="screen-text-too-long"]').text()).toContain('4,001')
    await input(w).trigger('keydown', { key: 'Enter', ctrlKey: true })
    expect(sendTextMock).not.toHaveBeenCalled()

    await input(w).setValue('a'.repeat(4000))
    expect(w.find('[data-testid="screen-text-too-long"]').exists()).toBe(false)
    await input(w).trigger('keydown', { key: 'Enter' })
    expect(sendTextMock).not.toHaveBeenCalled()
    await input(w).trigger('keydown', { key: 'Enter', ctrlKey: true })
    expect(sendTextMock).toHaveBeenCalledWith('a'.repeat(4000))
    w.unmount()
  })

  it('視聴をやめたら、送った文字と書きかけを消す', async () => {
    const w = await viewing()
    await input(w).setValue('1 通目')
    await w.find('form').trigger('submit')
    await input(w).setValue('書きかけ')

    await click(stopButton(w), w)
    await click(rooms(w)[0]!, w)
    expect(sent(w).exists()).toBe(false)
    expect((input(w).element as HTMLInputElement).value).toBe('')
    w.unmount()
  })
})

// 共有している側の声を、見ている管理者の側で止める (相手のマイクは止めない)
describe('ScreenShareAdminView — 相手の音声 (既定 OFF)', () => {
  it('★ 既定は OFF (相手の声を鳴らさない)。押すたびに ON・OFF。視聴をやめたら OFF に戻る', async () => {
    sysRoomsRef.value = ['screen-sys-a']
    const w = await mountView({ target: 'sysadmin' })
    await click(rooms(w)[0]!, w)
    const btn = () => w.find('[data-testid="screen-peer-audio"]')
    const video = () => w.find('video').element as HTMLVideoElement
    expect(btn().text()).toBe('相手の音声: OFF')
    expect(video().muted).toBe(true)

    await click(btn(), w)
    expect(btn().text()).toBe('相手の音声: ON')
    expect(video().muted).toBe(false)
    await click(btn(), w)
    expect(video().muted).toBe(true)

    await click(btn(), w)
    await click(stopButton(w), w)
    await click(rooms(w)[0]!, w)
    expect(btn().text()).toBe('相手の音声: OFF')
    expect(video().muted).toBe(true)
    w.unmount()
  })
})

// 見ている管理者から、共有している側へ画像を送る (選ぶ・貼り付ける)
describe('ScreenShareAdminView — 画像を送る', () => {
  const sent = (w: Wrapper) => w.find('[data-testid="screen-sent-texts"]')
  const error = (w: Wrapper) => w.find('[data-testid="screen-text-error"]')

  async function viewing() {
    sysRoomsRef.value = ['screen-sys-a']
    const w = await mountView({ target: 'sysadmin' })
    await click(rooms(w)[0]!, w)
    return w
  }

  async function pick(w: Wrapper, file: File | null) {
    const input = w.find('[data-testid="screen-image-input"]')
    Object.defineProperty(input.element, 'files', { value: file ? [file] : [], configurable: true })
    await input.trigger('change')
    await flush()
    await w.vm.$nextTick()
  }

  const png = () => new File(['x'], 'shot.png', { type: 'image/png' })

  it('★ 選んだ画像を縮めて送り、送った画像を手元に並べる', async () => {
    const w = await viewing()
    await pick(w, png())
    expect(shrink.fn).toHaveBeenCalledTimes(1)
    expect(sendImageMock).toHaveBeenCalledWith('data:image/jpeg;base64,SMALL')
    expect(sent(w).find('[data-testid="screen-sent-image"]').attributes('src')).toBe('data:image/jpeg;base64,SMALL')
    expect(error(w).exists()).toBe(false)
    w.unmount()
  })

  it('何も選ばなければ何もしない', async () => {
    const w = await viewing()
    await pick(w, null)
    expect(shrink.fn).not.toHaveBeenCalled()
    w.unmount()
  })

  it('縮めている途中は「送信中...」で押せない', async () => {
    let resolve!: (v: string | null) => void
    shrink.fn.mockImplementation(() => new Promise((r) => { resolve = r }))
    const w = await viewing()
    await pick(w, png())
    const label = w.find('[data-testid="screen-image-pick"]')
    expect(label.text()).toContain('送信中...')
    expect(label.classes()).toContain('pointer-events-none')
    resolve('data:image/jpeg;base64,SMALL')
    await flush()
    await w.vm.$nextTick()
    expect(w.find('[data-testid="screen-image-pick"]').text()).toContain('画像')
    w.unmount()
  })

  it('★ 縮められない画像・送れなかったときは案内を出し、手元には並べない', async () => {
    const w = await viewing()
    shrink.fn.mockImplementation(async () => null)
    await pick(w, png())
    expect(error(w).text()).toContain('この画像は送れませんでした')
    expect(sendImageMock).not.toHaveBeenCalled()

    shrink.fn.mockImplementation(async () => 'data:image/jpeg;base64,SMALL')
    sendImageMock.mockImplementation(() => false)
    await pick(w, png())
    expect(error(w).text()).toContain('送れませんでした')
    expect(sent(w).exists()).toBe(false)
    w.unmount()
  })

  it('★ 文字の欄にスクリーンショットを貼り付けると画像として送る。文字の貼り付けはそのまま', async () => {
    const w = await viewing()
    const input = w.find('[data-testid="screen-text-input"]')
    const textPaste = new Event('paste') as ClipboardEvent
    Object.defineProperty(textPaste, 'clipboardData', { value: { items: [{ type: 'text/plain', getAsFile: () => null }] } })
    input.element.dispatchEvent(textPaste)
    await flush()
    expect(shrink.fn).not.toHaveBeenCalled()

    // clipboardData の無い貼り付け
    input.element.dispatchEvent(new Event('paste'))
    await flush()
    expect(shrink.fn).not.toHaveBeenCalled()

    const imagePaste = new Event('paste', { cancelable: true }) as ClipboardEvent
    Object.defineProperty(imagePaste, 'clipboardData', { value: { items: [{ type: 'image/png', getAsFile: () => png() }] } })
    input.element.dispatchEvent(imagePaste)
    await flush()
    await w.vm.$nextTick()
    expect(imagePaste.defaultPrevented).toBe(true)
    expect(sendImageMock).toHaveBeenCalledWith('data:image/jpeg;base64,SMALL')
    w.unmount()
  })

})

// 視聴中はモーダルで大きく出す。一時的に閉じても視聴 (映像・声) はつながったまま
describe('ScreenShareAdminView — 視聴中のモーダル', () => {
  const modal = (w: Wrapper) => w.find('[data-testid="screen-modal"]')
  const bar = (w: Wrapper) => w.find('[data-testid="screen-modal-reopen-bar"]')

  it('★ 見始めるとモーダルで出す。見ていない間は出さない', async () => {
    activeRoomsRef.value = ['screen-a']
    const w = await mountView()
    expect(modal(w).exists()).toBe(false)
    await click(rooms(w)[0]!, w)
    expect(modal(w).exists()).toBe(true)
    expect((modal(w).element as HTMLElement).style.display).toBe('')
    expect(modal(w).find('video').exists()).toBe(true)
    expect(bar(w).exists()).toBe(false)
    w.unmount()
  })

  it('★ 一時的に閉じても視聴は続き (映像の要素は残る)、「画面を開く」で戻る', async () => {
    activeRoomsRef.value = ['screen-a']
    const w = await mountView()
    await click(rooms(w)[0]!, w)

    const disconnects = disconnectMock.mock.calls.length
    await click(w.find('[data-testid="screen-modal-hide"]'), w)
    expect((modal(w).element as HTMLElement).style.display).toBe('none')
    expect(modal(w).find('video').exists()).toBe(true)
    expect(bar(w).text()).toContain('視聴中です')
    // 閉じても接続は手放さない
    expect(disconnectMock).toHaveBeenCalledTimes(disconnects)
    expect(viewingEvents(w)).toEqual([true])

    await click(w.find('[data-testid="screen-modal-reopen"]'), w)
    expect((modal(w).element as HTMLElement).style.display).toBe('')
    expect(bar(w).exists()).toBe(false)
    w.unmount()
  })

  it('閉じたまま視聴をやめ、また見始めるとモーダルが開いた状態に戻る', async () => {
    activeRoomsRef.value = ['screen-a']
    const w = await mountView()
    await click(rooms(w)[0]!, w)
    await click(w.find('[data-testid="screen-modal-hide"]'), w)
    // 閉じている間はモーダルの中の「視聴をやめる」は見えないが、要素は在る
    await click(stopButton(w), w)
    expect(bar(w).exists()).toBe(false)
    await click(rooms(w)[0]!, w)
    expect((modal(w).element as HTMLElement).style.display).toBe('')
    w.unmount()
  })
})

// 映像の上のマウスを、共有している PC の画面に色の丸で出す (リモートポインタ)
describe('ScreenShareAdminView — リモートポインタ', () => {
  async function viewingVideo() {
    sysRoomsRef.value = ['screen-sys-a']
    const w = await mountView({ target: 'sysadmin' })
    await click(rooms(w)[0]!, w)
    const video = w.find('[data-testid="screen-video"]')
    const el = video.element as HTMLVideoElement
    // 1920x1080 の画面を 640x480 の枠に (上下に 60px の黒帯)
    Object.defineProperty(el, 'videoWidth', { value: 1920, configurable: true })
    Object.defineProperty(el, 'videoHeight', { value: 1080, configurable: true })
    el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 640, height: 480 }) as DOMRect
    return { w, video }
  }

  it('★ 映像の上の動き・押した位置を、黒帯を除いた割合で送る。外へ出たら hide', async () => {
    const { w, video } = await viewingVideo()
    await video.trigger('mousemove', { clientX: 320, clientY: 240 })
    expect(sendPointerMock).toHaveBeenLastCalledWith({ t: 'move', x: 0.5, y: 0.5 })
    await video.trigger('click', { clientX: 160, clientY: 60 })
    expect(sendPointerMock).toHaveBeenLastCalledWith({ t: 'click', x: 0.25, y: 0 })
    await video.trigger('mouseleave')
    expect(sendPointerMock).toHaveBeenLastCalledWith({ t: 'hide' })
    w.unmount()
  })

  it('★ 携帯がつながるまでは、キオスクと同じ手順と、鍵を渡せたかを出す', async () => {
    const { w } = await viewingVideo()
    phoneInfoRef.value = { model: '(まだつながっていません)', hint: '鍵を受け取りました (15:20 まで使えます)', ssid: '', phoneNumber: '', buttons: [] }
    await nextTick()
    const guide = w.find('[data-testid="screen-phone-guide"]').text()
    for (const g of PHONE_GUIDE) expect(guide).toContain(g.title)
    expect(w.find('[data-testid="screen-phone-hint"]').text()).toContain('鍵を受け取りました')
    expect(w.find('[data-testid="screen-phone-setup"]').exists()).toBe(false)
    phoneInfoRef.value = { ...phoneInfoRef.value as object, buttons: [{ id: 'back', label: '戻る', group: 'nav' }] }
    await nextTick()
    expect(w.find('[data-testid="screen-phone-guide"]').exists()).toBe(false)
    phoneInfoRef.value = null
    w.unmount()
  })

  it('★ 相手が部屋に居るだけでは「受信中」と言わない。通り道がつながったら言う', async () => {
    const { w } = await viewingVideo()
    const text = () => w.find('[data-testid="screen-modal"]').text()
    expect(text()).toContain('接続待機中')
    peerConnectedRef.value = true
    await nextTick()
    expect(text()).toContain('映像をつないでいます')
    expect(text()).not.toContain('画面受信中')
    mediaConnectedRef.value = true
    await nextTick()
    expect(text()).toContain('画面受信中')
    peerConnectedRef.value = mediaConnectedRef.value = false
    w.unmount()
  })

  it('★ 社員アプリの携帯には、Wi-Fi・管理ツール・メモの欄を出さず、文字を入れる欄を出す', async () => {
    const { w } = await viewingVideo()
    const has = (id: string) => w.find(`[data-testid="screen-phone-${id}"]`).exists()
    const end = { id: 'end', label: '共有を終わる', group: 'end' }
    phoneInfoRef.value = { model: 'Pixel', hint: '', ssid: '', phoneNumber: '', wifiConnected: true, buttons: [end] }
    await nextTick()
    expect(['wifi', 'memo', 'text'].map(has)).toEqual([false, false, false])
    expect(w.find('[data-testid="screen-phone-setup"]').text()).not.toMatch(/カメラ|管理ツール/)
    phoneInfoRef.value = { ...phoneInfoRef.value as object, buttons: [{ id: 'back', label: '戻る', group: 'nav' }, { id: 'camera', label: 'カメラを開く', group: 'camera' }, end] }
    await nextTick()
    expect(['wifi', 'memo', 'text', 'camera'].map(has)).toEqual([false, false, true, true])
    await w.find('[data-testid="screen-phone-text"]').setValue('あいう')
    await w.find('[data-testid="screen-phone-text"]').trigger('submit')
    expect(sendPointerMock).toHaveBeenLastCalledWith({ t: 'input', id: 'type', text: '', secret: 'あいう' })
    phoneInfoRef.value = null
    w.unmount()
  })

  it('★ 相手が携帯なら、マウスを指として送り (置く・動かす・離す)、携帯のボタンを出す', async () => {
    const { w, video } = await viewingVideo()
    phoneInfoRef.value = { model: 'SHV43', hint: '案内', ssid: 'office', phoneNumber: '', buttons: [{ id: 'back', label: '戻る', group: 'nav' }, { id: 'camera', label: 'カメラを開く', group: 'camera' }, { id: 'sync', label: '管理ツールを同期' }, { id: 'finish', label: '終える', group: 'end' }] }
    await nextTick()
    sendPointerMock.mockClear()
    const fire = (type: string, clientX: number, clientY: number) => {
      const e = new Event(type)
      Object.assign(e, { clientX, clientY, pointerId: 1 })
      video.element.dispatchEvent(e)
    }
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
    fire('pointermove', 320, 240)
    fire('pointerdown', 320, 240)
    fire('pointermove', 330, 240)
    now.mockReturnValue(2000)
    fire('pointermove', 160, 240)
    fire('pointerup', 160, 5)
    fire('pointerdown', 160, 5)
    await video.trigger('click', { clientX: 160, clientY: 240 })
    await video.trigger('mousemove', { clientX: 160, clientY: 240 })
    expect(sendPointerMock.mock.calls.map(c => c[0])).toEqual([
      { t: 'touch', a: 0, x: 0.5, y: 0.5 }, { t: 'touch', a: 2, x: 0.25, y: 0.5 }, { t: 'touch', a: 1, x: 0.25, y: 0.5 },
    ])
    now.mockRestore()
    expect(w.find('[data-testid="screen-phone-hint"]').text()).toBe('案内')
    // 並びはユーザーが見本で決めたもの。長い列はその中でスクロールする
    const columns = ['screen-phone-setup', 'screen-phone'].map(c => w.find(`[data-testid="${c}"]`))
    const inOrder = (text: string, words: string[]) => {
      const at = words.map(v => text.indexOf(v))
      expect(at).not.toContain(-1)
      expect(at).toEqual([...at].sort((a, b) => a - b))
    }
    inOrder(columns[0]!.text(), ['Wi-Fi', 'カメラを開く', '管理ツールを同期', '終わる', '終える'])
    inOrder(columns[1]!.text(), ['案内', '戻る', 'スクショ', 'メモを残す'])
    // 番号は、キオスクが携帯から読めたか、手で入れてあるときだけ出す
    const phoneNumber = () => w.find('[data-testid="screen-phone-number"]')
    expect(phoneNumber().exists()).toBe(false)
    phoneInfoRef.value = { ...phoneInfoRef.value as object, phoneNumber: '09000000000' }
    await nextTick()
    expect(phoneNumber().text()).toContain('09000000000')
    // 管理ツールが位置を取れないときは赤で出す。分からない (前の版のキオスク) ときは出さない
    const location = () => w.find('[data-testid="screen-phone-location"]')
    expect(location().exists()).toBe(false)
    for (const [value, text, red] of [['always', '常に許可', false], ['off', '携帯の位置情報がオフ', true]] as const) {
      phoneInfoRef.value = { ...phoneInfoRef.value as object, location: value }
      await nextTick()
      expect(location().text()).toBe(`位置情報: ${text}`)
      expect(location().find('span').classes('text-red-700')).toBe(red)
    }
    for (const c of columns) expect(c.classes()).toContain('overflow-y-auto')
    // Wi-Fi はつながっていれば閉じておく。分からない (前の版のキオスク)・切れたら開く
    const wifi = () => w.find('[data-testid="screen-phone-wifi"]').element as HTMLDetailsElement
    expect(wifi().open).toBe(true)
    for (const wifiConnected of [true, false]) {
      phoneInfoRef.value = { ...phoneInfoRef.value as object, wifiConnected }
      await nextTick()
      expect(wifi().open).toBe(!wifiConnected)
      expect(wifi().textContent!.includes('接続済み')).toBe(wifiConnected)
    }
    await w.find('[data-testid="screen-phone-sync"]').trigger('click')
    expect(sendPointerMock).toHaveBeenLastCalledWith({ t: 'button', id: 'sync' })

    const field = (id: string) => w.find(`[data-testid="screen-phone-${id}"]`)
    const value = (id: string) => (field(id).element as HTMLInputElement).value
    expect(value('ssid')).toBe('office')
    await field('secret').setValue('pw')
    await field('type').trigger('click')
    expect(sendPointerMock).toHaveBeenLastCalledWith({ t: 'input', id: 'type', text: '', secret: 'pw' })
    await field('secret').trigger('submit')
    expect(sendPointerMock).toHaveBeenLastCalledWith({ t: 'input', id: 'wifi', text: 'office', secret: 'pw' })
    expect(value('secret')).toBe('')
    for (const [id, text] of [['memo', '画面割れ']] as const) {
      await field(id).setValue(text)
      await field(id).trigger('submit')
      expect(sendPointerMock).toHaveBeenLastCalledWith({ t: 'input', id, text, secret: '' })
      expect(value(id)).toBe('')
    }
    phoneInfoRef.value = null
    w.unmount()
  })

  it('黒帯の上へ動いたら hide、視聴をやめると出していた丸を消す', async () => {
    const { w, video } = await viewingVideo()
    await video.trigger('mousemove', { clientX: 320, clientY: 240 })
    await video.trigger('mousemove', { clientX: 320, clientY: 10 })
    expect(sendPointerMock).toHaveBeenLastCalledWith({ t: 'hide' })
    await video.trigger('click', { clientX: 320, clientY: 240 })
    await click(stopButton(w), w)
    expect(sendPointerMock).toHaveBeenLastCalledWith({ t: 'hide' })
    w.unmount()
  })
})

// 共有している側から届いたファイル
describe('ScreenShareAdminView — 届いたファイル', () => {
  const box = (w: Wrapper) => w.find('[data-testid="screen-files"]')
  const files: ShareFile[] = [
    { name: 'log.txt', bytes: new Uint8Array(2048), at: new Date(2026, 11, 10, 9, 5).getTime() },
    { name: 'b.html', bytes: new Uint8Array([1]), at: 0 },
  ]

  it('★ 名前と大きさを並べ、「保存」を押したときだけ、型を決めつけずに保存する', async () => {
    sysRoomsRef.value = ['screen-sys-a']
    const w = await mountView({ target: 'sysadmin' })
    await click(rooms(w)[0]!, w)
    expect(box(w).exists()).toBe(false)
    receivedFilesRef.value = files
    await w.vm.$nextTick()
    const rows = w.findAll('[data-testid="screen-file"]')
    expect(rows).toHaveLength(2)
    for (const part of ['09:05', 'log.txt', '2.0 KB']) expect(rows[0]!.text()).toContain(part)
    expect(save.bytes).not.toHaveBeenCalled()
    await rows[1]!.find('[data-testid="screen-file-save"]').trigger('click')
    expect(save.bytes).toHaveBeenCalledTimes(1)
    expect(save.bytes).toHaveBeenCalledWith(files[1]!.bytes, 'b.html', 'bin')
    expect(w.find('[data-testid="screen-files-full"]').exists()).toBe(false)
    isFileStoreFullRef.value = true
    await w.vm.$nextTick()
    expect(w.find('[data-testid="screen-files-full"]').text()).toContain('これ以上は受け取れません')
    w.unmount()
  })

  /** 視聴を始めて、届いたファイルの行を出す */
  async function viewingFiles(list: ShareFile[]) {
    sysRoomsRef.value = ['screen-sys-a']
    const w = await mountView({ target: 'sysadmin' })
    await click(rooms(w)[0]!, w)
    receivedFilesRef.value = list
    await w.vm.$nextTick()
    const row = (i: number) => w.findAll('[data-testid="screen-file"]')[i]!
    return {
      w,
      button: (i: number) => row(i).find('[data-testid="screen-file-mail"]'),
      note: (i: number) => row(i).find('[data-testid="screen-file-mail-note"]'),
    }
  }
  type Sent = [string, string, { channel: string, text: string, reporter: string, images: File[], files: File[] }]

  it('★ 「報告メールで送る」を 1 回押すと、そのファイルだけを相手・名前・日本時間を書いて送る', async () => {
    user.value = { name: '管理者' }
    const { w, button, note } = await viewingFiles([{ name: 'log.txt', bytes: new Uint8Array(3), at: Date.UTC(2026, 11, 29, 16, 5, 0) }])
    expect(note(0).exists()).toBe(false)
    let finish = (_r: { ok: true }) => {}
    report.send.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    await click(button(0), w)
    expect(button(0).attributes('disabled')).toBeDefined()
    expect(button(0).text()).toBe('送っています...')
    finish({ ok: true })
    await flush()
    expect(note(0).text()).toBe('送りました')
    const [, token, input] = report.send.mock.calls[0] as unknown as Sent
    expect(token).toBe('tok-mail')
    expect(input).toMatchObject({ channel: 'mail', reporter: '管理者', images: [] })
    expect(input.files.map(f => [f.name, f.size])).toEqual([['log.txt', 3]])
    expect(input.text).toBe('画面共有で受け取ったファイルです\n相手: screen-sys-a\nファイル名: log.txt\n受け取った時刻: 2026-12-30 01:05:00 (日本時間)')
    w.unmount()
  })

  it('★ 送れなければ理由をその行に出し、もう一度押せる。画像は画像として付け、携帯なら機種を書く', async () => {
    phoneInfoRef.value = { model: 'TEST-1', buttons: [] }
    const { w, button, note } = await viewingFiles([files[0]!, { name: 'a.png', bytes: new Uint8Array([1]), at: 0 }])
    report.send.mockResolvedValueOnce({ ok: false, reason: '混雑' })
    await click(button(1), w)
    expect(note(1).text()).toBe('送れませんでした (混雑)')
    expect(note(0).exists()).toBe(false)
    expect(button(1).attributes('disabled')).toBeUndefined()
    await click(button(1), w)
    expect(note(1).text()).toBe('送りました')
    const [, , input] = report.send.mock.calls[1] as unknown as Sent
    expect(input.images.map(f => [f.name, f.type])).toEqual([['a.png', 'image/png']])
    expect(input.files).toEqual([])
    expect(input.text).toContain('相手: TEST-1')
    w.unmount()
  })

  it('★ 付けられない種類は押せず、保存はできると書く', async () => {
    const { w, button, note } = await viewingFiles(files)
    expect(button(1).attributes('disabled')).toBeDefined()
    expect(note(1).text()).toBe('この種類は報告メールに付けられません (保存はできます)')
    expect(button(0).attributes('disabled')).toBeUndefined()
    w.unmount()
  })

  it('★ 運行管理者向けには出さない', async () => {
    activeRoomsRef.value = ['screen-a']
    receivedFilesRef.value = files
    const w = await mountView()
    await click(rooms(w)[0]!, w)
    expect(stopButton(w).exists()).toBe(true)
    expect(box(w).exists()).toBe(false)
    w.unmount()
  })
})
