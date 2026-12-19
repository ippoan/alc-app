// 旧アルコール検知機の .dat (Shift_JIS・CRLF。IT点呼 の 42 列と対面の 10 列) を組み立てる。氏名などは架空のもの

let table: Map<string, number[]> | null = null

/** 文字 → Shift_JIS のバイト列の表 (エンコーダが無いので、復号を総当たりして逆引きを作る) */
function sjisTable(): Map<string, number[]> {
  if (table) return table
  table = new Map()
  const decoder = new TextDecoder('shift_jis')
  for (let b = 0; b < 0x80; b++) table.set(String.fromCharCode(b), [b])
  for (let hi = 0x81; hi <= 0xfc; hi++) {
    if (hi >= 0xa0 && hi <= 0xdf) continue
    for (let lo = 0x40; lo <= 0xfc; lo++) {
      const ch = decoder.decode(new Uint8Array([hi, lo]))
      if (ch.length === 1 && ch !== '\ufffd' && !table.has(ch)) table.set(ch, [hi, lo])
    }
  }
  return table
}

/** 文字列 → Shift_JIS の base64 */
export function sjisBase64(text: string): string {
  const bytes = [...text].flatMap((ch) => {
    const b = sjisTable().get(ch)
    if (!b) throw new Error(`Shift_JIS に無い文字: ${ch}`)
    return b
  })
  return btoa(bytes.map(b => String.fromCharCode(b)).join(''))
}

/** 42 列の 1 行。`cols` は 1 始まりの列番号 → 値 (省いた列は既定値) */
export function datLine(cols: Record<number, string> = {}): string {
  const base: Record<number, string> = {
    1: '1001', 2: '見本太郎', 3: '見本営業所', 4: '0.000', 5: '2026/12/18', 6: '08:05', 7: '対面', 8: '08:10',
    9: 'a.jpg', 10: 'a.avi', 11: '点呼花子', 32: '前', 34: 'OK', 37: 'X-1', 41: '""', 42: '"安全運転"',
  }
  return Array.from({ length: 42 }, (_, i) => cols[i + 1] ?? base[i + 1] ?? (i + 1 >= 12 && i + 1 <= 31 ? '○' : '')).join(',')
}

/** 対面の 10 列の 1 行。日付は Excel のシリアル値 (46374 = 2026-12-18)、時刻は 1 日に対する割合 */
export function measureLine(over: { code?: string, alcohol?: string, day?: string, time?: string, photo?: string } = {}): string {
  const { code, alcohol, day, time, photo } = { code: '2001', alcohol: '0', day: '46374', time: '.5', photo: 'm.jpg', ...over }
  return `${code},${alcohol},${day},${time},"${photo}","",0,0,0,0`
}

export function datFile(...lines: string[]): string {
  return sjisBase64(lines.map(l => `${l}\r\n`).join(''))
}
