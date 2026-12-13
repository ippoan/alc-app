/**
 * 過去の測定から平時の値 (健康基準) の候補を作る (Refs ippoan/alc-app#983 / #676)。
 * 候補を登録するかは運行管理者が決める (ここは計算だけ)。
 */
import type { ApiMeasurement, CreateHealthBaseline } from '~/types'
import { median } from '~/utils/median'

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
 * 渡された測定から、血圧 (最高・最低の両方があり、外していないもの) と体温の中央値を出す。
 * それぞれ渡された順に最大 maxSamples 件を使い、minSamples (1 以上) 件未満なら null。期間・状態の絞り込みは呼ぶ側
 */
export function baselineFromSamples(
  measurements: readonly ApiMeasurement[],
  minSamples = 1,
  maxSamples = Number.POSITIVE_INFINITY,
): BaselineDraft {
  const bp = measurements.filter(m => m.systolic != null && m.diastolic != null && !m.bp_excluded_at).slice(0, maxSamples)
  const temp = measurements.filter(m => m.temperature != null).slice(0, maxSamples)

  const bpOk = bp.length >= minSamples
  const tempOk = temp.length >= minSamples
  return {
    systolic: bpOk ? Math.round(median(bp.map(m => m.systolic!))!) : null,
    diastolic: bpOk ? Math.round(median(bp.map(m => m.diastolic!))!) : null,
    temperature: tempOk ? Math.round(median(temp.map(m => m.temperature!))! * 10) / 10 : null,
    bpCount: bp.length,
    tempCount: temp.length,
  }
}

/**
 * 完了した測定のうち now から {@link DRAFT_WINDOW_DAYS} 日以内のものから、血圧 (外した血圧を除く) と体温の
 * 中央値を出す。それぞれ新しい順に最大 {@link DRAFT_MAX_SAMPLES} 件、minSamples 件未満なら null
 */
export function draftBaseline(measurements: readonly ApiMeasurement[], now: Date, minSamples = DRAFT_MIN_SAMPLES): BaselineDraft {
  const since = now.getTime() - DRAFT_WINDOW_DAYS * 24 * 60 * 60 * 1000
  const recent = measurements
    .filter(m => m.status === 'completed' && new Date(m.measured_at).getTime() >= since)
    .sort((a, b) => new Date(b.measured_at).getTime() - new Date(a.measured_at).getTime())
  return baselineFromSamples(recent, minSamples, DRAFT_MAX_SAMPLES)
}

/** 候補 (や入力欄の値) を登録の本文にする。null の値は送らない (= API の既定値) */
export function baselineBody(
  employeeId: string,
  d: Pick<BaselineDraft, 'systolic' | 'diastolic' | 'temperature'>,
): CreateHealthBaseline {
  const body: CreateHealthBaseline = { employee_id: employeeId }
  if (d.systolic != null) body.baseline_systolic = d.systolic
  if (d.diastolic != null) body.baseline_diastolic = d.diastolic
  if (d.temperature != null) body.baseline_temperature = d.temperature
  return body
}
