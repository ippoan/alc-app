/**
 * 「スマホでログイン」の通信と設定 (Refs ippoan/alc-app#1228)。見張りの本体は `useBtLogin`。
 *
 * 個人の Windows PC で、ペアリング済みの携帯が Bluetooth の呼び出しに応答する間だけログインを保つ。
 * 流れ: この画面 → 拡張 ble-presence-pc (`BT_LOGIN_EXTENSION_ID`) → 同じ PC の host が携帯を呼び出す →
 * 応答したら auth-worker の `/bt-login/token` から短い token (10 分) を貰う。
 *
 * 拡張とのメッセージ (失敗はどれも `{ ok: false, error: '<日本語>' }`、知らない type は `error: 'unknown'` = 古い拡張):
 * - `{ type: 'bt_paired' }` → `{ ok: true, devices: [{ address, name }] }`
 * - `{ type: 'bt_probe', address }` → `{ ok: true, reachable, ms }`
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
/** `bt_paired` の待ち時間 (host の起動を含む) */
export const BT_PAIRED_TIMEOUT_MS = 10_000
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

export type BtPhone = { address: string, name: string }
export type BtLoginSettings = {
  /** この PC で「有効にする」を押してある携帯。null なら何もしない */
  phone: BtPhone | null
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

/** 保存してある設定。無い・読めない・範囲の外の値は既定にする */
export function loadBtSettings(): BtLoginSettings {
  let saved: Partial<BtLoginSettings> | null = null
  try { saved = JSON.parse(localStorage.getItem(BT_LOGIN_STORAGE_KEY) ?? 'null') }
  catch { /* 既定で始める */ }
  const { intervalSec, maxMisses } = BT_LOGIN_RANGES
  return {
    phone: saved?.phone?.address ? { address: saved.phone.address, name: saved.phone.name ?? '' } : null,
    intervalSec: inRange(saved?.intervalSec, intervalSec) ? saved.intervalSec : intervalSec.initial,
    maxMisses: inRange(saved?.maxMisses, maxMisses) ? saved.maxMisses : maxMisses.initial,
  }
}

export function saveBtSettings(settings: BtLoginSettings): void {
  try { localStorage.setItem(BT_LOGIN_STORAGE_KEY, JSON.stringify(settings)) }
  catch { /* 保存できなければ、次に開いたとき自動で入らないだけ */ }
}

// --- 拡張 ---

/** この PC で使えないときの文言 (使えれば null) */
export function btLoginUnsupportedMessage(userAgent?: string): string | null {
  return isWindows7(userAgent) ? 'この PC では使えません' : null
}

export const BT_EXTENSION_ABSENT_MESSAGE = 'スマホを確かめる拡張が入っていないか、止まっています'
export const BT_EXTENSION_TIMEOUT_MESSAGE = '拡張から時間内に返事がありませんでした。Chrome で chrome://extensions を開き、拡張を一度 OFF にして ON に戻してから、この画面を開き直してください'
export const BT_EXTENSION_OLD_MESSAGE = '拡張を新しくしてください (0.0.2 以上)'

/** 拡張の失敗。`absent` = 拡張が入っていない・止まっている */
export type BtFailure = { ok: false, absent: boolean, message: string }

async function askBt<T>(message: unknown, timeoutMs: number, fallback: string): Promise<{ ok: true, reply: T } | BtFailure> {
  const outcome = await askExtension(message, timeoutMs, BT_LOGIN_EXTENSION_ID)
  if (outcome.kind === 'absent') return { ok: false, absent: true, message: BT_EXTENSION_ABSENT_MESSAGE }
  if (outcome.kind === 'timeout') return { ok: false, absent: false, message: BT_EXTENSION_TIMEOUT_MESSAGE }
  const reply = outcome.reply as { ok?: boolean, error?: string } | null
  if (reply?.ok) return { ok: true, reply: reply as T }
  return { ok: false, absent: false, message: reply?.error === 'unknown' ? BT_EXTENSION_OLD_MESSAGE : reply?.error || fallback }
}

/** この PC とペアリング済みの機器の一覧 */
export async function fetchBtPaired(): Promise<{ ok: true, devices: BtPhone[] } | BtFailure> {
  const got = await askBt<{ devices?: BtPhone[] }>({ type: 'bt_paired' }, BT_PAIRED_TIMEOUT_MS, 'ペアリング済みの機器を読めませんでした')
  return got.ok ? { ok: true, devices: got.reply.devices ?? [] } : got
}

/** 携帯を 1 回呼び出す */
export async function probeBtPhone(address: string): Promise<{ ok: true, reachable: boolean } | BtFailure> {
  const got = await askBt<{ reachable?: boolean }>({ type: 'bt_probe', address }, BT_PROBE_TIMEOUT_MS, '携帯を呼び出せませんでした')
  return got.ok ? { ok: true, reachable: got.reply.reachable === true } : got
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
