/**
 * 点呼簿の電話・旧検知機の測定に、車の動態 (位置のログ) から始業・中間・終業の印を自動で付ける (Refs ippoan/alc-app#1214)。
 *
 * 自動の印は `tenko_auto` を付けてサーバーに残し、人が付けた印と見分ける。動態が足されたら付け直すが、人が付けた印は変えない。
 * 運行は、休息・運行外・運行終了で区切られた、運転・積み・降しの続き。
 * - 中間: 電話が運行の中 (運転・積み・降しの間と、その合間の停車・休憩)。旧検知機の測定には付けない
 * - 始業: 運行と運行の間で、次の運行の方が近い
 * - 終業: 運行と運行の間で、終わった運行の方が近い (休息に入る前の停車・休憩も含む)
 * 始業・終業は 1 つの運行に 1 つ。その運行に人が付けた始業・終業があれば、自動では足さない。
 * 新しい検知器の測定と、動態で決められない物は印なしのまま
 */
import type { DtakoVehicleLog, PhoneCallTenkoKind } from '~/types'
import { isMeasure } from '~/utils/measure-rows'
import type { TimedEntry } from '~/utils/tenko-sheet'
import { barKindOf } from '~/utils/tenko-timeline'

const MINUTE = 60_000
/** 動態は約 10 分おきなので、運行の終わりのこの時間前からは、もう終わったとみなす */
const END_MARGIN_MS = 10 * MINUTE
/** 運行の端からこれより離れた物は、始業・終業にしない */
const EDGE_MS = 4 * 60 * MINUTE
/** 一番新しい動態がこれより古ければ、まだ運転・積み・降しの途中とはみなさない */
const STALE_MS = 30 * MINUTE

interface Point {
  at: number
  /** work = 運転・積み・降し / off = 休息・運行外・運行終了 / pause = 停車・休憩など */
  kind: 'work' | 'off' | 'pause'
  /** ここまでに始まった運行の数 (= 今の、無ければ直前の運行の番号) */
  run: number
}

function kindOf(state: string): Point['kind'] {
  if (state === '運行外' || state === '運行終了') return 'off'
  const bar = barKindOf(state)
  if (bar === 'rest') return 'off'
  return bar === 'work' || bar === 'break' ? 'pause' : 'work'
}

function pointsOf(logs: readonly DtakoVehicleLog[]): Point[] {
  let run = 0
  let off = true
  return logs.map(l => ({ at: Date.parse(l.DataDateTime), kind: kindOf(l.AllState) })).sort((a, b) => a.at - b.at).map((p) => {
    if (p.kind === 'work' && off) run++
    if (p.kind !== 'pause') off = p.kind === 'off'
    return { ...p, run }
  })
}

/** 時刻の場所。`kind` は付ける印 (決められなければ null)、`between` は運行と運行の間か (`run` は終わった方) */
interface Place { kind: PhoneCallTenkoKind | null, run: number, between: boolean }

function placeOf(points: readonly Point[], at: number): Place | null {
  const i = points.findLastIndex(p => p.at <= at)
  if (i < 0) return null
  /** 今の、無ければ直前の、運転・積み・降しの続きの最後の点 */
  let last = points.findLastIndex((p, n) => n <= i && p.kind === 'work')
  while (points[last + 1]?.kind === 'work') last++
  const run = last < 0 ? 0 : points[last]!.run
  const end = points[last + 1]?.at ?? Infinity
  if (points[i]!.kind === 'work' && end - at > END_MARGIN_MS) {
    return { kind: end < Infinity || at - points[i]!.at <= STALE_MS ? 'mid' : null, run, between: false }
  }
  const next = points.findIndex((p, n) => n > last && p.kind === 'work')
  const toNext = next < 0 ? Infinity : points[next]!.at - at
  if (!points.slice(last + 1, next < 0 ? undefined : next).some(p => p.kind === 'off')) {
    return { kind: next < 0 || last < 0 ? null : 'mid', run, between: false }
  }
  const fromEnd = last < 0 ? Infinity : Math.abs(at - end)
  const [kind, distance] = toNext <= fromEnd ? ['pre', toNext] as const : ['post', fromEnd] as const
  return { kind: distance <= EDGE_MS ? kind : null, run, between: true }
}

/** その印がどの運行の物か。運行の間の物は、終業なら終わった運行、ほかは次の運行 */
const runOf = (kind: PhoneCallTenkoKind, p: Place) => p.between && kind !== 'post' ? p.run + 1 : p.run

/** 人が付けた印か */
const isByHand = (c: TimedEntry) => !!c.tenko_kinds?.length && !c.tenko_auto

/**
 * 1 台の電話・測定 `entries` のうち、人が印を付けていない物に自動で付ける印 (id → 印。null は付けない・前に自動で付けた物は外す)。
 * 動態で決められない物は入らない (今のまま)。`logs` は前後の日も含めたその車の動態
 */
export function autoTenkoKinds(entries: readonly (TimedEntry & { id: string })[], logs: readonly DtakoVehicleLog[]): Map<string, PhoneCallTenkoKind | null> {
  const points = pointsOf(logs)
  const placed = entries.flatMap((c) => {
    const at = Date.parse(c.started_at)
    const place = placeOf(points, at)
    return place ? [{ c, at, place }] : []
  })
  /** 人が付けた印の `<印> <運行>` → 一番遅い時刻 */
  const byHand = new Map<string, number>()
  for (const { c, at, place } of placed) {
    for (const kind of isByHand(c) ? c.tenko_kinds! : []) {
      const key = `${kind} ${runOf(kind, place)}`
      byHand.set(key, Math.max(at, byHand.get(key) ?? 0))
    }
  }
  const result = new Map<string, PhoneCallTenkoKind | null>()
  /** 始業・終業の候補。運行ごとに 1 つに絞る */
  const edges = new Map<string, { id: string, kind: PhoneCallTenkoKind, measure: boolean, at: number }>()
  for (const { c, at, place } of placed) {
    const { kind } = place
    // 印の欄の無い古い応答 (undefined) にも付けない
    if (!kind || !c.tenko_kinds || isByHand(c) || c.source === 'session') continue
    const measure = isMeasure(c)
    const key = `${kind} ${runOf(kind, place)}`
    const hand = byHand.get(key)
    if (kind === 'mid') {
      // Excel に入る中間は一番早い 1 つなので、人が選んだ物より前には足さない
      result.set(c.id, measure || (hand && at < hand) ? null : kind)
      continue
    }
    result.set(c.id, null)
    if (hand) continue
    const before = edges.get(key)
    // 電話より測定を、同じなら運行に近い方 (始業は遅い方・終業は早い方) を取る
    const better = !before || (measure === before.measure ? (kind === 'pre' ? at >= before.at : at < before.at) : measure)
    if (better) edges.set(key, { id: c.id, kind, measure, at })
  }
  for (const { id, kind } of edges.values()) result.set(id, kind)
  return result
}
