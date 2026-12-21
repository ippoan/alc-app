// 日報・ETC の PDF を拡張の print_pdf で送る共通の関数 (Refs ippoan/alc-app#1191)。
// 通常点呼の表と管理画面のテスト印刷が同じ送り方をすることを固定する
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { sendPrintDoc, PRINT_REPLY_TIMEOUT_MS } from '~/utils/print-send'
import { PRINT_MESSAGES } from '~/utils/print-docs'

const api = vi.hoisted(() => ({ fetchPrintDocPdf: vi.fn() }))
vi.mock('~/utils/api', async importOriginal => ({
  ...(await importOriginal<typeof import('~/utils/api')>()),
  ...api,
}))
const ext = vi.hoisted(() => ({ extensionSendMessage: vi.fn(), requestExtension: vi.fn() }))
vi.mock('~/utils/alc-cam-extension', async importOriginal => ({
  ...(await importOriginal<typeof import('~/utils/alc-cam-extension')>()),
  ...ext,
}))

const DOC = { unko_no: '7', registration_number: null, vehicle_name: '3号車' }
const target = (printer: string | null) => async () => ({ printer, sides: 'one-sided' as const, fit: true })

beforeEach(() => {
  vi.clearAllMocks()
  api.fetchPrintDocPdf.mockResolvedValue(new Uint8Array([0x25, 0x50, 0x44, 0x46]))
  ext.extensionSendMessage.mockReturnValue(() => {})
  ext.requestExtension.mockResolvedValue({ ok: true })
})

describe('sendPrintDoc', () => {
  it('★ 送り先の設定で print_pdf を送る。登録番号が無ければ車両名を文書名に、PDF は渡した scope で読む', async () => {
    expect(await sendPrintDoc(target('10.0.0.5:631'), DOC, 'daily', 'admin')).toEqual({ ok: true, text: PRINT_MESSAGES.sent })
    expect(api.fetchPrintDocPdf).toHaveBeenCalledWith('7', 'daily', 'admin')
    expect(ext.requestExtension).toHaveBeenCalledWith({
      type: 'print_pdf', printer: '10.0.0.5:631', sides: 'one-sided', fit: true, pdf_base64: 'JVBERg==', job_name: '日報 3号車',
    }, PRINT_REPLY_TIMEOUT_MS)
  })
  it('プリンター未設定・拡張なしは PDF を取らない。例外は理由つきの文言', async () => {
    expect(await sendPrintDoc(target(null), DOC, 'etc')).toEqual({ ok: false, text: PRINT_MESSAGES.noPrinter })
    ext.extensionSendMessage.mockReturnValueOnce(null)
    expect(await sendPrintDoc(target('10.0.0.5:631'), DOC, 'etc')).toEqual({ ok: false, text: PRINT_MESSAGES.extensionOld })
    expect(api.fetchPrintDocPdf).not.toHaveBeenCalled()
    api.fetchPrintDocPdf.mockRejectedValueOnce(new Error('API エラー (404)'))
    expect(await sendPrintDoc(target('10.0.0.5:631'), DOC, 'etc')).toEqual({ ok: false, text: '印刷できませんでした: API エラー (404)' })
  })
})
