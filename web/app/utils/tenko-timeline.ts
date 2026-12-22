/**
 * 点呼簿の車の 1 日 (日本時間の 0〜24 時) の帯グラフ (`TenkoDayTimeline`) の計算。位置と幅は 1 日を 100 とした割合 (Refs ippoan/alc-app#1214)。
 */
import type { DtakoOperation, DtakoVehicleLog } from '~/types'
import { jstDateStartIso, jstMonthDay } from '~/utils/jst'
import { isMeasure } from '~/utils/measure-rows'
import { callTime, dtakoWallClockMs, entryDate, operationsOfDay, sheetDateOf, vehicleKeyOf, vehicleStateRuns, type TimedEntry } from '~/utils/tenko-sheet'

const DAY_MS = 24 * 60 * 60_000
/** 名札 1 枚の幅 (1 日を 100 とした割合)。重なる名札は段を分ける */
const LABEL_WIDTH = 11

/** 帯の種類: `work` は停車と、ほかのどれでもない状態 */
export type TimelineBarKind = 'drive' | 'load' | 'unload' | 'work' | 'break' | 'rest'
export interface TimelineBar { kind: TimelineBarKind, left: number, width: number, title: string }
export interface TimelineMark {
  id: string
  /** 電話は ☎、検知器の測定は ◆ */
  symbol: '☎' | '◆'
  /** 印の字 (始・中・終)。印なしは空 */
  kinds: string
  /** 自動で付いた印か */
  auto: boolean
  time: string
  left: number
  /** 名札の段 (0 が帯に一番近い) */
  lane: number
  /** 右の端に近いので、名札を線の左に出す */
  toLeft: boolean
}

/** 時刻の位置。その日の外は端に寄せる */
const positionOf = (ms: number, date: string) => Math.min(100, Math.max(0, (ms - Date.parse(jstDateStartIso(date))) / DAY_MS * 100))

/** その日に掛かる分だけの帯。掛からなければ null */
function barOf(from: number, to: number, date: string): { left: number, width: number } | null {
  const left = positionOf(from, date)
  const width = positionOf(to, date) - left
  return width > 0 ? { left, width } : null
}

/** 帯を出さない状態 */
const NO_BAR: readonly string[] = ['', '運行外', '運行終了']
const BAR_KIND: Readonly<Record<string, TimelineBarKind>> = { 運転: 'drive', 積み: 'load', 降し: 'unload', 休憩: 'break', 休息: 'rest' }
/** 状態の帯の種類。「積み開始」等の開始の点は、その状態の始まり。「積み終了」等の終了の点の後は、次の点まで `work`。高速道・専用道の出入りは走っている間の点 */
export const barKindOf = (state: string): TimelineBarKind => /^(高速|専用)道/.test(state) ? 'drive' : BAR_KIND[state.replace(/開始$/, '')] ?? 'work'
/** 帯の色と凡例の字。運転・積み・降し・休息はデジタコの画面の色に合わせる */
export const TIMELINE_BARS: Readonly<Record<TimelineBarKind, { label: string, color: string }>> = {
  drive: { label: '運転', color: 'bg-gray-600' },
  load: { label: '積み', color: 'bg-green-500' },
  unload: { label: '降し', color: 'bg-orange-400' },
  work: { label: '停車など', color: 'bg-blue-200' },
  break: { label: '休憩', color: 'bg-blue-500' },
  rest: { label: '休息', color: 'bg-purple-500' },
}
const hhmm = (iso: string) => callTime({ started_at: iso })

/** 動態の帯 (運行外・運行終了の間は空ける) */
export const stateBars = (logs: readonly DtakoVehicleLog[], date: string): TimelineBar[] => vehicleStateRuns(logs).flatMap((r) => {
  const bar = NO_BAR.includes(r.state) ? null : barOf(Date.parse(r.from), Date.parse(r.to), date)
  return bar ? [{ ...bar, kind: barKindOf(r.state), title: `${r.state} ${hhmm(r.from)}〜${hhmm(r.to)}` }] : []
})

/** 日報 (運行) の帯。帰着が分からない運行は出さない */
export const operationBars = (operations: readonly DtakoOperation[], date: string): { left: number, width: number }[] => operations.flatMap((o) => {
  const bar = o.departure_at && o.return_at ? barOf(dtakoWallClockMs(o.departure_at), dtakoWallClockMs(o.return_at), date) : null
  return bar ? [bar] : []
})

/** 終業＋次の始業の 1 件は「終始」の順に出す */
const KIND_CHARS = [['post', '終'], ['pre', '始'], ['mid', '中']] as const

/**
 * 電話・測定の名札。「×」(点呼簿に登録しない) だけの物は出さない。別の日から移した物は、端に日付を付けて出す。
 * 上の段の線が下の段の名札を横切らないよう、名札が線の右に付く物は遅い物から、左に付く物 (右の端) は早い物から下の段に置く
 */
export function timelineMarks(entries: readonly (TimedEntry & { id: string })[], date: string): TimelineMark[] {
  const placed = entries.filter(c => !c.tenko_kinds?.length || c.tenko_kinds.some(k => k !== 'skip')).map((c) => {
    const left = positionOf(Date.parse(c.started_at), date)
    const toLeft = left > 100 - LABEL_WIDTH
    return { c, left, toLeft, start: toLeft ? left - LABEL_WIDTH : left }
  }).sort((a, b) => Date.parse(a.c.started_at) - Date.parse(b.c.started_at))
  /** 段ごとの、置いた名札の左の端 */
  const lanes: number[][] = []
  return [...placed.filter(p => p.toLeft), ...placed.filter(p => !p.toLeft).reverse()].map(({ c, left, toLeft, start }) => {
    const free = lanes.findIndex(starts => starts.every(s => Math.abs(s - start) >= LABEL_WIDTH))
    const lane = free < 0 ? lanes.push([]) - 1 : free
    lanes[lane]!.push(start)
    const day = entryDate(c)
    return {
      id: c.id,
      symbol: isMeasure(c) ? '◆' : '☎',
      kinds: KIND_CHARS.filter(([k]) => c.tenko_kinds?.includes(k)).map(([, char]) => char).join(''),
      auto: !!c.tenko_auto,
      time: day === date ? callTime(c) : `${jstMonthDay(day)} ${callTime(c)}`,
      left, lane, toLeft,
    }
  })
}

/** 前の日・次の日の帯 1 本: その日に乗っていた車と、その車での電話・測定と運行 */
export interface NeighborStrip { key: string, entries: (TimedEntry & { id: string })[], operations: DtakoOperation[] }

/**
 * 点呼簿の行 (車番 `key`) の乗務員 `people` (employees.id) の、別の日 `day` の帯。その日に乗っていた車ごとに 1 本 (日によって車が違うことがある)。
 * 乗務員が分からない行 (`people` が空) は同じ車の物を、乗っていた車が分からない日は同じ車を出す。車の分からない電話・測定は 1 本目に入れる
 */
export function neighborStrips(key: string, day: string, people: ReadonlySet<string>, entries: readonly (TimedEntry & { id: string })[], operations: readonly DtakoOperation[]): NeighborStrip[] {
  const isMine = (person: string | null | undefined, vehicle: string) => people.size ? people.has(person ?? '') : vehicle === key
  const strips = new Map<string, NeighborStrip>()
  const stripOf = (vehicle: string) => {
    const strip = strips.get(vehicle) ?? { key: vehicle, entries: [], operations: [] }
    strips.set(vehicle, strip)
    return strip
  }
  for (const [vehicle, list] of operationsOfDay(operations, day)) {
    for (const o of list) if (isMine(o.driver_id, vehicle)) stripOf(vehicle).operations.push(o)
  }
  const unknown: NeighborStrip['entries'] = []
  for (const c of entries.filter(c => sheetDateOf(c) === day)) {
    const vehicle = vehicleKeyOf(c, operations)
    if (isMine(c.employee_id, vehicle)) (vehicle ? stripOf(vehicle).entries : unknown).push(c)
  }
  if (!strips.size) stripOf(key)
  const all = [...strips.values()]
  all[0]!.entries.push(...unknown)
  return all
}
