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
  /** 携帯の状態。★ 新しいアプリでは暗号化されているので、検算へ送るだけ。記録には検算の応答の `status` を使う */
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
    for (const { index, ...person } of await verifyPhoneTenkoAnswers(part)) {
      const answer = part[index]
      if (answer) people.set(answer.mac, person)
    }
  }
  return people
}

// --- ためた答えから、近くの人と机の上の人を決める ---

/** 最後に答えてからこれだけの間は「まだ居る」と見る (答えの間隔は長くて 30 秒ほど。その間に名前を消さない) */
const KEEP_MS = 40_000
/** 強さは、最後のこれだけの間の中央値で見る */
const LEVEL_MS = 3000
/** 机の上と見た携帯は、基準をこれだけ下回るか、基準未満がこれだけ続くまで、机の上のままにする (名前をちらつかせない) */
const LEAVE_DB = 3
const LEAVE_MS = 2000
/** 待っている人の携帯を「机に置いた」と見るのに要る標本の数 (1 秒に 1 つ) */
const STEADY_SAMPLES = 3

type Sample = { at: number, rssi: number }

/** 1 回の答え (約 8 秒続く) */
export type PhoneBurst = {
  answer: PhoneAnswer
  heard: Sample[]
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
  for (const [mac, burst] of bursts) if (now - lastHeard(burst.heard) > KEEP_MS) bursts.delete(mac)
}

const lastHeard = (heard: readonly Sample[]) => Math.max(...heard.map(h => h.at))

/** 最後の 3 秒の標本 */
function latestSamples(heard: readonly Sample[]): Sample[] {
  const from = lastHeard(heard) - LEVEL_MS
  return heard.filter(h => h.at >= from)
}

const levelOf = (samples: readonly Sample[]) => median(samples.map(h => h.rssi))!

/** まだ持ち主を確かめていない答え。離れた所の答えも先に確かめておき、置いた時点で通信を待たずに名前を出す */
export function unverifiedAnswers(bursts: ReadonlyMap<string, PhoneBurst>, now: number): PhoneBurst[] {
  return [...bursts.values()].filter(b => b.person === undefined && now - lastHeard(b.heard) <= KEEP_MS)
}

/** 携帯 1 台のいまの様子 */
export type NearbyPhone = {
  person: PhoneTenkoPerson
  /** いちばん新しい答え */
  burst: PhoneBurst
  lastMs: number
  level: number
  onDesk: boolean
  /** 基準を下回り始めた時刻。基準以上なら null */
  belowSince: number | null
}

/**
 * 近くの携帯 (印 `handle` → 様子)。携帯ごとにいちばん新しい答えだけを見る。
 * `onDesk` (名前を出すか) は、基準以上で入り、出るのは「基準 − 3 dB 未満」か基準未満が 2 秒続いたとき。
 * ★ この余裕は表示だけに使う。進んでよいかは `level` で見る
 * @param before 前の様子 (机の上から出る側の余裕に使う)
 */
export function trackPhones(before: ReadonlyMap<string, NearbyPhone>, bursts: ReadonlyMap<string, PhoneBurst>, deskMin: number, now: number): Map<string, NearbyPhone> {
  const phones = new Map<string, NearbyPhone>()
  for (const burst of bursts.values()) {
    const { person, heard } = burst
    const lastMs = lastHeard(heard)
    if (!person || now - lastMs > KEEP_MS || lastMs < (phones.get(person.handle)?.lastMs ?? 0)) continue
    const was = before.get(person.handle)
    const level = levelOf(latestSamples(heard))
    const belowSince = level >= deskMin ? null : was?.belowSince ?? now
    const stays = was?.onDesk === true && belowSince !== null && level >= deskMin - LEAVE_DB && now - belowSince < LEAVE_MS
    phones.set(person.handle, { person, burst, lastMs, level, onDesk: belowSince === null || stays, belowSince })
  }
  return phones
}

/** 近くの人を、携帯でなく人で数える。2 台以上持つ人は、机の上の携帯・強い携帯の順に 1 台を採る */
export function nearbyPeople(phones: ReadonlyMap<string, NearbyPhone>): NearbyPhone[] {
  const people = new Map<string, NearbyPhone>()
  for (const phone of phones.values()) {
    const best = people.get(phone.person.employee_id)
    const better = !best || (phone.onDesk === best.onDesk ? phone.level > best.level : phone.onDesk)
    if (better) people.set(phone.person.employee_id, phone)
  }
  return [...people.values()]
}

/** 待っている人の携帯の `since` 以後の様子 */
export type WaitedPhone = {
  /** 机に置いたと見てよいか: 同じ携帯の、3 秒の間の標本 3 つ以上の中央値が基準以上 (そばを通っただけでは進めない) */
  steady: boolean
  /** 受けた最大の強さ。受けていなければ null */
  max: number | null
}

export function waitedPhone(bursts: ReadonlyMap<string, PhoneBurst>, employeeId: string, deskMin: number, since: number): WaitedPhone {
  const phones = new Map<string, Sample[]>()
  for (const { person, heard } of bursts.values()) {
    if (person?.employee_id !== employeeId) continue
    const fresh = heard.filter(h => h.at >= since)
    if (fresh.length) phones.set(person.handle, [...(phones.get(person.handle) ?? []), ...fresh])
  }
  const all = [...phones.values()]
  return {
    steady: all.map(latestSamples).some(s => s.length >= STEADY_SAMPLES && levelOf(s) >= deskMin),
    max: all.length ? Math.max(...all.flat().map(h => h.rssi)) : null,
  }
}

// --- 診断ログ。★ `/device-log` は認証が無いので、人・携帯の ID や印・名前・署名は書かない ---

const seconds = (ms: number | null) => ms === null ? '-' : (ms / 1000).toFixed(1)

/** 進もうとしたときの答え */
export type PhonePress = {
  /** 置いて出た名前から押したか、「探す」からか */
  from: 'desk' | 'find'
  /** 最初に電波を受けてから名前が出るまで (ms)。「探す」からは null */
  nameMs: number | null
  /** 答えの古さ (ms) */
  ageMs: number
  level: number
  /** 検算の応答の状態 (bit7 = 画面オン、bit0-6 = 電池 %)。応答に無い・検算を通らなかったら undefined */
  status: number | undefined
}

/** 進んだ / 登録が無かった / 通信できなかった / 途中で弱くなり待ちに戻った / やめた */
export type PhonePressResult = 'ok' | 'gone' | 'offline' | 'weak' | 'closed'

/** 進もうとしたとき 1 回に 1 行 */
export function phonePressLogLine(result: PhonePressResult, { from, nameMs, ageMs, level, status }: PhonePress): string {
  const state = status === undefined ? 'screen=- battery=-' : `screen=${status & 0x80 ? 'on' : 'off'} battery=${status & 0x7F}`
  return `PC PHONE-TENKO result=${result} from=${from} name_s=${seconds(nameMs)} age_s=${seconds(ageMs)} rssi=${level} ${state}`
}

/** 「探す」から選んで待った結果 */
export function phoneWaitLogLine(result: 'ok' | 'timeout' | 'closed', waitMs: number, max: number | null): string {
  return `PC PHONE-TENKO wait=${result} wait_s=${seconds(waitMs)} max_rssi=${max ?? '-'}`
}

/** 電波を出し始めてから最初の答えを受けるまで (1 度も受けずに止まったら null) */
export function phoneFirstAnswerLogLine(ms: number | null): string {
  return `PC PHONE-TENKO first_answer_s=${seconds(ms)}`
}

/** 通常点呼の画面を開いてから最初の名前が出るまで (1 度も出ずに離れたら null) */
export function phoneFirstNameLogLine(ms: number | null): string {
  return `PC PHONE-TENKO first_name_s=${seconds(ms)}`
}

/** ためた答えを捨てた理由: PC の時計が変わった / 使う画面が無くなった / 会社・ログインが変わった */
export type PhoneResetReason = 'clock' | 'stop' | 'account'
export function phoneResetLogLine(reason: PhoneResetReason, dropped: number): string {
  return `PC PHONE-TENKO reset=${reason} dropped=${dropped}`
}
