/**
 * この PC につながっている COM ポートと USB の機械を、拠点カメラ拡張 (alc-cam 0.5.34〜) に聞く (Refs ippoan/alc-app#1324)。
 *
 * 席の機械が止まったとき「USB ごと見えなくなった」「見えているが無音」「見えているがドライバの異常」を後から見分けるため、
 * 席の診断ログ (`useAlarmWatch`) と Windows のログのメール (`windows-log`) が使う。返事の仕様は alc-cam の
 * `docs/extension-messages.md` の「usb_ports」。
 *
 * ★ 聞くたびに PC の中で小さなプログラムが 1 回起動する。短い間隔で繰り返さない
 * ★ import するのは `alc-cam-extension` だけ (import の輪を作らない)
 */
import { askExtension } from '~/utils/alc-cam-extension'

/** 拡張の返事を待つ上限 (拡張が host を待つ上限 10 秒より少し長く) */
export const USB_PORTS_TIMEOUT_MS = 12_000

/** つながっている機械の 1 行。取れなかった値は null (`problem` は 0 = 正常、null = 状態が分からない) */
export interface UsbPort {
  port: string | null
  vid: string | null
  pid: string | null
  interface: string | null
  name: string
  problem: number | null
}

/** `error` は `absent` (拡張が無い)・`timeout` (返事が無い)・拡張の文 (0.5.33 までの拡張は `unknown`) */
export type UsbPortsResult = { ok: true, ports: UsbPort[] } | { ok: false, error: string }

/** 今つながっている機械を聞く。投げない */
export async function readUsbPorts(): Promise<UsbPortsResult> {
  const sent = await askExtension({ type: 'usb_ports' }, USB_PORTS_TIMEOUT_MS)
  if (sent.kind !== 'reply') return { ok: false, error: sent.kind }
  const r = sent.reply as { ok?: unknown, ports?: unknown, error?: unknown } | null
  if (r?.ok === true && Array.isArray(r.ports)) return { ok: true, ports: r.ports as UsbPort[] }
  return { ok: false, error: typeof r?.error === 'string' && r.error ? r.error : '拡張の返事を読めませんでした' }
}

/** 席の機械 (Vein Station・VoiceS3R 等) の VID */
const SEAT_VID = '303A'
const rank = (p: UsbPort) => p.vid === SEAT_VID ? 0 : p.problem !== 0 ? 1 : 2

/** 途中で切っても要る行が残る順 (席の機械 → 正常と言えない機械 → ほか) */
export function sortUsbPorts(ports: UsbPort[]): UsbPort[] {
  return [...ports].sort((a, b) => rank(a) - rank(b))
}

/** 1 行の文の上限。診断ログの 1 行は 300 字で切れるので、前に付く印 (`app log [vein] usb_ports reason=…`) の分を引く */
export const USB_PORTS_LINE_MAX = 240

/** 診断ログの 1 行にする: `COM5 303A:1001/00 p0, - 0000:0000 p43`。入り切らない分は `+N`、0 台は `none` */
export function usbPortsLine(ports: UsbPort[]): string {
  if (!ports.length) return 'none'
  const items = sortUsbPorts(ports)
    .map(p => `${p.port ?? '-'} ${p.vid ?? '-'}:${p.pid ?? '-'}${p.interface === null ? '' : `/${p.interface}`} p${p.problem ?? '?'}`)
  let line = items.join(', ')
  for (let shown = items.length - 1; line.length > USB_PORTS_LINE_MAX; shown--) {
    line = [...items.slice(0, shown), `+${items.length - shown}`].join(', ')
  }
  return line
}
