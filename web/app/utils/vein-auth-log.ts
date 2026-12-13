/**
 * 認証の履歴 (全端末の指静脈と顔の照合・登録を時刻順に 1 本) の見せ方。`/admin/auth-log` と管理画面のタブが使う。
 * 記録そのものは alc-vein-worker の `GET /vein/auth-log` (90 日で消える)。古いサーバーは照合だけを
 * `kind` などの欄なしで返すので、無い欄は照合として扱う (Refs ippoan/alc-app#953)。`method` が無い行は指静脈 (#975)。
 */
import type { ApiVeinAuthLogEntry } from '~/utils/api'
import type { CamClipsCameraSummary } from '~/utils/cam-clips'

const JST_MS = 9 * 60 * 60 * 1000

/** `now` の日本時間の日付 (YYYY-MM-DD) */
export function jstToday(now: Date = new Date()): string {
  return new Date(now.getTime() + JST_MS).toISOString().slice(0, 10)
}

/** UTC の時刻を日本時間の HH:MM:SS にする。読めなければそのまま返す */
export function jstClock(at: string): string {
  const t = Date.parse(at)
  if (Number.isNaN(t)) return at
  return new Date(t + JST_MS).toISOString().slice(11, 19)
}

/** 社員の呼び名 (名簿に無ければ社員 ID の先頭 8 文字に「名簿に無い」を添える。ID も無ければ「誰か分からない」) */
function nameOf(id: string | null | undefined, name: string | null | undefined): string {
  if (name) return name
  return id ? `名簿に無い人 (${id.slice(0, 8)})` : '誰か分からない'
}

/** 名前の欄 (1:N で誰にも当たらなかった照合は社員 ID が無い) */
export function personLabel(e: Pick<ApiVeinAuthLogEntry, 'employee_id' | 'employee_name'>): string {
  return nameOf(e.employee_id, e.employee_name)
}

/** モジュールの判定・登録の結果の語を画面の言葉にする (知らない語はそのまま) */
export function resultLabel(result: string): string {
  switch (result) {
    case 'IDENTIFIED':
    case 'match': return '本人'
    case 'NOMATCH':
    case 'nomatch': return '不一致'
    case 'ERROR': return 'エラー'
    case 'success': return '登録 成功'
    case 'failure': return '登録 失敗'
    default: return result
  }
}

/** 端末の欄 (名前が無ければ ID、どちらも無ければ「端末なし」) */
export function deviceLabel(e: Pick<ApiVeinAuthLogEntry, 'device_id' | 'device_name'>): string {
  return e.device_name || e.device_id || '端末なし'
}

const SCREEN_LABEL: Record<string, string> = {
  'kiosk': '点呼キオスク',
  'bp': '血圧測定',
  'manager': '運行管理者席',
  'it-tenko': 'IT点呼',
  'enroll-try': '登録の試し',
  'remote': '遠隔試験',
  'admin': '管理画面',
  'register': '顔登録のページ',
}

/** 顔の行だけ言い方が違う画面 (顔の `remote` は遠隔点呼の運行管理者席で、指静脈の遠隔操作とは別) */
const FACE_SCREEN_LABEL: Record<string, string> = {
  remote: '遠隔点呼',
}

/** 画面の欄 (照合を始めた画面の名前。知らない名前はそのまま、無ければ「-」) */
export function screenLabel(e: Pick<ApiVeinAuthLogEntry, 'screen' | 'page_url' | 'method'>): string {
  if (!e.screen) return '-'
  return (e.method === 'face' ? FACE_SCREEN_LABEL[e.screen] : undefined) ?? SCREEN_LABEL[e.screen] ?? e.screen
}

/** 方法の欄 (`method` が無い古い応答は指静脈) */
export function methodLabel(e: Pick<ApiVeinAuthLogEntry, 'method'>): string {
  return e.method === 'face' ? '顔' : '指静脈'
}

const FACE_REASON_LABEL: Record<string, string> = {
  low_similarity: '顔が合わない',
  liveness_timeout: '目の確認が時間切れ',
  no_face: '顔が映らない',
  cancelled: '中止',
  camera_error: 'カメラの不具合',
  model_error: '読み込みの不具合',
}

/** 顔の行の一致度 (0〜1 を百分率に。無ければ null) */
export function similarityLabel(e: Pick<ApiVeinAuthLogEntry, 'best_similarity'>): string | null {
  return e.best_similarity == null ? null : `一致度 ${Math.round(e.best_similarity * 100)}%`
}

/** 種類の欄 (`kind` が無い古い応答は照合) */
export function kindLabel(e: Pick<ApiVeinAuthLogEntry, 'kind'>): string {
  return e.kind === 'enroll' ? '登録' : '照合'
}

const OUTCOME_LABEL: Record<string, string> = {
  pending: '承認待ち',
  auto_approved: '自動承認',
  device_pending: 'この端末だけ承認待ち',
}

/**
 * 補足の欄。照合は「指紋互換で通過」と、本人以外の枠に当たったときの「<当たった人> に当たった」。
 * 登録は失敗の理由・撮影回数と残した枚数・承認の扱い。何も無ければ空文字
 */
export function noteLabel(e: ApiVeinAuthLogEntry): string {
  const notes: string[] = []
  if (e.via === 'FP') notes.push('指紋互換で通過')
  if (e.hit_employee_id && e.hit_employee_id !== e.employee_id) {
    notes.push(`${nameOf(e.hit_employee_id, e.hit_employee_name)} に当たった`)
  }
  if (e.reason) notes.push(e.method === 'face' ? (FACE_REASON_LABEL[e.reason] ?? e.reason) : e.reason)
  const similarity = similarityLabel(e)
  if (similarity) notes.push(similarity)
  if (e.shots != null) notes.push(`撮影 ${e.shots} 回`)
  if (e.kept != null) notes.push(`${e.kept} 枚を残した`)
  if (e.outcome) notes.push(OUTCOME_LABEL[e.outcome] ?? e.outcome)
  return notes.join(' / ')
}

/** 全端末の記録を時刻の古い順に並べる (元の配列は変えない。同じ時刻・読めない時刻は届いた順のまま) */
export function sortByTime(entries: ApiVeinAuthLogEntry[]): ApiVeinAuthLogEntry[] {
  const t = (at: string): number => Date.parse(at) || 0
  return [...entries].sort((a, b) => t(a.at) - t(b.at))
}

/** 録画を開く時刻を、記録の時刻よりどれだけ前にするか (照合の直前の様子から見られるように) */
const CAM_LEAD_MS = 10_000

/**
 * 記録の時刻 (UTC) の 10 秒前を、日本時間の `YYYY-MM-DDTHH:MM:SS` にする (録画機の時計と同じ形)。
 * 読めなければ null
 */
export function camRecAt(at: string): string | null {
  const t = Date.parse(at)
  if (Number.isNaN(t)) return null
  return new Date(t - CAM_LEAD_MS + JST_MS).toISOString().slice(0, 19)
}

/** 記録の端末を映すカメラ (カメラの `device_ids` に端末が入っているもの)。端末なしは空 */
export function camerasForEntry<C extends Pick<CamClipsCameraSummary, 'device_ids'>>(
  cameras: readonly C[],
  e: Pick<ApiVeinAuthLogEntry, 'device_id'>,
): C[] {
  const id = e.device_id
  if (!id) return []
  return cameras.filter(c => c.device_ids.includes(id))
}
