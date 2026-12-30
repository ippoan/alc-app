/**
 * 離れた席の PC の Windows のログを、システム管理者がボタンで取り、報告メールで受け取る (Refs ippoan/alc-app#1324)。
 *
 * - 席の側: 遠隔の命令 (`utils/kiosk-remote`) が {@link runWindowsLog} を呼ぶ。拠点カメラ拡張 (alc-cam 0.5.33〜) に
 *   期間だけを渡して読ませ、テキストにして報告メールに付ける。画面には何も出さない
 * - 管理者の側: {@link requestWindowsLogText} が命令を出し、結果を文言で返す (「テスト着信・席のログアウト」のタブ)
 *
 * - 拡張か host が古くて読めないときは、席がその場で拡張の更新を始める。管理者が自分で始めさせる「拡張を更新」の文言
 *   ({@link requestExtensionUpdateText}) もここ
 *
 * ★ ログの中身は返事に載せない (返事は 64 KB まで、ログは 700 KB まで)。返すのは件数と、途中で切れたかだけ
 * ★ 読む送り元 (USB・電源・ネットワーク等) は拡張が決める。範囲を広げる引数は作らない
 */
import { requestExtensionUpdate, requestWindowsLog, type VeinStudyCheckReply } from '~/utils/api'
import { askExtension, knownExtensionVersion, startExtensionUpdate } from '~/utils/alc-cam-extension'
import { bugReportPage, bugReportToken, sendBugReport } from '~/utils/bug-report'
import { formatJst, jstInputToIso } from '~/utils/cam-clips'
import { awaitKioskReply } from '~/utils/kiosk-reply'
import { readUsbPorts, sortUsbPorts, type UsbPort, type UsbPortsResult } from '~/utils/usb-ports'

/** 拡張の返事を待つ上限 (拡張が host を待つ上限 20 秒より少し長く) */
export const WINDOWS_LOG_EXTENSION_TIMEOUT_MS = 25_000

/** 管理者の画面が返事を待つ間隔と回数 (合わせて 90 秒。拡張の待ち (ログ 25 秒 + つながっている機械 12 秒) とメールの送信より長く) */
export const WINDOWS_LOG_POLL_MS = 2_000
export const WINDOWS_LOG_POLL_MAX = 45

/** 「拡張を更新」の返事を待つ間隔と回数 (合わせて 30 秒。席が拡張の返事を待つ上限 5 秒より長く) */
export const EXTENSION_UPDATE_POLL_MS = 1_000
export const EXTENSION_UPDATE_POLL_MAX = 30

/** 拡張だけ新しく host が古いときに、拡張が返す決まった文 (alc-cam `extension/background.js`) */
const HOST_OUTDATED = 'host が古いので使えません。host を更新してください'

/** Windows のログの 1 件 (拡張の `windows_log_read` の返事) */
export interface WindowsLogEvent {
  at_ms: number
  provider: string
  event_id: number
  level: number
  message: string
}

/** Windows の level の値 → 表示 */
const LEVELS: Record<number, string> = { 0: '指定なし', 1: '重大', 2: 'エラー', 3: '警告', 4: '情報' }

/** ミリ秒 → 日本時間の `YYYY-MM-DD HH:mm:ss`。時刻として読めなければ「—」 */
function jst(ms: number): string {
  const d = new Date(ms)
  return formatJst(Number.isNaN(d.getTime()) ? null : d.toISOString())
}

const oneLine = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim()

/** 1 件 = 1 行 (日本時間の時刻・送り元・番号・レベル・文をタブで区切る。文の改行は空白にする) */
export function windowsLogText(events: WindowsLogEvent[]): string {
  return events
    .map(e => [jst(e.at_ms), oneLine(e.provider), e.event_id, LEVELS[e.level] ?? e.level, oneLine(e.message)].join('\t'))
    .join('\n')
}

/**
 * メールに書く機械の数と名前の長さの上限。★ 本文が 4000 字を超えると受け取り側 (cf-alc-recorder) が断り、
 * ログのメールごと届かなくなる
 */
const MACHINES_MAX = 30
const MACHINE_NAME_MAX = 60
const MACHINE_ERROR_MAX = 100

/** 1 台 = 1 行: `COM5 / 303A:1001 / Interface 00 / 正常 / <表示名>`。無い項目は飛ばす */
function machineLine(p: UsbPort): string {
  return [
    p.port ?? 'COM なし',
    p.vid === null ? null : `${p.vid}:${p.pid ?? '不明'}`,
    p.interface === null ? null : `Interface ${p.interface}`,
    p.problem === null ? '状態不明' : p.problem === 0 ? '正常' : `問題 ${p.problem}`,
    oneLine(p.name).slice(0, MACHINE_NAME_MAX),
  ].filter(Boolean).join(' / ')
}

/** 聞けなかった理由を言葉に直す */
function machinesErrorText(error: string): string {
  switch (error) {
    case 'unknown':
    case HOST_OUTDATED: return '拡張が古い'
    case 'absent': return '拡張が見つからない'
    case 'timeout':
    case 'host から答えがありません': return '返事が無い'
    default: return oneLine(error).slice(0, MACHINE_ERROR_MAX)
  }
}

/** メールの「つながっている機械」の行 */
function machineLines(result: UsbPortsResult): string[] {
  if (!result.ok) return [`つながっている機械: 分かりません (${machinesErrorText(result.error)})`]
  const { ports } = result
  if (!ports.length) return ['つながっている機械: 0 台']
  return [
    `つながっている機械: ${ports.length} 台`,
    'COM の付いた行で見てください (COM なしの行は「問題 28」でも正常なことがあります)',
    ...sortUsbPorts(ports).slice(0, MACHINES_MAX).map(machineLine),
    ...(ports.length > MACHINES_MAX ? [`ほか ${ports.length - MACHINES_MAX} 台`] : []),
  ]
}

/** 席の返事 (この 2 つの形だけ)。`error` は決まった印 ({@link windowsLogReplyText}) か、拡張・送信の失敗の文 */
export type WindowsLogReply =
  | { done: true, ok: true, result: { count: number, truncated: boolean } }
  | { done: true, ok: false, error: string }

const fail = (error: string): WindowsLogReply => ({ done: true, ok: false, error })

/** 席の側: ログを読んで報告メールで送り、返事の中身を返す。投げない */
export async function runWindowsLog(cmd: { id: string, device_id: string, args: Record<string, unknown> }): Promise<WindowsLogReply> {
  const { from_ms: fromMs, to_ms: toMs } = cmd.args
  if (!Number.isInteger(fromMs) || !Number.isInteger(toMs)) return fail('bad_args')
  try {
    const reply = await readAndMail(cmd, fromMs as number, toMs as number)
    console.log(`[kiosk-remote] Windows のログ id=${cmd.id} ${reply.ok ? `count=${reply.result.count} truncated=${reply.result.truncated}` : `error=${reply.error}`}`)
    return reply
  }
  catch (e) {
    return fail(e instanceof Error ? e.message : String(e))
  }
}

async function readAndMail(cmd: { id: string, device_id: string }, fromMs: number, toMs: number): Promise<WindowsLogReply> {
  const sent = await askExtension({ type: 'windows_log_read', from_ms: fromMs, to_ms: toMs }, WINDOWS_LOG_EXTENSION_TIMEOUT_MS)
  // 拡張が無い (absent)・返事が無い (timeout)
  if (sent.kind !== 'reply') return fail(sent.kind)
  const r = sent.reply as { ok?: unknown, events?: unknown, truncated?: unknown, error?: unknown } | null
  if (r?.ok !== true || !Array.isArray(r.events)) {
    // 拡張 (`unknown`) か host が古いときは、その場で更新を始めさせる。始められなければ、ほかの失敗と同じく拡張の文をそのまま返す
    if ((r?.error === 'unknown' || r?.error === HOST_OUTDATED) && await startExtensionUpdate() === 'started') return fail('extension_updating')
    return fail(typeof r?.error === 'string' && r.error ? r.error : '拡張の返事を読めませんでした')
  }
  const events = r.events as WindowsLogEvent[]
  const truncated = r.truncated === true
  // 聞けなくてもログは送る
  const machines = machineLines(await readUsbPorts())
  const mail = await sendBugReport(String(useRuntimeConfig().public.recorderUrl), await bugReportToken('mail'), {
    channel: 'mail',
    text: [
      '遠隔で取った Windows のログです',
      `期間: ${jst(fromMs)} 〜 ${jst(toMs)} (日本時間)`,
      `Windows の記録: ${events.length} 件`,
      ...(events.length ? [] : ['USB の行が無くても、USB が止まっていないとは言えません']),
      `途中で切れたか: ${truncated ? 'はい (古い方が入っていません)' : 'いいえ'}`,
      `拡張の版: ${knownExtensionVersion() ?? '不明'}`,
      `端末: ${cmd.device_id}`,
      `命令: ${cmd.id}`,
      '',
      ...machines,
    ].join('\n'),
    // ログイン中の席ではその人の鍵で送られ、端末が分からない。名乗りは固定し、端末は本文に書く
    reporter: '遠隔操作',
    images: [],
    // 空のファイルは受け取り側が断るので、0 件なら付けない
    files: events.length ? [new File([windowsLogText(events)], `windows-log-${jst(toMs).slice(0, 10)}.txt`, { type: 'text/plain' })] : [],
    ...bugReportPage(),
  })
  if (!mail.ok) return fail(`報告メールを送れませんでした: ${mail.reason}`)
  if (mail.mailed === false) return fail('not_mailed')
  return { done: true, ok: true, result: { count: events.length, truncated } }
}

type SeatReplyPayload = NonNullable<VeinStudyCheckReply['payload']>

/** 席のどの命令でも同じ失敗の文 (画面が古い・拡張が無い・拡張の返事が無い)。ほかは null。`cannot` は「取れません」/「更新できません」 */
function seatFailureText(payload: SeatReplyPayload, cannot: string): string | null {
  switch (payload.error) {
    // この命令を知らない古い画面
    case 'not_accepted': return `相手の席の画面が古いため、${cannot} (画面 ${payload.app_version ?? '不明'})。「相手の画面を更新」を先に押してください`
    case 'absent': return '相手の席の PC に、拠点カメラの拡張が見つかりません'
    case 'timeout': return '相手の席の拡張から返事がありません。少し待ってからもう一度押してください'
    default: return null
  }
}

/** 命令を出せなかったときの文 (席がつながっていなければ 404) */
function seatRequestErrorText(e: unknown, cannot: string): string {
  if ((e as { status?: number } | null)?.status === 404) return '相手の席につながりません'
  return e instanceof Error ? e.message : `${cannot}でした`
}

const SEAT_NO_REPLY = '相手の席から返事がありません。相手の画面が開いていないか、指静脈の機械がつながっていません'

/** 管理者の側: 席の返事を文言に直す。送れたときは、返事を受け取った今の時刻 (日本時間の `12/30 12:20`) を頭に付ける */
export function windowsLogReplyText(payload: SeatReplyPayload): string {
  if (payload.ok) {
    const { count, truncated } = payload.result as unknown as { count: number, truncated: boolean }
    const records = count ? `Windows の記録 ${count} 件` : 'この期間に Windows の記録はありません'
    return `${jst(Date.now()).slice(5, 16).replace('-', '/')} に報告メールで送りました (${records})${truncated ? '。古い方が入っていません。期間を短くしてください' : ''}`
  }
  switch (payload.error) {
    case 'extension_updating': return '相手の席の拡張が古いため、更新を始めました。少し待ってからもう一度押してください'
    case 'unknown': return '相手の席の拡張が古いため、取れません。拡張を更新してください'
    case 'not_mailed': return '記録は保存しましたが、メールは送れませんでした'
    default: return seatFailureText(payload, '取れません') ?? `取れませんでした (${payload.error ?? '理由不明'})`
  }
}

/**
 * 管理者の側: 1 台の席へ命令を出し、結果を文言で返す。投げない。
 * `until` は「いつまで」の入力 (`datetime-local` の値を日本時間として読む。空なら今)、`hours` はそこから前の幅
 */
export async function requestWindowsLogText(deviceId: string, until: string, hours: number): Promise<string> {
  const iso = until ? jstInputToIso(until) : new Date().toISOString()
  if (!iso) return '「いつまで」の日時を入れ直してください'
  const toMs = Date.parse(iso)
  try {
    const { id } = await requestWindowsLog(deviceId, toMs - hours * 60 * 60 * 1000, toMs)
    const payload = await awaitKioskReply(id, WINDOWS_LOG_POLL_MS, WINDOWS_LOG_POLL_MAX)
    return payload ? windowsLogReplyText(payload) : `${SEAT_NO_REPLY}。メールが届いていないかも確かめてください`
  }
  catch (e) {
    return seatRequestErrorText(e, '取れません')
  }
}

/** 管理者の側: 「拡張を更新」の返事を文言に直す */
export function extensionUpdateReplyText(payload: SeatReplyPayload): string {
  if (payload.ok) {
    return '相手の席で、拡張の更新の確認を始めました。少し待ってから「確認し直す」を押すと、版を確かめられます。'
      + '版が変わらないときは、すでに最新のことがあります。カメラの映像を見ている人が居る間は、見終わってから入れ替わります'
  }
  switch (payload.error) {
    case 'not_started': return '更新を始められませんでした。少し待ってからもう一度押してください'
    case 'failed': return '相手の席の拡張が、更新を受け付けませんでした'
    default: return seatFailureText(payload, '更新できません') ?? `更新できませんでした (${payload.error ?? '理由不明'})`
  }
}

/** 管理者の側: 1 台の席の拡張に更新の確認を始めさせ、結果を文言で返す。入れ替わるまでは待たない。投げない */
export async function requestExtensionUpdateText(deviceId: string): Promise<string> {
  try {
    const { id } = await requestExtensionUpdate(deviceId)
    const payload = await awaitKioskReply(id, EXTENSION_UPDATE_POLL_MS, EXTENSION_UPDATE_POLL_MAX)
    return payload ? extensionUpdateReplyText(payload) : SEAT_NO_REPLY
  }
  catch (e) {
    return seatRequestErrorText(e, '更新できません')
  }
}
