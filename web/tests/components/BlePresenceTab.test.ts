// 運行管理者の画面の「スマホの近さ (試作)」タブ (Refs ippoan/alc-app#1228)
// ★ 鍵・端末 ID はでたらめな値 (実物を public repo に書かない)
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import BlePresenceTab from '~/components/BlePresenceTab.vue'
import { BLE_PRESENCE_DEFAULTS, BLE_PRESENCE_STORAGE_KEY, BLE_PRESENCE_INSTALL_URL } from '~/utils/ble-presence'

const { askExtension, isWindows7 } = vi.hoisted(() => ({ askExtension: vi.fn(), isWindows7: vi.fn(() => false) }))
vi.mock('~/utils/alc-cam-extension', () => ({ askExtension }))
vi.mock('~/utils/legacy-browser', () => ({ isWindows7 }))

const KEY = '00112233445566778899aabbccddeeff'
const NONCE = '0123456789abcdef'
const DEVICE = 'a1b2c3d4e5f60718'
/** Python: hmac.new(bytes.fromhex(KEY), bytes.fromhex(NONCE), 'sha256').digest()[:8].hex() */
const MAC = '9b85c4d5b9e47ca2'
const own = (t_ms: number, rssi: number) => ({ t_ms, address: 'AA', rssi, data: `414c4350${DEVICE}${MAC}` })
const other = (t_ms: number, rssi: number) => ({ t_ms, address: 'BB', rssi, data: `414c4350ffffffffffffffff${MAC}` })

const statusOk = { kind: 'reply', reply: { ok: true, extension_version: '0.1.0', host_version: '0.2.0' } }
/** 呼びかけの返事 (それ以外の type は状態の返事) */
function replies(ping: unknown) {
  askExtension.mockImplementation(async (msg: { type: string }) => (msg.type === 'ble_ping' ? ping : statusOk))
}
const pingOk = (responses: unknown[]) => ({ kind: 'reply', reply: { ok: true, started_at: 'x', responses } })

const id = (name: string) => `[data-testid="ble-${name}"]`
function storePair(over = {}) {
  localStorage.setItem(BLE_PRESENCE_STORAGE_KEY, JSON.stringify({ pairs: { [DEVICE]: { label: '本人のスマホ', keyHex: KEY, ...BLE_PRESENCE_DEFAULTS, ...over } } }))
}
async function mount() {
  const w = await mountSuspended(BlePresenceTab)
  await flushPromises()
  return w
}
type Wrapper = Awaited<ReturnType<typeof mount>>
/** 押して、呼びかけ (署名の検算は WebCrypto で、microtask だけでは終わらない) が済むまで待つ */
async function click(w: Wrapper, name: string) {
  await w.find(id(name)).trigger('click')
  await settle(w)
}
async function settle(w: Wrapper) {
  await vi.waitFor(() => expect(w.find(id('busy')).exists()).toBe(false))
  await flushPromises()
}
function stubConfirm(answer: boolean) {
  const fn = vi.fn(() => answer)
  vi.stubGlobal('confirm', fn)
  return fn
}
const saved = () => JSON.parse(localStorage.getItem(BLE_PRESENCE_STORAGE_KEY)!).pairs

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  isWindows7.mockReturnValue(false)
  replies(pingOk([]))
  // nonce を固定して、テストの署名 (MAC) が通るように
  vi.spyOn(crypto, 'getRandomValues').mockImplementation(<T extends ArrayBufferView | null>(a: T) => {
    (a as unknown as Uint8Array).set([0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef])
    return a
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('拡張の状態', () => {
  it('★ 版と host の版を出す。読み直すと確かめ直す', async () => {
    let resolve!: (v: unknown) => void
    askExtension.mockReturnValueOnce(new Promise(r => (resolve = r)))
    const w = await mountSuspended(BlePresenceTab)
    expect(w.find(id('status-loading')).text()).toBe('確かめています')
    resolve(statusOk)
    await flushPromises()
    expect(w.find(id('status')).text()).toContain('0.1.0')
    expect(w.find(id('status')).text()).toContain('0.2.0')
    expect(askExtension).toHaveBeenCalledWith({ type: 'ble_status' }, 10_000, 'lianbigglihkamponggnblemkpjfdomp')
    await click(w, 'status-reload')
    expect(askExtension).toHaveBeenCalledTimes(2)
    w.unmount()
  })

  it('host が無い・host のエラーは赤で出す', async () => {
    askExtension.mockResolvedValue({ kind: 'reply', reply: { ok: true, host_version: null, error: 'host が起動できません' } })
    const w = await mount()
    expect(w.find(id('status')).text()).toContain('入っていません')
    expect(w.find(id('status')).text()).toContain('host が起動できません')
    expect(w.find(id('status')).text()).toContain('-')
    w.unmount()
  })

  it('★ 拡張が無ければ「拡張が入っていません」と入れ方のリンク', async () => {
    askExtension.mockResolvedValue({ kind: 'absent' })
    const w = await mount()
    expect(w.find(id('status-error')).text()).toContain('拡張が入っていません')
    expect(w.find(`${id('status-error')} a`).attributes('href')).toBe(BLE_PRESENCE_INSTALL_URL)
    w.unmount()
  })

  it('ほかの失敗はその文言', async () => {
    askExtension.mockResolvedValue({ kind: 'reply', reply: { ok: false, error: 'unknown' } })
    const w = await mount()
    expect(w.find(id('status-error')).text()).toBe('拡張の更新を待ってください')
    w.unmount()
  })

  it('★ Windows 7 では「この PC では使えません」だけを出し、拡張に送らない', async () => {
    isWindows7.mockReturnValue(true)
    const w = await mount()
    expect(w.find(id('unsupported')).text()).toBe('この PC では使えません')
    expect(w.find(id('add')).exists()).toBe(false)
    expect(askExtension).not.toHaveBeenCalled()
    w.unmount()
  })
})

describe('スマホの組', () => {
  it('★ 追加すると既定値で保存して選ぶ。鍵は password 型で、画面に出さない', async () => {
    const info = vi.spyOn(console, 'info')
    const log = vi.spyOn(console, 'log')
    const w = await mount()
    expect(w.find(id('no-pairs')).exists()).toBe(true)
    expect(w.find(id('settings')).exists()).toBe(false)
    expect(w.find(id('add-key')).attributes('type')).toBe('password')
    await w.find(id('add-label')).setValue(' 本人のスマホ ')
    await w.find(id('add-device')).setValue(DEVICE.toUpperCase())
    await w.find(id('add-key')).setValue(KEY)
    await w.find(id('add')).trigger('submit')
    await flushPromises()
    expect(saved()).toEqual({ [DEVICE]: { label: '本人のスマホ', keyHex: KEY, ...BLE_PRESENCE_DEFAULTS } })
    expect(w.find(id('message')).text()).toBe('追加しました')
    expect(w.findAll(id('pair'))).toHaveLength(1)
    expect(w.find(id('settings')).exists()).toBe(true)
    expect(w.find(id('key')).attributes('type')).toBe('password')
    expect(w.find(id('threshold')).element).toHaveProperty('value', '-70')
    expect(w.find(id('add-device')).element).toHaveProperty('value', '')
    expect(w.text()).not.toContain(KEY)
    expect([...info.mock.calls, ...log.mock.calls].flat().join(' ')).not.toContain(KEY)
    w.unmount()
  })

  it('形が違えば保存しないで理由を出す', async () => {
    const w = await mount()
    await w.find(id('add-device')).setValue('abc')
    await w.find(id('add')).trigger('submit')
    await flushPromises()
    expect(w.find(id('message')).text()).toContain('端末 ID')
    expect(localStorage.getItem(BLE_PRESENCE_STORAGE_KEY)).toBeNull()
    w.unmount()
  })

  it('★ 消すときは確かめ、断れば残す。消すとほかの組を選ぶ・無ければ設定を閉じる', async () => {
    localStorage.setItem(BLE_PRESENCE_STORAGE_KEY, JSON.stringify({ pairs: {
      [DEVICE]: { label: '', keyHex: KEY, ...BLE_PRESENCE_DEFAULTS },
      ffffffffffffffff: { label: '2 台目', keyHex: KEY, ...BLE_PRESENCE_DEFAULTS },
    } }))
    const confirm = stubConfirm(false)
    const w = await mount()
    expect(w.findAll(id('pair')).map(p => p.text())).toEqual([`(名前なし)${DEVICE} 消す`, '2 台目ffffffffffffffff 消す'])
    await w.findAll(id('pair-delete'))[0]!.trigger('click')
    expect(confirm).toHaveBeenCalledWith(`「${DEVICE}」を消しますか`)
    expect(Object.keys(saved())).toHaveLength(2)
    confirm.mockReturnValue(true)
    await w.findAll(id('pair-delete'))[0]!.trigger('click')
    await flushPromises()
    expect(Object.keys(saved())).toEqual(['ffffffffffffffff'])
    expect(w.find(id('label')).element).toHaveProperty('value', '2 台目')
    await w.findAll(id('pair-delete'))[0]!.trigger('click')
    expect(confirm).toHaveBeenLastCalledWith('「2 台目」を消しますか')
    await flushPromises()
    expect(saved()).toEqual({})
    expect(w.find(id('settings')).exists()).toBe(false)
    expect(w.find(id('no-pairs')).exists()).toBe(true)
    w.unmount()
  })

  it('別の組を選ぶとその設定を出す', async () => {
    localStorage.setItem(BLE_PRESENCE_STORAGE_KEY, JSON.stringify({ pairs: {
      [DEVICE]: { label: '1 台目', keyHex: KEY, ...BLE_PRESENCE_DEFAULTS },
      ffffffffffffffff: { label: '2 台目', keyHex: KEY, ...BLE_PRESENCE_DEFAULTS, thresholdDbm: -55 },
    } }))
    const w = await mount()
    expect(w.find(id('label')).element).toHaveProperty('value', '1 台目')
    await w.findAll(`${id('pair')} input[type="radio"]`)[1]!.setValue(true)
    await flushPromises()
    expect(w.find(id('label')).element).toHaveProperty('value', '2 台目')
    expect(w.find(id('threshold')).element).toHaveProperty('value', '-55')
    w.unmount()
  })
})

describe('設定の編集', () => {
  it('★ 閾値・秒数・判定に使う値・件数・余裕を変えて保存できる', async () => {
    storePair()
    const w = await mount()
    await w.find(id('threshold')).setValue('-60')
    await w.find(id('seconds')).setValue('20')
    await w.find(id('stat')).setValue('max')
    await w.find(id('min-count')).setValue('5')
    await w.find(id('margin')).setValue('6')
    await w.find(id('label')).setValue('机の上')
    await click(w, 'save')
    expect(w.find(id('message')).text()).toBe('保存しました')
    expect(saved()[DEVICE]).toEqual({ label: '机の上', keyHex: KEY, thresholdDbm: -60, seconds: 20, stat: 'max', minCount: 5, marginDb: 6 })
    w.unmount()
  })

  it('範囲外は保存しない (秒数 61)', async () => {
    storePair()
    const w = await mount()
    await w.find(id('seconds')).setValue('61')
    await click(w, 'save')
    expect(w.find(id('message')).text()).toContain('秒数')
    expect(saved()[DEVICE].seconds).toBe(10)
    w.unmount()
  })
})

describe('呼びかけ', () => {
  it('★ 押すと「スマホの画面をつけてください」を出し、終わったら判定・要約・表', async () => {
    storePair()
    let resolve!: (v: unknown) => void
    askExtension.mockImplementation((msg: { type: string }) => (msg.type === 'ble_ping' ? new Promise(r => (resolve = r)) : Promise.resolve(statusOk)))
    const w = await mount()
    await w.find(id('ping')).trigger('click')
    await flushPromises()
    expect(w.find(id('busy')).text()).toContain('スマホの画面をつけてください')
    expect(w.find(id('ping')).attributes('disabled')).toBeDefined()
    expect(askExtension).toHaveBeenCalledWith({ type: 'ble_ping', nonce: NONCE, seconds: 10 }, 25_000, 'lianbigglihkamponggnblemkpjfdomp')
    resolve(pingOk([own(1500, -60), other(1600, -40), own(2000, -65), own(2500, -62)]))
    await settle(w)
    expect(w.find(id('busy')).exists()).toBe(false)
    expect(w.find(id('judgement')).text()).toBe('近い')
    expect(w.find(id('judgement')).classes()).toContain('text-green-700')
    expect(w.find(id('summary')).text().replace(/\s+/g, ' '))
      .toBe('本人の応答 3 件 ・最初の応答 1.5 秒・RSSI 中央値 -62 / 平均 -62.3 / 最小 -65 / 最大 -60 dBm')
    expect(w.findAll(id('row')).map(r => r.findAll('td').map(t => t.text())))
      .toEqual([['1500', '-60', '本人'], ['1600', '-40', 'ほか'], ['2000', '-65', '本人'], ['2500', '-62', '本人']])
    w.unmount()
  })

  it('遠い・応答なし (表も出さない)', async () => {
    storePair({ thresholdDbm: -50, minCount: 1 })
    replies(pingOk([own(1000, -70)]))
    const w = await mount()
    await click(w, 'ping')
    expect(w.find(id('judgement')).text()).toBe('遠い')
    expect(w.find(id('judgement')).classes()).toContain('text-red-600')
    replies(pingOk([]))
    await click(w, 'ping')
    expect(w.find(id('judgement')).text()).toBe('応答なし')
    expect(w.find(id('summary')).text()).toBe('本人の応答 0 件')
    expect(w.findAll(id('row'))).toHaveLength(0)
    w.unmount()
  })

  it('失敗は文言を出す', async () => {
    storePair()
    replies({ kind: 'reply', reply: { ok: false, error: 'Bluetooth が OFF です' } })
    const w = await mount()
    await click(w, 'ping')
    expect(w.find(id('ping-error')).text()).toBe('Bluetooth が OFF です')
    expect(w.find(id('judgement')).exists()).toBe(false)
    w.unmount()
  })
})

describe('この位置で校正', () => {
  it('★ 呼びかけて「今の値 − 余裕」を確かめてから閾値に入れて保存する', async () => {
    storePair()
    replies(pingOk([own(1000, -60), own(1100, -62), own(1200, -64)]))
    const confirm = stubConfirm(true)
    const w = await mount()
    await click(w, 'calibrate')
    expect(confirm).toHaveBeenCalledWith('閾値を -70 dBm から -72 dBm に変えて保存しますか')
    expect(w.find(id('threshold')).element).toHaveProperty('value', '-72')
    expect(saved()[DEVICE].thresholdDbm).toBe(-72)
    w.unmount()
  })

  it('断れば変えない', async () => {
    storePair()
    replies(pingOk([own(1000, -60)]))
    stubConfirm(false)
    const w = await mount()
    await click(w, 'calibrate')
    expect(w.find(id('threshold')).element).toHaveProperty('value', '-70')
    expect(saved()[DEVICE].thresholdDbm).toBe(-70)
    w.unmount()
  })

  it('応答が無ければ校正できないと出す。呼びかけの失敗はその文言だけ', async () => {
    storePair()
    const confirm = stubConfirm(true)
    const w = await mount()
    await click(w, 'calibrate')
    expect(w.find(id('message')).text()).toBe('スマホから応答が無かったので校正できませんでした')
    replies({ kind: 'timeout' })
    await click(w, 'calibrate')
    expect(w.find(id('ping-error')).text()).toContain('時間内に返事がありませんでした')
    expect(w.find(id('message')).exists()).toBe(false)
    expect(confirm).not.toHaveBeenCalled()
    w.unmount()
  })
})
