import type { TenkoSessionStatus } from '~/types'

/**
 * 点呼セッション status の表示名を 1 か所にまとめる (Refs ippoan/alc-app#343)。
 *
 * `TenkoRemoteAdminView.vue` と `TenkoSessionMonitor.vue` が**同じ表を 2 つ**持っていて、
 * キオスクの「続きから再開」で 3 つ目になるところだったので寄せた
 * (`tenko-type.ts` の `tenkoTypeLabel` と同じ流儀)。
 *
 * `carrying_items_pending` は 2 つの表のどちらにも無く、生の英字が出ていたのでここで足した。
 */
const TENKO_STATUS_LABELS: Record<TenkoSessionStatus, string> = {
  identity_verified: '本人確認済',
  alcohol_testing: 'アルコール検査中',
  medical_pending: '医療測定待ち',
  self_declaration_pending: '自己申告待ち',
  safety_judgment_pending: '安全判定中',
  daily_inspection_pending: '日常点検待ち',
  carrying_items_pending: '携行品確認待ち',
  instruction_pending: '指示確認待ち',
  report_pending: '報告待ち',
  judgment_pending: '判定待ち',
  interrupted: '中断',
  completed: '完了',
  cancelled: 'キャンセル',
}

/** 知らない値は生のまま返す (従来の `map[s] || s` と同じ) */
export function tenkoStatusLabel(s: string): string {
  return TENKO_STATUS_LABELS[s as TenkoSessionStatus] || s
}

/**
 * 中断した段 (`interrupted_stage` = 続きを始める段の status) の表示名 (Refs yhonda-ohishi-alc/alc-app#676)。
 * status の表示名は「〜待ち」「本人確認済」で段の名前として読めない (アルコールの段は `identity_verified`) ので、
 * 段として出す 7 つだけ別に持つ。それ以外は {@link tenkoStatusLabel} に落とす
 */
const TENKO_STAGE_LABELS: Partial<Record<TenkoSessionStatus, string>> = {
  identity_verified: 'アルコール測定',
  medical_pending: '体温・血圧の測定',
  self_declaration_pending: '自己申告',
  daily_inspection_pending: '日常点検',
  carrying_items_pending: '携行品の確認',
  instruction_pending: '指示の確認',
  report_pending: '運行の報告',
}
export function tenkoStageLabel(s: string): string {
  return TENKO_STAGE_LABELS[s as TenkoSessionStatus] ?? tenkoStatusLabel(s)
}

/** 終わった点呼 (完了・取消・中断)。運行管理者の操作ボタンとキオスクの「最初からやり直す」の取消が使う */
const FINISHED_TENKO_STATUSES: readonly string[] = ['completed', 'cancelled', 'interrupted']
export function isTenkoSessionFinished(s: string): boolean {
  return FINISHED_TENKO_STATUSES.includes(s)
}

/**
 * 中止 (再開できない・乗務員の側の理由で止めた) として扱う取消の理由。サーバーの cancel_reason と同じ文字列 (Refs #983)。
 * サーバー (alc-measurements-worker) は中止も取消も status = 'cancelled' で保存し、理由で見分ける:
 * - 「アルコール検知」: crates/measurements/src/tenko/normal.rs:160 (値は tenko/record.rs:329)
 * - 「日常点検異常」: crates/measurements/src/tenko/flow.rs:2081
 */
const ABORT_CANCEL_REASONS: readonly string[] = ['アルコール検知', '日常点検異常']
export function isTenkoAborted(status: string | null | undefined, cancelReason: string | null | undefined): boolean {
  return status === 'cancelled' && !!cancelReason && ABORT_CANCEL_REASONS.includes(cancelReason)
}
