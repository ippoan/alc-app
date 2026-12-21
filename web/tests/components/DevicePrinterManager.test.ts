// 管理画面「プリンター」(Refs ippoan/alc-app#1191): 点呼端末ごとのプリンターの IP アドレスの入力と保存
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import DevicePrinterManager from '~/components/DevicePrinterManager.vue'
import { INVALID_PRINTER_MESSAGE, type PrintDoc } from '~/utils/print-docs'

const api = vi.hoisted(() => ({ listDevicePrinters: vi.fn(), saveDevicePrinter: vi.fn(), listRecentPrintDocs: vi.fn(), fetchPrintDocPdf: vi.fn(), listFirmwareDevices: vi.fn() }))
const remote = vi.hoisted(() => ({ runRemotePrint: vi.fn() }))
vi.mock('~/utils/remote-print', () => remote)
vi.mock('~/utils/api', async importOriginal => ({
  ...(await importOriginal<typeof import('~/utils/api')>()),
  ...api,
}))
const ext = vi.hoisted(() => ({ extensionSendMessage: vi.fn(), askExtension: vi.fn() }))
vi.mock('~/utils/alc-cam-extension', async importOriginal => ({
  ...(await importOriginal<typeof import('~/utils/alc-cam-extension')>()),
  ...ext,
}))

const t = (id: string) => `[data-testid="device-printers-${id}"]`
const DEVICES = [
  { device_id: 'alarm:abcdef0123456789', label: '本社の機体', printer: '192.168.1.20:631', sides: 'two-sided-short-edge', fit: false, auto: true, protocol: 'lpr' },
  { device_id: 'alarm:9876543210fedcba', label: null, printer: null, sides: 'one-sided', fit: true, auto: false, protocol: 'ipp' },
]

const doc = (unko_no: string, registration_number: string | null, kinds: PrintDoc['kinds']): PrintDoc => ({
  unko_no, read_at: '2026-12-21T01:02:03Z', vehicle_cd: '1', vehicle_name: '3号車', registration_number, branch_cd: '9', kinds,
})
const DOCS = [doc('21', '佐賀100あ6572', ['daily', 'etc']), doc('22', null, ['etc'])]

async function mountIt() {
  const w = await mountSuspended(DevicePrinterManager)
  await flushPromises()
  return w
}

beforeEach(() => {
  vi.clearAllMocks()
  api.listDevicePrinters.mockResolvedValue(DEVICES.map(d => ({ ...d })))
  api.saveDevicePrinter.mockResolvedValue(undefined)
  api.listRecentPrintDocs.mockResolvedValue(DOCS)
  // 1 台目は管理者の命令を受けられる版、2 台目は古い版
  api.listFirmwareDevices.mockResolvedValue({ devices: [
    { device_id: 'alarm-abcdef0123456789', app_version: 'v0.0.980' },
    { device_id: 'alarm-9876543210fedcba', app_version: 'v0.0.600' },
    { device_id: 'cores3-1' },
  ] })
  remote.runRemotePrint.mockResolvedValue({ ok: true, text: '印刷を送りました (192.168.1.20:631)' })
  api.fetchPrintDocPdf.mockResolvedValue(new Uint8Array([0x25, 0x50, 0x44, 0x46]))
  ext.extensionSendMessage.mockReturnValue(() => {})
  ext.askExtension.mockResolvedValue({ kind: 'reply', reply: { ok: true } })
})

describe('DevicePrinterManager', () => {
  it('★ 端末の名前 (名前 + 指紋の頭 8 桁) と保存済みの宛先を出す', async () => {
    const w = await mountIt()
    expect(w.findAll(t('name')).map(n => n.text())).toEqual(['本社の機体 abcdef01', '名前の無い機体 98765432'])
    const inputs = w.findAll(t('input'))
    expect((inputs[0]!.element as HTMLInputElement).value).toBe('192.168.1.20:631')
    expect((inputs[1]!.element as HTMLInputElement).value).toBe('')
    const sides = w.findAll(t('sides'))
    expect((sides[0]!.element as HTMLSelectElement).value).toBe('two-sided-short-edge')
    expect(sides[1]!.findAll('option').map(o => o.text())).toEqual(['片面', '両面 (長辺とじ)', '両面 (短辺とじ)'])
    expect(w.findAll(t('fit')).map(c => (c.element as HTMLInputElement).checked)).toEqual([false, true])
    expect(w.findAll(t('auto')).map(c => (c.element as HTMLInputElement).checked)).toEqual([true, false])
    const protocols = w.findAll(t('protocol'))
    expect(protocols.map(p => (p.element as HTMLSelectElement).value)).toEqual(['lpr', 'ipp'])
    expect(protocols[1]!.findAll('option').map(o => o.text())).toEqual(['IPP', 'LPR (Canon のダイレクトプリント向け)'])
    // LPR の行にだけ注意を出す
    expect(w.findAll(t('lpr-note')).map(n => n.text())).toEqual(['LPR では片面・両面と縮小は送れません (プリンターの既定)'])
  })

  it('★ 入れた宛先を正規形で保存し、欄も正規形にする。送信中はボタンを止める', async () => {
    let done!: () => void
    api.saveDevicePrinter.mockReturnValueOnce(new Promise<void>(r => { done = r }))
    const w = await mountIt()
    await w.findAll(t('input'))[1]!.setValue(' 10.0.0.5 ')
    await w.findAll(t('sides'))[1]!.setValue('two-sided-long-edge')
    await w.findAll(t('fit'))[1]!.setValue(false)
    await w.findAll(t('auto'))[1]!.setValue(true)
    await w.findAll(t('protocol'))[1]!.setValue('lpr')
    expect(w.findAll(t('lpr-note'))).toHaveLength(2)
    await w.findAll(t('save'))[1]!.trigger('click')
    expect(api.saveDevicePrinter).toHaveBeenCalledWith('alarm:9876543210fedcba', '10.0.0.5:631', 'two-sided-long-edge', false, true, 'lpr')
    expect(w.findAll(t('save')).every(b => b.attributes('disabled') !== undefined)).toBe(true)
    done()
    await flushPromises()
    expect((w.findAll(t('input'))[1]!.element as HTMLInputElement).value).toBe('10.0.0.5:631')
    expect(w.find(t('message')).text()).toBe('保存しました')
  })

  it('空にして保存すると外す (Enter でも保存)', async () => {
    const w = await mountIt()
    await w.findAll(t('input'))[0]!.setValue('')
    await w.findAll(t('input'))[0]!.trigger('keydown.enter')
    await flushPromises()
    expect(api.saveDevicePrinter).toHaveBeenCalledWith('alarm:abcdef0123456789', null, 'two-sided-short-edge', false, true, 'lpr')
    expect(w.find(t('message')).text()).toBe('プリンターを外しました')
  })

  it('規則に合わない宛先は保存せずに弾く', async () => {
    const w = await mountIt()
    await w.findAll(t('input'))[0]!.setValue('printer.local')
    await w.findAll(t('save'))[0]!.trigger('click')
    await flushPromises()
    expect(api.saveDevicePrinter).not.toHaveBeenCalled()
    expect(w.find(t('message')).text()).toBe(INVALID_PRINTER_MESSAGE)
    expect(w.find(t('message')).classes()).toContain('text-red-600')
  })

  it('サーバーの 400 invalid_printer は同じ文言、ほかの失敗は理由を添える', async () => {
    api.saveDevicePrinter
      .mockRejectedValueOnce(new Error('API エラー (400): {"error":"invalid_printer"}'))
      .mockRejectedValueOnce(new Error('API エラー (403): forbidden'))
    const w = await mountIt()
    await w.findAll(t('save'))[0]!.trigger('click')
    await flushPromises()
    expect(w.find(t('message')).text()).toBe(INVALID_PRINTER_MESSAGE)
    await w.findAll(t('save'))[0]!.trigger('click')
    await flushPromises()
    expect(w.find(t('message')).text()).toBe('保存できませんでした: API エラー (403): forbidden')
  })

  it('一覧の失敗・0 件・再読み込み', async () => {
    api.listDevicePrinters.mockRejectedValueOnce(new Error('ログインが必要です'))
    const w = await mountIt()
    expect(w.find(t('error')).text()).toBe('端末の一覧を取得できませんでした: ログインが必要です')
    api.listDevicePrinters.mockResolvedValueOnce([])
    await w.find(t('reload')).trigger('click')
    await flushPromises()
    expect(w.find(t('empty')).exists()).toBe(true)
  })

  it('読み込み中の表示', async () => {
    api.listDevicePrinters.mockReturnValueOnce(new Promise(() => {}))
    const w = await mountSuspended(DevicePrinterManager)
    expect(w.find(t('loading')).exists()).toBe(true)
  })
})

describe('テスト印刷', () => {
  it('★ 直近 7 日の全車両の運行を管理者の JWT で読み、いちばん新しい運行を既定に選ぶ', async () => {
    const w = await mountIt()
    expect(api.listRecentPrintDocs).toHaveBeenCalledWith(10080, 'admin')
    const docSel = w.find(t('test-doc'))
    expect(docSel.findAll('option').map(o => o.text())).toEqual(['佐賀100あ6572 2026-12-21 10:02:03', '3号車 2026-12-21 10:02:03'])
    expect((docSel.element as HTMLSelectElement).value).toBe('21')
    expect(w.find(t('test-kind')).findAll('option').map(o => o.text())).toEqual(['日報', 'ETC'])
    expect(w.find(t('test')).text()).toContain('この PC と同じネットワークのプリンターにだけ届きます')
  })

  it('★ 行の保存済みの設定で、選んだ書類を拡張へ送る。プリンター未設定の行は押せない', async () => {
    let reply!: (v: unknown) => void
    ext.askExtension.mockReturnValueOnce(new Promise(r => { reply = (v: unknown) => r({ kind: 'reply', reply: v }) }))
    const w = await mountIt()
    const buttons = w.findAll(t('test-print'))
    expect(buttons[1]!.attributes('disabled')).toBeDefined()
    await w.find(t('test-kind')).setValue('etc')
    await buttons[0]!.trigger('click')
    await flushPromises()
    expect(api.fetchPrintDocPdf).toHaveBeenCalledWith('21', 'etc', 'admin')
    expect(ext.askExtension).toHaveBeenCalledWith({
      type: 'print_pdf', printer: '192.168.1.20:631', sides: 'two-sided-short-edge', fit: false, protocol: 'lpr', pdf_base64: 'JVBERg==', job_name: 'ETC利用明細書 佐賀100あ6572',
    }, 60_000)
    expect(w.findAll(t('test-print'))[0]!.text()).toBe('送信中…')
    expect(w.findAll(t('remote-print'))[0]!.attributes('disabled')).toBeDefined()
    expect(w.findAll(t('test-print')).every(b => b.attributes('disabled') !== undefined)).toBe(true)
    reply({ ok: true })
    await flushPromises()
    const r = w.find(t('test-result'))
    expect(r.text()).toMatch(/^\d{2}:\d{2}:\d{2} 本社の機体 abcdef01 \/ 佐賀100あ6572 2026-12-21 10:02:03 ETC — 印刷を送りました \(192\.168\.1\.20:631\)$/)
    expect(r.classes()).toContain('text-green-700')
  })

  it('運行を選び直すと、その運行に無い種類は在る方へ寄せる。失敗の文言は通常点呼の表と同じ', async () => {
    ext.extensionSendMessage.mockReturnValue(null)
    const w = await mountIt()
    await w.find(t('test-doc')).setValue('22')
    expect((w.find(t('test-kind')).element as HTMLSelectElement).value).toBe('etc')
    await w.findAll(t('test-print'))[0]!.trigger('click')
    await flushPromises()
    expect(w.find(t('test-result')).text()).toContain('3号車 2026-12-21 10:02:03 ETC — 失敗 (拡張 192.168.1.20:631): 拠点カメラ拡張が見つかりません (absent)')
    expect(w.find(t('test-result')).classes()).toContain('text-red-600')
    // 種類が在る運行へ戻しても選んだ種類はそのまま
    await w.find(t('test-doc')).setValue('21')
    expect((w.find(t('test-kind')).element as HTMLSelectElement).value).toBe('etc')
  })

  it('7 日を受け付けない (400) サーバーは 2 日で読み直す。再読み込みでは選んだ運行を保つ', async () => {
    api.listRecentPrintDocs.mockRejectedValueOnce(Object.assign(new Error('API エラー (400)'), { status: 400 }))
    const w = await mountIt()
    expect(api.listRecentPrintDocs).toHaveBeenNthCalledWith(2, 2880, 'admin')
    await w.find(t('test-doc')).setValue('22')
    await w.find(t('reload')).trigger('click')
    await flushPromises()
    expect((w.find(t('test-doc')).element as HTMLSelectElement).value).toBe('22')
  })

  it('運行が 0 件なら選べず押せない。読めなければ理由を出す', async () => {
    api.listRecentPrintDocs.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('API エラー (500)'))
    const w = await mountIt()
    expect(w.find(t('test-doc')).text()).toBe('直近 7 日の運行がありません')
    expect(w.findAll(t('test-print'))[0]!.attributes('disabled')).toBeDefined()
    await w.find(t('reload')).trigger('click')
    await flushPromises()
    expect(w.find(t('test-error')).text()).toBe('印刷する書類の一覧を取得できませんでした: API エラー (500)')
  })

  it('結果は消さずに新しい順で直近 5 件まで残す', async () => {
    ext.askExtension.mockResolvedValue({ kind: 'reply', reply: { ok: false, error: 'Connection refused' } })
    const w = await mountIt()
    for (let i = 0; i < 6; i++) {
      await w.findAll(t('test-print'))[0]!.trigger('click')
      await flushPromises()
    }
    const items = w.findAll(t('test-result'))
    expect(items).toHaveLength(5)
    expect(items[0]!.text()).toContain('失敗 (プリンター 192.168.1.20:631): Connection refused')
  })

  it('★ 拠点 PC で刷る: 選んだ書類をその端末に刷らせ、履歴に「遠隔」と付けて出す', async () => {
    let done!: (v: { ok: boolean, text: string }) => void
    remote.runRemotePrint.mockReturnValueOnce(new Promise(r => { done = r }))
    const w = await mountIt()
    const btn = () => w.findAll(t('remote-print'))[0]!
    expect(btn().text()).toBe('拠点 PC で刷る')
    expect(btn().attributes('title')).toBeUndefined()
    await btn().trigger('click')
    expect(remote.runRemotePrint).toHaveBeenCalledWith('alarm:abcdef0123456789', DOCS[0], 'daily')
    expect(btn().text()).toBe('拠点で印刷中…')
    expect(w.findAll(t('test-print')).every(b => b.attributes('disabled') !== undefined)).toBe(true)
    done({ ok: false, text: '失敗 (拠点の画面): 拠点の端末の画面が開いていません' })
    await flushPromises()
    expect(w.find(t('test-result')).text()).toContain('本社の機体 abcdef01 / 遠隔 佐賀100あ6572 2026-12-21 10:02:03 日報 — 失敗 (拠点の画面): 拠点の端末の画面が開いていません')
    expect(w.find(t('test-result')).classes()).toContain('text-red-600')
  })

  it('★ 拠点の画面が古い・版が分からない・プリンター未設定の行は拠点 PC で刷らせない', async () => {
    api.listDevicePrinters.mockResolvedValue([
      ...DEVICES.map(d => ({ ...d })),
      { device_id: 'alarm:1111111111111111', label: '大阪', printer: '10.0.0.9:631', sides: 'one-sided', fit: true, auto: false, protocol: 'ipp' },
      { device_id: 'alarm:9876543210fedcbb', label: '古い', printer: '10.0.0.8:631', sides: 'one-sided', fit: true, auto: false, protocol: 'ipp' },
    ])
    api.listFirmwareDevices.mockResolvedValue({ devices: [
      { device_id: 'alarm-abcdef0123456789', app_version: 'v0.0.980' },
      { device_id: 'alarm-9876543210fedcbb', app_version: 'v0.0.600' },
    ] })
    const w = await mountIt()
    const btns = w.findAll(t('remote-print'))
    expect(btns.map(b => b.attributes('disabled') !== undefined)).toEqual([false, true, true, true])
    expect(btns[1]!.attributes('title')).toBe('プリンターを保存すると押せます')
    expect(btns[2]!.attributes('title')).toBe('拠点の端末の画面が古いか、開いていません (画面 不明)')
    expect(btns[3]!.attributes('title')).toBe('拠点の端末の画面が古いか、開いていません (画面 v0.0.600)')
  })

  it('端末の画面の版が読めなければ拠点 PC で刷らせない', async () => {
    api.listFirmwareDevices.mockRejectedValueOnce(new Error('x'))
    const w = await mountIt()
    expect(w.findAll(t('remote-print'))[0]!.attributes('disabled')).toBeDefined()
  })
})
