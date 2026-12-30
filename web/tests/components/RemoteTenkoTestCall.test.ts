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
const signalingToken = vi.hoisted(() => vi.fn(async (): Promise<string | null> => 'login.jwt'))
mockNuxtImport('useSignalingToken', () => () => ({ getSignalingToken: signalingToken }))
mockNuxtImport('useWebRtc', () => () => ({ ...rtc, ...rtcState }))

const api = vi.hoisted(() => ({ listCamHostKeys: vi.fn(), getTenkoOffices: vi.fn() }))
vi.mock('~/utils/api', () => ({ listCamHostKeys: api.listCamHostKeys, getTenkoOffices: api.getTenkoOffices }))

const HONSHA = { id: 'o-1', name: '本社営業所', company_name: '大石運輸倉庫', device_ids: ['alarm:aaaa', 'alarm:bbbb'] }
const NO_DEVICE = { id: 'o-2', name: '端末なし', company_name: null, device_ids: [] }
const NO_COMPANY = { id: 'o-3', name: '北九州', company_name: null, device_ids: ['alarm:cccc'] }

const streamUtil = vi.hoisted(() => ({ stop: vi.fn(), stream: { id: 'sample' } }))
const pageUpdate = vi.hoisted(() => ({ run: vi.fn() }))
const seatLogout = vi.hoisted(() => ({ run: vi.fn(), read: vi.fn(async (_id: string): Promise<{ manager: string, extensionVersion?: string | null }> => ({ manager: '運行 管理' })) }))
vi.mock('~/utils/seat-manager-logout', () => ({ runSeatManagerLogout: seatLogout.run, readSeatManager: seatLogout.read }))
const winLog = vi.hoisted(() => ({ run: vi.fn(), update: vi.fn() }))
vi.mock('~/utils/windows-log', () => ({ requestWindowsLogText: winLog.run, requestExtensionUpdateText: winLog.update }))
vi.mock('~/utils/page-update', () => ({ runPageUpdate: pageUpdate.run }))

vi.mock('~/utils/test-call-stream', () => ({
  seatTestRoomId: (seat: string, kind = 'remote') => `seat-test-${seat}_${kind === 'it' ? 'it' : ''}r`,
  createTestCallStream: () => ({ stream: streamUtil.stream, stop: streamUtil.stop }),
}))

// 運行管理者席の鍵 (`/api/cam-host-keys` の seats)。受け画面は `alarm-<指紋>` を名乗る
const SEAT = { device_id: 'alarm:0123456789abcdef', label: '本社の運行管理者席', dev: false }
const DEV_SEAT = { device_id: 'alarm:fedcba9876543210', label: 'tenko-honsha-IT', dev: true }
const UNNAMED = { device_id: 'alarm:1111111111111111', label: null, dev: false }

const find = (w: Awaited<ReturnType<typeof mountSuspended>>, id: string) => w.find(`[data-testid="${id}"]`)

async function mountReady() {
  const w = await mountSuspended(RemoteTenkoTestCall)
  await flushPromises()
  return w
}

async function startCall(w: Awaited<ReturnType<typeof mountSuspended>>, seat = 'alarm-0123456789abcdef') {
  await find(w, 'test-call-seat').setValue(seat)
  await find(w, 'test-call-start').trigger('click')
  await flushPromises()
}

beforeEach(() => {
  vi.clearAllMocks()
  api.listCamHostKeys.mockResolvedValue({ keys: [], seats: [SEAT, DEV_SEAT, UNNAMED] })
  api.getTenkoOffices.mockResolvedValue({ offices: [HONSHA, NO_DEVICE, NO_COMPANY] })
  rtc.connect.mockResolvedValue(undefined)
  rtc.startStreaming.mockResolvedValue(undefined)
  rtcState.isConnected.value = false
  rtcState.isPeerConnected.value = false
  vi.unstubAllGlobals()
})

describe('RemoteTenkoTestCall', () => {
  it('運行管理者席の鍵を、名前・開発用の印・鍵の ID つきで並べ、選ぶまで発信できない', async () => {
    const w = await mountReady()
    const options = find(w, 'test-call-seat').findAll('option')
    expect(options.map(o => o.text())).toEqual([
      '選んでください',
      '本社の運行管理者席 / ID alarm-0123456789abcdef',
      'tenko-honsha-IT / [開発用] / ID alarm-fedcba9876543210',
      '名前なし / ID alarm-1111111111111111',
    ])
    expect(options[2]!.attributes('value')).toBe('alarm-fedcba9876543210')
    expect(find(w, 'test-call-start').attributes('disabled')).toBeDefined()
  })

  it('★ 選んだ席を宛先にした部屋へ端末役で入り、見本の映像を送る。応答で状態が変わり、切ると抜ける', async () => {
    const w = await mountReady()
    await startCall(w)

    expect(rtc.connect).toHaveBeenCalledWith('ws://localhost:8787', 'seat-test-alarm-0123456789abcdef_r', 'room', 'login.jwt', undefined)
    expect(rtc.startStreaming).toHaveBeenCalledWith(streamUtil.stream)
    expect(w.text()).toContain('seat-test-alarm-0123456789abcdef_r')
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

  it('名前の無い鍵の席は「名前なし」で状態を出す', async () => {
    const w = await mountReady()
    await startCall(w, 'alarm-1111111111111111')
    rtcState.isConnected.value = true
    await flushPromises()
    expect(find(w, 'test-call-status').text()).toBe('名前なし に着信中 (応答待ち)')
  })

  it('★ ログインを覚えた PC をアカウントで出し、その PC を宛先に発信できる。「相手の画面を更新」は出さない', async () => {
    const DESK = { device_id: 'desk-0123456789abcdef', label: 'user@example.com (LINE WORKS)', dev: false, desk: true }
    api.listCamHostKeys.mockResolvedValue({ keys: [], seats: [SEAT, DESK] })
    const w = await mountReady()
    expect(find(w, 'test-call-seat').findAll('option').at(-1)!.text())
      .toBe('user@example.com (LINE WORKS) / ログインを覚えた PC / ID desk-0123456789abcdef')
    expect(find(w, 'test-call-page-update').exists()).toBe(true)
    await startCall(w, 'desk-0123456789abcdef')
    expect(rtc.connect.mock.calls[0]![1]).toBe('seat-test-desk-0123456789abcdef_r')
    expect(find(w, 'test-call-page-update').exists()).toBe(false)
    expect(find(w, 'test-call-windows-log').exists()).toBe(false)
    expect(find(w, 'test-call-extension-update').exists()).toBe(false)
    w.unmount()
  })

  it('seats の無い古い応答は候補なし', async () => {
    api.listCamHostKeys.mockResolvedValue({ keys: [] })
    const w = await mountReady()
    expect(find(w, 'test-call-seat').findAll('option')).toHaveLength(1)
  })

  it('★ 拠点カメラの営業所を選ぶと、その営業所の点呼端末 (先頭) を名乗って入る。端末の無い営業所は並べない', async () => {
    const w = await mountReady()
    expect(find(w, 'test-call-office').findAll('option').map(o => o.text())).toEqual(['出さない', '大石運輸倉庫 本社営業所', '北九州'])
    await find(w, 'test-call-office').setValue('o-1')
    await startCall(w)
    expect(rtc.connect).toHaveBeenCalledWith('ws://localhost:8787', 'seat-test-alarm-0123456789abcdef_r', 'room', 'login.jwt', 'alarm:aaaa')
  })

  it('営業所を読めなくても発信できる (拠点カメラの候補が無いだけ)', async () => {
    api.getTenkoOffices.mockRejectedValue(new Error('403'))
    const w = await mountReady()
    expect(find(w, 'test-call-office').findAll('option')).toHaveLength(1)
    expect(find(w, 'test-call-error').exists()).toBe(false)
  })

  it('★ 相手の画面を更新: 宛先の席へ命令を出し、問い合わせ中は押せず、返事を出す。席を選ぶまで押せない', async () => {
    let resolve!: (m: string) => void
    pageUpdate.run.mockReturnValue(new Promise<string>((r) => { resolve = r }))
    const w = await mountReady()
    expect(find(w, 'test-call-page-update').attributes('disabled')).toBeDefined()
    await find(w, 'test-call-seat').setValue('alarm-fedcba9876543210')
    await find(w, 'test-call-page-update').trigger('click')
    expect(pageUpdate.run).toHaveBeenCalledWith('alarm-fedcba9876543210', expect.any(Function))
    expect(find(w, 'test-call-page-update').attributes('disabled')).toBeDefined()
    expect(find(w, 'test-call-page-update-message').text()).toContain('相手の席に問い合わせています…')
    // 途中経過 (始めた・立ち上がり待ち) も出す
    pageUpdate.run.mock.calls[0]![1]('更新を始めました (v0.0.1 から)。新しい版で立ち上がるのを待っています…')
    await flushPromises()
    expect(find(w, 'test-call-page-update-message').text()).toContain('立ち上がるのを待っています')
    resolve('更新が終わりました (v0.0.2)')
    await flushPromises()
    expect(find(w, 'test-call-page-update-message').text()).toBe('更新が終わりました (v0.0.2)')
    expect(find(w, 'test-call-page-update').attributes('disabled')).toBeUndefined()
  })

  it('★ 相手の運行管理者をログアウト: 選んだ席へ命令を出し、返事を出す。席を選ぶまで押せず、席を替えたら結果を消す', async () => {
    let resolve!: (m: string) => void
    seatLogout.run.mockReturnValue(new Promise<string>((r) => { resolve = r }))
    const w = await mountReady()
    expect(find(w, 'test-call-logout-guide').text()).toContain('ログアウトできます')
    expect(find(w, 'test-call-logout').attributes('disabled')).toBeDefined()
    await find(w, 'test-call-seat').setValue('alarm-fedcba9876543210')
    await find(w, 'test-call-logout').trigger('click')
    expect(seatLogout.run).toHaveBeenCalledWith('alarm-fedcba9876543210')
    expect(find(w, 'test-call-logout').attributes('disabled')).toBeDefined()
    expect(find(w, 'test-call-logout-message').text()).toContain('問い合わせています')
    resolve('ログアウトしました')
    await flushPromises()
    expect(find(w, 'test-call-logout-message').text()).toBe('ログアウトしました')
    await find(w, 'test-call-seat').setValue('alarm-0123456789abcdef')
    expect(find(w, 'test-call-logout-message').exists()).toBe(false)
  })

  it('★ 席を選ぶと、いまの運行管理者を席に聞いて出す。待つ間に席を替えたら古い返事は捨て、ログアウトの後は聞き直す', async () => {
    const w = await mountReady()
    expect(find(w, 'test-call-seat-manager').exists()).toBe(false)
    let first!: (m: { manager: string }) => void
    seatLogout.read.mockReturnValueOnce(new Promise((r) => { first = r })).mockResolvedValueOnce({ manager: 'B さん' })
    await find(w, 'test-call-seat').setValue('alarm-fedcba9876543210')
    expect(find(w, 'test-call-seat-manager').text()).toBe('確認中...')
    await find(w, 'test-call-seat').setValue('alarm-0123456789abcdef')
    first({ manager: 'A さん' })
    await flushPromises()
    expect(find(w, 'test-call-seat-manager').text()).toBe('B さん')
    seatLogout.run.mockResolvedValue('ログアウトしました')
    seatLogout.read.mockResolvedValueOnce({ manager: 'なし (未登録)' })
    await find(w, 'test-call-logout').trigger('click')
    await flushPromises()
    expect(find(w, 'test-call-seat-manager').text()).toBe('なし (未登録)')
  })

  it('★ Windows のログを取る: 選んだ席へ期間つきで頼み、結果を出す。席を選ぶまで押せず、席を替えたら結果を消す', async () => {
    let resolve!: (m: string) => void
    winLog.run.mockReturnValue(new Promise<string>((r) => { resolve = r }))
    const w = await mountReady()
    expect(find(w, 'test-call-windows-log-take').attributes('disabled')).toBeDefined()
    await find(w, 'test-call-seat').setValue('alarm-fedcba9876543210')
    await find(w, 'test-call-windows-log-take').trigger('click')
    expect(winLog.run).toHaveBeenLastCalledWith('alarm-fedcba9876543210', '', 24)
    expect(find(w, 'test-call-windows-log-take').attributes('disabled')).toBeDefined()
    expect(find(w, 'test-call-windows-log-message').text()).toBe('相手の席に頼んでいます…')
    resolve('報告メールで送りました (Windows の記録 3 件)')
    await flushPromises()
    expect(find(w, 'test-call-windows-log-message').text()).toBe('報告メールで送りました (Windows の記録 3 件)')

    await find(w, 'test-call-windows-log-until').setValue('2026-01-02T00:30')
    await find(w, 'test-call-windows-log-hours').setValue('48')
    winLog.run.mockReturnValue(new Promise<string>((r) => { resolve = r }))
    await find(w, 'test-call-windows-log-take').trigger('click')
    expect(winLog.run).toHaveBeenLastCalledWith('alarm-fedcba9876543210', '2026-01-02T00:30', 48)
    // 待つ間に別の席を選んだら、前の席の結果は出さない
    await find(w, 'test-call-seat').setValue('alarm-0123456789abcdef')
    expect(find(w, 'test-call-windows-log-message').exists()).toBe(false)
    resolve('報告メールで送りました (Windows の記録 9 件)')
    await flushPromises()
    expect(find(w, 'test-call-windows-log-message').exists()).toBe(false)
    expect(find(w, 'test-call-windows-log-take').attributes('disabled')).toBeUndefined()
  })

  it('★ Windows のログの結果をコピーできる: 出ている文をそのまま入れ、2 秒だけ「コピーしました」。断られたらその旨。待つ間・席を替えた後は出さない', async () => {
    const writeText = vi.fn(async (_t: string) => {})
    vi.spyOn(navigator, 'clipboard', 'get').mockReturnValue({ writeText } as unknown as Clipboard)
    let resolve!: (m: string) => void
    winLog.run.mockImplementation(() => new Promise<string>((r) => { resolve = r }))
    const w = await mountReady()
    const copy = () => find(w, 'test-call-windows-log-copy')
    const failed = () => find(w, 'test-call-windows-log-copy-failed')
    await find(w, 'test-call-seat').setValue('alarm-fedcba9876543210')
    await find(w, 'test-call-windows-log-take').trigger('click')
    expect(copy().exists()).toBe(false)
    const MESSAGE = '12/30 12:20 に報告メールで送りました (Windows の記録 2 件)'
    resolve(MESSAGE)
    await flushPromises()

    vi.useFakeTimers()
    try {
      expect(copy().text()).toBe('コピー')
      await copy().trigger('click')
      await vi.advanceTimersByTimeAsync(0)
      expect(writeText).toHaveBeenCalledWith(MESSAGE)
      expect(copy().text()).toBe('コピーしました')
      await vi.advanceTimersByTimeAsync(1999)
      expect(copy().text()).toBe('コピーしました')
      await vi.advanceTimersByTimeAsync(1)
      expect(copy().text()).toBe('コピー')

      writeText.mockRejectedValueOnce(new Error('NotAllowedError'))
      await copy().trigger('click')
      await vi.advanceTimersByTimeAsync(0)
      expect(copy().text()).toBe('コピー')
      expect(failed().text()).toBe('コピーできませんでした')
      expect(find(w, 'test-call-windows-log-message').text()).toBe(MESSAGE)

      await find(w, 'test-call-seat').setValue('alarm-0123456789abcdef')
      expect([copy().exists(), failed().exists()]).toEqual([false, false])
      w.unmount()
    }
    finally {
      vi.useRealTimers()
      vi.restoreAllMocks()
    }
  })

  it('★ 拡張の版: 席を選ぶと出し、「確認し直す」で読み直す。分からなければその旨、返さない席では行を出さない。席を替えたら残さない', async () => {
    const version = () => find(w, 'test-call-extension-version')
    seatLogout.read.mockResolvedValueOnce({ manager: 'A', extensionVersion: '0.5.30' }).mockResolvedValueOnce({ manager: 'A', extensionVersion: '0.5.33' })
    const w = await mountReady()
    expect(find(w, 'test-call-extension-update').exists()).toBe(false)
    await find(w, 'test-call-seat').setValue('alarm-fedcba9876543210')
    await flushPromises()
    expect(version().text()).toBe('拡張の版: 0.5.30')
    await find(w, 'test-call-seat-manager-reload').trigger('click')
    await flushPromises()
    expect(version().text()).toBe('拡張の版: 0.5.33')
    let resolve!: (m: { manager: string, extensionVersion: null }) => void
    seatLogout.read.mockReturnValueOnce(new Promise((r) => { resolve = r }))
    await find(w, 'test-call-seat').setValue('alarm-0123456789abcdef')
    expect(version().exists()).toBe(false)
    resolve({ manager: 'B', extensionVersion: null })
    await flushPromises()
    expect(version().text()).toBe('拡張の版: 分かりません (拡張が無いか、返事がありません)')
    // 版を返さない古い画面 (既定の返事)
    await find(w, 'test-call-seat-manager-reload').trigger('click')
    await flushPromises()
    expect(version().exists()).toBe(false)
    expect(find(w, 'test-call-extension-update').exists()).toBe(true)
  })

  it('★ 拡張を更新: 選んだ席へ頼み、結果を出す。待つ間はログも取れず (逆も)、席を替えたら結果を出さない', async () => {
    const disabled = (id: string) => find(w, id).attributes('disabled') !== undefined
    let resolve!: (m: string) => void
    winLog.update.mockImplementation(() => new Promise<string>((r) => { resolve = r }))
    const w = await mountReady()
    await find(w, 'test-call-seat').setValue('alarm-fedcba9876543210')
    await find(w, 'test-call-extension-update').trigger('click')
    expect(winLog.update).toHaveBeenCalledWith('alarm-fedcba9876543210')
    expect(find(w, 'test-call-extension-update-message').text()).toBe('相手の席に頼んでいます…')
    expect([disabled('test-call-extension-update'), disabled('test-call-windows-log-take')]).toEqual([true, true])
    resolve('始めました')
    await flushPromises()
    expect(find(w, 'test-call-extension-update-message').text()).toBe('始めました')
    expect([disabled('test-call-extension-update'), disabled('test-call-windows-log-take')]).toEqual([false, false])

    await find(w, 'test-call-extension-update').trigger('click')
    await find(w, 'test-call-seat').setValue('alarm-0123456789abcdef')
    resolve('前の席の結果')
    await flushPromises()
    expect(find(w, 'test-call-extension-update-message').exists()).toBe(false)

    let logDone!: (m: string) => void
    winLog.run.mockReturnValue(new Promise<string>((r) => { logDone = r }))
    await find(w, 'test-call-windows-log-take').trigger('click')
    expect(disabled('test-call-extension-update')).toBe(true)
    logDone('送りました')
    await flushPromises()
    expect(disabled('test-call-extension-update')).toBe(false)
  })

  it('★ 着信の種類で IT点呼 を選ぶと、IT点呼 のテスト着信の部屋に入る', async () => {
    const w = await mountReady()
    await find(w, 'test-call-kind').find('input[value="it"]').setValue(true)
    await startCall(w)
    expect(rtc.connect.mock.calls[0]![1]).toBe('seat-test-alarm-0123456789abcdef_itr')
  })

  it('一覧を読めなければその旨を出す', async () => {
    api.listCamHostKeys.mockRejectedValue(new Error('403'))
    const w = await mountReady()
    expect(find(w, 'test-call-error').text()).toBe('運行管理者席の一覧を読めませんでした')
  })
})
