// 離れた席の PC の Windows のログを、報告メールで受け取る (Refs ippoan/alc-app#1324)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  EXTENSION_UPDATE_POLL_MAX, EXTENSION_UPDATE_POLL_MS, extensionUpdateReplyText, requestExtensionUpdateText,
  WINDOWS_LOG_EXTENSION_TIMEOUT_MS, WINDOWS_LOG_POLL_MAX, WINDOWS_LOG_POLL_MS, requestWindowsLogText, runWindowsLog, windowsLogReplyText, windowsLogText,
} from '~/utils/windows-log'
import { USB_PORTS_TIMEOUT_MS } from '~/utils/usb-ports'

const api = vi.hoisted(() => ({ requestWindowsLog: vi.fn(), requestExtensionUpdate: vi.fn(), getVeinStudyCheck: vi.fn() }))
vi.mock('~/utils/api', () => api)
const ext = vi.hoisted(() => ({ askExtension: vi.fn(), knownExtensionVersion: vi.fn((): string | null => '0.5.33'), startExtensionUpdate: vi.fn() }))
vi.mock('~/utils/alc-cam-extension', () => ext)
const report = vi.hoisted(() => ({ bugReportToken: vi.fn(async (_c: string): Promise<string | null> => 'tok'), sendBugReport: vi.fn() }))
vi.mock('~/utils/bug-report', () => ({ ...report, bugReportPage: () => ({ path: '/', version: 'dev', userAgent: 'UA' }) }))

const HOUR = 60 * 60 * 1000
const TO = Date.parse('2026-01-02T00:30:00+09:00')
const FROM = TO - 24 * HOUR
const EVENT = { at_ms: TO - 1000, provider: 'Example-Provider', event_id: 41, level: 1, message: '一行目\r\n  二行目' }
const cmd = (args: Record<string, unknown> = { from_ms: FROM, to_ms: TO }) => ({ id: 'cmd-1', device_id: 'alarm-0123456789abcdef', args })
const reply = (r: unknown) => ext.askExtension.mockResolvedValueOnce({ kind: 'reply', reply: r })
const sent = () => report.sendBugReport.mock.calls[0]![2] as { channel: string, text: string, reporter: string, images: Blob[], files: File[] }

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  api.requestWindowsLog.mockReset().mockResolvedValue({ id: 'cmd-1' })
  api.getVeinStudyCheck.mockReset()
  api.requestExtensionUpdate.mockReset().mockResolvedValue({ id: 'cmd-2' })
  // 「つながっている機械」の返事。ログの返事は reply() が 1 回分ずつ前に積む
  ext.askExtension.mockReset().mockResolvedValue({ kind: 'reply', reply: { ok: true, ports: [] } })
  ext.startExtensionUpdate.mockReset().mockResolvedValue('started')
  report.sendBugReport.mockReset().mockResolvedValue({ ok: true, mailed: true })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('windowsLogText', () => {
  it('1 件 1 行 (日本時間・送り元・番号・レベル・文)。文の改行は空白、読めない値は落とさない', () => {
    expect(windowsLogText([
      EVENT,
      { ...EVENT, level: 9, at_ms: Number.NaN, message: null as unknown as string },
    ])).toBe([
      '2026-01-02 00:29:59\tExample-Provider\t41\t重大\t一行目 二行目',
      '—\tExample-Provider\t41\t9\t',
    ].join('\n'))
  })
})

describe('runWindowsLog (席の側)', () => {
  it('★ 拡張に期間だけを渡し、テキストを付けて報告メールで送る。返事は件数と切れた印だけ', async () => {
    reply({ ok: true, events: [EVENT], truncated: false })
    expect(await runWindowsLog(cmd({ from_ms: FROM, to_ms: TO, provider: 'x' }))).toEqual({ done: true, ok: true, result: { count: 1, truncated: false } })
    expect(ext.askExtension).toHaveBeenCalledWith({ type: 'windows_log_read', from_ms: FROM, to_ms: TO }, WINDOWS_LOG_EXTENSION_TIMEOUT_MS)
    expect(report.bugReportToken).toHaveBeenCalledWith('mail')
    const input = sent()
    expect(input).toMatchObject({ channel: 'mail', reporter: '遠隔操作', images: [], path: '/' })
    expect(input.text.split('\n')).toEqual([
      '遠隔で取った Windows のログです',
      '期間: 2026-01-01 00:30:00 〜 2026-01-02 00:30:00 (日本時間)',
      'Windows の記録: 1 件',
      '途中で切れたか: いいえ',
      '拡張の版: 0.5.33',
      '端末: alarm-0123456789abcdef',
      '命令: cmd-1',
      '',
      'つながっている機械: 0 台',
    ])
    expect(input.files.map(f => f.name)).toEqual(['windows-log-2026-01-02.txt'])
    expect(await input.files[0]!.text()).toBe(windowsLogText([EVENT]))
  })

  it('★ 0 件でもメールを送り、USB の注意を添える (空のファイルは付けない)。切れた印・版が不明も書く', async () => {
    ext.knownExtensionVersion.mockReturnValueOnce(null)
    reply({ ok: true, events: [], truncated: true })
    expect(await runWindowsLog(cmd())).toEqual({ done: true, ok: true, result: { count: 0, truncated: true } })
    expect(sent().files).toEqual([])
    expect(sent().text).toContain('Windows の記録: 0 件\nUSB の行が無くても、USB が止まっていないとは言えません')
    expect(sent().text).toContain('途中で切れたか: はい (古い方が入っていません)')
    expect(sent().text).toContain('拡張の版: 不明')
  })

  it('★ つながっている機械を、ログの後に聞いて 1 台 1 行で書く (席の機械・正常でないものが先)', async () => {
    reply({ ok: true, events: [EVENT], truncated: false })
    reply({ ok: true, ports: [
      { port: 'COM1', vid: null, pid: null, interface: null, name: '通信ポート (COM1)', problem: 0 },
      { port: null, vid: '0000', pid: null, interface: null, name: '', problem: null },
      { port: 'COM5', vid: '303A', pid: '1001', interface: '00', name: 'USB シリアル\r\n デバイス (COM5)', problem: 0 },
      { port: null, vid: '303A', pid: '1001', interface: '02', name: 'JTAG', problem: 28 },
    ] })
    expect(await runWindowsLog(cmd())).toMatchObject({ ok: true })
    expect(ext.askExtension.mock.calls.map(c => [c[0].type, c[1]])).toEqual([['windows_log_read', WINDOWS_LOG_EXTENSION_TIMEOUT_MS], ['usb_ports', USB_PORTS_TIMEOUT_MS]])
    expect(sent().text.split('\n').slice(-6)).toEqual([
      'つながっている機械: 4 台',
      'COM の付いた行で見てください (COM なしの行は「問題 28」でも正常なことがあります)',
      'COM5 / 303A:1001 / Interface 00 / 正常 / USB シリアル デバイス (COM5)',
      'COM なし / 303A:1001 / Interface 02 / 問題 28 / JTAG',
      'COM なし / 0000:不明 / 状態不明',
      'COM1 / 正常 / 通信ポート (COM1)',
    ])
  })

  it('★ 機械を聞けなくてもログは送り、理由を言葉で書く。拡張の更新は始めない', async () => {
    const line = async (r: unknown) => {
      reply({ ok: true, events: [EVENT], truncated: false })
      ext.askExtension.mockResolvedValueOnce(r)
      report.sendBugReport.mockClear()
      expect(await runWindowsLog(cmd())).toMatchObject({ ok: true })
      return sent().text.split('\n').at(-1)
    }
    const failed = (error: string) => line({ kind: 'reply', reply: { ok: false, error } })
    expect(await failed('unknown')).toBe('つながっている機械: 分かりません (拡張が古い)')
    expect(await failed('host が古いので使えません。host を更新してください')).toBe('つながっている機械: 分かりません (拡張が古い)')
    expect(await line({ kind: 'absent' })).toBe('つながっている機械: 分かりません (拡張が見つからない)')
    expect(await line({ kind: 'timeout' })).toBe('つながっている機械: 分かりません (返事が無い)')
    expect(await failed('host から答えがありません')).toBe('つながっている機械: 分かりません (返事が無い)')
    expect(await failed(`一行目\n${'あ'.repeat(5000)}`)).toBe(`つながっている機械: 分かりません (一行目 ${'あ'.repeat(96)})`)
    expect(ext.startExtensionUpdate).not.toHaveBeenCalled()
  })

  it('★ 長い名前の機械が 31 台あっても 4000 字を超えない (超えるとログのメールごと届かない)', async () => {
    reply({ ok: true, events: [], truncated: true })
    reply({ ok: true, ports: Array.from({ length: 31 }, () => ({ port: 'COM123', vid: '303A', pid: '1001', interface: '00', name: '長'.repeat(300), problem: null })) })
    await runWindowsLog(cmd())
    const { text } = sent()
    expect(text.length).toBeLessThan(3600)
    expect(text.split('\n').filter(l => l.startsWith('COM123'))).toHaveLength(30)
    expect(text.split('\n').at(-1)).toBe('ほか 1 台')
  })

  it('期間が整数でなければ bad_args (拡張に聞かない)', async () => {
    for (const args of [{}, { from_ms: FROM }, { from_ms: '1', to_ms: TO }, { from_ms: 1.5, to_ms: TO }]) {
      expect(await runWindowsLog(cmd(args))).toEqual({ done: true, ok: false, error: 'bad_args' })
    }
    expect(ext.askExtension).not.toHaveBeenCalled()
  })

  it('★ 拡張が無い・返事が無い・古い・そのほかの失敗は理由を返し、メールは送らない', async () => {
    const error = async () => (await runWindowsLog(cmd()) as { error: string }).error
    ext.askExtension.mockResolvedValueOnce({ kind: 'absent' })
    expect(await error()).toBe('absent')
    ext.askExtension.mockResolvedValueOnce({ kind: 'timeout' })
    expect(await error()).toBe('timeout')
    reply({ ok: false, error: 'host を更新してください' })
    expect(await error()).toBe('host を更新してください')
    for (const odd of [null, { ok: true }, { ok: false, error: '' }]) {
      reply(odd)
      expect(await error()).toBe('拡張の返事を読めませんでした')
    }
    // 古いと分かったとき以外は、更新を頼まない
    expect(ext.startExtensionUpdate).not.toHaveBeenCalled()
    expect(report.sendBugReport).not.toHaveBeenCalled()
  })

  it('★ 拡張か host が古ければ、その場で更新を始めさせて extension_updating。始められなければ元の理由のまま', async () => {
    const HOST = 'host が古いので使えません。host を更新してください'
    for (const old of ['unknown', HOST]) {
      reply({ ok: false, error: old })
      expect(await runWindowsLog(cmd())).toEqual({ done: true, ok: false, error: 'extension_updating' })
      for (const outcome of ['not_started', 'failed', 'absent', 'timeout']) {
        ext.startExtensionUpdate.mockResolvedValueOnce(outcome)
        reply({ ok: false, error: old })
        expect(await runWindowsLog(cmd())).toEqual({ done: true, ok: false, error: old })
      }
    }
    expect(ext.startExtensionUpdate).toHaveBeenCalledTimes(10)
    expect(report.sendBugReport).not.toHaveBeenCalled()
  })

  it('★ メールの失敗: 送れない理由・記録だけ残った (mailed: false)。mailed の無い応答は成功', async () => {
    const run = async (r: unknown) => {
      report.sendBugReport.mockResolvedValueOnce(r)
      reply({ ok: true, events: [EVENT], truncated: false })
      return runWindowsLog(cmd())
    }
    expect(await run({ ok: false, reason: 'offline' })).toEqual({ done: true, ok: false, error: '報告メールを送れませんでした: offline' })
    expect(await run({ ok: true, mailed: false })).toEqual({ done: true, ok: false, error: 'not_mailed' })
    expect(await run({ ok: true })).toMatchObject({ ok: true })
  })

  it('投げない', async () => {
    ext.askExtension.mockRejectedValueOnce(new Error('boom'))
    expect(await runWindowsLog(cmd())).toEqual({ done: true, ok: false, error: 'boom' })
    ext.askExtension.mockRejectedValueOnce('raw')
    expect(await runWindowsLog(cmd())).toEqual({ done: true, ok: false, error: 'raw' })
  })
})

describe('windowsLogReplyText', () => {
  it('返事を文言に直す。送れたときだけ、受け取った時刻 (日本時間・秒なし) を頭に付ける', () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-29T15:05:59Z') })
    const text = (p: object) => windowsLogReplyText({ done: true, ...p } as never)
    expect(text({ ok: true, result: { count: 3, truncated: false } })).toBe('12/30 00:05 に報告メールで送りました (Windows の記録 3 件)')
    expect(text({ ok: true, result: { count: 0, truncated: false } })).toBe('12/30 00:05 に報告メールで送りました (この期間に Windows の記録はありません)')
    expect(text({ ok: true, result: { count: 500, truncated: true } })).toBe('12/30 00:05 に報告メールで送りました (Windows の記録 500 件)。古い方が入っていません。期間を短くしてください')
    expect(text({ ok: false, error: 'not_accepted', app_version: 'v0.0.1' })).toBe('相手の席の画面が古いため、取れません (画面 v0.0.1)。「相手の画面を更新」を先に押してください')
    expect(text({ ok: false, error: 'not_accepted' })).toContain('画面 不明')
    expect(text({ ok: false, error: 'absent' })).toContain('見つかりません')
    expect(text({ ok: false, error: 'timeout' })).toContain('返事がありません')
    expect(text({ ok: false, error: 'unknown' })).toBe('相手の席の拡張が古いため、取れません。拡張を更新してください')
    expect(text({ ok: false, error: 'extension_updating' })).toBe('相手の席の拡張が古いため、更新を始めました。少し待ってからもう一度押してください')
    expect(text({ ok: false, error: 'not_mailed' })).toBe('記録は保存しましたが、メールは送れませんでした')
    expect(text({ ok: false, error: 'host を更新してください' })).toBe('取れませんでした (host を更新してください)')
    expect(text({ ok: false })).toBe('取れませんでした (理由不明)')
  })
})

describe('requestWindowsLogText (管理者の側)', () => {
  it('★ 「いつまで」を日本時間で読み、そこから前の幅で命令を出して、返事を文言で返す', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-30T12:20:00+09:00') - WINDOWS_LOG_POLL_MS })
    api.getVeinStudyCheck.mockResolvedValue({ payload: { done: true, ok: true, result: { count: 2, truncated: false } } })
    const p = requestWindowsLogText('alarm-x', '2026-01-02T00:30', 48)
    await vi.advanceTimersByTimeAsync(WINDOWS_LOG_POLL_MS)
    expect(await p).toBe('12/30 12:20 に報告メールで送りました (Windows の記録 2 件)')
    expect(api.requestWindowsLog).toHaveBeenCalledWith('alarm-x', TO - 48 * HOUR, TO)
  })

  it('空なら今まで。返事が来なければ、その旨を返す', async () => {
    vi.useFakeTimers({ now: TO })
    api.getVeinStudyCheck.mockResolvedValue({ pending: true })
    const p = requestWindowsLogText('alarm-x', '', 24)
    await vi.advanceTimersByTimeAsync(WINDOWS_LOG_POLL_MS * WINDOWS_LOG_POLL_MAX)
    expect(await p).toContain('メールが届いていないかも確かめてください')
    expect(api.requestWindowsLog).toHaveBeenCalledWith('alarm-x', FROM, TO)
  })

  it('日時が読めなければ命令を出さない', async () => {
    expect(await requestWindowsLogText('alarm-x', 'x', 24)).toBe('「いつまで」の日時を入れ直してください')
    expect(api.requestWindowsLog).not.toHaveBeenCalled()
  })

  it('失敗は投げずに文言にする (席がつながっていなければ 404)', async () => {
    api.requestWindowsLog.mockRejectedValueOnce(Object.assign(new Error('x'), { status: 404 }))
    expect(await requestWindowsLogText('a', '', 24)).toBe('相手の席につながりません')
    api.requestWindowsLog.mockRejectedValueOnce(new Error('ログインが必要です'))
    expect(await requestWindowsLogText('a', '', 24)).toBe('ログインが必要です')
    api.requestWindowsLog.mockRejectedValueOnce(null)
    expect(await requestWindowsLogText('a', '', 24)).toBe('取れませんでした')
  })
})

describe('拡張を更新 (管理者の側)', () => {
  it('返事を文言に直す', () => {
    const text = (p: object) => extensionUpdateReplyText({ done: true, ...p } as never)
    expect(text({ ok: true, result: { started: true } })).toBe('相手の席で、拡張の更新の確認を始めました。少し待ってから「確認し直す」を押すと、版を確かめられます。版が変わらないときは、すでに最新のことがあります。カメラの映像を見ている人が居る間は、見終わってから入れ替わります')
    expect(text({ ok: false, error: 'not_started' })).toBe('更新を始められませんでした。少し待ってからもう一度押してください')
    expect(text({ ok: false, error: 'failed' })).toBe('相手の席の拡張が、更新を受け付けませんでした')
    expect(text({ ok: false, error: 'not_accepted', app_version: 'v0.0.1' })).toBe('相手の席の画面が古いため、更新できません (画面 v0.0.1)。「相手の画面を更新」を先に押してください')
    expect(text({ ok: false, error: 'absent' })).toContain('見つかりません')
    expect(text({ ok: false, error: 'timeout' })).toContain('返事がありません')
    expect(text({ ok: false, error: 'x' })).toBe('更新できませんでした (x)')
    expect(text({ ok: false })).toBe('更新できませんでした (理由不明)')
  })

  it('★ 選んだ席へ命令を出し、返事を文言で返す。返事が無ければその旨 (メールの話は出さない)', async () => {
    vi.useFakeTimers()
    api.getVeinStudyCheck.mockResolvedValueOnce({ payload: { done: true, ok: true, result: { started: true } } })
    const p = requestExtensionUpdateText('alarm-x')
    await vi.advanceTimersByTimeAsync(EXTENSION_UPDATE_POLL_MS)
    expect(await p).toContain('更新の確認を始めました')
    expect(api.requestExtensionUpdate).toHaveBeenCalledWith('alarm-x')
    api.getVeinStudyCheck.mockResolvedValue({ pending: true })
    const none = requestExtensionUpdateText('alarm-x')
    await vi.advanceTimersByTimeAsync(EXTENSION_UPDATE_POLL_MS * EXTENSION_UPDATE_POLL_MAX)
    expect(await none).toBe('相手の席から返事がありません。相手の画面が開いていないか、指静脈の機械がつながっていません')
  })

  it('失敗は投げずに文言にする', async () => {
    api.requestExtensionUpdate.mockRejectedValueOnce(Object.assign(new Error('x'), { status: 404 }))
    expect(await requestExtensionUpdateText('a')).toBe('相手の席につながりません')
    api.requestExtensionUpdate.mockRejectedValueOnce(null)
    expect(await requestExtensionUpdateText('a')).toBe('更新できませんでした')
  })
})
