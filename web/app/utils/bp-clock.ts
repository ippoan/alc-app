/**
 * 血圧計が付けた測定時刻 (`measured_at`) を、この PC の時計での「いつ測ったか」に直す。
 *
 * 途中で切れた測定は次の接続で遅れて届く。届いた時刻で記録すると、遅れて届いた前の人の値が
 * 次の人の値になるので、測った時刻で見分ける。
 *
 * 血圧計の時計は合わせておらず (ファームは時刻を書かない)、PC とずれている。そこで
 * 「届いた時刻 − 血圧計の時刻」の直近の最小を時計のずれとみなす (すぐ届いた回が最小になる)。
 * 覚えが無い最初の 1 件は遅れを見分けられず、今測ったものとして扱う。
 */
const STORAGE_KEY = 'bp-clock-gaps'
/** 覚えておく件数。古い分を捨てて、時計がゆっくりずれるのに付いていく */
const KEEP = 10
/** 続く 2 件のずれがこの範囲でそろい、どちらも今の最小より大きければ、血圧計の時計が変わったとみなす */
const SAME_GAP_MS = 120_000
/** 秒が 00 の時刻は分までしか持たない機種かもしれないので、その分の終わりまで後ろへ見る */
const MINUTE_MS = 60_000

/** `20260915222351` (血圧計の時計、日本時間) → ミリ秒。日付にならなければ null */
function parseStamp(stamp: number): number | null {
  const m = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/.exec(String(stamp))
  if (!m) return null
  const ms = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}+09:00`)
  return Number.isNaN(ms) ? null : ms
}

function loadGaps(): number[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')
    return Array.isArray(v) ? v.filter((n): n is number => typeof n === 'number') : []
  }
  catch {
    return []
  }
}

/** 測った時刻 (この PC の時計)。`receivedAt` より後にはならない。時刻が付いていなければ null */
export function bpTakenAt(stamp: number | undefined, receivedAt: Date): Date | null {
  const device = stamp === undefined ? null : parseStamp(stamp)
  if (device === null) return null
  const received = receivedAt.getTime()
  const gap = received - device
  const before = loadGaps()
  const last = before.at(-1)
  const jumped = last !== undefined
    && Math.abs(gap - last) <= SAME_GAP_MS
    && Math.min(gap, last) > Math.min(...before.slice(0, -1)) + SAME_GAP_MS
  const gaps = jumped ? [last, gap] : [...before, gap].slice(-KEEP)
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(gaps))
  }
  catch { /* 覚えられなくても、この 1 件は判定できる */ }
  const slack = device % MINUTE_MS === 0 ? MINUTE_MS : 0
  return new Date(Math.min(received, device + Math.min(...gaps) + slack))
}
