import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import SharePage from '~/components/ScreenShareApp.vue'

// 画面共有のアプリ (alc-share.ippoan.org のトップ)。システム管理者に画面全体を見せ、管理者から届いた文字を大きく出す

const state = {
  isSharing: ref(false),
  isStarting: ref(false),
  error: ref<string | null>(null),
  isPeerConnected: ref(false),
  isConnected: ref(false),
  isMuted: ref(false),
  endedByAdmin: ref(false),
  receivedTexts: ref<{ text: string, at: number }[]>([]),
  remoteStream: ref<unknown>(null),
}
const startSharingMock = vi.fn()
const stopSharingMock = vi.fn()
const toggleMuteMock = vi.fn()
mockNuxtImport('useScreenShare', () => () => ({
  ...state,
  startSharing: startSharingMock,
  stopSharing: stopSharingMock,
  toggleMute: toggleMuteMock,
}))

const chime = vi.hoisted(() => ({ play: vi.fn() }))
vi.mock('~/utils/chime', () => ({ playChime: chime.play }))

type Wrapper = Awaited<ReturnType<typeof mountSuspended>>
const byId = (w: Wrapper, id: string) => w.find(`[data-testid="${id}"]`)

function setDisplayMedia(supported: boolean) {
  Object.defineProperty(navigator, 'mediaDevices', {
    value: supported ? { getDisplayMedia: vi.fn() } : {},
    configurable: true,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  state.isSharing.value = false
  state.isStarting.value = false
  state.error.value = null
  state.isPeerConnected.value = false
  state.isConnected.value = false
  state.isMuted.value = false
  state.endedByAdmin.value = false
  state.receivedTexts.value = []
  state.remoteStream.value = null
  setDisplayMedia(true)
})

describe('ScreenShareApp — 共有を始める', () => {
  it('★ ボタンでシステム管理者向けの共有を始める', async () => {
    const w = await mountSuspended(SharePage)
    expect(byId(w, 'share-unsupported').exists()).toBe(false)
    await byId(w, 'share-start').trigger('click')
    expect(startSharingMock).toHaveBeenCalledWith(expect.any(String), 'sysadmin')
    w.unmount()
  })

  it('始めている途中は押せず「準備しています」', async () => {
    state.isStarting.value = true
    const w = await mountSuspended(SharePage)
    expect(byId(w, 'share-start').attributes('disabled')).toBeDefined()
    expect(byId(w, 'share-start').text()).toBe('準備しています...')
    w.unmount()
  })

  it('★ 画面共有を出せないブラウザ (スマホ等) では案内だけを出す', async () => {
    setDisplayMedia(false)
    const w = await mountSuspended(SharePage)
    await w.vm.$nextTick()
    expect(byId(w, 'share-unsupported').text()).toContain('パソコンの Chrome か Edge')
    expect(byId(w, 'share-start').exists()).toBe(false)
    w.unmount()
  })

  it('mediaDevices が無いブラウザでも案内を出す', async () => {
    Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true })
    const w = await mountSuspended(SharePage)
    await w.vm.$nextTick()
    expect(byId(w, 'share-unsupported').exists()).toBe(true)
    w.unmount()
  })

  it('失敗の文と、管理者が終了した直後の案内を出す', async () => {
    state.error.value = '画面共有の許可が得られませんでした'
    state.endedByAdmin.value = true
    const w = await mountSuspended(SharePage)
    expect(byId(w, 'share-error').text()).toBe('画面共有の許可が得られませんでした')
    expect(byId(w, 'share-ended-by-admin').text()).toBe('システム管理者が画面共有を終了しました')
    w.unmount()
  })
})

describe('ScreenShareApp — 共有中', () => {
  it.each([
    [false, false, '接続中...'],
    [true, false, 'システム管理者を待っています'],
    [true, true, 'システム管理者が見ています'],
  ])('状態を出す (signaling=%s 相手=%s → %s)', async (connected, peer, label) => {
    state.isSharing.value = true
    state.isConnected.value = connected
    state.isPeerConnected.value = peer
    const w = await mountSuspended(SharePage)
    expect(byId(w, 'share-status').text()).toBe(label)
    expect(byId(w, 'share-start').exists()).toBe(false)
    w.unmount()
  })

  it('★ 管理者からの文字は最新を上に大きく出し、届くたびに音を鳴らす', async () => {
    state.isSharing.value = true
    const w = await mountSuspended(SharePage)
    expect(byId(w, 'share-texts').text()).toContain('まだありません')

    state.receivedTexts.value = [{ text: '1 通目', at: new Date(2026, 11, 10, 9, 5).getTime() }]
    await w.vm.$nextTick()
    expect(chime.play).toHaveBeenCalledTimes(1)
    state.receivedTexts.value = [...state.receivedTexts.value, { text: '2 通目', at: new Date(2026, 11, 10, 9, 6).getTime() }]
    await w.vm.$nextTick()
    expect(chime.play).toHaveBeenCalledTimes(2)

    const items = w.findAll('[data-testid="share-text"]')
    expect(items.map(i => i.text())).toEqual(['09:06 2 通目', '09:05 1 通目'])
    expect(items[0]!.classes()).toContain('text-xl')
    expect(items[1]!.classes()).not.toContain('text-xl')

    state.receivedTexts.value = []
    await w.vm.$nextTick()
    expect(chime.play).toHaveBeenCalledTimes(2)
    w.unmount()
  })

  it('マイクの切り替えと共有をやめるボタン', async () => {
    state.isSharing.value = true
    const w = await mountSuspended(SharePage)
    expect(byId(w, 'share-mute').text()).toBe('マイク: ON')
    await byId(w, 'share-mute').trigger('click')
    expect(toggleMuteMock).toHaveBeenCalledTimes(1)
    state.isMuted.value = true
    await w.vm.$nextTick()
    expect(byId(w, 'share-mute').text()).toBe('マイク: ミュート中')

    await byId(w, 'share-stop').trigger('click')
    expect(stopSharingMock).toHaveBeenCalledTimes(1)
    w.unmount()
  })

  it('管理者の声 (届いた音声) を audio に流す', async () => {
    const w = await mountSuspended(SharePage)
    const stream = new MediaStream()
    state.remoteStream.value = stream
    await w.vm.$nextTick()
    expect((w.find('audio').element as HTMLAudioElement & { srcObject: unknown }).srcObject).toBe(stream)
    w.unmount()
  })
})
