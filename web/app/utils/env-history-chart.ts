/**
 * 環境センサーの履歴のグラフの計算 (画面は `EnvSensorHistory.vue`)。時刻は epoch ms、目盛りは日本時間
 */
import type { EnvHistoryRow } from '~/types/env-sensor'

const JST_OFFSET_MS = 9 * 3600_000

/** epoch ms → 日本時間の `YYYY-MM-DD HH:MM` */
export function jstMinute(ms: number): string {
  return new Date(ms + JST_OFFSET_MS).toISOString().slice(0, 16).replace('T', ' ')
}

/** 値が全部入るきりのよい目盛り (下から順)。値が無ければ空 */
export function niceTicks(values: number[]): number[] {
  if (values.length === 0) return []
  const min = values.reduce((a, b) => Math.min(a, b))
  const max = values.reduce((a, b) => Math.max(a, b))
  // 変化が小さいときに、細かい揺れを大きく見せない (最低でも 0.5 きざみ)
  const step = [0.5, 1, 2, 5, 10, 20, 50].find(s => (max - min) / s <= 5) ?? 100
  const from = Math.floor(min / step)
  const to = Math.max(Math.ceil(max / step), from + 1)
  return Array.from({ length: to - from + 1 }, (_, i) => (from + i) * step)
}

/** `everyMs` ごとの、日本時間の 0 時から数えてきりのよい時刻 */
export function timeTicks(from: number, to: number, everyMs: number): number[] {
  const out: number[] = []
  for (let t = Math.ceil((from + JST_OFFSET_MS) / everyMs) * everyMs - JST_OFFSET_MS; t <= to; t += everyMs) out.push(t)
  return out
}

/**
 * 折れ線の SVG の path。値の無い所と、測定が `stepMs` の 1.5 倍を超えて途切れた所では線を切る
 * (止まっていた間を、測ったように見せない)。1 点だけの所は点になる (`stroke-linecap: round`)
 */
export function linePath(rows: EnvHistoryRow[], column: 1 | 2 | 3, stepMs: number, x: (t: number) => number, y: (v: number) => number): string {
  let path = ''
  let last = -Infinity
  for (const row of rows) {
    const v = row[column]
    if (v === null) continue
    const point = `${x(row[0]).toFixed(1)} ${y(v).toFixed(1)}`
    path += row[0] - last > stepMs * 1.5 ? `M${point}h0` : `L${point}`
    last = row[0]
  }
  return path
}
