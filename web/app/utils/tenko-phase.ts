import type { TenkoPhase, TenkoSession } from '~/types'
import { tenkoStatusLabel } from '~/utils/tenko-status'

/**
 * 点呼の段階 (phase) を決める関数を 1 つにまとめる (Refs yhonda-ohishi-alc/alc-app#676)。
 *
 * `status = 'interrupted'` の行は「中断中・再開済み・子で続けた親・中断で終了」の 4 つを兼ねる。見分け方を画面ごとに
 * 書いていたので 1 か所ずつ直して漏れていた。画面の判定は全部ここを通す。
 *
 * サーバー (alc-measurements-worker) が `phase` を返せばそれを使い、古いサーバーで無ければ同じ優先 (D → C → B → A) で計算する:
 * - D `interrupt_closed`: `interrupt_closed_at` あり (最優先)
 * - C `continued`: 子の点呼がある (`child_session_id`)
 * - B `resumed_waiting`: 運行管理者が再開した (`resumed_by_name` あり・`resume_identity_method` 無し)
 * - A `interrupted`: どれでもない
 *
 * 既存の `tenkoStageLabel` (中断した段の名前) とは別物。
 */
export type TenkoPhaseSource = { status: string }
  & Partial<Pick<TenkoSession, 'phase' | 'interrupt_closed_at' | 'child_session_id' | 'resumed_by_name' | 'resume_identity_method'>>

const PHASES: readonly TenkoPhase[] = [
  'in_progress', 'judgment_pending', 'completed', 'cancelled',
  'interrupted', 'resumed_waiting', 'continued', 'interrupt_closed',
]

export function tenkoPhase(s: TenkoPhaseSource): TenkoPhase {
  if (s.phase && PHASES.includes(s.phase)) return s.phase
  switch (s.status) {
    case 'completed':
    case 'cancelled':
    case 'judgment_pending':
      return s.status
    case 'interrupted':
      if (s.interrupt_closed_at) return 'interrupt_closed'
      if (s.child_session_id) return 'continued'
      if (s.resumed_by_name && !s.resume_identity_method) return 'resumed_waiting'
      return 'interrupted'
    default:
      return 'in_progress'
  }
}

/** 終わった点呼 (完了・取消・子で続けた親・中断で終了) */
const FINISHED: readonly TenkoPhase[] = ['completed', 'cancelled', 'continued', 'interrupt_closed']
export function isTenkoPhaseFinished(p: TenkoPhase): boolean {
  return FINISHED.includes(p)
}

/** 取消せる点呼 (進行中・判定待ち)。中断 (4 つとも) はサーバーが 409 `session_interrupted` で断る */
export function isTenkoPhaseCancellable(p: TenkoPhase): boolean {
  return p === 'in_progress' || p === 'judgment_pending'
}

/**
 * 中断できる点呼 (進行中だけ)。判定待ちは取消せるが中断はできない。
 * サーバー (alc-measurements-worker の `is_terminal`) は status が completed / cancelled / interrupted / judgment_pending
 * なら中断を 400 で断る。それ以外の status は段階 `in_progress` なので、ここと 1 対 1 で合う。
 */
export function isTenkoPhaseInterruptible(p: TenkoPhase): boolean {
  return p === 'in_progress'
}

/** 運行管理者の確認待ちの中断 */
export function isTenkoPhaseAwaitingManager(p: TenkoPhase): boolean {
  return p === 'interrupted'
}

/** 中断のうちまだ終わっていないもの (中断中・再開済み)。キオスクの「続きから再開」「中断中」の候補 */
export function isTenkoPhaseOpenInterrupt(p: TenkoPhase): boolean {
  return p === 'interrupted' || p === 'resumed_waiting'
}

/** 中断の 4 つの段階 (status が interrupted のもの) */
const INTERRUPT_PHASES: readonly TenkoPhase[] = ['interrupted', 'resumed_waiting', 'continued', 'interrupt_closed']
export function isTenkoInterruptPhase(p: TenkoPhase): boolean {
  return INTERRUPT_PHASES.includes(p)
}

const PHASE_LABELS: Record<TenkoPhase, string> = {
  in_progress: '進行中',
  judgment_pending: '判定待ち',
  completed: '完了',
  cancelled: 'キャンセル',
  interrupted: '中断中',
  resumed_waiting: '再開済み',
  continued: '再開して続けた',
  interrupt_closed: '中断で終了',
}

/** 段階の表示名 */
export function tenkoPhaseLabel(p: TenkoPhase): string {
  return PHASE_LABELS[p]
}

/** 点呼の状態の表示名: 中断は段階の名前、それ以外は status の名前 (進行中の細かい段を出すため) */
export function tenkoSessionStateLabel(s: TenkoPhaseSource): string {
  const p = tenkoPhase(s)
  return isTenkoInterruptPhase(p) ? tenkoPhaseLabel(p) : tenkoStatusLabel(s.status)
}
