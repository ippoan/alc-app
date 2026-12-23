/**
 * 検知器の測定を、電話の着信履歴・点呼簿の行にする (Refs ippoan/alc-app#1130)。
 *
 * - 新しい検知器 = 点呼の記録 (アルコールの値の在る物)、旧検知機 = 旧検知機の PC の記録 (点検は除く)。1 回の測定に 1 行
 * - 着信 (`PhoneCall`) とは別の型にし、並べるときに使う欄 (時刻・社員・印・車両) だけ同じ名前にそろえる
 * - アルコールの値は画面に出すだけで、サーバーへは送らない
 */
import type { ApiEmployee, MeasurementMark, MeasurementSource, MeasurementVehicle, OfficeShortName, PhoneCall, PhoneCallTenkoKind, TenkoSession } from '~/types'
import { ALCOHOL_COLUMN, formatAlcohol, isLegacyAlcoholAlert, isLegacyInspection, type LegacyAlcRow } from '~/utils/legacy-alc'

/** 測定そのもの (社員の名前・印・車両を付ける前) */
export interface Measured {
  /** `<source> <ref>` */
  id: string
  source: MeasurementSource
  ref: string
  /** 測った時刻 (ISO) */
  started_at: string
  employee_id: string | null
  employee_code: string | null
  employee_name: string | null
  /** 画面に出すアルコールの値。空 = 記録に値が無い / null = 印だけが分かっていて、測定をまだ読んでいない */
  alcohol: string | null
  /** 赤で出すか */
  alert: boolean
}

export interface MeasureRow extends Measured {
  employee_department: string | null
  employee_office: string | null
  /** 印をまだ読めていなければ無い */
  tenko_kinds?: PhoneCallTenkoKind[]
  /** 印は点呼簿が自動で付けた物か */
  tenko_auto?: boolean
  /** 点呼簿に載せる日付 (印に付く)。null = 測った日のまま */
  sheet_date?: string | null
  /** 点呼簿で手で選んだ車番 */
  sheet_vehicle?: string | null
  position: MeasurementVehicle | null
}

export const isMeasure = (row: { source: string }): row is MeasureRow => row.source === 'legacy' || row.source === 'session'

/** アルコールの値の文字。旧検知機の PC を読めずに印だけが分かっている測定は「—」 */
export const alcoholText = (row: Pick<Measured, 'alcohol'>) => row.alcohol === null ? '—' : row.alcohol || '値なし'

/** 社員の一覧と営業所の略称から引く表 */
export interface People {
  byId: ReadonlyMap<string, ApiEmployee>
  byCode: ReadonlyMap<string, ApiEmployee>
  /** 部門の名前 → 略称 */
  offices: ReadonlyMap<string, string>
}

const codeOf = (e: ApiEmployee | undefined) => e?.code?.trim() || null

export function indexPeople(employees: readonly ApiEmployee[], offices: readonly OfficeShortName[]): People {
  return {
    byId: new Map(employees.map(e => [e.id, e])),
    byCode: new Map(employees.flatMap(e => codeOf(e) ? [[codeOf(e)!, e]] : [])),
    offices: new Map(offices.flatMap(o => o.name && o.short_name ? [[o.name, o.short_name]] : [])),
  }
}

/** 点呼の記録 → 測定。中断から再開した点呼は元の点呼と同じ測定を指すので、元の (始まりの早い) 1 行だけにする */
export function sessionMeasures(sessions: readonly TenkoSession[], people: People): Measured[] {
  const startOf = (s: TenkoSession) => s.started_at ?? s.created_at
  const first = new Map<string, TenkoSession>()
  for (const s of sessions) {
    if (s.alcohol_value === null) continue
    const key = s.measurement_id ?? s.id
    const before = first.get(key)
    if (!before || Date.parse(startOf(s)) < Date.parse(startOf(before))) first.set(key, s)
  }
  return [...first.values()].map((s) => {
    const employee = people.byId.get(s.employee_id)
    return {
      id: `session ${s.id}`, source: 'session', ref: s.id, started_at: s.alcohol_tested_at ?? startOf(s),
      employee_id: s.employee_id, employee_code: codeOf(employee), employee_name: employee?.name ?? null,
      alcohol: formatAlcohol(String(s.alcohol_value)), alert: s.alcohol_value !== 0,
    }
  })
}

/**
 * 旧検知機の記録 → 測定。1 回の測定に点呼が 2 つ付いた記録 (社員番号と時刻が同じ) は 1 行にまとめる (値が違えば赤いほう)。
 * 社員番号か時刻の読めない行は見分けられないので、数だけ返す
 */
export function legacyMeasures(rows: readonly LegacyAlcRow[], people: People): { measures: Measured[], unreadable: number } {
  const byRef = new Map<string, Measured>()
  let unreadable = 0
  for (const row of rows) {
    if (isLegacyInspection(row)) continue
    const [time, code, name] = row as [string, string, string]
    const at = /^(\d{4})\/(\d{1,2})\/(\d{1,2}) (\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/.exec(time)
    const [y, mo, d, h, mi, s] = (at ?? []).slice(1).map(n => (n ?? '0').padStart(2, '0'))
    const ms = Date.parse(`${y}-${mo}-${d}T${h}:${mi}:${s}+09:00`)
    if (!code || Number.isNaN(ms)) {
      unreadable += 1
      continue
    }
    const ref = `${code} ${y}/${mo}/${d} ${h}:${mi}:${s}`
    const alert = isLegacyAlcoholAlert(row)
    const before = byRef.get(ref)
    if (before && (before.alert || !alert)) continue
    const employee = people.byCode.get(code)
    byRef.set(ref, {
      id: `legacy ${ref}`, source: 'legacy', ref, started_at: new Date(ms).toISOString(),
      employee_id: employee?.id ?? null, employee_code: code, employee_name: employee?.name ?? (name || null),
      alcohol: row[ALCOHOL_COLUMN]!, alert,
    })
  }
  return { measures: [...byRef.values()], unreadable }
}

/** 印だけが分かっている測定 (旧検知機の PC につながらないとき) */
function markedOnly(m: MeasurementMark, people: People): Measured {
  const employee = people.byCode.get(m.employee_code ?? '')
  return {
    id: `${m.source} ${m.ref}`, source: m.source, ref: m.ref, started_at: m.measured_at,
    employee_id: employee?.id ?? null, employee_code: m.employee_code, employee_name: m.employee_name,
    alcohol: null, alert: false,
  }
}

/** 測定に社員の営業所・印・車両を付けて、新しい順に並べる。`vehicles` に無い測定は、印をまだ聞いていない */
export function buildMeasureRows(
  measures: readonly Measured[], marks: ReadonlyMap<string, MeasurementMark>, vehicles: ReadonlyMap<string, MeasurementVehicle | null>, people: People,
): MeasureRow[] {
  const known = new Set(measures.map(m => m.id))
  const all = [...measures, ...[...marks].filter(([id]) => !known.has(id)).map(([, m]) => markedOnly(m, people))]
  return all.map((m): MeasureRow => {
    const mark = marks.get(m.id)
    const department = people.byId.get(m.employee_id ?? '')?.department ?? null
    return {
      ...m,
      employee_department: department,
      employee_office: people.offices.get(department ?? '') ?? null,
      tenko_kinds: mark ? mark.tenko_kinds : vehicles.has(m.id) ? [] : undefined,
      tenko_auto: !!mark?.tenko_auto,
      sheet_date: mark?.sheet_date ?? null,
      sheet_vehicle: mark?.sheet_vehicle ?? null,
      position: mark?.vehicle ?? vehicles.get(m.id) ?? null,
    }
  }).sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at))
}
