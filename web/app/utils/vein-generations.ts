import type { ApiVeinGeneration, ApiVeinGenerationNote, ApiVeinServedDevice } from '~/utils/api'
import { formatJst, removedSummary } from '~/utils/vein-trim-view'
import { sameVeinDevice } from '~/utils/vein-device-label'

/**
 * 指静脈の記録の世代の見せ方 (管理画面。Refs ippoan/alc-app#745)。人ごとのタブの世代の一覧と、承認待ちの一覧が同じ言い方を使う。
 * 世代は登録するたびにその人の新しい番号 (g1, g2…) ができ、端末ごとに、その端末で登録した承認済みの一番新しい世代 (無ければ全体の承認済みの最新) を配る。
 * 新しい世代が承認待ちの間は、登録した端末だけがそれを使う
 */

/** 世代の番号の表記: `g3` */
export function genLabel(generation: number): string {
  return `g${generation}`
}

const STATUS_LABEL: Record<ApiVeinGeneration['status'], string> = {
  pending: '承認待ち',
  approved: '承認済み',
  revoked: '取り消し',
}

/** 状態の名前 (知らない状態はそのまま) */
export function statusLabel(status: string): string {
  return (STATUS_LABEL as Record<string, string>)[status] ?? status
}

const APPROVAL_KIND_LABEL: Record<string, string> = {
  auto: '自動承認',
  strict_line: '厳しい線を通った枚だけなので承認 (判定なし)',
  admin: '管理者が承認',
  manager: '運行管理者が承認',
  migrated: '移行',
}

/** 承認の方法の名前 (承認待ちは空。知らない値はそのまま) */
export function approvalKindLabel(kind: string | null): string {
  return kind === null ? '' : (APPROVAL_KIND_LABEL[kind] ?? kind)
}

const ORIGIN_LABEL: Record<string, string> = {
  register: '登録',
  add_finger: 'この端末の指を足した',
  grow: '覚えから育てた',
  migrated: '移行',
}

/** できた経緯の名前 (知らない値はそのまま) */
export function originLabel(origin: string): string {
  return ORIGIN_LABEL[origin] ?? origin
}

const REVOKE_REASON_LABEL: Record<string, string> = {
  manual: '手動で取り消し',
  rollback: '1 つ前に戻した',
  replaced: '同じ端末の新しい登録に置き換わった',
}

/** 取り消した理由の名前 (知らない値はそのまま。理由が無ければ空) */
export function revokeReasonLabel(reason: string | null): string {
  return reason === null ? '' : (REVOKE_REASON_LABEL[reason] ?? reason)
}

/** いま全体の最新として配っている世代 (承認済みの一番新しい)。無ければ null */
export function servingOf(gens: readonly ApiVeinGeneration[]): ApiVeinGeneration | null {
  return gens.find(g => g.serving) ?? null
}

/** 承認待ちの世代 (新しい順のまま) */
export function pendingOf(gens: readonly ApiVeinGeneration[]): ApiVeinGeneration[] {
  return gens.filter(g => g.status === 'pending')
}

/** 承認待ちの世代が、配っている世代より新しいか (新しければ登録した端末だけが使い、承認すると、この世代を配る端末が切り替わる。古ければ承認しても配られない) */
export function isNewerThanServing(g: ApiVeinGeneration, serving: ApiVeinGeneration | null): boolean {
  return serving === null || g.generation > serving.generation
}

/**
 * 世代の行の補足 (1 行): 配っている / 登録した端末だけが使っている / 最新でないので配られない / 取り消した理由。
 * 承認済みで配っていない世代 (古い履歴) は空
 */
export function generationNote(g: ApiVeinGeneration, serving: ApiVeinGeneration | null, deviceLabel: (id: string | null) => string): string {
  if (g.status === 'revoked') return revokeReasonLabel(g.revoke_reason)
  if (g.status === 'pending') {
    return isNewerThanServing(g, serving)
      ? `${deviceLabel(g.registered_device_id)} だけが使っています (承認すると、この世代を配る端末が ${genLabel(g.generation)} になります)`
      : `最新の承認済みの世代 (${genLabel(serving!.generation)}) より古いので、承認しても配られません`
  }
  return g.serving ? '全体の最新として配っています' : ''
}

/** 枚数の表記: `6 枚` / 印が効いていれば `6 → 4 枚 (外し済み 1,6枚目)` (数が分からなければ `枚数不明`) */
export function entryCountText(g: ApiVeinGeneration): string {
  if (g.entry_count === null) return '枚数不明'
  if (!g.trim) return `${g.entry_count} 枚`
  const removed = g.trim.removed_indexes
  return `${g.entry_count} → ${g.served_count ?? g.entry_count - removed.length} 枚 (外し済み ${removedSummary(removed)})`
}

/** 世代の見出し 1 行: `g3 承認済み ・ 12/10 10:00 登録 ・ 端末A ・ 登録` */
export function generationHeadText(g: ApiVeinGeneration, deviceLabel: (id: string | null) => string): string {
  return `${genLabel(g.generation)} ${statusLabel(g.status)} ・ ${formatJst(g.created_at)} 登録 ・ ${deviceLabel(g.registered_device_id)} ・ ${originLabel(g.origin)}`
}

/** 承認の行: `自動承認 12/10 10:05` (承認待ちは空) */
export function approvalText(g: ApiVeinGeneration): string {
  if (g.approved_at === null) return ''
  return `${approvalKindLabel(g.approval_kind)} ${formatJst(g.approved_at)}`.trim()
}

/**
 * 「1 つ前に戻す」の対象: 承認済みの世代が 2 つ以上あるとき、取り消す世代 (配っている) と、戻した後に配る世代。
 * 1 つしか無ければ null (承認済みが 0 になる取り消しは「取り消す」で `allow_empty` を付ける)
 */
export function rollbackTarget(gens: readonly ApiVeinGeneration[]): { revoke: ApiVeinGeneration, to: ApiVeinGeneration } | null {
  const approved = gens.filter(g => g.status === 'approved')
  const [revoke, to] = approved
  return revoke && to ? { revoke, to } : null
}

/** この世代を取り消すと、承認済みの世代が 1 つも無くなる (全端末がその人の指静脈を消す) か */
export function wouldLeaveNoApproved(gens: readonly ApiVeinGeneration[], g: ApiVeinGeneration): boolean {
  return g.status === 'approved' && gens.filter(x => x.status === 'approved').length === 1
}

/** 備考の本文の長さの上限 (サーバーと同じ。文字数) */
export const NOTE_BODY_MAX = 1000

/** 備考のタグの数・長さの上限 (サーバーと同じ) */
export const NOTE_TAGS_MAX = 10
export const NOTE_TAG_LEN_MAX = 32

/** タグの入力 (読点・カンマ・空白区切り) を、空を除いて重複なしの配列にする */
export function parseNoteTags(text: string): string[] {
  return [...new Set(text.split(/[,、\s]+/).map(t => t.trim()).filter(t => t !== ''))]
}

/** 備考を送れるか (本文が 1〜上限の文字、タグが数・長さの範囲内) の理由。送れるなら null */
export function noteInputError(body: string, tags: readonly string[]): string | null {
  const text = body.trim()
  if (text === '') return '備考を書いてください'
  if ([...text].length > NOTE_BODY_MAX) return `備考は ${NOTE_BODY_MAX} 文字までです`
  if (tags.length > NOTE_TAGS_MAX) return `タグは ${NOTE_TAGS_MAX} 個までです`
  if (tags.some(t => [...t].length > NOTE_TAG_LEN_MAX)) return `タグは 1 つ ${NOTE_TAG_LEN_MAX} 文字までです`
  return null
}

/** 取り下げていない備考 */
export function liveNotes(notes: readonly ApiVeinGenerationNote[] | undefined): ApiVeinGenerationNote[] {
  return (notes ?? []).filter(n => n.retracted_at === null)
}

/** 取り下げていない最新の備考の 1 行 (長ければ 40 字で切る)。無ければ null */
export function latestNoteText(notes: readonly ApiVeinGenerationNote[] | undefined): string | null {
  const last = liveNotes(notes).at(-1)
  if (!last) return null
  const chars = [...last.body.replace(/\s+/g, ' ')]
  return chars.length > 40 ? `${chars.slice(0, 40).join('')}…` : chars.join('')
}

/**
 * その端末が、その場で撮った記録 (native。指紋互換の部分を守るため同期が書き換えない) を使い続けているか。
 * 端末の報告 hash が古い (`stale`) のに、その端末で登録した世代 (別の世代・配っている世代以外) の記録 hash と同じなら、その世代の番号を返す。
 * 当たらなければ null (本当に古い版のまま = ⚠)。印で記録を抜いた世代は hash が変わるので当たらない
 */
export function onSpotGenerationOf(d: Pick<ApiVeinServedDevice, 'device_id' | 'generation' | 'sync'>, gens: readonly ApiVeinGeneration[] | undefined): number | null {
  const reported = d.sync.record_hash
  if (d.sync.state !== 'stale' || !reported) return null
  const hit = (gens ?? []).find(g => g.record_hash === reported && g.generation !== d.generation && sameVeinDevice(g.registered_device_id, d.device_id))
  return hit?.generation ?? null
}

/**
 * その端末・その人のマスが「N」(その場で撮った記録 = native) か。端末の報告 (fleet の対応表) の `native` の印を優先し、
 * 無ければ報告 hash が登録した世代と一致するか ({@link onSpotGenerationOf}) で見る。
 * `native` = N を付ける。`generation` = 配っている世代と食い違っているとき、端末が持っている世代の番号 (そろっている・分からなければ null)
 */
export function nativeMarkOf(
  d: Pick<ApiVeinServedDevice, 'device_id' | 'generation' | 'sync'>,
  gens: readonly ApiVeinGeneration[] | undefined,
  entry: { native?: true, generation?: number } | undefined,
): { native: boolean, generation: number | null } {
  const hash = onSpotGenerationOf(d, gens)
  if (entry?.native !== true) return { native: hash !== null, generation: hash }
  const held = d.sync.state === 'stale' ? (entry.generation ?? hash) : null
  return { native: true, generation: held === d.generation ? null : held }
}

/** 端末の指静脈のタブの、枠ごとの世代の表示。`tone` は色 (`ok` 配っている世代と同じ / `on-spot` N (その場の記録) / `warn` 古い版 / `none` 比べられない) */
export interface FleetGenerationView {
  text: string
  tone: 'ok' | 'on-spot' | 'warn' | 'none'
}

/**
 * 端末が報告した枠 (置いている世代 `generation`・その場の記録 `native`) を、配っている世代 `serving` と比べて見せる。
 * 世代を知らない古い画面の報告は空。同じなら `g3`、違えば その場の記録なら `g2N` (人 × 端末の表の「N」と同じ)、そうでなければ ⚠。
 * そろっていても native なら `g9N` (緑)。
 * 承認待ちの世代 (`approved: false`) はこの端末だけが使うので、配っている世代とは比べない
 */
export function fleetGenerationView(e: { generation?: number, native?: true, approved: boolean }, serving: number | undefined): FleetGenerationView {
  if (e.generation === undefined) return { text: '', tone: 'none' }
  const g = genLabel(e.generation)
  if (!e.approved || serving === undefined) return { text: g, tone: 'none' }
  if (e.generation === serving) return { text: e.native ? `${g}N` : g, tone: 'ok' }
  return e.native
    ? { text: `${g}N (配っているのは ${genLabel(serving)}。その場で撮った記録を使用中)`, tone: 'on-spot' }
    : { text: `${g} ⚠ 配っているのは ${genLabel(serving)}`, tone: 'warn' }
}
