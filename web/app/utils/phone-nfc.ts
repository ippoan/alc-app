/**
 * 「携帯をかざして点呼」の判定と設定 (Refs ippoan/alc-app#1250)。
 *
 * 読み取り機 (Vein Station) にかざした携帯の答え (`EVT PHONE`) をサーバーで検算し、名前を選ばずに測定へ進む。
 * 値・署名・検算の口は「携帯で点呼」(`utils/phone-tenko`) と同じ。違うのは、電波の強さを見ないことだけ。
 * 携帯の中の Suica も一緒に読めることがあるので、それをカードとして扱わないための判定もここに置く。
 *
 * ★ 値・乱数・署名・カードの番号とそのハッシュ・社員の ID・名前は、ログにも警告にも出さない
 */

// --- 設定 (この PC。既定はオン。効くのは、携帯に聞ける読み取り機がつながっているときだけ: `usePhoneNfcSetting` の `active`) ---

export const PHONE_NFC_STORAGE_KEY = 'phone-nfc:v1'

export function loadPhoneNfcEnabled(): boolean {
  try { return localStorage.getItem(PHONE_NFC_STORAGE_KEY) !== 'off' }
  catch { return true }
}

export function savePhoneNfcEnabled(enabled: boolean): void {
  try { localStorage.setItem(PHONE_NFC_STORAGE_KEY, enabled ? 'on' : 'off') }
  catch { /* 保存できなければ、次に開いたときオンに戻るだけ */ }
}

// --- 時間 ---

/** 検算を待つ上限。過ぎた返事では始めない */
export const PHONE_NFC_VERIFY_MS = 2000
/** 検算の間に預かったカードで測定を始めてよいのは、読んでからこれだけの間 */
export const PHONE_NFC_HOLD_MS = 3000
/** 検算が通った後、これだけの間に届いたカードは「携帯と一緒に読めたもの」とみなす */
export const PHONE_NFC_COMPANION_MS = 2000
/** 測定が終わった人の携帯が置いたままのとき、これだけの間は自動で始めない */
export const PHONE_NFC_REST_MS = 60_000

export const PHONE_NFC_MISMATCH_MESSAGE = 'カードと携帯の人が違います。もう一度、1 人ずつかざしてください'
export const PHONE_NFC_AGAIN_MESSAGE = '携帯をもう一度かざしてください'
/** 携帯をかざして点呼を使わない端末で、携帯の中のカードだけが読めた */
export const PHONE_CARD_ONLY_MESSAGE = 'この携帯の交通系 IC は登録されていません。免許証か、登録済みのカードをかざしてください'
export const PHONE_NFC_FAILED_MESSAGE = '携帯を確かめられませんでした。もう一度かざしてください'

/** 直前に測定が終わった人。タブを移ると点呼の部品は作り直されるので、部品の外で持つ (保存はしない。読み直しで消えてよい) */
let lastMeasured: { employeeId: string, at: number } | null = null

/** 測定が終わった (結果まで進んだ・途中でやめた・途中で画面を離れた) */
export function notePhoneNfcMeasured(employeeId: string, now: number): void {
  lastMeasured = { employeeId, at: now }
}

/** 測定が終わったばかりの人か。携帯を置いたままのことがあるので、自動で始めずに名前を確かめる */
export function needsPhoneNfcConfirm(employeeId: string, now: number): boolean {
  return lastMeasured?.employeeId === employeeId && now - lastMeasured.at < PHONE_NFC_REST_MS
}

// --- 読み取り機とのやりとり ---

/** 携帯の答え (検算の口に送る形) */
export type PhoneNfcAnswer = { value: string, status: number, nonce: string, mac: string }

/** `EVT PHONE <値 16 + 状態 2 + 乱数 8 + 署名 24 = 50 桁>` の引数。形が違えば null */
export function parsePhoneNfcAnswer(args: readonly string[]): PhoneNfcAnswer | null {
  const m = /^([0-9a-f]{16})([0-9a-f]{2})([0-9a-f]{8})([0-9a-f]{24})$/i.exec(args.join(' ').trim())
  if (!m) return null
  const [value, status, nonce, mac] = m.slice(1).map(s => s.toLowerCase()) as [string, string, string, string]
  return { value, status: Number.parseInt(status, 16), nonce, mac }
}

/**
 * 値の期限を、これだけ延ばして渡す。次の値は期限の後の巡り (1 秒ごと) で送るので、期限ちょうどだと毎分とぎれる。
 * サーバーは前の 2 分ぶんまで受けるので、検算は通る
 */
const VALUE_GRACE_MS = 5000

/** 機体へ渡す残り秒 (1〜300) */
export function phoneNfcValueSeconds(untilMs: number, now: number): number {
  return Math.min(300, Math.max(1, Math.floor((untilMs + VALUE_GRACE_MS - now) / 1000)))
}

// --- 携帯と一緒に読めたカード ---

/** カードの持ち主の照会の結果 (`useHubTimecardPunch` の照会のうち、ここで見る分)。まだなら undefined */
export type CompanionResult = { kind: 'found', employeeId: string } | { kind: 'not-found' | 'unavailable' } | undefined

/**
 * 一緒に読めたカードの見きわめ。
 * - `mismatch`: 別の人の登録済みカードが在った (期限を待たずに分かる)
 * - `wait`: まだ決まらない (届くかもしれない / 照会の途中)
 * - 数: 同じ人の登録済みカードの番号 (打刻に使う)。無ければ -1。照会できない・未登録のカードは見ない
 * @param closed もう新しいカードは入らない
 */
export function judgeCompanions(employeeId: string, results: readonly CompanionResult[], closed: boolean): 'mismatch' | 'wait' | number {
  if (results.some(r => r?.kind === 'found' && r.employeeId !== employeeId)) return 'mismatch'
  if (!closed || results.includes(undefined)) return 'wait'
  return results.findIndex(r => r?.kind === 'found')
}

// --- 携帯の中の Suica を覚える ---
// 検算の通った携帯と一緒に、別々の 2 回読めた、台帳に無いカード。次からそれだけが読めても、未登録のカードとして打刻しない。
// 1 回だけでは覚えない (たまたま重なった、ふつうの未登録のカードかもしれない)。1 回目の控えも同じ上限・期限で持つ。
// 覚えたらサーバーにも送る (`useHubTimecardPunch`)。ふだんの見分けはサーバーの答えで、ここは照会できないときの控え。
// 番号そのものは残さず、この PC だけの塩を混ぜたハッシュで残す。★ 使う側は、必ず先に台帳を見る

export const PHONE_CARDS_STORAGE_KEY = 'phone-nfc:cards:v1'
const PHONE_CARDS_MAX = 500
const PHONE_CARDS_KEEP_MS = 90 * 24 * 60 * 60 * 1000

/** ハッシュ → [最後に読めた時刻, 一緒に読めた回数 (1 = 控えだけ、2 = 覚えた)] */
type PhoneCards = { salt: string, seen: Record<string, [at: number, times: number]> }

const toHex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')

/** 覚えてあるカード (90 日使っていない分は除く)。無い・読めないときは新しい塩で始める */
function loadPhoneCards(now: number): PhoneCards {
  let saved: Partial<PhoneCards> | null = null
  try { saved = JSON.parse(localStorage.getItem(PHONE_CARDS_STORAGE_KEY) ?? 'null') }
  catch { /* 覚えていないものとして始める */ }
  if (typeof saved?.salt !== 'string' || !saved.salt || typeof saved.seen !== 'object' || !saved.seen) {
    return { salt: toHex(crypto.getRandomValues(new Uint8Array(16))), seen: {} }
  }
  const alive = Object.entries(saved.seen).filter(([, card]) => Array.isArray(card) && now - card[0] < PHONE_CARDS_KEEP_MS)
  return { salt: saved.salt, seen: Object.fromEntries(alive) }
}

/** 新しい順に最大 500 件を残す */
function savePhoneCards({ salt, seen }: PhoneCards): void {
  const kept = Object.entries(seen).sort(([, [a]], [, [b]]) => b - a).slice(0, PHONE_CARDS_MAX)
  try { localStorage.setItem(PHONE_CARDS_STORAGE_KEY, JSON.stringify({ salt, seen: Object.fromEntries(kept) })) }
  catch { /* 覚えられなければ、今までどおり未登録のカードとして扱うだけ */ }
}

async function phoneCardHash(salt: string, cardId: string): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${salt}:${cardId.toUpperCase()}`))))
}

/** ハッシュを計算し、書く直前に読み直す (計算を待つ間に別のカードを覚えていても消さない) */
async function readPhoneCard(cardId: string, now: number): Promise<{ cards: PhoneCards, hash: string, times: number }> {
  const { salt } = loadPhoneCards(now)
  const hash = await phoneCardHash(salt, cardId)
  const latest = loadPhoneCards(now)
  const cards = latest.salt === salt ? latest : { salt, seen: {} }
  return { cards, hash, times: cards.seen[hash]?.[1] ?? 0 }
}

/** 検算の通った携帯と一緒に読めた。別々の 2 回目からは true (携帯の中のカードとして覚えた) */
export async function rememberPhoneCard(cardId: string, now: number): Promise<boolean> {
  const { cards, hash, times } = await readPhoneCard(cardId, now)
  cards.seen[hash] = [now, Math.min(times + 1, 2)]
  savePhoneCards(cards)
  return times >= 1
}

/** 携帯の中のカードではなくなった (携帯の登録を消した) ので、覚えたものだけ忘れる。1 回目の控えは残す */
export async function forgetPhoneCard(cardId: string, now: number): Promise<void> {
  const { cards, hash, times } = await readPhoneCard(cardId, now)
  if (times < 2) return
  delete cards.seen[hash]
  savePhoneCards(cards)
}

/** 覚えてある携帯の中のカードか。覚えていれば、使った日を今日にする */
export async function isPhoneCard(cardId: string, now: number): Promise<boolean> {
  const { cards, hash, times } = await readPhoneCard(cardId, now)
  if (times < 2) return false
  cards.seen[hash] = [now, times]
  savePhoneCards(cards)
  return true
}
