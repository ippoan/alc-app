// 管理画面「プリンター」の「拠点 PC で刷る」(Refs ippoan/alc-app#1191): 命令を出し、返事を段・宛先・理由の 1 行にする
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { PRINTER_INFO_POLL_MAX, remotePrintText, runPrinterInfo, runRemotePrint, REMOTE_PRINT_POLL_MAX, REMOTE_PRINT_POLL_MS } from '~/utils/remote-print'

const api = vi.hoisted(() => ({ requestRemotePrint: vi.fn(), requestPrinterInfo: vi.fn(), getVeinStudyCheck: vi.fn() }))
vi.mock('~/utils/api', async importOriginal => ({
  ...(await importOriginal<typeof import('~/utils/api')>()),
  ...api,
}))

const DOC = { unko_no: '7', registration_number: null, vehicle_name: '3号車' }
const P = '192.168.1.20:631'

/** 待ちのタイマーを進めながら走らせる */
async function run(): Promise<{ ok: boolean, text: string }> {
  const p = runRemotePrint('alarm:abcdef0123456789', DOC, 'daily')
  for (let i = 0; i <= REMOTE_PRINT_POLL_MAX; i++) await vi.advanceTimersByTimeAsync(REMOTE_PRINT_POLL_MS)
  return p
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  api.requestRemotePrint.mockResolvedValue({ id: 'cmd1' })
  api.requestPrinterInfo.mockResolvedValue({ id: 'cmd2' })
})
afterEach(() => vi.useRealTimers())

describe('runRemotePrint', () => {
  it('★ 命令を送り、返事が来るまで待って結果を返す (文書名は登録番号、無ければ車両名)', async () => {
    api.getVeinStudyCheck.mockResolvedValueOnce({ pending: true }).mockResolvedValueOnce({ payload: { done: true, ok: true, target: P } })
    expect(await run()).toEqual({ ok: true, text: `印刷を送りました (${P})` })
    expect(api.requestRemotePrint).toHaveBeenCalledWith('alarm:abcdef0123456789', '7', 'daily', '3号車')
    expect(api.getVeinStudyCheck).toHaveBeenCalledWith('cmd1')
  })
  it('★ 画面が開いていない (404)・送れない・返事が無い・読めないは段を拠点の画面にする', async () => {
    api.requestRemotePrint.mockRejectedValueOnce(Object.assign(new Error('API エラー (404)'), { status: 404 }))
    expect((await run()).text).toBe('失敗 (拠点の画面): 拠点の端末の画面が開いていません')
    api.requestRemotePrint.mockRejectedValueOnce(new Error('API エラー (500)'))
    expect((await run()).text).toBe('失敗 (拠点の画面): 命令を送れませんでした: API エラー (500)')
    api.getVeinStudyCheck.mockResolvedValue({ pending: true })
    expect(await run()).toEqual({ ok: false, text: '失敗 (拠点の画面): 拠点の端末の画面から返事がありません (画面が開いていない・古い可能性)' })
    expect(api.getVeinStudyCheck).toHaveBeenCalledTimes(REMOTE_PRINT_POLL_MAX)
    api.getVeinStudyCheck.mockRejectedValueOnce(new Error('ログインが必要です'))
    expect((await run()).text).toBe('失敗 (拠点の画面): 返事を読めませんでした: ログインが必要です')
  })
})

describe('remotePrintText', () => {
  it('★ 端末の段・宛先・理由をそのまま、知らない段・理由なしは拠点の画面・分からない旨', () => {
    expect(remotePrintText({ done: true, ok: false, target: P, stage: 'printer', reason: 'Connection refused' }))
      .toEqual({ ok: false, text: `失敗 (プリンター ${P}): Connection refused` })
    expect(remotePrintText({ done: true, ok: false, target: null, stage: 'setting', reason: 'この端末のプリンターが未設定です' }).text)
      .toBe('失敗 (プリンターの設定): この端末のプリンターが未設定です')
    expect(remotePrintText({ done: true, ok: false, stage: 'toString' }).text).toBe('失敗 (拠点の画面): 理由が分かりません')
    expect(remotePrintText({ done: true, ok: false }).text).toBe('失敗 (拠点の画面): 理由が分かりません')
    expect(remotePrintText({ done: true, ok: true }).text).toBe('印刷を送りました')
    expect(remotePrintText({ done: true, ok: true, target: P, format: 'application/octet-stream (自動判別)' }))
      .toEqual({ ok: true, text: `印刷を送りました (${P}・形式: application/octet-stream (自動判別))` })
  })
  it('古い画面 (not_accepted)・ほかの error は拠点の画面の段', () => {
    expect(remotePrintText({ done: true, ok: false, error: 'not_accepted', app_version: 'v0.0.700' }).text)
      .toBe('失敗 (拠点の画面): 拠点の端末の画面が古く、受けませんでした (画面 v0.0.700)。画面を更新してください')
    expect(remotePrintText({ done: true, ok: false, error: 'not_accepted' }).text).toContain('(画面 不明)')
    expect(remotePrintText({ done: true, ok: false, error: 'bad_args' }).text).toBe('失敗 (拠点の画面): 拠点の端末が受けませんでした (bad_args)')
  })
})

describe('runPrinterInfo (機種を調べる)', () => {
  async function inspect() {
    const p = runPrinterInfo('alarm:abcdef0123456789')
    for (let i = 0; i <= PRINTER_INFO_POLL_MAX; i++) await vi.advanceTimersByTimeAsync(REMOTE_PRINT_POLL_MS)
    return p
  }

  it('★ 命令を送り、返事の機種名と形式を返す (名乗らない・欄が無いは null と空)', async () => {
    api.getVeinStudyCheck.mockResolvedValueOnce({ pending: true })
      .mockResolvedValueOnce({ payload: { done: true, ok: true, target: P, model: 'M1', formats: ['application/pdf'] } })
    expect(await inspect()).toEqual({ ok: true, model: 'M1', formats: ['application/pdf'] })
    expect(api.requestPrinterInfo).toHaveBeenCalledWith('alarm:abcdef0123456789')
    expect(api.getVeinStudyCheck).toHaveBeenCalledWith('cmd2')
    api.getVeinStudyCheck.mockResolvedValueOnce({ payload: { done: true, ok: true, model: '' } })
    expect(await inspect()).toEqual({ ok: true, model: null, formats: [] })
  })
  it('★ 端末の失敗は段と理由、古い画面 (返事なし・not_accepted) は調べられない旨', async () => {
    api.getVeinStudyCheck.mockResolvedValueOnce({ payload: { done: true, ok: false, target: P, stage: 'extension', reason: '拠点カメラ拡張を更新してください (unknown)' } })
    expect(await inspect()).toEqual({ ok: false, text: `失敗 (拡張 ${P}): 拠点カメラ拡張を更新してください (unknown)` })
    api.getVeinStudyCheck.mockResolvedValueOnce({ payload: { done: true, ok: false, error: 'not_accepted', app_version: 'v0.0.900' } })
    expect((await inspect()).ok).toBe(false)
    api.getVeinStudyCheck.mockResolvedValue({ pending: true })
    expect(await inspect()).toEqual({ ok: false, text: '失敗 (拠点の画面): 拠点の端末の画面から返事がありません。画面が古いと調べられません' })
    expect(api.getVeinStudyCheck).toHaveBeenCalledTimes(2 + PRINTER_INFO_POLL_MAX)
  })
  it('画面が開いていない (404)・送れない・読めない', async () => {
    api.requestPrinterInfo.mockRejectedValueOnce(Object.assign(new Error('API エラー (404)'), { status: 404 }))
    expect(await inspect()).toEqual({ ok: false, text: '失敗 (拠点の画面): 拠点の端末の画面が開いていません' })
    api.requestPrinterInfo.mockRejectedValueOnce(new Error('API エラー (500)'))
    expect(await inspect()).toEqual({ ok: false, text: '失敗 (拠点の画面): 命令を送れませんでした: API エラー (500)' })
    api.getVeinStudyCheck.mockRejectedValueOnce(new Error('ログインが必要です'))
    expect(await inspect()).toEqual({ ok: false, text: '失敗 (拠点の画面): 返事を読めませんでした: ログインが必要です' })
  })
})
