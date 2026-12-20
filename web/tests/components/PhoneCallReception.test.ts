import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { computed, nextTick, ref, shallowRef } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import PhoneCallReception from '~/components/PhoneCallReception.vue'
import { PHONE_TEXT_CALLER, PHONE_TEXT_HANGUP } from '~/composables/usePhoneBridgeRelay'

const h = vi.hoisted(() => ({ rooms: null as any, alarm: null as any, bridge: null as any, local: null as any, ringing: null as any, rtc: null as any }))
mockNuxtImport('useActiveRooms', () => () => h.rooms)
mockNuxtImport('useAlarmDevice', () => () => h.alarm)
mockNuxtImport('usePhoneBridgeSerial', () => () => h.bridge)
mockNuxtImport('usePhoneBridgeStatus', () => () => ({ roomId: h.local, bridge: h.ringing }))
mockNuxtImport('useWebRtc', () => () => h.rtc)

describe('PhoneCallReception', () => {
  let w: Awaited<ReturnType<typeof mountSuspended>>
  const track = { stop: vi.fn() }
  const getUserMedia = vi.fn()
  const flush = async () => { for (let i = 0; i < 5; i++) { await nextTick(); await Promise.resolve() } }
  const find = (id: string) => w.find(`[data-testid="${id}"]`)

  beforeEach(() => {
    vi.clearAllMocks()
    const activeRooms = ref<string[]>(['it-1', 'phone-a', 'session-2'])
    h.rooms = { activeRooms, callingRooms: computed(() => activeRooms.value), start: vi.fn(), stop: vi.fn(), setJoined: vi.fn() }
    h.alarm = { buttonPressCount: ref(0) }
    h.bridge = { hangup: vi.fn() }
    h.ringing = ref(null)
    h.local = ref(null)
    const rtc = h.rtc = {
      isPeerConnected: ref(false),
      isChatOpen: ref(false),
      remoteStream: shallowRef(null),
      receivedTexts: ref<unknown[]>([]),
      error: ref<string | null>(null),
      connect: vi.fn(async () => {}),
      startStreaming: vi.fn(async () => {}),
      sendText: vi.fn(() => rtc.isChatOpen.value),
      disconnect: vi.fn(() => { rtc.isPeerConnected.value = rtc.isChatOpen.value = false }),
    }
    getUserMedia.mockResolvedValue({ getTracks: () => [track] })
    vi.stubGlobal('navigator', { ...navigator, mediaDevices: { getUserMedia } })
  })
  afterEach(() => {
    w.unmount()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  async function mount(props = {}) { w = await mountSuspended(PhoneCallReception, { props }) }
  async function answer() {
    await find('phone-call-answer').trigger('click')
    await flush()
  }
  async function talk() {
    await answer()
    h.rtc.isPeerConnected.value = h.rtc.isChatOpen.value = true
    await flush()
  }

  it('★ 電話の着信だけを並べ、無ければ何も出さない', async () => {
    await mount()
    expect(w.findAll('[data-testid="phone-call-row"]')).toHaveLength(1)
    h.rooms.activeRooms.value = ['it-1']
    await flush()
    expect(find('phone-call').exists()).toBe(false)
  })

  it('★ 「電話に出る」でマイクだけを開いて部屋に入り、つながったら番号を出す', async () => {
    await mount()
    await answer()
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true, video: false })
    expect(h.rtc.connect.mock.calls[0][0]).toMatch(/^ws/)
    expect(h.rtc.connect.mock.calls[0][1]).toBe('phone-a')
    expect(h.rtc.startStreaming).toHaveBeenCalled()
    expect(h.rooms.setJoined).toHaveBeenLastCalledWith('phone-a')
    expect(find('phone-call-state').text()).toContain('つないでいます')
    expect(w.emitted('busy')!.at(-1)).toEqual([true])
    h.rtc.isChatOpen.value = true
    h.rtc.receivedTexts.value = [{ text: `${PHONE_TEXT_CALLER}0312345678`, at: 0 }]
    await flush()
    expect(find('phone-call-state').text()).toContain('通話中')
    expect(find('phone-call-caller').text()).toBe('0312345678')
  })

  it('★ 通話中の「切る」は合図を送り、携帯の側が閉じるのを待つ (上限 3 秒)', async () => {
    await mount()
    await talk()
    await find('phone-call-hangup').trigger('click')
    expect(h.rtc.sendText).toHaveBeenCalledWith(PHONE_TEXT_HANGUP)
    expect(find('phone-call-state').text()).toContain('切っています')
    h.rtc.isPeerConnected.value = false
    await flush()
    expect(find('phone-call-message').text()).toBe('通話が終わりました')
    expect(track.stop).toHaveBeenCalled()
    expect(h.rooms.setJoined).toHaveBeenLastCalledWith(null)

    await talk()
    vi.useFakeTimers()
    await find('phone-call-hangup').trigger('click')
    h.rtc.disconnect.mockClear()
    vi.advanceTimersByTime(3000)
    expect(h.rtc.disconnect).toHaveBeenCalled()
  })

  it('つながる前の「切る」は抜けるだけ (着信は残る)', async () => {
    await mount()
    await answer()
    await find('phone-call-hangup').trigger('click')
    expect(find('phone-call-row').exists()).toBe(true)
    expect(w.emitted('busy')!.at(-1)).toEqual([false])
  })

  it('★ ほかの席が先に出た・つなげない・マイクが使えないときは理由を出して戻る', async () => {
    await mount()
    await answer()
    h.rtc.error.value = 'シグナリングサーバー接続エラー'
    await flush()
    expect(find('phone-call-message').text()).toContain('ほかの席')
    h.rtc.error.value = null
    h.rtc.connect.mockRejectedValueOnce(new Error('token'))
    await answer()
    expect(find('phone-call-message').text()).toBe('電話につなげませんでした')
    getUserMedia.mockRejectedValueOnce(new Error('NotAllowedError'))
    await answer()
    expect(find('phone-call-message').text()).toContain('マイクを使えない')
  })

  it('★ 点呼の通話中・確認中は出られない', async () => {
    await mount({ blocked: true })
    expect(find('phone-call-answer').attributes('disabled')).toBeDefined()
    h.rooms.activeRooms.value = ['phone-a']
    h.alarm.buttonPressCount.value++
    await flush()
    expect(getUserMedia).not.toHaveBeenCalled()
  })

  it('★ 警告デバイスのボタンで出られる。IT点呼 の着信もあるときはボタンをそちらに譲る', async () => {
    await mount()
    h.alarm.buttonPressCount.value++
    await flush()
    expect(h.rtc.connect).not.toHaveBeenCalled()
    h.rooms.activeRooms.value = ['phone-a']
    h.alarm.buttonPressCount.value++
    await flush()
    expect(h.rtc.connect).toHaveBeenCalledTimes(1)
  })

  it('★ 番号と「拒否」は、携帯をつないだ PC の着信にだけ出す', async () => {
    h.ringing.value = { key: 7, callerId: '0312345678', callState: 'ringing' }
    await mount()
    expect(find('phone-call-reject').exists()).toBe(false)
    expect(w.text()).not.toContain('0312345678')
    h.local.value = 'phone-a'
    await flush()
    expect(w.text()).toContain('0312345678')
    await find('phone-call-reject').trigger('click')
    expect(h.bridge.hangup).toHaveBeenCalledWith(7)
  })

  it('マイクを待つあいだに画面が消えたら、開いたマイクを閉じる', async () => {
    let give!: (s: unknown) => void
    getUserMedia.mockReturnValueOnce(new Promise((r) => { give = r }))
    await mount()
    await answer()
    w.unmount()
    give({ getTracks: () => [track] })
    await flush()
    expect(track.stop).toHaveBeenCalled()
    expect(h.rtc.connect).not.toHaveBeenCalled()
    expect(h.rooms.stop).toHaveBeenCalledTimes(1)
  })
})
