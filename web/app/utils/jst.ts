/**
 * JST (Asia/Tokyo, UTC+9) の暦日ユーティリティ。
 *
 * **このアプリの「今日」は JST 固定**で、サーバ側もそう作られている
 * (rust-alc-api の `list_today_punches` が `Asia/Tokyo`、CSV 出力が
 * `FixedOffset::east(9h)`)。ブラウザのローカル時刻で切ると、**JST 以外に
 * 設定された端末でサーバと「今日」が食い違う** (Refs ippoan/alc-app-s3#134)。
 *
 * 日本には夏時間が無いので固定オフセットで足りる。
 */
const JST_OFFSET_MS = 9 * 60 * 60 * 1000

/**
 * JST の「今日」の 0 時を ISO 文字列 (UTC 表記) で返す。
 * API の `date_from` にそのまま渡せる。
 */
export function jstTodayStartIso(now: Date = new Date()): string {
  // +9h してから UTC として日付を切り出すと JST の暦日になる
  const shifted = new Date(now.getTime() + JST_OFFSET_MS)
  const midnightUtc = Date.UTC(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth(),
    shifted.getUTCDate(),
  )
  // その暦日の JST 0 時 = UTC 0 時 − 9h
  return new Date(midnightUtc - JST_OFFSET_MS).toISOString()
}

/**
 * JST の「今日」を `YYYY-MM-DD` で返す (`<input type="date">` の初期値用)。
 *
 * **`new Date().toISOString().slice(0, 10)` は UTC の日付**なので、JST の
 * 00:00〜09:00 のあいだは「昨日」になる。日付を UTC で決めて範囲だけ `+09:00`
 * で作ると、**正しい範囲を間違った日に対して**引くことになる。
 */
export function jstTodayDate(now: Date = new Date()): string {
  return new Date(now.getTime() + JST_OFFSET_MS).toISOString().slice(0, 10)
}

/** JST の暦日 `YYYY-MM-DD` の 0 時を ISO 文字列 (UTC 表記) で返す (API の `date_from` 用) */
export function jstDateStartIso(date: string): string {
  return new Date(`${date}T00:00:00+09:00`).toISOString()
}

/** JST の暦日 `YYYY-MM-DD` の終わり (翌日 0 時の 1 ミリ秒前) を返す (API の `date_to` は「以前」なので) */
export function jstDateEndIso(date: string): string {
  return new Date(Date.parse(jstDateStartIso(shiftJstDate(date, 1))) - 1).toISOString()
}

/** 暦日 `YYYY-MM-DD` を days 日ずらす (月・年をまたいでよい) */
export function shiftJstDate(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}

/** 暦日 `YYYY-MM-DD` を `M/D` で返す (画面の見出し用) */
export function jstMonthDay(date: string): string {
  const [, m, d] = date.split('-').map(Number)
  return `${m}/${d}`
}
