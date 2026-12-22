/**
 * 「スマホでログイン」の通信と設定 (Refs ippoan/alc-app#1228)。見張りの本体は `useBtLogin`。
 *
 * 個人の Windows PC で、ペアリング済みの携帯が机の上にある間 (「机の上に限る」を使わない人は、Bluetooth の呼び出しに
 * 応答する間) だけログインを保つ。
 * 流れ: この画面 → 拡張 ble-presence-pc (`BT_LOGIN_EXTENSION_ID`) → 同じ PC の host が携帯を呼び出す →
 * 応答したら auth-worker の `/bt-login/token` から短い token (10 分) を貰う。
 *
 * 拡張とのメッセージ (失敗はどれも `{ ok: false, error: '<日本語>' }`、知らない type は `error: 'unknown'` = 古い拡張):
 * - `{ type: 'bt_local' }` → `{ ok: true, address, name }` (この PC)
 * - `{ type: 'bt_paired' }` → `{ ok: true, devices: [{ address, name }] }`
 * - `{ type: 'bt_probe', address }` → `{ ok: true, reachable, ms }`
 * - `{ type: 'ble_ping', nonce, seconds }` → `{ ok: true, started_at, responses: [{ t_ms, address, rssi, data }] }` (電波の強さ)
 *
 * ★ 「応答した」の判断は PC の中の host がする。サーバーは確かめない (ユーザー了承済みの強さ =
 * 「この PC のログインを覚え、携帯が離れたら鍵を掛ける」)。取り直しの鍵は auth-worker の HttpOnly cookie に在り、
 * 画面からは読めない。localStorage に置くのは携帯のアドレス・名前と数値だけ
 */
import { askExtension } from '~/utils/alc-cam-extension'
import { withTimeout, AUTH_WORKER_FETCH_TIMEOUT_MS } from '~/utils/fetch-timeout'
import { isWindows7 } from '~/utils/legacy-browser'

/** 拡張 ble-presence-pc の ID (manifest の key で固定。alc-cam とは別の拡張) */
export const BT_LOGIN_EXTENSION_ID = 'lianbigglihkamponggnblemkpjfdomp'
/** 拡張の入れ方 */
export const BT_LOGIN_INSTALL_URL = 'https://github.com/ippoan/ble-presence-pc#readme'
/** `bt_local`・`bt_paired` の待ち時間 (host の起動を含む) */
export const BT_INFO_TIMEOUT_MS = 10_000
/** `bt_probe` の待ち時間 (host の側の上限は 10 秒) */
export const BT_PROBE_TIMEOUT_MS = 20_000

// --- 設定 (この PC の localStorage) ---

export const BT_LOGIN_STORAGE_KEY = 'bt-login:v1'
/** 画面で変えられる数値の範囲と既定 */
export const BT_LOGIN_RANGES = {
  /** 呼び出す間隔 (秒) */
  intervalSec: { min: 30, max: 180, initial: 60 },
  /** 続けて何回応答が無ければログアウトするか */
  maxMisses: { min: 1, max: 5, initial: 2 },
} as const

/** 「机の上」の基準 (dBm) を手で直すときの範囲 */
export const BT_DESK_RANGE = { min: -100, max: 0 } as const

export type BtPhone = { address: string, name: string }
export type BtLoginSettings = {
  /** この PC で「有効にする」を押してある携帯。null なら何もしない */
  phone: BtPhone | null
  /**
   * 「机の上」と見る電波の強さ (dBm、これ以上)。携帯のアドレスごと (携帯 = その人。ログインの前に人を見分けられるのは
   * 携帯だけ)。ほかの携帯に替えても消さず、混ぜない。無い携帯は「机の上に限る」を使わない (応答すれば入れる)
   */
  deskMins: Record<string, number>
  intervalSec: number
  maxMisses: number
}

const inRange = (n: unknown, r: { min: number, max: number }): n is number =>
  Number.isInteger(n) && (n as number) >= r.min && (n as number) <= r.max

/** 数値の確かめ。だめなら利用者向けの文言、よければ null */
export function validateBtNumbers(s: Pick<BtLoginSettings, 'intervalSec' | 'maxMisses'>): string | null {
  const { intervalSec, maxMisses } = BT_LOGIN_RANGES
  if (!inRange(s.intervalSec, intervalSec)) return `確認の間隔は ${intervalSec.min}〜${intervalSec.max} の整数 (秒) で入れてください`
  if (!inRange(s.maxMisses, maxMisses)) return `失敗の回数は ${maxMisses.min}〜${maxMisses.max} の整数で入れてください`
  return null
}

/** 「机の上」の基準の確かめ。だめなら利用者向けの文言、よければ null */
export function validateBtDeskMin(value: unknown): string | null {
  return inRange(value, BT_DESK_RANGE) ? null : `基準は ${BT_DESK_RANGE.min}〜${BT_DESK_RANGE.max} の整数 (dBm) で入れてください`
}

/** 保存してある設定。無い・読めない・範囲の外の値は既定にする */
export function loadBtSettings(): BtLoginSettings {
  let saved: Partial<BtLoginSettings> | null = null
  try { saved = JSON.parse(localStorage.getItem(BT_LOGIN_STORAGE_KEY) ?? 'null') }
  catch { /* 既定で始める */ }
  const { intervalSec, maxMisses } = BT_LOGIN_RANGES
  return {
    phone: saved?.phone?.address ? { address: saved.phone.address, name: saved.phone.name ?? '' } : null,
    deskMins: Object.fromEntries(Object.entries(saved?.deskMins ?? {}).filter(([, value]) => inRange(value, BT_DESK_RANGE))),
    intervalSec: inRange(saved?.intervalSec, intervalSec) ? saved.intervalSec : intervalSec.initial,
    maxMisses: inRange(saved?.maxMisses, maxMisses) ? saved.maxMisses : maxMisses.initial,
  }
}

/** いま選んである携帯の「机の上」の基準。使わなければ null */
export function btDeskMin({ phone, deskMins }: BtLoginSettings): number | null {
  return phone ? deskMins[phone.address] ?? null : null
}

export function saveBtSettings(settings: BtLoginSettings): void {
  try { localStorage.setItem(BT_LOGIN_STORAGE_KEY, JSON.stringify(settings)) }
  catch { /* 保存できなければ、次に開いたとき自動で入らないだけ */ }
}

/** やめた試作 (電波の強さで確かめる「スマホの近さ」) が残した設定。組の鍵が平文で入っているので消す */
export function removePrototypeSettings(): void {
  try { localStorage.removeItem('ble-presence:v1') }
  catch { /* localStorage が使えない環境には残っていない */ }
}

// --- QR でのペアリング (PC が出し、携帯の AlcoholChecker が読む) ---

const BT_PAIR_ORIGIN = 'https://alc.ippoan.org'
const BT_PAIR_PATH = '/bt-pair'
/** 大文字・コロン区切り */
const BT_ADDRESS_PATTERN = /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/
const BT_LOCAL_FAILED_MESSAGE = 'この PC の Bluetooth を読めませんでした'

/**
 * 読んだ QR がペアリング用なら PC のアドレス。`address` が null = ペアリング用だがアドレスの形が違う。
 * ペアリング用でなければ (端末登録の QR など) null
 */
export function parseBtPairQr(value: string): { address: string | null } | null {
  let url: URL
  try { url = new URL(value) }
  catch { return null }
  if (url.origin !== BT_PAIR_ORIGIN || url.pathname !== BT_PAIR_PATH) return null
  const address = url.searchParams.get('a') ?? ''
  return { address: BT_ADDRESS_PATTERN.test(address) ? address : null }
}

// --- 拡張 ---

/** この PC で使えないときの文言 (使えれば null) */
export function btLoginUnsupportedMessage(userAgent?: string): string | null {
  return isWindows7(userAgent) ? 'この PC では使えません' : null
}

export const BT_EXTENSION_ABSENT_MESSAGE = 'スマホを確かめる拡張が入っていないか、止まっています'
/** 1 回だけの時間切れ (次の回で自然に戻ることがある) */
export const BT_EXTENSION_SLOW_MESSAGE = '拡張から時間内に返事がありませんでした。少し待ってもう一度お試しください'
/** 時間切れが続いた */
export const BT_EXTENSION_TIMEOUT_MESSAGE = '拡張から時間内に返事がありませんでした。Chrome で chrome://extensions を開き、拡張を一度 OFF にして ON に戻してから、この画面を開き直してください'
export const BT_EXTENSION_OLD_MESSAGE = '拡張を新しくしてください (0.0.2 以上)'

/** 拡張の失敗。`absent` = 拡張が入っていない・止まっている */
export type BtFailure = { ok: false, absent: boolean, message: string }

/** 続けて時間切れになった回数 (同時に送った分は 1 回と数える) */
let timeouts = 0

async function askBt<T>(message: unknown, timeoutMs: number, fallback: string): Promise<{ ok: true, reply: T } | BtFailure> {
  const before = timeouts
  const outcome = await askExtension(message, timeoutMs, BT_LOGIN_EXTENSION_ID)
  timeouts = outcome.kind === 'timeout' ? before + 1 : 0
  if (outcome.kind === 'absent') return { ok: false, absent: true, message: BT_EXTENSION_ABSENT_MESSAGE }
  if (outcome.kind === 'timeout') return { ok: false, absent: false, message: before ? BT_EXTENSION_TIMEOUT_MESSAGE : BT_EXTENSION_SLOW_MESSAGE }
  const reply = outcome.reply as { ok?: boolean, error?: string } | null
  if (reply?.ok) return { ok: true, reply: reply as T }
  return { ok: false, absent: false, message: reply?.error === 'unknown' ? BT_EXTENSION_OLD_MESSAGE : reply?.error || fallback }
}

/** この PC の Bluetooth のアドレスと名前 */
export async function fetchBtLocal(): Promise<{ ok: true, address: string, name: string } | BtFailure> {
  const got = await askBt<{ address?: string, name?: string }>({ type: 'bt_local' }, BT_INFO_TIMEOUT_MS, BT_LOCAL_FAILED_MESSAGE)
  if (!got.ok) return got
  const { address, name } = got.reply
  if (!address || !BT_ADDRESS_PATTERN.test(address)) return { ok: false, absent: false, message: BT_LOCAL_FAILED_MESSAGE }
  return { ok: true, address, name: name ?? '' }
}

/** この PC のアドレスと名前を入れた、携帯に読ませる QR の中身 (秘密は載せない) */
export async function fetchBtPairUrl(): Promise<{ ok: true, url: string } | BtFailure> {
  const got = await fetchBtLocal()
  return got.ok ? { ok: true, url: `${BT_PAIR_ORIGIN}${BT_PAIR_PATH}?a=${got.address}&n=${encodeURIComponent(got.name)}` } : got
}

/** この PC とペアリング済みの機器の一覧 */
export async function fetchBtPaired(): Promise<{ ok: true, devices: BtPhone[] } | BtFailure> {
  const got = await askBt<{ devices?: BtPhone[] }>({ type: 'bt_paired' }, BT_INFO_TIMEOUT_MS, 'ペアリング済みの機器を読めませんでした')
  return got.ok ? { ok: true, devices: got.reply.devices ?? [] } : got
}

export type BtProbe = { ok: true, reachable: boolean } | BtFailure
/** 動いている呼び出し */
let probing: { address: string, result: Promise<BtProbe> } | null = null

/** いま携帯を呼び出しているか */
export const isBtProbing = () => probing !== null

/**
 * 携帯を 1 回呼び出す。**host に同時に 2 つ以上の呼び出しをさせない** — 同じ携帯を呼び出している途中なら
 * その結果を使い (ログインの見張りと電波の測定が重なったとき)、別の携帯なら終わるのを待ってから呼び出す
 */
export function probeBtPhone(address: string): Promise<BtProbe> {
  if (probing?.address === address) return probing.result
  const result = Promise.resolve(probing?.result)
    .then(() => probeOnce(address))
    .finally(() => { if (probing?.result === result) probing = null })
  probing = { address, result }
  return result
}

async function probeOnce(address: string): Promise<BtProbe> {
  const got = await askBt<{ reachable?: boolean }>({ type: 'bt_probe', address }, BT_PROBE_TIMEOUT_MS, '携帯を呼び出せませんでした')
  return got.ok ? { ok: true, reachable: got.reply.reachable === true } : got
}

// --- 電波の強さ (「机の上に限る」を使う人では、ログインの判定に使う) ---

/** 1 回に電波を待つ秒数 (携帯は呼び出されてから 8 秒間、電波を出す) */
const BT_SIGNAL_SECONDS = 12
/** `ble_ping` は待つ秒数にこれを足して待つ (拡張の側の待ちは +10 秒) */
const BT_PING_EXTRA_MS = 15_000
/**
 * 携帯の電波の中身: `ALCP` (4B) + 携帯の ID (8B) + 宛先 (8B) + 状態 (1B。アプリ 1.4.35 から。bit0 = 画面がついている)。16 進。
 * 状態の無い 20B (1.4.34 まで) も受ける
 */
const BT_ADVERT_PATTERN = /^414c4350[0-9a-f]{16}([0-9a-f]{16})([0-9a-f]{2})?$/

const bytesToHex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')

/** 携帯の電波に入る宛先: PC のアドレスの SHA-256 の先頭 8B (近くのほかの人の携帯を混ぜないため) */
export async function btSignalTarget(pcAddress: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pcAddress))
  return bytesToHex(new Uint8Array(digest).slice(0, 8))
}

export type BtSignal = {
  /** 電波を受けた / 呼び出しには応答したが電波が無い / 呼び出しに応答しない / 確かめられなかった */
  kind: 'received' | 'silent' | 'unreachable' | 'error'
  /** 呼び出しに応答したか (確かめられなければ null) */
  reachable: boolean | null
  /** 受けた電波の強さ (dBm)。無ければ null */
  strength: { median: number, min: number, max: number, count: number } | null
  /** 携帯の画面がついているか (古いアプリ・受けられなかったときは null) */
  screenOn: boolean | null
  /** `error` の理由 */
  message: string | null
  /** 拡張が居なかった */
  absent: boolean
}

/** 動いている測定 */
let measuring: { address: string, result: Promise<BtSignal> } | null = null

/** いま携帯の電波を測っているか */
export const isBtMeasuring = () => measuring !== null

/**
 * 電波を待ちながら携帯を呼び出し、自分の PC あての電波だけで強さを出す (約 12 秒)。
 * 同時には 1 つだけ — 重なり方は {@link probeBtPhone} と同じ (同じ携帯なら結果を使い、別の携帯なら待つ)
 */
export function measureBtSignal(phoneAddress: string, target: string): Promise<BtSignal> {
  if (measuring?.address === phoneAddress) return measuring.result
  const result = Promise.resolve(measuring?.result)
    .then(() => measureOnce(phoneAddress, target))
    .finally(() => { if (measuring?.result === result) measuring = null })
  measuring = { address: phoneAddress, result }
  return result
}

async function measureOnce(phoneAddress: string, target: string): Promise<BtSignal> {
  const nonce = bytesToHex(crypto.getRandomValues(new Uint8Array(8)))
  const [ping, probe] = await Promise.all([
    askBt<{ responses?: { rssi: number, data: string }[] }>({ type: 'ble_ping', nonce, seconds: BT_SIGNAL_SECONDS }, BT_SIGNAL_SECONDS * 1000 + BT_PING_EXTRA_MS, '電波を測れませんでした'),
    probeBtPhone(phoneAddress),
  ])
  const reachable = probe.ok ? probe.reachable : null
  const own = (ping.ok ? ping.reply.responses ?? [] : []).flatMap((r) => {
    const found = BT_ADVERT_PATTERN.exec(r.data.toLowerCase())
    return found?.[1] === target ? [{ rssi: r.rssi, state: found[2] }] : []
  })
  const rssi = own.map(r => r.rssi).sort((a, b) => a - b)
  if (rssi.length) {
    const median = (rssi[Math.floor((rssi.length - 1) / 2)]! + rssi[Math.floor(rssi.length / 2)]!) / 2
    // 受けた順に並んでいるので、途中で画面が変わったら最後の状態
    const state = own.at(-1)!.state
    const screenOn = state === undefined ? null : (Number.parseInt(state, 16) & 1) === 1
    return { kind: 'received', reachable, strength: { median, min: rssi[0]!, max: rssi.at(-1)!, count: rssi.length }, screenOn, message: null, absent: false }
  }
  const none = { reachable, strength: null, screenOn: null, absent: false }
  if (!probe.ok) return { ...none, kind: 'error', message: probe.message, absent: probe.absent }
  if (!probe.reachable) return { ...none, kind: 'unreachable', message: null }
  if (!ping.ok) return { ...none, kind: 'error', message: ping.message }
  return { ...none, kind: 'silent', message: null }
}

/** この PC の宛先 (分かっていれば)。受けられなかったら、Bluetooth の部品が替わったかもしれないので読み直す */
let pcTarget: string | null = null

/** この PC の宛先を調べるところから、携帯の電波を測る */
export async function measureBtPhone(phoneAddress: string): Promise<BtSignal> {
  if (!pcTarget) {
    const local = await fetchBtLocal()
    if (!local.ok) return { kind: 'error', reachable: null, strength: null, screenOn: null, message: local.message, absent: local.absent }
    pcTarget = await btSignalTarget(local.address)
  }
  const got = await measureBtSignal(phoneAddress, pcTarget)
  if (!got.strength) pcTarget = null
  return got
}

export const BT_SILENT_MESSAGE = '携帯は応答しましたが、電波を受けられませんでした。机の上に置いても続くときは、携帯のアプリを新しくしてください'

/** 携帯の場所。`desk` = 机の上、`near` = 応答はあるが机の上ではない、`gone` = 不在・確かめられない */
export type BtPlace = { place: 'desk' | 'near' | 'gone', message: string | null, absent: boolean }

/** 測った結果を、基準 (dBm) で分ける。呼び出しに応答が無くても、電波を受けていればその強さで決める */
export function judgeBtPlace(signal: BtSignal, deskMin: number): BtPlace {
  const { strength, reachable, message, absent } = signal
  if (strength) return { place: strength.median >= deskMin ? 'desk' : 'near', message: null, absent }
  return reachable
    ? { place: 'near', message: message ?? BT_SILENT_MESSAGE, absent }
    : { place: 'gone', message, absent }
}

// --- 「机の上に置いて合わせる」 ---

/** 測る回数と、要る「受けられた回」の数 */
export const BT_FIT_ROUNDS = 4
export const BT_FIT_NEEDED = 3
/** 一番低い中央値から引く余裕 (dB) */
const BT_FIT_MARGIN_DB = 3

/** 机の上で測った中央値から基準を決める。受けられた回が足りなければ null */
export function fitBtDeskMin(medians: readonly number[]): number | null {
  if (medians.length < BT_FIT_NEEDED) return null
  const value = Math.floor(Math.min(...medians) - BT_FIT_MARGIN_DB)
  return Math.min(BT_DESK_RANGE.max, Math.max(BT_DESK_RANGE.min, value))
}

// --- auth-worker (`/bt-login/*`) ---

const endpoint = (authWorkerUrl: string, path: string) => `${authWorkerUrl.replace(/\/$/, '')}/bt-login/${path}`

export type BtToken =
  | { kind: 'ok', token: string, /** token の残り (ms) */ ttlMs: number, /** 覚えたログインが切れる時刻 (ms epoch) */ sessionExpiresAtMs: number }
  /** 覚えたログインが無い・切れた・拒否された */
  | { kind: 'none' }
  /** auth-worker がまだこの口を持っていない */
  | { kind: 'unavailable' }

/** token を貰う。通信などの一時的な失敗は投げる */
export async function fetchBtToken(authWorkerUrl: string): Promise<BtToken> {
  const res = await fetch(endpoint(authWorkerUrl, 'token'), withTimeout({ method: 'POST', credentials: 'include' }, AUTH_WORKER_FETCH_TIMEOUT_MS))
  if (res.status === 401) return { kind: 'none' }
  if (res.status === 404) return { kind: 'unavailable' }
  if (!res.ok) throw new Error(`bt-login http ${res.status}`)
  const body = await res.json() as { access_token: string, expires_in: number, session_expires_at: number }
  return { kind: 'ok', token: body.access_token, ttlMs: body.expires_in * 1000, sessionExpiresAtMs: body.session_expires_at * 1000 }
}

/** 覚えたログインを終える (サーバーの記録と cookie を消す) */
export function endBtSession(authWorkerUrl: string): void {
  // この後ページを離れても届くように keepalive
  void fetch(endpoint(authWorkerUrl, 'end'), { method: 'POST', credentials: 'include', keepalive: true }).catch(() => {})
}
