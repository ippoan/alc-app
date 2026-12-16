/**
 * 過去の測定から平時の値 (健康基準) の候補を作る (Refs ippoan/alc-app#983 / #676)。
 * 候補を登録するかは運行管理者が決める (ここは計算だけ)。
 */
import type { ApiMeasurement, CreateHealthBaseline } from '~/types'
import { median } from '~/utils/median'
import { isOverTolerance, tenths } from '~/utils/medical-diffs'

/** 候補に使う測定の期間 (日) */
export const DRAFT_WINDOW_DAYS = 90
/** 新しい順に使う測定の上限 */
export const DRAFT_MAX_SAMPLES = 30
/** これより少なければ候補を出さない */
export const DRAFT_MIN_SAMPLES = 5

/** 許容幅の既定値 (最高 ±10・最低 ±10・体温 ±0.5)。新規登録と「記録から作る」の入力欄に入れる */
export const DEFAULT_TOLERANCES = {
  systolic_tolerance: 10,
  diastolic_tolerance: 10,
  temperature_tolerance: 0.5,
} as const

/** 記録から作る体温の許容幅に足す余裕 (最小 − 0.5 〜 最大 + 0.5 が許容内。Refs ippoan/alc-app#983) */
export const TEMPERATURE_DRAFT_MARGIN = 0.5

export type BaselineTolerances = Record<keyof typeof DEFAULT_TOLERANCES, number | null>

export interface BaselineDraft {
  systolic: number | null
  diastolic: number | null
  temperature: number | null
  /** 候補に使った (使えた) 血圧の回数 */
  bpCount: number
  /** 候補に使った (使えた) 体温の回数 */
  tempCount: number
  /**
   * 使った記録の最大・最小が収まる許容幅 (幅が 0・記録が足りないときは {@link DEFAULT_TOLERANCES})。
   * 体温はそれに {@link TEMPERATURE_DRAFT_MARGIN} を足す
   */
  systolic_tolerance: number
  diastolic_tolerance: number
  temperature_tolerance: number
}

/**
 * 基準値 base から見て values が全部収まる許容幅 (step 単位に切り上げ) に margin を足したもの。判定と同じく 0.1 単位の
 * 整数 ({@link tenths}) で計算する (端ちょうどは収まる。{@link isOverTolerance})。
 * 幅が 0 (1 回だけ・全部同じで margin も 0) か基準値が無い (記録が足りない) なら fallback
 */
export function fitTolerance(values: readonly number[], base: number | null, step: 1 | 0.1, fallback: number, margin = 0): number {
  if (base == null) return fallback
  const far = Math.max(...values.map(v => Math.abs(tenths(v) - tenths(base))))
  const unit = tenths(step)
  const tol = Math.ceil(far / unit) * unit + tenths(margin)
  return tol === 0 ? fallback : tol / 10
}

/** 基準に使える血圧か (最高・最低の両方があり、外していない)。候補作りと最新の血圧で共用 */
export function isUsableBp(m: ApiMeasurement): boolean {
  return m.systolic != null && m.diastolic != null && !m.bp_excluded_at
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
  const bp = measurements.filter(isUsableBp).slice(0, maxSamples)
  const temp = measurements.filter(m => m.temperature != null).slice(0, maxSamples)

  const bpOk = bp.length >= minSamples
  const tempOk = temp.length >= minSamples
  const sys = bp.map(m => m.systolic!)
  const dia = bp.map(m => m.diastolic!)
  const temps = temp.map(m => m.temperature!)
  const systolic = bpOk ? Math.round(median(sys)!) : null
  const diastolic = bpOk ? Math.round(median(dia)!) : null
  const temperature = tempOk ? Math.round(median(temps)! * 10) / 10 : null
  return {
    systolic,
    diastolic,
    temperature,
    bpCount: bp.length,
    tempCount: temp.length,
    systolic_tolerance: fitTolerance(sys, systolic, 1, DEFAULT_TOLERANCES.systolic_tolerance),
    diastolic_tolerance: fitTolerance(dia, diastolic, 1, DEFAULT_TOLERANCES.diastolic_tolerance),
    temperature_tolerance: fitTolerance(temps, temperature, 0.1, DEFAULT_TOLERANCES.temperature_tolerance, TEMPERATURE_DRAFT_MARGIN),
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

/** 候補 (や入力欄の値) を登録の本文にする。null の値・渡さない許容幅は送らない (= API の既定値) */
export function baselineBody(
  employeeId: string,
  d: Pick<BaselineDraft, 'systolic' | 'diastolic' | 'temperature'>,
  tolerances?: BaselineTolerances,
): CreateHealthBaseline {
  const body: CreateHealthBaseline = { employee_id: employeeId }
  if (d.systolic != null) body.baseline_systolic = d.systolic
  if (d.diastolic != null) body.baseline_diastolic = d.diastolic
  if (d.temperature != null) body.baseline_temperature = d.temperature
  if (tolerances?.systolic_tolerance != null) body.systolic_tolerance = tolerances.systolic_tolerance
  if (tolerances?.diastolic_tolerance != null) body.diastolic_tolerance = tolerances.diastolic_tolerance
  if (tolerances?.temperature_tolerance != null) body.temperature_tolerance = tolerances.temperature_tolerance
  return body
}

/** 最新の血圧 (健康基準の画面で、基準に入るかを見るため。Refs yhonda-ohishi-alc/alc-app#676) */
export interface LatestBp {
  systolic: number
  diastolic: number
  /** 血圧を測った時刻 (bp_measured_at があればそれ、無ければ measured_at) */
  at: string
}

/** 新しい順の測定から、最初の使える血圧 ({@link isUsableBp})。無ければ null */
export function latestBpOf(measurements: readonly ApiMeasurement[]): LatestBp | null {
  const m = measurements.find(isUsableBp)
  return m ? { systolic: m.systolic!, diastolic: m.diastolic!, at: m.bp_measured_at || m.measured_at } : null
}

/** 判定に使う基準の欄 (一覧の行・編集中・新規の入力のどれでも渡せる形) */
export interface BpBaselineFields {
  baseline_systolic?: number | null
  baseline_diastolic?: number | null
  systolic_tolerance?: number | null
  diastolic_tolerance?: number | null
}

/** 最新の血圧が基準 ± 許容に入らないか (最高・最低のどちらかが外なら true。体温は見ない。最新なしは false) */
export function latestBpOutOfBaseline(latest: LatestBp | null | undefined, b: BpBaselineFields): boolean {
  if (!latest) return false
  return isOverTolerance(latest.systolic, b.baseline_systolic, b.systolic_tolerance)
    || isOverTolerance(latest.diastolic, b.baseline_diastolic, b.diastolic_tolerance)
}

/** `132/86 (12/15)` (日付は日本時間)。最新なしは `—` */
export function latestBpLabel(latest: LatestBp | null | undefined): string {
  if (!latest) return '—'
  const md = new Date(latest.at).toLocaleDateString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric' })
  return `${latest.systolic}/${latest.diastolic} (${md})`
}

/** 一覧の行の title: `最新の血圧 132/86 が基準 120/80 ±30/30 に入りません` */
export function latestBpWarningTitle(latest: LatestBp, b: BpBaselineFields): string {
  return `最新の血圧 ${latest.systolic}/${latest.diastolic} が基準 ${b.baseline_systolic}/${b.baseline_diastolic} ±${b.systolic_tolerance}/${b.diastolic_tolerance} に入りません`
}
