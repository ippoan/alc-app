import type { AlcoholReading, TimePunchWithDevice } from '~/types'
import { tenkoMethodLabel } from '~/utils/tenko-type'

/** アルコール測定 payload の解析結果 (形が違えば各フィールドは null)。 */
export interface AlcoholPayload {
  value: number | null
  result: string | null
  useCount: number | null
}

/**
 * 機器 (FC-1200・Vein Station のファーム) の判定と測定値から、記録・送信に使う判定を決める。
 * FC-1200 は 0.19 mg/L でも本体の判定を「正常 (normal)」で返す (本体は変えられない) ので、
 * normal で値が 0 より上なら over (検知) に倒す。NaN は検知にしない。それ以外はそのまま
 * (Refs ippoan/alc-app#983)。
 */
export function alcoholResultFromDevice<T extends string>(result: T, value: number): T | 'over' {
  return result === 'normal' && value > 0 ? 'over' : result
}

/**
 * アルコールの payload から値・判定・使用回数を取り出す (形が違えば null)。
 * CoreS3 は `{type:"alcohol",value:0.000,unit:"mg/L",result:"normal"|"over"|"error",use_count:N}`
 * を送る。`result:"error"` (吹込不良) のときの value は 0.000 固定で測定値ではない。
 *
 * HubMeasurementsViewer (DB の JSONB payload) と useBleGateway (受信直後の生 JSON) の
 * 両方が同じ CoreS3 の wire 形式を読むので、解釈をここに集約する (Refs ippoan/alc-app-s3#135)。
 */
export function readAlcohol(payload: unknown): AlcoholPayload | null {
  if (typeof payload !== 'object' || payload === null) return null
  const p = payload as { value?: unknown, result?: unknown, use_count?: unknown }
  const value = typeof p.value === 'number' ? p.value : null
  const result = typeof p.result === 'string' ? alcoholResultFromDevice(p.result, value ?? 0) : null
  if (value === null && result === null) return null
  const useCount = typeof p.use_count === 'number' ? p.use_count : null
  return { value, result, useCount }
}

/**
 * `readAlcohol` の戻りから `AlcoholReading` を組む。CoreS3 の wire 形式の解釈を
 * ここに集約する方針 (このファイル冒頭の宣言) の延長。
 * 値の無い吹込不良は value 0、use_count 欠落は 0 に倒す。
 */
export function toAlcoholReading(raw: AlcoholPayload | null): AlcoholReading | null {
  if (!raw?.result) return null
  return {
    value: raw.value ?? 0,
    unit: 'mg/L',
    result: raw.result as 'normal' | 'over' | 'error',
    useCount: raw.useCount ?? 0,
    measuredAt: new Date(),
  }
}

/** アルコール判定の色調。表示名・バッジ色・カードの枠色はすべてこの 1 本から決める。 */
export type AlcoholTone = 'green' | 'yellow' | 'red'

/**
 * アルコール判定 (FC-1200 の result) と測定値から色調を決める判定の唯一の入口。
 * 正常 (normal) でも値が 0 より上なら赤 (検知)。サーバの検知メールの定義
 * (alc-measurements-worker の `should_alert` = 値 > 0) と揃える (Refs ippoan/alc-app#436)。
 * 吹込不良 (error) だけ黄に分けるのは、一覧で超過と見分けられるようにするため
 * (ユーザー判断)。超過 (over) と未知の値は赤。
 * 遠隔点呼の記録の値 `pass` / `fail` も受ける: pass は normal と同じ (値 > 0 なら赤)、fail は赤
 * (サーバは pass でも値 > 0 なら検知で中止する。Refs ippoan/alc-app#983)。
 */
export function alcoholTone(result: string, value: number): AlcoholTone {
  if (result === 'normal' || result === 'pass') return value > 0 ? 'red' : 'green'
  if (result === 'error') return 'yellow'
  return 'red'
}

// Tailwind が拾えるよう、クラス名はリテラルで持つ (テンプレートで組み立てない)
const TONE_BADGE: Record<AlcoholTone, string> = {
  green: 'bg-green-100 text-green-800',
  yellow: 'bg-yellow-100 text-yellow-800',
  red: 'bg-red-100 text-red-800',
}

/**
 * アルコール判定の表示名。未知の値はそのまま出す。normal / pass でも値が 0 より上なら「検知」。
 * 遠隔点呼の fail も「検知」(画面の言葉を 1 つにする。Refs ippoan/alc-app#983)。
 */
export function alcoholResultLabel(result: string, value: number): string {
  if (result === 'normal' || result === 'pass') return value > 0 ? '検知' : '正常'
  // 値が 0 より上の検知はすべて「検知」(上限超えかは値の欄の mg/L で分かる。Refs #983)
  if (result === 'fail' || result === 'over') return '検知'
  if (result === 'error') return '測定エラー'
  return result
}

/** アルコール判定のバッジ色 (`bg-*-100 text-*-800`)。色調は `alcoholTone` で決める。 */
export function alcoholResultClass(result: string, value: number): string {
  return TONE_BADGE[alcoholTone(result, value)]
}

/** 打刻に結ばれた点呼の表示 (Refs ippoan/alc-app#436)。 */
export interface PunchTenko {
  /** 種別のバッジ (`業前` / `業後`)。サーバが種別を返さない・それ以外の種別なら null (出さない) */
  typeLabel: string | null
  /** 区分のバッジ (`IT` / `対面` / `遠隔` / `自動` / `通常`。区分名の末尾の「点呼」は外す)。サーバが区分を返さない間は「点呼」 */
  methodLabel: string
  /**
   * 状態の添え書き。記録まで済んだ回は null。`判定待ち` (運行管理者の判定待ち) / `中止` / `点呼中` (セッションが途中) /
   * `中断` (`中断 (キャンセル)` / `中断 (画面を離れた)`。測定を途中でやめた、または始まったまま 10 分を過ぎた) /
   * `測定中` (測定が始まって 10 分以内) / `確定待ち` (測定に点呼のセッションがまだ無い)
   */
  statusLabel: string | null
  /** 添え書きの色。`中止` は赤いバッジ (`bg-red-100 text-red-800`。余白は画面側)、それ以外の添え書きは灰、添え書きが無ければ null */
  statusCls: string | null
  /** アルコールの結果。測定がまだ結果を持たない (測定中・取り止め) ときは null */
  alcohol: { label: string, cls: string, value: string | null } | null
}

/**
 * 打刻一覧の行から、結ばれた点呼の表示を組む。**結ばれていない行は null** (今どおりの表示)。
 * 判定と色は `alcoholResultLabel` / `alcoholResultClass` をそのまま使う (0 より上は赤)。
 * 値は吹込不良 (error) では出さない — そのときの値は測定値ではないため (`readAlcohol` の doc)。
 */
export function punchTenkoOf(
  p: Pick<
    TimePunchWithDevice,
    | 'measurement_id' | 'alcohol_level' | 'result' | 'tenko_recorded' | 'tenko_status' | 'tenko_method' | 'tenko_type' | 'manager_judgment_method'
    | 'measurement_status' | 'measurement_interrupt_reason'
  > & Partial<Pick<TimePunchWithDevice, 'punched_at'>>,
  now: number = Date.now(),
): PunchTenko | null {
  if (!p.measurement_id) return null
  const value = typeof p.alcohol_level === 'number' ? p.alcohol_level : null
  const alcohol = p.result
    ? {
        label: alcoholResultLabel(p.result, value ?? 0),
        cls: alcoholResultClass(p.result, value ?? 0),
        value: p.result !== 'error' && value !== null ? (value === 0 ? '0.0 mg/L' : `${value.toFixed(3)} mg/L`) : null,
      }
    : null
  const status = punchTenkoStatus(p, now)
  return {
    typeLabel: p.tenko_type === 'pre_operation' ? '業前' : p.tenko_type === 'post_operation' ? '業後' : null,
    methodLabel: p.tenko_method ? tenkoMethodLabel(p.tenko_method, p.manager_judgment_method).replace(/点呼$/, '') : '点呼',
    statusLabel: status?.label ?? null,
    statusCls: status ? STATUS_CLS[status.tone] : null,
    alcohol,
  }
}

/** 打刻日時の出どころの添え書き (`punchTimeSourceOf`) */
export interface PunchTimeSource {
  label: '端末' | '受信'
  title: string
}

/**
 * 打刻日時が端末の時計か受信の時刻かの添え書き。backend の CSV の「打刻日時の出どころ」と同じ語。
 * サーバが欄を返さない間 (null / 欠落) は出さない
 */
export function punchTimeSourceOf(p: Pick<TimePunchWithDevice, 'punched_at_source'>): PunchTimeSource | null {
  if (p.punched_at_source === 'device') return { label: '端末', title: '端末の時計の時刻' }
  if (p.punched_at_source === 'received') {
    return { label: '受信', title: 'サーバが受け取った時刻 (画面からの打刻、または端末の時計が合う前の打刻)' }
  }
  return null
}

/**
 * 測定が始まったまま (`measurement_status === 'started'`) の行を「中断」と見なすまでの時間 (打刻からの経過)。
 * 画面からの「中断」の送信が届かなかった回 (電源断・通信断) の受け皿 (Refs ippoan/alc-app#857)
 */
export const MEASUREMENT_STALE_AFTER_MS = 10 * 60 * 1000

/** 測定の中断のやめ方ごとの添え書き */
const INTERRUPT_REASON_LABEL: Record<string, string> = {
  cancel: '中断 (キャンセル)',
  left: '中断 (画面を離れた)',
}

/**
 * 中断した測定の添え書き (打刻履歴・測定の詳細で同じ語)。やめ方が無い・知らない値なら「中断」だけ
 * (Refs ippoan/alc-app#857)
 */
export function measurementInterruptedLabel(reason: string | null | undefined): string {
  return INTERRUPT_REASON_LABEL[reason ?? ''] ?? '中断'
}

/**
 * 点呼の状態の添え書きとその色 (`punchTenkoOf` の `statusLabel` / `statusCls`)。backend の CSV の「点呼記録」(済・判定待ち・中止・未) と同じ切り方で、
 * 済は出さない。サーバが欄を返さない間 (null / 欠落) は確定待ちと言わない — 分からないものを待ちと見せない。
 * 点呼のセッションが無い行は、測定の状態で「中断」「測定中」を出し分ける (Refs ippoan/alc-app#857)。
 * 測定の状態を返さない古い backend では今どおり
 */
type PunchTenkoStatusTone = 'cancelled' | 'note'

/**
 * 点呼のセッションが作られる前にやめた測定の添え書き (`中断 (キャンセル)` など)。やめていなければ null。
 * 始まったまま 10 分を過ぎた測定も中断と見なす。打刻履歴と点呼の一覧で同じ切り方にする
 */
export function abortedMeasurementLabel(
  p: Pick<TimePunchWithDevice, 'tenko_status' | 'measurement_status' | 'measurement_interrupt_reason'>
    & Partial<Pick<TimePunchWithDevice, 'punched_at'>>,
  now: number = Date.now(),
): string | null {
  if (p.tenko_status) return null
  if (p.measurement_status === 'interrupted') return measurementInterruptedLabel(p.measurement_interrupt_reason)
  // 打刻の時刻が無い・読めない行は経過が測れないので中断と見なさない (NaN の比較は false)
  const stale = p.measurement_status === 'started'
    && now - new Date(p.punched_at ?? '').getTime() > MEASUREMENT_STALE_AFTER_MS
  return stale ? '中断' : null
}

// Tailwind が拾えるよう、クラス名はリテラルで持つ (テンプレートで組み立てない)。
// 中止は一覧で目に留まるよう、正常などと同じ形の赤いバッジにする。余白は画面ごとに span 側で持つ
// (Refs yhonda-ohishi-alc/alc-app#676)
const STATUS_CLS: Record<PunchTenkoStatusTone, string> = {
  cancelled: 'rounded font-medium bg-red-100 text-red-800',
  note: 'text-gray-500',
}

function punchTenkoStatus(
  p: Pick<TimePunchWithDevice, 'tenko_status' | 'tenko_recorded' | 'measurement_status' | 'measurement_interrupt_reason'>
    & Partial<Pick<TimePunchWithDevice, 'punched_at'>>,
  now: number,
): { label: string, tone: PunchTenkoStatusTone } | null {
  const note = (label: string) => ({ label, tone: 'note' as const })
  const status = p.tenko_status
  if (status === 'completed') return null
  if (status === 'judgment_pending') return note('判定待ち')
  if (status === 'cancelled' || status === 'interrupted') return { label: '中止', tone: 'cancelled' }
  if (status) return note('点呼中')
  const aborted = abortedMeasurementLabel(p, now)
  if (aborted) return note(aborted)
  if (p.measurement_status === 'started') return note('測定中')
  return p.tenko_recorded === false ? note('確定待ち') : null
}
