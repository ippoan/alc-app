/**
 * USB の機体が名乗らなかった回の、機体から届いた行と終わり方を診断ログに残す。
 *
 * Station C6 が「ポートは開けて文字も届くのに `DEVICE` に答えない」とき、行数しか残らず、再起動なのか・
 * 書き込み待ちの起動なのか・問いが届いていないのかを後から分けられなかった (2026-12-29 本社)。
 *
 * 送り待ち (`appendAppLog`) に入れるので、鍵の無い端末でも 1 分ごとに signaling の `/device-log` へ届く。
 * `/device-log` は認証の無い口なので、**中身を出すのは下の形の行だけ**。ほかの行 (カードの番号・測定値・署名を
 * 含みうる) は種類か文字数だけにする。
 */
import { appendAppLog } from '~/utils/serialDiagLog'
import { redactVeinLine } from '~/utils/vein-line-log'

/** 1 回の失敗で残す行数。起動の頭 (リセットの理由) と、終わる直前の両方を残す */
const HEAD_LINES = 12
const TAIL_LINES = 12

/** 中身を出してよい行: ROM の起動表示・ESP-IDF 自身のログ・異常終了・機体の状態の `EVT`・問いへの返事 */
const SAFE_LINE = [
  /^(ESP-ROM:|Build:|rst:|SPIWP:|mode:|load:|entry |waiting for download|Saved PC:|invalid header:)/,
  // 自作の部品 (`alc_hub_…`) のログは IDm・免許証の日付・測定値を出すことがあるので、下で名前だけにする
  /^[EWID] \(\d+\) (?!alc_)/,
  /^[EWID] \(\d+\) alc_hub_drivers::nfc: nfc heartbeat /,
  /^(Guru Meditation|abort\(\)|Rebooting|assert failed|Backtrace:|thread '.*' .*panicked)/,
  /^EVT (BOOT|HEAP|NFC_ALIVE|NFC_READY|NFC_INIT_NG|NFC_PROBE|NFC_STALL|NFC_POLL_ORDER|NFC_PRESENT_SRC|NFC_PRESENCE_GATE)\b/,
  /^(DEVICE|STATUS) /,
]
// 端末の色付けと制御文字 (ESP-IDF のログの頭に付く)
// eslint-disable-next-line no-control-regex
const CONTROL = /\u001B\[[0-9;]*m|[\u0000-\u001F\u007F]/g

/** 残してよい形にした 1 行 */
export function describeProbeLine(raw: string): string {
  const line = raw.replace(CONTROL, '')
  if (SAFE_LINE.some(re => re.test(line))) return redactVeinLine(line)
  const kind = line.match(/^(?:(?:EVT|OK|ERR) [A-Z][A-Z0-9_]*\b|[EWID] \(\d+\) alc_[\w:]+)/)
  return `${kind ? `${kind[0]} ` : ''}<${line.length} 文字>`
}

/** 名乗らなかった 1 回を残す。`summary` は終わり方 */
export function recordProbeFailure(summary: string, lines: readonly string[]): void {
  appendAppLog(`[PROBE] ${summary} lines=${lines.length}`)
  lines.forEach((line, i) => {
    if (i < HEAD_LINES || i >= lines.length - TAIL_LINES) appendAppLog(`[PROBE] ${i + 1}: ${describeProbeLine(line)}`)
  })
}
