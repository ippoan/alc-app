/**
 * 「携帯で点呼」の計算と設定 (Refs ippoan/alc-app#1237)。
 *
 * 点呼端末が拡張 alc-cam でビーコンを出し続け、机に置いた本人の携帯が答える。答えが誰のものかはサーバーだけが
 * 確かめられる (携帯の鍵はサーバーが導く。画面にも端末にも置かない)。
 * 設定はこの PC の localStorage に持ち、既定はオフ。**有効にして基準を合わせるまで、拡張にもサーバーにも何も送らない**
 */
import { verifyPhoneTenkoAnswers, type PhoneTenkoPerson, type PhoneTenkoValue } from '~/utils/api'
import { requestExtension } from '~/utils/alc-cam-extension'
import { BT_DESK_RANGE } from '~/utils/bt-login'
import { median } from '~/utils/median'

// --- 設定 (この PC) ---

export const PHONE_TENKO_STORAGE_KEY = 'phone-tenko:v1'
export type PhoneTenkoSettings = {
  /** 「携帯で点呼をこの端末で使う」 */
  enabled: boolean
  /** 「机の上」と見る電波の強さ (dBm、これ以上)。合わせていなければ null */
  deskMin: number | null
}

/** 保存してある設定。無い・読めない・範囲の外の値はオフ・合わせていない扱い */
export function loadPhoneTenkoSettings(): PhoneTenkoSettings {
  let saved: Partial<PhoneTenkoSettings> | null = null
  try { saved = JSON.parse(localStorage.getItem(PHONE_TENKO_STORAGE_KEY) ?? 'null') }
  catch { /* オフで始める */ }
  const min = saved?.deskMin
  return {
    enabled: saved?.enabled === true,
    deskMin: Number.isInteger(min) && min! >= BT_DESK_RANGE.min && min! <= BT_DESK_RANGE.max ? min! : null,
  }
}

export function savePhoneTenkoSettings(settings: PhoneTenkoSettings): void {
  try { localStorage.setItem(PHONE_TENKO_STORAGE_KEY, JSON.stringify(settings)) }
  catch { /* 保存できなければ、次に開いたときオフに戻るだけ */ }
}

/** この端末の「机の上」の基準。使わない・まだ合わせていない端末は null (= 携帯で点呼を出さない) */
export function phoneTenkoDeskMin({ enabled, deskMin }: PhoneTenkoSettings): number | null {
  return enabled ? deskMin : null
}

// --- 登録の QR ---

const REGISTER_ORIGIN = 'https://alc.ippoan.org'
const REGISTER_PATH = '/phone-tenko-register'

export function phoneTenkoRegisterUrl(code: string): string {
  return `${REGISTER_ORIGIN}${REGISTER_PATH}?c=${encodeURIComponent(code)}`
}

/** 読んだ QR が登録用ならコード (`code` が空 = 登録用だが中身が無い)。登録用でなければ null */
export function parsePhoneTenkoQr(value: string): { code: string } | null {
  let url: URL
  try { url = new URL(value) }
  catch { return null }
  if (url.origin !== REGISTER_ORIGIN || url.pathname !== REGISTER_PATH) return null
  return { code: url.searchParams.get('c') ?? '' }
}

// --- 携帯のアプリの橋 ---

export type PhoneTenkoBridge = {
  setPhoneTenkoKey: (tenantId: string, phoneId: string, keyBase64: string) => void
  unregisterPhoneTenko: () => void
  getPhoneTenkoState: () => string
  getDeviceModel?: () => string
}
export type PhoneTenkoState = { registered: boolean, listening: boolean, message: string | null }
export type PhoneTenkoResult = { action: 'register' | 'unregister', ok: boolean, message: string | null }

/** 「携帯で点呼」に対応したアプリの橋。アプリでない・古いアプリは null */
export function phoneTenkoBridge(): PhoneTenkoBridge | null {
  const android = (window as unknown as { Android?: Partial<PhoneTenkoBridge> }).Android
  return android?.setPhoneTenkoKey && android.unregisterPhoneTenko && android.getPhoneTenkoState ? android as PhoneTenkoBridge : null
}

export function readPhoneTenkoState(bridge: PhoneTenkoBridge): PhoneTenkoState {
  try {
    const { registered, listening, message } = JSON.parse(bridge.getPhoneTenkoState()) as Partial<PhoneTenkoState>
    return { registered: registered === true, listening: listening === true, message: message || null }
  }
  catch {
    return { registered: false, listening: false, message: '登録の状態を読めませんでした。アプリを開き直してください' }
  }
}

// --- 拡張 alc-cam ---

/** 拡張が host を 1 回起動して答える (拡張の側の待ちは 10 秒) */
const STATUS_TIMEOUT_MS = 15_000
export const PHONE_TENKO_EXTENSION_MESSAGE = 'この PC の拡張 (alc-cam) につながりません。拡張が入っていて新しいか確かめ、続くときは PC を再起動してください'

/** 拡張からの理由のうち、画面に出せるもの (内部の部品の話は、することに言い換える) */
export function phoneTenkoReason(message: unknown): string {
  return typeof message === 'string' && message && !/host/i.test(message) ? message : PHONE_TENKO_EXTENSION_MESSAGE
}

/** この PC で使えるか。`unusable` = 使えない PC・拡張につながらない、`message` は出す理由 (使えても Bluetooth がオフ等で在る) */
export async function fetchPhoneTenkoStatus(): Promise<{ usable: boolean, message: string | null }> {
  const reply = await requestExtension({ type: 'phone_tenko_status' }, STATUS_TIMEOUT_MS) as { ok?: boolean, supported?: boolean, message?: string | null } | null
  if (!reply?.ok) return { usable: false, message: PHONE_TENKO_EXTENSION_MESSAGE }
  if (!reply.supported) return { usable: false, message: reply.message ? phoneTenkoReason(reply.message) : 'この PC では使えません' }
  return { usable: true, message: reply.message ? phoneTenkoReason(reply.message) : null }
}

/** 拡張が 1 秒ごとにまとめて返す、携帯の答え */
export type PhoneAnswer = {
  value: string
  /** 値を替えた直後だけ、その前の値 (答えはどちらへのものか分からない) */
  prev_value: string | null
  /** bit7 = 画面オン、bit0-6 = 電池 % */
  status: number
  nonce: string
  /** 署名。答えを出し始めるたびに変わるので、1 回の答え (約 8 秒) の見分けにも使う */
  mac: string
  count: number
  rssi: number
  /** この PC の unix ミリ秒 */
  last_ms: number
}

/** サーバーの値の期間を、この PC の時計に直す */
export function toPcClock(values: readonly PhoneTenkoValue[], serverNowMs: number, pcNowMs: number): PhoneTenkoValue[] {
  const shift = pcNowMs - serverNowMs
  return values.map(v => ({ value: v.value, from_ms: v.from_ms + shift, until_ms: v.until_ms + shift }))
}

/** 1 回の検算に載せられる件数 (サーバーの上限) */
const VERIFY_MAX = 100

/** 答えをサーバーで検算し、`mac` → 本人。通らなかった答えは入らない */
export async function verifyPhoneAnswers(answers: readonly PhoneAnswer[]): Promise<Map<string, PhoneTenkoPerson>> {
  const tries = answers.flatMap(({ value, prev_value, status, nonce, mac }) =>
    (prev_value ? [value, prev_value] : [value]).map(v => ({ value: v, status, nonce, mac })))
  const people = new Map<string, PhoneTenkoPerson>()
  for (let i = 0; i < tries.length; i += VERIFY_MAX) {
    const part = tries.slice(i, i + VERIFY_MAX)
    for (const { index, employee_id, name, nfc_id } of await verifyPhoneTenkoAnswers(part)) {
      const answer = part[index]
      if (answer) people.set(answer.mac, { employee_id, name, nfc_id })
    }
  }
  return people
}

// --- 点呼の画面のリストと、進んでよいかの判定 ---

/** 直近これだけの間に答えた人をリストに出す */
export const PHONE_LIST_MS = 40_000
/** 選ぶ前に受けた答えは、これより新しいものだけを使う */
export const PHONE_FRESH_MS = 10_000
/** 強さは、最後のこれだけの間の中央値で見る */
const LEVEL_MS = 3000

/** 1 回の答え (約 8 秒続く) */
export type PhoneBurst = {
  answer: PhoneAnswer
  heard: { at: number, rssi: number }[]
  /** 検算の結果。まだなら undefined、通らなかったら null */
  person?: PhoneTenkoPerson | null
}

/** 受けた答えを足し、古くなった分を捨てる */
export function addPhoneAnswers(bursts: Map<string, PhoneBurst>, answers: readonly PhoneAnswer[], now: number): void {
  for (const answer of answers) {
    const burst = bursts.get(answer.mac) ?? { answer, heard: [] }
    burst.heard.push({ at: answer.last_ms, rssi: answer.rssi })
    bursts.set(answer.mac, burst)
  }
  for (const [mac, burst] of bursts) if (now - lastHeard(burst) > PHONE_LIST_MS) bursts.delete(mac)
}

const lastHeard = ({ heard }: PhoneBurst) => Math.max(...heard.map(h => h.at))

/** `since` 以後に受けた分の、いちばん新しい強さ。受けていなければ null */
export function phoneLevel(burst: PhoneBurst, since: number): number | null {
  const from = Math.max(since, lastHeard(burst) - LEVEL_MS)
  return median(burst.heard.filter(h => h.at >= from).map(h => h.rssi))
}

export type PhonePerson = PhoneTenkoPerson & { onDesk: boolean }

/** リストに出す人 (携帯でなく人で数える)。並びは最初に答えた順のまま変えない */
export function phonePeople(bursts: ReadonlyMap<string, PhoneBurst>, deskMin: number, now: number): PhonePerson[] {
  const people = new Map<string, { person: PhoneTenkoPerson, bursts: PhoneBurst[] }>()
  for (const burst of bursts.values()) {
    if (!burst.person || now - lastHeard(burst) > PHONE_LIST_MS) continue
    const row = people.get(burst.person.employee_id) ?? { person: burst.person, bursts: [] }
    row.bursts.push(burst)
    people.set(burst.person.employee_id, row)
  }
  return [...people.values()].map(({ person, bursts: own }) => {
    // 同じ人の 2 台は強いほう。前の答えの強さは、いまの場所ではないので見ない
    const since = Math.max(...own.map(lastHeard)) - PHONE_FRESH_MS
    return { ...person, onDesk: own.some(b => (phoneLevel(b, since) ?? -Infinity) >= deskMin) }
  })
}

/** `since` 以後の強さが基準以上の答えのうち、その人のもの (持ち主をまだ確かめていない答えも入れる) */
export function deskBursts(bursts: ReadonlyMap<string, PhoneBurst>, employeeId: string, deskMin: number, since: number): PhoneBurst[] {
  return [...bursts.values()].filter(b =>
    (b.person === undefined || b.person?.employee_id === employeeId) && (phoneLevel(b, since) ?? -Infinity) >= deskMin)
}

/** 診断ログの 1 行。★ `/device-log` は認証が無いので、人・携帯の ID・名前・署名は書かない */
export function phoneTenkoLogLine(got: {
  result: 'ok' | 'timeout' | 'closed'
  /** ボタンを押してから、最初の名前が出るまで / 選んでから進む (やめる) まで (ms)。無ければ null */
  listMs: number | null
  waitMs: number | null
  /** 進むのに使った答え */
  used: { level: number, status: number } | null
}): string {
  const sec = (ms: number | null) => ms === null ? '-' : (ms / 1000).toFixed(1)
  const used = got.used
    ? ` rssi=${got.used.level} screen=${got.used.status & 0x80 ? 'on' : 'off'} battery=${got.used.status & 0x7F}`
    : ''
  return `PC PHONE-TENKO result=${got.result} list_s=${sec(got.listMs)} wait_s=${sec(got.waitMs)}${used}`
}
