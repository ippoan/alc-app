// 日報・ETC の PDF を拡張の print_pdf で送る共通の関数 (Refs ippoan/alc-app#1191)。
// 通常点呼の表と管理画面のテスト印刷が同じ送り方をすること、失敗は段・生の理由・宛先を出すことを固定する
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { sendPrintDoc, PRINT_REPLY_TIMEOUT_MS } from '~/utils/print-send'
import { PRINT_MESSAGES } from '~/utils/print-docs'

const api = vi.hoisted(() => ({ fetchPrintDocPdf: vi.fn() }))
vi.mock('~/utils/api', async importOriginal => ({
  ...(await importOriginal<typeof import('~/utils/api')>()),
  ...api,
}))
const ext = vi.hoisted(() => ({ extensionSendMessage: vi.fn(), askExtension: vi.fn() }))
vi.mock('~/utils/alc-cam-extension', async importOriginal => ({
  ...(await importOriginal<typeof import('~/utils/alc-cam-extension')>()),
  ...ext,
}))

const DOC = { unko_no: '7', registration_number: null, vehicle_name: '3号車' }
const P = '10.0.0.5:631'
const target = (printer: string | null, protocol: 'ipp' | 'lpr' = 'ipp') => async () => ({ printer, sides: 'one-sided' as const, fit: true, protocol })

beforeEach(() => {
  vi.clearAllMocks()
  api.fetchPrintDocPdf.mockResolvedValue(new Uint8Array([0x25, 0x50, 0x44, 0x46]))
  ext.extensionSendMessage.mockReturnValue(() => {})
  ext.askExtension.mockResolvedValue({ kind: 'reply', reply: { ok: true } })
})

describe('sendPrintDoc', () => {
  it('★ 送り先の設定で print_pdf を送る。登録番号が無ければ車両名を文書名に、PDF は渡した scope で読む', async () => {
    expect(await sendPrintDoc(target(P), DOC, 'daily', 'admin')).toEqual({ ok: true, text: `${PRINT_MESSAGES.sent} (${P})` })
    expect(api.fetchPrintDocPdf).toHaveBeenCalledWith('7', 'daily', 'admin')
    expect(ext.askExtension).toHaveBeenCalledWith({
      type: 'print_pdf', printer: P, sides: 'one-sided', fit: true, protocol: 'ipp', pdf_base64: 'JVBERg==', job_name: '日報 3号車',
    }, PRINT_REPLY_TIMEOUT_MS)
  })
  it('★ 送り方 LPR は print_pdf の protocol に載せる (宛先はそのまま)', async () => {
    expect((await sendPrintDoc(target(P, 'lpr'), DOC, 'etc')).ok).toBe(true)
    expect(ext.askExtension).toHaveBeenCalledWith(expect.objectContaining({ type: 'print_pdf', printer: P, protocol: 'lpr' }), PRINT_REPLY_TIMEOUT_MS)
  })
  it('プリンター未設定・拡張なしは PDF を取らない', async () => {
    expect(await sendPrintDoc(target(null), DOC, 'etc')).toEqual({ ok: false, text: `失敗 (プリンターの設定): ${PRINT_MESSAGES.noPrinter}` })
    ext.extensionSendMessage.mockReturnValueOnce(null)
    expect(await sendPrintDoc(target(P), DOC, 'etc')).toEqual({ ok: false, text: `失敗 (拡張 ${P}): 拠点カメラ拡張が見つかりません (absent)` })
    expect(api.fetchPrintDocPdf).not.toHaveBeenCalled()
  })
  it('★ 段ごとの失敗: 設定の取得・PDF の取得・拡張 (absent / timeout)・プリンター', async () => {
    expect(await sendPrintDoc(async () => { throw new Error('端末の登録が必要です') }, DOC, 'etc'))
      .toEqual({ ok: false, text: '失敗 (プリンターの設定): 端末の登録が必要です' })
    api.fetchPrintDocPdf.mockRejectedValueOnce(new Error('API エラー (404): not_found'))
    expect((await sendPrintDoc(target(P), DOC, 'etc')).text).toBe(`失敗 (PDF の取得 ${P}): API エラー (404): not_found`)
    ext.askExtension.mockResolvedValueOnce({ kind: 'absent' })
    expect((await sendPrintDoc(target(P), DOC, 'etc')).text).toBe(`失敗 (拡張 ${P}): 拠点カメラ拡張が見つかりません (absent)`)
    ext.askExtension.mockResolvedValueOnce({ kind: 'timeout' })
    expect((await sendPrintDoc(target(P), DOC, 'etc')).text).toBe(`失敗 (拡張 ${P}): 60 秒待っても返事がありません (timeout)`)
    ext.askExtension.mockResolvedValueOnce({ kind: 'reply', reply: { ok: false, error: 'Connection refused' } })
    expect(await sendPrintDoc(target(P), DOC, 'etc')).toEqual({ ok: false, text: `失敗 (プリンター ${P}): Connection refused` })
  })
})
