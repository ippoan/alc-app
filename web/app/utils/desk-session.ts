/**
 * 点呼受付の「翌朝まで保つ」Google ログインの通信 (サーバー側は auth-worker の `lib/desk-session.ts`)。
 *
 * 取り直し用の鍵は auth-worker の HttpOnly cookie に在り、画面からは読めない。ここに残すのは
 * 「この PC は保つログインをした」という印だけ (鍵ではない。印の無い PC で無駄に問い合わせないため)。
 */
import { ref } from 'vue'
import { withTimeout, AUTH_WORKER_FETCH_TIMEOUT_MS } from '~/utils/fetch-timeout'

const FLAG_KEY = 'alc_desk_keep_login'

export function hasDeskLoginFlag(): boolean {
  try { return localStorage.getItem(FLAG_KEY) === '1' }
  catch { return false }
}

export function setDeskLoginFlag(on: boolean): void {
  try {
    if (on) localStorage.setItem(FLAG_KEY, '1')
    else localStorage.removeItem(FLAG_KEY)
  }
  catch { /* 保存できなければ、次に開いたとき保たれないだけ */ }
}

const endpoint = (authWorkerUrl: string, path: string) => `${authWorkerUrl.replace(/\/$/, '')}/desk-session/${path}`

export interface DeskToken {
  token: string
  /** token の残り (ms) */
  ttlMs: number
  /** 保つログインが切れる時刻 (ms epoch) */
  sessionExpiresAtMs: number
  /** この PC の席の ID (`desk-…`)。「テスト着信」の宛先になる。古い auth-worker は返さない */
  seatId: string | null
}

/** 保っている間の、この PC の席の ID ({@link DeskToken.seatId})。着信の購読 (`useActiveRooms`) が名乗る */
export const deskSeatId = ref<string | null>(null)

/** 取り直す。保つログインが無い・切れたら null、通信などの一時的な失敗は投げる */
export async function fetchDeskToken(authWorkerUrl: string): Promise<DeskToken | null> {
  const res = await fetch(endpoint(authWorkerUrl, 'token'), withTimeout({ method: 'POST', credentials: 'include' }, AUTH_WORKER_FETCH_TIMEOUT_MS))
  if (res.status === 401) return null
  if (!res.ok) throw new Error(`desk-session http ${res.status}`)
  const body = await res.json() as { access_token: string, expires_in: number, session_expires_at: number, seat_id?: string }
  return { token: body.access_token, ttlMs: body.expires_in * 1000, sessionExpiresAtMs: body.session_expires_at * 1000, seatId: body.seat_id ?? null }
}

/** 終える (印を消し、サーバーの記録と cookie も消す)。この PC が保つログインをしていなければ何もしない */
export function endDeskSession(authWorkerUrl: string): void {
  if (!hasDeskLoginFlag()) return
  setDeskLoginFlag(false)
  // この後ページを離れても届くように keepalive。失敗しても翌朝には切れる
  void fetch(endpoint(authWorkerUrl, 'end'), { method: 'POST', credentials: 'include', keepalive: true }).catch(() => {})
}
