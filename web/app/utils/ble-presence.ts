/**
 * スマホの近さ (試作): 個人の Windows PC で「本人のスマホが近くにあるか」を BLE の電波の強さで確かめる (Refs ippoan/alc-app#1228)。
 *
 * 流れ: この画面 → 拡張 ble-presence-pc (`BLE_PRESENCE_EXTENSION_ID`) → 同じ PC の host が BLE で呼びかけ →
 * スマホの試作アプリ (ippoan/ble-presence-android) の応答を host がそのまま返す。
 * **署名の検算・集計・判定・閾値はこの画面がやる** (拡張・host は中身を見ない)。閾値などの数値は PC × スマホの組ごとに
 * 画面で変えられ、校正できる (環境・端末で変わるため決め打ちしない)。
 *
 * 拡張とのメッセージ:
 * - `{ type: 'ble_status' }` → `{ ok: true, extension_version, host_version: string | null, error?: string }`
 * - `{ type: 'ble_ping', nonce: '<小文字の 16 進 16 桁>', seconds: <1〜60 の整数> }`
 *   → `{ ok: true, started_at, responses: [{ t_ms, address, rssi, data: '<16 進>' }] }` / `{ ok: false, error: '<日本語>' }`
 * - 知らない type → `{ ok: false, error: 'unknown' }` (古い拡張)
 * - `data` は company id の後ろの中身: `ALCP` (`414c4350`) + 端末 ID 8B + HMAC-SHA256(鍵 16B, nonce 8B) の先頭 8B
 *
 * ★ 割り切り (試作なので承知のうえでこのまま):
 * 1. この画面から拡張への呼び出しは、拡張の側で origin (`alc.ippoan.org`) を確かめるだけで、ログインの有無は問わない
 * 2. 組ごとの鍵は localStorage (`BLE_PRESENCE_STORAGE_KEY`) に平文で置く。同じ origin のスクリプトからは読める
 */
import { askExtension, type ExtensionOutcome } from '~/utils/alc-cam-extension'
import { isWindows7 } from '~/utils/legacy-browser'

/** 拡張 ble-presence-pc の ID (manifest の key で固定。alc-cam とは別の拡張) */
export const BLE_PRESENCE_EXTENSION_ID = 'lianbigglihkamponggnblemkpjfdomp'
/** 拡張の入れ方 */
export const BLE_PRESENCE_INSTALL_URL = 'https://github.com/ippoan/ble-presence-pc#readme'
/** 組の設定の保存先 */
export const BLE_PRESENCE_STORAGE_KEY = 'ble-presence:v1'
/** `ble_status` の待ち時間。host の起動を含むので、拡張の既定の 5 秒より長く */
export const BLE_STATUS_TIMEOUT_MS = 10_000
/** `ble_ping` は呼びかける秒数にこれを足して待つ */
export const BLE_PING_EXTRA_MS = 15_000
/** 応答の先頭 (`ALCP`) */
const MAGIC_HEX = '414c4350'

/** 判定に使う値 */
export type BleStat = 'median' | 'mean' | 'max'
export const BLE_STATS: readonly { value: BleStat, label: string }[] = [
  { value: 'median', label: '中央値' },
  { value: 'mean', label: '平均' },
  { value: 'max', label: '最大' },
]

/** 1 組 (この PC × 1 台のスマホ) の設定 */
export type BlePairSettings = {
  label: string
  keyHex: string
  thresholdDbm: number
  seconds: number
  stat: BleStat
  minCount: number
  marginDb: number
}
export type BlePresenceStore = { pairs: Record<string, BlePairSettings> }

/** 既定値 (ここ 1 か所。どれも画面で変えられる) */
export const BLE_PRESENCE_DEFAULTS: Omit<BlePairSettings, 'label' | 'keyHex'> = {
  thresholdDbm: -70,
  seconds: 10,
  stat: 'median',
  minCount: 3,
  marginDb: 10,
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}
function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(hex.length / 2))
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return out
}
const isHex = (s: string, length: number) => s.length === length && /^[0-9a-f]+$/i.test(s)

/** 呼びかけごとの nonce (8B を小文字の 16 進 16 桁で) */
export function makeNonce(): string {
  return bytesToHex(crypto.getRandomValues(new Uint8Array(8)))
}

export type BleParsedResponse = { deviceIdHex: string, macHex: string }

/** 応答の中身を `ALCP` + 端末 ID + 署名に分ける。形が違えば null */
export function parseResponse(dataHex: string): BleParsedResponse | null {
  const hex = dataHex.toLowerCase()
  if (!isHex(hex, 40) || !hex.startsWith(MAGIC_HEX)) return null
  return { deviceIdHex: hex.slice(8, 24), macHex: hex.slice(24) }
}

/** 署名を検算する: HMAC-SHA256(鍵, nonce) の先頭 8B と一致すれば true */
export async function verifyResponse(parsed: BleParsedResponse, keyHex: string, nonceHex: string): Promise<boolean> {
  const key = await crypto.subtle.importKey('raw', hexToBytes(keyHex), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, hexToBytes(nonceHex.toLowerCase())))
  return bytesToHex(sig.slice(0, 8)) === parsed.macHex
}

export type BleRawResponse = { t_ms: number, address: string, rssi: number, data: string }
export type BleResponseRow = { t_ms: number, rssi: number, own: boolean }
export type BleStats = { median: number, mean: number, min: number, max: number }
export type BleSummary = {
  /** 本人 (端末 ID が一致し、署名が通った) の応答の数 */
  count: number
  /** 本人の最初の応答までの秒数 */
  firstSeconds: number | null
  /** 本人の応答の RSSI の集計 (無ければ null) */
  stats: BleStats | null
  /** 応答を届いた順に (本人かの印つき) */
  rows: BleResponseRow[]
}

function median(sorted: readonly number[]): number {
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}

/** 端末 ID が組と一致し、署名が通った応答だけで集計する */
export async function summarize(
  responses: readonly BleRawResponse[],
  nonceHex: string,
  pair: { deviceIdHex: string, keyHex: string },
): Promise<BleSummary> {
  const rows: BleResponseRow[] = []
  for (const r of [...responses].sort((a, b) => a.t_ms - b.t_ms)) {
    const parsed = parseResponse(r.data)
    const own = !!parsed && parsed.deviceIdHex === pair.deviceIdHex.toLowerCase() && await verifyResponse(parsed, pair.keyHex, nonceHex)
    rows.push({ t_ms: r.t_ms, rssi: r.rssi, own })
  }
  const owned = rows.filter(r => r.own)
  if (!owned.length) return { count: 0, firstSeconds: null, stats: null, rows }
  const rssi = owned.map(r => r.rssi).sort((a, b) => a - b)
  return {
    count: owned.length,
    firstSeconds: owned[0]!.t_ms / 1000,
    stats: {
      median: median(rssi),
      mean: rssi.reduce((a, b) => a + b, 0) / rssi.length,
      min: rssi[0]!,
      max: rssi[rssi.length - 1]!,
    },
    rows,
  }
}

export type BleJudgement = 'near' | 'far' | 'none'
export const BLE_JUDGEMENT_LABELS: Record<BleJudgement, string> = { near: '近い', far: '遠い', none: '応答なし' }

/** 本人の応答が `minCount` 未満なら応答なし。選んだ値が閾値以上なら近い、下なら遠い */
export function judge(summary: BleSummary, settings: Pick<BlePairSettings, 'stat' | 'thresholdDbm' | 'minCount'>): BleJudgement {
  if (!summary.stats || summary.count < settings.minCount) return 'none'
  return summary.stats[settings.stat] >= settings.thresholdDbm ? 'near' : 'far'
}

/** 今の位置の値から余裕を引いた新しい閾値 (整数)。応答が無ければ null */
export function calibrate(summary: BleSummary, settings: Pick<BlePairSettings, 'stat' | 'marginDb'>): number | null {
  if (!summary.stats) return null
  return Math.round(summary.stats[settings.stat] - settings.marginDb)
}

/** 呼びかける秒数を 1〜60 の整数に収める (送る直前に) */
export function clampSeconds(seconds: number): number {
  return Number.isFinite(seconds) ? Math.min(60, Math.max(1, Math.round(seconds))) : BLE_PRESENCE_DEFAULTS.seconds
}

const isIntIn = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max

/** 組を保存する前の確かめ。だめなら利用者向けの文言、よければ null */
export function validatePair(deviceIdHex: string, s: BlePairSettings): string | null {
  if (!isHex(deviceIdHex, 16)) return '端末 ID は 16 桁の 16 進 (0〜9・a〜f) で入れてください'
  if (!isHex(s.keyHex, 32)) return '鍵は 32 桁の 16 進 (0〜9・a〜f) で入れてください'
  if (!isIntIn(s.thresholdDbm, -127, 20)) return '閾値は -127〜20 の整数 (dBm) で入れてください'
  if (!isIntIn(s.seconds, 1, 60)) return '呼びかける秒数は 1〜60 の整数で入れてください'
  if (!BLE_STATS.some(x => x.value === s.stat)) return '判定に使う値を選んでください'
  if (!isIntIn(s.minCount, 1, 1000)) return '要る応答の数は 1〜1000 の整数で入れてください'
  if (!isIntIn(s.marginDb, 0, 60)) return '校正の余裕は 0〜60 の整数 (dB) で入れてください'
  return null
}

/** 保存してある組。読めない・形が違うときは空 */
export function loadStore(): BlePresenceStore {
  try {
    const parsed = JSON.parse(localStorage.getItem(BLE_PRESENCE_STORAGE_KEY) ?? '{}') as Partial<BlePresenceStore> | null
    const pairs: Record<string, BlePairSettings> = {}
    const blank: BlePairSettings = { label: '', keyHex: '', ...BLE_PRESENCE_DEFAULTS }
    for (const [id, p] of Object.entries(parsed?.pairs ?? {})) {
      pairs[id] = { ...blank, ...p }
    }
    return { pairs }
  }
  catch {
    return { pairs: {} }
  }
}

function saveStore(store: BlePresenceStore): void {
  localStorage.setItem(BLE_PRESENCE_STORAGE_KEY, JSON.stringify(store))
}

/** 1 組を足す・書き換える (端末 ID は小文字にそろえる)。保存後の全体を返す */
export function savePair(deviceIdHex: string, settings: BlePairSettings): BlePresenceStore {
  const store = loadStore()
  store.pairs[deviceIdHex.toLowerCase()] = { ...settings, keyHex: settings.keyHex.toLowerCase() }
  saveStore(store)
  return store
}

/** 1 組を消す。保存後の全体を返す */
export function removePair(deviceIdHex: string): BlePresenceStore {
  const store = loadStore()
  delete store.pairs[deviceIdHex]
  saveStore(store)
  return store
}

/** この PC で使えないときの文言 (使えれば null) */
export function blePresenceUnsupportedMessage(userAgent?: string): string | null {
  return isWindows7(userAgent) ? 'この PC では使えません' : null
}

export const BLE_EXTENSION_ABSENT_MESSAGE = 'スマホの近さを確かめる拡張が入っていないか、止まっています'
export const BLE_EXTENSION_TIMEOUT_MESSAGE = '拡張から時間内に返事がありませんでした。Chrome で chrome://extensions を開き、拡張を一度 OFF にして ON に戻してから、この画面を開き直してください'
export const BLE_EXTENSION_OLD_MESSAGE = '拡張の更新を待ってください'

/** 拡張の失敗の結末 */
export type BleFailure = { ok: false, absent: boolean, message: string }

/** 返事が無い結末・`ok: false` の返事を利用者向けの文言に。返事が `ok: true` なら null */
export function describeOutcome(outcome: ExtensionOutcome, fallback: string): BleFailure | null {
  if (outcome.kind === 'absent') return { ok: false, absent: true, message: BLE_EXTENSION_ABSENT_MESSAGE }
  if (outcome.kind === 'timeout') return { ok: false, absent: false, message: BLE_EXTENSION_TIMEOUT_MESSAGE }
  const reply = outcome.reply as { ok?: boolean, error?: string }
  if (reply.ok) return null
  if (reply.error === 'unknown') return { ok: false, absent: false, message: BLE_EXTENSION_OLD_MESSAGE }
  return { ok: false, absent: false, message: reply.error || fallback }
}

export type BleStatus = { ok: true, extensionVersion: string, hostVersion: string | null, hostError: string | null }

/** 拡張と host の状態 */
export async function fetchBleStatus(): Promise<BleStatus | BleFailure> {
  const outcome = await askExtension({ type: 'ble_status' }, BLE_STATUS_TIMEOUT_MS, BLE_PRESENCE_EXTENSION_ID)
  const failure = describeOutcome(outcome, '拡張の状態を読めませんでした')
  if (failure) return failure
  const reply = (outcome as { reply: { extension_version?: string, host_version?: string | null, error?: string } }).reply
  return { ok: true, extensionVersion: reply.extension_version ?? '', hostVersion: reply.host_version ?? null, hostError: reply.error || null }
}

export type BlePingResult = { ok: true, startedAt: string, responses: BleRawResponse[] }

/** `seconds` 秒呼びかけ、届いた応答をそのまま返す */
export async function blePing(nonce: string, seconds: number): Promise<BlePingResult | BleFailure> {
  const s = clampSeconds(seconds)
  const outcome = await askExtension({ type: 'ble_ping', nonce: nonce.toLowerCase(), seconds: s }, s * 1000 + BLE_PING_EXTRA_MS, BLE_PRESENCE_EXTENSION_ID)
  const failure = describeOutcome(outcome, 'スマホに呼びかけられませんでした')
  if (failure) return failure
  const reply = (outcome as { reply: { started_at?: string, responses?: BleRawResponse[] } }).reply
  return { ok: true, startedAt: reply.started_at ?? '', responses: reply.responses ?? [] }
}
