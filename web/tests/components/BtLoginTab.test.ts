// 運行管理者の画面の「スマホでログイン」タブ (Refs ippoan/alc-app#1228)。アドレスはでたらめな値
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import BtLoginTab from '~/components/BtLoginTab.vue'
import type { BtLoginSettings } from '~/utils/bt-login'

const { askExtension, isWindows7 } = vi.hoisted(() => ({ askExtension: vi.fn(), isWindows7: vi.fn(() => false) }))
vi.mock('~/utils/alc-cam-extension', () => ({ askExtension }))
vi.mock('~/utils/legacy-browser', () => ({ isWindows7 }))
const { toDataURL } = vi.hoisted(() => ({ toDataURL: vi.fn(async (_text: string) => 'data:image/png;base64,') }))
vi.mock('qrcode', () => ({ default: { toDataURL } }))

const bt = {
  settings: ref<BtLoginSettings>({ phone: null, deskMins: {}, intervalSec: 60, maxMisses: 2 }),
  deskMin: ref<number | null>(null),
  saveDeskMin: vi.fn(),
  keptUntil: ref<number | null>(null),
  message: ref<string | null>(null),
  saveNumbers: vi.fn(),
  enable: vi.fn(),
  disable: vi.fn(),
}
mockNuxtImport('useBtLoginControls', () => () => bt)

const A = { address: 'AA:BB:CC:00:11:22', name: 'テストの携帯' }
const B = { address: 'AA:BB:CC:00:11:33', name: '' }
const ok = (r: object) => ({ kind: 'reply', reply: { ok: true, ...r } })
const id = (name: string) => `[data-testid="bt-${name}"]`
async function mount() {
  const w = await mountSuspended(BtLoginTab)
  await flushPromises()
  return w
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  isWindows7.mockReturnValue(false)
  askExtension.mockReset().mockImplementation(async (m: { type: string }) => m.type === 'bt_paired' ? ok({ devices: [A, B] }) : ok({ reachable: true }))
  bt.settings.value = { phone: null, deskMins: {}, intervalSec: 60, maxMisses: 2 }
  bt.deskMin.value = null
  bt.keptUntil.value = null
  bt.message.value = null
})

describe('BtLoginTab', () => {
  it('Windows 7 では使えないことだけを出す', async () => {
    isWindows7.mockReturnValue(true)
    const w = await mount()
    expect(w.find(id('unsupported')).exists()).toBe(true)
    expect(askExtension).not.toHaveBeenCalled()
    w.unmount()
  })

  it('★ 携帯を選ぶと 1 回呼び出し、応答して会社を入れたら有効にできる', async () => {
    localStorage.setItem('alc:lineworks-address', 'example')
    const w = await mount()
    expect(w.findAll(id('device'))).toHaveLength(2)
    expect(w.text()).toContain('(名前なし)')
    expect(w.find(id('enable-form')).exists()).toBe(false)
    await w.findAll(id('device'))[0]!.trigger('click')
    await flushPromises()
    expect(askExtension).toHaveBeenLastCalledWith({ type: 'bt_probe', address: A.address }, expect.any(Number), expect.any(String))
    expect(w.find(id('reachable')).exists()).toBe(true)
    await w.find(id('lw-address')).setValue(' ')
    expect(w.find(id('enable')).attributes('disabled')).toBeDefined()
    await w.find(id('enable-form')).trigger('submit')
    expect(bt.enable).not.toHaveBeenCalled()
    await w.find(id('lw-address')).setValue(' example.test ')
    await w.find(id('enable-form')).trigger('submit')
    expect(bt.enable).toHaveBeenCalledWith(A, 'example.test')
    w.unmount()
  })

  it('★ 応答しない・呼び出せないときは有効にできない', async () => {
    const w = await mount()
    askExtension.mockResolvedValueOnce(ok({ reachable: false }))
    await w.findAll(id('device'))[0]!.trigger('click')
    await flushPromises()
    expect(w.find(id('probe-error')).text()).toContain('応答しませんでした')
    askExtension.mockResolvedValueOnce({ kind: 'reply', reply: { ok: false, error: 'ペアリングされていない機器です' } })
    await w.findAll(id('device'))[1]!.trigger('click')
    await flushPromises()
    expect(w.find(id('probe-error')).text()).toBe('ペアリングされていない機器です')
    expect(w.find(id('enable-form')).exists()).toBe(false)
    w.unmount()
  })

  it('★ 選び直したら、前の携帯の結果は使わない', async () => {
    const w = await mount()
    let first!: (v: unknown) => void
    askExtension.mockReturnValueOnce(new Promise((r) => { first = r })).mockResolvedValueOnce(ok({ reachable: false }))
    await w.findAll(id('device'))[0]!.trigger('click')
    expect(w.find(id('probing')).exists()).toBe(true)
    await w.findAll(id('device'))[1]!.trigger('click')
    await flushPromises()
    first(ok({ reachable: true }))
    await flushPromises()
    expect(w.find(id('reachable')).exists()).toBe(false)
    w.unmount()
  })

  it('拡張が無ければ入れ方を、機器が無ければペアリングの案内を出す', async () => {
    askExtension.mockResolvedValueOnce({ kind: 'absent' }).mockResolvedValueOnce({ kind: 'timeout' }).mockResolvedValueOnce(ok({ devices: [] }))
    const w = await mount()
    expect(w.find(id('failure')).find('a').exists()).toBe(true)
    await w.find(id('reload')).trigger('click')
    await flushPromises()
    expect(w.find(id('failure')).find('a').exists()).toBe(false)
    await w.find(id('reload')).trigger('click')
    await flushPromises()
    expect(w.find(id('no-devices')).exists()).toBe(true)
    w.unmount()
  })

  it('有効にしてある携帯・期限・知らせを出し、やめられる', async () => {
    const w = await mount()
    expect(w.find(id('enabled')).exists()).toBe(false)
    expect(w.find(id('signal')).exists()).toBe(false)
    bt.settings.value = { ...bt.settings.value, phone: A }
    bt.keptUntil.value = Date.UTC(2030, 0, 1, 15)
    bt.message.value = '知らせ'
    await w.vm.$nextTick()
    expect(w.find(id('enabled')).text()).toContain('テストの携帯')
    // 電波の強さは、有効にしてある携帯があるときだけ
    expect(w.find(id('signal')).exists()).toBe(true)
    // 「机の上に限る」を使うと、上の説明も変わる
    expect(w.text()).toContain('携帯が近くにある間')
    bt.deskMin.value = -55
    await w.vm.$nextTick()
    expect(w.text()).toContain('携帯を机の上に置いている間')
    await w.find(id('desk-off')).trigger('click')
    expect(bt.saveDeskMin).toHaveBeenCalledWith(null)
    expect(w.find(id('until')).text()).toContain('2030/1/2')
    expect(w.find(id('message')).text()).toBe('知らせ')
    await w.find(id('disable')).trigger('click')
    expect(bt.disable).toHaveBeenCalledTimes(1)
    w.unmount()
  })

  it('★ 間隔と回数は範囲の中だけ保存する', async () => {
    const w = await mount()
    await w.find(id('interval')).setValue('10')
    await w.find(id('numbers')).trigger('submit')
    expect(w.find(id('numbers-message')).text()).toContain('30〜180')
    expect(bt.saveNumbers).not.toHaveBeenCalled()
    await w.find(id('interval')).setValue('90')
    await w.find(id('misses')).setValue('3')
    await w.find(id('numbers')).trigger('submit')
    expect(bt.saveNumbers).toHaveBeenCalledWith({ intervalSec: 90, maxMisses: 3 })
    expect(w.find(id('numbers-message')).text()).toBe('保存しました')
    w.unmount()
  })
})

describe('BtLoginTab QR で携帯を登録する', () => {
  const PC = 'AA:BB:CC:00:11:99'
  /** `bt_paired` が返す機器 */
  let paired: unknown
  const count = (type: string) => askExtension.mock.calls.filter(c => c[0].type === type).length
  const wait = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms)
    await flushPromises()
  }

  beforeEach(() => {
    vi.useFakeTimers()
    paired = ok({ devices: [B] })
    askExtension.mockImplementation(async (m: { type: string }) =>
      m.type === 'bt_paired' ? paired : m.type === 'bt_local' ? ok({ address: PC, name: 'PC' }) : ok({ reachable: true }))
  })
  afterEach(() => { vi.useRealTimers() })

  async function open() {
    const w = await mount()
    await w.find(id('qr-start')).trigger('click')
    await flushPromises()
    return w
  }

  it('★ QR と案内を出し、始める前に無かった機器が出たら閉じて、選んで呼び出す', async () => {
    const w = await open()
    expect(toDataURL).toHaveBeenCalledWith(`https://alc.ippoan.org/bt-pair?a=${PC}&n=PC`, expect.anything())
    expect(w.findAll(`${id('qr')} li`).map(li => li.text())).toEqual([
      '携帯のアプリ「アルコールチェッカー」で、運行者 → ☰ →「QR を読む」を押し、この QR を読む',
      '携帯に出る確認で「ペア設定する」を押す',
      'PC の右下に出る「デバイスの追加」の通知を押し、番号が同じなら「はい」を押す',
    ])
    expect(w.find(id('qr-hurry')).text()).toContain('30 秒以内に両方を押してください')
    // 前からある機器の読み直しは検知できないので、閉じるように案内する
    expect(w.find(id('qr-reread')).text()).toContain('携帯に「ペアリングできました」と出たら、「閉じる」を押してください')
    const before = count('bt_paired')
    await wait(3000)
    // 読めなかった回は、次の回でやり直す
    paired = { kind: 'timeout' }
    await wait(3000)
    expect(count('bt_paired')).toBe(before + 2)
    expect(count('bt_probe')).toBe(0)
    paired = ok({ devices: [B, A] })
    await wait(3000)
    expect(w.find(id('qr')).exists()).toBe(false)
    expect(askExtension).toHaveBeenLastCalledWith({ type: 'bt_probe', address: A.address }, expect.any(Number), expect.any(String))
    expect(w.find(id('reachable')).exists()).toBe(true)
    expect(w.findAll(id('device'))).toHaveLength(2)
    await wait(10 * 60_000)
    expect(count('bt_paired')).toBe(before + 3)
    expect(w.find(id('qr-message')).exists()).toBe(false)
    w.unmount()
  })

  it('★ 3 分で止める', async () => {
    const w = await open()
    await wait(3 * 60_000)
    expect(w.find(id('qr')).exists()).toBe(false)
    // 読み直しで成功していた人が、失敗と受け取らないように
    expect(w.find(id('qr-message')).text()).toContain('「ペアリングできました」と出ていれば、登録は済んでいます')
    expect(w.find(id('qr-message')).classes()).not.toContain('text-red-600')
    const stopped = count('bt_paired')
    await wait(60_000)
    expect(count('bt_paired')).toBe(stopped)
    w.unmount()
  })

  it.each([
    ['閉じる', (w: Awaited<ReturnType<typeof mount>>) => w.find(id('qr-close')).trigger('click')],
    ['一覧から選ぶ', (w: Awaited<ReturnType<typeof mount>>) => w.find(id('device')).trigger('click')],
    ['タブを離れる', async (w: Awaited<ReturnType<typeof mount>>) => { w.unmount() }],
  ])('★ %sと止める。待っていた返事も使わない', async (_name, act) => {
    const w = await open()
    let late!: (v: unknown) => void
    paired = new Promise((r) => { late = r })
    await wait(3000)
    const asked = count('bt_paired')
    await act(w)
    late(ok({ devices: [B, A] }))
    await wait(10 * 60_000)
    expect(count('bt_paired')).toBe(asked)
    expect(askExtension).not.toHaveBeenCalledWith({ type: 'bt_probe', address: A.address }, expect.any(Number), expect.any(String))
    w.unmount()
  })

  it('PC のアドレスか機器の一覧を読めなければ、QR を出さず理由を出す', async () => {
    askExtension.mockImplementation(async (m: { type: string }) => m.type === 'bt_paired' ? paired : { kind: 'reply', reply: { ok: false, error: 'この PC の Bluetooth がオフです' } })
    const w = await open()
    expect(w.find(id('qr-message')).text()).toBe('この PC の Bluetooth がオフです')
    expect(w.find(id('qr-message')).classes()).toContain('text-red-600')
    expect(w.find(id('qr')).exists()).toBe(false)
    paired = { kind: 'timeout' }
    askExtension.mockImplementation(async (m: { type: string }) => m.type === 'bt_paired' ? paired : ok({ address: PC, name: 'PC' }))
    await w.find(id('qr-start')).trigger('click')
    await flushPromises()
    expect(w.find(id('qr-message')).text()).toContain('時間内に返事がありません')
    w.unmount()
  })

  it('★ タブを開いたら、試作が残した鍵を消す', async () => {
    localStorage.setItem('ble-presence:v1', '{}')
    const w = await mount()
    expect(localStorage.getItem('ble-presence:v1')).toBeNull()
    w.unmount()
  })
})
