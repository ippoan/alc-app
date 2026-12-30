import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, readonly } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import ManagerAlarmBar from '~/components/ManagerAlarmBar.vue'

// --- composable のモック (呼び順を 1 本の配列に記録して mount/unmount の順序を検証する) ---

const calls: string[] = []

const alarmState = {
  isSupported: true,
  isConnected: ref(false),
  deviceState: ref<{ state: 'idle' | 'alarming' | 'muted'; cause: string } | null>(null),
}
const alarmMock = {
  connect: vi.fn((delay: number) => { calls.push(`connect(${delay})`) }),
  disconnect: vi.fn(async () => { calls.push('disconnect') }),
  requestPort: vi.fn(async () => { calls.push('requestPort') }),
}

const roomsState = {
  isWatching: ref(true),
  // 着信として数える部屋 (判定は useActiveRooms の側。バーは読むだけ)
  callingRooms: ref<string[]>([]),
}
const roomsMock = {
  start: vi.fn(() => { calls.push('start') }),
  stop: vi.fn(() => { calls.push('stop') }),
}

mockNuxtImport('useAlarmDevice', () => () => ({
  isSupported: alarmState.isSupported,
  isConnected: readonly(alarmState.isConnected),
  deviceState: readonly(alarmState.deviceState),
  ...alarmMock,
}))

// Vein Base (VoiceS3R の無い席で警告デバイスを兼ねる)。バーは繋がっているかを読むだけ
const veinState = { isConnected: ref(false) }
mockNuxtImport('useVeinSerial', () => () => ({
  isConnected: readonly(veinState.isConnected),
}))

mockNuxtImport('useActiveRooms', () => () => ({
  isWatching: readonly(roomsState.isWatching),
  callingRooms: readonly(roomsState.callingRooms),
  setJoined: vi.fn(),
  reload: vi.fn(),
  ...roomsMock,
}))

// この端末で警告デバイスを使うか (true / false / null = 未設定)。既定は true で既存ケースを保つ
const settingState = {
  enabled: ref<boolean | null>(true),
}
const setEnabledMock = vi.fn((v: boolean) => { settingState.enabled.value = v })

mockNuxtImport('useAlarmDeviceSetting', () => () => ({
  enabled: readonly(settingState.enabled),
  setEnabled: setEnabledMock,
}))

// 切断の猶予の残り秒 (数えるのは useAlarmWatch。バーは読むだけ)
const graceState = { remainingSeconds: ref<number | null>(null) }
mockNuxtImport('useSeatDisconnectGrace', () => () => ({
  remainingSeconds: readonly(graceState.remainingSeconds),
}))

// 席の警告 (いつ出すか・音は useAlarmWatch。ここは読んで出すだけ)
const warningState = { warning: ref<'device' | 'network' | null>(null), soundMuted: ref(false) }
const muteSound = vi.fn(() => { warningState.soundMuted.value = true })
mockNuxtImport('useSeatWarning', () => () => ({
  warning: warningState.warning,
  soundMuted: readonly(warningState.soundMuted),
  muteSound,
}))

describe('ManagerAlarmBar warning-only (席の機体が止まったときの赤い警告。Refs ippoan/alc-app#1324)', () => {
  beforeEach(() => {
    warningState.warning.value = null
    warningState.soundMuted.value = false
  })

  it('警告が無いあいだは何も出さない (バーも問いかけも出さない)', async () => {
    const wrapper = await mountSuspended(ManagerAlarmBar, { props: { warningOnly: true } })
    expect(wrapper.find('[data-testid="seat-warning"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="manager-alarm-bar"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="manager-alarm-ask"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('機体が応答しない: USB の挿し直しを案内し、「音を止める」を押しても表示は残る', async () => {
    const wrapper = await mountSuspended(ManagerAlarmBar, { props: { warningOnly: true } })
    warningState.warning.value = 'device'
    await wrapper.vm.$nextTick()
    expect(wrapper.get('[data-testid="seat-warning"]').text()).toContain('USB を抜いて、挿し直してください')

    await wrapper.get('[data-testid="seat-warning-mute"]').trigger('click')
    expect(muteSound).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="seat-warning-mute"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="seat-warning"]').exists()).toBe(true)

    warningState.warning.value = null
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="seat-warning"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('席の確認が通らない: 通信の確かめを案内し、USB の話はしない', async () => {
    warningState.warning.value = 'network'
    const wrapper = await mountSuspended(ManagerAlarmBar, { props: { warningOnly: true } })
    const text = wrapper.get('[data-testid="seat-warning"]').text()
    expect(text).toContain('インターネットにつながっているか')
    expect(text).not.toContain('USB')
    wrapper.unmount()
  })

  it('ふつうのバー (warning-only なし) には赤い警告を重ねて出さない', async () => {
    warningState.warning.value = 'device'
    const wrapper = await mountSuspended(ManagerAlarmBar)
    expect(wrapper.find('[data-testid="seat-warning"]').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('ManagerAlarmBar', () => {
  beforeEach(() => {
    graceState.remainingSeconds.value = null
    calls.length = 0
    vi.clearAllMocks()
    alarmState.isSupported = true
    alarmState.isConnected.value = false
    alarmState.deviceState.value = null
    veinState.isConnected.value = false
    roomsState.isWatching.value = true
    roomsState.callingRooms.value = []
    settingState.enabled.value = true
  })

  it('購読も接続も始めず止めもしない (見張りはトップ画面の useAlarmWatch の役目 = 二重に起動しない)', async () => {
    // まだ購読していない・未接続の状態から mount しても、バーは表示だけ
    roomsState.isWatching.value = false
    const wrapper = await mountSuspended(ManagerAlarmBar)
    expect(wrapper.find('[data-testid="manager-alarm-bar"]').exists()).toBe(true)
    expect(calls).toEqual([])

    // 設定 off に変わっても、切るのはバーではない
    settingState.enabled.value = false
    await wrapper.vm.$nextTick()
    expect(calls).toEqual([])

    wrapper.unmount()
    expect(calls).toEqual([])
  })

  it('Web Serial が無いブラウザでは何も描画せず、購読も heartbeat も立てない', async () => {
    alarmState.isSupported = false
    const wrapper = await mountSuspended(ManagerAlarmBar)

    expect(wrapper.find('[data-testid="manager-alarm-bar"]').exists()).toBe(false)
    expect(calls).toEqual([])

    wrapper.unmount()
    expect(calls).toEqual([])
  })

  it('「使わない」端末では何も描画せず、購読も heartbeat も立てない', async () => {
    settingState.enabled.value = false
    const wrapper = await mountSuspended(ManagerAlarmBar)

    expect(wrapper.find('[data-testid="manager-alarm-bar"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="manager-alarm-ask"]').exists()).toBe(false)
    expect(calls).toEqual([])

    wrapper.unmount()
    expect(calls).toEqual([])
  })

  it('未設定 (既存の端末) なら問いかけカードだけを出し、[つなぐ] で保存してバーに切り替わる', async () => {
    settingState.enabled.value = null
    roomsState.isWatching.value = false
    const wrapper = await mountSuspended(ManagerAlarmBar)

    expect(wrapper.find('[data-testid="manager-alarm-ask"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('この PC に警告デバイス (Atom VoiceS3R か Vein Base) をつなぎますか?')
    expect(wrapper.find('[data-testid="manager-alarm-bar"]').exists()).toBe(false)
    // 「使う」と決まるまで探索しない
    expect(calls).toEqual([])

    await wrapper.find('[data-testid="manager-alarm-ask-yes"]').trigger('click')
    expect(setEnabledMock).toHaveBeenCalledWith(true)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="manager-alarm-ask"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="manager-alarm-bar"]').exists()).toBe(true)
    // 探索を始めるのはバーではなく、設定の変化を見ている useAlarmWatch (トップ画面)
    expect(calls).toEqual([])

    wrapper.unmount()
    expect(calls).toEqual([])
  })

  it('未設定で [つながない] を選ぶと保存して非表示になり、unmount でも何も止めない', async () => {
    settingState.enabled.value = null
    const wrapper = await mountSuspended(ManagerAlarmBar)

    await wrapper.find('[data-testid="manager-alarm-ask-no"]').trigger('click')
    expect(setEnabledMock).toHaveBeenCalledWith(false)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="manager-alarm-ask"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="manager-alarm-bar"]').exists()).toBe(false)

    wrapper.unmount()
    expect(calls).toEqual([])
  })

  it('未接続のあいだは赤のアイコン + 赤枠 + 「接続されていません」、ボタンは「接続」', async () => {
    const wrapper = await mountSuspended(ManagerAlarmBar)
    expect(wrapper.text()).toContain('警告デバイス')
    expect(wrapper.text()).toContain('未接続')
    expect(wrapper.text()).toContain('警告デバイスが接続されていません')
    expect(wrapper.find('.bg-red-100').exists()).toBe(true)
    expect(wrapper.find('.animate-pulse').exists()).toBe(true)
    expect(wrapper.find('[data-testid="manager-alarm-bar"]').classes()).toContain('border-red-300')
    expect(wrapper.find('button').text()).toBe('接続')
    wrapper.unmount()
  })

  it('未接続の警告は signaling 未接続 / 着信より優先し、つながると消える', async () => {
    roomsState.isWatching.value = false
    roomsState.callingRooms.value = ['room-a']
    const wrapper = await mountSuspended(ManagerAlarmBar)
    expect(wrapper.text()).toContain('警告デバイスが接続されていません')
    expect(wrapper.text()).not.toContain('着信を受けられません')
    expect(wrapper.text()).not.toContain('着信あり')

    alarmState.isConnected.value = true
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).not.toContain('接続されていません')
    expect(wrapper.text()).toContain('着信を受けられません (signaling 未接続)')
    wrapper.unmount()
  })

  it('切断の猶予のあいだは残り秒を出し、秒が進むと表示も進む (今までの「接続されていません」も残す)', async () => {
    graceState.remainingSeconds.value = 120
    const wrapper = await mountSuspended(ManagerAlarmBar)
    const countdown = wrapper.find('[data-testid="alarm-disconnect-countdown"]')
    expect(countdown.exists()).toBe(true)
    expect(countdown.text()).toBe(
      '警告デバイスの接続が切れました。あと 120 秒で、この席では点呼の確認と判定ができなくなります。USB をつなぎ直してください',
    )
    expect(wrapper.text()).toContain('警告デバイスが接続されていません')
    expect(wrapper.find('button').text()).toBe('接続')

    graceState.remainingSeconds.value = 59
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="alarm-disconnect-countdown"]').text()).toContain('あと 59 秒で')
    wrapper.unmount()
  })

  it('切断の猶予の文言に「トークン」「鍵」「認証」「VoiceS3R」を入れない', async () => {
    graceState.remainingSeconds.value = 30
    const wrapper = await mountSuspended(ManagerAlarmBar)
    const text = wrapper.find('[data-testid="alarm-disconnect-countdown"]').text()
    for (const word of ['トークン', '鍵', '認証', 'VoiceS3R']) expect(text).not.toContain(word)
    wrapper.unmount()
  })

  it('猶予のあいだに繋がり直したら残り秒の行は消える (残り秒が残っていても、繋がっていれば出さない)', async () => {
    graceState.remainingSeconds.value = 80
    const wrapper = await mountSuspended(ManagerAlarmBar)
    expect(wrapper.find('[data-testid="alarm-disconnect-countdown"]').exists()).toBe(true)

    // 接続の方が先に変わる (残り秒を null に戻すのは見張りの側で、1 拍遅れる)
    alarmState.isConnected.value = true
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="alarm-disconnect-countdown"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('接続が切れました')

    graceState.remainingSeconds.value = null
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="alarm-disconnect-countdown"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('猶予が終わった (残り秒が null に戻った) 後と、一度も繋いでいない席は今までの表示だけ', async () => {
    const wrapper = await mountSuspended(ManagerAlarmBar)
    expect(wrapper.find('[data-testid="alarm-disconnect-countdown"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('警告デバイスが接続されていません')

    graceState.remainingSeconds.value = 1
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="alarm-disconnect-countdown"]').exists()).toBe(true)

    graceState.remainingSeconds.value = null
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="alarm-disconnect-countdown"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('警告デバイスが接続されていません')
    expect(wrapper.text()).not.toContain('接続が切れました')
    wrapper.unmount()
  })

  it('接続後は緑、鳴動中は赤 + 理由 + 赤枠、停止済みは黄 + 理由', async () => {
    alarmState.isConnected.value = true
    const wrapper = await mountSuspended(ManagerAlarmBar)
    expect(wrapper.text()).toContain('接続')
    expect(wrapper.find('.bg-green-100').exists()).toBe(true)
    // 平常は脈打たない
    expect(wrapper.find('.animate-pulse').exists()).toBe(false)
    // 接続済みならボタンは繋ぎ直し
    expect(wrapper.find('button').text()).toBe('接続し直す')

    alarmState.deviceState.value = { state: 'alarming', cause: 'silence' }
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('鳴動中 (無音)')
    expect(wrapper.find('.bg-red-100').exists()).toBe(true)
    expect(wrapper.find('.animate-pulse').exists()).toBe(true)
    // 鳴動中はカードごと赤く縁取る
    expect(wrapper.find('[data-testid="manager-alarm-bar"]').classes()).toContain('border-red-300')

    alarmState.deviceState.value = { state: 'muted', cause: 'call' }
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('停止済み (人が止めた・呼び出し)')
    expect(wrapper.find('.bg-amber-100').exists()).toBe(true)
    expect(wrapper.find('[data-testid="manager-alarm-bar"]').classes()).toContain('border-amber-200')

    // firmware が知らない cause を返しても、そのまま表示する
    alarmState.deviceState.value = { state: 'alarming', cause: 'ng:unknown' }
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('鳴動中 (ng:unknown)')
    wrapper.unmount()
  })

  it('★ 携帯への電話の着信は、点呼の着信と重なっても先に案内する', async () => {
    alarmState.isConnected.value = true
    roomsState.callingRooms.value = ['room-a', 'phone-a']
    const wrapper = await mountSuspended(ManagerAlarmBar)
    expect(wrapper.text()).toContain('携帯への電話の着信あり')
    wrapper.unmount()
  })

  it('着信として数える部屋が在れば「着信あり」+ amber の枠と脈打つアイコン (台数は出さない)', async () => {
    alarmState.isConnected.value = true
    roomsState.callingRooms.value = ['room-a', 'room-b']
    const wrapper = await mountSuspended(ManagerAlarmBar)
    // ★ 回帰: 遠隔点呼だけの着信の文言は今までと同じ
    expect(wrapper.text()).toContain('着信あり — 遠隔点呼に入ると止まります')
    expect(wrapper.text()).not.toContain('2')
    expect(wrapper.find('.bg-amber-100').exists()).toBe(true)
    expect(wrapper.find('.animate-pulse').exists()).toBe(true)
    expect(wrapper.find('[data-testid="manager-alarm-bar"]').classes()).toContain('border-amber-300')

    // 数える部屋が無くなれば (どれかに入った・対応を終えた) 平常の見張り文言と緑に戻る
    roomsState.callingRooms.value = []
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).not.toContain('着信あり')
    expect(wrapper.text()).toContain('運行管理者のブラウザを見張っています')
    expect(wrapper.find('.bg-green-100').exists()).toBe(true)
    expect(wrapper.find('[data-testid="manager-alarm-bar"]').classes()).not.toContain('border-amber-300')

    // デバイス側の鳴動 / 停止済みは着信より優先する
    alarmState.deviceState.value = { state: 'muted', cause: 'call' }
    roomsState.callingRooms.value = ['room-a']
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="manager-alarm-bar"]').classes()).toContain('border-amber-200')
    wrapper.unmount()
  })

  it('signaling 未接続なら着信の代わりに警告文を出す', async () => {
    alarmState.isConnected.value = true
    roomsState.isWatching.value = false
    roomsState.callingRooms.value = ['room-a']
    const wrapper = await mountSuspended(ManagerAlarmBar)
    expect(wrapper.text()).toContain('着信を受けられません (signaling 未接続)')
    expect(wrapper.text()).not.toContain('着信あり')
    wrapper.unmount()
  })

  // --- 着信の案内は部屋の種別で分ける (Refs ippoan/alc-app#387) ---

  it.each([
    ['遠隔点呼だけ', ['room-a'], '着信あり — 遠隔点呼に入ると止まります'],
    ['IT点呼 だけ', ['it-s1'], 'IT点呼の着信あり — 点呼受付の画面で応答し、判定を保存すると止まります'],
    ['両方', ['room-a', 'it-s1'], '遠隔点呼と IT点呼 の着信あり — それぞれの画面で応答すると止まります (IT点呼 は判定の保存まで)'],
    // 画面共有だけのときだけ画面共有の文。点呼の着信が混ざるときは点呼の文のまま (画面共有は足さない)
    ['画面共有だけ', ['screen-a'], '画面共有の着信があります。画面共有を開いて見ると止まります'],
    ['画面共有が複数', ['screen-a', 'screen-b'], '画面共有の着信があります。画面共有を開いて見ると止まります'],
    ['画面共有 + 遠隔点呼', ['screen-a', 'room-a'], '着信あり — 遠隔点呼に入ると止まります'],
    ['画面共有 + IT点呼', ['screen-a', 'it-s1'], 'IT点呼の着信あり — 点呼受付の画面で応答し、判定を保存すると止まります'],
    ['画面共有 + 両方', ['screen-a', 'room-a', 'it-s1'], '遠隔点呼と IT点呼 の着信あり — それぞれの画面で応答すると止まります (IT点呼 は判定の保存まで)'],
  ])('着信が %s のときの文言 (見た目は同じ amber)', async (_label, rooms, text) => {
    alarmState.isConnected.value = true
    roomsState.callingRooms.value = rooms
    const wrapper = await mountSuspended(ManagerAlarmBar)

    expect(wrapper.find('p.text-amber-700').text()).toBe(text)
    expect(wrapper.find('[data-testid="manager-alarm-bar"]').classes()).toContain('border-amber-300')
    wrapper.unmount()
  })

  it('★ 回帰: 着信が無ければ平常の見張り文言 (部屋 0 の席は今までと同じ)', async () => {
    alarmState.isConnected.value = true
    const wrapper = await mountSuspended(ManagerAlarmBar)

    expect(wrapper.text()).toContain('運行管理者のブラウザを見張っています (閉じると鳴ります)')
    expect(wrapper.text()).not.toContain('着信')
    expect(wrapper.find('.bg-green-100').exists()).toBe(true)
    wrapper.unmount()
  })

  it('VoiceS3R が無く Vein Base が繋がっていれば、Vein Base を警告デバイスとして「接続」と出す', async () => {
    veinState.isConnected.value = true
    const wrapper = await mountSuspended(ManagerAlarmBar)
    expect(wrapper.find('[data-testid="alarm-via-vein"]').text()).toBe('Vein Base')
    expect(wrapper.text()).not.toContain('接続されていません')
    expect(wrapper.text()).toContain('運行管理者のブラウザを見張っています')
    expect(wrapper.find('.bg-green-100').exists()).toBe(true)
    expect(wrapper.find('button').text()).toBe('接続し直す')
    wrapper.unmount()
  })

  it('VoiceS3R が繋がっていれば Vein Base の印は出さない (警告デバイスは VoiceS3R)', async () => {
    veinState.isConnected.value = true
    alarmState.isConnected.value = true
    const wrapper = await mountSuspended(ManagerAlarmBar)
    expect(wrapper.find('[data-testid="alarm-via-vein"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('接続')
    wrapper.unmount()
  })

  it('接続ボタンでポート許可を求める', async () => {
    const wrapper = await mountSuspended(ManagerAlarmBar)
    await wrapper.find('button').trigger('click')
    expect(alarmMock.requestPort).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })
})
