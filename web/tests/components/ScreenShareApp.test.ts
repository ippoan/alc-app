import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import SharePage from '~/components/ScreenShareApp.vue'
import type { ShareFileSend } from '~/utils/share-file'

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
  receivedImages: ref<{ src: string, at: number }[]>([]),
  remoteStream: ref<unknown>(null),
}
const fileState = { canSendFile: ref(false), fileSend: ref<ShareFileSend | null>(null), sendFile: vi.fn() }
const startSharingMock = vi.fn()
const stopSharingMock = vi.fn()
const toggleMuteMock = vi.fn()
// 管理者のリモートポインタの受け手 (onPointer に渡された関数)
const pointer = vi.hoisted(() => ({ listener: null as ((p: unknown) => void) | null, stop: vi.fn() }))
mockNuxtImport('useScreenShare', () => () => ({
  ...state,
  ...fileState,
  onPointer: (fn: (p: unknown) => void) => {
    pointer.listener = fn
    return pointer.stop
  },
  startSharing: startSharingMock,
  stopSharing: stopSharingMock,
  toggleMute: toggleMuteMock,
}))

const chime = vi.hoisted(() => ({ play: vi.fn() }))
vi.mock('~/utils/chime', () => ({ playChime: chime.play }))

// 端末の鍵の受け渡し (中継の iframe)。頼んだ相手と結果だけ差し替える
const key = vi.hoisted(() => ({ request: vi.fn(async (..._args: unknown[]): Promise<string | null> => 'device-jwt') }))
vi.mock('~/utils/share-app', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/share-app')>()),
  requestShareKey: key.request,
}))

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
  fileState.canSendFile.value = false
  fileState.fileSend.value = null
  state.isStarting.value = false
  state.error.value = null
  state.isPeerConnected.value = false
  state.isConnected.value = false
  state.isMuted.value = false
  state.endedByAdmin.value = false
  state.receivedTexts.value = []
  state.receivedImages.value = []
  state.remoteStream.value = null
  // 既定: 共有を始めると共有中になる
  startSharingMock.mockImplementation(async () => { state.isSharing.value = true })
  setDisplayMedia(true)
  key.request.mockImplementation(async () => 'device-jwt')
  // happy-dom の iframe は窓を持たないので、中継の iframe の窓を差し替える
  Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', { get: () => fakeFrameWindow, configurable: true })
})

afterEach(() => {
  delete (HTMLIFrameElement.prototype as { contentWindow?: unknown }).contentWindow
})

const fakeFrameWindow = { postMessage: vi.fn() } as unknown as Window

describe('ScreenShareApp — 共有を始める', () => {
  it('★ 中継の iframe (alc の /share-key.html) を開き、ボタンで端末の鍵を取ってからシステム管理者向けの共有を始める', async () => {
    const w = await mountSuspended(SharePage)
    expect(byId(w, 'share-unsupported').exists()).toBe(false)
    const frame = byId(w, 'share-key-frame')
    // テストのページは localhost なので alc のオリジンもそのまま (alc-share.localhost ↔ localhost の対応は share-app のテスト)
    expect(frame.attributes('src')).toBe(`${window.location.origin}/share-key.html`)

    await byId(w, 'share-start').trigger('click')
    await flushPromises()
    expect(key.request).toHaveBeenCalledWith(fakeFrameWindow, window.location.origin)
    expect(startSharingMock).toHaveBeenCalledWith(expect.any(String), 'sysadmin', 'device-jwt')
    expect(byId(w, 'share-key-missing').exists()).toBe(false)
    w.unmount()
  })

  it('★ 鍵が取れなければ共有を始めず、alc の画面を開くよう案内する。取れたら案内は消える', async () => {
    key.request.mockImplementation(async () => null)
    const w = await mountSuspended(SharePage)
    await byId(w, 'share-start').trigger('click')
    await flushPromises()
    expect(startSharingMock).not.toHaveBeenCalled()
    expect(byId(w, 'share-key-missing').text()).toContain('alc の画面')

    key.request.mockImplementation(async () => 'device-jwt')
    await byId(w, 'share-start').trigger('click')
    await flushPromises()
    expect(byId(w, 'share-key-missing').exists()).toBe(false)
    expect(startSharingMock).toHaveBeenCalledTimes(1)
    w.unmount()
  })

  it('鍵を頼んでいる途中は「準備しています」で押せず、2 回押しても頼みは 1 回', async () => {
    let resolve!: (t: string | null) => void
    key.request.mockImplementation(() => new Promise((r) => { resolve = r }))
    const w = await mountSuspended(SharePage)
    await byId(w, 'share-start').trigger('click')
    expect(byId(w, 'share-start').text()).toBe('準備しています...')
    expect(byId(w, 'share-start').attributes('disabled')).toBeDefined()
    // disabled を越えて呼ばれても 2 本目は頼まない
    ;(byId(w, 'share-start').element as HTMLButtonElement).disabled = false
    await byId(w, 'share-start').trigger('click')
    expect(key.request).toHaveBeenCalledTimes(1)
    resolve('device-jwt')
    await flushPromises()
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
    expect(items.map(i => i.find('div').text())).toEqual(['09:06', '09:05'])
    expect(items.map(i => i.text())).toEqual([expect.stringContaining('2 通目'), expect.stringContaining('1 通目')])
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

describe('ScreenShareApp — リモートポインタ', () => {
  it('★ 管理者のポインタを中継の iframe (alc のオリジン) に渡す。閉じたら受けるのをやめる', async () => {
    const w = await mountSuspended(SharePage)
    pointer.listener!({ t: 'move', x: 0.5, y: 0.25 })
    expect(fakeFrameWindow.postMessage).toHaveBeenCalledWith({ type: 'alc-share-pointer', pointer: { t: 'move', x: 0.5, y: 0.25 } }, window.location.origin)
    w.unmount()
    expect(pointer.stop).toHaveBeenCalled()
  })

  it('iframe の窓が無ければ渡さない', async () => {
    Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', { get: () => null, configurable: true })
    const w = await mountSuspended(SharePage)
    pointer.listener!({ t: 'hide' })
    expect(fakeFrameWindow.postMessage).not.toHaveBeenCalled()
    w.unmount()
  })
})

describe('ScreenShareApp — 中継の iframe が無いとき', () => {
  it('iframe の窓が無ければ (読み込み前など) 押しても何もしない', async () => {
    Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', { get: () => null, configurable: true })
    const w = await mountSuspended(SharePage)
    await byId(w, 'share-start').trigger('click')
    await flushPromises()
    expect(key.request).not.toHaveBeenCalled()
    expect(startSharingMock).not.toHaveBeenCalled()
    w.unmount()
  })
})

describe('ScreenShareApp — 届いた文字と画像', () => {
  it('★ 文字・画像が届くたびに音を鳴らす。消えたときは鳴らさない', async () => {
    state.isSharing.value = true
    const w = await mountSuspended(SharePage)
    state.receivedImages.value = [{ src: 'data:image/jpeg;base64,AAA', at: 1 }]
    await w.vm.$nextTick()
    expect(chime.play).toHaveBeenCalledTimes(1)
    state.receivedTexts.value = [{ text: 'こんにちは', at: 2 }]
    await w.vm.$nextTick()
    expect(chime.play).toHaveBeenCalledTimes(2)
    state.receivedTexts.value = []
    state.receivedImages.value = []
    await w.vm.$nextTick()
    expect(chime.play).toHaveBeenCalledTimes(2)
    w.unmount()
  })

  it('★ 文字と画像を届いた順に混ぜ、最新を上に大きく出す', async () => {
    state.isSharing.value = true
    state.receivedTexts.value = [{ text: '1 通目', at: new Date(2026, 11, 10, 9, 5).getTime() }]
    state.receivedImages.value = [{ src: 'data:image/jpeg;base64,AAA', at: new Date(2026, 11, 10, 9, 6).getTime() }]
    const w = await mountSuspended(SharePage)
    const items = w.findAll('[data-testid="share-image"], [data-testid="share-text"]')
    expect(items.map(i => i.attributes('data-testid'))).toEqual(['share-image', 'share-text'])
    const img = items[0]!.find('img')
    expect(img.attributes('src')).toBe('data:image/jpeg;base64,AAA')
    expect(img.classes()).toContain('max-h-[60vh]')
    expect(items[1]!.text()).toContain('1 通目')
    w.unmount()
  })

  it('同じ時刻に届いたものも 2 つとも出す (2 つ目の画像は小さく)', async () => {
    state.isSharing.value = true
    state.receivedTexts.value = [{ text: 'a', at: 5 }]
    state.receivedImages.value = [{ src: 'data:image/png;base64,B', at: 5 }]
    const w = await mountSuspended(SharePage)
    const items = w.findAll('[data-testid="share-image"], [data-testid="share-text"]')
    expect(items).toHaveLength(2)
    expect(items.map(i => i.attributes('data-testid'))).toEqual(['share-text', 'share-image'])
    expect(items[1]!.find('img').classes()).toContain('max-h-40')
    w.unmount()
  })
})

describe('ScreenShareApp — つなぎ方', () => {
  it('★ 共有していない間は図入りのつなぎ方を 4 段で出す', async () => {
    const w = await mountSuspended(SharePage)
    const steps = w.findAll('[data-testid="share-guide-step"]')
    expect(steps).toHaveLength(4)
    expect(steps.map(s => s.find('img').attributes('src'))).toEqual([
      '/share-guide/step1-alc.svg',
      '/share-guide/step2-button.svg',
      '/share-guide/step3-entire-screen.svg',
      '/share-guide/step4-share.svg',
    ])
    expect(steps[2]!.text()).toContain('画面全体')
    // 図の代わりの文 (読み上げ・読み込めないとき)
    expect(steps[3]!.find('img').attributes('alt')).toContain('共有')
    w.unmount()
  })

  it('★ つないだ後 (共有中) は出さない', async () => {
    state.isSharing.value = true
    const w = await mountSuspended(SharePage)
    expect(byId(w, 'share-guide').exists()).toBe(false)
    w.unmount()
  })

  it('画面共有を出せないブラウザでも出さない (案内だけ)', async () => {
    setDisplayMedia(false)
    const w = await mountSuspended(SharePage)
    await w.vm.$nextTick()
    expect(byId(w, 'share-guide').exists()).toBe(false)
    w.unmount()
  })
})

// システム管理者へファイルを送る
describe('ScreenShareApp — ファイルを送る', () => {
  const file = new File(['abc'], 'log.txt')
  async function pick(w: Awaited<ReturnType<typeof mountSuspended>>, files: File[]) {
    const input = w.find('[data-testid="share-file-input"]')
    Object.defineProperty(input.element, 'files', { value: files, configurable: true })
    const cleared = vi.fn()
    Object.defineProperty(input.element, 'value', { set: cleared, get: () => '', configurable: true })
    await input.trigger('change')
    expect(cleared).toHaveBeenCalledWith('')
  }

  it('★ 相手の口が届くまで押せず、届いたら選んだファイルを送る。選ぶたびに欄を空に戻す', async () => {
    state.isSharing.value = true
    const w = await mountSuspended(SharePage)
    const button = () => w.find('[data-testid="share-file-button"]')
    expect(button().attributes('disabled')).toBeDefined()
    expect(w.find('[data-testid="share-file-wait"]').text()).toContain('相手が画面を見始めると送れます')

    fileState.canSendFile.value = true
    await w.vm.$nextTick()
    expect(button().attributes('disabled')).toBeUndefined()
    expect(w.find('[data-testid="share-file-wait"]').exists()).toBe(false)
    const open = vi.spyOn(w.find('[data-testid="share-file-input"]').element as HTMLInputElement, 'click').mockImplementation(() => {})
    await button().trigger('click')
    expect(open).toHaveBeenCalledTimes(1)
    await pick(w, [])
    expect(fileState.sendFile).not.toHaveBeenCalled()
    await pick(w, [file])
    await pick(w, [file])
    expect(fileState.sendFile.mock.calls).toEqual([[file], [file]])
    w.unmount()
  })

  it('★ 名前・大きさ・進み具合と結果を出し、送っている間は押せない', async () => {
    state.isSharing.value = true
    fileState.canSendFile.value = true
    fileState.fileSend.value = { name: 'log.txt', size: 2048, percent: 40, status: 'sending' }
    const w = await mountSuspended(SharePage)
    const status = () => w.find('[data-testid="share-file-status"]').text()
    expect(status()).toContain('log.txt (2.0 KB)')
    expect(status()).toContain('40%')
    expect(w.find('[data-testid="share-file-button"]').attributes('disabled')).toBeDefined()
    fileState.fileSend.value = { name: 'log.txt', size: 2048, percent: 100, status: 'done' }
    await w.vm.$nextTick()
    expect(status()).toContain('届きました')
    expect(w.find('[data-testid="share-file-button"]').attributes('disabled')).toBeUndefined()
    w.unmount()
  })

  it('★ 届いた文字にコピーのボタンを出し、本文はそのまま。画像には出さない', async () => {
    state.isSharing.value = true
    state.receivedTexts.value = [{ text: ' a\nb ', at: 2 }]
    state.receivedImages.value = [{ src: 'data:image/png;base64,A', at: 1 }]
    const w = await mountSuspended(SharePage)
    expect(w.findAll('[data-testid="share-text-copy"]')).toHaveLength(1)
    expect(w.find('[data-testid="share-text-body"]').element.textContent).toBe(' a\nb ')
    w.unmount()
  })
})
