/**
 * 過去の測定から平時の値 (健康基準) の候補を作る (Refs ippoan/alc-app#983 / #676)。
 * 候補を登録するかは運行管理者が決める (ここは計算だけ)。
 */
import type { ApiMeasurement } from '~/types'
import { median } from '~/utils/vein-enroll-score'

/** 候補に使う測定の期間 (日) */
export const DRAFT_WINDOW_DAYS = 90
/** 新しい順に使う測定の上限 */
export const DRAFT_MAX_SAMPLES = 30
/** これより少なければ候補を出さない */
export const DRAFT_MIN_SAMPLES = 5

export interface BaselineDraft {
  systolic: number | null
  diastolic: number | null
  temperature: number | null
  /** 候補に使った (使えた) 血圧の回数 */
  bpCount: number
  /** 候補に使った (使えた) 体温の回数 */
  tempCount: number
}

/**
 * 完了した測定のうち now から {@link DRAFT_WINDOW_DAYS} 日以内のものから、血圧 (外した血圧を除く) と体温の
 * 中央値を出す。それぞれ新しい順に最大 {@link DRAFT_MAX_SAMPLES} 件、{@link DRAFT_MIN_SAMPLES} 件未満なら null
 */
export function draftBaseline(measurements: readonly ApiMeasurement[], now: Date): BaselineDraft {
  const since = now.getTime() - DRAFT_WINDOW_DAYS * 24 * 60 * 60 * 1000
  const recent = measurements
    .filter(m => m.status === 'completed' && new Date(m.measured_at).getTime() >= since)
    .sort((a, b) => new Date(b.measured_at).getTime() - new Date(a.measured_at).getTime())

  const bp = recent.filter(m => m.systolic != null && m.diastolic != null && !m.bp_excluded_at).slice(0, DRAFT_MAX_SAMPLES)
  const temp = recent.filter(m => m.temperature != null).slice(0, DRAFT_MAX_SAMPLES)

  const bpOk = bp.length >= DRAFT_MIN_SAMPLES
  const tempOk = temp.length >= DRAFT_MIN_SAMPLES
  return {
    systolic: bpOk ? Math.round(median(bp.map(m => m.systolic!))!) : null,
    diastolic: bpOk ? Math.round(median(bp.map(m => m.diastolic!))!) : null,
    temperature: tempOk ? Math.round(median(temp.map(m => m.temperature!))! * 10) / 10 : null,
    bpCount: bp.length,
    tempCount: temp.length,
  }
}
