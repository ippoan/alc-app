// スマホの近さ (試作) の検算・集計・判定・校正・設定・拡張の結末 (Refs ippoan/alc-app#1228)
// ★ 鍵・端末 ID はでたらめな値 (実物を public repo に書かない)
import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  BLE_EXTENSION_ABSENT_MESSAGE, BLE_EXTENSION_OLD_MESSAGE, BLE_EXTENSION_TIMEOUT_MESSAGE, BLE_PING_EXTRA_MS,
  BLE_PRESENCE_DEFAULTS, BLE_PRESENCE_EXTENSION_ID, BLE_PRESENCE_STORAGE_KEY, BLE_STATUS_TIMEOUT_MS,
  blePing, blePresenceUnsupportedMessage, bytesToHex, calibrate, clampSeconds, describeOutcome, fetchBleStatus, judge,
  loadStore, makeNonce, parseResponse, removePair, savePair, summarize, validatePair, verifyResponse,
  type BlePairSettings, type BleSummary,
} from '~/utils/ble-presence'

const askExtension = vi.hoisted(() => vi.fn())
vi.mock('~/utils/alc-cam-extension', () => ({ askExtension }))

const KEY = '00112233445566778899aabbccddeeff'
const NONCE = '0123456789abcdef'
const DEVICE = 'a1b2c3d4e5f60718'
/** Python: hmac.new(bytes.fromhex(KEY), bytes.fromhex(NONCE), 'sha256').digest()[:8].hex() */
const MAC = '9b85c4d5b9e47ca2'
const data = (device = DEVICE, mac = MAC) => `414c4350${device}${mac}`

const pair = (over: Partial<BlePairSettings> = {}): BlePairSettings => ({ label: '本人', keyHex: KEY, ...BLE_PRESENCE_DEFAULTS, ...over })
const summaryOf = (stats: BleSummary['stats'], count: number): BleSummary => ({ count, firstSeconds: 0, stats, rows: [] })

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
})

describe('nonce', () => {
  it('8B を小文字の 16 進 16 桁で返し、毎回変わる', () => {
    const a = makeNonce()
    expect(a).toMatch(/^[0-9a-f]{16}$/)
    expect(makeNonce()).not.toBe(a)
  })
  it('bytesToHex は 1 桁を 0 で埋める', () => {
    expect(bytesToHex(new Uint8Array([0, 10, 255]))).toBe('000aff')
  })
})

describe('parseResponse', () => {
  it('ALCP + 端末 ID + 署名に分ける (大文字も小文字にそろえる)', () => {
    expect(parseResponse(data().toUpperCase())).toEqual({ deviceIdHex: DEVICE, macHex: MAC })
  })
  it.each([
    ['短い', data().slice(0, 38)],
    ['長い', `${data()}00`],
    ['16 進でない', data().replace('a1', 'zz')],
    ['ALCP で始まらない', `00000000${DEVICE}${MAC}`],
  ])('%s は null', (_n, hex) => {
    expect(parseResponse(hex)).toBeNull()
  })
})

describe('verifyResponse', () => {
  it('★ Python の hmac で作った期待値と一致すれば true (nonce は大文字でもよい)', async () => {
    expect(await verifyResponse({ deviceIdHex: DEVICE, macHex: MAC }, KEY, NONCE)).toBe(true)
    expect(await verifyResponse({ deviceIdHex: DEVICE, macHex: MAC }, KEY.toUpperCase(), NONCE.toUpperCase())).toBe(true)
  })
  it('鍵・nonce・署名のどれかが違えば false', async () => {
    expect(await verifyResponse({ deviceIdHex: DEVICE, macHex: MAC }, KEY.replace('00', '01'), NONCE)).toBe(false)
    expect(await verifyResponse({ deviceIdHex: DEVICE, macHex: MAC }, KEY, 'fedcba9876543210')).toBe(false)
    expect(await verifyResponse({ deviceIdHex: DEVICE, macHex: '0000000000000000' }, KEY, NONCE)).toBe(false)
  })
})

describe('summarize', () => {
  const r = (t_ms: number, rssi: number, d = data()) => ({ t_ms, address: 'AA:BB:CC:DD:EE:FF', rssi, data: d })

  it('★ 本人 (端末 ID 一致・署名が通る) だけで集計し、行は届いた順に印を付ける', async () => {
    const s = await summarize([
      r(3000, -60),
      r(1200, -70),
      r(1500, -40, data('ffffffffffffffff')), // ほかの端末
      r(2000, -50, data(DEVICE, '0000000000000000')), // 署名が違う
      r(2500, -30, 'deadbeef'), // 形が違う
      r(4000, -80),
    ], NONCE, { deviceIdHex: DEVICE.toUpperCase(), keyHex: KEY })
    expect(s.count).toBe(3)
    expect(s.firstSeconds).toBe(1.2)
    expect(s.stats).toEqual({ median: -70, mean: -70, min: -80, max: -60 })
    expect(s.rows.map(x => [x.t_ms, x.own])).toEqual([[1200, true], [1500, false], [2000, false], [2500, false], [3000, true], [4000, true]])
  })
  it('偶数件の中央値は真ん中 2 つの平均', async () => {
    const s = await summarize([r(1, -60), r(2, -70), r(3, -71), r(4, -50)], NONCE, { deviceIdHex: DEVICE, keyHex: KEY })
    expect(s.stats).toEqual({ median: -65, mean: -62.75, min: -71, max: -50 })
  })
  it('本人が 0 件なら件数 0・集計なし (行は残す)', async () => {
    const s = await summarize([r(1, -60, data('ffffffffffffffff'))], NONCE, { deviceIdHex: DEVICE, keyHex: KEY })
    expect(s).toEqual({ count: 0, firstSeconds: null, stats: null, rows: [{ t_ms: 1, rssi: -60, own: false }] })
  })
})

describe('judge', () => {
  const stats = { median: -70, mean: -75, min: -90, max: -60 }
  it.each([
    ['中央値がちょうど閾値なら近い', { stat: 'median', thresholdDbm: -70, minCount: 3 }, 3, 'near'],
    ['中央値が閾値より 1 下なら遠い', { stat: 'median', thresholdDbm: -69, minCount: 3 }, 3, 'far'],
    ['平均で見る', { stat: 'mean', thresholdDbm: -70, minCount: 3 }, 3, 'far'],
    ['最大で見る', { stat: 'max', thresholdDbm: -60, minCount: 1 }, 1, 'near'],
    ['件数が足りなければ応答なし', { stat: 'median', thresholdDbm: -100, minCount: 3 }, 2, 'none'],
  ] as const)('%s', (_n, settings, count, expected) => {
    expect(judge(summaryOf(stats, count), settings)).toBe(expected)
  })
  it('集計なしは応答なし', () => {
    expect(judge(summaryOf(null, 0), { stat: 'median', thresholdDbm: -70, minCount: 1 })).toBe('none')
  })
})

describe('calibrate', () => {
  it('今の値 − 余裕を整数で返す', () => {
    expect(calibrate(summaryOf({ median: -55.5, mean: -60, min: -70, max: -50 }, 3), { stat: 'median', marginDb: 10 })).toBe(-65)
    expect(calibrate(summaryOf({ median: -55, mean: -60, min: -70, max: -50 }, 3), { stat: 'max', marginDb: 0 })).toBe(-50)
  })
  it('集計なしは null', () => {
    expect(calibrate(summaryOf(null, 0), { stat: 'median', marginDb: 10 })).toBeNull()
  })
})

describe('clampSeconds', () => {
  it.each([[0, 1], [1, 1], [10.4, 10], [60, 60], [61, 60], [Number.NaN, BLE_PRESENCE_DEFAULTS.seconds]])('%s → %s', (input, out) => {
    expect(clampSeconds(input)).toBe(out)
  })
})

describe('validatePair', () => {
  it('既定値と正しい ID・鍵なら null', () => {
    expect(validatePair(DEVICE, pair())).toBeNull()
    expect(validatePair(DEVICE.toUpperCase(), pair({ thresholdDbm: -127, seconds: 60, minCount: 1, marginDb: 0 }))).toBeNull()
    expect(validatePair(DEVICE, pair({ thresholdDbm: 20, seconds: 1, minCount: 1000, marginDb: 60, stat: 'max' }))).toBeNull()
  })
  it.each([
    ['端末 ID の桁違い', 'abc', {}, '端末 ID'],
    ['端末 ID が 16 進でない', 'zzzzzzzzzzzzzzzz', {}, '端末 ID'],
    ['鍵の桁違い', DEVICE, { keyHex: '0011' }, '鍵'],
    ['閾値が下に外れる', DEVICE, { thresholdDbm: -128 }, '閾値'],
    ['閾値が上に外れる', DEVICE, { thresholdDbm: 21 }, '閾値'],
    ['閾値が小数', DEVICE, { thresholdDbm: -70.5 }, '閾値'],
    ['秒数 0', DEVICE, { seconds: 0 }, '秒数'],
    ['秒数 61', DEVICE, { seconds: 61 }, '秒数'],
    ['値の種類が違う', DEVICE, { stat: 'min' }, '判定に使う値'],
    ['件数 0', DEVICE, { minCount: 0 }, '応答の数'],
    ['件数 1001', DEVICE, { minCount: 1001 }, '応答の数'],
    ['余裕が負', DEVICE, { marginDb: -1 }, '余裕'],
    ['余裕 61', DEVICE, { marginDb: 61 }, '余裕'],
  ])('%s', (_n, id, over, word) => {
    expect(validatePair(id, pair(over as Partial<BlePairSettings>))).toContain(word)
  })
})

describe('設定の保存', () => {
  it('★ 何も無ければ空。足すと端末 ID・鍵を小文字で ble-presence:v1 に保存し、消せる', () => {
    expect(loadStore()).toEqual({ pairs: {} })
    const saved = savePair(DEVICE.toUpperCase(), pair({ keyHex: KEY.toUpperCase(), thresholdDbm: -65 }))
    expect(saved.pairs[DEVICE]).toEqual(pair({ thresholdDbm: -65 }))
    expect(JSON.parse(localStorage.getItem(BLE_PRESENCE_STORAGE_KEY)!)).toEqual({ pairs: { [DEVICE]: pair({ thresholdDbm: -65 }) } })
    savePair('ffffffffffffffff', pair({ label: '2 台目' }))
    expect(Object.keys(loadStore().pairs)).toEqual([DEVICE, 'ffffffffffffffff'])
    expect(removePair(DEVICE)).toEqual({ pairs: { ffffffffffffffff: pair({ label: '2 台目' }) } })
    expect(loadStore()).toEqual({ pairs: { ffffffffffffffff: pair({ label: '2 台目' }) } })
  })
  it('足りない項目は既定値で埋める', () => {
    localStorage.setItem(BLE_PRESENCE_STORAGE_KEY, JSON.stringify({ pairs: { [DEVICE]: { keyHex: KEY, seconds: 20 } } }))
    expect(loadStore().pairs[DEVICE]).toEqual({ label: '', keyHex: KEY, ...BLE_PRESENCE_DEFAULTS, seconds: 20 })
  })
  it.each([['壊れた JSON', '{'], ['null', 'null'], ['pairs が無い', '{}']])('%s は空', (_n, raw) => {
    localStorage.setItem(BLE_PRESENCE_STORAGE_KEY, raw)
    expect(loadStore()).toEqual({ pairs: {} })
  })
})

describe('使えない PC', () => {
  it('Windows 7 の Chrome 109 は「この PC では使えません」、新しい Chrome は null', () => {
    expect(blePresenceUnsupportedMessage('Mozilla/5.0 (Windows NT 6.1; Win64; x64) Chrome/109.0.0.0 Safari/537.36')).toBe('この PC では使えません')
    expect(blePresenceUnsupportedMessage('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36')).toBeNull()
  })
})

describe('拡張の結末の文言', () => {
  it.each([
    ['拡張が無い', { kind: 'absent' }, { ok: false, absent: true, message: BLE_EXTENSION_ABSENT_MESSAGE }],
    ['時間切れ', { kind: 'timeout' }, { ok: false, absent: false, message: BLE_EXTENSION_TIMEOUT_MESSAGE }],
    ['古い拡張', { kind: 'reply', reply: { ok: false, error: 'unknown' } }, { ok: false, absent: false, message: BLE_EXTENSION_OLD_MESSAGE }],
    ['host の文言', { kind: 'reply', reply: { ok: false, error: 'Bluetooth が OFF です' } }, { ok: false, absent: false, message: 'Bluetooth が OFF です' }],
    ['文言なし', { kind: 'reply', reply: { ok: false } }, { ok: false, absent: false, message: '既定の文言' }],
    ['成功', { kind: 'reply', reply: { ok: true } }, null],
  ] as const)('%s', (_n, outcome, expected) => {
    expect(describeOutcome(outcome, '既定の文言')).toEqual(expected)
  })
})

describe('fetchBleStatus', () => {
  it('★ ble_status を ble-presence-pc へ 10 秒待ちで送り、版・host の有無・エラーを返す', async () => {
    askExtension.mockResolvedValue({ kind: 'reply', reply: { ok: true, extension_version: '0.1.0', host_version: '0.1.2', error: 'host のエラー' } })
    expect(await fetchBleStatus()).toEqual({ ok: true, extensionVersion: '0.1.0', hostVersion: '0.1.2', hostError: 'host のエラー' })
    expect(askExtension).toHaveBeenCalledWith({ type: 'ble_status' }, BLE_STATUS_TIMEOUT_MS, BLE_PRESENCE_EXTENSION_ID)
    expect(BLE_STATUS_TIMEOUT_MS).toBe(10_000)
  })
  it('項目が無ければ空・null', async () => {
    askExtension.mockResolvedValue({ kind: 'reply', reply: { ok: true } })
    expect(await fetchBleStatus()).toEqual({ ok: true, extensionVersion: '', hostVersion: null, hostError: null })
  })
  it('失敗は文言', async () => {
    askExtension.mockResolvedValue({ kind: 'reply', reply: { ok: false } })
    expect(await fetchBleStatus()).toEqual({ ok: false, absent: false, message: '拡張の状態を読めませんでした' })
  })
})

describe('blePing', () => {
  it('★ nonce を小文字・秒数を 1〜60 に収めて送り、秒数 + 15 秒待つ', async () => {
    const responses = [{ t_ms: 10, address: 'x', rssi: -50, data: data() }]
    askExtension.mockResolvedValue({ kind: 'reply', reply: { ok: true, started_at: '2026-12-21T05:00:00Z', responses } })
    expect(await blePing(NONCE.toUpperCase(), 99)).toEqual({ ok: true, startedAt: '2026-12-21T05:00:00Z', responses })
    expect(askExtension).toHaveBeenCalledWith({ type: 'ble_ping', nonce: NONCE, seconds: 60 }, 60_000 + BLE_PING_EXTRA_MS, BLE_PRESENCE_EXTENSION_ID)
    expect(BLE_PING_EXTRA_MS).toBe(15_000)
  })
  it('項目が無ければ空', async () => {
    askExtension.mockResolvedValue({ kind: 'reply', reply: { ok: true } })
    expect(await blePing(NONCE, 5)).toEqual({ ok: true, startedAt: '', responses: [] })
  })
  it('失敗は文言', async () => {
    askExtension.mockResolvedValue({ kind: 'absent' })
    expect(await blePing(NONCE, 5)).toEqual({ ok: false, absent: true, message: BLE_EXTENSION_ABSENT_MESSAGE })
    askExtension.mockResolvedValue({ kind: 'reply', reply: { ok: false } })
    expect(await blePing(NONCE, 5)).toEqual({ ok: false, absent: false, message: 'スマホに呼びかけられませんでした' })
  })
})
