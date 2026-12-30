import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { ref } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import ScreenShareSender from '~/components/ScreenShareSender.vue'
import type { ShareFileSend } from '~/utils/share-file'

// 画面共有を始める浮きボタン。運行管理者が「画面共有を終了」を押して止まった直後だけ、
// その旨を出す (Refs ippoan/alc-app#387)。止める処理と時間は useScreenShare の側

const state = {
  isSharing: ref(false),
  receivedTexts: ref<{ text: string, at: number }[]>([]),
  receivedImages: ref<{ src: string, at: number }[]>([]),
  endedByAdmin: ref(false),
  error: ref<string | null>(null),
}
const fileState = { canSendFile: ref(false), fileSend: ref<ShareFileSend | null>(null), sendFile: vi.fn() }
const startSharingMock = vi.fn()
const pointer = vi.hoisted(() => ({ handler: null as ((p: unknown) => void) | null, stop: vi.fn() }))
const peerConnected = ref(false)
mockNuxtImport('useScreenShare', () => () => ({
  isSharing: state.isSharing,
  roomId: ref<string | null>(null),
  error: state.error,
  isPeerConnected: peerConnected,
  onPointer: (h: (p: unknown) => void) => {
    pointer.handler = h
    return pointer.stop
  },
  isConnected: ref(false),
  isMuted: ref(false),
  endedByAdmin: state.endedByAdmin,
  remoteStream: ref(null),
  receivedTexts: state.receivedTexts,
  receivedImages: state.receivedImages,
  ...fileState,
  startSharing: startSharingMock,
  stopSharing: vi.fn(),
  toggleMute: vi.fn(),
}))

const shareKey = vi.hoisted(() => ({ get: vi.fn(async (): Promise<string | null> => null), forward: vi.fn() }))
vi.mock('~/composables/useShareKeyResponder', () => ({ getShareKey: shareKey.get, forwardSharePointer: shareKey.forward }))

const kioskKey = { hasKioskCredential: ref(false), hasDeviceJwt: ref(false) }
mockNuxtImport('useDeviceToken', () => () => kioskKey)
const chime = vi.hoisted(() => ({ play: vi.fn() }))
vi.mock('~/utils/chime', () => ({ playChime: chime.play }))

// 「機体を使用中」の申告 (Refs ippoan/alc-app#425)。渡された source をそのまま取っておく
const declareDeviceBusyMock = vi.fn()
mockNuxtImport('useKioskScreen', () => () => ({ declareDeviceBusy: declareDeviceBusyMock }))

const notice = (w: Awaited<ReturnType<typeof mountSuspended>>) => w.find('[data-testid="screen-share-ended-by-admin"]')

beforeEach(() => {
  vi.clearAllMocks()
  state.isSharing.value = false
  fileState.canSendFile.value = false
  fileState.fileSend.value = null
  state.receivedTexts.value = []
  state.receivedImages.value = []
  state.endedByAdmin.value = false
  state.error.value = null
  peerConnected.value = false
  pointer.handler = null
  shareKey.get.mockImplementation(async () => null)
})

describe('ScreenShareSender — 運行管理者が終了したとき', () => {
  it('ふだんは出ない', async () => {
    const w = await mountSuspended(ScreenShareSender)
    expect(notice(w).exists()).toBe(false)
    expect(w.text()).toContain('画面共有')
    w.unmount()
  })

  it('★ 運行管理者の終了で止まった直後は「管理者が画面共有を終了しました」を出し、消えたら元に戻る', async () => {
    const w = await mountSuspended(ScreenShareSender)

    state.endedByAdmin.value = true
    await w.vm.$nextTick()
    expect(notice(w).text()).toBe('管理者が画面共有を終了しました')
    // 共有を始めるボタンは出たまま (もう一度始められる)
    await w.findAll('button').find(b => b.text() === '画面共有')!.trigger('click')
    expect(startSharingMock).toHaveBeenCalledTimes(1)

    state.endedByAdmin.value = false
    await w.vm.$nextTick()
    expect(notice(w).exists()).toBe(false)
    w.unmount()
  })

  it('共有中のパネルには出さない', async () => {
    state.isSharing.value = true
    state.endedByAdmin.value = true
    const w = await mountSuspended(ScreenShareSender)
    expect(notice(w).exists()).toBe(false)
    w.unmount()
  })
})

describe('ScreenShareSender — 画面共有の最中は端末の更新を始めさせない (Refs ippoan/alc-app#425)', () => {
  it('★ 共有している間だけ「機体を使用中」を申告する (申告は 1 つ)', async () => {
    const w = await mountSuspended(ScreenShareSender)
    expect(declareDeviceBusyMock).toHaveBeenCalledTimes(1)
    const source = declareDeviceBusyMock.mock.calls[0]![0] as () => boolean
    expect(source()).toBe(false)
    state.isSharing.value = true
    expect(source()).toBe(true)
    state.isSharing.value = false
    expect(source()).toBe(false)
    w.unmount()
  })
})

// 見ている管理者が打った文字を、共有中のパネルに出す
describe('ScreenShareSender — 管理者からのメッセージ', () => {
  const box = (w: Awaited<ReturnType<typeof mountSuspended>>) => w.find('[data-testid="screen-share-received-texts"]')

  it('★ 届くまでは出さず、届いたら時刻付きで古い順に並べ、届くたびに音を鳴らす', async () => {
    state.isSharing.value = true
    const w = await mountSuspended(ScreenShareSender)
    expect(box(w).exists()).toBe(false)

    state.receivedTexts.value = [{ text: '1 通目', at: new Date(2026, 11, 10, 9, 5).getTime() }]
    await w.vm.$nextTick()
    expect(box(w).text()).toContain('管理者からのメッセージ')
    expect(box(w).text()).toContain('09:05')
    expect(chime.play).toHaveBeenCalledTimes(1)

    state.receivedTexts.value = [...state.receivedTexts.value, { text: '2 通目', at: Date.now() }]
    await w.vm.$nextTick()
    expect(box(w).text().indexOf('1 通目')).toBeLessThan(box(w).text().indexOf('2 通目'))
    expect(chime.play).toHaveBeenCalledTimes(2)

    // 共有をやめて空になったときは鳴らさない
    state.receivedTexts.value = []
    await w.vm.$nextTick()
    expect(chime.play).toHaveBeenCalledTimes(2)
    w.unmount()
  })
})

describe('ScreenShareSender — 管理者からの画像', () => {
  it('★ 届いた画像もパネルに出し、届いたら音を鳴らす', async () => {
    state.isSharing.value = true
    const w = await mountSuspended(ScreenShareSender)
    state.receivedImages.value = [{ src: 'data:image/jpeg;base64,AAA', at: 1 }]
    await w.vm.$nextTick()
    expect(w.find('[data-testid="screen-share-received-texts"]').exists()).toBe(true)
    expect(w.find('[data-testid="screen-share-received-image"]').attributes('src')).toBe('data:image/jpeg;base64,AAA')
    expect(chime.play).toHaveBeenCalledTimes(1)
    w.unmount()
  })
})

// alc の全画面の右下 (app.vue) に置く、システム管理者に見せる版
describe('ScreenShareSender to="sysadmin" — 全画面の右下の「画面共有 システム管理者」', () => {
  const mountSys = () => mountSuspended(ScreenShareSender, { props: { to: 'sysadmin' } })
  const startButton = (w: Awaited<ReturnType<typeof mountSuspended>>) => w.find('[data-testid="screen-share-sysadmin-start"]')

  it('★ 押すとこの PC の端末の鍵を取り、鍵を付けてシステム管理者向けの共有を始める', async () => {
    let resolveKey: (v: string | null) => void = () => {}
    shareKey.get.mockImplementation(() => new Promise(r => { resolveKey = r }))
    const w = await mountSys()
    expect(startButton(w).text()).toBe('画面共有 システム管理者')
    await startButton(w).trigger('click')
    expect(startButton(w).text()).toBe('準備しています...')
    // 鍵を取っている間にもう一度押しても 1 回だけ
    await startButton(w).trigger('click')
    expect(shareKey.get).toHaveBeenCalledTimes(1)
    resolveKey('seat-jwt')
    await flushPromises()
    expect(startSharingMock).toHaveBeenCalledWith(expect.any(String), 'sysadmin', 'seat-jwt')
    expect(w.find('[data-testid="screen-share-key-missing"]').exists()).toBe(false)
    w.unmount()
  })

  it('★ 鍵が取れなければ始めず、端末として登録されていないと出す', async () => {
    const w = await mountSys()
    await startButton(w).trigger('click')
    await flushPromises()
    expect(startSharingMock).not.toHaveBeenCalled()
    expect(w.find('[data-testid="screen-share-key-missing"]').text()).toContain('この端末は登録されていない')
    w.unmount()
  })

  it('★ 鍵が取れない案内は数秒で消える。押し直したら数え直す', async () => {
    vi.useFakeTimers()
    try {
      const w = await mountSys()
      const shown = () => w.find('[data-testid="screen-share-key-missing"]').exists()
      const press = async () => {
        await startButton(w).trigger('click')
        await flushPromises()
      }
      await press()
      await vi.advanceTimersByTimeAsync(4000)
      await press()
      await vi.advanceTimersByTimeAsync(4000)
      expect(shown()).toBe(true)
      await vi.advanceTimersByTimeAsync(2000)
      expect(shown()).toBe(false)
      w.unmount()
    }
    finally { vi.useRealTimers() }
  })

  it('★ 携帯のアプリでは、端末の鍵が無ければボタンごと出さない。登録した端末では出す (Refs ippoan/alc-app#1228)', async () => {
    vi.stubGlobal('Android', { getAndroidId: () => 'test' })
    try {
      const w = await mountSys()
      expect(startButton(w).exists()).toBe(false)
      kioskKey.hasKioskCredential.value = true
      await w.vm.$nextTick()
      expect(startButton(w).exists()).toBe(true)
      kioskKey.hasKioskCredential.value = false
      kioskKey.hasDeviceJwt.value = true
      await w.vm.$nextTick()
      expect(startButton(w).exists()).toBe(true)
      kioskKey.hasDeviceJwt.value = false
      w.unmount()
      // 運行管理者に見せる方は今までどおり
      const manager = await mountSuspended(ScreenShareSender)
      expect(manager.find('button[aria-label="画面共有"]').exists()).toBe(true)
      manager.unmount()
    }
    finally {
      kioskKey.hasKioskCredential.value = kioskKey.hasDeviceJwt.value = false
      vi.unstubAllGlobals()
    }
  })

  it('★ 携帯の幅では絵だけにし、名前は aria-label に残す', async () => {
    const w = await mountSys()
    expect(startButton(w).attributes('aria-label')).toBe('画面共有 システム管理者')
    expect(startButton(w).find('span').classes()).toEqual(['hidden', 'sm:inline'])
    w.unmount()
  })

  it('★ 管理者のマウスを拡張への道に流し、外したら受けるのをやめる', async () => {
    const w = await mountSys()
    pointer.handler!({ t: 'click', x: 0.1, y: 0.2 })
    expect(shareKey.forward).toHaveBeenCalledWith({ t: 'click', x: 0.1, y: 0.2 })
    w.unmount()
    expect(pointer.stop).toHaveBeenCalledTimes(1)
  })

  it('共有中・終了の表示は「システム管理者」と書く', async () => {
    state.isSharing.value = true
    peerConnected.value = true
    const w = await mountSys()
    expect(w.text()).toContain('システム管理者が視聴中')
    state.isSharing.value = false
    state.endedByAdmin.value = true
    await w.vm.$nextTick()
    expect(w.find('[data-testid="screen-share-ended-by-admin"]').text()).toBe('システム管理者が画面共有を終了しました')
    w.unmount()
  })

  it('運行管理者向け (既定) はマウスを受けず、視聴中は「管理者が視聴中」', async () => {
    state.isSharing.value = true
    peerConnected.value = true
    const w = await mountSuspended(ScreenShareSender)
    expect(pointer.handler).toBeNull()
    expect(w.text()).toContain('管理者が視聴中')
    expect(w.text()).not.toContain('システム管理者')
    w.unmount()
  })
})

// システム管理者へファイルを送る
describe('ScreenShareSender to="sysadmin" — ファイルを送る', () => {
  const file = new File(['abc'], 'log.txt')
  async function pick(w: Awaited<ReturnType<typeof mountSuspended>>, files: File[]) {
    const input = w.find('[data-testid="screen-share-file-input"]')
    Object.defineProperty(input.element, 'files', { value: files, configurable: true })
    const cleared = vi.fn()
    Object.defineProperty(input.element, 'value', { set: cleared, get: () => '', configurable: true })
    await input.trigger('change')
    expect(cleared).toHaveBeenCalledWith('')
  }

  it('★ 相手の口が届くまで押せず、届いたら選んだファイルを送る。選ぶたびに欄を空に戻す', async () => {
    state.isSharing.value = true
    const w = await mountSuspended(ScreenShareSender, { props: { to: 'sysadmin' } })
    const button = () => w.find('[data-testid="screen-share-file-button"]')
    expect(button().attributes('disabled')).toBeDefined()
    expect(w.find('[data-testid="screen-share-file-wait"]').text()).toContain('相手が画面を見始めると送れます')

    fileState.canSendFile.value = true
    await w.vm.$nextTick()
    expect(button().attributes('disabled')).toBeUndefined()
    expect(w.find('[data-testid="screen-share-file-wait"]').exists()).toBe(false)
    const open = vi.spyOn(w.find('[data-testid="screen-share-file-input"]').element as HTMLInputElement, 'click').mockImplementation(() => {})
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
    const w = await mountSuspended(ScreenShareSender, { props: { to: 'sysadmin' } })
    const status = () => w.find('[data-testid="screen-share-file-status"]').text()
    expect(status()).toContain('log.txt (2.0 KB)')
    expect(status()).toContain('40%')
    expect(w.find('[data-testid="screen-share-file-button"]').attributes('disabled')).toBeDefined()
    fileState.fileSend.value = { name: 'log.txt', size: 2048, percent: 100, status: 'done' }
    await w.vm.$nextTick()
    expect(status()).toContain('届きました')
    expect(w.find('[data-testid="screen-share-file-button"]').attributes('disabled')).toBeUndefined()
    w.unmount()
  })

  it('★ 運行管理者向けの共有には出さない', async () => {
    state.isSharing.value = true
    fileState.canSendFile.value = true
    const w = await mountSuspended(ScreenShareSender)
    expect(w.find('[data-testid="screen-share-file"]').exists()).toBe(false)
    w.unmount()
  })

  it('★ 届いた文字の本文だけをコピーできる (時刻は入らない)', async () => {
    state.isSharing.value = true
    const w = await mountSuspended(ScreenShareSender)
    state.receivedTexts.value = [{ text: ' a\nb ', at: 1 }]
    await w.vm.$nextTick()
    expect(w.find('[data-testid="share-text-body"]').element.textContent).toBe(' a\nb ')
    expect(w.find('[data-testid="share-text-copy"]').exists()).toBe(true)
    w.unmount()
  })
})
