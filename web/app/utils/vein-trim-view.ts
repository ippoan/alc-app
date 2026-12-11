import type { ApiVeinServedDevice, ApiVeinTrimScore, ApiVeinTrimTemplate } from '~/utils/api'

/**
 * 記録の本の見せ方と自動選択 (Refs ippoan/alc-app#745)。1 人用の表 (`/admin/vein-exclusions`) と
 * 端末ごとの一覧 (`VeinTrimList.vue`) で同じ判定を使う
 */

/** 相手なしで一度に抜ける本の数の上限 */
export const MAX_TRIM = 2

/** 本の番号 (画面は 1 から数える) */
export function bookLabel(index: number): string {
  return `${index + 1} 枚目`
}

/** 相手なしの点数: `s0 / s1 / s2` (比べる他の本が無ければ「-」) */
export function selfScoreText(s: ApiVeinTrimScore | null): string {
  return !s || s.scores.length === 0 ? '-' : s.scores.join(' / ')
}

/** 日報の厳しい線の補助表示: `合格 / 粗い比較 28` */
export function strictText(s: ApiVeinTrimScore | null): string {
  if (!s || s.scores.length === 0) return ''
  return `${s.pass ? '合格' : '—'}${s.coarse == null ? '' : ` / 粗い比較 ${s.coarse}`}`
}

/** 記号: − = 点数 0 でまったく似ていない / ○ = 端末の規則で合う / × = 合わない (比べる他の本が無ければ空。`verified` が無い古い応答は日報の線) */
export function selfMark(s: ApiVeinTrimScore | null): string {
  if (!s || s.scores.length === 0) return ''
  if (Math.max(...s.scores) === 0) return '−'
  return (s.verified ?? s.pass) ? '○' : '×'
}

/** 記号に規則名を添える (`○ 規則 B`) */
export function markWithRule(s: ApiVeinTrimScore | null): string {
  const mark = selfMark(s)
  return mark === '○' && s?.verified && s.rule ? `○ ${s.rule}` : mark
}

/** 合わない本 (× か −) か */
export function isMismatch(t: ApiVeinTrimTemplate): boolean {
  const m = selfMark(t.self)
  return m === '×' || m === '−'
}

/** 合わない本を悪い順に並べる: − が先、次に × の s2 が低い順、同点は粗い比較の大きい順 */
export function mismatchedWorstFirst(templates: ApiVeinTrimTemplate[]): ApiVeinTrimTemplate[] {
  const rank = (t: ApiVeinTrimTemplate) => selfMark(t.self) === '−' ? 0 : 1
  const s2 = (t: ApiVeinTrimTemplate) => t.self?.scores[2] ?? t.self?.scores.at(-1) ?? 0
  const coarse = (t: ApiVeinTrimTemplate) => t.self?.coarse ?? -1
  return templates.filter(isMismatch).sort((a, b) => rank(a) - rank(b) || s2(a) - s2(b) || coarse(b) - coarse(a))
}

/** 合わない本がこの本数以上の人は、抜いても残りの多くが合わないので登録し直しを勧める */
export const REENROLL_MIN = 3

/** 合わない本 (× か −) の数 */
export function mismatchCountOf(templates: ApiVeinTrimTemplate[]): number {
  return templates.filter(isMismatch).length
}

/** 登録し直しが要るか: 端末の規則の判定 (`verified`) が返っていて、合わない本が 3 本以上 */
export function needsReenroll(templates: ApiVeinTrimTemplate[]): boolean {
  return templates.some(t => t.self?.verified !== undefined) && mismatchCountOf(templates) >= REENROLL_MIN
}

/**
 * 最初に選んでおく本: 合わない本の悪い順に最大 2 本。`verified` が返っていない古い応答は選ばない。
 * 登録し直しが要る人 (合わない本が 3 本以上) は選ばない (本ごとのチェックは手で選べる)
 */
export function autoSelectBooks(templates: ApiVeinTrimTemplate[]): number[] {
  if (!templates.some(t => t.self?.verified !== undefined) || needsReenroll(templates)) return []
  return mismatchedWorstFirst(templates).slice(0, MAX_TRIM).map(t => t.index)
}

/** 現場へ送る「登録し直しが要る人」の一覧の文面 (名前・端末名・合わない本の数) */
export function reenrollListText(items: { name: string, deviceLabel: string, mismatch: number, total: number }[]): string {
  if (items.length === 0) return '登録し直しが要る人はありません'
  return ['登録し直しが要る人', ...items.map(i => `${i.name} (${i.deviceLabel}) 合わない枚 ${i.mismatch}/${i.total}`)].join('\n')
}

/** 基の記録から抜いたあとに残す本の最少 (サーバーの `too_few_remaining`) */
export const MIN_REMAIN = 4

/** 基の記録から抜ける本の数の上限 (元の本が 4 本以下なら 0 = 抜けない。5 本なら 1 本) */
export function maxRemovable(total: number): number {
  return Math.max(0, Math.min(MAX_TRIM, total - MIN_REMAIN))
}

/** 世代の操作 (印・承認・取り消し・戻す・備考) の失敗を画面の文言にする (サーバーのエラーコードを本文から読む。読めなければそのまま) */
export function baseTrimErrorText(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e)
  if (raw.includes('base_changed')) return '基の記録が変わっています。読み込み直してからやり直してください'
  if (raw.includes('too_many_removed')) return `一度に外せるのは ${MAX_TRIM} 枚までです`
  if (raw.includes('too_few_remaining')) return `残す枚は ${MIN_REMAIN} 枚以上にしてください`
  if (raw.includes('invalid_remove_indexes')) return '外す枚の指定が正しくありません'
  if (raw.includes('unreadable_record')) return '記録を読み取れませんでした (登録し直しが要ります)'
  if (raw.includes('same_employee')) return '同じ人は比べられません'
  if (raw.includes('no_approved_module_record')) return '承認済みの記録がありません'
  if (raw.includes('trim_not_found')) return '外している記録がありません'
  if (raw.includes('approve_conflict')) return 'その世代はもう承認待ちでも取り消しでもありません。読み込み直してください'
  if (raw.includes('would_leave_no_approved_generation')) return '承認済みの最後の世代です (取り消すと全端末からこの人の指静脈が消えます)'
  if (raw.includes('no_previous_generation')) return '1 つ前の承認済みの世代がありません'
  if (raw.includes('generation_not_found')) return '世代が見つかりません (取り消されたか、削除されました)'
  if (raw.includes('note_not_found')) return '備考が見つかりません (もう取り下げてあります)'
  if (raw.includes('invalid_note')) return '備考は 1〜1000 文字、タグは 10 個まで・各 32 文字までです'
  return raw
}

/** 時刻を日本時間の `12/11 12:18` にする (読めなければそのまま) */
export function formatJst(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const parts = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(d)
  const get = (t: string) => parts.find(p => p.type === t)?.value ?? ''
  return `${get('month')}/${get('day')} ${get('hour')}:${get('minute')}`
}

/** 外した枚の短い表記: `1,6枚目` (1 枚なら `2枚目`) */
export function removedSummary(removed: number[]): string {
  return `${[...removed].sort((a, b) => a - b).map(i => i + 1).join(',')}枚目`
}

/** 配っている世代の表記: `g3 承認済み・5 枚・外し済み 1,6枚目` / `g4 この端末だけ承認待ち・6 枚`。一時除外中は「配らない」だけ */
export function servedRecordText(d: ApiVeinServedDevice): string {
  if (d.record_kind === 'excluded') return '配らない (一時除外中)'
  if (d.generation === null) return '配る世代がありません'
  const state = d.generation_state === 'pending_own' ? 'この端末だけ承認待ち' : '承認済み'
  const count = d.record_count === null ? '枚数不明' : `${d.record_count} 枚`
  const removed = d.removed_indexes.length > 0 ? `・外し済み ${removedSummary(d.removed_indexes)}` : ''
  return `g${d.generation} ${state}・${count}${removed}`
}

/** 端末の書き直しの表記: `済み 12/11 12:25` / `未 (古い版)` / `報告なし` */
export function servedSyncText(d: ApiVeinServedDevice): string {
  if (d.sync.state === 'synced') return `済み ${formatJst(d.sync.written_at)}`
  if (d.sync.state === 'stale') return `未 (古い版${d.sync.written_at ? `。最後に書いたのは ${formatJst(d.sync.written_at)}` : ''})`
  return '報告なし'
}

/** 判定している世代の印: `g3 の記録` (世代が分からない古いサーバーは `記録`) */
export function judgedRecordText(generation: number | null | undefined): string {
  return generation === null || generation === undefined ? '記録' : `g${generation} の記録`
}
