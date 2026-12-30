/**
 * 不具合の報告を recorder の `POST /bug-report` へ送る (全画面の右下の「報告 メール」「報告 LINE WORKS」`BugReportSender`)。
 *
 * 届け先はボタンごとに分かれる (form の `channel`):
 * - `mail` — recorder が R2 に残してシステム管理者へメールで知らせる。誰でも送れる (ログイン前・端末の画面も)。
 *   画像のほかのファイル (ログ・表など) も付けられる。鍵は ログインの鍵 → この PC の端末の鍵 (`getShareKey`) の順に取り、あれば付ける (送り主がメールに出る)
 * - `lineworks` — R2 に残して報告者の LINE WORKS のグループ「alc報告 <報告者名>」に届ける。
 *   LINE WORKS でログインした人だけ (鍵はログインの鍵だけ)
 */
import { getShareKey } from '~/composables/useShareKeyResponder'

/** 画像の枚数の上限 (recorder と同じ) */
export const BUG_REPORT_MAX_IMAGES = 5
/** 画像のほかのファイルの個数の上限 (recorder と同じ) */
export const BUG_REPORT_MAX_FILES = 5
/** 画像とファイルを合わせた合計の上限 (recorder と同じ) */
export const BUG_REPORT_MAX_BYTES = 12 * 1024 * 1024

/** 画像として付けるもの (拡張子 → 形式。recorder が受ける 4 種) */
const IMAGE_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
}
/** ファイルとして付けられる拡張子 (recorder と同じ) */
const FILE_EXTENSIONS = ['txt', 'log', 'csv', 'tsv', 'json', 'xml', 'md', 'pdf', 'xlsx', 'xls', 'docx', 'doc', 'evtx', 'etl']

function extension(name: string): string {
  return /\.([^.]+)$/.exec(name.trim())?.[1]!.toLowerCase() ?? ''
}

/** 「報告 メール」に画像として付けるか、ファイルとして付けるか。付けられない種類は null */
export function bugReportAttachmentKind(file: Pick<File, 'name' | 'type'>): 'image' | 'file' | null {
  if (Object.values(IMAGE_TYPES).includes(file.type)) return 'image'
  return FILE_EXTENSIONS.includes(extension(file.name)) ? 'file' : null
}

/** 名前しか分からないもの (画面共有で届いたファイル) の、画像の形式。画像でなければ空 */
export function bugReportImageType(name: string): string {
  return IMAGE_TYPES[extension(name)] ?? ''
}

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
  /** 画像のほかのファイル (`mail` だけ) */
  files?: File[]
  path: string
  version: string
  userAgent: string
}

/** 報告に添える、いまの画面・版・ブラウザ */
export function bugReportPage(): Pick<BugReportInput, 'path' | 'version' | 'userAgent'> {
  return {
    path: `${location.pathname}${location.search}`,
    version: String(useRuntimeConfig().public.appVersion),
    userAgent: navigator.userAgent,
  }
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
  input.files?.slice(0, BUG_REPORT_MAX_FILES).forEach(file => f.append('file', file, file.name))
  return f
}

/** 結果。`mailed` は recorder が返したときだけ載る (`false` = 記録は残ったがメールは送れなかった) */
export type BugReportResult = { ok: true, mailed?: boolean } | { ok: false, reason: string }

const REASONS: Record<string, string> = {
  rate_limited: '続けて送りすぎです。1 分ほど待ってください',
  images_too_large: '添付が大きすぎます',
  invalid_file: 'このファイルは付けられません',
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
    const body = (await res.json().catch(() => null)) as { error?: unknown, mailed?: unknown } | null
    if (res.ok) return { ok: true, ...(typeof body?.mailed === 'boolean' ? { mailed: body.mailed } : {}) }
    const code = typeof body?.error === 'string' ? body.error : `HTTP ${res.status}`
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
