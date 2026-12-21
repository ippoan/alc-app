// 通常点呼の画面の「日報・ETC の印刷」の表 (Refs ippoan/alc-app#1191)。
// 端末の営業所の車両だけ・営業所が無ければ表ごと出さない・期間の選択 (覚える)・3 分ごとの読み直し・印刷の送り方と結果の文言を固定する
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import PrintDocsTable from '~/components/PrintDocsTable.vue'
import type { PrintDoc } from '~/utils/print-docs'

const api = vi.hoisted(() => ({
  getDeviceVehicles: vi.fn(),
  listRecentPrintDocs: vi.fn(),
  fetchPrintDocPdf: vi.fn(),
  getDevicePrinter: vi.fn(),
}))
vi.mock('~/utils/api', async importOriginal => ({
  ...(await importOriginal<typeof import('~/utils/api')>()),
  ...api,
}))
const ext = vi.hoisted(() => ({ extensionSendMessage: vi.fn(), askExtension: vi.fn() }))
vi.mock('~/utils/alc-cam-extension', async importOriginal => ({
  ...(await importOriginal<typeof import('~/utils/alc-cam-extension')>()),
  ...ext,
}))
const failure = vi.hoisted(() => ({ reportFailure: vi.fn() }))
vi.mock('~/utils/equipment-failure-report', async importOriginal => ({
  ...(await importOriginal<typeof import('~/utils/equipment-failure-report')>()),
  ...failure,
}))
const tokens = vi.hoisted(() => ({ lastDeviceId: vi.fn() }))
vi.mock('~/utils/token-selection', async importOriginal => ({
  ...(await importOriginal<typeof import('~/utils/token-selection')>()),
  ...tokens,
}))

const VEHICLES = ['佐賀 100 あ 6572', '佐賀100い1', '  ']
const doc = (unko_no: string, registration_number: string | null, kinds: PrintDoc['kinds']): PrintDoc => ({
  unko_no, read_at: '2026-12-21T10:00:00+09:00', vehicle_cd: '1', vehicle_name: 'x', registration_number, branch_cd: '1', kinds,
})
const DOCS = [doc('11', '佐賀100あ6572', ['daily', 'etc']), doc('12', '長崎100か1', ['daily']), doc('13', '佐賀１００い１', ['etc'])]
const t = (id: string) => `[data-testid="print-docs-${id}"]`

async function mountIt() {
  const w = await mountSuspended(PrintDocsTable)
  await flushPromises()
  return w
}

beforeEach(() => {
  vi.clearAllMocks()
  tokens.lastDeviceId.mockReturnValue('alarm:me')
  api.getDeviceVehicles.mockResolvedValue(VEHICLES)
  api.listRecentPrintDocs.mockResolvedValue(DOCS)
  api.fetchPrintDocPdf.mockResolvedValue(new Uint8Array([0x25, 0x50, 0x44, 0x46]))
  api.getDevicePrinter.mockResolvedValue({ printer: '192.168.1.20:631', sides: 'two-sided-long-edge', fit: false, protocol: 'lpr' })
  ext.extensionSendMessage.mockReturnValue(() => {})
  ext.askExtension.mockResolvedValue({ kind: 'reply', reply: { ok: true } })
})
afterEach(() => {
  vi.useRealTimers()
  localStorage.clear()
})

describe('表を出すか', () => {
  it('★ 端末の営業所の車両の運行だけを並べ、無い種類のボタンは出さない', async () => {
    const w = await mountIt()
    expect(api.getDeviceVehicles).toHaveBeenCalledTimes(1)
    expect(api.listRecentPrintDocs).toHaveBeenCalledWith(60)
    const rows = w.findAll(t('row'))
    expect(rows.map(r => r.find(t('vehicle')).text())).toEqual(['佐賀100あ6572', '佐賀１００い１'])
    expect(rows[0]!.find(t('daily')).exists()).toBe(true)
    expect(rows[0]!.find(t('etc')).exists()).toBe(true)
    expect(rows[1]!.find(t('daily')).exists()).toBe(false)
    expect(rows[1]!.find(t('etc')).exists()).toBe(true)
  })

  it('端末 ID が無い・車両が 0 台 (空の番号だけも)・読めない → 表ごと出さない', async () => {
    tokens.lastDeviceId.mockReturnValueOnce(null)
    expect((await mountIt()).find('[data-testid="print-docs"]').exists()).toBe(false)
    expect(api.getDeviceVehicles).not.toHaveBeenCalled()

    api.getDeviceVehicles.mockResolvedValueOnce([])
    expect((await mountIt()).find('[data-testid="print-docs"]').exists()).toBe(false)

    api.getDeviceVehicles.mockResolvedValueOnce([' '])
    expect((await mountIt()).find('[data-testid="print-docs"]').exists()).toBe(false)

    api.getDeviceVehicles.mockRejectedValueOnce(new Error('403'))
    expect((await mountIt()).find('[data-testid="print-docs"]').exists()).toBe(false)
    expect(api.listRecentPrintDocs).not.toHaveBeenCalled()
  })

  it('一致する運行が 0 件なら「直近 1 時間の運行はありません」', async () => {
    api.listRecentPrintDocs.mockResolvedValue([doc('12', '長崎100か1', ['daily'])])
    const w = await mountIt()
    expect(w.find(t('empty')).text()).toBe('直近 1 時間の運行はありません')
    expect(w.find('table').exists()).toBe(false)
  })

  it('一覧の失敗は 1 行出し、次の読み直しで消える (3 分ごと)。外したら読み直さない', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    api.listRecentPrintDocs.mockRejectedValueOnce(new Error('x'))
    const w = await mountIt()
    expect(w.find(t('error')).text()).toBe('一覧を取得できませんでした')
    vi.advanceTimersByTime(3 * 60_000)
    await flushPromises()
    expect(w.find(t('error')).exists()).toBe(false)
    expect(w.findAll(t('row'))).toHaveLength(2)
    expect(api.listRecentPrintDocs).toHaveBeenCalledTimes(2)
    w.unmount()
    vi.advanceTimersByTime(3 * 60_000)
    expect(api.listRecentPrintDocs).toHaveBeenCalledTimes(2)
  })
})

describe('表示の期間', () => {
  it('★ 既定は 1 時間。選ぶと N×60 分で読み直し、文言も替わり、端末に覚える', async () => {
    api.listRecentPrintDocs.mockResolvedValue([])
    const w = await mountIt()
    const sel = w.find(t('range'))
    expect(sel.findAll('option').map(o => o.text())).toEqual(['1 時間', '3 時間', '6 時間', '12 時間', '24 時間', '48 時間'])
    expect((sel.element as HTMLSelectElement).value).toBe('1')
    await sel.setValue('48')
    await flushPromises()
    expect(api.listRecentPrintDocs).toHaveBeenLastCalledWith(2880)
    expect(w.find(t('empty')).text()).toBe('直近 48 時間の運行はありません')
    expect(localStorage.getItem('print-docs-range-hours')).toBe('48')
  })

  it('覚えた期間で読み始める。選択肢に無い値は 1 時間', async () => {
    localStorage.setItem('print-docs-range-hours', '12')
    await mountIt()
    expect(api.listRecentPrintDocs).toHaveBeenCalledWith(720)

    localStorage.setItem('print-docs-range-hours', '5')
    vi.clearAllMocks()
    await mountIt()
    expect(api.listRecentPrintDocs).toHaveBeenCalledWith(60)
  })

  it('期間を変えた直後に前の読み込みが遅れて返っても上書きしない (成功も失敗も)', async () => {
    let resolveOld!: (v: PrintDoc[]) => void
    let rejectOld!: (e: Error) => void
    const w2 = await mountIt()
    // 3 時間の読み込み (成功) が返る前に 6 時間へ変える
    api.listRecentPrintDocs.mockReturnValueOnce(new Promise(r => { resolveOld = r }))
    await w2.find(t('range')).setValue('3')
    api.listRecentPrintDocs.mockResolvedValueOnce([doc('13', '佐賀100い1', ['etc'])])
    await w2.find(t('range')).setValue('6')
    await flushPromises()
    resolveOld(DOCS)
    await flushPromises()
    expect(w2.findAll(t('row')).map(r => r.find(t('vehicle')).text())).toEqual(['佐賀100い1'])

    // 12 時間の読み込み (失敗) が返る前に 24 時間へ変える
    api.listRecentPrintDocs.mockReturnValueOnce(new Promise((_, r) => { rejectOld = r }))
    await w2.find(t('range')).setValue('12')
    await w2.find(t('range')).setValue('24')
    await flushPromises()
    rejectOld(new Error('x'))
    await flushPromises()
    expect(w2.find(t('error')).exists()).toBe(false)
  })
})

describe('外した後に返ってきた結果は捨てる', () => {
  it('営業所の応答が外した後に返っても一覧を読まない', async () => {
    let resolve!: (v: string[]) => void
    api.getDeviceVehicles.mockReturnValueOnce(new Promise(r => { resolve = r }))
    const w = await mountSuspended(PrintDocsTable)
    w.unmount()
    resolve(VEHICLES)
    await flushPromises()
    expect(api.listRecentPrintDocs).not.toHaveBeenCalled()
  })

  it('一覧の応答・失敗が外した後に返っても何もしない (タイマーも張らない)', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    let reject!: (e: Error) => void
    api.listRecentPrintDocs.mockReturnValueOnce(new Promise((_, r) => { reject = r }))
    const w = await mountSuspended(PrintDocsTable)
    await flushPromises()
    w.unmount()
    reject(new Error('x'))
    await flushPromises()
    vi.advanceTimersByTime(3 * 60_000)
    expect(api.listRecentPrintDocs).toHaveBeenCalledTimes(1)

    let resolve!: (v: PrintDoc[]) => void
    api.listRecentPrintDocs.mockReturnValueOnce(new Promise(r => { resolve = r }))
    const w2 = await mountSuspended(PrintDocsTable)
    await flushPromises()
    w2.unmount()
    resolve(DOCS)
    await flushPromises()
    expect(api.listRecentPrintDocs).toHaveBeenCalledTimes(2)
  })
})

describe('印刷', () => {
  it('★ PDF を base64 にしてプリンターと一緒に拡張へ送り、送信中は全部のボタンを止める', async () => {
    let reply!: (v: unknown) => void
    ext.askExtension.mockReturnValueOnce(new Promise(r => { reply = (v: unknown) => r({ kind: 'reply', reply: v }) }))
    const w = await mountIt()
    await w.find(t('etc')).trigger('click')
    await flushPromises()
    expect(api.fetchPrintDocPdf).toHaveBeenCalledWith('11', 'etc', 'default')
    expect(ext.askExtension).toHaveBeenCalledWith({
      type: 'print_pdf', printer: '192.168.1.20:631', sides: 'two-sided-long-edge', fit: false, protocol: 'lpr', pdf_base64: 'JVBERg==', job_name: 'ETC利用明細書 佐賀100あ6572',
    }, 60_000)
    expect(w.find(t('etc')).text()).toBe('送信中…')
    expect(w.findAll('button').every(b => b.attributes('disabled') !== undefined)).toBe(true)
    reply({ ok: true })
    await flushPromises()
    expect(w.find(t('result')).text()).toBe('印刷を送りました (192.168.1.20:631)')
    expect(w.find(t('result')).classes()).toContain('text-green-700')
    expect(w.findAll('button').every(b => b.attributes('disabled') === undefined)).toBe(true)
  })

  it('日報の文書名は「日報 <車両番号>」、失敗の理由を出す', async () => {
    ext.askExtension.mockResolvedValue({ kind: 'reply', reply: { ok: false, error: 'プリンターに接続できません' } })
    const w = await mountIt()
    await w.find(t('daily')).trigger('click')
    await flushPromises()
    expect(ext.askExtension.mock.calls[0]![0]).toMatchObject({ job_name: '日報 佐賀100あ6572' })
    expect(w.find(t('result')).text()).toBe('失敗 (プリンター 192.168.1.20:631): プリンターに接続できません')
    expect(w.find(t('result')).classes()).toContain('text-red-600')
  })

  it('プリンターが未設定なら PDF を取らずに案内', async () => {
    api.getDevicePrinter.mockResolvedValue({ printer: null, sides: 'one-sided', fit: true, protocol: 'ipp' })
    const w = await mountIt()
    await w.find(t('daily')).trigger('click')
    await flushPromises()
    expect(w.find(t('result')).text()).toBe('失敗 (プリンターの設定): この端末のプリンターが未設定です')
    expect(api.fetchPrintDocPdf).not.toHaveBeenCalled()
  })

  it('拡張が無い・古い (unknown) は段を拡張にして出す', async () => {
    ext.extensionSendMessage.mockReturnValueOnce(null)
    const w = await mountIt()
    await w.find(t('daily')).trigger('click')
    await flushPromises()
    expect(w.find(t('result')).text()).toBe('失敗 (拡張 192.168.1.20:631): 拠点カメラ拡張が見つかりません (absent)')
    expect(api.fetchPrintDocPdf).not.toHaveBeenCalled()

    ext.askExtension.mockResolvedValueOnce({ kind: 'reply', reply: { ok: false, error: 'unknown' } })
    await w.find(t('daily')).trigger('click')
    await flushPromises()
    expect(w.find(t('result')).text()).toBe('失敗 (拡張 192.168.1.20:631): 拠点カメラ拡張を更新してください (unknown)')
  })

  it('PDF の取得・プリンターの設定の取得の失敗は段と理由を出す', async () => {
    api.fetchPrintDocPdf.mockRejectedValueOnce(new Error('API エラー (404): not_found'))
    const w = await mountIt()
    await w.find(t('daily')).trigger('click')
    await flushPromises()
    expect(w.find(t('result')).text()).toBe('失敗 (PDF の取得 192.168.1.20:631): API エラー (404): not_found')
    api.getDevicePrinter.mockRejectedValueOnce(new Error('端末の登録が必要です'))
    await w.find(t('daily')).trigger('click')
    await flushPromises()
    expect(w.find(t('result')).text()).toBe('失敗 (プリンターの設定): 端末の登録が必要です')
  })
})

describe('自動印刷', () => {
  const NOW = new Date('2026-12-21T10:30:00+09:00')
  const at = (unko_no: string, reg: string, read_at: string, kinds: PrintDoc['kinds']): PrintDoc => ({ ...doc(unko_no, reg, kinds), read_at })
  // 1 時間以内: 31 (10:20, daily+etc)・32 (09:40, daily)。1 時間より古い: 33 (09:20)
  const RECENT = [
    at('31', '佐賀100あ6572', '2026-12-21T10:20:00+09:00', ['daily', 'etc']),
    at('32', '佐賀100い1', '2026-12-21T09:40:00+09:00', ['daily']),
    at('33', '佐賀100あ6572', '2026-12-21T09:20:00+09:00', ['etc']),
  ]
  const AUTO = { printer: '192.168.1.20:631', sides: 'one-sided', fit: true, auto: true, protocol: 'ipp' }
  const printedJobs = () => ext.askExtension.mock.calls.map(c => (c[0] as { job_name: string }).job_name)
  const store = () => Object.keys(JSON.parse(localStorage.getItem('print-docs-auto-printed') ?? '{}')).sort()
  const reload = async () => {
    vi.advanceTimersByTime(3 * 60_000)
    await flushPromises()
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'], now: NOW })
    api.listRecentPrintDocs.mockResolvedValue(RECENT)
    api.getDevicePrinter.mockResolvedValue(AUTO)
  })

  it('★ 最初の読み込みで、1 時間以内のまだ刷っていない書類を読取の古い順に刷り、覚える。1 時間より古いものは刷らない', async () => {
    const w = await mountIt()
    expect(printedJobs()).toEqual(['日報 佐賀100い1', '日報 佐賀100あ6572', 'ETC利用明細書 佐賀100あ6572'])
    expect(api.fetchPrintDocPdf.mock.calls.map(c => `${c[0]}/${c[1]}`)).toEqual(['32/daily', '31/daily', '31/etc'])
    expect(store()).toEqual(['31/daily', '31/etc', '32/daily'])
    expect(w.findAll(t('result')).map(r => r.text())).toEqual(['自動で印刷しました (192.168.1.20:631)', '自動で印刷しました (192.168.1.20:631)'])
    // 読み直し・期間の切り替え (48 時間) でも同じ書類は刷らない
    await reload()
    await w.find(t('range')).setValue('48')
    await flushPromises()
    expect(ext.askExtension).toHaveBeenCalledTimes(3)
  })

  it('★ 拡張が送った形式があれば「自動で印刷しました」に宛先と並べて出す', async () => {
    ext.askExtension.mockResolvedValue({ kind: 'reply', reply: { ok: true, format: 'application/pdf' } })
    const w = await mountIt()
    expect(w.findAll(t('result')).map(r => r.text())).toEqual(['自動で印刷しました (192.168.1.20:631・形式: application/pdf)', '自動で印刷しました (192.168.1.20:631・形式: application/pdf)'])
  })

  it('★ 画面を開き直しても覚えにあるものは刷らない。新しく現れた 1 時間以内は刷る、1 時間より古いものは期間 48 時間でも刷らない', async () => {
    localStorage.setItem('print-docs-range-hours', '48')
    localStorage.setItem('print-docs-auto-printed', JSON.stringify({ '31/daily': NOW.getTime(), '31/etc': NOW.getTime(), '32/daily': NOW.getTime() }))
    await mountIt()
    expect(ext.askExtension).not.toHaveBeenCalled()
    api.listRecentPrintDocs.mockResolvedValue([
      ...RECENT,
      at('34', '佐賀100い1', '2026-12-21T10:25:00+09:00', ['etc']),
      at('35', '佐賀100い1', '2026-12-21T08:00:00+09:00', ['daily']),
    ])
    await reload()
    expect(printedJobs()).toEqual(['ETC利用明細書 佐賀100い1'])
  })

  it('★ 失敗は次の読み直しで 1 回だけ刷り直し、それも失敗したら覚えて止め、機器故障 (印刷のエラー) に段と宛先を残す', async () => {
    api.listRecentPrintDocs.mockResolvedValue([RECENT[1]])
    ext.askExtension.mockResolvedValue({ kind: 'reply', reply: { ok: false, error: 'Connection refused' } })
    const w = await mountIt()
    expect(w.find(t('result')).text()).toBe('失敗 (プリンター 192.168.1.20:631): Connection refused')
    expect(store()).toEqual([])
    expect(failure.reportFailure).not.toHaveBeenCalled()
    await reload()
    expect(ext.askExtension).toHaveBeenCalledTimes(2)
    expect(store()).toEqual(['32/daily'])
    // 生の理由・運行・時刻は入れない (同じ失敗に同じ文言)
    expect(failure.reportFailure).toHaveBeenCalledExactlyOnceWith({
      type: 'printer_error', description: '自動印刷に失敗しました (プリンター)', device: 'プリンター 192.168.1.20:631',
    })
    await reload()
    expect(ext.askExtension).toHaveBeenCalledTimes(2)
    expect(failure.reportFailure).toHaveBeenCalledTimes(1)
  })

  it('1 回目に失敗して刷り直しで刷れたら記録しない。手で押した失敗も記録しない', async () => {
    api.listRecentPrintDocs.mockResolvedValue([RECENT[1]])
    ext.askExtension.mockResolvedValueOnce({ kind: 'absent' })
    const w = await mountIt()
    expect(w.find(t('result')).text()).toBe('失敗 (拡張 192.168.1.20:631): 拠点カメラ拡張が見つかりません (absent)')
    await reload()
    expect(w.find(t('result')).text()).toBe('自動で印刷しました (192.168.1.20:631)')
    ext.askExtension.mockResolvedValue({ kind: 'absent' })
    await w.find(t('daily')).trigger('click')
    await flushPromises()
    await w.find(t('daily')).trigger('click')
    await flushPromises()
    expect(failure.reportFailure).not.toHaveBeenCalled()
  })

  it('auto がオフ・プリンター未設定・設定が読めないときは刷らない。オンにすると次の読み直しから刷る', async () => {
    api.getDevicePrinter.mockResolvedValueOnce({ ...AUTO, auto: false })
      .mockResolvedValueOnce({ ...AUTO, printer: null })
      .mockRejectedValueOnce(new Error('x'))
    await mountIt()
    await reload()
    await reload()
    expect(ext.askExtension).not.toHaveBeenCalled()
    await reload()
    expect(printedJobs()).toHaveLength(3)
  })

  it('刷っている間の読み直しは飛ばし、送信中はボタンを止める。外したら残りは刷らない', async () => {
    let reply!: (v: unknown) => void
    ext.askExtension.mockReturnValueOnce(new Promise(r => { reply = (v: unknown) => r({ kind: 'reply', reply: v }) }))
    const w = await mountIt()
    expect(w.find(t('daily')).text()).toBe('日報')
    expect(w.findAll('button').every(b => b.attributes('disabled') !== undefined)).toBe(true)
    await reload()
    expect(api.getDevicePrinter).toHaveBeenCalledTimes(1)
    w.unmount()
    reply({ ok: true })
    await flushPromises()
    expect(ext.askExtension).toHaveBeenCalledTimes(1)
  })

  it('設定を読む間に期間を変えたら、その読み込みでは刷らない (変えた後の読み込みで刷る)', async () => {
    let resolveTarget!: (v: unknown) => void
    api.getDevicePrinter.mockReturnValueOnce(new Promise(r => { resolveTarget = r }))
    const w = await mountIt()
    await w.find(t('range')).setValue('3')
    resolveTarget(AUTO)
    await flushPromises()
    expect(ext.askExtension).not.toHaveBeenCalled()
    await reload()
    expect(printedJobs()).toHaveLength(3)
    expect(w.findAll(t('result'))).toHaveLength(2)
  })
})
