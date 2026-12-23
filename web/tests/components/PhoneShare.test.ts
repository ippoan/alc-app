import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { ref } from 'vue'
import PhoneShare from '~/components/PhoneShare.vue'
import CompanyPhones from '~/components/CompanyPhones.vue'
import { PHONE_WIFI_KEY } from '~/utils/phone-share'

// 右下の「スマホの画面を共有」: 説明ページ → つなぐ → 手順のボタン・記録・スクショ
const m = vi.hoisted(() => ({
  can: vi.fn(), list: vi.fn(), events: vi.fn(),
  share: {} as Record<string, any>,
}))
const veinState = vi.hoisted(() => ({ connected: null as any }))
vi.mock('~/composables/useVeinSerial', async o => ({ ...await o<object>(), useVeinSerial: () => ({ isConnected: veinState.connected }) }))
vi.mock('~/utils/device-screenshot', async o => ({ ...await o<object>(), canSendScreenshot: m.can }))
vi.mock('~/utils/api', async o => ({ ...await o<object>(), listCompanyPhones: m.list, listCompanyPhoneEvents: m.events }))
const cast = vi.hoisted(() => ({ key: vi.fn(), device: vi.fn(), value: {} as Record<string, any>, pointer: null as null | ((p: any) => void) }))
const temp = vi.hoisted(() => ({ until: null as any, value: null as string | null }))
vi.mock('~/composables/useShareKeyResponder', async o => ({ ...await o<object>(), getShareKey: cast.device }))
vi.mock('~/composables/usePhoneShareKey', () => ({ usePhoneShareKey: () => ({ current: () => temp.value, obtain: cast.key, until: temp.until }) }))
vi.mock('~/composables/useScreenShare', () => ({ useScreenShare: () => cast.value }))
vi.mock('~/composables/usePhoneShare', () => ({ usePhoneShare: () => m.share }))

const phone = { id: 'p1', phone_number: null, model: 'SHV43', os_version: '10', build: 'b', manager_version: '10.6.0.6', redirect_set: true, wifi_connected: true, first_connected_at: '2026-12-23T03:00:00Z', last_connected_at: '2026-12-23T03:00:00Z' }
const event = { id: 'e1', kind: 'manager_updated', before_value: '9', after_value: '10', detail: null, created_at: '2026-12-23T03:00:00Z' }
const $ = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
async function press(id: string) {
  $(id)!.click()
  await flushPromises()
}
async function type(id: string, value: string) {
  const el = $(id) as HTMLInputElement
  el.value = value
  el.dispatchEvent(new Event('input'))
  await flushPromises()
}

beforeEach(() => {
  vi.clearAllMocks()
  document.body.innerHTML = ''
  localStorage.removeItem(PHONE_WIFI_KEY)
  m.can.mockReturnValue(true)
  cast.device.mockReset().mockResolvedValue('device')
  temp.value = null
  temp.until = ref(0)
  veinState.connected = ref(false)
  cast.key.mockReset().mockImplementation(async () => {
    temp.value = 'key'
    temp.until.value = Date.now() + 3600_000
    return 'key'
  })
  Object.assign(cast.value, {
    isSharing: ref(false), isStarting: ref(false), isConnected: ref(true), isPeerConnected: ref(false), endedByAdmin: ref(false), error: ref(null), remoteStream: ref(null), isChatOpen: ref(false), sendPhoneInfo: vi.fn(),
    startSharing: vi.fn(async () => { cast.value.isSharing.value = true }), stopSharing: vi.fn(),
    onPointer: (fn: (p: any) => void) => { cast.pointer = fn; return () => {} },
  })
  HTMLCanvasElement.prototype.captureStream = vi.fn(() => 'phone-stream' as unknown as MediaStream)
  Object.assign(m.share, {
    phase: ref('idle'), error: ref(''), model: ref('SHV43'), status: ref(null), lastTap: ref(''), phoneLog: ref(''),
    record: ref(phone), events: ref([event]), recordError: ref(''),
    ...Object.fromEntries(['touchAt', 'scrollAt', 'start', 'finish', 'touch', 'key', 'wake', 'typeText', 'openWifiScanner', 'refreshStatus', 'setPhoneNumber'].map(k => [k, vi.fn()])),
    stop: vi.fn().mockResolvedValue(undefined), openStep: vi.fn().mockResolvedValue('同期できました (日時)'),
    addMemo: vi.fn().mockResolvedValue(true), screenshot: vi.fn().mockResolvedValue(null),
  })
})

async function opened(phase = 'live') {
  const w = await mountSuspended(PhoneShare, { attachTo: document.body })
  await press('phone-share-open')
  m.share.phase.value = phase
  await flushPromises()
  return w
}

describe('PhoneShare', () => {
  it('開発用の端末は管理者を待たずに進め、「携帯につなぐ」でつなぐ', async () => {
    await opened('idle')
    expect($('phone-share-start')).toBeNull()
    await press('phone-share-skip')
    await press('phone-share-start')
    expect(m.share.start).toHaveBeenCalledOnce()
    await press('phone-share-close')
    expect($('phone-share')).toBeNull()
  })

  it('★ ボタンを押すと管理者の一覧に出て、管理者が開いてから鍵を受け取る。それまで機体を抜かせない', async () => {
    m.can.mockReturnValue(false)
    veinState.connected.value = true
    const w = await opened('idle')
    expect(cast.value.startSharing.mock.calls[0]!.slice(1)).toEqual(['sysadmin', 'device', 'phone-stream'])
    expect(cast.key).not.toHaveBeenCalled()
    expect($('phone-share-waiting')!.textContent).toContain('管理者を待っています')
    expect($('phone-share-waiting')!.textContent).toContain('まだ抜かないで')
    if (!import.meta.dev) expect($('phone-share-skip')).toBeNull()
    cast.key.mockResolvedValueOnce(null)
    cast.value.isPeerConnected.value = true
    await flushPromises()
    // 管理者にも同じことを知らせる
    cast.value.isChatOpen.value = true
    await flushPromises()
    const told = () => cast.value.sendPhoneInfo.mock.calls.at(-1)![0]
    expect(told()).toMatchObject({ buttons: [], hint: expect.stringContaining('受け取れませんでした') })
    expect($('phone-share-waiting')!.textContent).toContain('受け取れませんでした')
    await press('phone-share-key-retry')
    expect(told().hint).toContain('鍵を受け取りました')
    expect($('phone-share-waiting')).toBeNull()
    const steps = $('phone-share-steps')!.textContent!
    expect(steps).toContain('鍵を受け取りました')
    const order = ['USB を抜く', '携帯を差す', 'USB デバッグをオン', '「携帯につなぐ」を押す'].map(t => steps.indexOf(t))
    expect(order.every((at, n) => at > (order[n - 1] ?? -1))).toBe(true)
    // 機体を抜いても、鍵がある間はボタンを出す
    veinState.connected.value = false
    await flushPromises()
    expect($('phone-share-open')).not.toBeNull()
    await press('phone-share-close')
    expect(cast.value.stopSharing).toHaveBeenCalled()
    w.unmount()
  })

  it('手順のボタンは結果の言葉を出す', async () => {
    await opened()
    await press('phone-step-sync')
    expect(m.share.openStep.mock.calls[0]![0].id).toBe('sync')
    expect($('phone-share-hint')!.textContent).toContain('同期できました')
  })

  it('Wi-Fi はこの PC に覚えて QR を出し、消せる', async () => {
    await opened()
    await type('phone-wifi-ssid', 'office')
    await type('phone-wifi-password', 'pw')
    $('phone-wifi-qr')!.closest('form')!.dispatchEvent(new Event('submit', { cancelable: true }))
    await vi.waitFor(() => expect($('phone-wifi-qr-image')).not.toBeNull())
    expect(JSON.parse(localStorage.getItem(PHONE_WIFI_KEY)!)).toEqual({ ssid: 'office', password: 'pw' })
    expect(m.share.openWifiScanner).toHaveBeenCalledOnce()
    // つながったら QR を消して、欄を閉じる
    expect(($('phone-wifi') as HTMLDetailsElement).open).toBe(true)
    m.share.status.value = { managerVersion: '1', redirectSet: true, wifiConnected: true, location: 'foreground' }
    await flushPromises()
    expect($('phone-share-status')!.textContent).toContain('位置情報: アプリを開いている間だけ')
    expect($('phone-wifi-qr-image')).toBeNull()
    expect(($('phone-wifi') as HTMLDetailsElement).open).toBe(false)
    expect($('phone-wifi')!.textContent).toContain('接続済み')
    await press('phone-wifi-forget')
    expect(localStorage.getItem(PHONE_WIFI_KEY)).toBeNull()
  })

  it('記録を出し、メモと電話番号を残す。番号の形でなければ送らない', async () => {
    await opened()
    expect($('phone-events')!.textContent).toContain('管理ツールを更新: 9 → 10')
    const submit = async (id: string) => {
      $(id)!.closest('form')!.dispatchEvent(new Event('submit', { cancelable: true }))
      await flushPromises()
    }
    await type('phone-memo', '画面割れ')
    await submit('phone-memo')
    expect(m.share.addMemo).toHaveBeenCalledWith('画面割れ')
    await type('phone-number', '12')
    await submit('phone-number')
    expect(m.share.setPhoneNumber).not.toHaveBeenCalled()
    await type('phone-number', '090-0000-0000')
    await submit('phone-number')
    expect(m.share.setPhoneNumber).toHaveBeenCalledWith('09000000000')
  })

  it('スクショは映っていなければ保存せず、映っていれば名前を付けて保存する', async () => {
    await opened()
    await press('phone-share-shot')
    expect($('phone-share-hint')!.textContent).toContain('まだ')
    m.share.screenshot.mockResolvedValue(new Blob(['x'], { type: 'image/png' }))
    // happy-dom の Blob は Node の createObjectURL が受けない
    const url = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x')
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    await press('phone-share-shot')
    expect(click).toHaveBeenCalledOnce()
    expect($('phone-share-hint')!.textContent).toMatch(/スマホ_SHV43_\d{8}-\d{6}\.png/)
    click.mockRestore()
    url.mockRestore()
  })
})

describe('PhoneShare — システム管理者へ', () => {
  it('★ 管理者のクリックとホイールを携帯へ送り、「やめる」では共有を続ける (次の携帯をつなげる)', async () => {
    await opened()
    expect($('phone-share-cast')!.textContent).toContain('待っています')
    cast.value.isPeerConnected.value = true
    await flushPromises()
    expect($('phone-share-cast')!.textContent).toContain('見ています')
    cast.pointer!({ t: 'touch', a: 0, x: 0.5, y: 0.25 })
    cast.pointer!({ t: 'touch', a: 2, x: 0.5, y: 0.5 })
    cast.pointer!({ t: 'wheel', x: 0.5, y: 0.25, d: 1 })
    expect(m.share.scrollAt).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ x: 0.5 }), 1)
    // 指を置いたまま切れたら、こちらで離す
    cast.value.isPeerConnected.value = false
    await flushPromises()
    expect(m.share.touchAt.mock.calls.map((c: any[]) => c[0])).toEqual([0, 2, 1])
    cast.value.stopSharing.mockClear()
    m.share.phase.value = 'idle'
    await flushPromises()
    expect(cast.value.stopSharing).not.toHaveBeenCalled()
  })

  it('★ サーバーとの接続が切れたら、開いている間は自動で出し直す', async () => {
    await opened('idle')
    vi.useFakeTimers()
    cast.value.stopSharing.mockImplementation(() => { cast.value.isSharing.value = false })
    cast.value.isConnected.value = false
    await vi.advanceTimersByTimeAsync(3000)
    expect(cast.value.startSharing).toHaveBeenCalledTimes(2)
    vi.useRealTimers()
  })

  it('★ 管理者にボタンを知らせ、表にある id だけを実行し、結果の言葉を返す', async () => {
    await opened()
    cast.value.isChatOpen.value = true
    await flushPromises()
    const info = () => cast.value.sendPhoneInfo.mock.calls.at(-1)![0]
    expect(info().buttons.map((b: any) => b.id)).toEqual(['back', 'home', 'recents', 'wake', 'camera', 'update', 'redirect', 'location', 'sync', 'finish'])
    cast.pointer!({ t: 'button', id: 'reboot' })
    expect(m.share.openStep).not.toHaveBeenCalled()
    cast.pointer!({ t: 'button', id: 'back' })
    expect(m.share.key).toHaveBeenCalledWith(4)
    cast.pointer!({ t: 'button', id: 'sync' })
    await flushPromises()
    expect(m.share.openStep.mock.calls[0]![0].id).toBe('sync')
    expect(info().hint).toContain('同期できました')
  })

  it('★ 管理者が入れた Wi-Fi・番号・メモを、キオスクの欄と同じに扱う。パスワードは管理者へ返さない', async () => {
    await opened()
    cast.value.isChatOpen.value = true
    const input = async (id: string, text: string, secret = '') => {
      cast.pointer!({ t: 'input', id, text, secret })
      await flushPromises()
    }
    await input('wifi', '', 'pw')
    expect(m.share.openWifiScanner).not.toHaveBeenCalled()
    await input('wifi', 'office', 'pw')
    await vi.waitFor(() => expect(m.share.openWifiScanner).toHaveBeenCalledOnce())
    // 名前が同じでパスワードが空なら、保存してあるものを使う
    await input('wifi', 'office')
    await vi.waitFor(() => expect(m.share.openWifiScanner).toHaveBeenCalledTimes(2))
    expect(JSON.parse(localStorage.getItem(PHONE_WIFI_KEY)!)).toEqual({ ssid: 'office', password: 'pw' })
    await input('type', '', 'typed')
    expect(m.share.typeText).toHaveBeenCalledWith('typed')
    await input('number', '090-0000-0000')
    expect(m.share.setPhoneNumber).toHaveBeenCalledWith('09000000000')
    await input('memo', '画面割れ')
    expect(m.share.addMemo).toHaveBeenCalledWith('画面割れ')
    const sent = cast.value.sendPhoneInfo.mock.calls.map((c: any[]) => c[0])
    expect(sent.at(-1)).toMatchObject({ ssid: 'office', hint: 'メモを残しました' })
    expect(JSON.stringify(sent)).not.toMatch(/"pw"|typed/)
  })

  it('端末の鍵が無ければ共有せず、見せていないことを出す', async () => {
    cast.device.mockResolvedValue(null)
    await opened()
    expect(cast.value.startSharing).not.toHaveBeenCalled()
    expect($('phone-share-cast')!.textContent).toContain('出していません')
  })
})

describe('CompanyPhones', () => {
  it('一覧を出し、行を押すとその携帯の記録を出す。取れなければ理由を出す', async () => {
    m.list.mockResolvedValue([phone])
    m.events.mockResolvedValue([event])
    const w = await mountSuspended(CompanyPhones)
    await flushPromises()
    expect(w.text()).toContain('未登録')
    await w.find('[data-testid="company-phones-row"]').trigger('click')
    await flushPromises()
    expect(m.events).toHaveBeenCalledWith('p1', 'admin')
    expect(w.find('[data-testid="company-phones-events"]').text()).toContain('9 → 10')

    m.list.mockRejectedValue(new Error('権限がありません'))
    const bad = await mountSuspended(CompanyPhones)
    await flushPromises()
    expect(bad.find('[data-testid="company-phones-error"]').text()).toBe('権限がありません')
  })
})
