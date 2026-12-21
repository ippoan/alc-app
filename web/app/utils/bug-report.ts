/**
 * 不具合の報告を recorder の `POST /bug-report` へ送る (全画面の右下の「報告 メール」「報告 LINE WORKS」`BugReportSender`)。
 *
 * 届け先はボタンごとに分かれる (form の `channel`):
 * - `mail` — recorder が R2 に残してシステム管理者へメールで知らせる。誰でも送れる (ログイン前・端末の画面も)。
 *   鍵は ログインの鍵 → この PC の端末の鍵 (`getShareKey`) の順に取り、あれば付ける (送り主がメールに出る)
 * - `lineworks` — R2 に残して報告者の LINE WORKS のグループ「alc報告 <報告者名>」に届ける。
 *   LINE WORKS でログインした人だけ (鍵はログインの鍵だけ)
 */
import { getShareKey } from '~/composables/useShareKeyResponder'

/** 画像の枚数の上限 (recorder と同じ) */
export const BUG_REPORT_MAX_IMAGES = 5

/** 届け先 (ボタン) */
export type BugReportChannel = 'mail' | 'lineworks'

/** 付ける鍵。メールはログインの鍵 → 端末の鍵、LINE WORKS はログインの鍵だけ。取れなければ null */
export async function bugReportToken(channel: BugReportChannel): Promise<string | null> {
  const login = useAuth().accessToken.value
  if (login || channel === 'lineworks') return login
  return getShareKey().catch(() => null)
}

export interface BugReportInput {
  channel: BugReportChannel
  text: string
  reporter: string
  images: Blob[]
  path: string
  version: string
  userAgent: string
}

/** multipart/form-data の本文 */
export function bugReportForm(input: BugReportInput): FormData {
  const f = new FormData()
  f.append('channel', input.channel)
  f.append('text', input.text)
  f.append('reporter', input.reporter)
  f.append('path', input.path)
  f.append('version', input.version)
  f.append('user_agent', input.userAgent)
  input.images.slice(0, BUG_REPORT_MAX_IMAGES).forEach((img, i) => f.append('image', img, `image${i + 1}`))
  return f
}

export type BugReportResult = { ok: true } | { ok: false, reason: string }

const REASONS: Record<string, string> = {
  rate_limited: '続けて送りすぎです。1 分ほど待ってください',
  images_too_large: '画像が大きすぎます。枚数を減らしてください',
  empty_text: '内容を入力してください',
  lineworks_login_required: 'LINE WORKS でログインしてください',
}

export async function sendBugReport(recorderUrl: string, token: string | null, input: BugReportInput): Promise<BugReportResult> {
  const headers: Record<string, string> = {}
  if (token) headers.Authorization = `Bearer ${token}`
  try {
    const res = await fetch(`${recorderUrl.replace(/\/$/, '')}/bug-report`, {
      method: 'POST',
      headers,
      body: bugReportForm(input),
    })
    if (res.ok) return { ok: true }
    const body = (await res.json().catch(() => ({}))) as { error?: unknown }
    const code = typeof body.error === 'string' ? body.error : `HTTP ${res.status}`
    return { ok: false, reason: REASONS[code] ?? code }
  }
  catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) }
  }
}

/** 貼り付け (Ctrl+V) の中の画像を取り出す */
export function imagesFromClipboard(data: DataTransfer | null): File[] {
  if (!data) return []
  return Array.from(data.files).filter(f => f.type.startsWith('image/'))
}
