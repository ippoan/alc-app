/**
 * 画面で組み立てる CSV (サーバの CSV の口が無い一覧用)。Excel で開けるよう BOM 付き UTF-8・CRLF。
 * 値は全部 `"` で囲み、中の `"` は 2 つにする (カンマ・改行を含む値も 1 セルのまま)。
 */
export function toCsv(rows: ReadonlyArray<ReadonlyArray<string | number | null | undefined>>): string {
  const line = (r: ReadonlyArray<string | number | null | undefined>) =>
    r.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')
  return `﻿${rows.map(line).join('\r\n')}\r\n`
}

/** CSV の文字列をブラウザに保存させる */
export function saveCsv(text: string, filename: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}
