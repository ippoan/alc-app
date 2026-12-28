/**
 * 血圧計が付けた測定時刻 (`measured_at`) を、この PC の時計での「いつ測ったか」に直す。
 *
 * 途中で切れた測定は次の接続で遅れて届く。届いた時刻で記録すると、遅れて届いた前の人の値が
 * 次の人の値になるので、測った時刻で見分ける。
 *
 * 血圧計の時計は PC とずれていることがある (ファームが時刻を入れるのは、日時を失ったオムロン機を
 * ペアリングしたときだけ)。そこで「届いた時刻 − 血圧計の時刻」の直近の最小を時計のずれとみなす
 * (すぐ届いた回が最小になる)。覚えが無い最初の 1 件は遅れを見分けられず、今測ったものとして扱う。
 *
 * ずれは **血圧計の種類 (`meter`) ごとに覚える**。2 台つないだ端末で 1 本にまとめると、時計の
 * 遅れているほうの正しい測定まで「前に測った値」に見えて捨ててしまう。
 */
const STORAGE_KEY = 'bp-clock-gaps'
/** 種類ごとに覚えておく件数。古い分を捨てて、時計がゆっくりずれるのに付いていく */
const KEEP = 10
/** 続く 2 件のずれがこの範囲でそろい、どちらも今の最小より大きければ、血圧計の時計が変わったとみなす */
const SAME_GAP_MS = 120_000
/** その 2 件が届いた間隔の下限。溜まった古い記録が続けて届いただけのものを、時計が変わったと取り違えない */
const SEPARATE_MS = 30_000
/** 秒が 00 の時刻は分までしか持たない機種かもしれないので、その分の終わりまで後ろへ見る */
const MINUTE_MS = 60_000

/** 1 件の「届いた時刻 − 血圧計の時刻」(`gap`) と、届いた時刻 (`at`) */
interface Gap { gap: number, at: number }

/** `20260915222351` (血圧計の時計、日本時間) → ミリ秒。日付にならなければ null */
function parseStamp(stamp: number): number | null {
  const m = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/.exec(String(stamp))
  if (!m) return null
  const ms = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}+09:00`)
  return Number.isNaN(ms) ? null : ms
}

function loadGaps(key: string): Gap[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    return Array.isArray(v) ? v.filter((g): g is Gap => typeof g?.gap === 'number' && typeof g.at === 'number') : []
  }
  catch {
    return []
  }
}

/**
 * 測った時刻 (この PC の時計)。`receivedAt` より後にはならない。時刻が付いていなければ null。
 * `meter` はどの血圧計かの印。覚えたずれは、これが同じもの同士でだけ比べる
 */
export function bpTakenAt(stamp: number | undefined, receivedAt: Date, meter: string): Date | null {
  const device = stamp === undefined ? null : parseStamp(stamp)
  if (device === null) return null
  const key = `${STORAGE_KEY}:${meter}`
  const received = receivedAt.getTime()
  const now: Gap = { gap: received - device, at: received }
  const before = loadGaps(key)
  const last = before.at(-1)
  const jumped = last !== undefined
    && received - last.at >= SEPARATE_MS
    && Math.abs(now.gap - last.gap) <= SAME_GAP_MS
    && Math.min(now.gap, last.gap) > Math.min(...before.slice(0, -1).map(g => g.gap)) + SAME_GAP_MS
  const gaps = jumped ? [last, now] : [...before, now].slice(-KEEP)
  try {
    localStorage.setItem(key, JSON.stringify(gaps))
  }
  catch { /* 覚えられなくても、この 1 件は判定できる */ }
  const slack = device % MINUTE_MS === 0 ? MINUTE_MS : 0
  return new Date(Math.min(received, device + Math.min(...gaps.map(g => g.gap)) + slack))
}
